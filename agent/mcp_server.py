"""MCP Streamable HTTP endpoint (/mcp) for reverse phone notifications & prompts (Section 7)."""

from __future__ import annotations

import asyncio
import json
import mimetypes
import shutil
import uuid
from pathlib import Path
from typing import Any, Dict, List

from agent import desktop_ctl
from agent.config import FILES_DIR
from agent.core import AgentCore

MCP_TOOLS = [
    {
        "name": "notify_phone",
        "description": "向用户的手机工作台动态发送一条通知消息。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "text": {"type": "string", "description": "通知文本内容"},
            },
            "required": ["text"],
        },
    },
    {
        "name": "ask_phone",
        "description": "在手机「待你处理」中向用户提问，等待用户选择/确认后返回结果。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "question": {"type": "string", "description": "需要用户确认的问题"},
                "options": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "可选项列表，例如 ['继续', '取消']",
                },
            },
            "required": ["question"],
        },
    },
    {
        "name": "send_file_to_phone",
        "description": "将项目允许目录内的文件发送到手机动态中供下载查看。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "path": {"type": "string", "description": "文件的绝对路径"},
            },
            "required": ["path"],
        },
    },
    {
        "name": "desktop_windows",
        "description": "列出当前 Windows 桌面上所有可见窗口标题与位置。",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "desktop_launch",
        "description": "启动或切到指定电脑软件（支持 chatgpt / chrome / edge / notepad / 路径或网址）。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "target": {"type": "string", "description": "应用名、可执行文件或 URL"},
            },
            "required": ["target"],
        },
    },
    {
        "name": "desktop_focus",
        "description": "将标题包含指定关键字的 Windows 窗口还原并前置到前台。",
        "inputSchema": {
            "type": "object",
            "properties": {"query": {"type": "string"}},
            "required": ["query"],
        },
    },
    {
        "name": "desktop_read_ui",
        "description": "通过 Windows UIAutomation 读取目标窗口的文本内容、输入框和按钮坐标。",
        "inputSchema": {
            "type": "object",
            "properties": {"query": {"type": "string"}},
            "required": ["query"],
        },
    },
    {
        "name": "desktop_paste_send",
        "description": "前置目标窗口并通过剪贴板粘贴中文/英文文本，可选按回车发送。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "query": {"type": "string"},
                "text": {"type": "string"},
                "press_enter": {"type": "boolean"},
            },
            "required": ["query", "text"],
        },
    },
    {
        "name": "desktop_screenshot",
        "description": "截取当前 Windows 桌面屏幕并保存 PNG 返回路径。",
        "inputSchema": {"type": "object", "properties": {}},
    },
]


def _is_path_inside_projects(core: AgentCore, candidate: Path) -> bool:
    try:
        resolved = candidate.resolve()
    except Exception:
        return False
    for proj_dir in core.config.projects.values():
        try:
            root = Path(proj_dir).resolve()
            if resolved == root or root in resolved.parents:
                return True
        except Exception:
            continue
    return False


async def handle_mcp_rpc(core: AgentCore, body: Dict[str, Any]) -> Dict[str, Any] | None:
    req_id = body.get("id")
    method = str(body.get("method") or "")
    params = body.get("params") or {}

    if method == "notifications/initialized":
        return None

    if method == "initialize":
        return {
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {
                "protocolVersion": "2024-11-05",
                "capabilities": {"tools": {}},
                "serverInfo": {"name": "personal-agent-mcp", "version": "0.4.0"},
            },
        }

    if method == "tools/list":
        return {"jsonrpc": "2.0", "id": req_id, "result": {"tools": MCP_TOOLS}}

    if method == "tools/call":
        name = str(params.get("name") or "")
        args: Dict[str, Any] = params.get("arguments") or {}

        if name == "notify_phone":
            text = str(args.get("text") or "").strip()
            if not text:
                return _rpc_error(req_id, -32602, "text is required")
            item = core.db.add_feed_item("notify", "来自 Antigravity 的通知", text)
            await core.hub.broadcast("feed.item", item)
            core.db.add_audit("mcp", "notify_phone", text[:120], "ok")
            return _tool_text(req_id, f"已通知手机（{item['id']}）")

        if name == "ask_phone":
            question = str(args.get("question") or "").strip()
            options: List[str] = [str(o) for o in (args.get("options") or ["approve", "deny"])]
            if not question:
                return _rpc_error(req_id, -32602, "question is required")
            apr = core.db.create_approval(
                task_id=None,
                tool="ask_phone",
                detail=question,
                options=options,
            )
            loop = asyncio.get_running_loop()
            fut: asyncio.Future[str] = loop.create_future()
            core.pending_ask_futures[apr["id"]] = fut
            await core.hub.broadcast("approval.created", apr)
            await core._broadcast_status()
            try:
                choice = await asyncio.wait_for(fut, timeout=600)
                core.db.add_audit("mcp", "ask_phone", question[:100], f"choice={choice}")
                return _tool_text(req_id, choice)
            except asyncio.TimeoutError:
                core.pending_ask_futures.pop(apr["id"], None)
                resolved = core.db.resolve_approval(apr["id"], "timeout", "timeout")
                await core.hub.broadcast("approval.resolved", resolved)
                await core._broadcast_status()
                return _tool_text(req_id, "timeout")

        if name == "send_file_to_phone":
            raw_path = str(args.get("path") or "").strip()
            src = Path(raw_path)
            if not raw_path or not src.exists() or not src.is_file():
                return _rpc_error(req_id, -32602, "File not found")
            if not _is_path_inside_projects(core, src):
                return _rpc_error(req_id, -32602, "File must be inside allowed project directories")

            FILES_DIR.mkdir(parents=True, exist_ok=True)
            dest = FILES_DIR / f"{uuid.uuid4().hex[:10]}_{src.name}"
            shutil.copy2(src, dest)
            ctype = mimetypes.guess_type(src.name)[0] or "application/octet-stream"
            f_rec = core.db.add_file(src.name, ctype, dest.stat().st_size, str(dest))
            feed_item = core.db.add_feed_item(
                "file",
                f"收到文件：{src.name}",
                f"大小：{dest.stat().st_size} 字节",
                ref=f_rec["id"],
            )
            await core.hub.broadcast("feed.item", feed_item)
            core.db.add_audit("mcp", "send_file_to_phone", src.name, f_rec["id"])
            return _tool_text(req_id, f"文件已发送到手机：{f_rec['id']}")

        if name == "desktop_windows":
            res = await asyncio.to_thread(desktop_ctl.list_windows)
            return _tool_text(req_id, json.dumps(res, ensure_ascii=False))

        if name == "desktop_launch":
            target = str(args.get("target") or "").strip()
            res = await asyncio.to_thread(desktop_ctl.launch_app, target)
            return _tool_text(req_id, json.dumps(res, ensure_ascii=False))

        if name == "desktop_focus":
            query = str(args.get("query") or "").strip()
            res = await asyncio.to_thread(desktop_ctl.focus_window, query)
            return _tool_text(req_id, json.dumps(res, ensure_ascii=False))

        if name == "desktop_read_ui":
            query = str(args.get("query") or "").strip()
            res = await asyncio.to_thread(desktop_ctl.read_window_ui, query)
            return _tool_text(req_id, json.dumps(res, ensure_ascii=False))

        if name == "desktop_paste_send":
            query = str(args.get("query") or "").strip()
            text = str(args.get("text") or "")
            press_enter = bool(args.get("press_enter", True))
            res = await asyncio.to_thread(desktop_ctl.paste_and_send, query, text, press_enter)
            return _tool_text(req_id, json.dumps(res, ensure_ascii=False))

        if name == "desktop_screenshot":
            res = await asyncio.to_thread(desktop_ctl.capture_screenshot)
            return _tool_text(req_id, json.dumps(res, ensure_ascii=False))

        return _rpc_error(req_id, -32601, f"Unknown tool: {name}")

    return _rpc_error(req_id, -32601, f"Method not found: {method}")


def _tool_text(req_id: Any, text: str) -> Dict[str, Any]:
    return {
        "jsonrpc": "2.0",
        "id": req_id,
        "result": {"content": [{"type": "text", "text": text}]},
    }


def _rpc_error(req_id: Any, code: int, message: str) -> Dict[str, Any]:
    return {"jsonrpc": "2.0", "id": req_id, "error": {"code": code, "message": message}}
