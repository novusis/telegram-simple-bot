"""Rubber as a Telegram Mini App (docs/API.md, section 1 and 3.3).

- verify_init_data checks Telegram.WebApp.initData (HMAC-SHA-256 with the "WebAppData" key) and returns
  the RPC context {"user_id", "mini_app", "start_param", "chat_type", "chat_instance", "user"}.
- mini_app_link builds https://t.me/<bot>/<app>?startapp=<param> (or the Main Mini App link).
- share_result builds the card a player shares: a GIF/MP4 or photo (or text) with the "Play" url button.

Settings, all optional, in data/share_config.json, section mini_app (same on every server):
    {"enabled": true, "name": "game_rubber", "share_media_url": "https://.../share.mp4",
     "share_media_type": "mpeg4", "share_thumbnail_url": "https://.../share.jpg"}
A server can override single keys in data/app_config_*.json, section application.mini_app
(for example "enabled": false on a test server).
"""

import hashlib
import hmac
import json
import os
import re
import time
from urllib.parse import parse_qsl, quote, urlencode

from data.game_config import GameConfig

INIT_DATA_TTL_SECONDS = 24 * 60 * 60
MAX_INIT_DATA_LENGTH = 8192
# Telegram allows A-Z, a-z, 0-9, _ and - in start parameters; 64 characters as for /start.
START_PARAM_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
REFERRAL_PREFIX = "ref_"
MEDIA_TYPES = ("mpeg4", "gif", "photo")
SHARE_CONFIG_PATH = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data", "share_config.json")


def load_share_settings(path=SHARE_CONFIG_PATH):
    """The "mini_app" section of share_config.json, {} when it is missing."""
    with open(path, "r", encoding="utf-8") as f:
        value = json.load(f).get("mini_app") or {}
    return value if isinstance(value, dict) else {}


SHARE_SETTINGS = load_share_settings()


def settings():
    """mini_app from share_config.json with keys of application.mini_app from the app config on top."""
    config = GameConfig.app_config or {}
    override = (config.get("application") or {}).get("mini_app") or {}
    if not isinstance(override, dict):
        override = {}
    return {**SHARE_SETTINGS, **override}


def enabled():
    return bool(settings().get("enabled"))


def app_name():
    name = str(settings().get("name") or "")
    return name if re.fullmatch(r"[A-Za-z0-9_]{3,64}", name) else ""


def mini_app_link(bot_username, start_param=None):
    """Direct link of the Mini App (t.me/<bot>/<name>) or, without a name, of the Main Mini App."""
    name = app_name()
    base = f"https://t.me/{bot_username}/{name}" if name else f"https://t.me/{bot_username}"
    if start_param:
        return f"{base}?startapp={quote(start_param, safe='')}"
    return base if name else f"{base}?startapp"


def referral_param(code):
    return f"{REFERRAL_PREFIX}{code}"


def referral_code(start_param):
    """The referral code of start_param "ref_<code>", or None."""
    if start_param and start_param.startswith(REFERRAL_PREFIX):
        return start_param[len(REFERRAL_PREFIX):] or None
    return None


def looks_like_init_data(value):
    """initData is a query string with hash=; the game launch token (base64url.hex) has no "="."""
    return isinstance(value, str) and "hash=" in value


def _secret_key(bot_token):
    return hmac.new(b"WebAppData", bot_token.encode(), hashlib.sha256).digest()


def sign_init_data(fields, bot_token):
    """initData string for fields (tests and local tools): adds hash like Telegram does."""
    check = "\n".join(f"{key}={fields[key]}" for key in sorted(fields))
    signature = hmac.new(_secret_key(bot_token), check.encode(), hashlib.sha256).hexdigest()
    return urlencode({**fields, "hash": signature})


def verify_init_data(init_data, bot_token, now=None, ttl=INIT_DATA_TTL_SECONDS):
    """RPC context from Telegram.WebApp.initData, or None when the data is not signed by the bot,
    is older than ttl or has no user."""
    if not bot_token or not looks_like_init_data(init_data) or len(init_data) > MAX_INIT_DATA_LENGTH:
        return None
    try:
        pairs = parse_qsl(init_data, keep_blank_values=True, strict_parsing=True)
    except ValueError:
        return None
    fields = {}
    for key, value in pairs:
        if key in fields:
            return None
        fields[key] = value
    received = fields.pop("hash", "")
    # Every field except hash takes part in the check, signature (Ed25519 for third parties) included.
    check = "\n".join(f"{key}={fields[key]}" for key in sorted(fields))
    expected = hmac.new(_secret_key(bot_token), check.encode(), hashlib.sha256).hexdigest()
    if not received or not hmac.compare_digest(expected, received):
        return None

    try:
        auth_date = int(fields.get("auth_date", "0"))
        user = json.loads(fields.get("user", ""))
        user_id = int(user["id"])
    except (ValueError, TypeError, KeyError):
        return None
    now = time.time() if now is None else now
    if auth_date <= 0 or auth_date + ttl < now or user_id <= 0:
        return None

    start_param = fields.get("start_param", "")
    context = {
        "user_id": user_id,
        "mini_app": True,
        "start_param": start_param if START_PARAM_RE.match(start_param) else "",
        "chat_type": fields.get("chat_type", ""),
        "chat_instance": fields.get("chat_instance", ""),
        "user": {
            "username": str(user.get("username") or ""),
            "first_name": str(user.get("first_name") or ""),
        },
    }
    return context


def share_result(result_id, caption, button_text, url):
    """The shared card: the configured media (MP4, GIF or photo) with a caption, or a text message,
    and one url button that opens the Mini App. web_app buttons work only in private chats, so the
    card uses a t.me link that also opens in groups and channels."""
    from aiogram.types import (InlineKeyboardButton, InlineKeyboardMarkup, InlineQueryResultArticle,
                               InlineQueryResultGif, InlineQueryResultMpeg4Gif, InlineQueryResultPhoto,
                               InputTextMessageContent)

    markup = InlineKeyboardMarkup(inline_keyboard=[[InlineKeyboardButton(text=button_text, url=url)]])
    config = settings()
    media_url = str(config.get("share_media_url") or "")
    media_type = str(config.get("share_media_type") or "mpeg4")
    thumbnail = str(config.get("share_thumbnail_url") or media_url)
    if media_url.startswith("https://") and media_type in MEDIA_TYPES:
        if media_type == "mpeg4":
            return InlineQueryResultMpeg4Gif(id=result_id, mpeg4_url=media_url, thumbnail_url=thumbnail,
                                             caption=caption, parse_mode="HTML", reply_markup=markup)
        if media_type == "gif":
            return InlineQueryResultGif(id=result_id, gif_url=media_url, thumbnail_url=thumbnail,
                                        caption=caption, parse_mode="HTML", reply_markup=markup)
        return InlineQueryResultPhoto(id=result_id, photo_url=media_url, thumbnail_url=thumbnail,
                                      caption=caption, parse_mode="HTML", reply_markup=markup)
    return InlineQueryResultArticle(id=result_id, title=button_text, description=re.sub(r"<[^>]+>", "", caption),
                                    input_message_content=InputTextMessageContent(message_text=caption, parse_mode="HTML"),
                                    reply_markup=markup)


__all__ = [
    "enabled", "app_name", "mini_app_link", "referral_param", "referral_code", "looks_like_init_data",
    "sign_init_data", "verify_init_data", "share_result", "settings",
]
