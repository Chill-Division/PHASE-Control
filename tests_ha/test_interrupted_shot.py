"""A controller that dies in the middle of a shot, in rooms as the setup wizard makes them.

The controller writes down what a shot opens before it opens it, so that after a crash or a power cut
the next start can switch exactly that off. Its own tests gave the rooms a main line. The integration
publishes one that isn't mapped as "", and the restarted controller took a record holding that for a
damaged one. The pump and the valve stayed on, and the room was held until somebody switched them off.
"""

import json
import os
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from conftest import switch_calls
from test_real_flow import VALVE
from test_setup_entry import _install

KILL = "switch.crop_steering_engine_enabled"
PUMP = "switch.tent_pump"
LAYOUTS = {
    "valves only": ({}, [VALVE]),
    "a pump": ({"plumbing": "pump_valves", "pump_switch": PUMP}, [VALVE, PUMP]),
}


@pytest.mark.parametrize("layout", LAYOUTS)
async def test_the_next_start_switches_off_what_the_dead_controllers_shot_had_open(
    hass, controller_for, layout
):
    hardware, opened = LAYOUTS[layout]
    if PUMP in opened:
        hass.states.async_set(PUMP, "off")
    await _install(hass, hardware)
    c, fake, _clock = controller_for({"enable_flag": KILL})
    for entity in (KILL, "switch.crop_steering_zone_1_enabled"):
        fake.set_state(entity, "on")
    on_disk = []

    def killed_here(*_args, **_kwargs):
        # What a killed controller leaves: the file as it is in the middle of the shot.
        on_disk.append(json.loads(Path(os.environ["F2_STATE_PATH"]).read_text("utf-8")))
        return 30.0, None

    c._wait_shot = killed_here
    c._execute_shot(c.rooms[0], 1, 30, 5, flow_lps=c._zone_flow_lps(c.rooms[0], 1))
    started = datetime.fromisoformat(
        on_disk[0]["default"]["_shot_inflight"]["started"]
    )

    for entity in opened:  # a relay stays as it was while its controller is away
        hass.states.async_set(entity, "on")
    hass.states.async_set(KILL, "on")
    c, fake, _clock = controller_for({"enable_flag": KILL}, saved_state=on_disk[0])
    room = c.rooms[0]
    for entity in opened:
        fake.changed[entity] = (started + timedelta(seconds=1)).isoformat()
    assert room.shot_inflight["valve"] == VALVE
    assert room._setup_pending  # held until everything in the room reads off
    c.loop_once(datetime.now())
    calls = switch_calls(fake)
    assert calls[: len(opened)] == [("turn_off", entity) for entity in opened]
    assert room.shot_inflight is None
    # And the room carries on: nothing holds its next shot, which may have gone in by now.
    assert room._setup_pending is None and not room.hardware_fault
    assert c._blocked(room, 1) is None


async def test_rooms_with_no_main_line_are_not_on_one_line(hass, controller_for):
    """Both had "" for a main line, so a valve open in one left the other's pump running."""
    hass.states.async_set(PUMP, "off")
    await _install(hass, {"plumbing": "pump_valves", "pump_switch": PUMP})
    c, fake, _clock = controller_for({"enable_flag": KILL})
    import controller

    other = controller.Room(
        "b",
        "b_",
        {1: {}},
        controller.with_plumbing(
            {"pump": "switch.b_pump", "mainline": "", "valves": {1: "switch.b_valve"}},
            {"plumbing": "pump_valves"},
        ),
        "switch.b",
        7,
        19,
    )
    c.rooms.append(other)
    fake.set_state("switch.b_valve", "on")  # somebody watering the other room by hand
    record = {
        "zone": 1,
        "valve": VALVE,
        "mainline": c.rooms[0].hw["mainline"],
        "pump": PUMP,
        "started": datetime.now(timezone.utc).isoformat(),
    }
    assert c._line_in_use(c.rooms[0], record) is False
