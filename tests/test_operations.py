import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

os.environ["CONFIG"] = "example"
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ops"))
import backup
import deploy
import worker

try:
    from routers import admins, admin_panel
except ModuleNotFoundError as error:
    if error.name != "aiogram":
        raise
    admin_panel = None


@unittest.skipUnless(admin_panel, "requires aiogram")
class Panel(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name)
        self.enterContext(patch.object(admin_panel, "REQUESTS", self.path))
        self.enterContext(patch.object(admins, "user_is_admin", side_effect=lambda u: u == "owner"))
        self.actor = SimpleNamespace(id=42, username="owner")
        self.message = SimpleNamespace(chat=SimpleNamespace(type="private", id=42),
                                       answer=AsyncMock(), edit_text=AsyncMock())

    async def press(self, action):
        await admin_panel.handle(self.message, self.actor, action)

    async def test_authorization_and_confirmation(self):
        await self.press("deploy")
        self.assertFalse((self.path / "deploy").exists())
        key = self.message.answer.call_args.kwargs["reply_markup"].inline_keyboard[0][0].callback_data[4:]
        self.actor.username = "guest"
        await self.press(key)
        await self.press("backup")
        self.actor.username = "owner"
        self.message.chat.type = "group"
        await self.press(key)
        self.assertFalse(list(self.path.iterdir()))
        self.message.chat.type = "private"
        await self.press(key)
        request = self.path / "deploy"
        self.assertEqual(request.read_text(), "42")
        request.unlink()
        await self.press(key)
        self.assertFalse(request.exists())
        await self.press("backup")
        self.assertIn("уже", admin_panel.enqueue("backup", 123))
        self.assertEqual((self.path / "backup").read_text(), "42")

    async def test_reports(self):
        await self.press("admin")
        menu = self.message.answer.call_args.kwargs["reply_markup"]
        self.assertTrue(any((b.url or "").endswith("/api/health") for row in menu.inline_keyboard for b in row))
        with patch.object(admins, "send_report", new_callable=AsyncMock) as report:
            for action in ("stats", "dashboard", "analytic"):
                await self.press(action)
                self.assertEqual(report.await_args.args[1], action)


class Host(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)

    def test_queue(self):
        config = self.root / "data"
        config.mkdir()
        (config / "app_config_prod.json").write_text(json.dumps({"application": {"admins": ["owner"]}}))
        queue = self.root / "requests"
        queue.mkdir()
        with patch.dict(os.environ, DATA_DIR=str(self.root), CONFIG="prod"), \
                patch.object(worker, "telegram") as tg, patch.object(worker, "backup", return_value="test") as run:
            tg.return_value = dict(type="private", id=42, username="owner")
            (queue / "backup").write_text("42")
            self.assertTrue(worker.main("queue"))
            self.assertFalse((queue / "backup").exists())
            run.assert_called_once()
            self.assertIn("test", (self.root / "status/backup").read_text())
            tg.return_value["username"] = "guest"
            request = queue / "deploy"
            request.write_text("42")
            with self.assertRaises(PermissionError):
                worker.requester(request, {"admins": ["owner"]})

    def test_live_wal(self):
        source = self.root / "live.db"
        db = sqlite3.connect(source)
        self.addCleanup(db.close)
        db.execute("pragma journal_mode=wal")
        db.execute("create table demo (n)")
        db.execute("insert into demo values (1)")
        db.commit()
        db.execute("insert into demo values (2)")
        backup.snapshot(source, self.root / "copy.db")
        copy = sqlite3.connect(self.root / "copy.db")
        self.addCleanup(copy.close)
        self.assertEqual(copy.execute("select * from demo").fetchall(), [(1,)])

    def test_rotation(self):
        file = self.root / "test.age"
        file.write_bytes(b"test")
        prefix = "gs://example/"
        old = [prefix + f"sqlite-2020010{i}T000000000000Z.tar.gz.age" for i in range(1, 5)]
        def cloud(command, *args):
            if command == "cp":
                self.url = args[-1]
            if command == "objects":
                return "CY9rzUYh03PK3k6DJie09g=="
            if command == "ls":
                return "\n".join(old + [self.url, prefix + "unrelated.age"])
        with patch.object(backup, "cloud", side_effect=cloud) as mock:
            backup.upload(file, prefix)
            self.assertEqual([c.args[1] for c in mock.call_args_list if c.args[0] == "rm"], old[:2])
        with patch.object(backup, "cloud", return_value="wrong") as mock:
            with self.assertRaises(ValueError):
                backup.upload(file, prefix)
            self.assertFalse(any(c.args[0] == "rm" for c in mock.call_args_list))

    def test_health_needs_three_consecutive_successes(self):
        replies = iter(['{"ok": true}', '{"ok": false}', '[]', '{"ok": true}', '{"ok": true}', '{"ok": true}'])
        with patch.object(deploy, "output", side_effect=lambda tool, *a: "true 0" if tool == "docker" else next(replies)), \
                patch.object(deploy.time, "sleep") as sleep:
            deploy.health("app", "https://example.org/rubber/")
            self.assertEqual(sleep.call_count, 5)
        with patch.object(deploy, "output", return_value="true 1"), self.assertRaises(RuntimeError):
            deploy.health("app", "https://example.org/")

    def test_shallow_checkout_rollback_and_retry(self):
        remote = self.root / "remote"
        local = self.root / "checkout"
        def git(*args):
            subprocess.run(["git", "-C", remote, *args], check=True)
        def commit(value):
            (remote / "version").write_text(value)
            git("add", "version")
            git("-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-m", value)
        remote.mkdir()
        git("init", "-b", "production")
        commit("first")
        git("clone", "--depth=1", remote.as_uri(), local)
        commit("second")
        commit("third")
        original = Path.cwd()
        self.addCleanup(os.chdir, original)
        os.chdir(local)
        builds = []
        docker = []
        real_run, real_output = deploy.run, deploy.output
        def run(*args, **kwargs):
            if args[0] == "git":
                return real_run(*args, **kwargs)
            docker.append(args)
            if args[1] == "build":
                builds.append(Path("version").read_text())
        def output(*args):
            return real_output(*args) if args[0] == "git" else "existing"
        with patch.object(deploy, "run", run), patch.object(deploy, "output", output), \
                patch.object(deploy, "health", side_effect=[TimeoutError, None, None, TimeoutError, None]), \
                patch.dict(os.environ, DEPLOY_BRANCH="production"):
            args = (self.root, {"app_url": "https://example.org"}, self.root / "config.json")
            self.assertFalse(deploy.deploy(*args)[0])
            self.assertEqual(builds, ["third", "first"])
            self.assertTrue(deploy.deploy(*args)[0])
            self.assertEqual(builds[-1], "third")
            docker.clear()
            self.assertFalse(deploy.deploy(*args)[0])
            self.assertEqual(builds, ["third", "first", "third", "third"])
            self.assertIn(("docker", "start", "existing"), docker)
            self.assertNotIn(("docker", "rm", "existing"), docker)
            self.assertNotIn(("docker", "image", "prune", "-af"), docker)
            commit("fourth")
            def fail_build(*args, **kwargs):
                if args[:2] == ("docker", "build"):
                    raise subprocess.CalledProcessError(1, args)
                self.assertNotEqual(args[:2], ("docker", "stop"))
                return run(*args, **kwargs)
            with patch.object(deploy, "run", fail_build):
                with self.assertRaises(subprocess.CalledProcessError):
                    deploy.deploy(*args)
            self.assertEqual(Path("version").read_text(), "third")
