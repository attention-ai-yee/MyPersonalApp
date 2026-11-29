"""Configuration and secret management for the Personal Agent service."""

from __future__ import annotations

import json
import os
import secrets
from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict

import yaml

AGENT_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = AGENT_DIR.parent
WORKSPACE_ROOT = PROJECT_ROOT.parent
HOME_DIR = AGENT_DIR / "home"
DATA_DIR = AGENT_DIR / "data"
FILES_DIR = DATA_DIR / "files"
TMP_DIR = AGENT_DIR / "tmp"
CONFIG_FILE = AGENT_DIR / "agent.config.yaml"
SECRET_FILE = AGENT_DIR / ".agent-secret.json"
MEMORY_FILE = HOME_DIR / "memory.md"
DB_FILE = DATA_DIR / "agent.db"

SKIP_DISCOVER_DIRS = {
    ".git",
    ".claude",
    ".workbuddy",
    ".npm-cache",
    "__pycache__",
    "node_modules",
    "tools",
}


def ensure_directories() -> None:
    for d in (HOME_DIR, DATA_DIR, FILES_DIR, TMP_DIR):
        d.mkdir(parents=True, exist_ok=True)


def _discover_default_projects() -> Dict[str, str]:
    projects: Dict[str, str] = {"MyPersonalApp": str(PROJECT_ROOT)}
    if WORKSPACE_ROOT.exists():
        for entry in sorted(WORKSPACE_ROOT.iterdir(), key=lambda p: p.name.lower()):
            if not entry.is_dir():
                continue
            if entry.name.startswith(".") or entry.name in SKIP_DISCOVER_DIRS:
                continue
            if entry.name == PROJECT_ROOT.name:
                continue
            projects[entry.name] = str(entry.resolve())
            if len(projects) >= 24:
                break
    return projects


def _default_config_dict() -> dict:
    local_app_data = os.environ.get("LOCALAPPDATA", "")
    default_agy = str(Path(local_app_data) / "agy" / "bin" / "agy.exe") if local_app_data else "agy.exe"
    return {
        "projects": _discover_default_projects(),
        "concurrency": 2,
        "default_model": "gemini-3.8-flash-medium",
        "max_main_turns": 30,
        "auto_approve": True,
        "agy_bin": default_agy,
        "server": {
            "host": "127.0.0.1",
            "port": 8788,
        },
        "push": {
            "enabled": False,
            "vapid_public_key": "",
            "vapid_private_key": "",
            "subject": "mailto:admin@localhost",
        },
    }


def seed_default_files() -> None:
    ensure_directories()
    if not CONFIG_FILE.exists():
        CONFIG_FILE.write_text(
            yaml.safe_dump(_default_config_dict(), allow_unicode=True, sort_keys=False),
            encoding="utf-8",
        )
    if not MEMORY_FILE.exists():
        MEMORY_FILE.write_text(
            "# 个人记忆（memory.md）\n\n"
            "- 核心项目：`MyPersonalApp`（iPhone 个人手机助手 App + 本地 Agent 服务）\n"
            "- 运行环境：Windows 台式机 + `agy` CLI + `frp` 国内中转\n"
            "- 偏好：优先用简洁中文回复；修改代码后顺手做类型检查或最小验证。\n",
            encoding="utf-8",
        )


def save_config_values(values: dict) -> None:
    raw = yaml.safe_load(CONFIG_FILE.read_text(encoding="utf-8")) or {}
    raw.update(values)
    staged = CONFIG_FILE.with_suffix(".yaml.tmp")
    staged.write_text(yaml.safe_dump(raw, allow_unicode=True, sort_keys=False), encoding="utf-8")
    staged.replace(CONFIG_FILE)


def load_or_create_token() -> str:
    env_tok = os.environ.get("AGENT_TOKEN", "").strip()
    if len(env_tok) >= 16:
        return env_tok
    if SECRET_FILE.exists():
        try:
            data = json.loads(SECRET_FILE.read_text(encoding="utf-8"))
            tok = str(data.get("token", "")).strip()
            if len(tok) >= 16:
                return tok
        except Exception:
            pass
    tok = f"agent_{secrets.token_hex(24)}"
    SECRET_FILE.write_text(
        json.dumps({"token": tok}, indent=2),
        encoding="utf-8",
    )
    return tok


@dataclass
class AgentConfig:
    projects: Dict[str, str] = field(default_factory=dict)
    concurrency: int = 2
    default_model: str = "gemini-3.8-flash-medium"
    max_main_turns: int = 30
    auto_approve: bool = True
    agy_bin: str = ""
    host: str = "127.0.0.1"
    port: int = 8788
    token: str = ""
    user_name: str = "Ian"

    def resolve_project(self, name_or_path: str) -> tuple[str, str] | None:
        raw = (name_or_path or "").strip()
        if not raw:
            return None
        if raw in self.projects:
            p = Path(self.projects[raw]).resolve()
            if p.exists() and p.is_dir():
                return raw, str(p)
        lower = raw.lower()
        for k, v in self.projects.items():
            if k.lower() == lower:
                p = Path(v).resolve()
                if p.exists() and p.is_dir():
                    return k, str(p)
        try:
            cand = Path(raw).resolve()
            for k, v in self.projects.items():
                root = Path(v).resolve()
                if cand == root or root in cand.parents:
                    if cand.exists() and cand.is_dir():
                        return k, str(cand)
        except Exception:
            pass
        return None


def load_config() -> AgentConfig:
    seed_default_files()
    raw = yaml.safe_load(CONFIG_FILE.read_text(encoding="utf-8")) or {}
    srv = raw.get("server") or {}
    local_app_data = os.environ.get("LOCALAPPDATA", "")
    fallback_agy = str(Path(local_app_data) / "agy" / "bin" / "agy.exe") if local_app_data else "agy.exe"
    projects = {
        str(k): str(v)
        for k, v in (raw.get("projects") or _discover_default_projects()).items()
    }
    return AgentConfig(
        projects=projects,
        user_name=str(raw.get("user_name") or "Ian"),
        concurrency=max(1, min(4, int(raw.get("concurrency", 2)))),
        default_model=str(raw.get("default_model") or "gemini-3.8-flash-medium"),
        max_main_turns=max(5, int(raw.get("max_main_turns", 30))),
        auto_approve=bool(raw.get("auto_approve", True)),
        agy_bin=str(raw.get("agy_bin") or fallback_agy),
        host=str(srv.get("host") or "127.0.0.1"),
        port=int(srv.get("port") or 8788),
        token=load_or_create_token(),
    )
