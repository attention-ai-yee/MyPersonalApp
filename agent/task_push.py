"""Deliver encrypted task notifications to subscribed home-screen web apps."""

import asyncio
import base64
import json
import logging
from urllib.parse import urlsplit

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from pywebpush import WebPushException, webpush
from requests.exceptions import RequestException

from agent.config import DATA_DIR

KEY_FILE = DATA_DIR / "webpush-private.pem"
LOG = logging.getLogger(__name__)


def public_key():
    if not KEY_FILE.exists():
        private = ec.generate_private_key(ec.SECP256R1())
        try:
            with KEY_FILE.open("xb") as file:
                file.write(private.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                                 serialization.NoEncryption()))
        except FileExistsError:
            pass
    key = serialization.load_pem_private_key(KEY_FILE.read_bytes(), password=None).public_key()
    raw = key.public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


def valid_subscription(sub):
    try:
        url = urlsplit(sub["endpoint"])
        host = url.hostname or ""
        allowed = host in {"web.push.apple.com", "fcm.googleapis.com", "updates.push.services.mozilla.com"} or host.endswith(".push.apple.com") or host.endswith(".notify.windows.com")
        if not (allowed and url.scheme == "https" and url.port in (443, None) and not url.username and not url.password):
            return False
        keys = sub["keys"]
        point = base64.urlsafe_b64decode(keys["p256dh"] + "===")
        ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), point)
        return len(base64.urlsafe_b64decode(keys["auth"] + "===")) == 16
    except (AttributeError, KeyError, TypeError, ValueError):
        return False


def deliver(db, row):
    sub = json.loads(row["subscription_json"])
    if not valid_subscription(sub):
        db.finish_push(row)
        return
    try:
        webpush(subscription_info=sub, data=row["payload"], vapid_private_key=str(KEY_FILE),
                vapid_claims={"sub": "https://8-153-102-156.sslip.io"}, ttl=3600, timeout=10)
    except WebPushException as exc:
        status = exc.response.status_code if exc.response is not None else None
        if status in (404, 410):
            db.remove_push(sub["endpoint"])
        else:
            LOG.warning("Web Push delivery failed (HTTP %s)", status)
            db.finish_push(row, retry=status is None or status == 429 or status >= 500)
    except (OSError, RequestException):
        db.finish_push(row, retry=True)
    else:
        db.finish_push(row)


async def run_sender(db):
    public_key()
    while True:
        for row in db.due_push():
            try:
                await asyncio.to_thread(deliver, db, row)
            except Exception:
                LOG.error("Could not deliver task notification %s", row["event_id"])
                db.finish_push(row, retry=True)
        await asyncio.sleep(2)
