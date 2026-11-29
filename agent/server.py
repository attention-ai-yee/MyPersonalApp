"""FastAPI entrypoint for Personal Agent: REST API, /ws, /mcp, /ota/*, and PWA static workbench."""

from __future__ import annotations

import hmac
import json
import mimetypes
import uuid
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import Depends, FastAPI, File, HTTPException, Request, Response, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from pydantic import BaseModel

from agent.brain import AgyBrain
from agent.config import AGENT_DIR, DB_FILE, FILES_DIR, PROJECT_ROOT, load_config
from agent.core import AgentCore
from agent.db import AgentDB
from agent.mcp_server import handle_mcp_rpc

WEB_DIR = AGENT_DIR / "web"
OTA_DIR = PROJECT_ROOT / "bridge" / "ota"

config = load_config()
db = AgentDB(DB_FILE)
brain = AgyBrain(config.agy_bin, config.default_model)
core = AgentCore(config, db, brain)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    await core.start()
    try:
        yield
    finally:
        await core.stop()


app = FastAPI(title="Personal Agent", version="0.4.0", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


def _check_token(token: str) -> bool:
    return bool(token) and hmac.compare_digest(token.encode("utf-8"), config.token.encode("utf-8"))


async def require_auth(request: Request) -> str:
    auth_header = request.headers.get("authorization", "")
    bearer = auth_header[7:].strip() if auth_header.startswith("Bearer ") else ""
    query_tok = request.query_params.get("token", "").strip()
    if _check_token(bearer) or _check_token(query_tok):
        return request.headers.get("x-client-name", "phone")
    raise HTTPException(status_code=401, detail="未授权：请检查配对 Token")


class ChatRequest(BaseModel):
    request_id: Optional[str] = None
    text: str
    attachments: Optional[List[str]] = None
    conversation_id: Optional[str] = None


class FollowupRequest(BaseModel):
    text: str


class ApprovalDecisionRequest(BaseModel):
    decision: str


class MemoryUpdateRequest(BaseModel):
    content: str


class ConfigUpdateRequest(BaseModel):
    auto_approve: Optional[bool] = None


# --- PWA Web Workbench ---
@app.get("/", response_class=HTMLResponse)
async def serve_web_index():
    idx = WEB_DIR / "index.html"
    if not idx.exists():
        return HTMLResponse("<h1>Personal Agent Running</h1>")
    return HTMLResponse(idx.read_text(encoding="utf-8"))


@app.get("/manifest.webmanifest")
async def serve_manifest():
    mf = WEB_DIR / "manifest.webmanifest"
    if not mf.exists():
        raise HTTPException(status_code=404, detail="manifest not found")
    return Response(content=mf.read_text(encoding="utf-8"), media_type="application/manifest+json")


@app.get("/health")
async def health():
    return {"ok": True, "service": "personal-agent", "version": "0.4.0"}


# --- Section 9.1 REST Endpoints ---
@app.get("/api/status")
async def api_status(_client: str = Depends(require_auth)):
    return core.get_status()


@app.get("/api/projects")
async def api_projects(_client: str = Depends(require_auth)):
    return {"ok": True, "projects": [{"name": k, "path": v} for k, v in config.projects.items()]}


@app.post("/api/chat")
async def api_chat(body: ChatRequest, client: str = Depends(require_auth)):
    if not body.text.strip():
        raise HTTPException(status_code=400, detail="消息内容不能为空")
    return await core.handle_chat(body.text, body.attachments, conversation_id=body.conversation_id, client=client, request_id=body.request_id)


@app.get("/api/conversations")
async def api_list_conversations(_client: str = Depends(require_auth)):
    convs = db.list_main_conversations(limit=40)
    return {"ok": True, "conversations": convs}


@app.get("/api/chat")
async def api_chat_history(
    cursor: Optional[str] = None,
    limit: int = 60,
    conversation_id: Optional[str] = None,
    _client: str = Depends(require_auth),
):
    cid = conversation_id
    if not cid:
        active = db.get_active_main_conversation()
        if active:
            cid = active["id"]
    msgs = db.list_chat_messages(limit=min(max(limit, 1), 200), cursor=cursor, conversation_id=cid)
    next_cursor = msgs[0]["at"] if msgs else None
    return {"ok": True, "conversation_id": cid, "messages": msgs, "next_cursor": next_cursor}


@app.post("/api/chat/new")
async def api_chat_new(client: str = Depends(require_auth)):
    conv = await core.start_new_conversation(client=client)
    return {"ok": True, "conversation": conv}


@app.delete("/api/conversations/{conv_id}")
async def api_delete_conversation(conv_id: str, client: str = Depends(require_auth)):
    ok = await core.delete_conversation(conv_id, client=client)
    if not ok:
        raise HTTPException(status_code=404, detail="对话不存在")
    return {"ok": True, "deleted": conv_id}


@app.delete("/api/chat")
async def api_chat_clear(client: str = Depends(require_auth)):
    return await core.reset_chat(clear_messages=True, client=client)


@app.delete("/api/chat/{msg_id}")
async def api_chat_delete_one(msg_id: str, client: str = Depends(require_auth)):
    ok = db.delete_chat_message(msg_id)
    if not ok:
        raise HTTPException(status_code=404, detail="消息不存在")
    db.add_audit(client, "chat.delete_one", msg_id, "ok")
    return {"ok": True, "deleted": msg_id}


@app.get("/api/tasks")
async def api_tasks(state: Optional[str] = None, _client: str = Depends(require_auth)):
    return {"ok": True, "tasks": db.list_tasks(state=state, limit=100)}


@app.get("/api/tasks/{task_id}")
async def api_task_detail(task_id: str, _client: str = Depends(require_auth)):
    task = db.get_task(task_id)
    if not task:
        raise HTTPException(status_code=404, detail="任务不存在")
    steps = db.list_task_steps(task_id)
    approvals = db.list_approvals(task_id=task_id)
    return {"ok": True, "task": task, "steps": steps, "approvals": approvals}


@app.post("/api/tasks/{task_id}/message")
async def api_task_message(task_id: str, body: FollowupRequest, client: str = Depends(require_auth)):
    if not body.text.strip():
        raise HTTPException(status_code=400, detail="补充要求不能为空")
    try:
        updated = await core.send_task_followup(task_id, body.text, client=client)
        return {"ok": True, "task": updated}
    except KeyError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except ValueError as e:
        raise HTTPException(status_code=409, detail=str(e))


@app.post("/api/tasks/{task_id}/cancel")
async def api_task_cancel(task_id: str, client: str = Depends(require_auth)):
    try:
        updated = await core.cancel_task(task_id, client=client)
        return {"ok": True, "task": updated}
    except KeyError as e:
        raise HTTPException(status_code=404, detail=str(e))


@app.get("/api/approvals")
async def api_approvals(state: Optional[str] = "pending", _client: str = Depends(require_auth)):
    return {"ok": True, "approvals": db.list_approvals(state=state if state != "all" else None)}


@app.post("/api/approvals/{approval_id}")
async def api_approval_resolve(approval_id: str, body: ApprovalDecisionRequest, client: str = Depends(require_auth)):
    try:
        resolved = await core.resolve_approval(approval_id, body.decision, client=client)
        return {"ok": True, "approval": resolved}
    except KeyError as e:
        raise HTTPException(status_code=404, detail=str(e))


@app.get("/api/memory")
async def api_get_memory(_client: str = Depends(require_auth)):
    return {"ok": True, "content": core.read_memory()}


@app.put("/api/memory")
async def api_put_memory(body: MemoryUpdateRequest, client: str = Depends(require_auth)):
    content = core.write_memory(body.content, client=client)
    return {"ok": True, "content": content}


@app.post("/api/config")
async def api_update_config(body: ConfigUpdateRequest, client: str = Depends(require_auth)):
    if body.auto_approve is not None:
        config.auto_approve = bool(body.auto_approve)
        try:
            import yaml
            from agent.config import CONFIG_FILE

            raw = yaml.safe_load(CONFIG_FILE.read_text(encoding="utf-8")) or {}
            raw["auto_approve"] = config.auto_approve
            CONFIG_FILE.write_text(
                yaml.safe_dump(raw, allow_unicode=True, sort_keys=False),
                encoding="utf-8",
            )
        except Exception:
            pass
        db.add_audit(client, "config.update", f"auto_approve={config.auto_approve}", "ok")
        await core._broadcast_status()
    return core.get_status()


@app.get("/api/feed")
async def api_feed(cursor: Optional[str] = None, limit: int = 50, _client: str = Depends(require_auth)):
    items = db.list_feed(limit=min(max(limit, 1), 200), cursor=cursor)
    next_cursor = items[-1]["at"] if items else None
    return {"ok": True, "feed": items, "next_cursor": next_cursor}


@app.post("/api/files")
async def api_upload_file(file: UploadFile = File(...), client: str = Depends(require_auth)):
    FILES_DIR.mkdir(parents=True, exist_ok=True)
    safe_name = Path(file.filename or "upload.bin").name
    dest = FILES_DIR / f"{uuid.uuid4().hex[:10]}_{safe_name}"
    content = await file.read()
    dest.write_bytes(content)
    rec = db.add_file(safe_name, file.content_type or "application/octet-stream", len(content), str(dest))
    db.add_audit(client, "file.upload", safe_name, rec["id"])
    return {"ok": True, "file": rec}


@app.get("/api/files/{file_id}")
async def api_download_file(file_id: str, _client: str = Depends(require_auth)):
    rec = db.get_file(file_id)
    if not rec or not Path(rec["stored_path"]).exists():
        raise HTTPException(status_code=404, detail="文件不存在")
    return FileResponse(rec["stored_path"], filename=rec["filename"], media_type=rec["content_type"])


@app.post("/api/push/subscribe")
async def api_push_subscribe(request: Request, _client: str = Depends(require_auth)):
    body = await request.json()
    endpoint = str(body.get("endpoint") or "manual")
    rec = db.save_push_subscription(endpoint, body)
    return {"ok": True, "subscription": rec}


@app.post("/api/panic")
async def api_panic(client: str = Depends(require_auth)):
    return await core.panic_stop(client=client)


@app.post("/api/panic/resume")
async def api_panic_resume(client: str = Depends(require_auth)):
    return await core.resume_after_panic(client=client)


@app.get("/api/audit")
async def api_audit(limit: int = 100, _client: str = Depends(require_auth)):
    return {"ok": True, "audit": db.list_audit(limit=min(max(limit, 1), 200))}


# --- Section 9.2 WebSocket (/ws) ---
@app.websocket("/ws")
async def ws_endpoint(websocket: WebSocket):
    token = websocket.query_params.get("token", "").strip()
    if not _check_token(token):
        await websocket.close(code=4401)
        return
    await core.hub.connect(websocket)
    try:
        await websocket.send_text(json.dumps({"event": "status.changed", "payload": core.get_status()}, ensure_ascii=False))
        while True:
            await websocket.receive_text()
    except WebSocketDisconnect:
        await core.hub.disconnect(websocket)
    except Exception:
        await core.hub.disconnect(websocket)


# --- Section 7 MCP Endpoint (/mcp, loopback only) ---
@app.post("/mcp")
async def mcp_endpoint(request: Request):
    client_host = request.client.host if request.client else ""
    if client_host not in {"127.0.0.1", "::1", "localhost"}:
        raise HTTPException(status_code=403, detail="MCP endpoint is loopback-only")
    body = await request.json()
    resp = await handle_mcp_rpc(core, body)
    if resp is None:
        return Response(status_code=202)
    return JSONResponse(resp)


# --- Self-hosted Expo Updates OTA Endpoints (/ota/*) ---
def _sanitize_seg(raw: str, fallback: str = "") -> str:
    val = (raw or "").strip()
    if not val or val in {".", ".."}:
        return fallback
    if not all(c.isalnum() or c in "._-" for c in val):
        return fallback
    return val


def _ota_no_update(accept: str) -> Response:
    headers = {
        "expo-protocol-version": "1",
        "expo-sfv-version": "0",
        "cache-control": "private, max-age=0",
    }
    if "multipart/" in accept.lower():
        boundary = f"expo-ota-{uuid.uuid4().hex[:16]}"
        body = (
            f"--{boundary}\r\n"
            'Content-Disposition: form-data; name="directive"\r\n'
            "Content-Type: application/json; charset=utf-8\r\n\r\n"
            '{"type":"noUpdateAvailable"}\r\n'
            f"--{boundary}--\r\n"
        )
        return Response(content=body, media_type=f"multipart/mixed; boundary={boundary}", headers=headers)
    return Response(status_code=204, headers=headers)


def _request_origin_with_prefix(request: Request) -> str:
    proto = (request.headers.get("x-forwarded-proto") or request.url.scheme or "http").split(",")[0].strip()
    host = (request.headers.get("x-forwarded-host") or request.headers.get("host") or f"127.0.0.1:{config.port}").split(",")[0].strip()
    prefix = (request.headers.get("x-forwarded-prefix") or "").rstrip("/")
    return f"{proto}://{host}{prefix}"


@app.get("/ota/manifest")
async def ota_manifest(request: Request, _client: str = Depends(require_auth)):
    platform = _sanitize_seg(request.headers.get("expo-platform", "ios"), "ios")
    rv = _sanitize_seg(request.headers.get("expo-runtime-version", "1.0.0"), "1.0.0")
    cur_id = request.headers.get("expo-current-update-id", "").strip().lower()
    accept = request.headers.get("accept", "")

    tpl_path = OTA_DIR / rv / platform / "manifest-template.json"
    if not tpl_path.exists():
        return _ota_no_update(accept)
    try:
        tpl = json.loads(tpl_path.read_text(encoding="utf-8"))
    except Exception:
        return _ota_no_update(accept)

    if not tpl.get("id") or not tpl.get("launchAsset", {}).get("relPath"):
        return _ota_no_update(accept)
    if cur_id and cur_id == str(tpl["id"]).lower():
        return _ota_no_update(accept)

    client_build_hdr = request.headers.get("x-app-build-number", "").strip()
    if client_build_hdr.isdigit():
        tpl_build = int((tpl.get("extra") or {}).get("iosBuildNumber") or 1)
        if tpl_build < int(client_build_hdr):
            return _ota_no_update(accept)

    client_created_hdr = request.headers.get("x-current-update-created-at", "").strip()
    tpl_created = str(tpl.get("createdAt") or "").strip()
    if client_created_hdr and tpl_created:
        try:
            from datetime import datetime

            c_dt = datetime.fromisoformat(client_created_hdr.replace("Z", "+00:00"))
            t_dt = datetime.fromisoformat(tpl_created.replace("Z", "+00:00"))
            if t_dt <= c_dt:
                return _ota_no_update(accept)
        except Exception:
            if tpl_created <= client_created_hdr:
                return _ota_no_update(accept)

    origin = _request_origin_with_prefix(request)

    def make_url(rel: str) -> str:
        rel_clean = "/".join(seg for seg in str(rel).split("/") if seg)
        return f"{origin}/ota/assets/{rv}/{platform}/{rel_clean}?token={config.token}"

    manifest = {
        "id": tpl["id"],
        "createdAt": tpl["createdAt"],
        "runtimeVersion": tpl.get("runtimeVersion") or rv,
        "launchAsset": {
            "hash": tpl["launchAsset"]["hash"],
            "key": tpl["launchAsset"]["key"],
            "contentType": tpl["launchAsset"].get("contentType") or "application/javascript",
            "url": make_url(tpl["launchAsset"]["relPath"]),
        },
        "assets": [
            {
                "hash": a["hash"],
                "key": a["key"],
                "contentType": a.get("contentType") or "application/octet-stream",
                "fileExtension": a.get("fileExtension"),
                "url": make_url(a["relPath"]),
            }
            for a in (tpl.get("assets") or [])
        ],
        "metadata": tpl.get("metadata") or {},
        "extra": tpl.get("extra") or {},
    }

    headers = {
        "expo-protocol-version": "1",
        "expo-sfv-version": "0",
        "cache-control": "private, max-age=0",
    }
    manifest_json = json.dumps(manifest)
    if "multipart/" in accept.lower():
        boundary = f"expo-ota-{uuid.uuid4().hex[:16]}"
        body = (
            f"--{boundary}\r\n"
            'Content-Disposition: form-data; name="manifest"\r\n'
            "Content-Type: application/json; charset=utf-8\r\n\r\n"
            f"{manifest_json}\r\n"
            f"--{boundary}--\r\n"
        )
        return Response(content=body, media_type=f"multipart/mixed; boundary={boundary}", headers=headers)
    return Response(content=manifest_json, media_type="application/expo+json; charset=utf-8", headers=headers)


@app.get("/ota/assets/{runtime_version}/{platform}/{rel_path:path}")
async def ota_asset(runtime_version: str, platform: str, rel_path: str, _client: str = Depends(require_auth)):
    rv = _sanitize_seg(runtime_version)
    plat = _sanitize_seg(platform)
    if not rv or not plat:
        raise HTTPException(status_code=400, detail="Invalid OTA path")
    base_dir = (OTA_DIR / rv / plat).resolve()
    target = (base_dir / rel_path).resolve()
    if base_dir not in target.parents or not target.exists() or not target.is_file():
        raise HTTPException(status_code=404, detail="OTA asset not found")
    ctype = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
    return FileResponse(target, media_type=ctype, headers={"Cache-Control": "public, max-age=31536000, immutable"})
