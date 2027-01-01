"""The dashboard's page over Home Assistant's own web server. It is shipped gzipped, and nothing else of
it is: a browser is sent that, and whatever can't take gzip still gets the page."""

from pathlib import Path

import pytest

from custom_components.crop_steering.dashboard_page import PAGE
from test_setup_entry import _install

pytestmark = pytest.mark.web_server

# The app's copy of the same page, as the build writes it.
BUILT = Path(__file__).parents[1] / "addons/f2_control/www/public/dashboard.html"
ADDRESS = "/crop_steering/dashboard.html?v=2.1.0"


@pytest.fixture
async def browser(hass, hass_client_no_auth):
    await _install(hass)
    return await hass_client_no_auth()


async def test_a_browser_is_sent_the_page_as_it_is_shipped(browser):
    answer = await browser.get(ADDRESS, headers={"Accept-Encoding": "gzip, deflate, br"})
    packed = PAGE.with_name("dashboard.html.gz")
    assert answer.status == 200 and answer.content_type == "text/html"
    assert answer.headers["Content-Encoding"] == "gzip"
    assert int(answer.headers["Content-Length"]) == packed.stat().st_size
    assert await answer.read() == BUILT.read_bytes()  # as the browser unpacks it
    assert not PAGE.exists()


async def test_one_that_has_it_asks_only_whether_it_changed(browser):
    first = await browser.get(ADDRESS, headers={"Accept-Encoding": "gzip"})
    again = await browser.get(
        ADDRESS, headers={"Accept-Encoding": "gzip", "If-None-Match": first.headers["ETag"]}
    )
    assert again.status == 304 and await again.read() == b""


@pytest.mark.parametrize("takes", ["identity", "", "br"])
async def test_what_cannot_take_gzip_gets_the_page_unpacked(browser, takes):
    """A proxy or a virus scanner can strip what a browser says it takes."""
    answer = await browser.get(ADDRESS, headers={"Accept-Encoding": takes})
    assert answer.status == 200 and answer.content_type == "text/html"
    assert "Content-Encoding" not in answer.headers
    assert await answer.read() == BUILT.read_bytes()


async def test_the_panels_script_is_served_beside_it(browser):
    answer = await browser.get("/crop_steering/panel.js?v=2.1.0")
    assert answer.status == 200 and "crop-steering-panel" in await answer.text()
