"""Serve the bundled operator dashboard without copying files or sidebar YAML."""

import asyncio
from pathlib import Path

from .const import DOMAIN, PRODUCT_NAME, SOFTWARE_VERSION

PANEL = "phase-control"
# The dashboard's address up to 2.0.1. Bookmarks, wall tablets, cards and notifications already sent
# still open it, so it stays, out of the sidebar, and goes on to PANEL (www/panel.js).
OLD_PANEL = "crop-steering"
URL = "/crop_steering"
# The panel's element (www/panel.js): it holds the dashboard in a frame the size of the panel.
ELEMENT = "crop-steering-panel"


def _free(hass, frontend) -> list[str]:
    """The dashboard's addresses nobody else has. Home Assistant makes a dashboard's address from its
    title, so a grower's own one called PHASE Control already has PANEL."""
    return [
        path
        for path in (PANEL, OLD_PANEL)
        if not frontend.async_panel_exists(hass, path)
    ]


def address(hass) -> str:
    """Where Home Assistant opens the dashboard: PANEL, or OLD_PANEL where somebody else has that."""
    panels = hass.data.get(DOMAIN, {}).get("_setup", {}).get("panels")
    return f"/{panels[0] if panels else PANEL}"


async def async_setup_panel(hass):
    from homeassistant.components import frontend

    state = hass.data.setdefault(DOMAIN, {}).setdefault("_setup", {})
    # Config entries set up concurrently. Hold the shared lock across static-path
    # registration so another room cannot pass the panel guard during that await.
    lock = state.setdefault("panel_lock", asyncio.Lock())
    async with lock:
        if state.get("panels") or not _free(hass, frontend):
            return
        if not state.get("static_registered"):
            from homeassistant.components.http import StaticPathConfig

            from .dashboard_page import DashboardPage

            directory = str(Path(__file__).parent / "www")
            await hass.http.async_register_static_paths(
                [StaticPathConfig(URL, directory, False)]
            )
            hass.http.register_view(DashboardPage(hass))
            state["static_registered"] = True
        # Another integration can claim an address while HTTP registration yields. Somebody else's
        # panel is left alone, and only ours are listed, so our unload never removes it.
        state["panels"] = []
        for path in _free(hass, frontend):
            _register(hass, frontend, path, state["panels"])
            state["panels"].append(path)


def _register(hass, frontend, path, before):
    """Open the dashboard at `path`: in the sidebar when it is the first (`before` is empty),
    otherwise only going on to the first."""
    # A custom panel, not the built-in iframe one: Home Assistant draws its own title bar
    # above an iframe panel, and none above a custom panel. `_panel_custom` is what
    # panel_custom.async_register_panel registers (a module, not embedded in a frame of its
    # own), without depending on panel_custom.
    frontend.async_register_built_in_panel(
        hass,
        "custom",
        sidebar_title=PRODUCT_NAME,
        sidebar_icon="mdi:water-circle",
        frontend_url_path=path,
        # The page is served without cache headers, so a browser can keep showing the
        # previous release's copy for hours after an update. A new version is a new URL.
        config={
            "url": f"{URL}/dashboard.html?v={SOFTWARE_VERSION}",
            **({"moved_to": f"/{before[0]}"} if before else {}),
            "_panel_custom": {
                "name": ELEMENT,
                "module_url": f"{URL}/panel.js?v={SOFTWARE_VERSION}",
                "embed_iframe": False,
                "trust_external": False,
            },
        },
        require_admin=False,
        show_in_sidebar=not before,
    )


def async_unload_panel(hass):
    """Remove only the panels we registered, after the final entry unloads."""
    from homeassistant.components import frontend

    for path in hass.data.get(DOMAIN, {}).get("_setup", {}).pop("panels", []):
        frontend.async_remove_panel(hass, path)
