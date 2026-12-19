"""A dryback hold shot the probe hasn't shown yet holds the next one back.

A grow, 9 Dec 2026: one zone came into the night at 56.7%, 11 points under its own 68% line, and its
probe showed none of the night's dryback hold shots for over 4 hours. One went in every 32 minutes, 11
in all, before it rose from 52.9% to 87%, and the one valve watered the grow's other zone with every one. Now the next hold
shot waits until the probe it went by shows the last one: its reading UNSHOWN_RISE_PTS off its lowest
since, or a point over where it was. On 11 Dec neither of the grow's probes showed one hold shot all night,
and nothing more went in, so the wait lasts HOLD_WAIT_MAX_MIN at most. A rescue shot never waits.
"""
from datetime import timedelta

import controller
from test_one_valve_room import VALVE, ZONES, Clock, _room, probe
from test_unshown_shots import _created, _shot

# That zone's own reading through the night of 9 December, minutes after its first hold shot at 20:00: it
# fell to 52.9% and held there for over 4 hours, and rose only after 00:51.
NIGHT_9_DEC = ((0, 56.7), (32, 53.8), (65, 53.1), (97, 52.9), (259, 52.9), (291, 53.6), (323, 60.0), (390, 87.0))
FIRED = [0, 32, 65, 97, 129, 162, 194, 227, 259, 291, 323]  # its 11 hold shots, on the night


def _zone_1_at(minute):
    """That zone's reading `minute` minutes into the night, straight between the logged ones."""
    for (m0, v0), (m1, v1) in zip(NIGHT_9_DEC, NIGHT_9_DEC[1:]):
        if m0 <= minute <= m1:
            return round(v0 + (v1 - v0) * (minute - m0) / (m1 - m0), 2)
    return NIGHT_9_DEC[-1][1]


def _night(monkeypatch, valves=None, plumbing="pump_one_valve"):
    """The room at 23:00, lights off since 22:00, in P3 with a 30% dryback and P3 shots 30 minutes
    apart: zone 1's own peak of the day 97.1% (its line 67.97%, as on that night), the others' 94%."""
    c, fake, room = _room(monkeypatch, plumbing=plumbing, valves=valves)
    Clock.instant = Clock(2026, 10, 22, 23, 0)
    fake.set_state("select.crop_steering_zone_1_vwc_method", "Lowest")
    for zone in ZONES:
        for mode in ("vegetative", "generative"):
            fake.set_state(f"number.crop_steering_zone_{zone}_{mode}_dryback_target", "30")
        fake.set_state(f"number.crop_steering_zone_{zone}_p3_time_between_shots", "30")
        room.state[zone].update(phase="P3", last_phase_change=Clock(2026, 10, 22, 22, 0),
                                own_peak=97.1 if zone == 1 else 94.0, peak=97.1 if zone == 1 else 94.0)
    room._was_lights_on = False
    return c, fake, room


def _pass(c, fake, room, minute, readings):
    Clock.instant = Clock(2026, 10, 22, 23, 0) + timedelta(minutes=minute)
    for zone, vwc in zip(ZONES, readings):
        probe(fake, zone, vwc)
    c._loop_room(room, Clock.now())


def test_the_readings_of_9_december_get_5_hold_shots_not_11(monkeypatch, capsys):
    c, fake, room = _night(monkeypatch)
    shots = []
    for minute in range(0, 400):
        before = len(fake.calls)
        # The other zone (zone 2) held near 69%, over its own line, as it was until the shots reached it.
        _pass(c, fake, room, minute, (_zone_1_at(minute), 69.0, 70.0))
        if any(dom == "switch" and svc == "turn_on" and d["entity_id"] == VALVE for dom, svc, d in fake.calls[before:]):
            shots.append(minute)
    # The first, then one every 2 hours while zone 1's probe shows none. Once it rises a point over the
    # 52.9% it read at the third, at 03:53, the hold carries on, each shot waiting for the last to show.
    assert shots == [0, 120, 240, 293, 323]
    assert len(FIRED) == 11
    out = capsys.readouterr().out
    assert "its probe hasn't shown the 23:00 dryback hold shot in 2 hours, so the next may come" in out
    assert "its probe shows the 03:00 dryback hold shot, at 54% after 0.9 h, so the next may come" in out
    # The probe that didn't show it is said once, an hour on (CS-105): one shot is enough now.
    said = _created(fake, "f2_unshown_default_z1")
    assert len(said) == 1 and said[0]["message"].startswith(
        "Zone 1 has had 1 shot since 23:00, and its moisture has kept falling, from 56.7% to 53.2%.")


def test_while_it_waits_the_dashboard_and_the_log_say_what_for(monkeypatch, capsys):
    c, fake, room = _night(monkeypatch)
    for minute in range(0, 61):
        _pass(c, fake, room, minute, (_zone_1_at(minute), 69.0, 70.0))
    hold = next(item for item in fake.sets["sensor.crop_steering_zone_1_waiting_for_app"][1]["conditions"]
                if item["rule"] == "p3_hold")
    assert hold["unshown"] is True and hold["zone"] == 1 and hold["unshown_from"] == 56.7
    assert hold["unshown_at"].startswith("2026-10-22T23:00:00")
    assert hold["unshown_until"].startswith("2026-10-23T01:00:00")  # when the next may go in anyway
    # The other zones on the valve publish the room's conditions, and the same wait.
    assert next(item for item in fake.sets["sensor.crop_steering_zone_2_waiting_for_app"][1]["conditions"]
                if item["rule"] == "p3_hold")["unshown"] is True
    out = capsys.readouterr().out
    assert "next: shot once Zone 1's probe shows the 23:00 one or at 01:00 (Zone 1's VWC 53.21% under 67.97%" in out


def test_a_rescue_never_waits_for_it(monkeypatch):
    c, fake, room = _night(monkeypatch)
    _pass(c, fake, room, 0, (56.7, 69.0, 70.0))
    assert 1 in room._hold_wait
    fake.set_state("number.crop_steering_zone_1_p3_emergency_vwc_threshold", "50")
    before = len(fake.calls)
    _pass(c, fake, room, 30, (49.5, 69.0, 70.0))  # under the rescue level, the hold still waiting
    assert _shot(fake, before) and 1 in room._hold_wait


def test_a_zone_on_its_own_valve_waits_for_its_own_probe(monkeypatch):
    valves = {str(z): f"switch.v{z}" for z in ZONES}
    c, fake, room = _night(monkeypatch, valves=valves, plumbing="pump_valves")
    for zone in ZONES:
        fake.set_state(f"switch.v{zone}", "off")
    shots = []
    reading = 60.0
    for minute in range(0, 181):
        before = len(fake.calls)
        _pass(c, fake, room, minute, (reading, 90.0, 90.0))
        if any(dom == "switch" and svc == "turn_on" and d["entity_id"] == "switch.v1"
               for dom, svc, d in fake.calls[before:]):
            shots.append(minute)
        # It shows nothing for 90 minutes, then 2 points off its low: the next hold shot may come.
        reading = reading - 0.01 if minute < 90 else reading + 0.5 if minute < 94 else reading
    # At minute 94 it reads 61.1%, a point over the 60% it read at the first: shown, and under its line.
    assert shots == [0, 94]
    assert room._hold_wait[1]["at"] == Clock(2026, 10, 22, 23, 0) + timedelta(minutes=94)


def test_a_probe_that_never_shows_them_gets_a_hold_shot_every_2_hours(monkeypatch, capsys):
    valves = {str(z): f"switch.v{z}" for z in ZONES}
    c, fake, room = _night(monkeypatch, valves=valves, plumbing="pump_valves")
    for zone in ZONES:
        fake.set_state(f"switch.v{zone}", "off")
    shots = []
    for minute in range(0, 361):
        before = len(fake.calls)
        _pass(c, fake, room, minute, (60.0 - 0.02 * minute, 90.0, 90.0))  # falling through every shot
        if any(dom == "switch" and svc == "turn_on" and d["entity_id"] == "switch.v1"
               for dom, svc, d in fake.calls[before:]):
            shots.append(minute)
    assert shots == [0, 120, 240, 360]
    assert "its probe hasn't shown the 01:00 dryback hold shot in 2 hours, so the next may come" in (
        capsys.readouterr().out)


def test_a_new_day_or_a_restart_forgets_it(monkeypatch):
    c, fake, room = _night(monkeypatch)
    _pass(c, fake, room, 0, (56.7, 69.0, 70.0))
    assert 1 in room._hold_wait
    # Kept in memory only: nothing new in /data/state.json, so an old install loads as before.
    assert not any("hold" in key or "unshown" in key for zone in ZONES for key in room.state[zone])
    # Lights-on: P0 forgets the night's hold shot.
    Clock.instant = Clock(2026, 10, 23, 10, 0)
    for zone, vwc in zip(ZONES, (55.0, 69.0, 70.0)):
        probe(fake, zone, vwc)
    c._loop_room(room, Clock.now())
    assert room.state[1]["phase"] == "P0" and room._hold_wait == {}


def test_the_card_gives_a_waiting_hold_no_time_and_names_the_rescue_instead():
    import cards
    at = Clock(2026, 12, 9, 22, 0)
    conditions = [
        {"rule": "p3_emergency", "shot": True, "metric": "vwc", "op": "<", "value": 48.0, "now": 52.9, "in_min": 0},
        {"rule": "p3_hold", "shot": True, "metric": "vwc", "op": "<", "value": 67.97, "now": 52.9, "in_min": 0,
         "unshown": True},
        {"rule": "lights_on", "shot": False, "to": "P0", "in_min": 540.0},
    ]
    events = cards.zone_events(conditions, at, 1.0, 0)  # 4.9 points to go, at 1 point an hour
    assert [what for _when, what, _estimate, _phase in events] == ["Rescue shot"]
    assert events[0][2] is True  # an estimate: when it would dry to the rescue level
    # A controller that says when the wait ends puts the hold then, under its line, a time it knows.
    until = Clock(2026, 12, 9, 23, 30)
    conditions[1]["unshown_until"] = until.astimezone().isoformat(timespec="seconds")
    assert cards.zone_events(conditions, at, 1.0, 0)[0] == (until, "Dryback hold shot", False, "P3")
    del conditions[1]["unshown"]
    assert [what for _w, what, _e, _p in cards.zone_events(conditions, at, 1.0, 0)] == ["Dryback hold shot"]


def test_next_text_says_which_shot_it_waits_on():
    at = Clock(2026, 12, 9, 22, 0)
    hold = {"rule": "p3_hold", "shot": True, "metric": "vwc", "op": "<", "value": 67.97, "now": 52.9,
            "in_min": 0, "dryback": 30, "peak": 97.1, "zone": 1, "zone_name": "Bench A", "unshown": True,
            "unshown_at": Clock(2026, 12, 9, 20, 0).astimezone().isoformat(timespec="seconds")}
    text = controller.next_text([hold], at)
    assert text == ("shot once Bench A's probe shows the 20:00 one (Bench A's VWC 52.9% under 67.97%, "
                    "the 30% dryback from its own 97.1% peak)")
    # Back over its line before the probe has shown it: both are said.
    assert controller.next_text([dict(hold, now=70.2)], at) == (
        "shot when Bench A's VWC < 67.97% (now 70.2%), once Bench A's probe shows the 20:00 one, "
        "the 30% dryback from its own 97.1% peak")
    # A controller that says when the wait ends, and so does the line.
    hold["unshown_until"] = Clock(2026, 12, 9, 22, 0).astimezone().isoformat(timespec="seconds")
    assert controller.next_text([hold], at) == (
        "shot once Bench A's probe shows the 20:00 one or at 22:00 (Bench A's VWC 52.9% under 67.97%, "
        "the 30% dryback from its own 97.1% peak)")
