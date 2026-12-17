"""One host lock for CLI, path-triggered jobs and the daily timer."""
import fcntl
import json
import os
import stat
import sys
import time
import traceback
from datetime import datetime, timezone
from pathlib import Path
from urllib.request import Request, urlopen

from backup import backup
from deploy import deploy


def telegram(config, method, **payload):
    url = f"https://api.telegram.org/bot{config['token']}/{method}"
    request = Request(url, data=json.dumps(payload).encode(), headers={"Content-Type": "application/json"})
    try:
        with urlopen(request, timeout=15) as response:
            return json.load(response)["result"]
    except Exception:
        raise RuntimeError("Telegram request failed") from None


def requester(path, config):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            raise ValueError("Expected a regular file")
        raw = os.read(fd, 32)
    finally:
        os.close(fd)
    if not raw.isdigit() or not 0 < len(raw) <= 16:
        raise ValueError("Invalid requester")
    chat = telegram(config, "getChat", chat_id=int(raw))
    if (chat["type"] != "private" or chat["id"] != int(raw)
            or not chat.get("username") or chat["username"] not in config["admins"]):
        raise PermissionError("Not an admin")
    return chat["id"]


def record(path, text):
    stamp = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    tmp = path.with_suffix(".tmp")
    tmp.write_text(f"{stamp} · {text}")
    tmp.replace(path)
    print(text, flush=True)


def job(data, action, request=None):
    status = data / "status" / action
    chat = None
    start = time.monotonic()
    ok = False
    try:
        config_file = data / "data" / f"app_config_{os.getenv('CONFIG', 'prod')}.json"
        config = json.loads(config_file.read_text())["application"]
        if request:
            chat = requester(request, config)
        record(status, "выполняется")
        if action == "deploy":
            ok, result = deploy(data, config, config_file)
        else:
            name = backup(data, config)
            ok, result = True, "✅ Резервная копия в облаке · " + name
    except Exception as error:
        traceback.print_exc()
        result = f"❌ {action} · {type(error).__name__}. Проверьте журнал сервиса."
    finally:
        if request:
            request.unlink(missing_ok=True)
    result += f" ({int(time.monotonic() - start)} с)"
    record(status, result)
    if chat:
        try:
            telegram(config, "sendMessage", chat_id=chat, text=result)
        except RuntimeError:
            print("Telegram unavailable. Result saved in /deploy_status.")
    return ok


def main(action):
    data = Path(os.getenv("DATA_DIR", Path.home() / "telegram-simple-bot")).resolve()
    for folder in ("requests", "status"):
        (data / folder).mkdir(parents=True, exist_ok=True)
    with (data / "ops.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if action == "queue":
            ok = True
            for name in ("backup", "deploy"):
                request = data / "requests" / name
                if os.path.lexists(request):
                    ok = job(data, name, request) and ok
            return ok
        if action not in ("deploy", "backup"):
            raise ValueError(action)
        return job(data, action)


if __name__ == "__main__":
    sys.exit(0 if main(sys.argv[1]) else 1)
