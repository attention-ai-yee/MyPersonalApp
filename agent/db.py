"""SQLite storage layer implementing Section 9.4 schema + files & push tables."""

from __future__ import annotations

import json
import sqlite3
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


class AgentDB:
    def __init__(self, db_path: Path) -> None:
        self.db_path = db_path
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._conn = sqlite3.connect(str(db_path), check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        self._init_schema()

    def _init_schema(self) -> None:
        with self._lock:
            self._conn.executescript(
                """
                PRAGMA journal_mode = WAL;
                PRAGMA foreign_keys = ON;

                CREATE TABLE IF NOT EXISTS chat_messages (
                    id TEXT PRIMARY KEY,
                    role TEXT NOT NULL,
                    text TEXT NOT NULL,
                    route_action TEXT,
                    task_id TEXT,
                    at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS conversations (
                    id TEXT PRIMARY KEY,
                    kind TEXT NOT NULL,
                    agy_conversation_id TEXT,
                    started_at TEXT NOT NULL,
                    closed_at TEXT
                );

                CREATE TABLE IF NOT EXISTS tasks (
                    id TEXT PRIMARY KEY,
                    title TEXT NOT NULL,
                    project TEXT NOT NULL,
                    prompt TEXT NOT NULL,
                    state TEXT NOT NULL,
                    conversation_id TEXT,
                    result_summary TEXT,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS task_steps (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    task_id TEXT NOT NULL,
                    seq INTEGER NOT NULL,
                    text TEXT NOT NULL,
                    at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS approvals (
                    id TEXT PRIMARY KEY,
                    task_id TEXT,
                    tool TEXT NOT NULL,
                    detail TEXT NOT NULL,
                    allow_rule TEXT,
                    options_json TEXT,
                    state TEXT NOT NULL,
                    decision TEXT,
                    created_at TEXT NOT NULL,
                    resolved_at TEXT
                );

                CREATE TABLE IF NOT EXISTS feed (
                    id TEXT PRIMARY KEY,
                    kind TEXT NOT NULL,
                    title TEXT NOT NULL,
                    body TEXT NOT NULL,
                    ref TEXT,
                    at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS audit_log (
                    id TEXT PRIMARY KEY,
                    at TEXT NOT NULL,
                    client TEXT NOT NULL,
                    action TEXT NOT NULL,
                    detail TEXT NOT NULL,
                    result TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS files (
                    id TEXT PRIMARY KEY,
                    filename TEXT NOT NULL,
                    content_type TEXT NOT NULL,
                    size INTEGER NOT NULL,
                    stored_path TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS push_subscriptions (
                    id TEXT PRIMARY KEY,
                    endpoint TEXT NOT NULL,
                    subscription_json TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );

                CREATE INDEX IF NOT EXISTS idx_chat_at ON chat_messages(at DESC);
                CREATE TABLE IF NOT EXISTS push_deliveries (
                    event_id TEXT NOT NULL, subscription_id TEXT NOT NULL REFERENCES push_subscriptions(id) ON DELETE CASCADE,
                    payload TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, next_try INTEGER NOT NULL DEFAULT 0,
                    PRIMARY KEY(event_id,subscription_id)
                );
                CREATE INDEX IF NOT EXISTS idx_tasks_updated ON tasks(updated_at DESC);
                CREATE INDEX IF NOT EXISTS idx_steps_task ON task_steps(task_id, seq);
                CREATE INDEX IF NOT EXISTS idx_feed_at ON feed(at DESC);
                """
            )
            self._conn.commit()
            self._migrate_conversations_schema()

    def _migrate_conversations_schema(self) -> None:
        with self._lock:
            for stmt in (
                "ALTER TABLE conversations ADD COLUMN title TEXT NOT NULL DEFAULT '新对话'",
                "ALTER TABLE conversations ADD COLUMN updated_at TEXT",
                "ALTER TABLE chat_messages ADD COLUMN conversation_id TEXT",
                "ALTER TABLE chat_messages ADD COLUMN process_summary TEXT",
                "ALTER TABLE tasks ADD COLUMN chat_conversation_id TEXT",
                "ALTER TABLE tasks ADD COLUMN pending_followup TEXT NOT NULL DEFAULT ''",
            ):
                try:
                    self._conn.execute(stmt)
                except sqlite3.OperationalError:
                    pass
            if "attachments_json" not in {row["name"] for row in self._conn.execute("PRAGMA table_info(chat_messages)")}:
                self._conn.execute("ALTER TABLE chat_messages ADD COLUMN attachments_json TEXT")
                self._recover_message_attachments()
            self._conn.execute(
                "UPDATE conversations SET updated_at = started_at WHERE updated_at IS NULL"
            )
            orphan = self._conn.execute(
                "SELECT COUNT(*) FROM chat_messages WHERE conversation_id IS NULL"
            ).fetchone()[0]
            if orphan > 0:
                row = self._conn.execute(
                    "SELECT id FROM conversations WHERE kind = 'main' ORDER BY started_at DESC LIMIT 1"
                ).fetchone()
                if row:
                    cid = row["id"]
                else:
                    cid = f"main_{uuid.uuid4().hex[:10]}"
                    now = utc_now()
                    self._conn.execute(
                        "INSERT INTO conversations (id, kind, agy_conversation_id, started_at, closed_at, title, updated_at) VALUES (?, 'main', NULL, ?, NULL, '历史对话', ?)",
                        (cid, now, now),
                    )
                self._conn.execute(
                    "UPDATE chat_messages SET conversation_id = ? WHERE conversation_id IS NULL",
                    (cid,),
                )
            self._conn.commit()

    def _recover_message_attachments(self) -> None:
        # Older versions stored the file IDs in the task prompt and filenames in its user message.
        rows = self._conn.execute("""
            SELECT m.*, t.prompt FROM chat_messages m JOIN tasks t ON t.id = (
                SELECT CASE WHEN a.role='agent' AND a.route_action='new_task' THEN a.task_id END
                FROM chat_messages a WHERE a.conversation_id=m.conversation_id
                AND a.rowid>m.rowid ORDER BY a.rowid LIMIT 1)
            WHERE m.role='user' AND instr(m.text, '📎 ')>0 AND t.chat_conversation_id=m.conversation_id
        """).fetchall()
        for row in rows:
            _, marker, raw = row["prompt"].partition("若无法读取，请明确说明。\n")
            if not marker:
                continue
            try:
                refs, _ = json.JSONDecoder().raw_decode(raw)
                paths = [Path(ref["路径"]) for ref in refs]
            except (ValueError, TypeError, KeyError):
                continue
            if any(p.parent.name != row["conversation_id"] for p in paths):
                continue
            files = [self._conn.execute("SELECT id,filename,content_type,size FROM files WHERE id=?", (p.stem,)).fetchone() for p in paths]
            if files and all(files) and row["text"].endswith("\n" + "\n".join("📎 " + f["filename"] for f in files)):
                self._conn.execute("UPDATE chat_messages SET attachments_json=? WHERE id=?",
                                   (json.dumps([dict(f) for f in files], ensure_ascii=False), row["id"]))

    def _rows_to_dicts(self, rows: List[sqlite3.Row]) -> List[Dict[str, Any]]:
        return [dict(r) for r in rows]

    # --- Conversations ---
    def get_active_main_conversation(self) -> Optional[Dict[str, Any]]:
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM conversations WHERE kind = 'main' AND closed_at IS NULL ORDER BY COALESCE(updated_at, started_at) DESC LIMIT 1"
            ).fetchone()
            return dict(row) if row else None

    def get_conversation(self, conv_id: str) -> Optional[Dict[str, Any]]:
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM conversations WHERE id = ?", (conv_id,)
            ).fetchone()
            return dict(row) if row else None

    def list_main_conversations(self, limit: int = 40) -> List[Dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT
                    c.id,
                    COALESCE(c.title, '新对话') AS title,
                    c.started_at,
                    COALESCE(c.updated_at, c.started_at) AS updated_at,
                    c.closed_at,
                    (SELECT COUNT(*) FROM chat_messages m WHERE m.conversation_id = c.id) AS message_count,
                    (SELECT m.text FROM chat_messages m WHERE m.conversation_id = c.id ORDER BY m.at DESC LIMIT 1) AS preview
                FROM conversations c
                WHERE c.kind = 'main'
                ORDER BY COALESCE(c.updated_at, c.started_at) DESC
                LIMIT ?
                """,
                (limit,),
            ).fetchall()
            return self._rows_to_dicts(rows)

    def create_main_conversation(self, title: str = "新对话") -> Dict[str, Any]:
        now = utc_now()
        cid = f"main_{uuid.uuid4().hex[:10]}"
        with self._lock:
            self._conn.execute(
                "INSERT INTO conversations (id, kind, agy_conversation_id, started_at, closed_at, title, updated_at) VALUES (?, 'main', NULL, ?, NULL, ?, ?)",
                (cid, now, title, now),
            )
            self._conn.commit()
            row = self._conn.execute("SELECT * FROM conversations WHERE id = ?", (cid,)).fetchone()
            return dict(row)

    def update_conversation_title(self, conv_id: str, title: str) -> None:
        with self._lock:
            self._conn.execute(
                "UPDATE conversations SET title = ?, updated_at = ? WHERE id = ?",
                (title[:40], utc_now(), conv_id),
            )
            self._conn.commit()

    def delete_main_conversation(self, conv_id: str) -> bool:
        with self._lock:
            self._conn.execute(
                "DELETE FROM chat_messages WHERE conversation_id = ?", (conv_id,)
            )
            cur = self._conn.execute(
                "DELETE FROM conversations WHERE id = ? AND kind = 'main'", (conv_id,)
            )
            self._conn.commit()
            return (cur.rowcount or 0) > 0

    def upsert_main_conversation(self, conv_id: str, agy_conversation_id: Optional[str]) -> Dict[str, Any]:
        now = utc_now()
        with self._lock:
            existing = self._conn.execute(
                "SELECT * FROM conversations WHERE id = ?", (conv_id,)
            ).fetchone()
            if existing:
                if agy_conversation_id:
                    self._conn.execute(
                        "UPDATE conversations SET agy_conversation_id = ?, updated_at = ? WHERE id = ?",
                        (agy_conversation_id, now, conv_id),
                    )
                    self._conn.commit()
                row = self._conn.execute("SELECT * FROM conversations WHERE id = ?", (conv_id,)).fetchone()
                return dict(row)
            self._conn.execute(
                "INSERT INTO conversations (id, kind, agy_conversation_id, started_at, closed_at, title, updated_at) VALUES (?, 'main', ?, ?, NULL, '新对话', ?)",
                (conv_id, agy_conversation_id, now, now),
            )
            self._conn.commit()
            row = self._conn.execute("SELECT * FROM conversations WHERE id = ?", (conv_id,)).fetchone()
            return dict(row)

    def close_main_conversation(self, conv_id: str) -> None:
        with self._lock:
            self._conn.execute(
                "UPDATE conversations SET closed_at = ? WHERE id = ?",
                (utc_now(), conv_id),
            )
            self._conn.commit()

    def create_task_conversation(self, agy_conversation_id: Optional[str]) -> str:
        cid = f"conv_{uuid.uuid4().hex[:12]}"
        with self._lock:
            self._conn.execute(
                "INSERT INTO conversations (id, kind, agy_conversation_id, started_at, closed_at) VALUES (?, 'task', ?, ?, NULL)",
                (cid, agy_conversation_id, utc_now()),
            )
            self._conn.commit()
        return cid

    # --- Chat Messages ---
    def add_chat_message(
        self,
        role: str,
        text: str,
        route_action: Optional[str] = None,
        task_id: Optional[str] = None,
        conversation_id: Optional[str] = None,
        process_summary: Optional[str] = None,
        files: Optional[List[Dict[str, Any]]] = None,
    ) -> Dict[str, Any]:
        now = utc_now()
        attachments = [{k: f[k] for k in ("id", "filename", "content_type", "size")} for f in files or []]
        msg = {
            "id": f"msg_{uuid.uuid4().hex[:12]}",
            "role": role,
            "attachments": attachments,
            "process_summary": process_summary,
            "text": text,
            "route_action": route_action,
            "task_id": task_id,
            "conversation_id": conversation_id,
            "at": now,
        }
        with self._lock:
            self._conn.execute(
                "INSERT INTO chat_messages (id, role, text, route_action, task_id, conversation_id, at, process_summary, attachments_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (msg["id"], role, text, route_action, task_id, conversation_id, now, process_summary,
                 json.dumps(attachments, ensure_ascii=False) if attachments else None),
            )
            if role == "agent" and task_id and route_action in {"task_completed", "task_failed", "waiting_approval"}:
                title, _, body = text.partition("\n")
                self._queue_push(msg["id"], title, body, task_id, conversation_id)
            if conversation_id:
                self._conn.execute(
                    "UPDATE conversations SET updated_at = ? WHERE id = ?",
                    (now, conversation_id),
                )
            self._conn.commit()
        return msg

    def list_chat_messages(
        self,
        limit: int = 60,
        cursor: Optional[str] = None,
        conversation_id: Optional[str] = None,
    ) -> List[Dict[str, Any]]:
        with self._lock:
            if conversation_id and cursor:
                rows = self._conn.execute(
                    "SELECT * FROM chat_messages WHERE conversation_id = ? AND at < ? ORDER BY at DESC LIMIT ?",
                    (conversation_id, cursor, limit),
                ).fetchall()
            elif conversation_id:
                rows = self._conn.execute(
                    "SELECT * FROM chat_messages WHERE conversation_id = ? ORDER BY at DESC LIMIT ?",
                    (conversation_id, limit),
                ).fetchall()
            elif cursor:
                rows = self._conn.execute(
                    "SELECT * FROM chat_messages WHERE at < ? ORDER BY at DESC LIMIT ?",
                    (cursor, limit),
                ).fetchall()
            else:
                rows = self._conn.execute(
                    "SELECT * FROM chat_messages ORDER BY at DESC LIMIT ?",
                    (limit,),
                ).fetchall()
        items = self._rows_to_dicts(rows)
        for item in items:
            item["attachments"] = json.loads(item.pop("attachments_json") or "[]")
        items.reverse()
        return items

    def clear_chat_messages(self) -> int:
        with self._lock:
            cur = self._conn.execute("DELETE FROM chat_messages")
            self._conn.commit()
            return int(cur.rowcount or 0)

    def delete_chat_message(self, msg_id: str) -> bool:
        with self._lock:
            cur = self._conn.execute("DELETE FROM chat_messages WHERE id = ?", (msg_id,))
            self._conn.commit()
            return (cur.rowcount or 0) > 0

    # --- Tasks & Steps ---
    def create_task(
        self,
        title: str,
        project: str,
        prompt: str,
        state: str = "queued",
        chat_conversation_id: Optional[str] = None,
        workbench_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        now = utc_now()
        if workbench_id:
            chat_conversation_id = "main_" + workbench_id
        task = {
            "id": workbench_id or f"task_{uuid.uuid4().hex[:10]}",
            "title": title.strip()[:80] or "未命名任务",
            "project": project,
            "prompt": prompt,
            "state": state,
            "conversation_id": None,
            "chat_conversation_id": chat_conversation_id,
            "result_summary": None,
            "created_at": now,
            "updated_at": now,
        }
        with self._lock, self._conn:
            if workbench_id:
                self._conn.execute(
                    "INSERT INTO conversations (id,kind,title,started_at,updated_at) VALUES (?, 'main', ?, ?, ?)",
                    (chat_conversation_id, task["title"], now, now),
                )
            self._conn.execute(
                """
                INSERT INTO tasks (id, title, project, prompt, state, conversation_id, chat_conversation_id, result_summary, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    task["id"],
                    task["title"],
                    task["project"],
                    task["prompt"],
                    task["state"],
                    task["conversation_id"],
                    task["chat_conversation_id"],
                    task["result_summary"],
                    task["created_at"],
                    task["updated_at"],
                ),
            )
            self._conn.commit()
        return task

    def append_followup(self, task_id: str, text: str) -> None:
        with self._lock, self._conn:
            self._conn.execute(
                "UPDATE tasks SET pending_followup = pending_followup || char(10) || ? WHERE id = ?",
                (text, task_id),
            )

    def workbench_tasks(self, day) -> List[Dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT id,title,project,state,chat_conversation_id FROM tasks WHERE id GLOB ? ORDER BY created_at DESC",
                (f"wb_{day:%Y%m%d}_*",),
            ).fetchall()
        return self._rows_to_dicts(rows)

    def get_task(self, task_id: str) -> Optional[Dict[str, Any]]:
        with self._lock:
            row = self._conn.execute("SELECT * FROM tasks WHERE id = ?", (task_id,)).fetchone()
            return dict(row) if row else None

    def list_tasks(self, state: Optional[str] = None, limit: int = 50) -> List[Dict[str, Any]]:
        with self._lock:
            if state:
                rows = self._conn.execute(
                    "SELECT * FROM tasks WHERE state = ? ORDER BY updated_at DESC LIMIT ?",
                    (state, limit),
                ).fetchall()
            else:
                rows = self._conn.execute(
                    "SELECT * FROM tasks ORDER BY updated_at DESC LIMIT ?",
                    (limit,),
                ).fetchall()
        return self._rows_to_dicts(rows)

    def update_task(
        self,
        task_id: str,
        *,
        state: Optional[str] = None,
        conversation_id: Optional[str] = None,
        result_summary: Optional[str] = None,
    ) -> Optional[Dict[str, Any]]:
        fields: List[str] = ["updated_at = ?"]
        vals: List[Any] = [utc_now()]
        if state is not None:
            fields.append("state = ?")
            vals.append(state)
            if state in {"running", "canceled"}:
                fields.append("pending_followup = ''")
        if conversation_id is not None:
            fields.append("conversation_id = ?")
            vals.append(conversation_id)
        if result_summary is not None:
            fields.append("result_summary = ?")
            vals.append(result_summary)
        vals.append(task_id)
        with self._lock:
            self._conn.execute(f"UPDATE tasks SET {', '.join(fields)} WHERE id = ?", vals)
            self._conn.commit()
            row = self._conn.execute("SELECT * FROM tasks WHERE id = ?", (task_id,)).fetchone()
            return dict(row) if row else None

    def add_task_step(self, task_id: str, text: str) -> Dict[str, Any]:
        now = utc_now()
        with self._lock:
            row = self._conn.execute(
                "SELECT COALESCE(MAX(seq), 0) AS max_seq FROM task_steps WHERE task_id = ?",
                (task_id,),
            ).fetchone()
            seq = int(row["max_seq"]) + 1
            cur = self._conn.execute(
                "INSERT INTO task_steps (task_id, seq, text, at) VALUES (?, ?, ?, ?)",
                (task_id, seq, text, now),
            )
            self._conn.execute("UPDATE tasks SET updated_at = ? WHERE id = ?", (now, task_id))
            self._conn.commit()
            return {"id": cur.lastrowid, "task_id": task_id, "seq": seq, "text": text, "at": now}

    def list_task_steps(self, task_id: str) -> List[Dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM task_steps WHERE task_id = ? ORDER BY seq ASC",
                (task_id,),
            ).fetchall()
        return self._rows_to_dicts(rows)

    # --- Approvals ---
    def create_approval(
        self,
        *,
        task_id: Optional[str],
        tool: str,
        detail: str,
        allow_rule: Optional[str] = None,
        options: Optional[List[str]] = None,
    ) -> Dict[str, Any]:
        item = {
            "id": f"apr_{uuid.uuid4().hex[:10]}",
            "task_id": task_id,
            "tool": tool,
            "detail": detail,
            "allow_rule": allow_rule,
            "options_json": json.dumps(options, ensure_ascii=False) if options else None,
            "state": "pending",
            "decision": None,
            "created_at": utc_now(),
            "resolved_at": None,
        }
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO approvals (id, task_id, tool, detail, allow_rule, options_json, state, decision, created_at, resolved_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    item["id"],
                    item["task_id"],
                    item["tool"],
                    item["detail"],
                    item["allow_rule"],
                    item["options_json"],
                    item["state"],
                    item["decision"],
                    item["created_at"],
                    item["resolved_at"],
                ),
            )
            if not task_id:
                self._queue_push(item["id"], "Agent 需要你确认", detail, None, None)
            self._conn.commit()
        return item

    def get_approval(self, approval_id: str) -> Optional[Dict[str, Any]]:
        with self._lock:
            row = self._conn.execute("SELECT * FROM approvals WHERE id = ?", (approval_id,)).fetchone()
            return dict(row) if row else None

    def list_approvals(self, state: Optional[str] = None, task_id: Optional[str] = None) -> List[Dict[str, Any]]:
        clauses: List[str] = []
        params: List[Any] = []
        if state:
            clauses.append("state = ?")
            params.append(state)
        if task_id:
            clauses.append("task_id = ?")
            params.append(task_id)
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        with self._lock:
            rows = self._conn.execute(
                f"SELECT * FROM approvals {where} ORDER BY created_at DESC LIMIT 100",
                params,
            ).fetchall()
        return self._rows_to_dicts(rows)

    def resolve_approval(self, approval_id: str, state: str, decision: str) -> Optional[Dict[str, Any]]:
        now = utc_now()
        with self._lock:
            self._conn.execute(
                "UPDATE approvals SET state = ?, decision = ?, resolved_at = ? WHERE id = ?",
                (state, decision, now, approval_id),
            )
            self._conn.commit()
            row = self._conn.execute("SELECT * FROM approvals WHERE id = ?", (approval_id,)).fetchone()
            return dict(row) if row else None

    # --- Feed ---
    def add_feed_item(self, kind: str, title: str, body: str, ref: Optional[str] = None) -> Dict[str, Any]:
        item = {
            "id": f"feed_{uuid.uuid4().hex[:10]}",
            "kind": kind,
            "title": title,
            "body": body,
            "ref": ref,
            "at": utc_now(),
        }
        with self._lock:
            self._conn.execute(
                "INSERT INTO feed (id, kind, title, body, ref, at) VALUES (?, ?, ?, ?, ?, ?)",
                (item["id"], item["kind"], item["title"], item["body"], item["ref"], item["at"]),
            )
            self._conn.commit()
        return item

    def list_feed(self, limit: int = 50, cursor: Optional[str] = None) -> List[Dict[str, Any]]:
        with self._lock:
            if cursor:
                rows = self._conn.execute(
                    "SELECT * FROM feed WHERE at < ? ORDER BY at DESC LIMIT ?",
                    (cursor, limit),
                ).fetchall()
            else:
                rows = self._conn.execute(
                    "SELECT * FROM feed ORDER BY at DESC LIMIT ?",
                    (limit,),
                ).fetchall()
        return self._rows_to_dicts(rows)

    # --- Audit Log ---
    def add_audit(self, client: str, action: str, detail: str, result: str) -> Dict[str, Any]:
        item = {
            "id": f"aud_{uuid.uuid4().hex[:10]}",
            "at": utc_now(),
            "client": client,
            "action": action,
            "detail": detail,
            "result": result,
        }
        with self._lock:
            self._conn.execute(
                "INSERT INTO audit_log (id, at, client, action, detail, result) VALUES (?, ?, ?, ?, ?, ?)",
                (item["id"], item["at"], item["client"], item["action"], item["detail"], item["result"]),
            )
            self._conn.commit()
        return item

    def list_audit(self, limit: int = 100) -> List[Dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM audit_log ORDER BY at DESC LIMIT ?",
                (limit,),
            ).fetchall()
        return self._rows_to_dicts(rows)

    # --- Files & Push ---
    def add_file(self, filename: str, content_type: str, size: int, stored_path: str) -> Dict[str, Any]:
        item = {
            "id": f"file_{uuid.uuid4().hex[:12]}",
            "filename": filename,
            "content_type": content_type,
            "size": size,
            "stored_path": stored_path,
            "created_at": utc_now(),
        }
        with self._lock:
            self._conn.execute(
                "INSERT INTO files (id, filename, content_type, size, stored_path, created_at) VALUES (?, ?, ?, ?, ?, ?)",
                (item["id"], item["filename"], item["content_type"], item["size"], item["stored_path"], item["created_at"]),
            )
            self._conn.commit()
        return item

    def get_file(self, file_id: str) -> Optional[Dict[str, Any]]:
        with self._lock:
            row = self._conn.execute("SELECT * FROM files WHERE id = ?", (file_id,)).fetchone()
            return dict(row) if row else None

    def save_push_subscription(self, endpoint: str, subscription: Dict[str, Any]) -> Dict[str, Any]:
        pid = f"push_{uuid.uuid4().hex[:10]}"
        now = utc_now()
        with self._lock:
            existing = self._conn.execute("SELECT id FROM push_subscriptions WHERE endpoint = ?", (endpoint,)).fetchone()
            if existing:
                self._conn.execute("UPDATE push_subscriptions SET subscription_json = ? WHERE id = ?", (json.dumps(subscription), existing["id"]))
                self._conn.commit()
                return {"id": existing["id"]}
            self._conn.execute(
                "INSERT INTO push_subscriptions (id, endpoint, subscription_json, created_at) VALUES (?, ?, ?, ?)",
                (pid, endpoint, json.dumps(subscription), now),
            )
            self._conn.commit()
        return {"id": pid, "endpoint": endpoint, "created_at": now}

    def _queue_push(self, event_id, title, body, task_id, conversation_id):
        payload = json.dumps({"id": event_id, "title": title[:100], "body": body.strip()[:180],
                              "task": task_id, "conversation": conversation_id}, ensure_ascii=False)
        self._conn.execute("INSERT OR IGNORE INTO push_deliveries(event_id,subscription_id,payload) "
                           "SELECT ?,id,? FROM push_subscriptions", (event_id, payload))

    def due_push(self):
        with self._lock:
            return self._rows_to_dicts(self._conn.execute(
                "SELECT d.*,s.subscription_json FROM push_deliveries d JOIN push_subscriptions s "
                "ON s.id=d.subscription_id WHERE next_try<=unixepoch() ORDER BY next_try,d.rowid LIMIT 12").fetchall())

    def finish_push(self, row, *, retry=False):
        with self._lock, self._conn:
            key = (row["event_id"], row["subscription_id"])
            if retry and row["attempts"] < 6:
                self._conn.execute("UPDATE push_deliveries SET attempts=attempts+1,next_try=unixepoch()+? "
                                   "WHERE event_id=? AND subscription_id=?", (15 * 2**row["attempts"], *key))
            else:
                self._conn.execute("DELETE FROM push_deliveries WHERE event_id=? AND subscription_id=?", key)

    def remove_push(self, endpoint):
        with self._lock, self._conn:
            self._conn.execute("DELETE FROM push_subscriptions WHERE endpoint=?", (endpoint,))
