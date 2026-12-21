"""Phone notifications. Every alert went to the one phone in the app's options, and most came again every
30 minutes for as long as their cause lasted. One grow's last 72 hours before this had 77 alerts, 71 of them
CS-101, and none needed anyone right then.

Once the integration has phone settings (Settings → Phone notifications), each room's descriptor
publishes `phone_notifications`, and every push goes through crop_steering.phone_push, which sends it
to the phones chosen there as their level allows. A problem reaches a phone once. An urgent one comes
again every hour while its cause lasts, CS-201 to CS-204 and CS-704 wait 15 minutes first, and the
phone's copy goes when the controller takes the notification down. A rescue shot (CS-801) or a safety
shot after hours without water (CS-802) now raises a notification of its own. Under an integration
without phone settings everything goes straight to the notify_service option, as in 1.12.3. Home
Assistant's own notifications do not change.
"""
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

import controller
from test_controller import _build, _desc

KILL = "input_boolean.kill"
DESCRIPTOR = "sensor.crop_steering_engine_config"
PHONE = "notify/mobile_app_phone"
SETTINGS = {
    "level": "everything", "phones": [], "critical": False, "vitals": True, "vitals_sticky": False,
    "app_phone": "notify.mobile_app_phone", "choices": [],
}
SIZING = {"plant_count": 42, "substrate_volume": 6.75, "drippers_per_plant": 1, "dripper_flow_rate": 4}
PUB = {"default": {1: {"phase": "P2", "vwc": 84.1, "ec": 0.5}}}


class Clock(datetime):
    """The controller's wall clock, moved by the test."""

    instant = None

    @classmethod
    def now(cls, tz=None):
        return cls.instant.replace(tzinfo=tz) if tz else cls.instant


def _rig(monkeypatch, phone=True, zones=1, at=(2026, 12, 16, 14, 0), **descriptor):
    """A room with `zones` zones, lights 10 to 22, at 14:00 unless `at` says otherwise. With `phone`, its
    descriptor publishes phone settings, as an integration with them does."""
    Clock.instant = Clock(*at)
    monkeypatch.setattr(controller, "datetime", Clock)
    attrs = _desc(enable_flag=KILL, num=zones,
                  valves=descriptor.pop("valves", None) or {str(z): f"switch.v{z}" for z in range(1, zones + 1)},
                  **descriptor)
    if phone:
        attrs["phone_notifications"] = dict(SETTINGS)
    states = {
        DESCRIPTOR: ("default", attrs),
        KILL: ("on", {}),
        **{f"switch.crop_steering_zone_{z}_enabled": ("on", {}) for z in range(1, zones + 1)},
        **{f"number.crop_steering_{key}": (str(value), {}) for key, value in SIZING.items()},
    }
    c, fake = _build({"num_zones": zones, "enable_flag": KILL, "notify_service": PHONE}, states=states)
    monkeypatch.setattr(c, "_who_changed", lambda entity, value, since: None)  # no logbook to ask
    seconds = {"now": 0.0}
    monkeypatch.setattr(controller.time, "monotonic", lambda: seconds["now"])
    monkeypatch.setattr(controller.time, "sleep", lambda s: seconds.__setitem__("now", seconds["now"] + s))
    room = c.rooms[0]
    grow_day = Clock.instant.date() if Clock.instant.hour >= 10 else Clock.instant.date() - timedelta(days=1)
    for zone in room.zones:
        room.state[zone].update(last_daily_reset=grow_day, last_phase_change=Clock(*at) - timedelta(hours=3))
    fake.calls.clear()
    return c, fake, room


def later(minutes):
    Clock.instant += timedelta(minutes=minutes)
    return Clock.instant


def probe(fake, zone, vwc, ec=3.0):
    """A reading just in, as a probe gives it."""
    stamp = Clock.now(timezone.utc).isoformat()
    fake.set_state(f"sensor.crop_steering_vwc_zone_{zone}", str(vwc), last_updated=stamp)
    fake.set_state(f"sensor.crop_steering_ec_zone_{zone}", str(ec), last_updated=stamp)


def pushes(fake, kind="alert", tag=None):
    return [d for dom, svc, d in fake.calls
            if (dom, svc) == ("crop_steering", "phone_push") and not d["clear"] and d["kind"] == kind
            and (tag is None or d["tag"] == tag)]


def cleared(fake):
    return [d["tag"] for dom, svc, d in fake.calls if (dom, svc) == ("crop_steering", "phone_push") and d["clear"]]


def straight(fake):
    """Pushes sent straight to the notify_service option, as 1.12.3 sent every one."""
    return [d for dom, svc, d in fake.calls if dom == "notify"]


def raised(fake, key=None):
    return [d for dom, svc, d in fake.calls if (dom, svc) == ("persistent_notification", "create")
            and (key is None or d["notification_id"] == f"f2_{key}")]


def dismissed(fake):
    return [d["notification_id"] for dom, svc, d in fake.calls
            if (dom, svc) == ("persistent_notification", "dismiss")]


def every_minute(c, minutes, also=None):
    """`minutes` passes a minute apart, each raising what `also` raises, then the pass's phone check."""
    for _ in range(minutes):
        later(1)
        if also:
            also()
        c._phone_tick()


def probe_alert(c, code="CS-101"):
    return c._alert("blind_default_z1", code, controller._PROBE_ALERTS[code][0], "The probe.",
                    room=c.rooms[0], zone=1)


# ---------------------------------------------------------------- the urgent codes
def test_the_urgent_codes_are_those_the_list_marks_urgent_less_the_two_the_integration_sends():
    catalog = json.loads((Path(__file__).parents[3] / "docs" / "error-codes.json").read_text(encoding="utf-8"))
    urgent = {entry["code"] for entry in catalog["codes"] if entry.get("urgent")}
    assert {"CS-601", "CS-602"} <= urgent  # Repairs cards, which the integration pushes
    assert controller.URGENT_CODES == urgent - {"CS-601", "CS-602"}
    assert controller.PHONE_WAIT_CODES <= controller.URGENT_CODES
    assert controller.SAFETY_CODES <= controller.URGENT_CODES


# ---------------------------------------------------------------- an integration without phone settings
def test_without_phone_settings_every_push_goes_straight_to_the_notify_service_as_before(monkeypatch):
    c, fake, room = _rig(monkeypatch, phone=False)
    assert probe_alert(c)
    assert [(dom, svc) for dom, svc, _d in fake.calls] == [("persistent_notification", "create"),
                                                          ("notify", "mobile_app_phone")]
    every_minute(c, 61, also=lambda: probe_alert(c))
    assert len(raised(fake)) == 3 and len(straight(fake)) == 3  # with each notification, every 30 minutes
    assert not pushes(fake)


# ---------------------------------------------------------------- one push for each problem
def test_an_alert_goes_through_phone_push_with_its_tag_and_the_apps_phone(monkeypatch):
    c, fake, room = _rig(monkeypatch)
    assert probe_alert(c)
    (note,) = raised(fake)
    assert pushes(fake) == [{
        "title": note["title"], "message": note["message"], "tag": "phase-blind_default_z1",
        "urgent": False, "kind": "alert", "clear": False, "fallback": PHONE,
    }]
    assert note["title"] == "Zone 1: moisture reading hasn't changed (CS-101)"
    assert not straight(fake)


def test_an_empty_notify_service_option_goes_too_so_the_integration_forgets_the_old_phone(monkeypatch):
    c, fake, room = _rig(monkeypatch)
    c.notify_service = ""
    probe_alert(c)
    assert pushes(fake)[0]["fallback"] == ""


def test_a_routine_problem_reaches_the_phone_once_while_home_assistant_hears_it_every_half_hour(monkeypatch):
    # In that grow, over 72 hours, a probe holding still raised CS-101 every 30 minutes, and each reached the phone.
    c, fake, room = _rig(monkeypatch)
    probe_alert(c)
    every_minute(c, 6 * 60, also=lambda: probe_alert(c))
    assert len(raised(fake)) == 13  # Home Assistant's notification is as it was
    assert len(pushes(fake)) == 1


def test_a_different_code_under_the_same_key_is_a_new_push_once_home_assistant_shows_it(monkeypatch):
    c, fake, room = _rig(monkeypatch)
    probe_alert(c, "CS-101")
    every_minute(c, 2, also=lambda: probe_alert(c, "CS-102"))
    assert len(pushes(fake)) == 1  # inside the 5 minutes the card still says CS-101, and so does the phone
    every_minute(c, 4, also=lambda: probe_alert(c, "CS-102"))
    assert [p["title"][-8:] for p in pushes(fake)] == ["(CS-101)", "(CS-102)"]


def test_a_routine_problem_raised_again_after_two_quiet_hours_is_a_new_one(monkeypatch):
    c, fake, room = _rig(monkeypatch)
    probe_alert(c)
    every_minute(c, 100)  # the probe moved again, so nothing raised it for 100 minutes
    probe_alert(c)
    assert len(pushes(fake)) == 1  # the same night's quiet probe
    every_minute(c, controller.PHONE_QUIET_MIN + 1)
    probe_alert(c)
    assert len(pushes(fake)) == 2


def test_a_push_that_fails_goes_again_at_the_next_pass_and_only_then_counts(monkeypatch):
    c, fake, room = _rig(monkeypatch)
    real = controller.ha_call
    down = {"phone": True}

    def call(domain, service, **data):
        if (domain, service) == ("crop_steering", "phone_push") and down["phone"]:
            fake.calls.append((domain, service, {**data, "failed": True}))
            return False
        return real(domain, service, **data)

    monkeypatch.setattr(controller, "ha_call", call)
    assert probe_alert(c)  # Home Assistant has the notification, the phone push failed
    every_minute(c, 3)
    tried = [d for d in pushes(fake) if d.get("failed")]
    assert len(tried) == 4  # tried again each pass
    down["phone"] = False
    every_minute(c, 1)
    every_minute(c, 30, also=lambda: probe_alert(c))
    assert len([d for d in pushes(fake) if not d.get("failed")]) == 1


def test_the_bell_still_hears_it_at_once_and_every_30_minutes(monkeypatch):
    c, fake, room = _rig(monkeypatch)
    probe_alert(c)
    every_minute(c, 61, also=lambda: probe_alert(c))
    assert len(raised(fake)) == 3


def test_a_descriptor_that_reads_nothing_for_a_moment_never_sends_a_push_past_the_phone_settings(monkeypatch):
    c, fake, room = _rig(monkeypatch)
    probe_alert(c)
    fake.set_state(DESCRIPTOR, "unavailable", {})  # the integration reloading
    later(31)
    c._alert("tz_mismatch", "CS-405", "timezone mismatch, the day may be shifted", "The clocks differ.")
    assert not straight(fake)
    assert pushes(fake, tag="phase-tz_mismatch")


# ---------------------------------------------------------------- urgent ones again every hour while they last
def test_an_urgent_problem_raised_every_pass_comes_again_every_hour_until_it_stops(monkeypatch):
    c, fake, room = _rig(monkeypatch)

    def dry():
        c._alert("wd_default_z1", "CS-207", "URGENT, drying out and not being watered", "Dry.", room=room, zone=1)

    dry()
    every_minute(c, 150, also=dry)
    assert len(pushes(fake)) == 3  # at once, after an hour, after two
    assert all(p["urgent"] for p in pushes(fake))
    every_minute(c, 3 * 60)  # watered, so nothing raises it any more
    assert len(pushes(fake)) == 3


def test_a_hardware_hold_said_once_comes_again_every_hour_while_the_hold_is_in_place(monkeypatch):
    c, fake, room = _rig(monkeypatch)
    c._latch_hardware_fault(room, "zone 1 shot end", [{"entity_id": "switch.v1", "problem": "on"}])
    assert len(raised(fake, "hardware_fault_default")) == 1
    every_minute(c, 125, also=c._recover_hardware_faults)
    assert len(raised(fake, "hardware_fault_default")) == 1  # Home Assistant hears it once, as before
    assert [p["tag"] for p in pushes(fake)] == ["phase-hardware_fault_default"] * 3
    fake.set_state(KILL, "off")  # watering off and every switch off, so the hold clears
    every_minute(c, 2 * 60, also=c._recover_hardware_faults)
    assert room.hardware_fault is None and len(pushes(fake)) == 3
    assert not cleared(fake)  # its notification stays up in Home Assistant, and so does the phone's copy


LEAKY = {"litres": 7.2, "shots": 1, "took": 19.0, "usual": 5.0, "per_pct": 145 / 70}
DRY = {"litres": 20.0, "shots": 1, "took": 0.2, "usual": 14.0, "per_pct": 145 / 70}


def test_a_leak_warning_reaches_the_phone_once_and_the_hold_after_it_every_hour_until_it_is_cleared(monkeypatch):
    # A grow, 21 Dec 2026: one shot's CS-708 came again every hour through a dryback with no shot due.
    c, fake, room = _rig(monkeypatch)
    plan = controller._leak_settings({})
    c._leaky_shot(room, Clock.now(), LEAKY, plan)  # CS-708
    every_minute(c, 3 * 60)  # the dryback: no shot to judge, so nothing new to say
    assert [p["tag"] for p in pushes(fake)] == ["phase-leak_default"]
    assert c._phone["leak_default"]["sent"]  # still open, so its copy can go when it ends
    c._leaky_shot(room, Clock.now(), LEAKY, plan)  # the second in a row holds watering (CS-709)
    assert cleared(fake) == ["phase-leak_default"]
    every_minute(c, 61)
    assert [p["tag"] for p in pushes(fake)][1:] == ["phase-leak_hold_default"] * 2
    fake.set_state(KILL, "off")  # the room's watering switched off ends the hold
    c._leak_hold_cleared(room)
    assert cleared(fake) == ["phase-leak_default", "phase-leak_hold_default"]
    every_minute(c, 2 * 60)
    assert len(pushes(fake)) == 3


def test_a_leak_check_warning_comes_again_only_with_another_shot_like_it_at_most_hourly(monkeypatch):
    c, fake, room = _rig(monkeypatch)
    warn_only = controller._leak_settings({"leak_hold": False})
    c._leaky_shot(room, Clock.now(), LEAKY, warn_only)
    every_minute(c, 40)
    c._leaky_shot(room, Clock.now(), LEAKY, warn_only)  # inside the hour: the bell hears it, not the phone
    every_minute(c, 25)
    c._leaky_shot(room, Clock.now(), LEAKY, warn_only)
    every_minute(c, 3 * 60)
    assert [p["tag"] for p in pushes(fake)] == ["phase-leak_default"] * 2
    c._dry_shot(room, DRY)  # a dry shot ends the leak warning, and says itself once
    every_minute(c, 3 * 60)
    assert cleared(fake) == ["phase-leak_default"]
    assert [p["tag"] for p in pushes(fake)][2:] == ["phase-dry_default"]


def test_a_leak_check_warnings_push_has_a_clear_warning_button_under_an_integration_that_takes_one(monkeypatch):
    c, fake, room = _rig(monkeypatch)
    plan = controller._leak_settings({})
    c._leaky_shot(room, Clock.now(), LEAKY, plan)
    assert "press" not in pushes(fake)[0]  # an integration without the button
    c, fake, room = _rig(monkeypatch)
    settings = fake.states[DESCRIPTOR][1]["phone_notifications"]
    settings["press"] = True
    c._leaky_shot(room, Clock.now(), LEAKY, plan)
    c._dry_shot(room, DRY)
    c._leaky_shot(room, Clock.now(), LEAKY, plan)
    c._leaky_shot(room, Clock.now(), LEAKY, plan)  # held: CS-709 has no button
    assert [(p["tag"], p.get("press")) for p in pushes(fake)] == [
        ("phase-leak_default", "button.crop_steering_clear_leak_warning"),
        ("phase-dry_default", "button.crop_steering_clear_leak_warning"),
        ("phase-leak_default", "button.crop_steering_clear_leak_warning"),
        ("phase-leak_hold_default", None),
    ]


def test_clear_warning_takes_the_warning_off_the_phone(monkeypatch):
    c, fake, room = _rig(monkeypatch)
    c._leaky_shot(room, Clock.now(), LEAKY, controller._leak_settings({}))
    fake.set_state("button.crop_steering_clear_leak_warning", Clock.instant.astimezone(timezone.utc).isoformat())
    c._draw_clear(room, Clock.now())
    assert room.batch["leaky"] == 0
    assert cleared(fake) == ["phase-leak_default"] and "f2_leak_default" in dismissed(fake)
    every_minute(c, 2 * 60)
    assert len(pushes(fake)) == 1


@pytest.mark.parametrize("code, holds, ends", [
    ("CS-201", lambda c, f, r: setattr(r, "_setup_pending", controller.SETUP_WAITING),
     lambda c, f, r: setattr(r, "_setup_pending", None)),
    ("CS-202", lambda c, f, r: r.hw.update(plumbing="valves_only"),
     lambda c, f, r: r.hw.update(plumbing="pump_mainline_valves")),
    ("CS-203", lambda c, f, r: f.set_state("number.crop_steering_max_shot_duration", "2"),
     lambda c, f, r: f.set_state("number.crop_steering_max_shot_duration", "600")),
    ("CS-204", lambda c, f, r: f.set_state("number.crop_steering_dripper_flow_rate", "0"),
     lambda c, f, r: f.set_state("number.crop_steering_dripper_flow_rate", "4")),
    ("CS-301", lambda c, f, r: setattr(r, "hardware_fault", {"reason": "x", "entities": ["switch.v1"]}),
     lambda c, f, r: setattr(r, "hardware_fault", None)),
    ("CS-308", lambda c, f, r: setattr(r, "shot_inflight", {"zone": 1, "valve": "switch.v1"}),
     lambda c, f, r: setattr(r, "shot_inflight", None)),
    ("CS-704", lambda c, f, r: (r.hw.update(reservoir={"distance": "sensor.level"}),
                                setattr(r, "_res", {"pct": 3.0, "min": 5.0, "plan": {}}),
                                setattr(c, "_watering_held", lambda room: {"why": "low", "cannot": "off"})),
     lambda c, f, r: setattr(c, "_watering_held", lambda room: None)),
    ("CS-708", lambda c, f, r: r.batch.update(leaky=1), lambda c, f, r: r.batch.update(leaky=0)),
    ("CS-709", lambda c, f, r: r.batch.update(leak_hold={"at": "x"}), lambda c, f, r: r.batch.update(leak_hold=None)),
])
def test_each_urgent_codes_cause_is_checked_for_its_reminder(monkeypatch, code, holds, ends):
    c, fake, room = _rig(monkeypatch)
    record = {"code": code, "room": room, "zone": 1}
    holds(c, fake, room)
    assert c._phone_cause(record) is True
    ends(c, fake, room)
    assert c._phone_cause(record) is False


def test_an_urgent_code_raised_every_pass_while_it_lasts_is_reminded_as_it_is_raised(monkeypatch):
    c, fake, room = _rig(monkeypatch)
    assert c._phone_cause({"code": "CS-207", "room": room, "zone": 1}) is None


# ---------------------------------------------------------------- CS-201 to CS-204 and CS-704 wait 15 minutes
def _plumbing_room(monkeypatch):
    """A room set up with valves only, but with a pump mapped, so every shot is held (CS-202)."""
    c, fake, room = _rig(monkeypatch, plumbing="valves_only", mainline=None)
    return c, fake, room, lambda: c._blocked(room, 1)


def test_a_hold_that_waits_reaches_the_phone_only_once_it_has_lasted_15_minutes(monkeypatch):
    c, fake, room, held = _plumbing_room(monkeypatch)
    assert "no pump" in held()
    assert len(raised(fake, "plumbing_default")) == 1  # the notification at once
    every_minute(c, 14)  # no shot due meanwhile, so nothing raises it
    assert not pushes(fake)
    every_minute(c, 1)
    assert [p["tag"] for p in pushes(fake)] == ["phase-plumbing_default"] and pushes(fake)[0]["urgent"]
    every_minute(c, 60)
    assert len(pushes(fake)) == 2  # and every hour while it lasts


def test_a_hold_that_ends_inside_its_15_minutes_never_reaches_the_phone(monkeypatch):
    c, fake, room, held = _plumbing_room(monkeypatch)
    held()
    every_minute(c, 10)
    room.hw["pump"] = None  # mapped as set up now
    every_minute(c, 30)
    assert not pushes(fake) and not cleared(fake)


def test_a_setup_change_waiting_reaches_the_phone_after_15_minutes_and_leaves_it_once_taken_on(monkeypatch):
    c, fake, room = _rig(monkeypatch, setup_revision=1, active=True, active_zone_ids=[1])
    assert room._setup_pending and "setup_default" in c._alerted  # raised as the app started (CS-201)
    every_minute(c, 14, also=c._check_setups)
    assert not pushes(fake)
    every_minute(c, 2, also=c._check_setups)
    assert [p["tag"] for p in pushes(fake)] == ["phase-setup_default"]
    fake.set_state(KILL, "off")
    c._check_setups()  # taken on
    assert room._setup_pending is None
    assert "f2_setup_default" in dismissed(fake) and cleared(fake) == ["phase-setup_default"]


# ---------------------------------------------------------------- taken down, from the phone too
def test_a_notification_the_controller_takes_down_leaves_the_phone_too(monkeypatch):
    c, fake, room = _rig(monkeypatch)
    c._alert("recirc_default", "CS-707", "watering held, recirculation on", "Recirc.", room=room)
    c._resolve_alert("recirc_default")
    assert cleared(fake) == ["phase-recirc_default"]
    assert pushes(fake)[0]["tag"] == "phase-recirc_default"


def test_nothing_is_cleared_from_a_phone_that_was_never_sent_it(monkeypatch):
    c, fake, room, held = _plumbing_room(monkeypatch)
    c._alert("res_low_default", "CS-704", "watering held, reservoir too low", "Low.", room=room)
    c._resolve_alert("res_low_default")  # inside its 15 minutes, so the phone never had it
    assert not pushes(fake) and not cleared(fake)


def test_a_clearing_that_fails_goes_again_at_the_next_pass(monkeypatch):
    c, fake, room = _rig(monkeypatch)
    c._alert("recirc_default", "CS-707", "watering held, recirculation on", "Recirc.", room=room)
    real = controller.ha_call
    down = {"phone": True}

    def call(domain, service, **data):
        if (domain, service) == ("crop_steering", "phone_push") and down["phone"]:
            return False
        return real(domain, service, **data)

    monkeypatch.setattr(controller, "ha_call", call)
    c._resolve_alert("recirc_default")
    assert not cleared(fake)
    down["phone"] = False
    every_minute(c, 2)
    assert cleared(fake) == ["phase-recirc_default"]  # once, not again


def test_a_room_switched_off_takes_its_alerts_off_the_phone(monkeypatch):
    c, fake, room = _rig(monkeypatch)
    probe_alert(c)
    c._room_switched_off(room)
    assert cleared(fake) == ["phase-blind_default_z1"]


# ---------------------------------------------------------------- rescue and safety shots (CS-801, CS-802)
def _night(monkeypatch, zones=1, phone=True, **descriptor):
    """23:00, lights off since 22:00, every zone in P3 and last watered at 21:00."""
    c, fake, room = _rig(monkeypatch, phone=phone, zones=zones, at=(2026, 12, 16, 23, 0), **descriptor)
    room._was_lights_on = False
    for zone in room.zones:
        room.state[zone].update(phase="P3", last_shot=Clock(2026, 12, 16, 21, 0), peak=70.0)
    return c, fake, room


def test_a_rescue_shot_says_so_at_once_on_the_bell_and_the_phone(monkeypatch):
    c, fake, room = _night(monkeypatch)
    probe(fake, 1, 30)  # under the 40% rescue level
    pub = c._loop_room(room, Clock.now())
    assert pub[1]["fire"] and pub[1]["reason"].kind == "p3_emergency"
    (note,) = raised(fake, "rescue_default_z1")
    assert note["title"] == "Zone 1: rescue shot fired (CS-801)"
    assert note["message"].startswith(
        "The controller gave this zone a rescue shot at 23:00 (VWC 30% under the 40% rescue level).")
    assert "counts its rescue shots tonight, and goes at lights-on" in note["message"]
    assert pushes(fake) == [{"title": note["title"], "message": note["message"], "tag": "phase-rescue_default_z1",
                            "urgent": True, "kind": "alert", "clear": False, "fallback": PHONE}]


def test_more_rescue_shots_that_night_count_on_the_bell_and_reach_the_phone_together_at_most_hourly(monkeypatch):
    c, fake, room = _night(monkeypatch)
    probe(fake, 1, 30)
    c._loop_room(room, Clock.now())
    later(20)
    probe(fake, 1, 31)  # the water hasn't reached the probe
    c._loop_room(room, Clock.now())
    notes = raised(fake, "rescue_default_z1")
    assert len(notes) == 2  # the count changes at once, not in half an hour
    assert notes[-1]["message"].startswith(
        "This zone has had 2 rescue shots tonight. The first was at 23:00, and another followed at 23:20 "
        "(VWC 31% under the 40% rescue level).")
    assert len(pushes(fake)) == 1  # not yet on the phone
    later(20)
    probe(fake, 1, 32)
    c._loop_room(room, Clock.now())  # 23:40, the third
    every_minute(c, 19)
    assert len(pushes(fake)) == 1
    every_minute(c, 1)  # midnight, an hour after the first push, so the two since come in one update
    update = pushes(fake)[-1]
    assert len(pushes(fake)) == 2 and update["tag"] == "phase-rescue_default_z1"
    assert update["message"].startswith(
        "This zone has had 3 rescue shots tonight. The first was at 23:00, and 2 more have followed since, the "
        "latest at 23:40 (VWC 32% under the 40% rescue level).")
    every_minute(c, 90)
    assert len(pushes(fake)) == 2  # nothing new, nothing sent


def test_lights_on_takes_the_nights_rescue_shots_down_and_the_next_night_starts_again(monkeypatch):
    c, fake, room = _night(monkeypatch)
    probe(fake, 1, 30)
    c._loop_room(room, Clock.now())
    Clock.instant = Clock(2026, 12, 17, 10, 0)  # lights on
    probe(fake, 1, 45)
    c._loop_room(room, Clock.now())
    assert room.state[1]["phase"] == "P0" and room.state[1]["safety_shots"] == {}
    assert "f2_rescue_default_z1" in dismissed(fake)
    assert cleared(fake) == ["phase-rescue_default_z1"]
    Clock.instant = Clock(2026, 12, 17, 23, 0)
    room.state[1].update(phase="P3", last_shot=Clock(2026, 12, 17, 21, 0))
    probe(fake, 1, 30)
    c._loop_room(room, Clock.now())
    assert raised(fake, "rescue_default_z1")[-1]["message"].startswith(
        "The controller gave this zone a rescue shot at 23:00")
    assert len(pushes(fake)) == 2  # the new night's first, at once


@pytest.mark.usefixtures("no_blind_grace")
def test_a_zone_copying_anothers_rescue_raises_none_of_its_own(monkeypatch):
    c, fake, room = _night(monkeypatch, zones=2)
    probe(fake, 1, 30)  # zone 2 has no probe, so it copies zone 1's shots
    pub = c._loop_room(room, Clock.now())
    assert pub[2]["fire"] and pub[2]["reason"].kind == "blind_copy_rescue"
    assert raised(fake, "rescue_default_z1") and not raised(fake, "rescue_default_z2")


def test_on_one_valve_the_zone_the_shot_was_decided_on_is_named_once(monkeypatch):
    c, fake, room = _night(monkeypatch, zones=3, plumbing="pump_one_valve", mainline=None,
                           valves={str(z): "switch.fertigation" for z in (1, 2, 3)},
                           zone_names={"1": "Bench A", "2": "Bench C", "3": "Bench B"})
    for zone in (1, 2, 3):
        probe(fake, zone, 30)
    c._loop_room(room, Clock.now())
    (note,) = [d for d in raised(fake) if d["notification_id"].startswith("f2_rescue_")]
    assert note["notification_id"] == "f2_rescue_default_z1"
    assert note["title"] == "Bench A (Z1): rescue shot fired (CS-801)"
    assert "One valve waters every zone in this room, so they all got it." in note["message"]


def test_a_safety_shot_after_hours_without_water_says_so_and_goes_at_lights_on(monkeypatch):
    c, fake, room = _rig(monkeypatch)
    fake.set_state("number.crop_steering_max_daily_volume", "10")
    room.state[1].update(phase="P2", last_shot=Clock(2026, 12, 16, 10, 30), daily_vol=10.0)
    probe(fake, 1, 40)  # under the 45% maintenance trigger, the daily water limit spent
    pub = c._loop_room(room, Clock.now())
    assert pub[1]["fire"] and pub[1]["reason"].kind == "watchdog"
    (note,) = raised(fake, "safety_default_z1")
    assert note["title"] == "Zone 1: safety shot, no water for hours (CS-802)"
    assert note["message"].startswith("The controller gave this zone a safety shot at 14:00 (no water for 3.5 h")
    assert "This notification goes at lights-on." in note["message"]
    assert [p["tag"] for p in pushes(fake)] == ["phase-safety_default_z1"] and pushes(fake)[0]["urgent"]
    Clock.instant = Clock(2026, 12, 17, 10, 0)  # still up overnight, gone at the next lights-on
    room._was_lights_on, room.state[1]["phase"] = False, "P3"
    probe(fake, 1, 60)
    c._loop_room(room, Clock.now())
    assert "f2_safety_default_z1" in dismissed(fake) and cleared(fake) == ["phase-safety_default_z1"]


def test_a_restart_in_the_night_carries_the_count_on(monkeypatch):
    c, fake, room = _night(monkeypatch)
    probe(fake, 1, 30)
    c._loop_room(room, Clock.now())
    again = controller.Controller()  # the app updated at 23:10
    again._state_path = c._state_path
    again._load_state()
    room = again.rooms[0]
    room._was_lights_on = False
    later(20)
    probe(fake, 1, 31)
    again._loop_room(room, Clock.now())
    assert raised(fake, "rescue_default_z1")[-1]["message"].startswith("This zone has had 2 rescue shots tonight.")
    assert len(pushes(fake)) == 1  # the hour since the first push still holds
    every_minute(again, 40)
    assert len(pushes(fake)) == 2


def test_without_phone_settings_a_rescue_shot_still_reaches_the_apps_phone_once_and_then_hourly(monkeypatch):
    c, fake, room = _night(monkeypatch, phone=False)
    probe(fake, 1, 30)
    c._loop_room(room, Clock.now())
    assert [d["title"] for d in straight(fake)] == ["Zone 1: rescue shot fired (CS-801)"]
    later(20)
    probe(fake, 1, 31)
    c._loop_room(room, Clock.now())
    assert len(raised(fake, "rescue_default_z1")) == 2 and len(straight(fake)) == 1
    every_minute(c, 40)
    assert len(straight(fake)) == 2 and not pushes(fake)


def test_a_room_switched_off_takes_the_nights_rescue_shots_down_with_its_other_alerts(monkeypatch):
    c, fake, room = _night(monkeypatch)
    probe(fake, 1, 30)
    c._loop_room(room, Clock.now())
    c._room_switched_off(room)
    assert dismissed(fake).count("f2_rescue_default_z1") == 1
    assert cleared(fake) == ["phase-rescue_default_z1"] and room.state[1]["safety_shots"] == {}


def test_a_rescue_shot_home_assistant_did_not_take_is_raised_again_and_only_then_pushed(monkeypatch):
    c, fake, room = _night(monkeypatch)
    real = controller.ha_call
    down = {"bell": True}

    def call(domain, service, **data):
        if (domain, service) == ("persistent_notification", "create") and down["bell"]:
            return False
        return real(domain, service, **data)

    monkeypatch.setattr(controller, "ha_call", call)
    probe(fake, 1, 30)
    c._loop_room(room, Clock.now())
    assert room.state[1]["safety_shots"]["p3_emergency"]["count"] == 1 and not pushes(fake)
    down["bell"] = False
    every_minute(c, 1)
    assert len(raised(fake, "rescue_default_z1")) == 1 and len(pushes(fake)) == 1


def test_a_rescue_shot_that_never_went_in_raises_nothing(monkeypatch):
    c, fake, room = _night(monkeypatch)
    real = controller.ha_call

    def call(domain, service, **data):
        if (domain, service, data.get("entity_id")) == ("switch", "turn_on", "switch.p"):
            return False  # Home Assistant returned an error: the pump never ran (CS-302)
        return real(domain, service, **data)

    monkeypatch.setattr(controller, "ha_call", call)
    probe(fake, 1, 30)
    pub = c._loop_room(room, Clock.now())
    assert pub[1]["reason"].kind == "p3_emergency" and raised(fake, "hw_default_z1")
    assert not raised(fake, "rescue_default_z1") and room.state[1]["safety_shots"] == {}


def test_the_nights_shots_are_kept_in_the_state_file_and_a_damaged_record_is_dropped(monkeypatch):
    c, fake, room = _night(monkeypatch)
    probe(fake, 1, 30)
    c._loop_room(room, Clock.now())
    saved = c._serialize_zone(room.state[1])["safety_shots"]
    assert saved["p3_emergency"]["count"] == 1 and saved["p3_emergency"]["day"] == "2026-12-16"
    restored = c._apply_saved_zone(c._fresh_zone(), {"safety_shots": json.loads(json.dumps(saved))})
    assert restored["safety_shots"] == saved
    broken = {"p3_emergency": {**saved["p3_emergency"], "count": "1"}, "nonsense": {}}
    assert c._apply_saved_zone(c._fresh_zone(), {"safety_shots": broken})["safety_shots"] == {}


# ---------------------------------------------------------------- the vitals
def test_with_phone_settings_the_vitals_go_through_phone_push_and_the_bell_keeps_its_own(monkeypatch):
    c, fake, room = _rig(monkeypatch)
    c._maybe_notify(PUB, Clock.now())
    (push,) = pushes(fake, kind="vitals")
    assert push["tag"] == "phase-vitals" and push["title"] == "PHASE Control vitals"
    assert not push["urgent"] and push["fallback"] == PHONE
    assert not straight(fake)
    assert raised(fake, "vitals")  # the f2_vitals notification, as before


def test_with_every_rooms_vitals_switched_off_their_copy_leaves_the_phone_once(monkeypatch):
    c, fake, room = _rig(monkeypatch)
    c._maybe_notify(PUB, Clock.now())
    fake.set_state("switch.crop_steering_notify_vitals", "off")
    c._maybe_notify(PUB, later(1))
    c._maybe_notify(PUB, later(1))
    assert cleared(fake) == ["phase-vitals"]
    assert "f2_vitals" in dismissed(fake)
