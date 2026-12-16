import os
import unittest
from unittest.mock import AsyncMock

os.environ.setdefault("CONFIG", "example")

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer
from web.web_server import WebServer
from web.rubber_release import RubberRelease


class ReleaseTests(unittest.IsolatedAsyncioTestCase):
    async def test_routes_and_last_known_page(self):
        server = WebServer(None, {"rubber_assets_url": "https://cdn.example/game/"})
        release = server.rubber
        self.assertEqual(release.url, "https://cdn.example/game/latest.html")
        release.fetch = AsyncMock(side_effect=["first", TimeoutError(), "second"])
        async with TestClient(TestServer(server.create_app())) as client:
            for url in ("/rubber", "/rubber/?r=2", "/rubber/index.html"):
                response = await client.get(url)
                self.assertEqual(response.headers["Cache-Control"], "no-store")
                self.assertEqual(await response.text(), "first")
            release.fetch.assert_awaited_once()
            for expected in ("first", "second"):
                release.refresh_at = 0
                self.assertEqual(await (await client.get("/rubber/")).text(), expected)
            self.assertEqual((await client.get("/api/health")).status, 200)

    async def test_pin_and_cold_failure(self):
        release = RubberRelease("https://static.example", "1.2.3-0123456789abcdef")
        self.assertTrue(release.url.endswith("/releases/1.2.3-0123456789abcdef/index.html"))
        release.fetch = AsyncMock(side_effect=ValueError("missing"))
        with self.assertRaises(web.HTTPServiceUnavailable):
            await release.page()
        with self.assertRaises(ValueError):
            RubberRelease("https://static.example", "../test")
        self.assertIsNone(WebServer(None, {"rubber_assets_url": ""}).rubber)
