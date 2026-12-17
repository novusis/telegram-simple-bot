"""Host-only backup. Cloud tools never receive a plaintext path."""
import base64
import hashlib
import re
import sqlite3
import subprocess
import tarfile
import tempfile
import time
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path

RECIPIENT = Path(__file__).with_name("recipient.txt")
PREFIX = "gs://novusis-data/backups/telegram-simple-bot/prod/"
NAME = re.compile(r"sqlite-\d{8}T\d{12}Z\.tar\.gz\.age")


def snapshot(source, destination):
    deadline = time.monotonic() + 300

    def progress(*_):
        if time.monotonic() > deadline:
            raise TimeoutError("SQLite snapshot timeout")

    with closing(sqlite3.connect(source.as_uri() + "?mode=ro", uri=True)) as db, \
            closing(sqlite3.connect(destination)) as copy:
        db.backup(copy, pages=256, progress=progress)
        if copy.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
            raise ValueError("SQLite integrity check failed")


def archive(data, config, work):
    root = (data / "db").resolve()
    plain = work / "sqlite.tar.gz"
    with tarfile.open(plain, "w:gz") as tar:
        for field in ("db_uri", "db_resources_uri", "db_analytic_uri"):
            source = (data / config[field]).resolve(strict=True)
            if source.parent != root or not source.is_file():
                raise ValueError(field)
            target = work / source.name
            if target.exists():
                raise ValueError("duplicate database name")
            snapshot(source, target)
            tar.add(target, arcname="db/" + source.name)
    encrypted = work / "sqlite.tar.gz.age"
    subprocess.run(["age", "-R", RECIPIENT, "-o", encrypted, plain], check=True, timeout=600)
    return encrypted


def cloud(*args):
    return subprocess.check_output(["gcloud", "--quiet", "storage", *args],
                                   text=True, timeout=900).strip()


def upload(encrypted, prefix=PREFIX):
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    name = f"sqlite-{stamp}.tar.gz.age"
    url = prefix + name
    digest = hashlib.md5()
    with encrypted.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    checksum = base64.b64encode(digest.digest()).decode()
    cloud("cp", "--if-generation-match=0", "--cache-control=private,no-store",
          "--content-md5=" + checksum, str(encrypted), url)
    if cloud("objects", "describe", url, "--format=value(md5_hash)") != checksum:
        raise ValueError("Remote checksum mismatch")
    objects = sorted(key for key in cloud("ls", prefix).splitlines()
                     if key.startswith(prefix) and NAME.fullmatch(key[len(prefix):]))
    if url not in objects:
        raise ValueError("Uploaded object missing")
    for key in [key for key in objects if key != url][:-2]:
        cloud("rm", key)
    return name


def backup(data, config):
    with tempfile.TemporaryDirectory(dir=data) as directory:
        return upload(archive(data, config, Path(directory)))
