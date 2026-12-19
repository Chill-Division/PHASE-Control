"""The "setting outside the engine's range" alert is for anybody's room, and says what to do.

First real install: a grow set its field capacity to 95 %, which the number entity accepted and the
engine limited to 90. The notification was titled with one facility's room name and "config clamp",
and nothing in the text said the value had been limited, or how to clear it. The engine now
takes every moisture level its setting accepts (95 included), so these use 35: below field
capacity's floor of 40, a value only an older install can still hold.
"""
import json
from datetime import datetime, timedelta
from pathlib import Path

import controller
from test_controller import _build
from test_zone_count import _room

NOW = datetime(2026, 9, 21, 14, 0, 0)


def _alerts(fake):
    return [d for dom, svc, d in fake.calls if (dom, svc) == ("persistent_notification", "create")]


def _loop(states):
    c, fake = _build({"num_zones": 3, "enable_flag": "input_boolean.f2_control_enabled"}, states=states)
    c.loop_once(NOW)
    return [a for a in _alerts(fake) if a["notification_id"].startswith("f2_cfg_")]


def test_a_value_the_engine_limits_is_reported_in_words_anyone_can_act_on():
    states = _room(1)
    states["number.crop_steering_zone_1_field_capacity"] = ("35", {})
    (alert,) = _loop(states)
    assert "config clamp" not in alert["title"] and "range" in alert["title"]
    assert "field_capacity=35" in alert["message"] and "40" in alert["message"]
    assert "nearest allowed value" in alert["message"] and alert["title"].endswith("(CS-401)")
    assert alert["notification_id"] == "f2_cfg_default_z1_field_capacity"  # same id: it replaces the old card


def test_a_room_inside_the_range_hears_nothing():
    """Every working install: no new notification after the update."""
    assert _loop(_room(1)) == []


def test_the_alert_names_the_zone_the_way_every_other_notification_does():
    from test_zone_count import DESCRIPTOR

    states = _room(1)
    states[DESCRIPTOR][1]["zone_names"] = {"1": "Bench A"}
    states["number.crop_steering_zone_1_field_capacity"] = ("35", {})
    (alert,) = _loop(states)
    assert alert["title"].startswith("Bench A (Z1): ") and "default" not in alert["title"]
    assert alert["notification_id"] == "f2_cfg_default_z1_field_capacity"


# ---------------------------------------------------------------- it goes once the setting is in range
# A grow's Maximum EC notification came back every 30 minutes from 11:59 to 19:35 on 18 Dec, and nothing but
# Dismiss took it down. It now goes at the first pass that finds its setting back in range.
FC = "number.crop_steering_zone_1_field_capacity"
OPTIONS = {"num_zones": 1, "enable_flag": "input_boolean.f2_control_enabled"}


def _dismissed(fake, zone=1):
    return [d["notification_id"] for dom, svc, d in fake.calls
            if (dom, svc) == ("persistent_notification", "dismiss")
            and d["notification_id"].startswith(f"f2_cfg_default_z{zone}_")]


def _run(states, at=NOW):
    c, fake = _build(OPTIONS, states=states)
    c.loop_once(at)
    return c, fake


def test_the_notification_goes_once_its_setting_is_back_in_range():
    states = _room(1)
    states[FC] = ("35", {})
    c, fake = _run(states)
    assert c.rooms[0].state[1]["range_alerts"] == ["field_capacity"]
    fake.calls.clear()
    fake.set_state(FC, "50")
    c.loop_once(NOW + timedelta(minutes=1))
    assert _dismissed(fake) == ["f2_cfg_default_z1_field_capacity"]
    assert not [a for a in _alerts(fake) if a["notification_id"].startswith("f2_cfg_")]
    assert c.rooms[0].state[1]["range_alerts"] == []
    fake.calls.clear()
    c.loop_once(NOW + timedelta(minutes=2))
    assert _dismissed(fake) == []  # once, not every pass


def test_one_raised_before_a_restart_goes_too():
    states = _room(1)
    states[FC] = ("35", {})
    c, _fake = _run(states)
    states[FC] = ("50", {})
    after, fake = _build(OPTIONS, states=states)
    after._state_path = c._state_path  # the same state file, as after a restart
    after._load_state()
    after.loop_once(NOW + timedelta(minutes=5))
    assert _dismissed(fake) == ["f2_cfg_default_z1_field_capacity"]


def test_after_the_update_any_old_notification_goes_once():
    """A state file from before the list. A grow's Maximum EC of 20 had CS-401 up from 1.12.3, and the
    engine now uses 20 as set: its notification goes at the first pass, with any other setting's but
    the one still out of range, and the next pass takes nothing down."""
    states = _room(1)
    states[FC] = ("35", {})
    c, fake = _build(OPTIONS, states=states)
    c._save_state()
    saved = json.loads(Path(c._state_path).read_text())
    saved["default"]["1"].pop("range_alerts")
    Path(c._state_path).write_text(json.dumps(saved))
    c._load_state()
    c.loop_once(NOW)
    dismissed = _dismissed(fake)
    assert "f2_cfg_default_z1_max_ec" in dismissed
    assert "f2_cfg_default_z1_field_capacity" not in dismissed
    assert len(dismissed) == len(controller.RANGE_SETTINGS) - 1
    fake.calls.clear()
    c.loop_once(NOW + timedelta(minutes=1))
    assert _dismissed(fake) == []


def test_home_assistant_not_answering_leaves_the_rest_for_the_next_pass(monkeypatch):
    c, fake = _run(_room(1))
    room = c.rooms[0]
    room.state[1]["range_alerts"] = None
    tried = []

    def answers_twice(domain, service, **data):
        tried.append(data.get("notification_id"))
        return len(tried) <= 2

    monkeypatch.setattr(controller, "ha_call", answers_twice)
    c._range_alerts(room, 1, [])
    assert len(tried) == 3  # it stops at the first call Home Assistant didn't take
    assert len(room.state[1]["range_alerts"]) == len(controller.RANGE_SETTINGS) - 2
    monkeypatch.setattr(controller, "ha_call", fake.ha_call)
    c._range_alerts(room, 1, [])
    assert room.state[1]["range_alerts"] == []


def test_the_list_is_kept_in_the_state_file_and_an_older_or_damaged_one_reads_as_unknown():
    c, _fake = _build(OPTIONS, states=_room(1))
    zone = {**c._fresh_zone(), "range_alerts": ["max_ec", "field_capacity"]}
    saved = json.loads(json.dumps(c._serialize_zone(zone)))
    assert c._apply_saved_zone(c._fresh_zone(), saved)["range_alerts"] == ["field_capacity", "max_ec"]
    assert c._apply_saved_zone(c._fresh_zone(), {})["range_alerts"] is None
    assert c._apply_saved_zone(c._fresh_zone(), {"range_alerts": "max_ec"})["range_alerts"] is None
    assert c._apply_saved_zone(c._fresh_zone(), {"range_alerts": [3]})["range_alerts"] is None


def test_its_copy_on_the_phones_goes_with_it(monkeypatch):
    from test_phone_notifications import _rig, cleared, later, probe, pushes

    c, fake, room = _rig(monkeypatch)
    room.state[1]["range_alerts"] = []
    fake.set_state("number.crop_steering_field_capacity", "35")
    probe(fake, 1, 50)
    c._loop_room(room, later(1))
    assert pushes(fake, tag="phase-cfg_default_z1_field_capacity")
    fake.set_state("number.crop_steering_field_capacity", "70")
    probe(fake, 1, 50)
    c._loop_room(room, later(1))
    assert cleared(fake) == ["phase-cfg_default_z1_field_capacity"]
