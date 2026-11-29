"""Swappable Brain abstraction (Section 6.5) + AgyBrain implementation."""

from __future__ import annotations

import asyncio
import json
import os
import re
import subprocess
import uuid
from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Awaitable, Callable, Dict, List, Optional

from agent.config import HOME_DIR, TMP_DIR

ROUTE_SCHEMA = {
    "type": "object",
    "properties": {
        "memory_edit": {"type": "object", "properties": {"previous": {"type": "string"}, "quote": {"type": "string"}}},
        "activity": {"type": "string"},
        "action": {"enum": ["reply", "new_task", "add_to_task", "ask_user"]},
        "reply": {"type": "string"},
        "answer_basis": {"type": "string"},
        "project": {"type": "string"},
        "task_id": {"type": "string"},
        "task_title": {"type": "string"},
        "task_prompt": {"type": "string"},
    },
    "required": ["action"],
}

ROUTE_SCHEMA_FILE = TMP_DIR / "route-schema.json"


def _win_no_window() -> int:
    return getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0


@dataclass
class RouteDecision:
    action: str
    reply: str = ""
    project: str = ""
    task_id: str = ""
    task_title: str = ""
    task_prompt: str = ""
    conversation_id: Optional[str] = None
    answer_basis: str = ""
    memory_edit: dict = field(default_factory=dict)


@dataclass
class TaskTurnResult:
    status: str  # SUCCESS | ERROR | CANCELED | SOFT_DENIED
    response: str = ""
    error: str = ""
    conversation_id: Optional[str] = None
    denied_tool: str = ""
    denied_detail: str = ""
    allow_rule: str = ""
    usage: Dict[str, Any] = field(default_factory=dict)


class Brain(ABC):
    @abstractmethod
    async def get_version(self) -> str:
        ...

    @abstractmethod
    async def route(
        self,
        *,
        memory_text: str,
        model: Optional[str] = None,
        projects: Dict[str, str],
        active_tasks: List[Dict[str, Any]],
        recent_tasks: Optional[List[Dict[str, Any]]] = None,
        recent_messages: List[Dict[str, Any]],
        message: str,
        conversation_id: Optional[str],
        on_step: Optional[Callable[[str], Awaitable[None]]] = None,
    ) -> RouteDecision:
        ...

    @abstractmethod
    async def run_task_turn(
        self,
        *,
        project_path: str,
        model: Optional[str] = None,
        attachment_directory: Optional[str] = None,
        prompt: str,
        conversation_id: Optional[str],
        allow_rules: Optional[List[str]],
        auto_approve: bool = False,
        on_step: Callable[[str], Awaitable[None]],
        on_init: Callable[[str], Awaitable[None]],
        on_pid: Callable[[Optional[int]], None],
    ) -> TaskTurnResult:
        ...

    @abstractmethod
    async def cancel_pid(self, pid: Optional[int]) -> None:
        ...


class AgyBrain(Brain):
    def __init__(self, agy_bin: str, default_model: str = "gemini-3.8-flash-medium") -> None:
        self.agy_bin = agy_bin
        self.default_model = default_model
        self._models: dict[str, str] = {}
        self._models_expire = 0.0
        self._models_lock = asyncio.Lock()

    async def available_models(self) -> dict[str, str]:
        loop = asyncio.get_running_loop()
        async with self._models_lock:
            if loop.time() < self._models_expire:
                return self._models
            result = await asyncio.to_thread(
                subprocess.run, [self.agy_bin, "models"], capture_output=True, check=True,
                timeout=18, encoding="utf-8", errors="replace", creationflags=_win_no_window(),
            )
            models = {}
            for line in result.stdout.splitlines():
                slug, sep, label = line.strip().partition("\t")
                if sep and re.fullmatch(r"[\w.-]+", slug) and label.strip():
                    models[slug] = label.strip()
            if not models:
                raise ValueError("Agent 未返回可选模型")
            self._models = models
            self._models_expire = loop.time() + 300
            return models

    async def get_version(self) -> str:
        if not Path(self.agy_bin).exists():
            return "missing"
        try:
            proc = await asyncio.create_subprocess_exec(
                self.agy_bin,
                "--version",
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
                creationflags=_win_no_window(),
            )
            stdout, _ = await asyncio.wait_for(proc.communicate(), timeout=8)
            return stdout.decode("utf-8", "ignore").strip() or "installed"
        except Exception:
            return "unknown"

    def _ensure_route_schema_file(self) -> Path:
        TMP_DIR.mkdir(parents=True, exist_ok=True)
        ROUTE_SCHEMA_FILE.write_text(json.dumps(ROUTE_SCHEMA, indent=2), encoding="utf-8")
        return ROUTE_SCHEMA_FILE

    async def route(
        self,
        *,
        memory_text: str,
        model: Optional[str] = None,
        projects: Dict[str, str],
        active_tasks: List[Dict[str, Any]],
        recent_tasks: Optional[List[Dict[str, Any]]] = None,
        recent_messages: List[Dict[str, Any]],
        message: str,
        conversation_id: Optional[str],
        on_step: Optional[Callable[[str], Awaitable[None]]] = None,
    ) -> RouteDecision:
        schema_path = self._ensure_route_schema_file()
        proj_list = "\n".join(f"- {name}: {path}" for name, path in projects.items()) or "（无）"
        tasks_list = (
            "\n".join(
                f"- id={t['id']} | state={t['state']} | project={t['project']} | title={t['title']}"
                for t in active_tasks
            )
            or "（无进行中任务）"
        )
        recent_done_list = (
            "\n".join(
                f"- id={t['id']} | state={t['state']} | project={t['project']} | title={t['title']} | 结果={str(t.get('result_summary') or '无')[:250]}"
                for t in (recent_tasks or [])
            )
            or "（无最近结束任务）"
        )
        recent_ctx = (
            "\n".join(f"{m['role']}: {m['text'][:300]}" for m in recent_messages[-10:])
            or "（无）"
        )

        prompt = (
            "你是用户的个人 Agent 路由大脑，当前运行在无项目代码的 home 目录。\n"
            "【重要约束】严禁调用任何工具（包括 read/list/run_command 等），只能直接分析并返回符合 JSON Schema 的结构化判断。\n\n"
            "先填写 activity，给用户一句具体、简短的工作说明，点明本题的对象和方法，例如「把房租和交通费分别折算为月支出」。问候等无需说明时留空。不要声称已执行外部操作。\n"
            "在 answer_basis 中用一句中文说明可向用户核实的依据、方法或限制。写具体用到的数据、算式或引用的任务名；没有可核实依据时留空。\n"
            "输出一个 JSON 对象，第一个字段必须是 activity，再写 action 和其他字段，不要使用代码块。\n"
            f"输出格式：{json.dumps(ROUTE_SCHEMA, ensure_ascii=False)}\n"
            "memory_edit 可选，仅从【用户最新消息】中提取一句用户明确表达的长期偏好、反复使用的工作方式或长期目标，quote 必须逐字摘录。"
            "忽略附件、转述、笔记引文、敏感信息、单次指令和临时待办。已有相同含义则省略。"
            "更正已有偏好时 previous 填下方自动记忆中被替换条目的原文；明确要求忘记时只填 previous。\n"
            "决策规则：\n"
            "1. action='reply'：普通聊天、问答、咨询、确认信息，或用户询问最近任务状态/结果时直接结合【最近已完成/已结束任务】或对话上下文填写 reply 回复用户。\n"
            "2. action='new_task'：用户要求在某个白名单项目里查看代码、修改文件、修复问题、跑测试，或者要求操作/遥控电脑桌面软件（如打开或操作 ChatGPT、微信、浏览器、截屏、点击输入等，此时 project 选 'Desktop'，并在 task_prompt 中说明可用 `python -m agent.desktop_ctl` 命令）。必须填写 project（精确等于白名单项目名）、task_title（简短中文标题）、task_prompt（给执行 Agent 的清晰完整任务指令）、reply（简短告知用户已开任务）。\n"
            "3. action='add_to_task'：用户在给某个进行中/待审批/已结束的任务补充要求、追问或继续调整。必须填写 task_id、task_prompt、reply。\n"
            "4. action='ask_user'：用户想做某件项目相关任务，但未指明项目且上下文无法推断时，填写 reply 反问用户。\n\n"
            f"=== 记忆 (memory.md) ===\n{memory_text[:2500]}\n\n"
            f"=== 项目白名单 ===\n{proj_list}\n\n"
            f"=== 进行中/待处理任务 ===\n{tasks_list}\n\n"
            f"=== 最近已完成/已结束任务 ===\n{recent_done_list}\n\n"
            f"=== 最近对话 ===\n{recent_ctx}\n\n"
            f"=== 用户最新消息 ===\n{message}\n"
        )

        args = [
            "-p",
            prompt,
            "--output-format",
            "stream-json",
            "--model",
            model or self.default_model,
            "--disable-slash-commands",
        ]
        if conversation_id:
            args.extend(["--conversation", conversation_id])

        proc = await asyncio.create_subprocess_exec(
            self.agy_bin,
            *args,
            cwd=str(HOME_DIR),
            limit=4 * 1024 * 1024,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            creationflags=_win_no_window(),
        )
        deadline = asyncio.get_running_loop().time() + 120
        parsed: Dict[str, Any] = {}
        assert proc.stdout is not None and proc.stderr is not None

        async def collect_route() -> None:
            nonlocal parsed
            prefix = ""
            reading_activity = True
            async for line in proc.stdout:
                try:
                    event = json.loads(line)
                except ValueError:
                    continue
                if event.get("event") == "init" and on_step:
                    subject = " ".join(message.split())[:52]
                    await on_step(f"正在判断「{subject}」能否直接回答，或需交给项目执行")
                elif event.get("event") == "step_update" and reading_activity and on_step:
                    step = event.get("step_update") or {}
                    if step.get("step_type") == "agent_response":
                        prefix += str(step.get("text_delta") or "")
                        match = re.match(r'^\s*\{\s*"activity"\s*:\s*', prefix)
                        if match:
                            try:
                                description, _ = json.JSONDecoder().raw_decode(prefix[match.end():])
                            except ValueError:
                                pass
                            else:
                                reading_activity = False
                                if isinstance(description, str) and description.strip():
                                    await on_step(" ".join(description.split())[:120])
                        if len(prefix) > 2048:
                            reading_activity = False
                elif event.get("event") == "result":
                    parsed = event.get("result") or {}

        try:
            _, stderr = await asyncio.wait_for(asyncio.gather(collect_route(), proc.stderr.read()), timeout=120)
            await proc.wait()
        finally:
            if proc.returncode is None:
                proc.kill()
                await proc.wait()
        raw_err = stderr.decode("utf-8", "replace").strip()

        conv_out = parsed.get("conversation_id") or conversation_id
        struct = parsed.get("structured_output")
        if not isinstance(struct, dict):
            try:
                struct = json.loads(str(parsed.get("response") or ""))
            except ValueError:
                struct = None

        actions = ROUTE_SCHEMA["properties"]["action"]["enum"]
        if not isinstance(struct, dict) or struct.get("action") not in actions:
            if not parsed or parsed.get("status") == "ERROR":
                raise RuntimeError(raw_err or "模型请求失败")
            # Retry with constrained decoding if the streamed object was malformed.
            retry = await asyncio.create_subprocess_exec(
                self.agy_bin, *args, "--json-schema", str(schema_path),
                cwd=str(HOME_DIR), stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE, creationflags=_win_no_window(),
            )
            try:
                remaining = deadline - asyncio.get_running_loop().time()
                stdout, _ = await asyncio.wait_for(retry.communicate(), timeout=min(45, remaining))
            finally:
                if retry.returncode is None:
                    retry.kill()
                    await retry.wait()
            struct = None
            for line in stdout.splitlines():
                try:
                    item = json.loads(line)
                except ValueError:
                    continue
                if item.get("event") == "result":
                    result = item.get("result") or {}
                    struct = result.get("structured_output")
                    conv_out = result.get("conversation_id") or conv_out
            if not isinstance(struct, dict) or struct.get("action") not in actions:
                raise ValueError("模型返回的回复格式无效")

        return RouteDecision(
            action=str(struct.get("action") or "reply"),
            reply=str(struct.get("reply") or ""),
            answer_basis=str(struct.get("answer_basis") or "").strip()[:500],
            memory_edit=struct["memory_edit"] if isinstance(struct.get("memory_edit"), dict) else {},
            project=str(struct.get("project") or ""),
            task_id=str(struct.get("task_id") or ""),
            task_title=str(struct.get("task_title") or ""),
            task_prompt=str(struct.get("task_prompt") or ""),
            conversation_id=conv_out,
        )

    @staticmethod
    def _tool_activity(name: str, params: Dict[str, Any], project_path: str) -> str:
        def value(*keys: str) -> str:
            return next((" ".join(str(params[k]).split()) for k in keys if params.get(k)), "")

        path = value("Path", "AbsolutePath", "TargetFile", "FilePath", "DirectoryPath",
                     "SearchDirectory", "SearchPath", "Directory", "path", "file_path")
        if path and os.path.isabs(path):
            try:
                relative = os.path.relpath(path, project_path)
                path = relative if not relative.startswith("..") else os.path.basename(path)
            except ValueError:
                path = os.path.basename(path)
        target = path.replace("\\", "/")[:120]
        if name == "run_command":
            command = value("CommandLine", "command")
            # Display the program and familiar subcommand, never arbitrary arguments.
            match = re.match(r"(?:[\w.:-]+[/\\])*([\w.-]+)(?:\s+([\w.-]+))?", command)
            if not match:
                return "执行终端命令"
            program, sub = match.groups()
            words = [program]
            if sub in {"run", "test", "build", "status", "diff", "log", "install", "check", "--noEmit"}:
                words.append(sub)
            if words == ["npm", "run"]:
                script = re.match(r"npm\s+run\s+([\w:-]+)", command)
                if script:
                    words.append(script.group(1))
            if program in {"npx", "python", "python3"}:
                known = re.match(r"(?:npx|python3?)\s+(?:-m\s+)?(tsc|pytest|unittest|compileall|eslint|jest|expo)\b", command)
                if known:
                    words.append(known.group(1))
            return "运行 " + " ".join(words)
        if name in {"read_file", "view_file"}:
            first = value("StartLine", "start_line")
            last = value("EndLine", "end_line")
            if first.isdigit():
                target += f" 第 {first}" + (f"–{last}" if last.isdigit() else "") + " 行"
        if name in {"grep_search", "find_by_name", "search_files", "search_web"}:
            query = value("Query", "Pattern", "SearchTerm", "query", "pattern")
            return "搜索" + (f"「{query[:60]}」" if query else "") + (f"（{target}）" if target else "")
        verb = {"read_file": "读取", "view_file": "读取", "list_dir": "列出目录",
                "list_directory": "列出目录", "write_to_file": "写入", "replace_file_content": "编辑",
                "multi_replace_file_content": "编辑", "sed_file": "编辑"}.get(name, name)
        return f"{verb} {target}".strip()

    @staticmethod
    def _extract_allow_rule(tool_name: str, params: Dict[str, Any]) -> tuple[str, str]:
        if tool_name == "run_command" and isinstance(params.get("CommandLine"), str):
            cmd = params["CommandLine"].strip()
            return f"command({cmd})", f"执行终端命令：{cmd}"
        if tool_name in {"write_to_file", "replace_file_content", "multi_replace_file_content", "sed_file"}:
            target = params.get("TargetFile") or params.get("Path") or params.get("path") or ""
            return f"write_file({target})" if target else f"{tool_name}(*)", f"修改文件：{target or tool_name}"
        return f"{tool_name}(*)", f"调用工具 {tool_name}: {json.dumps(params, ensure_ascii=False)[:180]}"

    async def run_task_turn(
        self,
        *,
        project_path: str,
        model: Optional[str] = None,
        attachment_directory: Optional[str] = None,
        prompt: str,
        conversation_id: Optional[str],
        allow_rules: Optional[List[str]],
        auto_approve: bool = False,
        on_step: Callable[[str], Awaitable[None]],
        on_init: Callable[[str], Awaitable[None]],
        on_pid: Callable[[Optional[int]], None],
    ) -> TaskTurnResult:
        temp_settings_path: Optional[Path] = None
        try:
            args = [
                "-p",
                prompt,
                "--output-format",
                "stream-json",
                "--model",
                model or self.default_model,
            ]
            if attachment_directory and Path(attachment_directory).is_dir():
                args.extend(["--add-dir", attachment_directory])
            if auto_approve:
                args.append("--dangerously-skip-permissions")
            else:
                args.extend(["--mode", "accept-edits"])
            if conversation_id:
                args.extend(["--conversation", conversation_id])

            if allow_rules and not auto_approve:
                TMP_DIR.mkdir(parents=True, exist_ok=True)
                temp_settings_path = TMP_DIR / f"settings-{uuid.uuid4().hex[:10]}.json"
                temp_settings_path.write_text(
                    json.dumps({"permissions": {"allow": allow_rules}}, ensure_ascii=False),
                    encoding="utf-8",
                )
                args.extend(["--settings", str(temp_settings_path)])

            proc = await asyncio.create_subprocess_exec(
                self.agy_bin,
                *args,
                cwd=project_path,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
                limit=4 * 1024 * 1024,
                creationflags=_win_no_window(),
            )
            on_pid(proc.pid)

            conv_id = conversation_id
            text_buf = ""
            final_status = "SUCCESS"
            final_error = ""
            final_usage: Dict[str, Any] = {}
            denied_tool = ""
            denied_detail = ""
            allow_rule = ""
            saw_denied_actions = False
            response_steps = set()
            tool_states = set()

            async def _read_stdout() -> None:
                nonlocal conv_id, text_buf, final_status, final_error, final_usage
                nonlocal denied_tool, denied_detail, allow_rule, saw_denied_actions
                assert proc.stdout is not None
                while True:
                    raw = await proc.stdout.readline()
                    if not raw:
                        break
                    line = raw.decode("utf-8", "ignore").strip()
                    if not line:
                        continue
                    try:
                        obj = json.loads(line)
                    except json.JSONDecodeError:
                        continue

                    ev = obj.get("event")
                    if ev == "init":
                        cid = obj.get("conversation_id")
                        if cid:
                            conv_id = cid
                            await on_init(cid)
                    elif ev == "step_update":
                        su = obj.get("step_update") or {}
                        if su.get("conversation_id") and not conv_id:
                            conv_id = su["conversation_id"]
                            await on_init(conv_id)
                        stype = su.get("step_type")
                        if stype == "agent_response" and isinstance(su.get("text_delta"), str):
                            index = su.get("step_index")
                            if su["text_delta"].strip() and index not in response_steps:
                                response_steps.add(index)
                                await on_step("正在撰写任务回复")
                            text_buf += su["text_delta"]
                        elif stype == "tool":
                            tname = str(su.get("tool_name") or (su.get("tool_info") or {}).get("name") or "tool")
                            state = str(su.get("state") or "ACTIVE")
                            tinfo = su.get("tool_info") or {}
                            params = tinfo.get("parameters") or {}
                            err_obj = tinfo.get("error") or {}
                            err_msg = str(err_obj.get("message") or "")

                            key = (su.get("step_index"), state)
                            if key[0] is not None and key in tool_states:
                                continue
                            tool_states.add(key)
                            activity = self._tool_activity(tname, params, project_path)
                            if state == "ACTIVE":
                                await on_step(f"开始 · {activity}")
                            elif state == "DONE":
                                dur = su.get("duration_seconds")
                                duration = f"（{dur:.1f} 秒）" if isinstance(dur, (int, float)) else ""
                                await on_step(f"完成 · {activity}{duration}")
                            elif state == "ERROR":
                                await on_step(f"失败 · {activity}")
                                if "permission" in err_msg.lower() or "denied" in err_msg.lower():
                                    denied_tool = tname
                                    allow_rule, denied_detail = self._extract_allow_rule(tname, params)
                    elif ev == "result":
                        res = obj.get("result") or {}
                        if res.get("conversation_id"):
                            conv_id = res["conversation_id"]
                        if isinstance(res.get("response"), str) and res["response"].strip():
                            text_buf = res["response"].strip()
                        final_status = str(res.get("status") or "SUCCESS")
                        final_error = str(res.get("error") or "")
                        final_usage = res.get("usage") or {}
                        if res.get("denied_actions"):
                            saw_denied_actions = True
                            if not denied_tool:
                                da = res["denied_actions"][0]
                                denied_tool = str(da.get("action") or da.get("display_name") or "tool")
                                denied_detail = f"操作被无头模式安全规则拦截：{denied_tool}"

            stderr_lines: List[str] = []

            async def _read_stderr() -> None:
                assert proc.stderr is not None
                while True:
                    raw = await proc.stderr.readline()
                    if not raw:
                        break
                    line = raw.decode("utf-8", "ignore").strip()
                    if line:
                        stderr_lines.append(line)

            await asyncio.gather(_read_stdout(), _read_stderr())
            rc = await proc.wait()
            on_pid(None)

            if saw_denied_actions or (denied_tool and allow_rule):
                return TaskTurnResult(
                    status="SOFT_DENIED",
                    response=text_buf.strip(),
                    conversation_id=conv_id,
                    denied_tool=denied_tool,
                    denied_detail=denied_detail or "\n".join(stderr_lines[-3:]),
                    allow_rule=allow_rule,
                    usage=final_usage,
                )

            if rc != 0 and final_status == "SUCCESS":
                final_status = "ERROR"
                final_error = final_error or "\n".join(stderr_lines[-4:]) or f"agy 进程退出码 {rc}"

            return TaskTurnResult(
                status=final_status,
                response=text_buf.strip(),
                error=final_error,
                conversation_id=conv_id,
                usage=final_usage,
            )
        finally:
            if temp_settings_path and temp_settings_path.exists():
                try:
                    temp_settings_path.unlink()
                except Exception:
                    pass

    async def cancel_pid(self, pid: Optional[int]) -> None:
        if not pid:
            return
        if os.name == "nt":
            proc = await asyncio.create_subprocess_exec(
                "taskkill",
                "/PID",
                str(pid),
                "/T",
                "/F",
                stdout=asyncio.subprocess.DEVNULL,
                stderr=asyncio.subprocess.DEVNULL,
                creationflags=_win_no_window(),
            )
            await proc.wait()
        else:
            try:
                os.kill(pid, 15)
            except OSError:
                pass
