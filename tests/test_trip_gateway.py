import os
import tempfile
import unittest
from pathlib import Path

os.environ.setdefault("CONFIG", "example")

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer

from web.trip import valid_endpoint
from web.web_server import WebServer


class TripGatewayTests(unittest.IsolatedAsyncioTestCase):
    def test_endpoint_policy(self):
        for url in (
            "http://100.80.42.3:8096/trip/play",
            "https://trip.example.org/trip/play",
            "http://127.0.0.1:8096/trip/play",
            "http://[::1]:8096/trip/play",
        ):
            self.assertTrue(valid_endpoint(url), url)
        for host in (
            "100.63.255.255",
            "100.128.0.1",
            "100.100.100.100",
            "10.0.0.3",
            "100.80.42.3.example.org",
            "100.80.42.3@evil.invalid",
            "test@100.80.42.3",
        ):
            self.assertFalse(valid_endpoint(f"http://{host}:8096/trip/play"), host)
        for suffix in (
            ":wrong",
            ":8096/",
            ":80/trip/play",
            ":8096/trip/play?a=1",
            ":8096/trip/play#part",
            ":8096/trip/../play",
        ):
            self.assertFalse(valid_endpoint("http://100.80.42.3" + suffix), suffix)
        for bad in (True, [], "https://[bad", "ftp://127.0.0.1/trip/play"):
            self.assertFalse(valid_endpoint(bad))

    async def test_missing_or_plaintext_remote_endpoint(self):
        for endpoint in (None, "", "http://trip.example.org/trip/play"):
            app = WebServer(None, {"trip_endpoint": endpoint}).create_app()
            async with TestClient(TestServer(app)) as client:
                self.assertEqual(
                    (await client.post("/trip/play", json={"action": "state"})).status,
                    503,
                )
                self.assertEqual((await client.get("/trip/")).status, 200)

    async def test_trip_asset_cache(self):
        app = WebServer(None, {}).create_app()
        async with TestClient(TestServer(app)) as client:
            for url, expected in (
                ("/trip/", "no-cache"),
                ("/trip/index.html?v=1", "no-cache"),
                ("/trip/client.js?v=123", "public, max-age=86400"),
                ("/trip/style.css?v=42", "public, max-age=86400"),
                ("/trip/client.js", "no-cache"),
                ("/trip/style.css", "no-cache"),
                ("/trip/client.js?v=latest", "no-cache"),
                ("/trip/client.js?v=1&v=2", "no-cache"),
                ("/trip/client.js?v=1&retry=2", "no-cache"),
                ("/trip/gear.webp?v=1", None),
                ("/site/style.css?v=1", None),
            ):
                with self.subTest(url=url):
                    response = await client.head(url)
                    self.assertEqual(response.status, 200)
                    self.assertEqual(response.headers.get("Cache-Control"), expected)

            page = await client.head("/trip/")
            cached = await client.get("/trip/", headers={"If-None-Match": page.headers["ETag"]})
            self.assertEqual(cached.status, 304)
            self.assertEqual(cached.headers["Cache-Control"], "no-cache")

    async def test_retry_scripts_stay_in_trip(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        trip = root / "trip"
        (trip / "vendor").mkdir(parents=True)
        (trip / "client.js").write_text("import './vendor/three.module.min.js'")
        (trip / "vendor/three.module.min.js").write_text("// vendor")
        (trip / "data.json").write_text("{}")
        (root / "outside.js").write_text("// other site")
        (trip / "link.js").symlink_to(root / "outside.js")
        app = WebServer(None, {"webroot": root}).create_app()
        async with TestClient(TestServer(app)) as client:
            for attempt, name in ((1, "client.js"), (23, "vendor/three.module.min.js")):
                response = await client.get(f"/trip/_retry/{attempt}/{name}?v=5")
                self.assertEqual(response.status, 200)
                self.assertEqual(response.headers["Cache-Control"], "no-cache")
                self.assertIn("javascript", response.content_type)
                self.assertEqual(await response.read(), (trip / name).read_bytes())
            for path in ("x/client.js", "1/play", "1/data.json", "1/link.js", "1/..%2Foutside.js",
                         "1/vendor%2F..%2Fclient.js", "1/missing.js"):
                with self.subTest(path=path):
                    self.assertEqual((await client.get("/trip/_retry/" + path)).status, 404)

    async def test_trip(self):
        calls = []

        async def play(request):
            calls.append(
                (await request.json(), request.headers.get("X-Telegram-Init-Data"))
            )
            self.assertNotIn("Cookie", request.headers)
            if not calls[-1][1]:
                raise web.HTTPUnauthorized()
            if calls[-1][0]["action"] == "redirect":
                raise web.HTTPTemporaryRedirect("/other")
            return web.json_response({"step": 2})

        upstream = web.Application()
        upstream.router.add_post("/trip/play", play)
        async with TestServer(upstream) as server:
            app = WebServer(
                None, {"trip_endpoint": str(server.make_url("/trip/play"))}
            ).create_app()
            async with TestClient(TestServer(app)) as client:
                root = Path("web/webroot/trip")
                for asset in root.rglob("*"):
                    if asset.is_file():
                        response = await client.get(
                            "/trip/" + str(asset.relative_to(root))
                        )
                        self.assertEqual(await response.read(), asset.read_bytes())
                self.assertIn(
                    "Treasure Trip", await (await client.get("/trip/")).text()
                )
                data = {"action": "state"}
                self.assertEqual(
                    (await client.post("/trip/play", json=data)).status, 401
                )
                headers = {"X-Telegram-Init-Data": "test", "Cookie": "unused=1"}
                response = await client.post("/trip/play", json=data, headers=headers)
                self.assertEqual(await response.json(), {"step": 2})
                self.assertEqual(response.headers["Cache-Control"], "no-store")
                self.assertEqual(calls[-1], (data, "test"))
                response = await client.post(
                    "/trip/play", json={"action": "redirect"}, headers=headers
                )
                self.assertEqual(response.status, 502)
                self.assertEqual(
                    (await client.post("/trip/play", json={"x": "a" * 4096})).status,
                    413,
                )
                self.assertEqual(len(calls), 3)
