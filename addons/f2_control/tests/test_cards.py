"""The sensors the dashboard's cards for Home Assistant read (cards.py, Settings → Cards): each room's next
event, what needs someone, and when its reservoir needs refilling.

Like PISTIL's, the cards go straight into Home Assistant. The next event is whatever comes first, a
shot or a phase change, as the top of the Overview's Coming up, a predicted one marked."""
import math
from datetime import datetime, timedelta

import pytest

import cards
from test_zone_status_one_owner import KILL, _room

AT = datetime(2026, 12, 5, 12, 0)


def _cond(rule, value=None, now=None, in_min=None, **extra):
    item = {"rule": rule, "shot": rule not in ("p0_timeout", "p0_bypass", "p0_dryback", "lights_off", "lights_on"),
            "to": None}
    if value is not None:
        item.update(metric="vwc", op="<", value=value, now=now)
    if in_min is not None:
        item["in_min"] = in_min
    return {**item, **extra}


OFF_AT_22 = _cond("lights_off", in_min=600.0)


# ---------------------------------------------------------------- a zone's next events
def test_a_maintenance_shot_under_its_trigger_is_at_a_known_time():
    events = cards.zone_events([_cond("p2_topup", 45, 44.2, 7.0), OFF_AT_22], AT, 1.5, 0)
    assert events == [(AT + timedelta(minutes=7), "Maintenance shot", False, "P2")]


def test_one_above_it_is_predicted_from_how_fast_the_zone_dries():
    events = cards.zone_events([_cond("p2_topup", 45, 48.0, 0.0), OFF_AT_22], AT, 1.5, 0)
    assert events == [(AT + timedelta(hours=2), "Maintenance shot", True, "P2")]  # 3 points at 1.5 an hour


def test_nothing_is_predicted_without_drying_or_past_lights_off():
    assert cards.zone_events([_cond("p2_topup", 45, 48.0, 0.0), OFF_AT_22], AT, 0.0, 0) == []
    assert cards.zone_events([_cond("p2_topup", 45, 48.0, 0.0), _cond("lights_off", in_min=60.0)], AT, 1.5, 0) == []


def test_p0_ends_by_its_longest_wait_at_the_latest_or_sooner_as_it_dries():
    conditions = [_cond("p0_timeout", in_min=90.0), _cond("p0_bypass", 45, 58.0), _cond("p0_dryback", 54, 55.0)]
    events = cards.zone_events(conditions, AT, 2.0, 0)
    assert (AT + timedelta(minutes=90),
            "First ramp-up shot, at the latest, unless moisture is still at the peak target", False, "P1") in events
    assert (AT + timedelta(minutes=30), "First ramp-up shot", True, "P1") in events  # 1 point at 2 an hour
    # watering off: no shot, but the phase still moves
    assert [what for _when, what, _e, _p in cards.zone_events(conditions, AT, 2.0, 0, watering=False)] == [
        "Into P1, the ramp-up, at the latest", "Into P1, the ramp-up"]


def test_the_ramp_counts_its_shots():
    conditions = [_cond("p1_ramp", 80, 71.0, 12.0), _cond("p1_done", 80, 71.0), _cond("p1_max_shots")]
    assert cards.zone_events(conditions, AT, 0.0, 2) == [(AT + timedelta(minutes=12), "Ramp-up shot 3", False, "P1")]


def test_overnight_the_dryback_hold_comes_before_the_rescue():
    hold, rescue, on = _cond("p3_hold", 50, 53.0), _cond("p3_emergency", 40, 53.0), _cond("lights_on", in_min=480.0)
    assert cards.zone_events([rescue, hold, on], AT, 1.0, 0) == [(AT + timedelta(hours=3), "Dryback hold shot", True, "P3")]
    under = _cond("p3_emergency", 40, 39.0, 5.0)
    assert (AT + timedelta(minutes=5), "Rescue shot", False, "P3") in cards.zone_events([under, hold, on], AT, 1.0, 0)


def test_under_both_levels_the_next_shot_is_the_rescue_as_decide_fires_it():
    # decide() checks the rescue level before the dryback's hold, so under both the next P3 shot is a
    # rescue, with the rescue's own time, never a hold shot.
    on = _cond("lights_on", in_min=480.0)
    hold, rescue = _cond("p3_hold", 50, 38.0, 10.0), _cond("p3_emergency", 40, 38.0, 10.0)
    assert cards.zone_events([hold, rescue, on], AT, 1.0, 0) == [(AT + timedelta(minutes=10), "Rescue shot", False, "P3")]
    # Under the hold's line only, it is a hold shot, and the rescue is not listed.
    hold, rescue = _cond("p3_hold", 50, 45.0, 10.0), _cond("p3_emergency", 40, 45.0, 10.0)
    assert cards.zone_events([hold, rescue, on], AT, 1.0, 0) == [
        (AT + timedelta(minutes=10), "Dryback hold shot", False, "P3")]


def test_a_zone_without_a_reading_has_its_timer_shot():
    assert cards.zone_events([_cond("blind_timer", in_min=20.0, every_min=60)], AT, None, 0) == [
        (AT + timedelta(minutes=20), "Timer shot", False, None)]


# ---------------------------------------------------------------- the room's next event
def test_the_soonest_comes_first_and_zones_together_are_one_line():
    shot = [(AT + timedelta(minutes=40), "Maintenance shot", True, "P2")]
    later = [(AT + timedelta(minutes=45), "Maintenance shot", True, "P2")]
    lights = (AT + timedelta(hours=10), "Lights off", "P3")
    event = cards.next_event([("Zone 1", shot), ("Zone 2", later), ("Zone 3", [])], lights, AT)
    assert event == {"at": AT + timedelta(minutes=40), "what": "Maintenance shot", "who": "Zone 1, Zone 2",
                     "estimate": True, "phase": "P2"}
    assert cards.next_event([("Zone 1", shot), ("Zone 2", later)], lights, AT)["who"] == "All zones"
    assert cards.next_event([("Zone 1", [])], lights, AT) == {
        "at": lights[0], "what": "Lights off", "who": "Room", "estimate": False, "phase": "P3"}


def test_a_time_already_gone_is_now():
    due = [(AT - timedelta(minutes=3), "Maintenance shot", False, "P2")]
    assert cards.next_event([("Zone 1", due)], None, AT)["at"] == AT


# ---------------------------------------------------------------- the reservoir's refill
# The dashboard's lib/refill-estimate.test.ts, step for step: the card says what the Reservoir card says.
HOUR = 3600
NOW = datetime(2026, 10, 26, 12, 0).timestamp()  # a Monday, midday


def _record(level, hours=26):
    return [(NOW - hours * HOUR + n * 300, level(NOW - hours * HOUR + n * 300)) for n in range(hours * 12 + 1)]


def test_refill_goes_by_what_the_last_day_used():
    at, per_day, reason = cards.refill_estimate(_record(lambda t: 48 + (NOW - t) / HOUR * 0.5), 48, 5, NOW)
    assert per_day == pytest.approx(12, abs=0.5) and reason is None
    assert abs(at - (NOW + 86 * HOUR)) < HOUR  # half a point an hour leaves 43 points for 86 hours


def test_refill_lands_in_the_morning_ramp_where_a_rooms_water_goes():
    week = datetime(2026, 10, 19).timestamp()

    def used(t):
        d = datetime.fromtimestamp(t)
        days = round((datetime(d.year, d.month, d.day).timestamp() - week) / 86400)
        return days * 14 + min(max(d.hour + d.minute / 60 - 8, 0), 2) * 7

    at, per_day, _ = cards.refill_estimate(_record(lambda t: 20 + used(NOW) - used(t)), 20, 5, NOW)
    assert per_day == pytest.approx(14, abs=0.5)
    when = datetime.fromtimestamp(at)  # 15 points left: tomorrow's ramp takes 14, the day after's the rest
    assert when.day == 28 and 8 <= when.hour < 10


def test_refill_leaves_a_refills_rise_out():
    refilled = NOW - 6 * HOUR

    def level(t):
        if t < refilled:
            return 6 + (refilled - t) / HOUR * 0.5
        if t < refilled + 600:
            return 6 + 66 * (t - refilled) / 600
        return 72 - (t - refilled - 600) / HOUR * 0.5

    assert 11 < cards.refill_estimate(_record(level), level(NOW), 5, NOW)[1] < 13


def test_refill_counts_a_level_that_held_still():
    # A grow, 5 Nov 2026: watered only in its morning ramp, the level held still from 08:55.
    now = datetime(2026, 11, 5, 17, 30).timestamp()

    def at(hour, minute=0):
        return datetime(2026, 11, 5, hour, minute).timestamp()

    readings = [(now - 25 * HOUR, 38), (at(7), 36.2), (at(7, 30), 34.4), (at(8), 32.6), (at(8, 25), 30.8),
                (at(8, 55), 29), (now - HOUR, 29)]
    when, per_day, reason = cards.refill_estimate(readings, 29, 1, now)
    assert reason is None and per_day == pytest.approx(9, abs=0.5)
    when = datetime.fromtimestamp(when)
    assert when.day == 9 and 7 <= when.hour < 9
    assert "a day of recorded level" in cards.refill_estimate(readings[1:], 29, 1, now)[2]


def test_refill_says_why_when_it_cant_tell_and_stops_at_30_days():
    short = _record(lambda t: 48 + (NOW - t) / HOUR * 0.5, 10)
    assert cards.refill_estimate(short, 48, 5, NOW)[0] is None
    assert "a day of recorded level" in cards.refill_estimate(short, 48, 5, NOW)[2]
    unused = _record(lambda t: 48)
    assert "hardly been used" in cards.refill_estimate(unused, 48, 5, NOW)[2]
    assert "reads nothing" in cards.refill_estimate(unused, None, 5, NOW)[2]
    assert cards.refill_estimate(_record(lambda t: 4 + (NOW - t) / HOUR * 0.5), 4, 5, NOW)[0] == NOW
    assert cards.refill_estimate(_record(lambda t: 80 + (NOW - t) / HOUR / 24), 80, 5, NOW)[0] == math.inf


# ---------------------------------------------------------------- what needs someone
def _zone(zone, label="Optimal", **extra):
    return {"zone": zone, "name": f"Zone {zone}", "label": label, **extra}


def test_holds_that_end_by_themselves_or_were_chosen_are_not_problems():
    for label in ("Optimal", "Blocked: watering off (Watching only)", "Blocked: room off (kill switch)",
                  "Blocked: Setup change saved, waiting for the controller", "Test shot"):
        assert cards.needs_you(zones=[_zone(1, label)]) == [], label
    waiting = cards.needs_you(zones=[_zone(1, "Blocked: refilling its reservoir (dosing Bloom)")])
    assert [(i["severity"], i["title"]) for i in waiting] == [("info", "Zone 1 is waiting")]


def test_a_hold_someone_set_is_said_once_for_every_zone_it_holds():
    items = cards.needs_you(zones=[_zone(1, "Blocked: manual override"), _zone(2, "Blocked: manual override"),
                                   _zone(3, "Blocked: zone disabled")])
    assert [(i["severity"], i["title"], i.get("zone")) for i in items] == [
        ("warning", "Zone 1 and Zone 2 are on manual override", None), ("warning", "Zone 3 is paused", 3)]


def test_a_fault_comes_first_and_an_off_room_has_nothing_else():
    fault = "hardware fault (CS-301): zone 1 shot end: Pump (switch.p) still read ON 6 s after it was switched off"
    zones = [_zone(1, "Blocked: hardware fault (CS-301)", vwc_missing=True)]
    items = cards.needs_you(zones=zones, hardware_fault=fault, versions=("1.10.1", "1.10.0"))
    assert [i["severity"] for i in items] == ["critical", "warning", "warning"]
    assert items[0]["title"] == "A pump or valve didn't switch off (CS-301)"
    assert items[0]["detail"].startswith("Zone 1 shot end: Pump (switch.p) still read ON")
    assert cards.needs_you(zones=zones, hardware_fault=fault, room_active=False) == items[:1]


def test_the_reservoir_hold_is_the_rooms_and_a_leak_is_critical():
    hold = {"why": "the reservoir reads 4%, under its 5% minimum", "cannot": "automatic refills are off"}
    items = cards.needs_you(zones=[_zone(1, "Blocked: reservoir too low: 4% (automatic refills are off)"),
                                   _zone(2, "Blocked: leak suspected: 41 L for a 7 L shot")], reservoir_hold=hold)
    assert [(i["severity"], i["title"]) for i in items] == [
        ("critical", "Zone 2 is held for a suspected leak (CS-709)"),
        ("warning", "Reservoir too low, watering held (CS-704)")]


def test_versions_stock_and_the_watering_switch():
    assert cards.version_item("1.10.1", "1.10.1") is None
    assert cards.version_item("1.9.2", "1.10.0")["title"] == "Integration out of date"  # 10 is after 9
    items = cards.needs_you(zones=[], switch_missing=KILL,
                            stock_low=[{"name": "Bloom", "level_l": 2.5, "batches_left": 1}])
    assert [i["title"] for i in items] == ["Watering switch unavailable", "Stock tank running low"]
    assert items[1]["detail"].startswith("Bloom 2.5 L (about 1 batch left).")


def test_no_card_words_break_the_writing_rules():
    items = cards.needs_you(
        zones=[_zone(1, "Blocked: manual override"), _zone(2, "Blocked: zone disabled"),
               _zone(3, "Blocked: refilling its reservoir (filling)"), _zone(4, "Blocked: leak suspected: x"),
               _zone(5, "Blocked — EC/cap"), _zone(6, "Blocked: daily-cap 100/100L"), _zone(7, vwc_missing=True),
               _zone(8, "Blocked: external hold (input_boolean.x)"), _zone(9, "Blocked: recirculation on (switch.r)")],
        hardware_fault="hardware fault (CS-301): x", reservoir_hold={"why": "low", "cannot": "off"},
        strategy_error="bad", switch_missing="", stock_low=[{"name": "A", "level_l": 1}], versions=("a", "b"))
    words = " ".join(f"{i['title']} {i['detail']}" for i in items)
    assert not {";", "—", "–"} & set(words)


# ---------------------------------------------------------------- the controller publishes them
def test_the_controller_publishes_the_rooms_next_event_and_what_needs_someone():
    c, fake = _room()
    fake.set_state(KILL, "on")
    for minute in range(4):  # zone 1 dries 3 points an hour, from 55% to its 45% trigger
        fake.set_state("sensor.crop_steering_vwc_zone_1", str(55 - minute * 0.05))
        c.loop_once(datetime(2026, 9, 23, 12, minute))
    state, attrs = fake.sets["sensor.crop_steering_next_event"]
    assert datetime.fromisoformat(state).replace(tzinfo=None) == datetime(2026, 9, 23, 15, 20, 0)
    assert attrs == {"friendly_name": "Next event", "device_class": "timestamp", "icon": "mdi:calendar-clock",
                     "what": "Maintenance shot", "who": "Zone 1", "estimate": True, "phase": "P2",
                     "watering": True, "engine": "crop-steering-controller"}
    count, needs = fake.sets["sensor.crop_steering_needs_you"]
    assert count == len(needs["notices"]) == 1
    assert needs["notices"] == [{"severity": "warning", "title": "Zone 2 has no moisture or EC reading",
                               "detail": "Check the probes before relying on automatic watering.", "zone": 2}]


def test_an_off_room_has_no_next_event():
    c, fake = _room("off")
    fake.set_state(KILL, "on")
    c.loop_once(datetime(2026, 9, 23, 12, 0))
    state, attrs = fake.sets["sensor.crop_steering_next_event"]
    assert (state, attrs["what"]) == ("unknown", "Room off")
    assert fake.sets["sensor.crop_steering_needs_you"][0] == 0


def test_with_watering_off_the_next_event_is_the_lights():
    c, fake = _room()
    fake.set_state(KILL, "off")
    c.loop_once(datetime(2026, 9, 23, 12, 0))
    state, attrs = fake.sets["sensor.crop_steering_next_event"]
    assert attrs["watering"] is False and attrs["what"] in ("Lights off", "Lights on")
