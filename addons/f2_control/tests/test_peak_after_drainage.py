"""A zone's peak of the day, which its P0 and P3 drybacks are a percentage of, counts a reading only once
the zone's last shot has drained, PEAK_SETTLE_MIN after it.

A grow's zone on 12 Dec 2026: its probe read over 88% for half an hour as the ramp ran through it, peaking at
92.3%, and settled at 84.4% within the hour. The night's 30% dryback line came from the 92.3%, 64.6%,
and three hold shots held the zone there: a 24% dryback from where it settles. From 84.4% it is 59.1%.
"""
from datetime import timedelta

import controller
from test_one_valve_room import ZONES, Clock, _room, opened, probe

DRYBACK = 30


def _own_valves(monkeypatch):
    c, fake, room = _room(monkeypatch, plumbing="pump_valves",
                          valves={"1": "switch.v1", "2": "switch.v2", "3": "switch.v3"})
    for zone in ZONES:
        for mode in ("vegetative", "generative"):
            fake.set_state(f"number.crop_steering_zone_{zone}_{mode}_dryback_target", str(DRYBACK))
    return c, fake, room


def _at(c, fake, room, hour, minute, vwc, shot=False):
    """Zone 1 reads `vwc` at hour:minute on 12 Dec, a shot having just gone in if `shot`."""
    Clock.instant = Clock(2026, 12, 12, hour, minute)
    if shot:
        room.state[1].update(last_shot=Clock.now(), last_shot_is_anchor=False)
    probe(fake, 1, vwc)
    return c._snapshot(room, 1, Clock.now(), True, False)[0]


def test_a_zone_dries_back_from_where_it_settles_not_from_its_wettest_reading(monkeypatch, capsys):
    c, fake, room = _own_valves(monkeypatch)
    st = room.state[1]
    st.update(phase="P2", peak=68.0)  # its highest drained reading since lights-on
    _at(c, fake, room, 10, 30, 85.1, shot=True)
    snap = _at(c, fake, room, 10, 37, 92.3)  # the ramp's water running through
    assert st["peak"] == 68.0
    # A zone that wet is no way into its dryback: the peak it goes by is never under its reading.
    assert (snap.peak_vwc, snap.dryback_pct) == (92.3, 0.0)
    _at(c, fake, room, 10, 47, 90.1, shot=True)
    _at(c, fake, room, 11, 10, 86.0)  # 23 minutes on, still draining
    assert st["peak"] == 68.0
    _at(c, fake, room, 11, 20, 84.4)  # 33 minutes on
    assert st["peak"] == 84.4
    _at(c, fake, room, 16, 0, 80.2)
    assert st["peak"] == 84.4
    # The night: 30% from 84.4% is 59.08%. From the 92.3% the line was 64.61%, and 64% watered it.
    st.update(phase="P3", last_phase_change=Clock(2026, 12, 12, 22, 0))
    room._was_lights_on = False
    Clock.instant = Clock(2026, 12, 12, 23, 30)
    probe(fake, 1, 64.0)
    c._loop_room(room, Clock.now())
    assert "switch.v1" not in opened(fake)
    hold = next(item for item in fake.sets["sensor.crop_steering_zone_1_waiting_for_app"][1]["conditions"]
                if item["rule"] == "p3_hold")
    assert (hold["value"], hold["peak"]) == (59.08, 84.4)
    probe(fake, 1, 59.0)
    c._loop_room(room, Clock.now())
    assert "switch.v1" in opened(fake)
    shot = [line for line in capsys.readouterr().out.splitlines() if "dryback hold shot" in line]
    assert len(shot) == 1 and shot[0].endswith("under 59.1%, the 30% P3 dryback from today's 84.4% peak"), shot


def test_a_restart_is_no_shot_so_its_readings_count_at_once(monkeypatch):
    c, fake, room = _own_valves(monkeypatch)
    st = room.state[1]
    st.update(peak=70.0)
    Clock.instant = Clock(2026, 12, 12, 12, 0)
    st.update(last_shot=Clock.now() - timedelta(minutes=1), last_shot_is_anchor=True)
    probe(fake, 1, 81.0)
    c._snapshot(room, 1, Clock.now(), True, False)
    assert st["peak"] == 81.0


def test_on_one_valve_each_zone_s_own_peak_counts_only_drained_readings(monkeypatch):
    c, fake, room = _room(monkeypatch)
    fake.set_state("select.crop_steering_zone_1_vwc_method", "Lowest")
    for zone in ZONES:
        room.state[zone].update(own_peak=70.0, peak=70.0, last_shot=Clock.now() - timedelta(minutes=10),
                                last_shot_is_anchor=False)
    for zone, vwc in zip(ZONES, (92.3, 85.0, 86.0)):  # 10 minutes after the room's shot
        probe(fake, zone, vwc)
    c._loop_room(room, Clock.now())
    assert [room.state[z]["own_peak"] for z in ZONES] == [70.0, 70.0, 70.0]
    # The dashboard says each zone's peak as its dryback goes by, never under its reading now.
    assert [fake.sets[f"sensor.crop_steering_zone_{z}_waiting_for_app"][1]["peak"] for z in ZONES] == [
        92.3, 85.0, 86.0]
    Clock.instant += timedelta(minutes=25)  # 35 minutes after the shot
    for zone, vwc in zip(ZONES, (84.4, 83.0, 84.0)):
        probe(fake, zone, vwc)
    c._loop_room(room, Clock.now())
    assert [room.state[z]["own_peak"] for z in ZONES] == [84.4, 83.0, 84.0]


def test_zones_still_draining_from_a_shot_are_no_way_into_their_drybacks(monkeypatch):
    # Every zone wetter than its drained peak, as just after a shot: none has dried back at all, and the
    # peak each goes by is its reading. Measured from the drained peaks, each read a negative dryback.
    c, fake, room = _room(monkeypatch)
    for zone, peak in zip(ZONES, (84.4, 83.0, 84.0)):
        room.state[zone]["own_peak"] = peak
    own = {1: (86.0, None), 2: (84.0, None), 3: (None, None)}
    assert controller.Controller._group_dryback(room, (1, 2, 3), own) == (1, 86.0, 86.0, 0.0)
    own[2] = (80.0, None)  # zone 2 has dried 3.6% from its own 83%
    assert controller.Controller._group_dryback(room, (1, 2, 3), own) == (
        2, 80.0, 83.0, (83.0 - 80.0) / 83.0 * 100.0)
