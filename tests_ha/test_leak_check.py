"""The leak check's Learn again and Clear warning, in a real Home Assistant with the real controller.

Each room has a Relearn Leak Check button on its own device, never pressed until someone does. The
dashboard's Learn again, on the Reservoir page's leak check, presses it through the integration's
feed_relearn service, as the signed-in user. At its next pass the controller's leak check forgets how
far the room's shots usually take the reservoir down, ends a leak hold, and learns it again from the
next three shots. A grow, 18 Dec 2026: dry shots the day before had taught it a sixth of what its shots
take, and the next normal ones read as a leak.

Each room has a Clear Leak Warning button too. The dashboard's Clear warning presses it through
feed_clear_warning, and the button on the warning's phone notification presses it as well
(test_phone_notifications.py). At its next pass the controller ends the warning about one shot and
keeps what the check has learned. A grow, 21 Dec 2026: one shot's CS-708 stood through a dryback with no
shot due to take it down, and nothing was leaking."""

from datetime import datetime

import pytest
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import entity_registry as er

from test_room_tests import _seen
from test_setup_entry import _install
from test_setup_save_plumbing import _service

RELEARN = "button.crop_steering_relearn_leak_check"
CLEAR = "button.crop_steering_clear_leak_warning"
MIX = "button.crop_steering_mix_batch"


async def test_each_room_has_a_relearn_leak_check_on_its_own_device_which_learn_again_presses(
    hass, hass_admin_user
):
    await _install(hass)
    assert hass.states.get(RELEARN).state == "unknown"  # never pressed
    registry = er.async_get(hass)
    assert registry.async_get(RELEARN).device_id == registry.async_get(MIX).device_id
    asked = await _service(hass, hass_admin_user, "feed_relearn", {"room_id": "room:"})
    assert asked["requested"] == hass.states.get(RELEARN).state
    assert asked["requested"] not in ("unknown", "unavailable")
    with pytest.raises(HomeAssistantError, match="Feed room is unknown"):
        await _service(hass, hass_admin_user, "feed_relearn", {"room_id": "room:flower_2_"})


async def test_the_dashboards_learn_again_reaches_the_real_controller_which_forgets_and_ends_the_hold(
    hass, hass_admin_user, controller_for
):
    await _install(hass)
    c, fake, _clock = controller_for()
    room = c.rooms[0]
    room.batch.update(
        litres_per_pct=1.65,
        draw_pct_per_l=0.145,
        draw_n=40,
        leaky=2,
        leak_hold={"at": datetime.now().isoformat(), "litres": 18.7, "took": 14.0, "usual": 2.7},
    )
    c._who_changed = lambda entity, value, since: None  # the logbook is test_relearn_peak's

    await _service(hass, hass_admin_user, "feed_relearn", {"room_id": "room:"})
    _seen(hass, fake, RELEARN)
    c._draw_relearn(room, datetime.now())

    batch = room.batch
    assert (batch["draw_pct_per_l"], batch["draw_n"], batch["leaky"], batch["leak_hold"]) == (
        None,
        0,
        0,
        None,
    )
    assert batch["draw_relearned"] == hass.states.get(RELEARN).state
    assert not [call for call in fake.calls if call[0] == "switch"]  # it waters nothing


async def test_each_room_has_a_clear_leak_warning_on_its_own_device_which_clear_warning_presses(
    hass, hass_admin_user
):
    await _install(hass)
    assert hass.states.get(CLEAR).state == "unknown"  # never pressed
    registry = er.async_get(hass)
    assert registry.async_get(CLEAR).device_id == registry.async_get(MIX).device_id
    asked = await _service(hass, hass_admin_user, "feed_clear_warning", {"room_id": "room:"})
    assert asked["requested"] == hass.states.get(CLEAR).state
    assert asked["requested"] not in ("unknown", "unavailable")
    with pytest.raises(HomeAssistantError, match="Feed room is unknown"):
        await _service(
            hass, hass_admin_user, "feed_clear_warning", {"room_id": "room:flower_2_"}
        )


async def test_the_dashboards_clear_warning_reaches_the_real_controller_which_keeps_what_it_learned(
    hass, hass_admin_user, controller_for
):
    await _install(hass)
    c, fake, _clock = controller_for()
    room = c.rooms[0]
    room.batch.update(litres_per_pct=1.63, draw_pct_per_l=1.1, draw_n=40, leaky=1)
    c._who_changed = lambda entity, value, since: None  # the logbook is test_relearn_peak's

    await _service(hass, hass_admin_user, "feed_clear_warning", {"room_id": "room:"})
    _seen(hass, fake, CLEAR)
    c._draw_clear(room, datetime.now())

    batch = room.batch
    assert (batch["leaky"], batch["draw_pct_per_l"], batch["draw_n"]) == (0, 1.1, 40)
    assert batch["draw_cleared"] == hass.states.get(CLEAR).state
    assert not [call for call in fake.calls if call[0] == "switch"]  # it waters nothing
