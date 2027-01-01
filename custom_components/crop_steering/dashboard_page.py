"""The dashboard's page, which is shipped gzipped (www/dashboard.html.gz).

Home Assistant sends a file as it is on the disk, so the page went out as 1.4 MB every time a browser
fetched it. Gzipped it is a third of that, on the disk and on its way.
"""

from __future__ import annotations

import gzip
from pathlib import Path

from aiohttp import hdrs, web
from homeassistant.components.http import HomeAssistantView
from homeassistant.core import HomeAssistant

PAGE = Path(__file__).parent / "www" / "dashboard.html"


def _unpacked() -> bytes:
    return gzip.decompress(PAGE.with_name(f"{PAGE.name}.gz").read_bytes())


class DashboardPage(HomeAssistantView):
    """The page at its own address, which the panel opens with the version after it (setup_panel.py)."""

    url = "/crop_steering/dashboard.html"
    name = "crop_steering:dashboard"
    # As any file in www: it holds nothing of anybody's, and asks Home Assistant for what it shows.
    requires_auth = False

    def __init__(self, hass: HomeAssistant) -> None:
        self.hass = hass

    async def get(self, request: web.Request) -> web.StreamResponse:
        if "gzip" in request.headers.get(hdrs.ACCEPT_ENCODING, "").lower():
            return web.FileResponse(PAGE)  # aiohttp finds the .gz, and sends it as gzip
        # Every browser takes gzip, but a proxy or a virus scanner on the way can strip that it does.
        return web.Response(
            body=await self.hass.async_add_executor_job(_unpacked),
            content_type="text/html",
            charset="utf-8",
            headers={hdrs.VARY: hdrs.ACCEPT_ENCODING},
        )
