"""P1's additional runoff, in a real Home Assistant with the real controller.

Athena puts P1's runoff at 2-7% (p. 36): once moisture reaches the peak target, the ramp keeps firing
until that much more water, % of the substrate, has gone through. The setting is a number, room-wide
and per zone like the other P1 settings, 0 to 25% in half-percent steps, and 0 (off) unless changed:
a new room and an upgraded one have it at 0, so P1 ends at its peak as it always has, and a
controller whose integration is older than it leaves it off without holding the room.
"""

from datetime import datetime, timedelta, timezone

import pytest
from homeassistant.exceptions import ServiceValidationError

from conftest import fixture, switch_calls
from test_real_flow import VALVE
from test_setup_entry import _install
from test_upgrade_in_place import _known_numbers, _upgrade

ROOM = "number.crop_steering_p1_additional_runoff"
ZONE = "number.crop_steering_zone_1_p1_additional_runoff"
WAITING = "sensor.crop_steering_zone_1_waiting_for_app"
KILL = "switch.crop_steering_engine_enabled"
VWC = "sensor.crop_steering_vwc_zone_1"
EC = "sensor.crop_steering_ec_zone_1"


async def _set(hass, entity_id, value):
    await hass.services.async_call(
        "number", "set_value", {"entity_id": entity_id, "value": value}, blocking=True
    )


async def _daytime(hass):
    """Lights around now, so the zone is mid-photoperiod whenever this runs."""
    now = datetime.now()
    await _set(hass, "number.crop_steering_lights_on_hour", (now.hour - 4) % 24)
    await _set(hass, "number.crop_steering_lights_off_hour", (now.hour + 8) % 24)


def _reads(fake, vwc, ec=3.0):
    stamp = datetime.now(timezone.utc).isoformat()
    fake.set_state(VWC, str(vwc), {"unit_of_measurement": "%"}, last_updated=stamp)
    fake.set_state(EC, str(ec), {"unit_of_measurement": "mS/cm"}, last_updated=stamp)


async def test_a_new_room_has_it_off_room_wide_and_per_zone(hass):
    await _install(hass)
    for entity_id in (ROOM, ZONE):
        state = hass.states.get(entity_id)
        assert float(state.state) == 0
        assert (
            state.attributes["min"],
            state.attributes["max"],
            state.attributes["step"],
        ) == (0, 25, 0.5)
        assert state.attributes["unit_of_measurement"] == "%"


async def test_it_takes_0_to_25_in_half_percent_steps_and_refuses_more(hass):
    await _install(hass)
    await _set(hass, ZONE, 7.5)
    assert float(hass.states.get(ZONE).state) == 7.5
    for wrong in (25.5, -1):
        with pytest.raises(ServiceValidationError):
            await _set(hass, ZONE, wrong)
    assert float(hass.states.get(ZONE).state) == 7.5


async def test_an_upgraded_room_has_it_off(hass):
    await _upgrade(hass, "entry_2_17_wizard.json")
    assert float(hass.states.get(ROOM).state) == 0
    assert float(hass.states.get(ZONE).state) == 0


async def test_a_room_from_1_11_1_has_it_off_and_keeps_its_settings_and_its_ramp(
    hass, controller_for
):
    """The release before it, as its own wizard and controller left a room: settings tuned on Today,
    and a zone part way up its P1 ramp when the update comes (fixtures/entry_1_11_1_wizard.json)."""
    seed = fixture("entry_1_11_1_wizard.json")
    await _upgrade(hass, "entry_1_11_1_wizard.json", registry_ids=_known_numbers(seed))
    for entity_id, tuned in seed["operator_tuned_numbers"].items():
        assert float(hass.states.get(entity_id).state) == float(tuned), entity_id
    assert float(hass.states.get(ROOM).state) == 0
    assert float(hass.states.get(ZONE).state) == 0
    hass.states.async_set(KILL, "on")
    c, _fake, _clock = controller_for(
        {"enable_flag": KILL}, saved_state=seed["controller_saved"]
    )
    room = c.rooms[0]
    st = room.state[1]
    assert (st["phase"], st["shots"]) == ("P1", 5)  # carried on where 1.11.1 left it
    assert st["p1_at_peak"] is False and st["p1_runoff_pct"] == 0.0
    assert c._params(room, 1).p1_additional_runoff == 0
    assert room._setup_pending is None and "Setup" not in (c._blocked(room, 1) or "")


async def test_the_controller_puts_the_zones_own_runoff_through_and_says_so(
    hass, controller_for
):
    await _install(hass)
    await _daytime(hass)
    await _set(hass, "number.crop_steering_p1_target_vwc", 60)
    await _set(hass, "number.crop_steering_zone_1_p1_target_vwc", 60)
    await _set(hass, ROOM, 2)
    await _set(hass, ZONE, 6)  # the zone's own value takes precedence over the room's 2
    c, fake, _clock = controller_for({"enable_flag": KILL})
    room = c.rooms[0]
    for switch in (KILL, "switch.crop_steering_zone_1_enabled"):
        fake.set_state(switch, "on")
    _reads(fake, 50)
    c.loop_once(datetime.now())  # the first pass starts the grow-day
    assert c._params(room, 1).p1_additional_runoff == 6

    now = datetime.now()
    room.state[1].update(phase="P1", shots=3, last_shot=now - timedelta(minutes=30))
    _reads(fake, 60.4)  # at the peak target
    fake.calls.clear()
    c.loop_once(now)
    st = room.state[1]
    assert st["phase"] == "P1" and st["p1_at_peak"] is True
    assert switch_calls(fake) == [("turn_on", VALVE), ("turn_off", VALVE)]  # a runoff shot
    assert 0 < st["p1_runoff_pct"] < 6

    # The next pass, the reading drained back under the peak: still runoff, the next shot the time
    # between P1 shots after this one. What the controller publishes is worked out before a pass's
    # shot, so this pass says what is left after the last.
    _reads(fake, 59.6)
    fake.calls.clear()
    c.loop_once(datetime.now())
    assert switch_calls(fake) == [] and st["phase"] == "P1"
    for entity_id, (state, attributes) in fake.sets.items():  # its REST writes, into HA
        hass.states.async_set(entity_id, state, attributes)
    await hass.async_block_till_done()
    conditions = {
        c["rule"]: c for c in hass.states.get(WAITING).attributes["conditions"]
    }
    assert "p1_ramp" not in conditions
    assert conditions["p1_runoff"]["runoff"] == 6
    assert conditions["p1_runoff"]["runoff_left"] == pytest.approx(
        6 - st["p1_runoff_pct"], abs=0.01
    )
    assert 14.5 <= conditions["p1_runoff"]["in_min"] <= 15
    assert conditions["p1_done"]["peak_reached"] is True


async def test_with_it_off_the_ramp_still_hands_over_at_its_peak(hass, controller_for):
    await _install(hass)
    await _daytime(hass)
    await _set(hass, "number.crop_steering_zone_1_p1_target_vwc", 60)
    c, fake, _clock = controller_for({"enable_flag": KILL})
    room = c.rooms[0]
    for switch in (KILL, "switch.crop_steering_zone_1_enabled"):
        fake.set_state(switch, "on")
    _reads(fake, 50)
    c.loop_once(datetime.now())
    now = datetime.now()
    room.state[1].update(phase="P1", shots=3, last_shot=now - timedelta(minutes=30))
    _reads(fake, 60.4)
    fake.calls.clear()
    c.loop_once(now)
    assert room.state[1]["phase"] == "P2"
    assert switch_calls(fake) == []


async def test_an_integration_without_the_setting_leaves_the_controller_off(
    hass, controller_for
):
    await _install(hass)
    for entity_id in (ROOM, ZONE):  # as an integration from before this setting has none
        hass.states.async_remove(entity_id)
    c, _fake, _clock = controller_for({})
    room = c.rooms[0]
    assert c._params(room, 1).p1_additional_runoff == 0
    missing = getattr(room, "_settings_missing", set())
    assert ROOM not in missing and ROOM not in c._defaulted_this_loop
