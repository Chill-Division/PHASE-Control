"""An error in one room's pass stays in that room (CS-208).

The rooms are looked at one after the other, and an error nothing expected used to leave the loop
altogether: every room after the one it happened in went unwatered, on every pass, with one line in the
log. No value Home Assistant stores is known to cause one. This is for the day something does."""
from datetime import datetime

import pytest

import controller
import fake_ha

NOW = datetime(2026, 9, 21, 14, 0, 0)
ROOMS = ("default", "b", "c")
CARD = "f2_room_error_default"


@pytest.fixture
def rig(monkeypatch, tmp_path):
    """Three rooms of one zone, steering. `breaks` names the rooms whose pass ends in an error."""
    fake = fake_ha.FakeHA()
    monkeypatch.setattr(controller, "load_options", lambda: {
        "num_zones": 1, "enable_flag": "switch.kill",
        "hardware": {"pump": None, "mainline": None, "valves": {"1": "switch.valve"}},
    })
    for name in ("ha_get", "ha_call", "ha_get_all", "ha_set", "ha_history", "ha_running"):
        monkeypatch.setattr(controller, name, getattr(fake, name))
    monkeypatch.setattr(controller.time, "sleep", lambda seconds: None)
    lines = []
    monkeypatch.setattr(controller, "log", lambda *said: lines.append(" ".join(map(str, said))))
    c = controller.Controller()
    c._state_path = str(tmp_path / "state.json")
    for slug in ROOMS[1:]:
        room = controller.Room(
            slug, f"{slug}_",
            {1: {"vwc": f"sensor.crop_steering_{slug}_vwc_zone_1", "ec": f"sensor.crop_steering_{slug}_ec_zone_1"}},
            {"pump": None, "mainline": None, "valves": {1: f"switch.{slug}_valve"}}, f"switch.{slug}_kill", 0, 24)
        room.state = {1: c._fresh_zone()}
        c.rooms.append(room)
    breaks = set()
    real = c._loop_room

    def loop_room(room, now):
        if room.slug in breaks:
            raise ValueError("a reading nobody expected")
        return real(room, now)

    c._loop_room = loop_room

    def one_pass():
        fake.sets.clear()
        fake.calls.clear()
        c.loop_once(NOW)
        return [room.slug for room in c.rooms if f"sensor.crop_steering_{room.prefix}controller_heartbeat" in fake.sets]

    return c, fake, breaks, lines, one_pass


def cards(fake, service):
    return [data for domain, called, data in fake.calls
            if (domain, called) == ("persistent_notification", service) and data["notification_id"] == CARD]


@pytest.mark.parametrize("broken", ROOMS)
def test_an_error_in_one_room_leaves_the_others_running(rig, broken):
    _c, _fake, breaks, _lines, one_pass = rig
    assert one_pass() == list(ROOMS)
    breaks.add(broken)
    assert one_pass() == [slug for slug in ROOMS if slug != broken]


def test_three_in_a_row_say_which_room_and_what_and_it_goes_once_a_check_works(rig):
    c, fake, breaks, lines, one_pass = rig
    c.rooms[0].room_name = "Room A"
    breaks.add("default")
    for _ in range(controller.ROOM_ERROR_PASSES - 1):
        one_pass()
        assert not cards(fake, "create")  # the next pass may well work
    one_pass()
    [card] = cards(fake, "create")
    assert card["title"] == "Room A: stopped by an error, not watering (CS-208)"
    assert "last 3 checks" in card["message"]
    assert "Error: ValueError: a reading nobody expected" in card["message"]
    assert c._phone_cause({"room": c.rooms[0], "zone": None, "code": "CS-208"}) is True

    breaks.clear()
    assert one_pass() == list(ROOMS)
    assert cards(fake, "dismiss")
    assert c._phone_cause({"room": c.rooms[0], "zone": None, "code": "CS-208"}) is False
    assert any("checked without an error again, after 3" in line for line in lines)


def test_one_raised_before_a_restart_goes_at_the_first_check_that_works(rig):
    """It asks for a restart, and a notification stays in Home Assistant until it is taken down."""
    _c, fake, breaks, _lines, one_pass = rig
    breaks.add("default")
    one_pass()
    assert not cards(fake, "dismiss")
    breaks.clear()
    one_pass()
    assert cards(fake, "dismiss")
    one_pass()
    assert not cards(fake, "dismiss")  # once is enough


def test_the_log_has_the_whole_error_once_and_a_line_for_each_pass(rig):
    _c, _fake, breaks, lines, one_pass = rig
    breaks.add("b")
    for _ in range(3):
        one_pass()
    said = [line for line in lines if "room error" in line]
    assert len(said) == 3 and all(line.startswith("b · room error: ValueError") for line in said)
    assert [line.count("Traceback") for line in said] == [1, 0, 0]


def test_a_room_in_error_is_not_reported_as_running_while_another_room_waters(rig):
    """A shot repeats what each room last reported (_keep_alive). This room's last report is from before
    its error, so it has none that holds."""
    c, fake, breaks, _lines, one_pass = rig
    one_pass()
    breaks.add("default")
    one_pass()
    fake.sets.clear()
    for room in c.rooms:
        if room._beat_at is not None:
            room._beat_at -= 2 * c.KEEP_ALIVE_S
    c._keep_alive(30)
    beats = [entity for entity in fake.sets if entity.endswith("controller_heartbeat")]
    assert "sensor.crop_steering_controller_heartbeat" not in beats and len(beats) == 2


def test_an_error_while_checking_the_hardware_holds_stops_no_room(rig, monkeypatch):
    c, _fake, _breaks, lines, one_pass = rig

    def fails():
        raise KeyError("entities")

    monkeypatch.setattr(c, "_recover_hardware_faults", fails)
    assert one_pass() == list(ROOMS)
    assert any("hardware hold check error" in line for line in lines)
