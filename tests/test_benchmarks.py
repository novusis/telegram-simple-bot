import json
import os
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch
from urllib.parse import parse_qs, urlsplit

os.environ["CONFIG"] = "example"

from web import benchmarks
from web.game_launch import game_launch_url


def fixture(key="a" * 32):
    values = []
    for i in range(1, 145):
        values.extend([min(i * 1000, 143050), 40, 667, 18100, 24000, 6000, -1, 120, 100, 0])
    return dict(id=key, replay=benchmarks.TEST, quality="Simple", platform="WebGLPlayer",
                renderer="WebGL 2", width=1280, height=720, scale=0.72, speed=1.5, version="0.3.4", build="b"*32, samples=values)


class StorageTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.enterContext(patch.object(benchmarks, "ROOT", Path(directory.name)))

    def test_idempotence_selection_delete(self):
        run = fixture()
        self.assertFalse(benchmarks.save(run)["duplicate"])
        self.assertTrue(benchmarks.save(run)["duplicate"])
        self.assertEqual(len(list(benchmarks.ROOT.glob("*.json"))), 2)
        with self.assertRaises(ValueError):
            benchmarks.save(dict(run, width=300))
        benchmarks.save(fixture("b"*32))
        html = benchmarks.report(["b"*12])
        self.assertNotIn(run["id"], html)
        self.assertIn("b"*32, html)
        with self.assertRaises(ValueError):
            benchmarks.delete("../")
        benchmarks.delete("a"*12)
        self.assertEqual(benchmarks.listing()[1], 1)
        self.assertEqual(len(list(benchmarks.ROOT.glob("*.json"))), 2)

    def test_invalid(self):
        run = fixture()
        for override in [dict(id="../x"), dict(samples=run["samples"][:-10]), dict(samples=[1]),
                         dict(speed=float("nan")), dict(width=True), dict(platform="</script>"),
                         dict(token="secret"), dict(quality="Low")]:
            with self.subTest(override=list(override)), self.assertRaises(ValueError):
                benchmarks.save(dict(run, **override))
        self.assertEqual(benchmarks.listing()[1], 0)


try:
    from aiohttp.test_utils import TestClient, TestServer
    from web.web_server import WebServer
    from routers import admins
except ImportError:
    WebServer = None


@unittest.skipIf(WebServer is None, "requires bot dependencies")
class IntegrationTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.enterContext(patch.object(benchmarks, "ROOT", Path(directory.name)))

    async def test_rpc_and_public_page(self):
        game = Mock()
        game.get_user.return_value.username = "admin"
        url = game_launch_url("https://game/", "test", 42, {"chat_id": 1, "message_id": 2})
        token = parse_qs(urlsplit(url).fragment)["rubber_launch"][0]
        server = WebServer(game, {}, bot=SimpleNamespace(token="test"))
        request = dict(v=1, id=2, m="benchmark.save", a=token, p=fixture())
        self.assertLess(len(json.dumps(request, separators=(",", ":")))+4096, 16384)
        with patch("web.game_api.GameConfig.app", return_value=["admin"]):
            async with TestClient(TestServer(server.create_app())) as client:
                async def rpc(**changes):
                    response = await client.post("/api/v1/rpc", json=dict(request, **changes))
                    return await response.json()
                self.assertEqual((await rpc(a=""))["e"], "unauthorized")
                game.get_user.return_value.username = "player"
                self.assertEqual((await rpc())["e"], "forbidden")
                game.get_user.return_value.username = "admin"
                self.assertEqual((await rpc(p={}))["e"], "bad_params")
                self.assertTrue((await rpc())["ok"])
                self.assertTrue((await rpc())["r"]["duplicate"])
                response = await client.get("/benchmarks")
                html = await response.text()
                self.assertIn("a"*32, html)
                self.assertNotIn(token, html)
                self.assertEqual((await client.get("/benchmarks?ids=../")).status, 400)

    async def test_commands(self):
        benchmarks.save(fixture())
        msg = SimpleNamespace(from_user=SimpleNamespace(username="test"), answer=AsyncMock(),
                              answer_document=AsyncMock(), text="/bench_delete " + "a"*12)
        with patch.object(admins, "user_is_admin", return_value=False):
            await admins.admin_benchmarks(msg)
        self.assertEqual(benchmarks.listing()[1], 1)
        with patch.object(admins, "user_is_admin", return_value=True):
            for cmd in ["/benchmarks", "/bench_report " + "a"*12, "/bench_delete " + "a"*12]:
                msg.text = cmd
                await admins.admin_benchmarks(msg)
        msg.answer_document.assert_awaited_once()
        self.assertEqual(benchmarks.listing()[1], 0)
