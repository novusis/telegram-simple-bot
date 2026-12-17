"""Rubber game API: one JSON RPC endpoint, POST /api/v1/rpc.

Request message:  {"v": 1, "id": 7, "m": "score.submit", "a": "<launch token or initData>", "p": {"score": 120}}
Response message: {"v": 1, "id": 7, "ok": true, "r": {...}}
                  {"v": 1, "id": 7, "ok": false, "e": "unauthorized"}

Methods are described in docs/API.md.
"""

import asyncio
import logging
from html import escape

from aiogram.exceptions import TelegramAPIError, TelegramBadRequest, TelegramForbiddenError
from aiogram.types import LabeledPrice

import utils
from data.game_config import GameConfig
from throws import PROMO_ID, ThrowsError, ThrowsService
from web import benchmarks, mini_app
from web.game_launch import verify_game_launch

VERSION = 1

MAX_SCORE = 2_147_483_647
MAX_TOP = 100
SHARE_KINDS = ("invite", "score")
# Keys of the game message in a launch context: setGameScore and getGameHighScores take them.
MESSAGE_KEYS = ("chat_id", "message_id", "inline_message_id")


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
            "throws.get": self.throws_get,
            "attempt.start": self.attempt_start,
            "attempt.booster": self.attempt_booster,
            "attempt.finish": self.attempt_finish,
            "friends.get": self.friends_get,
            "invite.get": self.invite_get,
            "daily.get": self.daily_get,
            "daily.claim": self.daily_claim,
            "purchase.create": self.purchase_create,
            "purchase.send": self.purchase_send,
            "bot.get": self.bot_get,
            "stats.send": self.stats_send,
            "benchmark.save": self.benchmark_save,
            "share.prepare": self.share_prepare,
        }
        # Methods without the launch token: a page opened outside Telegram shows the bot contact.
        self.public_methods = {"bot.get"}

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

            if message.get("m") in self.public_methods:
                context = None
            else:
                context = self._authorize(message.get("a"))

            result = await handler(context, params)
        except ThrowsError as error:
            return {"v": VERSION, "id": request_id, "ok": False, "e": error.code}
        except ApiError as error:
            return {"v": VERSION, "id": request_id, "ok": False, "e": error.code}
        except Exception:
            logging.exception("Rubber API method %r failed", message.get("m"))
            return {"v": VERSION, "id": request_id, "ok": False, "e": "internal"}

        return {"v": VERSION, "id": request_id, "ok": True, "r": result}

    def _authorize(self, auth):
        """Context of the launch token from the game message or of Telegram.WebApp.initData (Mini App)."""
        if mini_app.looks_like_init_data(auth):
            context = mini_app.verify_init_data(auth, self.bot.token)
            if context is None:
                raise ApiError("unauthorized")
            if self.game.get_user(context["user_id"], False) is None:
                # The first launch of the Mini App registers the player, as Play on a game message does.
                # chat_id stays 0 until the player starts the private chat with the bot.
                info = context["user"]
                self.game.register_user(context["user_id"], info["username"], info["first_name"], 0)
            return context
        context = verify_game_launch(auth, self.bot.token)
        if context is None:
            raise ApiError("unauthorized")
        return context

    @staticmethod
    def _game_message(context):
        """chat_id/message_id or inline_message_id of the launch game message; {} for the Mini App."""
        return {key: context[key] for key in MESSAGE_KEYS if key in context}

    def _user(self, context):
        user = self.game.get_user(context["user_id"], False)
        if user is None:
            raise ApiError("player_not_found")
        return user

    @property
    def throws(self):
        return self.game.throws

    async def session_get(self, context, params):
        sid = params.get("sid")
        if "sid" in params and not ThrowsService.valid_attempt_id(sid):
            raise ApiError("bad_params")
        user = self._user(context)
        try:
            username = await utils.bot_username(self.bot)
        except TelegramAPIError as error:
            logging.warning("Telegram getMe failed (%s)", type(error).__name__)
            username = ""
        invited_by = await self._apply_start_param(user, context)
        return {
            "user_id": context["user_id"],
            "name": self._display_name(user),
            "best": user.scores or 0,
            "week_best": self.throws.week_best(user.id),
            "throws": self.throws.get_throws(user.id),
            "attempts_required": self.throws.config.require_attempts,
            "bot_chat": user.has_bot_chat(),
            "bot_url": f"https://t.me/{username}" if username else "",
            "admin": self._is_admin(user),
            "launch": "mini_app" if context.get("mini_app") else "game",
            # leaderboard.get has a table: the game message, or the chat the Mini App was opened from.
            "chat_scores": bool(self._game_message(context) or context.get("chat_instance")),
            "invited_by": invited_by,
            **({"offer": self.throws.welcome_offer(user.id, sid)} if sid else {}),
        }

    async def _apply_start_param(self, user, context):
        """Mini App link with startapp=ref_<code>: the player and the inviter become friends, and the
        inviter gets invite_bonus once if the player has not started the private chat with the bot
        (the same rule as /start ref_<code>, docs/API.md 3.2). Returns the inviter's name when the
        friendship is new, otherwise "". Repeated launches with the same link change nothing."""
        code = mini_app.referral_code(context.get("start_param"))
        if not code:
            return ""
        inviter_id = self.throws.resolve_referral_code(code)
        if inviter_id is None or inviter_id == user.id:
            return ""
        inviter = self.game.users.get(inviter_id)
        if inviter is None:
            return ""
        new_friend = False
        if not self.throws.friendship_blocked(user.id, inviter_id):
            new_friend = self.game.add_user_to_followers(user, inviter)
            self.game.add_user_to_followers(inviter, user)
        bonus, inviter_throws = self.throws.apply_referral(inviter_id, user.id, user.external_id, not user.has_bot_chat())
        if (bonus or new_friend) and inviter.has_bot_chat():
            await self._notify_inviter(inviter, user, bonus, inviter_throws)
        return self._display_name(inviter) if new_friend else ""

    async def _notify_inviter(self, inviter, user, bonus, inviter_throws):
        templator = getattr(self.game, "templator", None)
        name = escape(self._display_name(user))
        if templator is None:
            text = f"{name} joined by your invite" + (f": +{bonus}" if bonus else "")
        elif bonus:
            text = templator.get("invite_bonus_received", name, bonus, inviter_throws["balance"])
        else:
            text = templator.get("invite_friend_added", name)
        try:
            await self.bot.send_message(inviter.chat_id, text)
        except TelegramAPIError as error:
            logging.info("Inviter notification failed (%s)", type(error).__name__)

    async def benchmark_save(self, context, params):
        if not self._is_admin(self._user(context)):
            raise ApiError("forbidden")
        try:
            return await asyncio.to_thread(benchmarks.save, params)
        except ValueError:
            raise ApiError("bad_params")

    async def stats_send(self, context, params):
        """A batch of game statistics events (docs/API.md, stats.send). Idempotent per (sid, seq)."""
        stats = getattr(self.game, "stats", None)
        if stats is None:
            raise ApiError("unavailable")
        try:
            return stats.ingest(context["user_id"], params)
        except ValueError as error:
            raise ApiError(str(error) or "bad_params")

    async def bot_get(self, _context, _params):
        """Bot contact for a client without the launch token (docs/API.md, bot.get)."""
        try:
            username = await utils.bot_username(self.bot)
        except TelegramAPIError as error:
            logging.warning("Telegram getMe failed (%s)", type(error).__name__)
            raise ApiError("telegram_unavailable")
        if not username:
            raise ApiError("telegram_unavailable")
        return {"bot_url": f"https://t.me/{username}", "username": username}

    @staticmethod
    def _is_admin(user):
        """Admins are listed by Telegram username in application.admins (same list as the bot commands)."""
        admins = GameConfig.app("admins") or []
        return bool(user.username) and user.username in admins

    async def score_submit(self, context, params):
        if self.throws.config.require_attempts or self.throws.has_ban(self._user(context).id):
            raise ApiError("attempt_required")
        score = params.get("score")
        if type(score) is not int or not 1 <= score <= MAX_SCORE:
            raise ApiError("invalid_score")

        # SQLite keeps the personal best for the bot-wide top. Telegram keeps a
        # separate best for each game message.
        user = self.game.set_user_score(context["user_id"], score)
        if user is None:
            raise ApiError("player_not_found")

        telegram_updated = await self._set_telegram_score(context, score)
        return {"best": user.scores or 0, "telegram_updated": telegram_updated}

    async def _set_telegram_score(self, context, score):
        message = self._game_message(context)
        if not message:
            # Mini App launch: no game message with a Telegram score table; a launch from a chat
            # keeps the chat's table on the server (chat_instance, see leaderboard.get).
            self.throws.record_chat_score(context.get("chat_instance"), self._user(context).id, score)
            return False
        try:
            await self.bot.set_game_score(score=score, user_id=context["user_id"], **message)
        except TelegramBadRequest as error:
            # Telegram rejects a score that is equal to or below the saved best (BOT_SCORE_NOT_MODIFIED).
            # Other bad requests are permanent for this game message (an old, deleted or foreign inline
            # message): a retry gets the same answer, so the result stays saved in SQLite only.
            if "BOT_SCORE_NOT_MODIFIED" not in error.message.upper():
                logging.warning("Telegram score update rejected for %s: %s", self._message_kind(context), error.message)
            return False
        except TelegramAPIError as error:
            logging.warning("Telegram score update failed (%s): %s", type(error).__name__, error.message)
            raise ApiError("telegram_unavailable")
        return True

    @staticmethod
    def _message_kind(context):
        return "inline message" if "inline_message_id" in context else "chat message"

    async def throws_get(self, context, _params):
        user = self._user(context)
        result = {"throws": self.throws.get_throws(user.id)}
        offer = self.throws.welcome_offer(user.id)
        if offer:
            result["offer"] = offer
        return result

    @staticmethod
    def _attempt_id(params):
        attempt_id = params.get("attempt_id")
        if not ThrowsService.valid_attempt_id(attempt_id):
            raise ApiError("bad_attempt")
        return attempt_id

    async def attempt_start(self, context, params):
        attempt_id = self._attempt_id(params)
        user = self._user(context)
        throws = self.throws.start_attempt(user.id, attempt_id)
        return {"attempt_id": attempt_id, "throws": throws}

    async def attempt_booster(self, context, params):
        attempt_id = self._attempt_id(params)
        index = params.get("index")
        if type(index) is not int or index < 0:
            raise ApiError("bad_params")
        user = self._user(context)
        credited, throws = self.throws.booster(user.id, attempt_id, index)
        return {"credited": credited, "throws": throws}

    async def attempt_finish(self, context, params):
        attempt_id = self._attempt_id(params)
        score = params.get("score")
        if type(score) is not int or not 0 <= score <= MAX_SCORE:
            raise ApiError("invalid_score")
        user = self._user(context)
        cheat = params.get("cheat", "")
        if cheat not in ("", "memory", "motion"):
            raise ApiError("bad_params")
        result = self.game.finish_attempt(user, attempt_id, score, cheat)

        # The stored score (not the repeated one) goes to Telegram, so a retry after
        # telegram_unavailable is safe.
        telegram_updated = False
        if result["score"] > 0:
            telegram_updated = await self._set_telegram_score(context, result["score"])
        response = {"best": result["best"], "week_best": result["week_best"], "telegram_updated": telegram_updated}
        if result["cheat"]:
            response["cheat"] = result["cheat"]
        return response

    async def friends_get(self, context, _params):
        user = self._user(context)
        week, ends_in, rows = self.throws.friends_week(user.id)
        return {
            "week_start": week,
            "week_ends_in": ends_in,
            "scores": [
                {
                    "position": position,
                    "name": row["name"] or row["username"] or str(row["external_id"]),
                    "score": row["score"],
                    "is_self": row["user_id"] == user.id,
                }
                for position, row in enumerate(rows, start=1)
            ],
        }

    async def invite_get(self, context, _params):
        user = self._user(context)
        try:
            username = await utils.bot_username(self.bot)
        except TelegramAPIError as error:
            logging.warning("Telegram getMe failed (%s)", type(error).__name__)
            raise ApiError("telegram_unavailable")
        code = self.throws.referral_code(user.id)
        return {
            "url": self._invite_url(username, code),
            "text": self.throws.config.invite_text,
            "bonus": self.throws.config.invite_bonus,
        }

    @staticmethod
    def _invite_url(username, code):
        """Mini App link with startapp=ref_<code> when the Mini App is enabled, otherwise /start ref_<code>."""
        if mini_app.enabled():
            return mini_app.mini_app_link(username, mini_app.referral_param(code))
        return utils.invite_url(username, code)

    async def share_prepare(self, context, params):
        """Stores the card for Telegram.WebApp.shareMessage (savePreparedInlineMessage): media or text,
        the caption and the Play button with the player's referral link (docs/API.md, share.prepare)."""
        kind = params.get("kind", "invite")
        if kind not in SHARE_KINDS:
            raise ApiError("bad_params")
        score = params.get("score", 0)
        if type(score) is not int or not 0 <= score <= MAX_SCORE:
            raise ApiError("bad_params")
        if kind == "score" and score <= 0:
            raise ApiError("bad_params")
        user = self._user(context)
        try:
            username = await utils.bot_username(self.bot)
        except TelegramAPIError as error:
            logging.warning("Telegram getMe failed (%s)", type(error).__name__)
            raise ApiError("telegram_unavailable")
        code = self.throws.referral_code(user.id)
        url = self._invite_url(username, code)
        caption, button = self._share_texts(kind, score)
        result = mini_app.share_result(f"{kind}_{code}"[:64], caption, button, url)
        try:
            prepared = await self.bot.save_prepared_inline_message(
                user_id=context["user_id"], result=result,
                allow_user_chats=True, allow_bot_chats=False, allow_group_chats=True, allow_channel_chats=True)
        except TelegramAPIError as error:
            logging.warning("Telegram savePreparedInlineMessage failed (%s): %s", type(error).__name__,
                            getattr(error, "message", ""))
            raise ApiError("telegram_unavailable")
        expires = prepared.expiration_date
        expires = int(expires.timestamp()) if hasattr(expires, "timestamp") else int(expires or 0)
        return {"id": prepared.id, "expires": expires, "url": url, "text": caption}

    def _share_texts(self, kind, score):
        """(caption, button text) of the shared card from the templates, English without a templator."""
        templator = getattr(self.game, "templator", None)
        if templator is None:
            caption = f"My throw: {score} m. Can you beat it?" if kind == "score" else self.throws.config.invite_text
            return caption, "Play"
        if kind == "score":
            caption = templator.get("share_score_caption", score)
        else:
            caption = templator.get("share_invite_caption", self.throws.config.invite_text)
        return caption, templator.get("share_play_button")

    @staticmethod
    def _daily_view(daily):
        """The daily reward without friend ids (docs/API.md, daily.get)."""
        return {
            "amount": daily["amount"],
            "claimed": daily["claimed"],
            "base": daily["base"],
            "per_friend": daily["per_friend"],
            "max_friends": daily["max_friends"],
            "active_friends": len(daily["counted_friends"]),
            "next_in": daily["next_in"],
            "throws": daily["throws"],
        }

    async def daily_get(self, context, _params):
        user = self._user(context)
        return self._daily_view(self.throws.daily_preview(user.id))

    async def daily_claim(self, context, _params):
        """Claims today's reward, as the bot's button does. A repeat the same UTC day credits nothing."""
        user = self._user(context)
        daily = self.throws.daily_claim(user.id)
        result = self._daily_view(daily)
        result["credited"] = daily["credited"]
        return result

    def _throws_invoice(self, context, params):
        """Validates the product and stores a throws_ invoice. Returns (product id, product, invoice fields)."""
        product_id = params.get("product")
        if type(product_id) is not str:
            raise ApiError("bad_params")
        user = self._user(context)
        if product_id == PROMO_ID:
            product = self.throws.welcome_offer(user.id)
            if not product:
                raise ApiError("offer_unavailable")
        else:
            product = self.throws.config.product(product_id)
            if product is None:
                raise ApiError("unknown_product")

        invoice_id = self.game.create_throws_invoice(user, product_id)
        templator = getattr(self.game, "templator", None)
        if templator is not None:
            title = templator.get("throws_invoice_title", product["count"])
            description = templator.get("throws_invoice_description", product["count"])
        else:
            title = description = f"{product['count']} throws"
        fields = {
            "title": title,
            "description": description,
            "payload": f"{self.game.THROWS_PAYLOAD_PREFIX}{invoice_id}",
            "currency": "XTR",
            "prices": [LabeledPrice(label=title, amount=product["stars"])],
            "provider_token": "",
        }
        return product_id, product, fields

    async def purchase_create(self, context, params):
        product_id, product, fields = self._throws_invoice(context, params)
        try:
            url = await self.bot.create_invoice_link(**fields)
        except TelegramAPIError as error:
            logging.warning("Telegram invoice link failed (%s)", type(error).__name__)
            raise ApiError("telegram_unavailable")
        return {"product": product_id, "count": product["count"], "stars": product["stars"], "url": url}

    async def purchase_send(self, context, params):
        """Sends the invoice to the player's private chat with the bot: the Telegram Games page has no
        Telegram.WebApp.openInvoice, and its webview does not open invoice links (docs/API.md)."""
        product_id, product, fields = self._throws_invoice(context, params)
        try:
            await self.bot.send_invoice(chat_id=context["user_id"], **fields)
        except (TelegramForbiddenError, TelegramBadRequest) as error:
            # The player has not started the bot, blocked it, or the private chat does not exist.
            logging.info("Telegram invoice not sent to the player (%s)", type(error).__name__)
            raise ApiError("chat_unavailable")
        except TelegramAPIError as error:
            logging.warning("Telegram invoice sending failed (%s)", type(error).__name__)
            raise ApiError("telegram_unavailable")
        try:
            username = await utils.bot_username(self.bot)
        except TelegramAPIError:
            username = ""
        return {
            "product": product_id,
            "count": product["count"],
            "stars": product["stars"],
            "bot_url": f"https://t.me/{username}" if username else "",
        }

    async def leaderboard_get(self, context, _params):
        message = self._game_message(context)
        if not message:
            # Mini App launch: the chat's table from chat_scores when the app was opened from a chat,
            # otherwise there is no table (clients show the friends or the global table).
            if not context.get("chat_instance"):
                raise ApiError("message_unavailable")
            user = self._user(context)
            return {
                "scores": [
                    {"position": position, "name": row["name"] or row["username"] or str(row["external_id"]),
                     "score": row["score"], "is_self": row["user_id"] == user.id}
                    for position, row in enumerate(self.throws.chat_top(context["chat_instance"], MAX_TOP), start=1)
                ],
            }
        try:
            rows = await self.bot.get_game_high_scores(user_id=context["user_id"], **message)
        except TelegramBadRequest as error:
            # The game message has no table for this player any more (see _set_telegram_score).
            logging.warning("Telegram leaderboard rejected for %s: %s", self._message_kind(context), error.message)
            raise ApiError("message_unavailable")
        except TelegramAPIError as error:
            logging.warning("Telegram leaderboard request failed (%s): %s", type(error).__name__, error.message)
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
        scores = [
            {
                "position": position,
                "name": self._display_name(user),
                "score": user.scores,
                "is_self": str(user.external_id) == self_id,
            }
            for position, user in enumerate(self.game.get_top_players(limit), start=1)
        ]
        result = {"scores": scores}
        if len(scores) == limit and not any(row["is_self"] for row in scores):
            user = self.game.get_user(context["user_id"], False)
            if user and not user.bot:
                place, score = self.game.get_player_place(user)
                if place and place > limit:
                    result["self_score"] = {
                        "position": place, "name": self._display_name(user), "score": score, "is_self": True,
                    }
        return result

    @staticmethod
    def _display_name(user):
        return user.name or user.username or str(user.external_id)


__all__ = ["GameApi", "ApiError", "VERSION"]
