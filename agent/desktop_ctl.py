"""Windows desktop GUI automation helpers for Personal Agent & MCP."""

from __future__ import annotations

import argparse
import ctypes
import ctypes.wintypes
import json
import os
import subprocess
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

from PIL import ImageGrab

from agent.config import TMP_DIR


def _ensure_default_desktop() -> None:
    try:
        user32 = ctypes.windll.user32
        hdesk = user32.OpenDesktopW("Default", 0, False, 0x10000000 | 0x01FF)
        if hdesk:
            user32.SetThreadDesktop(hdesk)
    except Exception:
        pass


_ensure_default_desktop()


def _list_windows_win32() -> List[Dict[str, Any]]:
    _ensure_default_desktop()
    user32 = ctypes.windll.user32
    results: List[Dict[str, Any]] = []

    EnumWindowsProc = ctypes.WINFUNCTYPE(
        ctypes.c_bool, ctypes.wintypes.HWND, ctypes.wintypes.LPARAM
    )

    def callback(hwnd: int, _lparam: int) -> bool:
        if not user32.IsWindowVisible(hwnd):
            return True
        length = user32.GetWindowTextLengthW(hwnd)
        if length <= 0:
            return True
        buf = ctypes.create_unicode_buffer(length + 1)
        user32.GetWindowTextW(hwnd, buf, length + 1)
        title = buf.value.strip()
        if not title:
            return True
        pid = ctypes.wintypes.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        rect = ctypes.wintypes.RECT()
        user32.GetWindowRect(hwnd, ctypes.byref(rect))
        results.append(
            {
                "hwnd": int(hwnd),
                "pid": int(pid.value),
                "title": title,
                "bounds": {
                    "left": rect.left,
                    "top": rect.top,
                    "right": rect.right,
                    "bottom": rect.bottom,
                },
            }
        )
        return True

    user32.EnumWindows(EnumWindowsProc(callback), 0)
    return results


def list_windows() -> List[Dict[str, Any]]:
    return _list_windows_win32()


def _find_window(query: str) -> Optional[Dict[str, Any]]:
    q = query.strip().lower()
    if not q:
        return None
    wins = _list_windows_win32()
    for w in wins:
        if q in w["title"].lower():
            return w
    return None


def focus_window(query: str) -> Dict[str, Any]:
    _ensure_default_desktop()
    win = _find_window(query)
    if not win:
        return {"ok": False, "error": f"未找到标题包含 '{query}' 的窗口"}
    user32 = ctypes.windll.user32
    hwnd = win["hwnd"]
    SW_RESTORE = 9
    if user32.IsIconic(hwnd):
        user32.ShowWindow(hwnd, SW_RESTORE)
    # Alt key press helps Windows allow SetForegroundWindow from background service
    user32.keybd_event(0x12, 0, 0, 0)
    user32.keybd_event(0x12, 0, 2, 0)
    user32.SetForegroundWindow(hwnd)
    time.sleep(0.25)
    return {"ok": True, "window": win}


def _find_store_chatgpt_aumid() -> Optional[str]:
    try:
        out = subprocess.check_output(
            [
                "powershell",
                "-NoProfile",
                "-Command",
                "Get-StartApps | Where-Object { $_.Name -like '*ChatGPT*' } | Select-Object -First 1 -ExpandProperty AppID",
            ],
            text=True,
            timeout=8,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        ).strip()
        return out or None
    except Exception:
        return None


def launch_app(target: str) -> Dict[str, Any]:
    raw = target.strip()
    low = raw.lower()
    if not raw:
        return {"ok": False, "error": "target is required"}

    if low == "chatgpt":
        existing = _find_window("chatgpt")
        if existing:
            focus_window("chatgpt")
            return {"ok": True, "action": "focused_existing", "window": existing}
        aumid = _find_store_chatgpt_aumid()
        if aumid:
            subprocess.Popen(["explorer.exe", f"shell:AppsFolder\\{aumid}"])
            time.sleep(1.5)
            return {"ok": True, "action": "launched_store_app", "aumid": aumid}
        # Fallback to web ChatGPT in default browser
        os.startfile("https://chatgpt.com")
        return {"ok": True, "action": "opened_url", "target": "https://chatgpt.com"}

    aliases = {
        "chrome": "chrome.exe",
        "edge": "msedge.exe",
        "notepad": "notepad.exe",
        "calc": "calc.exe",
        "explorer": "explorer.exe",
    }
    cmd = aliases.get(low, raw)
    try:
        if cmd.startswith(("http://", "https://")):
            os.startfile(cmd)
        else:
            subprocess.Popen(cmd, shell=True)
        time.sleep(0.8)
        return {"ok": True, "action": "launched", "target": cmd}
    except Exception as exc:
        return {"ok": False, "error": str(exc)}


def capture_screenshot(out_path: Optional[str] = None) -> Dict[str, Any]:
    _ensure_default_desktop()
    TMP_DIR.mkdir(parents=True, exist_ok=True)
    target = Path(out_path) if out_path else (TMP_DIR / f"screen-{int(time.time())}.png")
    target.parent.mkdir(parents=True, exist_ok=True)
    try:
        img = ImageGrab.grab(all_screens=True)
        img.save(target, format="PNG")
        return {"ok": True, "path": str(target.resolve()), "width": img.width, "height": img.height}
    except Exception as exc:
        return {
            "ok": False,
            "error": f"截屏失败（若由后台隔离终端启动，请在桌面双击 agent/start-agent.bat 启动服务）：{exc}",
        }


def read_window_ui(query: str, max_items: int = 80) -> Dict[str, Any]:
    _ensure_default_desktop()
    import uiautomation as auto

    win = _find_window(query)
    if not win:
        return {"ok": False, "error": f"未找到标题包含 '{query}' 的窗口"}

    with auto.UIAutomationInitializerInThread():
        ctrl = auto.ControlFromHandle(win["hwnd"])
        if not ctrl:
            return {"ok": False, "error": "无法获取 UIAutomation 控件句柄"}
        items: List[Dict[str, Any]] = []
        for step in auto.WalkTree(ctrl, getChildren=lambda x: x.GetChildren(), maxDepth=10):
            c = step[0]
            depth = step[1]
            name = (c.Name or "").strip()
            ctype = c.ControlTypeName or ""
            val = ""
            try:
                vp = c.GetValuePattern()
                if vp:
                    val = (vp.Value or "").strip()
            except Exception:
                pass
            if name or val or ctype in {"EditControl", "DocumentControl", "ButtonControl"}:
                rect = c.BoundingRectangle
                items.append(
                    {
                        "depth": depth,
                        "type": ctype,
                        "name": name[:200],
                        "value": val[:200] if val else "",
                        "center": [
                            int((rect.left + rect.right) / 2),
                            int((rect.top + rect.bottom) / 2),
                        ]
                        if rect and rect.width() > 0
                        else None,
                    }
                )
            if len(items) >= max_items:
                break
        return {"ok": True, "window": win["title"], "items": items}


def paste_and_send(query: str, text: str, press_enter: bool = True) -> Dict[str, Any]:
    import pyautogui
    import pyperclip

    pyautogui.FAILSAFE = False
    res = focus_window(query)
    if not res.get("ok"):
        return res
    pyperclip.copy(text)
    time.sleep(0.1)
    pyautogui.hotkey("ctrl", "v")
    time.sleep(0.15)
    if press_enter:
        pyautogui.press("enter")
    return {"ok": True, "window": res["window"]["title"], "sent_len": len(text), "enter": press_enter}


def click_at(x: int, y: int, button: str = "left", clicks: int = 1) -> Dict[str, Any]:
    _ensure_default_desktop()
    import pyautogui

    pyautogui.FAILSAFE = False
    pyautogui.click(x=x, y=y, clicks=clicks, button=button)
    return {"ok": True, "x": x, "y": y, "button": button, "clicks": clicks}


def send_hotkey(keys: List[str]) -> Dict[str, Any]:
    _ensure_default_desktop()
    import pyautogui

    pyautogui.FAILSAFE = False
    clean = [k.strip().lower() for k in keys if k.strip()]
    if not clean:
        return {"ok": False, "error": "keys is required"}
    pyautogui.hotkey(*clean)
    return {"ok": True, "keys": clean}


def _main() -> None:
    parser = argparse.ArgumentParser(description="Windows desktop control helper")
    sub = parser.add_subparsers(dest="cmd", required=True)

    sub.add_parser("windows")

    p_focus = sub.add_parser("focus")
    p_focus.add_argument("query")

    p_launch = sub.add_parser("launch")
    p_launch.add_argument("target")

    p_shot = sub.add_parser("screenshot")
    p_shot.add_argument("out_path", nargs="?")

    p_ui = sub.add_parser("read-ui")
    p_ui.add_argument("query")
    p_ui.add_argument("--max", type=int, default=80)

    p_paste = sub.add_parser("paste-send")
    p_paste.add_argument("query")
    p_paste.add_argument("text")
    p_paste.add_argument("--no-enter", action="store_true")

    p_click = sub.add_parser("click")
    p_click.add_argument("x", type=int)
    p_click.add_argument("y", type=int)
    p_click.add_argument("--button", default="left")
    p_click.add_argument("--clicks", type=int, default=1)

    p_hk = sub.add_parser("hotkey")
    p_hk.add_argument("keys", nargs="+")

    args = parser.parse_args()
    if args.cmd == "windows":
        out: Any = list_windows()
    elif args.cmd == "focus":
        out = focus_window(args.query)
    elif args.cmd == "launch":
        out = launch_app(args.target)
    elif args.cmd == "screenshot":
        out = capture_screenshot(args.out_path)
    elif args.cmd == "read-ui":
        out = read_window_ui(args.query, max_items=args.max)
    elif args.cmd == "paste-send":
        out = paste_and_send(args.query, args.text, press_enter=not args.no_enter)
    elif args.cmd == "click":
        out = click_at(args.x, args.y, button=args.button, clicks=args.clicks)
    elif args.cmd == "hotkey":
        out = send_hotkey(args.keys)
    else:
        out = {"ok": False, "error": "unknown command"}

    print(json.dumps(out, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    _main()
