#!/usr/bin/env python3
"""One-time setup from a production checkout, as the normal deployment user."""

import json
import os
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA = Path(os.environ.get("DATA_DIR", Path.home() / "telegram-simple-bot")).resolve()
HOST = "100.108.77.90"
URL = "http://100.94.152.14:8096/trip/play"


def configure():
    config = DATA / "data" / "app_config_prod.json"
    if (
        config.is_symlink()
        or not config.is_file()
        or config.stat().st_uid != os.geteuid()
    ):
        raise SystemExit(f"Check DATA_DIR and run as the owner of {config}")
    raw = config.read_bytes()
    document = json.loads(raw)
    settings = document["application"]["web_server"]
    key = "trip_endpoint"
    if settings.get(key) == URL:
        return
    if settings.get(key):
        raise SystemExit(f"{key} is already configured differently. Check {config}")
    backup = Path.home() / ".local/state/telegram-simple-bot"
    backup.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(
        dir=backup, prefix="before-trip-", delete=False
    ) as saved:
        saved.write(raw)
        print("Previous config saved in", saved.name, flush=True)
    settings[key] = URL
    with tempfile.NamedTemporaryFile(dir=config.parent, delete=False) as temp:
        temp.write((json.dumps(document, ensure_ascii=False, indent=2) + "\n").encode())
    os.replace(temp.name, config)


def main():
    os.chdir(ROOT)
    if os.environ.get("CONFIG", "prod") != "prod":
        raise SystemExit("This command only configures production")
    if subprocess.check_output(["tailscale", "ip", "-4"], text=True).strip() != HOST:
        raise SystemExit(f"Wrong server or Tailscale disconnected. Expected {HOST}")
    if subprocess.check_output(
        ["git", "status", "--porcelain", "--untracked-files=no"]
    ):
        raise SystemExit("Tracked files modified")
    # Verify the game is reachable before updating the public service.
    route = subprocess.check_output(
        ["ip", "-4", "route", "get", "100.94.152.14"], text=True
    )
    if "dev tailscale0 " not in route + " ":
        raise SystemExit("No route to Treasure Trip over tailscale0")
    code = subprocess.check_output(
        [
            "curl",
            "--noproxy",
            "*",
            "-sS",
            "--max-time",
            "10",
            "-o",
            "/dev/null",
            "-w",
            "%{http_code}",
            "-H",
            "Content-Type: application/json",
            "-d",
            '{"action":"state"}',
            URL,
        ],
        text=True,
    )
    if code != "401":
        raise SystemExit(
            f"Expected 401 from Treasure Trip. Got {code}. Check the game server first"
        )
    configure()
    subprocess.run(["./deploy_backend.sh"], check=True)
    subprocess.run(["./ops/check-trip.sh"], check=True)


if __name__ == "__main__":
    main()
