"""A zone whose own probe doesn't show its lights-off shots is said (CS-105). The notification changes no
watering. The dryback hold waits for its probe now (test_hold_waits_for_its_probe), so one hold shot the
next waits on is a run to say, as UNSHOWN_SHOTS rescues are.

A grow, 30 Nov to 6 Dec 2026: one zone, under its overnight dryback line, kept falling through its dryback hold
shots, one every 30 minutes, and its reading rose only 3 to 5 hours after the first, after 7 to 11 of
them, 28 to 44% of its pot. Its valve watered the grow's other zone with every one. Nothing said so: the room's line
read "Holding: all zones in band" between the shots.
"""
from datetime import timedelta

import pytest
from test_one_valve_room import VALVE, ZONES, Clock, _room, probe

NOTE = "f2_unshown_default_z1"


def _night(monkeypatch, gap=30, method="Lowest"):
    """The room at 23:00, lights off since 22:00, in P3, with a 30% dryback: zone 1's own peak of the
    day 87.3% (its line 61.1%), the other zones' 94%, and P3 shots `gap` minutes apart."""
    c, fake, room = _room(monkeypatch)
    Clock.instant = Clock(2026, 10, 22, 23, 0)
    fake.set_state("select.crop_steering_zone_1_vwc_method", method)
    for zone in ZONES:
        for mode in ("vegetative", "generative"):
            fake.set_state(f"number.crop_steering_zone_{zone}_{mode}_dryback_target", "30")
        fake.set_state(f"number.crop_steering_zone_{zone}_p3_time_between_shots", str(gap))
        room.state[zone].update(phase="P3", last_phase_change=Clock(2026, 10, 22, 22, 0),
                                own_peak=87.3 if zone == 1 else 94.0)
    room._was_lights_on = False
    return c, fake, room


def _created(fake, note=NOTE):
    return [data for dom, svc, data in fake.calls
            if (dom, svc) == ("persistent_notification", "create") and data.get("notification_id") == note]


def _shot(fake, before):
    """Whether the valve was opened since call `before`."""
    return any(dom == "switch" and svc == "turn_on" and d["entity_id"] == VALVE
               for dom, svc, d in fake.calls[before:])


def _pass(c, fake, room, minutes, readings):
    """`minutes` on from 23:00, the zones reading `readings`, one control pass."""
    Clock.instant = Clock(2026, 10, 22, 23, 0) + timedelta(minutes=minutes)
    for zone, vwc in zip(ZONES, readings):
        probe(fake, zone, vwc)
    c._loop_room(room, Clock.now())


@pytest.mark.parametrize("method", ["Lowest", "Average"])
def test_a_zone_falling_through_its_shots_is_said_once_with_its_valve_mates(monkeypatch, capsys, method):
    # That grow steers on its Lowest probe. On the Average the room reads higher, but it is still zone 1's own
    # reading that has to show the shots.
    c, fake, room = _night(monkeypatch, method=method)
    shots = []
    for minute in range(0, 200):
        before = len(fake.calls)
        # Zone 1 keeps drying, 1.2 points an hour, whatever goes in; the others take the water.
        _pass(c, fake, room, minute, (52.6 - 0.02 * minute, 70.0 + minute * 0.05, 70.0))
        if _shot(fake, before):
            shots.append(minute)
    # Zone 1's probe never shows its dryback hold shots, so the next waits 2 hours for each.
    assert shots == [0, 120]
    said = _created(fake)
    assert len(said) == 1  # once, not every pass or every shot
    note = said[0]
    assert note["title"] == "Zone 1: moisture not rising after shots (CS-105)"
    assert note["message"].startswith(
        "Zone 1 has had 1 shot since 23:00, and its moisture has kept falling, from 52.6% to 51.4%.")
    assert "the next dryback hold shot waits for it, for up to 2 hours, but rescue shots don't." in note["message"]
    assert "and every zone on its valve gets them too." in note["message"]
    assert "Code CS-105." in note["message"]
    # Said an hour on: one shot, the next waiting on it, and 1.2 points down.
    # Zones 2 and 3 started at 70%, 24 points under their 94% peak, but rose: no run for them.
    assert _created(fake, "f2_unshown_default_z2") == [] and _created(fake, "f2_unshown_default_z3") == []
    out = capsys.readouterr().out
    assert "ALERT" in out and "moisture not rising after shots (CS-105)" in out


def test_a_probe_that_shows_its_shots_is_never_said(monkeypatch):
    c, fake, room = _night(monkeypatch)
    reading = 58.0
    for minute in range(0, 200):
        before = len(fake.calls)
        _pass(c, fake, room, minute, (reading, 70.0, 70.0))
        if _shot(fake, before):
            reading += 2.5  # each shot shows within the minute
        reading -= 0.03
    assert _created(fake) == []


def test_the_log_says_when_the_reading_rose_after_it_was_said(monkeypatch, capsys):
    c, fake, room = _night(monkeypatch)
    for minute in range(0, 100):
        _pass(c, fake, room, minute, (52.6 - 0.02 * minute, 70.0, 70.0))
    assert len(_created(fake)) == 1
    capsys.readouterr()
    _pass(c, fake, room, 100, (52.6 - 0.02 * 100 + 2.5, 70.0, 70.0))  # 2.5 off its lowest
    out = capsys.readouterr().out
    assert "moisture rising again, at 53.1%, 1.7 h after the shot it didn't show (CS-105)" in out
    assert "its probe shows the 23:00 dryback hold shot, at 53.1% after 1.7 h, so the next may come" in out
    # Shown, its run ended, and the next hold shot came in the same pass: a new run starts from it.
    assert room._unshown[1]["first"] == Clock(2026, 10, 23, 0, 40) and not room._unshown[1]["said"]
    assert room._unshown[1]["shots"] == 1  # zones 2 and 3 read a flat 70%: a run each, never said
    assert not any(svc == "dismiss" and data.get("notification_id") == NOTE for _d, svc, data in fake.calls)


def _unit(monkeypatch):
    """The run's own steps, without the room's passes: zone 1 in P3, its peak 87.3%."""
    c, fake, room = _night(monkeypatch)
    calls = []
    monkeypatch.setattr(c, "_alert", lambda *a, **k: calls.append(a) or True)
    start = Clock(2026, 10, 22, 23, 0)
    return c, room, calls, start


def _step(c, room, at, reading, shot=False):
    c._unshown_check(room, 1, reading, at)
    if shot:
        c._unshown_shot(room, 1, at)


def test_a_zone_near_its_peak_starts_no_run(monkeypatch):
    # Near full, water runs through and the reading rightly stays put, or drifts down.
    c, room, calls, start = _unit(monkeypatch)
    for n in range(6):
        _step(c, room, start + timedelta(minutes=30 * n), 80.0 - 0.5 * n, shot=True)
    assert calls == [] and room._unshown == {}


def test_it_needs_four_shots_an_hour_and_a_point_down(monkeypatch):
    c, room, calls, start = _unit(monkeypatch)
    _step(c, room, start, 52.0, shot=True)
    _step(c, room, start + timedelta(minutes=20), 51.5, shot=True)
    _step(c, room, start + timedelta(minutes=40), 51.2, shot=True)
    _step(c, room, start + timedelta(minutes=55), 51.0, shot=True)  # 4 shots, 55 minutes
    _step(c, room, start + timedelta(minutes=58), 50.9)
    assert calls == []
    _step(c, room, start + timedelta(minutes=60), 51.2)  # an hour on, but only 0.8 down
    assert calls == []
    _step(c, room, start + timedelta(minutes=61), 50.9)
    assert [a[1] for a in calls] == ["CS-105"]


def test_a_long_wait_lights_on_or_a_test_shot_start_nothing_or_start_again(monkeypatch):
    c, room, calls, start = _unit(monkeypatch)
    for n in range(3):
        _step(c, room, start + timedelta(minutes=30 * n), 52.0 - 0.5 * n, shot=True)
    # Over two hours to the next shot: the run starts again from it.
    later = start + timedelta(minutes=60 + 121)
    _step(c, room, later, 50.0, shot=True)
    assert room._unshown[1]["shots"] == 1 and room._unshown[1]["start"] == 50.0
    # Lights-on ends it.
    room.state[1]["phase"] = "P0"
    _step(c, room, later + timedelta(minutes=1), 49.0)
    assert room._unshown == {}
    # A test shot is water, but no shot of the night.
    room.state[1]["phase"] = "P3"
    c._advance_shot_counters(room, 1, 1.0, delivered_l=0.1, steering=False)
    assert room._unshown == {}
    # A shot of the night, through the same counting, starts one.
    c._advance_shot_counters(room, 1, 1.0, delivered_l=0.1)
    assert room._unshown[1]["shots"] == 1
    assert calls == []


def test_the_run_is_kept_in_memory_only(monkeypatch):
    # Nothing new in /data/state.json, so an old install loads as before and a restart forgets a run.
    c, room, _calls, start = _unit(monkeypatch)
    keys = {zone: set(room.state[zone]) for zone in ZONES}
    _step(c, room, start, 52.0, shot=True)
    assert room._unshown[1]["shots"] == 1
    assert {zone: set(room.state[zone]) for zone in ZONES} == keys
