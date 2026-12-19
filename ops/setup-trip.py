#!/usr/bin/env python3
"""One-time setup from a production checkout, as the normal deployment user."""

import json
import os
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_APP = "telegram-simple-bot"
HOST = "100.108.77.90"
URL = "http://100.94.152.14:8096/trip/play"


def deployment_data():
    """Use the existing bot's bind mounts, including deployments under another HOME."""
    app = os.getenv("APP_NAME", DEFAULT_APP)
    data = Path(os.getenv("DATA_DIR", Path.home() / DEFAULT_APP)).resolve()
    names = subprocess.check_output(
        ["docker", "ps", "-a", "--format", "{{.Names}}"], text=True
    ).splitlines()
    if app not in names and "python-container-for-simple-bot" in names:
        raise SystemExit(
            "Legacy bot container detected. Verify database and certificate volumes before migration."
        )
    if app in names:
        mounts = json.loads(
            subprocess.check_output(
                ["docker", "container", "inspect", "-f", "{{json .Mounts}}", app],
                text=True,
            )
        )
        bindings = {
            m["Destination"]: Path(m["Source"]).resolve()
            for m in mounts
            if m["Type"] == "bind"
        }
        db = bindings.get("/app/db")
        if not db:
            raise SystemExit(
                f"{app} does not bind /app/db. Check Docker volumes before deploying."
            )
        if "DATA_DIR" not in os.environ:
            data = db.parent
        expected = {
            "/app/web/certs": data / "certs",
            "/app/db": data / "db",
            "/app/data/app_config_prod.json": data / "data/app_config_prod.json",
        }
        for dest, path in expected.items():
            if bindings.get(dest) != path.resolve():
                raise SystemExit(
                    f"{app} mounts {bindings.get(dest)} at {dest}, expected {path}. "
                    "Check DATA_DIR before deploying."
                )
    config = data / "data/app_config_prod.json"
    if not config.is_file():
        raise SystemExit(
            f"Missing production config {config}. Check DATA_DIR and APP_NAME ({app})."
        )
    if config.is_symlink():
        raise SystemExit(
            f"{config} links to {config.resolve()}. Check the deployment path before replacing it."
        )
    if config.stat().st_uid != os.geteuid():
        raise SystemExit(f"Run as UID {config.stat().st_uid}, the owner of {config}.")
    print(f"Using DATA_DIR={data}", flush=True)
    return data


def configure(data):
    config = data / "data/app_config_prod.json"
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
    probe = subprocess.run(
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
        stdout=subprocess.PIPE,
        check=False,
    )
    if probe.returncode:
        raise SystemExit(
            f"Cannot reach {URL} over Tailscale (curl exit {probe.returncode}). "
            "Finish ./ops/setup-trip.py on 100.94.152.14 first. "
            "Web configuration unchanged."
        )
    code = probe.stdout
    if code != "401":
        raise SystemExit(
            f"Expected 401 from Treasure Trip. Got {code}. Check the game server first"
        )
    data = deployment_data()
    os.environ["DATA_DIR"] = str(data)
    configure(data)
    subprocess.run(["./deploy_backend.sh"], check=True)
    subprocess.run(["./ops/check-trip.sh"], check=True)


if __name__ == "__main__":
    main()
