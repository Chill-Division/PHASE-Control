"""Each room's "Vitals Notification" switch. Off leaves the room out of the controller's vitals
notification and its phone push. With every room off none is sent, and the last one goes at once.
The report on sensor.f2_control_vitals keeps every room, and alerts come as they always did."""
from datetime import datetime, timedelta

import controller
from test_controller import _build

NOW = datetime(2026, 12, 6, 9, 46)
KILL = "input_boolean.f2_control_enabled"
VITALS = "switch.crop_steering_notify_vitals"
PREDICT = "switch.crop_steering_notify_predictions"
HARDWARE = {"pump": "switch.p", "mainline": "switch.m", "valves": {"1": "switch.v1"}}
OPTIONS = {"num_zones": 1, "hardware": HARDWARE, "notify_service": "notify/mobile_app_phone"}
PUB = {"default": {1: {"phase": "P2", "vwc": 84.1, "ec": 0.5}}}
SENT = [("notify", "mobile_app_phone"), ("persistent_notification", "create")]
GONE = [("persistent_notification", "dismiss", {"notification_id": "f2_vitals"})]
LINE = "Z1 P2: VWC 84% EC 0.5 (FC≈—) | 0.0L day | last never"


def _services(fake):
    return [(dom, svc) for dom, svc, _data in fake.calls]


def test_a_room_is_in_it_until_switched_off_and_without_the_switch():
    # An integration without the switch is a room that has always had the vitals.
    c, fake = _build(OPTIONS, states={KILL: ("on", {}), PREDICT: ("off", {})})
    c._maybe_notify(PUB, NOW)
    assert _services(fake) == SENT
    c, fake = _build(OPTIONS, states={KILL: ("on", {}), PREDICT: ("off", {}), VITALS: ("on", {})})
    c._maybe_notify(PUB, NOW)
    assert _services(fake) == SENT


def test_switched_off_it_goes_at_once_and_none_comes_until_switched_on_again():
    c, fake = _build(OPTIONS, states={KILL: ("on", {}), PREDICT: ("off", {}), VITALS: ("on", {})})
    c._maybe_notify(PUB, NOW)
    fake.calls.clear()
    fake.set_state(VITALS, "off")
    # A minute later, long before the next report is due, the one up goes, and only once.
    c._maybe_notify(PUB, NOW + timedelta(minutes=1))
    assert fake.calls == GONE
    fake.calls.clear()
    c._maybe_notify(PUB, NOW + timedelta(minutes=2))
    c._maybe_notify(PUB, NOW + timedelta(minutes=31))  # the next report: no notification, no push
    assert fake.calls == []
    # The report itself still has the room, for anything that reads it.
    assert fake.sets["sensor.f2_control_vitals"][1]["vitals"] == LINE
    fake.set_state(VITALS, "on")
    c._maybe_notify(PUB, NOW + timedelta(minutes=45))  # not yet due
    assert fake.calls == []
    c._maybe_notify(PUB, NOW + timedelta(minutes=61))
    assert _services(fake) == SENT
    assert fake.calls[-1][2]["message"] == LINE


def test_after_a_restart_with_every_room_off_the_one_left_up_goes():
    c, fake = _build(OPTIONS, states={KILL: ("on", {}), VITALS: ("off", {})})
    c._maybe_notify(PUB, NOW)
    assert fake.calls == GONE


def test_a_dismissal_home_assistant_missed_is_tried_again():
    c, fake = _build(OPTIONS, states={KILL: ("on", {}), VITALS: ("off", {})})
    fake.running = False  # Home Assistant is restarting
    c._maybe_notify(PUB, NOW)
    fake.running = True
    c._maybe_notify(PUB, NOW + timedelta(minutes=1))
    assert fake.calls == GONE


def test_with_several_rooms_one_switched_off_is_left_out_and_the_report_keeps_it():
    veg = controller.Room("veg", "veg_", {1: {}}, {"pump": None, "mainline": None, "valves": {1: "switch.veg_v1"}},
                          "input_boolean.veg", 10, 22)
    c, fake = _build(OPTIONS, states={KILL: ("on", {}), PREDICT: ("off", {}), VITALS: ("off", {})})
    c.rooms.append(veg)
    veg.state = {1: dict(c.rooms[0].state[1])}  # seeded as a load would
    c._maybe_notify({**PUB, "veg": {1: {"phase": "P1", "vwc": 60.0, "ec": 1.2}}}, NOW)
    veg_lines = ["veg (watering off)", "  Z1 P1: VWC 60% EC 1.2 (FC≈—) | 0.0L day | last never"]
    assert _services(fake) == SENT  # veg is still in it: nothing is dismissed
    assert fake.calls[0][2]["message"].splitlines() == veg_lines  # the push
    assert fake.calls[1][2]["message"].splitlines() == veg_lines
    assert fake.sets["sensor.f2_control_vitals"][1]["vitals"].splitlines() == [
        c.instance_name, f"  {LINE}", *veg_lines,
    ]


def test_alerts_still_come_with_every_room_off():
    c, fake = _build(OPTIONS, states={KILL: ("on", {}), VITALS: ("off", {})})
    c._maybe_notify(PUB, NOW)
    fake.calls.clear()
    assert c._alert("tz_mismatch", "CS-405", "timezone mismatch, the day may be shifted", "The clocks differ.")
    assert _services(fake) == [("persistent_notification", "create"), ("notify", "mobile_app_phone")]
