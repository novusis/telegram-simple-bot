"""Rubber game API: one JSON RPC endpoint, POST /api/v1/rpc.

Request message:  {"v": 1, "id": 7, "m": "score.submit", "a": "<launch token>", "p": {"score": 120}}
Response message: {"v": 1, "id": 7, "ok": true, "r": {...}}
                  {"v": 1, "id": 7, "ok": false, "e": "unauthorized"}

Methods are described in docs/API.md.
"""

import logging

from aiogram.exceptions import TelegramAPIError, TelegramBadRequest

from web.game_launch import verify_game_launch

VERSION = 1

MAX_SCORE = 2_147_483_647
MAX_TOP = 100


class ApiError(Exception):
    def __init__(self, code):
        super().__init__(code)
        self.code = code


class GameApi:
    def __init__(self, game, bot):
        self.game = game
        self.bot = bot
        self.methods = {
            "session.get": self.session_get,
            "score.submit": self.score_submit,
            "leaderboard.get": self.leaderboard_get,
            "top.get": self.top_get,
        }

    async def handle_message(self, message):
        request_id = message.get("id")
        if type(request_id) is not int:
            request_id = 0

        try:
            if message.get("v") != VERSION:
                raise ApiError("bad_version")
            handler = self.methods.get(message.get("m"))
            if handler is None:
                raise ApiError("unknown_method")
            params = message.get("p") or {}
            if not isinstance(params, dict):
                raise ApiError("bad_params")
            if self.game is None or self.bot is None:
                raise ApiError("unavailable")

            context = verify_game_launch(message.get("a"), self.bot.token)
            if context is None:
                raise ApiError("unauthorized")

            result = await handler(context, params)
        except ApiError as error:
            return {"v": VERSION, "id": request_id, "ok": False, "e": error.code}
        except Exception:
            logging.exception("Rubber API method %r failed", message.get("m"))
            return {"v": VERSION, "id": request_id, "ok": False, "e": "internal"}

        return {"v": VERSION, "id": request_id, "ok": True, "r": result}

    async def session_get(self, context, _params):
        user = self.game.get_user(context["user_id"], False)
        if user is None:
            raise ApiError("player_not_found")
        return {
            "user_id": context["user_id"],
            "name": self._display_name(user),
            "best": user.scores or 0,
        }

    async def score_submit(self, context, params):
        score = params.get("score")
        if type(score) is not int or not 1 <= score <= MAX_SCORE:
            raise ApiError("invalid_score")

        # SQLite keeps the personal best for the bot-wide top. Telegram keeps a
        # separate best for each game message.
        user = self.game.set_user_score(context["user_id"], score)
        if user is None:
            raise ApiError("player_not_found")

        telegram_updated = True
        try:
            await self.bot.set_game_score(score=score, **context)
        except TelegramAPIError as error:
            # Telegram rejects a score that is equal to or below the saved best.
            if not isinstance(error, TelegramBadRequest) or "BOT_SCORE_NOT_MODIFIED" not in error.message.upper():
                logging.warning("Telegram score update failed (%s)", type(error).__name__)
                raise ApiError("telegram_unavailable")
            telegram_updated = False

        return {"best": user.scores or 0, "telegram_updated": telegram_updated}

    async def leaderboard_get(self, context, _params):
        try:
            rows = await self.bot.get_game_high_scores(**context)
        except TelegramAPIError as error:
            logging.warning("Telegram leaderboard request failed (%s)", type(error).__name__)
            raise ApiError("telegram_unavailable")

        return {
            "scores": [
                {
                    "position": row.position,
                    "name": row.user.full_name or row.user.username or str(row.user.id),
                    "score": row.score,
                    "is_self": row.user.id == context["user_id"],
                }
                for row in rows
            ],
        }

    async def top_get(self, context, params):
        limit = params.get("limit", 15)
        if type(limit) is not int or not 1 <= limit <= MAX_TOP:
            raise ApiError("bad_params")

        self_id = str(context["user_id"])
        return {
            "scores": [
                {
                    "position": position,
                    "name": self._display_name(user),
                    "score": user.scores,
                    "is_self": str(user.external_id) == self_id,
                }
                for position, user in enumerate(self.game.get_top_players(limit), start=1)
            ],
        }

    @staticmethod
    def _display_name(user):
        return user.name or user.username or str(user.external_id)


__all__ = ["GameApi", "ApiError", "VERSION"]
