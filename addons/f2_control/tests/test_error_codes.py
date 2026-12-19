"""Every notification carries an error code, names the room and zone the operator's way, and a
zone without a usable moisture reading says which of three different things is wrong.

First real install, after 2.20.3: "default Bench B (Z2) probe dead, blind schedule", "No live VWC at
sensor.crop_steering_vwc_zone_2 and no healthy sibling". The probe was fine; it sat in a cube with
no plant, so its reading never moved. "default" is the controller's internal name for the first
room, and the one sentence covered a missing sensor, an unavailable one, an impossible number and
a reading that has not changed. docs/error-codes.json holds what each code means and what to do;
tests/test_error_codes.py keeps this controller and that catalog in step.
"""
import ast
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path

import controller
from test_controller import _build, _desc
from test_zone_count import DESCRIPTOR, KILL, _room
import pytest

# What happens once a probe is dead; how long it must be out first is test_blind_grace.py.
pytestmark = pytest.mark.usefixtures("no_blind_grace")

NOW = datetime(2026, 9, 21, 14, 0, 0)
OPTIONS = {"num_zones": 3, "enable_flag": "input_boolean.f2_control_enabled"}
FOOTER = "Code {}. What it means and what to do: PHASE Control → Help → Error codes."


def _alerts(states, options=OPTIONS):
    c, fake = _build(dict(options), states=states)
    c.loop_once(NOW)
    return c, {d["notification_id"]: d for dom, svc, d in fake.calls
               if (dom, svc) == ("persistent_notification", "create")}


def _probe_alert(value, *, last_updated=None, names=None, room_name=None, both=False, ec=True,
                 ec_updated=None):
    """Zone 2's probe notification (zone 1's probe the same with `both`). Each zone's EC reads 3.1 and
    has just changed, or changed at `ec_updated`; with `ec` False the zones have no EC."""
    states = _room(2)
    if names:
        states[DESCRIPTOR][1]["zone_names"] = names
    if room_name is not None:
        states[DESCRIPTOR][1]["room_name"] = room_name
    for zone in (1, 2) if both else (2,):
        entity = f"sensor.crop_steering_vwc_zone_{zone}"
        if value is None:
            states.pop(entity)
        else:
            states[entity] = (value, {"unit_of_measurement": "%"})
        if not ec:
            states.pop(f"sensor.crop_steering_ec_zone_{zone}")
    c, fake = _build(dict(OPTIONS), states=states)
    for zone in (1, 2) if both else (2,):
        if last_updated is not None:
            fake.set_state(f"sensor.crop_steering_vwc_zone_{zone}", value,
                           {"unit_of_measurement": "%"}, last_updated=last_updated)
        if ec and ec_updated is not None:
            fake.set_state(f"sensor.crop_steering_ec_zone_{zone}", "3.1",
                           {"unit_of_measurement": "mS/cm"}, last_updated=ec_updated)
    c.loop_once(NOW)
    alerts = {d["notification_id"]: d for dom, svc, d in fake.calls
              if (dom, svc) == ("persistent_notification", "create")}
    return alerts["f2_blind_default_z2"]


# ------------------------------------------------------------------ the reading, by why
def test_a_reading_that_has_not_moved_is_not_called_a_dead_probe():
    """The case on the first real install: a probe in a cube with no plant."""
    stale = (datetime.now(timezone.utc) - timedelta(minutes=47)).isoformat()
    alert = _probe_alert("31.2", last_updated=stale, names={"1": "Bench A", "2": "Bench B"}, both=True)
    assert alert["title"] == "Bench B (Z2): moisture reading hasn't changed (CS-101)"
    message = alert["message"]
    assert "stayed at 31.2% for 47 minutes" in message
    assert "no plant in it" in message
    assert "one shot every 90 minutes" in message  # no healthy zone to copy: the timer
    assert "dead" not in alert["title"] + message
    assert message.endswith(FOOTER.format("CS-101"))
    assert "Sensor: sensor.crop_steering_vwc_zone_2" in message  # the id, kept as a detail line


STALE_47 = (datetime.now(timezone.utc) - timedelta(minutes=47)).isoformat()


def test_a_still_reading_whose_ec_kept_changing_says_the_probe_is_probably_working():
    """Moisture and EC come from one probe in most rooms: an EC still changing says it answers."""
    message = _probe_alert("31.2", last_updated=STALE_47, both=True)["message"]
    assert ("stayed at 31.2% for 47 minutes, but its EC has kept changing, so the probe is "
            "probably still working and the moisture just steady.") in message
    assert "no plant in it" in message and "pulled out" not in message


def test_a_still_100_whose_ec_kept_changing_is_the_top_of_its_scale():
    # A grow, 3 Nov 2026: 100% for over an hour, said as a probe that might have stopped.
    message = _probe_alert("100", last_updated=STALE_47, both=True)["message"]
    assert ("stayed at 100% for 47 minutes, but its EC has kept changing, so the probe is probably "
            "still working. 100% is the top of its scale, which a probe reads sitting in water") in message
    assert "isn't sitting in water or run-off" in message and "no plant in it" not in message


def test_a_still_reading_whose_ec_stayed_the_same_too_says_so():
    message = _probe_alert("31.2", last_updated=STALE_47, both=True, ec_updated=STALE_47)["message"]
    assert ("stayed at 31.2% for 47 minutes, and so has its EC, so the controller can't tell a working "
            "probe from one that has stopped or been pulled out.") in message
    assert "one pulled out reads steady too" in message


def test_a_still_reading_with_no_ec_to_tell_by_is_said_as_before():
    message = _probe_alert("31.2", last_updated=STALE_47, both=True, ec=False)["message"]
    assert ("stayed at 31.2% for 47 minutes, so the controller can't tell a working probe from one "
            "that has stopped or been pulled out.") in message


def test_a_sensor_that_is_not_reporting_says_so():
    for value, words in (("unavailable", "reads 'unavailable'"), ("unknown", "reads 'unknown'"),
                         ("wet", "reads 'wet', which isn't a number"),
                         (None, "can't be found in Home Assistant")):
        alert = _probe_alert(value)
        assert alert["title"] == "Zone 2: moisture sensor not reporting (CS-102)", value
        assert words in alert["message"], value
        assert "powered and online" in alert["message"]


def test_an_impossible_number_is_out_of_range():
    alert = _probe_alert("140")
    assert alert["title"] == "Zone 2: moisture reading out of range (CS-103)"
    assert "reads 140" in alert["message"] and "calibration" in alert["message"]


def test_a_reading_from_the_future_says_the_clocks_disagree():
    """_read_sensor rejects a reading stamped more than a minute ahead; it is not a dead probe."""
    ahead = (datetime.now(timezone.utc) + timedelta(minutes=5)).isoformat()
    alert = _probe_alert("31.2", last_updated=ahead)
    assert alert["title"] == "Zone 2: moisture sensor not reporting (CS-102)"
    assert "stamped 5 minutes in the future" in alert["message"]
    assert "clock" in alert["message"]


def test_a_changed_cause_replaces_the_card_within_minutes_not_half_an_hour():
    """One notification carries CS-101, CS-102 and CS-103. A probe that goes from "hasn't changed"
    to "unavailable" must not go on saying it is normal for an empty cube for half an hour, and a
    cause that flaps must not raise a card every loop."""
    stale = (datetime.now(timezone.utc) - timedelta(minutes=47)).isoformat()
    c, fake = _build(dict(OPTIONS), states=_room(2))
    fake.set_state("sensor.crop_steering_vwc_zone_2", "31.2", {"unit_of_measurement": "%"},
                   last_updated=stale)

    def titles():
        return [d["title"] for dom, svc, d in fake.calls
                if (dom, svc) == ("persistent_notification", "create")
                and d["notification_id"] == "f2_blind_default_z2"]

    c.loop_once(NOW)
    assert titles()[-1].endswith("(CS-101)")
    fake.set_state("sensor.crop_steering_vwc_zone_2", "unavailable", {})
    c._alerted["blind_default_z2"] -= timedelta(minutes=2)
    c.loop_once(NOW)
    assert len(titles()) == 1  # changed two minutes ago: it may still flap back
    c._alerted["blind_default_z2"] -= timedelta(minutes=4)
    c.loop_once(NOW)
    assert len(titles()) == 2 and titles()[-1].endswith("(CS-102)")
    c._alerted["blind_default_z2"] -= timedelta(minutes=10)
    c.loop_once(NOW)
    assert len(titles()) == 2  # the same cause keeps its 30-minute window


def test_the_ec_notification_names_the_sensor_actually_read():
    """UPGRADE IN PLACE: a box keeps the EC id it was first given (sensor.crop_steering_zone_1_ec)."""
    states = _room(1)
    for entity in ("sensor.crop_steering_ec_zone_1", "sensor.crop_steering_zone_1_ec"):
        states.pop(entity, None)
    states["sensor.crop_steering_vwc_zone_1"] = ("55", {"unit_of_measurement": "%"})
    states["sensor.crop_steering_zone_1_ec"] = ("25", {"unit_of_measurement": "mS/cm"})  # too high to use
    _c, alerts = _alerts(states)
    assert "Sensor: sensor.crop_steering_zone_1_ec" in alerts["f2_ec_unknown_default_z1"]["message"]


def test_a_zone_with_a_working_neighbour_says_which_one_it_copies():
    alert = _probe_alert("unavailable", names={"1": "Bench A", "2": "Bench B"})
    assert "gets the same shots as Bench A (Z1), whose probe is working" in alert["message"]
    assert "timer" not in alert["message"]


# ------------------------------------------------------------------ which room
def test_the_room_is_called_what_the_operator_called_it():
    alert = _probe_alert("unavailable", names={"2": "Bench B"}, room_name="Room A")
    assert alert["title"] == "Room A · Bench B (Z2): moisture sensor not reporting (CS-102)"


def test_one_unnamed_room_says_nothing_about_the_room():
    """UPGRADE IN PLACE and FRESH: an older integration publishes no room_name, the wizard's
    default is "PHASE Control" ("PHASE Steering" in 1.0.2, "Crop Steering" or "Crop Steering
    System" before), and anything else may be rubbish. None of them is a name anybody chose, and
    "default" is never shown for the only room."""
    for name in (None, "", "  ", "PHASE Control", "PHASE Steering", "Crop Steering", "Crop Steering System", "default", 7):
        states = _room(2)
        states["sensor.crop_steering_vwc_zone_2"] = ("unavailable", {})
        if name is None:
            states[DESCRIPTOR][1].pop("room_name", None)
        else:
            states[DESCRIPTOR][1]["room_name"] = name
        _c, alerts = _alerts(states)
        assert alerts["f2_blind_default_z2"]["title"].startswith("Zone 2: "), name


def test_two_rooms_are_told_apart_even_unnamed():
    states = {
        DESCRIPTOR: ("ok", _desc(pump=None, mainline=None, valves={"1": "switch.a"}, num=1)),
        "sensor.crop_steering_veg_engine_config": (
            "ok", _desc(prefix="veg_", pump=None, mainline=None, valves={"1": "switch.b"}, num=1,
                        slug="veg", room_name="Veg tent")),
        "sensor.crop_steering_vwc_zone_1": ("unavailable", {}),
        "sensor.crop_steering_veg_vwc_zone_1": ("unavailable", {}),
    }
    _c, alerts = _alerts(states, {"num_zones": 1})
    assert alerts["f2_blind_default_z1"]["title"].startswith("default · Zone 1: ")
    assert alerts["f2_blind_veg_z1"]["title"].startswith("Veg tent · Zone 1: ")


# ------------------------------------------------------------------ what does not change
def test_notification_ids_do_not_follow_the_wording():
    """UPGRADE IN PLACE: the new text replaces the card an older controller raised, instead of
    adding a second one beside it."""
    states = _room(2)
    states[DESCRIPTOR][1].update(zone_names={"2": "Bench B"}, room_name="Room A")
    states["sensor.crop_steering_vwc_zone_2"] = ("unavailable", {})
    _c, alerts = _alerts(states)
    assert "f2_blind_default_z2" in alerts


def test_the_log_line_carries_the_code(capsys):
    _probe_alert("unavailable")
    assert "ALERT Zone 2: moisture sensor not reporting (CS-102) - This zone's" in capsys.readouterr().out


def test_a_zone_never_watered_is_not_given_a_number_of_hours():
    """It said "no water 16666666.7h" on a bare install: the never-watered marker, divided."""
    states = _room(1)
    states["sensor.crop_steering_vwc_zone_1"] = ("20", {"unit_of_measurement": "%"})
    _c, alerts = _alerts(states)
    alert = alerts["f2_wd_default_z1"]
    assert alert["title"] == "Zone 1: URGENT, drying out and not being watered (CS-207)"
    assert "has never been watered by the controller" in alert["message"]
    assert "16666666" not in alert["message"]
    assert "Blocked by: watering off (Watching only)" in alert["message"]


def test_a_zone_held_by_its_rooms_watering_switch_says_so_in_the_dashboards_words():
    """Off is the dashboard's Watching only; before 1.3.1 it said "room off (kill switch)", which read
    like Room off. A switch Home Assistant cannot read is treated as off, and says so."""
    c, fake = _build(dict(OPTIONS), states=_room(1))
    room = c.rooms[0]
    assert c._blocked(room, 1) == "watering off (Watching only)"
    for unreadable in ("unavailable", "unknown"):
        fake.set_state(KILL, unreadable)
        assert c._blocked(room, 1) == "watering switch unavailable"
    fake.set_state(KILL, "on")
    assert "watering" not in (c._blocked(room, 1) or "")


def test_every_alert_the_controller_raises_passes_a_code():
    """The catalog check (tests/test_error_codes.py) reads these; a call without one fails here."""
    tree = ast.parse(Path(controller.__file__).read_text(encoding="utf-8"))
    calls = [n for n in ast.walk(tree) if isinstance(n, ast.Call) and getattr(n.func, "attr", "") == "_alert"]
    assert len(calls) >= 24  # both daily-limit refusals raise CS-205 through _alert_daily_cap
    for call in calls:
        code = call.args[1]
        if isinstance(code, ast.Name):  # the moisture alert: one of _PROBE_ALERTS
            continue
        assert isinstance(code, ast.Constant) and re.fullmatch(r"CS-\d{3}", code.value), ast.unparse(call)[:80]
    assert sorted(controller._PROBE_ALERTS) == ["CS-101", "CS-102", "CS-103"]

