import asyncio
import mimetypes
import logging
from pathlib import Path

from aiohttp import web
from aiogram.exceptions import TelegramAPIError, TelegramBadRequest

from data.game_config import GameConfig
from web.certificates import CertificateManager
from web.game_launch import verify_game_launch


mimetypes.add_type("application/wasm", ".wasm")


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
        self.runner = None
        self.http_site = None
        self.https_site = None

    def create_app(self):
        app = web.Application()
        app["web_server"] = self
        app.router.add_get("/api/health", self.handle_health)
        app.router.add_get("/api/me", self.handle_me)
        app.router.add_get("/api/leaderboard", self.handle_leaderboard)
        app.router.add_post("/api/share-score", self.handle_share_score)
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

    def _game_context(self, request):
        if self.bot is None or self.game is None:
            raise web.HTTPServiceUnavailable()

        scheme, _, token = request.headers.get("Authorization", "").partition(" ")
        claims = verify_game_launch(token, self.bot.token) if scheme.lower() == "bearer" else None
        if claims is None:
            raise web.HTTPUnauthorized()
        return claims

    async def handle_leaderboard(self, request):
        context = self._game_context(request)
        try:
            scores = await self.bot.get_game_high_scores(**context)
        except TelegramAPIError as error:
            logging.warning("Telegram leaderboard request failed (%s)", type(error).__name__)
            return web.json_response({"error": "telegram_unavailable"}, status=502)

        return web.json_response({
            "scores": [
                {
                    "position": row.position,
                    "name": row.user.full_name or row.user.username or str(row.user.id),
                    "score": row.score,
                    "is_self": row.user.id == context["user_id"],
                }
                for row in scores
            ],
        }, headers={"Cache-Control": "no-store"})

    async def handle_share_score(self, request):
        context = self._game_context(request)
        try:
            body = await request.json()
        except (ValueError, TypeError):
            return web.json_response({"error": "invalid_json"}, status=400)

        score = body.get("score") if isinstance(body, dict) else None
        if type(score) is not int or not 1 <= score <= 2_147_483_647:
            return web.json_response({"error": "invalid_score"}, status=400)

        # SQLite retains the personal best used by the bot-wide top. Telegram
        # retains a separate best for each game message.
        if self.game.set_user_score(context["user_id"], score) is None:
            return web.json_response({"error": "player_not_found"}, status=404)

        try:
            await self.bot.set_game_score(score=score, **context)
        except TelegramAPIError as error:
            # Telegram rejects a score that is equal to or below the saved best.
            if not isinstance(error, TelegramBadRequest) or "BOT_SCORE_NOT_MODIFIED" not in error.message.upper():
                logging.warning("Telegram score update failed (%s)", type(error).__name__)
                return web.json_response({"error": "telegram_unavailable"}, status=502)

        return web.json_response({"ok": True}, headers={"Cache-Control": "no-store"})

    async def handle_file(self, request):
        rel_path = request.match_info.get("path", "")
        root, index = self._site_for_request(request)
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

        return web.FileResponse(file_path)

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
    server = WebServer(game=None, config={"enabled": True})
    await server.start()
    try:
        await stop_event.wait()
    finally:
        await server.stop()


if __name__ == "__main__":
    asyncio.run(main())
