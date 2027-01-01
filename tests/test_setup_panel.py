"""The bundled dashboard is registered once, at its address and its old one, and preserves another
owner's panel."""

import asyncio
import sys
from types import ModuleType, SimpleNamespace

import pytest


@pytest.fixture(autouse=True)
def views(monkeypatch):
    """The views registered. The page's own (dashboard_page.py) needs aiohttp, which these tests run
    without: tests_ha/test_dashboard_page.py drives it over the real web server."""
    page = ModuleType("custom_components.crop_steering.dashboard_page")
    page.DashboardPage = lambda hass: "the page"
    monkeypatch.setitem(sys.modules, page.__name__, page)
    return []


def test_panel_registration_uses_async_paths_and_never_replaces_existing_panel(
    monkeypatch, views
):
    from custom_components.crop_steering import setup_panel
    from custom_components.crop_steering.const import SOFTWARE_VERSION

    calls = []
    frontend = ModuleType("homeassistant.components.frontend")
    frontend.async_register_built_in_panel = lambda *a, **k: calls.append(
        {"component": a[1], **k}
    )
    frontend.async_remove_panel = lambda *a: calls.append("removed")
    frontend.async_panel_exists = lambda *a: False
    components = ModuleType("homeassistant.components")
    components.frontend = frontend
    http = ModuleType("homeassistant.components.http")
    http.StaticPathConfig = lambda *a: a
    monkeypatch.setitem(sys.modules, "homeassistant.components", components)
    monkeypatch.setitem(sys.modules, "homeassistant.components.frontend", frontend)
    monkeypatch.setitem(sys.modules, "homeassistant.components.http", http)
    paths = []

    async def register(items):
        paths.extend(items)

    hass = SimpleNamespace(
        data={},
        http=SimpleNamespace(
            async_register_static_paths=register, register_view=views.append
        ),
    )
    asyncio.run(setup_panel.async_setup_panel(hass))
    asyncio.run(setup_panel.async_setup_panel(hass))
    assert len(paths) == 1 and views == ["the page"]
    assert [call["frontend_url_path"] for call in calls] == [
        "phase-control",
        "crop-steering",
    ]
    for call in calls:
        # A release is a new URL, so no browser keeps showing the last release's cached page.
        assert (
            call["config"]["url"]
            == f"/crop_steering/dashboard.html?v={SOFTWARE_VERSION}"
        )
        assert call["component"] == "custom"
        # A custom panel, so Home Assistant draws no title bar above it: its element holds the page.
        assert call["config"]["_panel_custom"] == {
            "name": "crop-steering-panel",
            "module_url": f"/crop_steering/panel.js?v={SOFTWARE_VERSION}",
            "embed_iframe": False,
            "trust_external": False,
        }
    # Only its own address is in the sidebar. The old one goes on to it.
    new, old = calls
    assert (new["show_in_sidebar"], old["show_in_sidebar"]) == (True, False)
    assert "moved_to" not in new["config"]
    assert old["config"]["moved_to"] == "/phase-control"
    assert paths[0][0] == "/crop_steering"
    assert paths[0][2] is False
    setup_panel.async_unload_panel(hass)
    assert calls[2:] == ["removed", "removed"]
    frontend.async_panel_exists = lambda *a: True
    asyncio.run(setup_panel.async_setup_panel(hass))
    assert len(calls) == 4


def test_concurrent_room_setup_registers_the_panels_and_one_static_path(
    monkeypatch, views
):
    from custom_components.crop_steering import setup_panel

    registered = set()
    calls = []
    paths = []
    frontend = ModuleType("homeassistant.components.frontend")

    def register_panel(*args, **kwargs):
        panel = kwargs["frontend_url_path"]
        if panel in registered:
            raise ValueError(f"Overwriting panel {panel}")
        registered.add(panel)
        calls.append(kwargs)

    frontend.async_panel_exists = lambda hass, panel: panel in registered
    frontend.async_register_built_in_panel = register_panel
    components = ModuleType("homeassistant.components")
    components.frontend = frontend
    http = ModuleType("homeassistant.components.http")
    http.StaticPathConfig = lambda *args: args
    monkeypatch.setitem(sys.modules, "homeassistant.components", components)
    monkeypatch.setitem(sys.modules, "homeassistant.components.frontend", frontend)
    monkeypatch.setitem(sys.modules, "homeassistant.components.http", http)

    async def register_paths(items):
        paths.extend(items)
        # Both config-entry setup tasks reach this await before either can register.
        await asyncio.sleep(0)

    hass = SimpleNamespace(
        data={},
        http=SimpleNamespace(
            async_register_static_paths=register_paths, register_view=views.append
        ),
    )

    async def setup_both():
        await asyncio.gather(
            setup_panel.async_setup_panel(hass), setup_panel.async_setup_panel(hass)
        )

    asyncio.run(setup_both())
    assert registered == {"phase-control", "crop-steering"}
    assert len(calls) == 2 and len(paths) == 1 and views == ["the page"]


def _panel_rig(monkeypatch):
    from custom_components.crop_steering import setup_panel

    observed = SimpleNamespace(
        panels=set(),
        registrations=[],
        removals=[],
        paths=[],
        path_attempts=0,
        panel_attempts=0,
        path_failures=0,
        panel_failures=0,
        during_static=None,
    )
    frontend = ModuleType("homeassistant.components.frontend")

    def register_panel(*args, **kwargs):
        observed.panel_attempts += 1
        if observed.panel_failures:
            observed.panel_failures -= 1
            raise RuntimeError("frontend not ready")
        panel = kwargs["frontend_url_path"]
        if panel in observed.panels:
            raise ValueError(f"Overwriting panel {panel}")
        observed.panels.add(panel)
        observed.registrations.append(kwargs)

    def remove_panel(hass, panel):
        observed.panels.remove(panel)
        observed.removals.append(panel)

    def register_static(items):
        observed.path_attempts += 1
        if observed.path_failures:
            observed.path_failures -= 1
            raise RuntimeError("HTTP registration failed")
        observed.paths.extend(items)
        if observed.during_static:
            observed.during_static()

    async def register_paths(items):
        await asyncio.sleep(0)
        register_static(items)

    frontend.async_panel_exists = lambda hass, panel: panel in observed.panels
    frontend.async_register_built_in_panel = register_panel
    frontend.async_remove_panel = remove_panel
    components = ModuleType("homeassistant.components")
    components.frontend = frontend
    http = ModuleType("homeassistant.components.http")
    http.StaticPathConfig = lambda *args: args
    for name, module in (
        ("homeassistant.components", components),
        ("homeassistant.components.frontend", frontend),
        ("homeassistant.components.http", http),
    ):
        monkeypatch.setitem(sys.modules, name, module)
    transport = SimpleNamespace(
        async_register_static_paths=register_paths, register_view=lambda view: None
    )
    return setup_panel, SimpleNamespace(data={}, http=transport), observed


def test_panel_registration_failure_releases_lock_for_waiting_room(monkeypatch):
    panel, hass, observed = _panel_rig(monkeypatch)
    observed.panel_failures = 1

    async def concurrent_retry():
        return await asyncio.gather(
            panel.async_setup_panel(hass),
            panel.async_setup_panel(hass),
            return_exceptions=True,
        )

    results = asyncio.run(concurrent_retry())
    assert isinstance(results[0], RuntimeError) and results[1] is None
    assert observed.panel_attempts == 3
    assert observed.path_attempts == 1
    assert observed.panels == {panel.PANEL, panel.OLD_PANEL}


def test_static_registration_failure_is_retried_without_false_success(monkeypatch):
    panel, hass, observed = _panel_rig(monkeypatch)
    observed.path_failures = 1

    async def concurrent_retry():
        return await asyncio.gather(
            panel.async_setup_panel(hass),
            panel.async_setup_panel(hass),
            return_exceptions=True,
        )

    results = asyncio.run(concurrent_retry())
    assert isinstance(results[0], RuntimeError) and results[1] is None
    assert observed.path_attempts == 2 and len(observed.paths) == 1
    assert observed.panel_attempts == 2


def _opens(observed):
    """Each address that opens the dashboard: whether the sidebar has it, and where it goes on to."""
    return {
        call["frontend_url_path"]: (
            call["show_in_sidebar"],
            call["config"].get("moved_to"),
        )
        for call in observed.registrations
    }


@pytest.mark.parametrize("when", ["before", "during the HTTP await"])
def test_somebody_elses_dashboard_at_its_address_leaves_ours_at_the_old_one(
    monkeypatch, when
):
    """A grower's own dashboard called PHASE Control has /phase-control. It stays, and the update
    changes nothing for them: ours is still in the sidebar, at the address it always had.
    """
    panel, hass, observed = _panel_rig(monkeypatch)
    if when == "before":
        observed.panels.add(panel.PANEL)
    else:
        observed.during_static = lambda: observed.panels.add(panel.PANEL)
    assert panel.address(hass) == "/phase-control"  # until it is known to be taken
    asyncio.run(panel.async_setup_panel(hass))
    assert _opens(observed) == {"crop-steering": (True, None)}
    assert panel.address(hass) == "/crop-steering"
    panel.async_unload_panel(hass)
    assert observed.panels == {panel.PANEL}  # theirs, and never removed by us
    assert observed.removals == [panel.OLD_PANEL]


def test_somebody_elses_dashboard_at_the_old_address_keeps_it(monkeypatch):
    panel, hass, observed = _panel_rig(monkeypatch)
    observed.panels.add(panel.OLD_PANEL)
    asyncio.run(panel.async_setup_panel(hass))
    assert _opens(observed) == {"phase-control": (True, None)}
    assert panel.address(hass) == "/phase-control"
    panel.async_unload_panel(hass)
    assert observed.panels == {panel.OLD_PANEL}
    assert observed.removals == [panel.PANEL]


def test_nothing_is_registered_or_removed_when_both_addresses_are_taken(monkeypatch):
    panel, hass, observed = _panel_rig(monkeypatch)
    observed.panels.update({panel.PANEL, panel.OLD_PANEL})
    asyncio.run(panel.async_setup_panel(hass))
    panel.async_unload_panel(hass)
    assert observed.panels == {panel.PANEL, panel.OLD_PANEL}
    assert observed.path_attempts == observed.panel_attempts == 0
    assert observed.removals == []


def test_unregister_then_register_keeps_the_existing_static_path(monkeypatch):
    panel, hass, observed = _panel_rig(monkeypatch)
    asyncio.run(panel.async_setup_panel(hass))
    panel.async_unload_panel(hass)
    assert observed.panels == set()
    asyncio.run(panel.async_setup_panel(hass))
    assert observed.panels == {panel.PANEL, panel.OLD_PANEL}
    assert observed.path_attempts == 1 and observed.panel_attempts == 4
    assert observed.removals == [panel.PANEL, panel.OLD_PANEL]
