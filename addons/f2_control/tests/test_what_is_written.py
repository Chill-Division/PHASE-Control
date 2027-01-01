"""What the controller writes to Home Assistant each minute, and what it leaves alone.

Every write goes into Home Assistant's database, which is in every backup. Four rooms of three zones
made about 96 MB a day of it, most of it the same thing again with a newer time in it."""
from datetime import datetime, timedelta

import pytest

import controller
import fake_ha

AUTO = "sensor.crop_steering_zone_1_auto_setpoints"
STATUS = "sensor.crop_steering_app_status"
BEAT = "sensor.crop_steering_controller_heartbeat"
NOW = datetime(2026, 9, 21, 14, 0, 0)


@pytest.fixture
def house(monkeypatch):
    """A Home Assistant that keeps what is written to it, and the writes in order."""
    fake = fake_ha.FakeHA()
    fake.written = []

    def ha_set(entity, state, attributes=None, timeout=None):
        fake.written.append(entity)
        fake.set_state(entity, state, attributes)

    for name in ("ha_get", "ha_call", "ha_get_all", "ha_history", "ha_running"):
        monkeypatch.setattr(controller, name, getattr(fake, name))
    monkeypatch.setattr(controller, "ha_set", ha_set)
    monkeypatch.setattr(controller.time, "sleep", lambda seconds: None)
    return fake


@pytest.fixture
def one_pass(house, monkeypatch, tmp_path):
    monkeypatch.setattr(controller, "load_options", lambda: {
        "num_zones": 2, "enable_flag": "switch.kill",
        "hardware": {"pump": None, "mainline": None, "valves": {"1": "switch.valve", "2": "switch.valve_2"}},
    })
    c = controller.Controller()
    c._state_path = str(tmp_path / "state.json")
    for entity, state in (("switch.kill", "off"), ("switch.valve", "off"), ("sensor.crop_steering_vwc_zone_1", "30"),
                          ("sensor.crop_steering_ec_zone_1", "3"), ("switch.crop_steering_zone_1_enabled", "on"),
                          ("switch.valve_2", "off"), ("sensor.crop_steering_vwc_zone_2", "70"),
                          ("sensor.crop_steering_ec_zone_2", "3"), ("switch.crop_steering_zone_2_enabled", "on")):
        house.set_state(entity, state)
    minutes = iter(range(10_000))

    def go():
        house.written.clear()
        c.loop_once(NOW + timedelta(minutes=next(minutes)))
        return list(house.written)

    go.controller = c
    return go


# ---------------------------------------------------------------- one entity
def test_a_newer_time_alone_is_not_written_and_anything_else_is(house):
    say = controller.ha_set_changed
    say(STATUS, "safe_idle", {"engine": "x", "updated": "14:00"})
    say(STATUS, "safe_idle", {"engine": "x", "updated": "14:01"})
    assert house.written == [STATUS] and house.states[STATUS][1]["updated"] == "14:00"
    say(STATUS, "irrigating", {"engine": "x", "updated": "14:02"})
    say(STATUS, "irrigating", {"engine": "x", "updated": "14:03", "more": 1})
    say(STATUS, "irrigating", {"engine": "x", "updated": "14:04"})
    assert house.written == [STATUS] * 4


def test_one_home_assistant_has_lost_is_written_again(house):
    """A state set over its API is gone after a Home Assistant restart, which can come and go between
    two passes."""
    controller.ha_set_changed(STATUS, "safe_idle", {"updated": "14:00"})
    del house.states[STATUS]
    controller.ha_set_changed(STATUS, "safe_idle", {"updated": "14:01"})
    assert house.written == [STATUS] * 2


def test_what_comes_back_as_json_still_counts_as_the_same(house):
    sent = {"doses": {1: 5.0}, "days": (1, 2), "updated": "14:00"}
    controller.ha_set_changed(STATUS, "idle", sent)
    house.states[STATUS] = ("idle", {"doses": {"1": 5.0}, "days": [1, 2], "updated": "14:00"}, None)
    controller.ha_set_changed(STATUS, "idle", {**sent, "updated": "14:01"})
    assert house.written == [STATUS]


# ---------------------------------------------------------------- a pass
def test_a_pass_with_nothing_new_writes_only_what_has_to_be_fresh(one_pass):
    first = one_pass()
    assert {AUTO, STATUS, BEAT} <= set(first)
    one_pass()
    third = one_pass()
    assert AUTO not in third and STATUS not in third
    assert BEAT in third  # its age is how the integration knows the controller is running


def test_a_hold_is_listed_once_when_it_starts(one_pass, house):
    feed = one_pass.controller._activity
    for _ in range(3):
        one_pass()
    assert len([line for line in feed if "Watching only" in line]) == 1
    house.set_state("sensor.crop_steering_vwc_zone_1", "70")  # wet enough to want nothing
    one_pass()
    house.set_state("sensor.crop_steering_vwc_zone_1", "30")
    one_pass()
    assert len([line for line in feed if "Watching only" in line]) == 2


def test_each_zone_held_for_the_same_reason_is_listed(one_pass, house):
    feed = one_pass.controller._activity
    one_pass()
    house.set_state("sensor.crop_steering_vwc_zone_2", "30")  # the other zone dries out too, later
    one_pass()
    one_pass()
    assert sorted(line.split(" ")[1] for line in feed if "Watching only" in line) == ["Z1", "Z2"]


def test_a_hold_whose_numbers_move_is_still_the_same_hold(one_pass, monkeypatch):
    c = one_pass.controller
    monkeypatch.setattr(c, "_blocked", lambda room, zone, reason=None: f"waiting, {len(c._activity)}.{c._seen} L short")
    for c._seen in range(3):
        one_pass()
    assert len([line for line in c._activity if "L short" in line]) == 1
