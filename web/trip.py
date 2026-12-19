"""Same-origin gateway to the independent Treasure Trip bot."""

from ipaddress import IPv4Address, IPv4Network
from urllib.parse import urlsplit

from aiohttp import ClientError, ClientSession, ClientTimeout, DummyCookieJar, web

SESSION = web.AppKey("trip_session", ClientSession)
AUTH = "X-Telegram-Init-Data"


async def client(app):
    async with ClientSession(
        cookie_jar=DummyCookieJar(), timeout=ClientTimeout(total=10)
    ) as session:
        app[SESSION] = session
        yield


def valid_endpoint(endpoint):
    """Only forward initData to a configured service, never a client-supplied URL."""
    if (
        not isinstance(endpoint, str)
        or not endpoint
        or any(c.isspace() for c in endpoint)
    ):
        return False
    try:
        target = urlsplit(endpoint)
        if (
            not target.hostname
            or target.username is not None
            or target.fragment
            or target.port == 0
        ):
            return False
        if target.scheme == "https":
            return True
        if target.scheme != "http":
            return False
        if target.hostname in {"127.0.0.1", "::1"}:
            return True
        # Numeric address only. Do not resolve arbitrary hostnames for plaintext HTTP.
        ip = IPv4Address(target.hostname)
        return (
            ip in IPv4Network("100.64.0.0/10")
            and str(ip) != "100.100.100.100"
            and endpoint == f"http://{ip}:8096/trip/play"
        )
    except ValueError:
        return False


def register(app, endpoint):
    configured = valid_endpoint(endpoint)

    async def play(request):
        if not configured:
            raise web.HTTPServiceUnavailable(text="Treasure Trip endpoint unavailable")
        if request.content_type != "application/json":
            raise web.HTTPUnsupportedMediaType()
        body = await request.read()
        if len(body) > 4096:
            raise web.HTTPRequestEntityTooLarge(max_size=4096, actual_size=len(body))
        headers = {
            "Content-Type": "application/json",
            AUTH: request.headers.get(AUTH, ""),
        }
        try:
            async with request.app[SESSION].post(
                endpoint, data=body, headers=headers, allow_redirects=False
            ) as response:
                if 300 <= response.status < 400 or (
                    response.ok and response.content_type != "application/json"
                ):
                    raise web.HTTPBadGateway()
                return web.Response(
                    status=response.status,
                    body=await response.read()
                    if response.content_type == "application/json"
                    else b"",
                    content_type="application/json"
                    if response.content_type == "application/json"
                    else "text/plain",
                    headers={"Cache-Control": "no-store"},
                )
        except (TimeoutError, ClientError):
            raise web.HTTPServiceUnavailable() from None

    if configured:
        app.cleanup_ctx.append(client)
    app.router.add_post("/trip/play", play)
