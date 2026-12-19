"""On one valve, each zone's own dryback line holds by day as well as overnight.

A grow, 9 Dec 2026: the afternoon went by the room's one reading, the lower probe, and its 80.9% peak,
while P3 measures each zone from its own peak. One zone, peaking at 97.1%, dried past its own 68% line in
the afternoon and came into the night at 56.7%, 11 points under it, and P3 watered it back up. Now the
first zone to reach its own line waters them all in P2 as well, so the day and the night agree.
"""
from datetime import timedelta

from test_one_valve_room import VALVE, ZONES, Clock, _room, probe


def _afternoon(monkeypatch, peaks=(97.1, 94.0, 94.0)):
    """The room at 14:00 in P2, lights 10-22, a 30% dryback on every zone and P3 shots 30 minutes apart,
    each zone's own peak of the day `peaks`, and the room's afternoon trigger at 55.2%."""
    c, fake, room = _room(monkeypatch)
    fake.set_state("select.crop_steering_zone_1_vwc_method", "Lowest")
    for zone, peak in zip(ZONES, peaks):
        for mode in ("vegetative", "generative"):
            fake.set_state(f"number.crop_steering_zone_{zone}_{mode}_dryback_target", "30")
        fake.set_state(f"number.crop_steering_zone_{zone}_p3_time_between_shots", "30")
        fake.set_state(f"number.crop_steering_zone_{zone}_p2_vwc_threshold", "55.2")
        room.state[zone].update(own_peak=peak, peak=peak)
    return c, fake, room


def _pass(c, fake, room, minute, readings):
    Clock.instant = Clock(2026, 10, 22, 14, 0) + timedelta(minutes=minute)
    for zone, vwc in zip(ZONES, readings):
        probe(fake, zone, vwc)
    c._loop_room(room, Clock.now())


def _fired(fake, before):
    return any(dom == "switch" and svc == "turn_on" and d["entity_id"] == VALVE for dom, svc, d in fake.calls[before:])


def test_the_first_zone_at_its_own_line_waters_them_all_by_day(monkeypatch, capsys):
    c, fake, room = _afternoon(monkeypatch)
    before = len(fake.calls)
    # Zone 1 at 67.5%, under its own 67.97% line; the room reads it, over the 55.2% trigger.
    _pass(c, fake, room, 0, (67.5, 80.0, 80.0))
    assert _fired(fake, before) and room.state[1]["phase"] == "P2"
    out = capsys.readouterr().out
    assert ("P2 dryback hold shot 2% for 121 s (~16.9 L for 3 zones): Zone 1 at 67.5%, under 68.0%, the 30% "
            "P3 dryback from its own 97.1% peak") in out
    # Every zone on the valve counts it, as one shot.
    assert [room.state[z]["shots"] for z in ZONES] == [1, 1, 1]


def test_a_responsive_probe_is_held_at_its_line_all_afternoon_and_the_night_has_nothing_to_refill(monkeypatch):
    c, fake, room = _afternoon(monkeypatch)
    zone1, others, shots, lowest = 75.0, 80.0, [], 99.0
    for minute in range(0, 8 * 60):  # 14:00 to 22:00, lights-off
        before = len(fake.calls)
        _pass(c, fake, room, minute, (round(zone1, 2), round(others, 2), round(others, 2)))
        if _fired(fake, before):
            shots.append(minute)
            zone1 += 3.5  # its probe shows each shot, about the grow's 4%, within the minute
            others += 1.0
        zone1 -= 0.08  # about 5 points an hour, as that zone dried in the afternoon
        others -= 0.02
        lowest = min(lowest, zone1)
    # Never more than a shot under its own line, and at it when the lights go off.
    assert lowest > 67.97 - 1.0 and 66.97 < zone1 < 71.5
    assert len(shots) >= 5  # the afternoon's water, which the night used to put back
    # The night only holds it: one hold shot an hour, at most, not a refill every 30 minutes.
    night = []
    for minute in range(8 * 60, 9 * 60):
        before = len(fake.calls)
        _pass(c, fake, room, minute, (round(zone1, 2), round(others, 2), round(others, 2)))
        if _fired(fake, before):
            night.append(minute)
            zone1 += 3.5
        zone1 -= 0.03
    assert room.state[1]["phase"] == "P3" and len(night) <= 1


def test_a_slow_probe_gets_one_shot_until_it_shows_it_or_2_hours_pass(monkeypatch):
    c, fake, room = _afternoon(monkeypatch)
    shots = []
    for minute in range(0, 120):
        before = len(fake.calls)
        _pass(c, fake, room, minute, (67.5 - 0.05 * minute, 80.0, 80.0))
        if _fired(fake, before):
            shots.append(minute)
    assert shots == [0]
    waiting = fake.sets["sensor.crop_steering_zone_1_waiting_for_app"][1]["conditions"]
    line = next(item for item in waiting if item["rule"] == "p2_hold")
    assert line["unshown"] is True and line["unshown_from"] == 67.5 and line["zone_name"] == "Zone 1"
    before = len(fake.calls)
    _pass(c, fake, room, 120, (61.5, 80.0, 80.0))  # 2 hours on and still not shown, so the next goes in
    assert _fired(fake, before)


def test_zones_each_on_their_own_valve_keep_p2_as_it_was(monkeypatch):
    valves = {str(z): f"switch.v{z}" for z in ZONES}
    c, fake, room = _room(monkeypatch, plumbing="pump_valves", valves=valves)
    for zone in ZONES:
        fake.set_state(f"switch.v{zone}", "off")
        for mode in ("vegetative", "generative"):
            fake.set_state(f"number.crop_steering_zone_{zone}_{mode}_dryback_target", "30")
        fake.set_state(f"number.crop_steering_zone_{zone}_p2_vwc_threshold", "55.2")
        room.state[zone].update(peak=97.1)
    before = len(fake.calls)
    _pass(c, fake, room, 0, (67.5, 67.5, 67.5))  # under 67.97, but its own trigger is the rule by day
    assert not any(dom == "switch" and svc == "turn_on" for dom, svc, _d in fake.calls[before:])
