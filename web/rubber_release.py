"""Serve only the Unity entry page on the Telegram/API origin."""
import asyncio
import logging
import re
import time

import aiohttp
from aiohttp import web

DEFAULT_URL = "https://storage.googleapis.com/novusis-data/rubber/webgl"
MARKER = "__RUBBER_ASSETS__"


class RubberRelease:
    def __init__(self, base, release=""):
        self.base = base.rstrip("/")
        if not re.fullmatch(r"https://[a-zA-Z0-9.:-]+(?:/[a-zA-Z0-9_./-]+)*", self.base):
            raise ValueError("Expected HTTPS rubber_assets_url without query or fragment")
        if release and not re.fullmatch(r"[\w.-]+-[a-f0-9]{16}", release):
            raise ValueError("Invalid rubber_release")
        path = f"releases/{release}/index.html" if release else "latest.html"
        self.url = f"{self.base}/{path}"
        self.lock = asyncio.Lock()
        self.html = None
        self.refresh_at = 0

    async def fetch(self):
        async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=6)) as session:
            async with session.get(self.url, allow_redirects=False) as response:
                if response.status != 200:
                    raise ValueError(f"Release HTTP {response.status}")
                html = await response.text()
                if MARKER not in html or "</html>" not in html:
                    raise ValueError("Invalid WebGL entry page")
                return html.replace(MARKER, self.base)

    async def page(self):
        async with self.lock:
            if time.monotonic() >= self.refresh_at:
                try:
                    self.html = await self.fetch()
                except (aiohttp.ClientError, asyncio.TimeoutError, ValueError):
                    logging.exception("Rubber release unavailable")
                self.refresh_at = time.monotonic() + 30
        headers = {"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"}
        if not self.html:
            raise web.HTTPServiceUnavailable(text="Rubber temporarily unavailable",
                                             headers={**headers, "Retry-After": "30"})
        return web.Response(text=self.html, content_type="text/html", headers=headers)
