import base64
import binascii
import hashlib
import hmac
import json
import time
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit


LAUNCH_TTL_SECONDS = 24 * 60 * 60


def _signature(payload, bot_token):
    key = hmac.digest(bot_token.encode(), b"rubber-telegram-game-launch", hashlib.sha256)
    return hmac.new(key, payload.encode(), hashlib.sha256).hexdigest()


def game_launch_url(url, bot_token, user_id, message):
    claims = {"user_id": user_id, **message, "expires": int(time.time()) + LAUNCH_TTL_SECONDS}
    payload = base64.urlsafe_b64encode(json.dumps(claims, separators=(",", ":")).encode()).decode().rstrip("=")
    signature = _signature(payload, bot_token)
    # Match the context across relaunches so a pending score stays tied to the same player and message.
    context = dict(claims)
    del context["expires"]
    scope = _signature(json.dumps(context, sort_keys=True), bot_token)
    parts = urlsplit(url)
    params = dict(parse_qsl(parts.fragment, keep_blank_values=True))
    params.update(rubber_launch=f"{payload}.{signature}", rubber_scope=scope)
    return urlunsplit(parts._replace(fragment=urlencode(params)))


def verify_game_launch(token, bot_token):
    if not bot_token or not token or len(token) > 4096:
        return None
    try:
        payload, signature = token.split(".", 1)
        if not hmac.compare_digest(_signature(payload, bot_token), signature):
            return None
        claims = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
        if claims.pop("expires") <= time.time():
            return None
        return claims
    except (ValueError, TypeError, KeyError, binascii.Error):
        return None
