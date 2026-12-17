"""Run in a dedicated, clean production checkout, under the host operations lock."""
import json
import os
import subprocess
import time
from pathlib import Path
from urllib.parse import urlsplit


def run(*args, timeout=120):
    subprocess.run(args, check=True, timeout=timeout)


def output(*args):
    return subprocess.check_output(args, text=True, timeout=30).strip()


def health(app, url, seconds=120):
    host = urlsplit(url).hostname
    deadline = time.monotonic() + seconds
    consecutive = 0
    while time.monotonic() < deadline:
        try:
            state = output("docker", "inspect", "-f", "{{.State.Running}} {{.RestartCount}}", app)
            if state != "true 0":
                raise RuntimeError("Container stopped or restarted")
            body = output("curl", "--noproxy", "*", "-fsS", "--max-time", "4",
                          "--resolve", f"{host}:443:127.0.0.1", f"https://{host}/api/health")
            payload = json.loads(body)
            if isinstance(payload, dict) and payload.get("ok") is True:
                consecutive += 1
                if consecutive == 3:
                    return
            else:
                consecutive = 0
        except (subprocess.CalledProcessError, ValueError):
            consecutive = 0
        time.sleep(2)
    raise TimeoutError("Health check failed")


def deploy(data, config, config_file):
    app = os.getenv("APP_NAME", "telegram-simple-bot")
    image = os.getenv("IMAGE_NAME", "telegram-simple-bot:latest")
    web = Path(os.getenv("WEBROOT_DIR", Path.cwd() / "web/webroot")).resolve()
    branch = output("git", "branch", "--show-current")
    if not branch or branch != os.environ.get("DEPLOY_BRANCH", branch):
        raise ValueError("Wrong deploy branch")
    if output("git", "status", "--porcelain", "--untracked-files=no"):
        raise ValueError("Tracked files modified")
    for directory in (data / "db", data / "certs", web):
        directory.mkdir(parents=True, exist_ok=True)
    old = output("git", "rev-parse", "HEAD")
    previous = output("docker", "ps", "-aq", "--no-trunc", "--filter", f"name=^/{app}$")
    fallback = output("docker", "inspect", "-f", "{{.Image}}", previous) if previous else None

    def build():
        run("docker", "build", "-t", image, ".", timeout=1800)

    def remove_candidate():
        if output("docker", "ps", "-aq", "--filter", f"name=^/{app}$"):
            run("docker", "rm", "-f", app)

    def restore_container():
        # Preserve the original arguments and mounts, even on the first migration.
        run("docker", "rename", previous, app)
        run("docker", "start", previous)
        run("docker", "tag", fallback, image)
        health(app, config["app_url"])

    def start():
        run("docker", "run", "-d", "--name", app, "--restart", "unless-stopped",
            "-p", "80:8080", "-p", "443:8443", "-e", "CONFIG=" + os.getenv("CONFIG", "prod"),
            "-v", f"{data}/db:/app/db", "-v", f"{data}/certs:/app/web/certs",
            "-v", f"{web}:/app/web/webroot", "-v", f"{config_file}:/app/data/{config_file.name}:ro",
            "-v", f"{data}/requests:/run/bot-requests",
            "-v", f"{data}/status:/run/bot-status:ro", image)
        health(app, config["app_url"])

    run("docker", "builder", "prune", "-af", timeout=600)
    run("git", "fetch", "--no-tags", "origin", f"refs/heads/{branch}", timeout=600)
    target = output("git", "rev-parse", "FETCH_HEAD")
    run("git", "merge-base", "--is-ancestor", old, target)
    run("git", "merge", "--ff-only", target)
    replaced = False
    try:
        build()
        if previous:
            try:
                run("docker", "stop", "--time", "30", previous)
                run("docker", "rename", previous, f"{app}-rollback")
            except subprocess.SubprocessError:
                run("docker", "start", previous)
                raise
        replaced = True
        start()
    except Exception:
        # Use the actual pre-deploy commit, even if multiple commits arrived at once.
        run("git", "reset", "--keep", old)
        if not replaced:
            raise
        remove_candidate()
        # On the bootstrap deploy the checkout already contains the new scripts.
        # Rebuilding the same failing revision would only prolong downtime.
        if old == target:
            if not previous:
                raise
            restore_container()
            return False, "⚠️ Ошибка запуска. Восстановлен прежний контейнер, API отвечает."
        try:
            build()
            start()
        except Exception:
            if not previous:
                raise
            remove_candidate()
            restore_container()
            return False, "⚠️ Ошибка пересборки или запуска. Восстановлен прежний контейнер, API отвечает."
        if previous:
            run("docker", "rm", previous)
        return False, f"⚠️ Ошибка запуска {target[:10]}. Восстановлен {old[:10]}, API отвечает."
    try:
        if previous:
            run("docker", "rm", previous)
        run("docker", "image", "prune", "-af", timeout=600)
        run("git", "fetch", "--depth=1", "--no-tags", "--no-write-fetch-head",
            "--update-shallow", ".", "HEAD")
    except subprocess.SubprocessError:
        return True, f"⚠️ Версия {target[:10]} работает, проверьте очистку Docker и Git."
    return True, f"✅ Версия {target[:10]} запущена, API отвечает."
