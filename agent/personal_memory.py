"""Maintain a bounded, user-correctable list of preferences in the Agent's memory file."""
import re

SECTION = "## 自动记忆"
BLOCK = re.compile(r"^## 自动记忆\r?\n((?:- [^\r\n]+(?:\r?\n|$))*)", re.M)
SENSITIVE = re.compile(r"密码|验证码|令牌|密钥|银行卡|身份证|token|secret|password|api.?key|https?://|\b\d{7,}\b", re.I)


def preferences(content: str) -> list[str]:
    match = BLOCK.search(content)
    return [line[2:] for line in match[1].splitlines()] if match else []


def apply_preference(content: str, message: str, edit: dict) -> str:
    old = edit.get("previous", "")
    new = edit.get("quote", "")
    if not isinstance(old, str) or not isinstance(new, str):
        return content
    old, new = old.strip(), new.strip()
    items = preferences(content)
    if old and old not in items:
        return content
    if new:
        if (new not in message or not 4 <= len(new) <= 120 or "\n" in new or "\r" in new
                or SENSITIVE.search(new) or new.startswith(("#", "- "))):
            return content
        if new in content and new not in items:
            return content
    elif not old or not re.search(r"忘|别再记|不要记|不用记|删除|删掉|移除|取消", message):
        return content
    if old:
        items.remove(old)
    if new and new not in items:
        items.append(new)
    block = SECTION + "\n" + "".join("- " + item + "\n" for item in items[-12:]) if items else ""
    if BLOCK.search(content):
        return BLOCK.sub(lambda _: block, content, count=1)
    return content + ("\n\n" if content else "") + block if block else content
