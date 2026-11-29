"""Personal Agent core: routing, concurrency-2 task queue, approvals, memory, panic, and WS hub."""

from __future__ import annotations

import asyncio
import json
import uuid
from typing import Any, Dict, List, Optional, Set

from fastapi import WebSocket

from agent.brain import Brain, TaskTurnResult
from agent.config import MEMORY_FILE, AgentConfig
from agent.db import AgentDB


class EventHub:
    def __init__(self) -> None:
        self._clients: Set[WebSocket] = set()
        self._lock = asyncio.Lock()

    async def connect(self, ws: WebSocket) -> None:
        await ws.accept()
        async with self._lock:
            self._clients.add(ws)

    async def disconnect(self, ws: WebSocket) -> None:
        async with self._lock:
            self._clients.discard(ws)

    async def broadcast(self, event: str, payload: Any) -> None:
        msg = json.dumps({"event": event, "payload": payload}, ensure_ascii=False)
        async with self._lock:
            clients = list(self._clients)
        dead: List[WebSocket] = []
        for ws in clients:
            try:
                await ws.send_text(msg)
            except Exception:
                dead.append(ws)
        if dead:
            async with self._lock:
                for ws in dead:
                    self._clients.discard(ws)


class AgentCore:
    def __init__(self, config: AgentConfig, db: AgentDB, brain: Brain) -> None:
        self.config = config
        self.db = db
        self.brain = brain
        self.hub = EventHub()

        self.agy_version: str = "unknown"
        self.paused: bool = False
        self.queue: asyncio.Queue[Dict[str, Any]] = asyncio.Queue()
        self.workers: List[asyncio.Task[None]] = []
        self.active_pids: Dict[str, int] = {}
        self.active_tasks: Set[str] = set()
        self.pending_ask_futures: Dict[str, asyncio.Future[str]] = {}
        self._main_turn_count: int = 0

    async def start(self) -> None:
        self.agy_version = await self.brain.get_version()
        # Recover any stale running/queued tasks from an unexpected restart
        for t in self.db.list_tasks(limit=100):
            if t["state"] == "running":
                self.db.update_task(t["id"], state="failed", result_summary="服务重启中断")
        for i in range(self.config.concurrency):
            self.workers.append(asyncio.create_task(self._worker_loop(i)))

    async def stop(self) -> None:
        for w in self.workers:
            w.cancel()
        for pid in list(self.active_pids.values()):
            await self.brain.cancel_pid(pid)
        self.workers.clear()

    def read_memory(self) -> str:
        if not MEMORY_FILE.exists():
            return ""
        return MEMORY_FILE.read_text(encoding="utf-8")

    def write_memory(self, content: str, client: str = "phone") -> str:
        MEMORY_FILE.parent.mkdir(parents=True, exist_ok=True)
        MEMORY_FILE.write_text(content, encoding="utf-8")
        self.db.add_audit(client, "memory.update", f"len={len(content)}", "ok")
        return content

    def get_status(self) -> Dict[str, Any]:
        tasks = self.db.list_tasks(limit=100)
        running_count = sum(1 for t in tasks if t["state"] == "running")
        queued_count = sum(1 for t in tasks if t["state"] == "queued")
        waiting_count = sum(1 for t in tasks if t["state"] == "waiting_approval")
        pending_approvals = len(self.db.list_approvals(state="pending"))
        return {
            "ok": True,
            "online": True,
            "paused": self.paused,
            "version": "0.4.0",
            "agy_version": self.agy_version,
            "concurrency": self.config.concurrency,
            "auto_approve": self.config.auto_approve,
            "running_tasks": running_count,
            "queued_tasks": queued_count,
            "waiting_approval_tasks": waiting_count,
            "pending_approvals": pending_approvals,
            "desktop_plugin_online": False,
            "projects": [{"name": k, "path": v} for k, v in self.config.projects.items()],
        }

    async def _broadcast_status(self) -> None:
        await self.hub.broadcast("status.changed", self.get_status())

    async def reset_chat(self, clear_messages: bool = True, client: str = "phone") -> Dict[str, Any]:
        main_conv = self.db.get_active_main_conversation()
        if main_conv:
            self.db.close_main_conversation(main_conv["id"])
        self._main_turn_count = 0
        deleted = self.db.clear_chat_messages() if clear_messages else 0
        self.db.add_audit(client, "chat.reset", f"clear={clear_messages},deleted={deleted}", "ok")
        if clear_messages:
            await self.hub.broadcast("chat.cleared", {"deleted": deleted})
        return {"ok": True, "deleted": deleted}

    async def start_new_conversation(self, client: str = "phone") -> Dict[str, Any]:
        self._main_turn_count = 0
        conv = self.db.create_main_conversation("新对话")
        self.db.add_audit(client, "conversation.new", conv["id"], "ok")
        await self.hub.broadcast("conversation.created", conv)
        return conv

    async def delete_conversation(self, conv_id: str, client: str = "phone") -> bool:
        ok = self.db.delete_main_conversation(conv_id)
        if ok:
            self.db.add_audit(client, "conversation.delete", conv_id, "ok")
            await self.hub.broadcast("conversation.deleted", {"id": conv_id})
        return ok

    async def handle_chat(
        self,
        text: str,
        attachments: Optional[List[str]] = None,
        conversation_id: Optional[str] = None,
        client: str = "phone",
        request_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        clean = text.strip()
        if attachments:
            att_note = "\n".join(f"[附件: {a}]" for a in attachments)
            clean = f"{clean}\n{att_note}".strip()

        main_conv = self.db.get_conversation(conversation_id) if conversation_id else None
        if not main_conv:
            main_conv = self.db.get_active_main_conversation()
        if not main_conv:
            main_conv = self.db.create_main_conversation("新对话")

        conv_id = main_conv["id"]
        if (main_conv.get("title") or "新对话") in {"新对话", "历史对话"}:
            short_title = clean.replace("\n", " ").strip()[:24] or "新对话"
            self.db.update_conversation_title(conv_id, short_title)

        user_msg = self.db.add_chat_message("user", clean, conversation_id=conv_id)
        await self.hub.broadcast("chat.message", user_msg)

        if self.paused:
            agent_msg = self.db.add_chat_message(
                "agent",
                "当前处于「急停暂停」状态，暂不派发新任务。请先在工作台点击恢复后再试。",
                process_summary="Agent 收到消息时处于暂停状态，未调用模型。",
                route_action="reply",
                conversation_id=conv_id,
            )
            await self.hub.broadcast("chat.message", agent_msg)
            return {"ok": True, "conversation_id": conv_id, "user_message": user_msg, "agent_message": agent_msg, "task": None}

        if self._main_turn_count >= self.config.max_main_turns:
            self._main_turn_count = 0

        all_tasks = self.db.list_tasks(limit=20)
        active_tasks = [
            t
            for t in all_tasks
            if t["state"] in {"queued", "running", "waiting_approval"}
        ]
        recent_tasks = [
            t
            for t in all_tasks
            if t["state"] in {"completed", "failed", "canceled"}
        ][:5]
        recent_msgs = self.db.list_chat_messages(limit=15, conversation_id=conv_id)

        activity: list[str] = []

        async def report(text: str) -> None:
            activity.append(text)
            if request_id:
                await self.hub.broadcast("chat.progress", {
                    "request_id": request_id, "conversation_id": conv_id, "text": "\n".join(activity),
                })

        try:
            memory = self.read_memory()
            decision = await self.brain.route(
                memory_text=memory,
                projects=self.config.projects,
                active_tasks=active_tasks,
                recent_tasks=recent_tasks,
                recent_messages=recent_msgs,
                message=clean,
                conversation_id=main_conv.get("agy_conversation_id"),
                on_step=report,
            )
            self._main_turn_count += 1
            if decision.conversation_id:
                self.db.upsert_main_conversation(main_conv["id"], decision.conversation_id)
        except Exception as exc:
            agent_msg = self.db.add_chat_message(
                "agent",
                f"大脑路由异常：{exc}",
                process_summary="\n".join([*activity, "请求模型失败"]),
                route_action="reply",
                conversation_id=conv_id,
            )
            await self.hub.broadcast("chat.message", agent_msg)
            self.db.add_audit(client, "chat", clean[:120], f"error:{exc}")
            return {"ok": True, "conversation_id": conv_id, "user_message": user_msg, "agent_message": agent_msg, "task": None}

        created_task: Optional[Dict[str, Any]] = None
        reply_text = decision.reply.strip()
        route_action = decision.action

        if route_action == "new_task":
            resolved = self.config.resolve_project(decision.project)
            if not resolved:
                route_action = "ask_user"
                proj_names = "、".join(self.config.projects.keys())
                reply_text = (
                    reply_text
                    or f"未能匹配到项目「{decision.project or '未指定'}」。请告诉我你要在哪个项目里操作（可选：{proj_names}）？"
                )
            else:
                proj_name, _ = resolved
                task_title = decision.task_title.strip() or clean[:36]
                task_prompt = decision.task_prompt.strip() or clean
                created_task = self.db.create_task(
                    task_title,
                    proj_name,
                    task_prompt,
                    state="queued",
                    chat_conversation_id=conv_id,
                )
                await self.queue.put({"task_id": created_task["id"], "prompt": task_prompt, "allow_rules": None})
                reply_text = reply_text or f"已在项目「{proj_name}」开出任务：{task_title}"
                await self.hub.broadcast("task.created", created_task)
                await self._broadcast_status()

        elif route_action == "add_to_task":
            target = self.db.get_task(decision.task_id) if decision.task_id else None
            if not target and active_tasks:
                target = active_tasks[0]
            if not target and recent_tasks:
                target = recent_tasks[0]
            if target:
                followup = decision.task_prompt.strip() or clean
                step = self.db.add_task_step(target["id"], f"收到补充要求：{followup[:120]}")
                await self.hub.broadcast("task.step", step)
                if target["state"] == "waiting_approval":
                    reply_text = reply_text or f"已记录补充要求到任务「{target['title']}」，等待你处理当前审批后继续。"
                else:
                    self.db.update_task(target["id"], state="queued")
                    await self.queue.put({"task_id": target["id"], "prompt": followup, "allow_rules": None})
                    reply_text = reply_text or f"已将补充要求发给任务「{target['title']}」。"
                created_task = self.db.get_task(target["id"])
                await self.hub.broadcast("task.updated", created_task)
                await self._broadcast_status()
            else:
                route_action = "ask_user"
                reply_text = reply_text or "没有找到要补充的任务，请说明要在哪个项目新建任务。"

        if not reply_text:
            reply_text = "收到。"

        if created_task:
            await report(f"已派给 {created_task['project']} · {created_task['title']}")
        elif route_action == "ask_user":
            await report("需要你补充信息后继续")
        elif decision.answer_basis:
            await report(decision.answer_basis)
        agent_msg = self.db.add_chat_message(
            "agent",
            reply_text,
            route_action=route_action,
            task_id=created_task["id"] if created_task else None,
            conversation_id=conv_id,
            process_summary="\n".join(activity),
        )
        await self.hub.broadcast("chat.message", agent_msg)
        self.db.add_audit(client, f"chat.{route_action}", clean[:120], "ok")
        return {
            "ok": True,
            "conversation_id": conv_id,
            "user_message": user_msg,
            "agent_message": agent_msg,
            "task": created_task,
        }

    async def send_task_followup(self, task_id: str, text: str, client: str = "phone") -> Dict[str, Any]:
        task = self.db.get_task(task_id)
        if not task:
            raise KeyError("任务不存在")
        if task["state"] == "running":
            raise ValueError("任务正在运行中，请等待当前步骤结束或先叫停。")
        if self.paused:
            raise ValueError("Agent 当前处于急停状态，请先恢复。")

        clean = text.strip()
        step = self.db.add_task_step(task_id, f"手机补充要求：{clean[:160]}")
        await self.hub.broadcast("task.step", step)

        updated = self.db.update_task(task_id, state="queued")
        await self.queue.put({"task_id": task_id, "prompt": clean, "allow_rules": None})
        await self.hub.broadcast("task.updated", updated)
        await self._broadcast_status()
        self.db.add_audit(client, "task.followup", f"{task_id}: {clean[:80]}", "queued")
        return updated

    def _task_chat_conv_id(self, task: Optional[Dict[str, Any]]) -> Optional[str]:
        if task and task.get("chat_conversation_id"):
            return str(task["chat_conversation_id"])
        active = self.db.get_active_main_conversation()
        return str(active["id"]) if active else None

    async def cancel_task(self, task_id: str, client: str = "phone") -> Dict[str, Any]:
        task = self.db.get_task(task_id)
        if not task:
            raise KeyError("任务不存在")
        pid = self.active_pids.pop(task_id, None)
        if pid:
            await self.brain.cancel_pid(pid)
        for apr in self.db.list_approvals(state="pending", task_id=task_id):
            resolved = self.db.resolve_approval(apr["id"], "denied", "deny")
            await self.hub.broadcast("approval.resolved", resolved)
        step = self.db.add_task_step(task_id, "已由手机端叫停")
        await self.hub.broadcast("task.step", step)
        updated = self.db.update_task(task_id, state="canceled", result_summary="任务已取消")
        agent_msg = self.db.add_chat_message(
            "agent",
            f"任务「{task['title']}」已由用户叫停取消。",
            route_action="task_canceled",
            task_id=task_id,
            conversation_id=self._task_chat_conv_id(task),
        )
        await self.hub.broadcast("chat.message", agent_msg)
        await self.hub.broadcast("task.updated", updated)
        await self._broadcast_status()
        self.db.add_audit(client, "task.cancel", task_id, "canceled")
        return updated

    async def _worker_loop(self, _worker_idx: int) -> None:
        while True:
            job = await self.queue.get()
            try:
                task_id = job["task_id"]
                task = self.db.get_task(task_id)
                if not task or task["state"] == "canceled" or self.paused:
                    continue
                await self._run_job(task, job["prompt"], job.get("allow_rules"))
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                task_id = job.get("task_id")
                if task_id:
                    updated = self.db.update_task(task_id, state="failed", result_summary=f"执行器异常: {exc}")
                    agent_msg = self.db.add_chat_message(
                        role="agent",
                        text=f"【任务失败】执行器异常: {exc}",
                        route_action="task_failed",
                        task_id=task_id,
                        conversation_id=self._task_chat_conv_id(updated),
                    )
                    await self.hub.broadcast("chat.message", agent_msg)
                    await self.hub.broadcast("task.updated", updated)
                    await self._broadcast_status()
            finally:
                self.queue.task_done()

    async def _run_job(
        self,
        task: Dict[str, Any],
        prompt: str,
        allow_rules: Optional[List[str]],
    ) -> None:
        task_id = task["id"]
        resolved = self.config.resolve_project(task["project"])
        if not resolved:
            err_msg = f"项目不在白名单: {task['project']}"
            updated = self.db.update_task(task_id, state="failed", result_summary=err_msg)
            agent_msg = self.db.add_chat_message(
                role="agent",
                text=f"【任务失败】{task['title']}\n\n{err_msg}",
                route_action="task_failed",
                task_id=task_id,
                conversation_id=self._task_chat_conv_id(task),
            )
            await self.hub.broadcast("chat.message", agent_msg)
            await self.hub.broadcast("task.updated", updated)
            await self._broadcast_status()
            return

        _, project_path = resolved
        self.active_tasks.add(task_id)
        updated = self.db.update_task(task_id, state="running")
        await self.hub.broadcast("task.updated", updated)
        await self._broadcast_status()

        async def on_init(cid: str) -> None:
            self.db.update_task(task_id, conversation_id=cid)

        async def on_step(summary: str) -> None:
            step = self.db.add_task_step(task_id, summary)
            await self.hub.broadcast("task.step", step)

        def on_pid(pid: Optional[int]) -> None:
            if pid is None:
                self.active_pids.pop(task_id, None)
            else:
                self.active_pids[task_id] = pid

        await on_step(f"开始任务 · {task['project']} / {task['title']}")
        result: TaskTurnResult = await self.brain.run_task_turn(
            project_path=project_path,
            prompt=prompt,
            conversation_id=task.get("conversation_id"),
            allow_rules=allow_rules,
            auto_approve=self.config.auto_approve,
            on_step=on_step,
            on_init=on_init,
            on_pid=on_pid,
        )
        self.active_tasks.discard(task_id)

        # If task was canceled while running, keep canceled state
        latest = self.db.get_task(task_id)
        if latest and latest["state"] == "canceled":
            return

        if result.status == "SOFT_DENIED":
            apr = self.db.create_approval(
                task_id=task_id,
                tool=result.denied_tool or "command",
                detail=result.denied_detail or "操作需要你确认放行",
                allow_rule=result.allow_rule or None,
            )
            updated = self.db.update_task(
                task_id,
                state="waiting_approval",
                conversation_id=result.conversation_id,
            )
            feed_item = self.db.add_feed_item(
                "notify",
                f"待你处理：{task['title']}",
                apr["detail"],
                ref=task_id,
            )
            agent_msg = self.db.add_chat_message(
                role="agent",
                text=f"【等待审批】任务「{task['title']}」需要你的确认：{apr['detail']}",
                route_action="waiting_approval",
                task_id=task_id,
                conversation_id=self._task_chat_conv_id(task),
            )
            await self.hub.broadcast("chat.message", agent_msg)
            await self.hub.broadcast("approval.created", apr)
            await self.hub.broadcast("task.updated", updated)
            await self.hub.broadcast("feed.item", feed_item)
            await self._broadcast_status()
            return

        if result.status == "SUCCESS":
            summary = result.response or "任务已完成"
            updated = self.db.update_task(
                task_id,
                state="completed",
                conversation_id=result.conversation_id,
                result_summary=summary,
            )
            feed_item = self.db.add_feed_item(
                "task",
                f"已完成：{task['title']}",
                summary[:300],
                ref=task_id,
            )
            agent_msg = self.db.add_chat_message(
                role="agent",
                text=f"【任务完成】{task['title']}\n\n{summary}",
                route_action="task_completed",
                task_id=task_id,
                conversation_id=self._task_chat_conv_id(task),
            )
            await self.hub.broadcast("chat.message", agent_msg)
            await self.hub.broadcast("task.updated", updated)
            await self.hub.broadcast("feed.item", feed_item)
            await self._broadcast_status()
            return

        err_msg = result.error or result.response or "任务执行失败"
        updated = self.db.update_task(
            task_id,
            state="failed",
            conversation_id=result.conversation_id,
            result_summary=err_msg,
        )
        feed_item = self.db.add_feed_item(
            "task",
            f"失败：{task['title']}",
            err_msg[:300],
            ref=task_id,
        )
        agent_msg = self.db.add_chat_message(
            role="agent",
            text=f"【任务失败】{task['title']}\n\n{err_msg}",
            route_action="task_failed",
            task_id=task_id,
            conversation_id=self._task_chat_conv_id(task),
        )
        await self.hub.broadcast("chat.message", agent_msg)
        await self.hub.broadcast("task.updated", updated)
        await self.hub.broadcast("feed.item", feed_item)
        await self._broadcast_status()

    async def resolve_approval(self, approval_id: str, decision: str, client: str = "phone") -> Dict[str, Any]:
        apr = self.db.get_approval(approval_id)
        if not apr:
            raise KeyError("审批项不存在")
        if apr["state"] != "pending":
            return apr

        is_deny = decision == "deny"
        next_state = "denied" if is_deny else "approved"
        resolved = self.db.resolve_approval(approval_id, next_state, decision)
        await self.hub.broadcast("approval.resolved", resolved)
        self.db.add_audit(client, "approval.resolve", f"{approval_id} -> {decision}", "ok")

        # Handle MCP ask_phone future if waiting
        fut = self.pending_ask_futures.pop(approval_id, None)
        if fut and not fut.done():
            fut.set_result(decision)
            await self._broadcast_status()
            return resolved

        # Handle task soft-denial resume
        task_id = apr.get("task_id")
        if task_id:
            task = self.db.get_task(task_id)
            if task and task["state"] == "waiting_approval":
                if is_deny:
                    step = self.db.add_task_step(task_id, f"用户拒绝了操作：{apr['detail'][:100]}")
                    await self.hub.broadcast("task.step", step)
                    updated = self.db.update_task(task_id, state="canceled", result_summary="用户拒绝了审批请求")
                    agent_msg = self.db.add_chat_message(
                        role="agent",
                        text=f"任务「{task['title']}」已被用户拒绝审批，已终止。",
                        route_action="task_canceled",
                        task_id=task_id,
                        conversation_id=self._task_chat_conv_id(task),
                    )
                    await self.hub.broadcast("chat.message", agent_msg)
                    await self.hub.broadcast("task.updated", updated)
                else:
                    allow_rules = [apr["allow_rule"]] if apr.get("allow_rule") else None
                    step = self.db.add_task_step(task_id, f"用户已同意：{apr['detail'][:100]}")
                    await self.hub.broadcast("task.step", step)
                    updated = self.db.update_task(task_id, state="queued")
                    agent_msg = self.db.add_chat_message(
                        role="agent",
                        text=f"已批准操作（{apr['detail']}），任务「{task['title']}」继续执行。",
                        route_action="add_to_task",
                        task_id=task_id,
                        conversation_id=self._task_chat_conv_id(task),
                    )
                    await self.hub.broadcast("chat.message", agent_msg)
                    await self.hub.broadcast("task.updated", updated)
                    await self.queue.put(
                        {
                            "task_id": task_id,
                            "prompt": f"用户已批准执行该操作（{apr['detail']}），请继续完成原任务。",
                            "allow_rules": allow_rules,
                        }
                    )
        await self._broadcast_status()
        return resolved

    async def panic_stop(self, client: str = "phone") -> Dict[str, Any]:
        self.paused = True
        # Drain queue
        while not self.queue.empty():
            try:
                self.queue.get_nowait()
                self.queue.task_done()
            except asyncio.QueueEmpty:
                break

        for pid in list(self.active_pids.values()):
            await self.brain.cancel_pid(pid)
        self.active_pids.clear()

        for t in self.db.list_tasks(limit=100):
            if t["state"] in {"queued", "running", "waiting_approval"}:
                self.db.add_task_step(t["id"], "触发急停：强制中止")
                updated = self.db.update_task(t["id"], state="canceled", result_summary="已通过急停中止")
                await self.hub.broadcast("task.updated", updated)

        for apr in self.db.list_approvals(state="pending"):
            resolved = self.db.resolve_approval(apr["id"], "denied", "deny")
            await self.hub.broadcast("approval.resolved", resolved)
            fut = self.pending_ask_futures.pop(apr["id"], None)
            if fut and not fut.done():
                fut.set_result("deny")

        feed_item = self.db.add_feed_item("notify", "急停已触发", "已终止所有进行中的 agy 进程并暂停接新任务。")
        await self.hub.broadcast("feed.item", feed_item)
        self.db.add_audit(client, "panic", "all active tasks", "stopped")
        await self._broadcast_status()
        return self.get_status()

    async def resume_after_panic(self, client: str = "phone") -> Dict[str, Any]:
        self.paused = False
        self.db.add_audit(client, "panic.resume", "resumed", "ok")
        await self._broadcast_status()
        return self.get_status()
