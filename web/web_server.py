import asyncio
import json
import mimetypes
import re
from pathlib import Path

from aiohttp import web
from data.game_config import GameConfig
from web import benchmarks, trip
from web.rubber_release import DEFAULT_URL, RubberRelease
from web.certificates import CertificateManager
from web.game_api import VERSION, GameApi

MAX_API_REQUEST_SIZE = 16 * 1024
WEB_SERVER_KEY = web.AppKey("web_server", object)


mimetypes.add_type("application/wasm", ".wasm")

# Unity WebGL builds compressed without the decompression fallback reference rubber.framework.js.gz,
# rubber.wasm.gz and so on directly. The browser unpacks them only with Content-Encoding and the type of
# the inner file. aiohttp 3.10+ serves a requested *.gz as application/gzip without Content-Encoding.
PRECOMPRESSED_ENCODINGS = {".gz": "gzip", ".br": "br"}


def precompressed_headers(file_path):
    """Headers for a precompressed static file (name.ext.gz / name.ext.br), or None for other files."""
    encoding = PRECOMPRESSED_ENCODINGS.get(file_path.suffix.lower())
    if encoding is None:
        return None
    content_type = mimetypes.guess_type(file_path.stem)[0] or "application/octet-stream"
    return {"Content-Encoding": encoding, "Content-Type": content_type}


class WebServer:
    def __init__(self, game, config=None, *, bot=None):
        self.game = game
        self.bot = bot
        self.config = config if config is not None else GameConfig.app_optional("web_server", {})
        self.config = self.config or {}
        self.enabled = self.config.get("enabled", False)
        self.bind_host = "0.0.0.0"
        self.port = int(self.config.get("port", 8080))
        self.default_root = Path(self.config.get("webroot", "web/webroot")).resolve()
        self.default_index = self.config.get("index", "index.html")
        self.domain_roots = self._make_domain_roots(self.config.get("domains", []))
        self.ssl_config = self.config.get("ssl", {})
        self.certificate_manager = CertificateManager(self.ssl_config)
        self.close_http_after_ssl_start = self.ssl_config.get(
            "close_http_after_ssl_start",
            self.certificate_manager.enabled
        )
        base = self.config.get("rubber_assets_url", DEFAULT_URL)
        self.rubber = RubberRelease(base, self.config.get("rubber_release")) if base else None
        self.api = GameApi(game, bot)
        self.runner = None
        self.http_site = None
        self.https_site = None

    def create_app(self):
        app = web.Application(client_max_size=MAX_API_REQUEST_SIZE)
        app[WEB_SERVER_KEY] = self
        app.router.add_get("/api/health", self.handle_health)
        app.router.add_get("/api/me", self.handle_me)
        app.router.add_post("/api/v1/rpc", self.handle_rpc)
        app.router.add_get("/benchmarks", self.handle_benchmarks)
        trip.register(app, self.config.get("trip_endpoint"))
        app.router.add_get("/{path:.*}", self.handle_file)
        return app

    async def start(self):
        if not self.enabled:
            print(".web_server disabled", flush=True)
            return

        app = self.create_app()
        self.runner = web.AppRunner(app)
        await self.runner.setup()
        self.http_site = web.TCPSite(self.runner, self.bind_host, self.port)
        await self.http_site.start()
        print(f".web_server started on {self.bind_host}:{self.port}", flush=True)
        await self.start_https()

    async def stop(self):
        if self.runner:
            await self.runner.cleanup()
            self.runner = None
            self.http_site = None
            self.https_site = None
            print(".web_server stopped", flush=True)

    async def start_https(self):
        ssl_context = await asyncio.to_thread(self.certificate_manager.prepare_ssl_context)
        if not ssl_context:
            print(".web_server HTTPS was not started: certificate is not ready", flush=True)
            return

        ssl_port = int(self.ssl_config.get("port", 8443))
        self.https_site = web.TCPSite(self.runner, self.bind_host, ssl_port, ssl_context=ssl_context)
        await self.https_site.start()
        print(f".web_server HTTPS started on {self.bind_host}:{ssl_port}", flush=True)

        if self.close_http_after_ssl_start and self.http_site:
            print(".web_server stopping HTTP bootstrap site after HTTPS start", flush=True)
            await self.http_site.stop()
            self.http_site = None

    async def handle_health(self, _request):
        return web.json_response({"ok": True})

    async def handle_me(self, request):
        if not self.game:
            return web.json_response({"error": "game controller is not configured"}, status=503)

        external_id = request.query.get("userId")
        if not external_id:
            return web.json_response({"authenticated": False})

        user = self.game.get_user(external_id, False)
        if not user:
            return web.json_response({"authenticated": False})

        return web.json_response({
            "authenticated": True,
            "user": self._user_view(user),
        })

    async def handle_benchmarks(self, request):
        ids = request.query.get("ids", "")
        try:
            html = await asyncio.to_thread(benchmarks.report, ids.split(",") if ids else ())
        except ValueError:
            raise web.HTTPBadRequest(text="Invalid benchmark selection")
        return web.Response(text=html, content_type="text/html", headers={
            "Cache-Control": "no-store", "X-Robots-Tag": "noindex",
            "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'",
        })

    async def handle_rpc(self, request):
        headers = {"Cache-Control": "no-store"}
        try:
            message = await request.json()
        except (ValueError, TypeError):
            message = None
        if not isinstance(message, dict):
            return web.json_response({"v": VERSION, "id": 0, "ok": False, "e": "bad_json"},
                                     status=400, headers=headers)

        response = await self.api.handle_message(message)
        return web.json_response(response, headers=headers, dumps=self._dumps)

    @staticmethod
    def _dumps(data):
        return json.dumps(data, ensure_ascii=False, separators=(",", ":"))

    async def handle_file(self, request):
        rel_path = request.match_info.get("path", "")
        root, index = self._site_for_request(request)
        if rel_path.startswith("trip/_retry/"):
            # A new directory gives every relative import a fresh URL after a failed module load.
            retry = re.fullmatch(r"trip/_retry/[0-9]+/((?:[\w-]+/)*[\w-][\w.-]*\.js)", rel_path)
            if not retry:
                raise web.HTTPNotFound()
            script = self._resolve_file(root / "trip", retry[1], index)
            if not script or script.suffix != ".js":
                raise web.HTTPNotFound()
            return web.FileResponse(script, headers={"Cache-Control": "no-cache"})
        if self.rubber and rel_path in ("rubber", "rubber/", "rubber/index.html"):
            return await self.rubber.page()
        if self._needs_directory_redirect(root, rel_path):
            redirect_url = (
                request.rel_url
                .with_path(request.path + "/")
                .with_query(request.query_string)
            )
            raise web.HTTPPermanentRedirect(str(redirect_url))

        file_path = self._resolve_file(root, rel_path, index)
        if not file_path:
            raise web.HTTPNotFound()

        response = web.FileResponse(file_path, headers=precompressed_headers(file_path))
        if rel_path in ("trip/", "trip/index.html"):
            response.headers["Cache-Control"] = "no-cache"
        elif rel_path.startswith("trip/") and file_path.suffix in (".js", ".css"):
            # Only release URLs use a single numeric version. Revalidate unversioned imports.
            versioned = re.fullmatch(r"v=[0-9]+", request.query_string)
            response.headers["Cache-Control"] = "public, max-age=86400" if versioned else "no-cache"
        return response

    def _site_for_request(self, request):
        host = self._normalize_host(request.headers.get("Host", ""))
        site = self.domain_roots.get(host)
        if site:
            return site["root"], site["index"]
        return self.default_root, self.default_index

    def _resolve_file(self, root, rel_path, index):
        clean_path = rel_path.strip("/")
        file_path = root / clean_path if clean_path else root / index
        file_path = file_path.resolve()

        try:
            file_path.relative_to(root)
        except ValueError:
            return None

        if file_path.is_dir():
            file_path = (file_path / index).resolve()
            try:
                file_path.relative_to(root)
            except ValueError:
                return None

        if not file_path.is_file():
            return None
        return file_path

    @staticmethod
    def _needs_directory_redirect(root, rel_path):
        if not rel_path or rel_path.endswith("/"):
            return False

        clean_path = rel_path.strip("/")
        file_path = (root / clean_path).resolve()

        try:
            file_path.relative_to(root)
        except ValueError:
            return False

        return file_path.is_dir()

    def _make_domain_roots(self, domains):
        result = {}
        for domain_config in domains:
            domain = self._normalize_host(domain_config.get("domain", ""))
            if not domain:
                continue
            root = Path(domain_config.get("root", self.default_root)).resolve()
            index = domain_config.get("index", self.default_index)
            result[domain] = {"root": root, "index": index}
        return result

    @staticmethod
    def _normalize_host(host):
        return host.split(":", 1)[0].strip().lower()

    @staticmethod
    def _user_view(user):
        return {
            "id": user.id,
            "external_id": user.external_id,
            "username": user.username,
            "name": user.name,
            "scores": user.scores,
            "coins": user.coins,
        }


async def run_web_server(game, bot, stop_event):
    server = WebServer(game, bot=bot)
    await server.start()
    try:
        await stop_event.wait()
    finally:
        await server.stop()


async def main():
    stop_event = asyncio.Event()
    settings = GameConfig.app_optional("web_server", {})
    server = WebServer(game=None, config={
        "enabled": True,
        "rubber_assets_url": settings.get("rubber_assets_url", DEFAULT_URL),
        "rubber_release": settings.get("rubber_release"),
    })
    await server.start()
    try:
        await stop_event.wait()
    finally:
        await server.stop()


if __name__ == "__main__":
    asyncio.run(main())
