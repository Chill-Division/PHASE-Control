"""P3 holds the overnight dryback at its target, in a real Home Assistant with the real controller.

P3 used to water only below the rescue level, so a night that dried faster than the day went on past
the dryback target to the rescue level. Now a zone that dries to the day's peak less its P3 dryback
target gets a shot the size of its rescue shot. Everything it uses is the room's own: the steering
mode's dryback target, the rescue shot size and P2's time between shots, read from the integration's
numbers, and what it publishes (the zone's next condition and its label) lands in Home Assistant.
"""

from datetime import datetime, timedelta, timezone

from conftest import switch_calls
from test_real_flow import VALVE
from test_setup_entry import _install

KILL = "switch.crop_steering_engine_enabled"
ARMED = (
    KILL,
    "switch.crop_steering_zone_1_enabled",
)
WAITING = "sensor.crop_steering_zone_1_waiting_for_app"
VWC = "sensor.crop_steering_vwc_zone_1"
STATUS = "sensor.crop_steering_zone_1_status_app"


async def _set(hass, entity_id, value):
    await hass.services.async_call(
        "number", "set_value", {"entity_id": entity_id, "value": value}, blocking=True
    )


async def _night(hass):
    """Lights off around now: the probe's reading is only fresh on the real clock."""
    now = datetime.now()
    await _set(hass, "number.crop_steering_lights_on_hour", (now.hour + 4) % 24)
    await _set(hass, "number.crop_steering_lights_off_hour", (now.hour - 8) % 24)


async def test_a_zone_dried_to_its_dryback_target_overnight_gets_a_rescue_sized_shot(
    hass, controller_for
):
    await _install(hass)  # the seeded probe reads 41%
    await _night(hass)
    for mode in ("vegetative", "generative"):  # whichever mode the zone steers in
        await _set(hass, f"number.crop_steering_zone_1_{mode}_dryback_target", 30)
    c, fake, _clock = controller_for({"enable_flag": KILL})
    room = c.rooms[0]
    for switch in ARMED:
        fake.set_state(switch, "on")
    c.loop_once(datetime.now())
    # Tonight's peak was 70%: a 30% dryback ends at 49%, and the probe reads 41%, above the rescue level.
    room.state[1].update(phase="P3", peak=70.0, last_shot=None)
    now = datetime.now()
    snap, p = c._snapshot(room, 1, now, False, False)
    assert (p.dryback_target, p.p3_emergency_floor, snap.vwc) == (30, 40, 41)
    assert p.p3_emergency_shot == float(hass.states.get("number.crop_steering_zone_1_p3_emergency_shot_size").state)

    fake.calls.clear()
    c.loop_once(now)
    assert switch_calls(fake) == [("turn_on", VALVE), ("turn_off", VALVE)]
    assert room.state[1]["shots"] == 1
    for entity_id, (state, attributes) in fake.sets.items():  # its REST writes, into HA
        hass.states.async_set(entity_id, state, attributes)
    await hass.async_block_till_done()
    assert hass.states.get(STATUS).state == "Holding dryback"
    conditions = {item["rule"]: item for item in hass.states.get(WAITING).attributes["conditions"]}
    assert (conditions["p3_hold"]["value"], conditions["p3_hold"]["dryback"]) == (49.0, 30)
    assert conditions["p3_emergency"]["value"] == 40


async def test_a_zone_above_its_dryback_target_is_left_to_dry(hass, controller_for):
    await _install(hass)
    await _night(hass)
    c, fake, _clock = controller_for({"enable_flag": KILL})
    room = c.rooms[0]
    for switch in ARMED:
        fake.set_state(switch, "on")
    c.loop_once(datetime.now())
    # From a 55% peak the room's own dryback target (50% vegetative, 40% generative, unless changed)
    # ends at 27.5% or 33%, both under the probe's 41%.
    room.state[1].update(phase="P3", peak=55.0, last_shot=None)
    fake.calls.clear()
    c.loop_once(datetime.now())
    assert switch_calls(fake) == []


async def test_the_next_hold_shot_waits_until_the_probe_shows_the_last(hass, controller_for):
    """A grow, 9 Dec 2026: one zone's probe showed none of the night's hold shots for over 4 hours, and 11 went
    in before it rose. The next hold shot waits for the probe now, and what it waits for lands in Home
    Assistant beside the condition."""
    await _install(hass)
    await _night(hass)
    for mode in ("vegetative", "generative"):
        await _set(hass, f"number.crop_steering_zone_1_{mode}_dryback_target", 30)
    c, fake, _clock = controller_for({"enable_flag": KILL})
    room = c.rooms[0]
    for switch in ARMED:
        fake.set_state(switch, "on")
    c.loop_once(datetime.now())
    room.state[1].update(phase="P3", peak=70.0, last_shot=None)
    fake.calls.clear()
    c.loop_once(datetime.now())
    assert switch_calls(fake) == [("turn_on", VALVE), ("turn_off", VALVE)]

    def reads(vwc):
        stamp = datetime.now(timezone.utc).isoformat()
        fake.set_state(VWC, str(vwc), {"unit_of_measurement": "%"}, last_updated=stamp)

    # Long past the time between shots, still under the line and the probe has shown nothing.
    room.state[1]["last_shot"] -= timedelta(hours=2)
    reads(40.5)
    fake.calls.clear()
    c.loop_once(datetime.now())
    assert switch_calls(fake) == []
    for entity_id, (state, attributes) in fake.sets.items():
        hass.states.async_set(entity_id, state, attributes)
    await hass.async_block_till_done()
    hold = next(item for item in hass.states.get(WAITING).attributes["conditions"] if item["rule"] == "p3_hold")
    assert hold["unshown"] is True and hold["unshown_from"] == 41
    assert datetime.fromisoformat(hold["unshown_at"])  # when that shot went in, a real time
    # And when the wait ends, the probe or not: 2 hours on.
    waited = datetime.fromisoformat(hold["unshown_until"]) - datetime.fromisoformat(hold["unshown_at"])
    assert waited == timedelta(hours=2)
    # 2 points off its lowest: shown, and the next hold shot comes.
    reads(42.5)
    fake.calls.clear()
    c.loop_once(datetime.now())
    assert switch_calls(fake) == [("turn_on", VALVE), ("turn_off", VALVE)]
