"""A zone's Relearn Peak: Auto setpoints forgets the peak it learned for the zone.

On 18-20 Nov 2026 a grow's Auto setpoints held a peak of 88.5% that its substrate no longer reached:
each morning's ramp ran out of shots at 81-82%, 12-14 L a morning, and ended "suspect" (CS-404), so
nothing was learned and the peak never came down. The button lets a person say the zone changed (a
defoliation, a transplant, a probe moved): with no peak to measure against, the next ramp that stops
taking water, and stays stopped for two more ramp shots, is a plateau wherever it stops, and that is the
peak from then on. That ramp's Peak target and Full saturation are lifted out of its way, so no target
from before the press ends it first, and a ramp already over is not judged again: its readings may be
from before the change."""
from datetime import datetime, timedelta, timezone

import auto_setpoints as au
import controller
from test_auto_setpoints_runtime import _Clock, _clock, _flat_ramp, _rig, _tick, _writes  # noqa: F401

BUTTON = "button.crop_steering_zone_1_relearn_peak"
TARGET = "number.crop_steering_zone_1_p1_target_vwc"
CAPACITY = "number.crop_steering_zone_1_field_capacity"
STATUS = "sensor.crop_steering_zone_1_auto_setpoints"


def _press(fake, ago_s=0):
    """Pressed `ago_s` seconds before the controller's clock: Home Assistant stores the time in UTC."""
    at = (_Clock.current - timedelta(seconds=ago_s)).astimezone(timezone.utc)
    fake.set_state(BUTTON, at.isoformat())


def _stale(room, peak=88.5):
    """The zone holds a peak its substrate no longer reaches."""
    room.state[1]["learn"] = {**au.fresh(), "peak": peak, "gain": 0.6, "hold_days": 0}


def _alerts(fake):
    sent = [d for dom, svc, d in fake.calls if (dom, svc) == ("persistent_notification", "create")]
    return [a for a in sent if a["notification_id"] == "f2_auto_default_z1"]


def _dismissed(fake):
    return [d for dom, svc, d in fake.calls
            if (dom, svc) == ("persistent_notification", "dismiss") and d["notification_id"] == "f2_auto_default_z1"]


def _next_morning(c, fake, room, vwc, passes):
    """The next lights-on (10:00 in these rooms): P0, ticked once a minute."""
    _Clock.current = datetime(2026, 9, 20, 10, 5)
    room.state[1]["phase"] = "P0"
    for _ in range(passes):
        _tick(c, fake, room, vwc, _Clock.current)
        _Clock.current += timedelta(minutes=1)


def _hand_over(c, fake, room, vwc, passes):
    """Passes after the ramp's plateau: the Peak target steps down to it, 6 points a pass."""
    for _ in range(passes):
        _Clock.current += timedelta(minutes=1)
        _tick(c, fake, room, vwc, _Clock.current)


def test_a_press_after_a_suspect_ramp_leaves_it_and_the_next_ramp_finds_the_peak(monkeypatch, capsys):
    c, fake, room = _rig()
    monkeypatch.setattr(c, "_who_changed", lambda entity, value, since: "Sam")
    _stale(room)
    vwc, now = _flat_ramp(c, fake, room)  # climbs to 33.8 and stops taking water: far under 88.5
    room.state[1]["phase"] = "P2"  # the engine ended the ramp
    _tick(c, fake, room, vwc, now + timedelta(minutes=1))
    assert room.state[1]["learn"]["outcome"] == "suspect" and len(_alerts(fake)) == 1

    _Clock.current = now + timedelta(minutes=30)
    _press(fake, ago_s=20)
    _tick(c, fake, room, vwc, _Clock.current)
    learn = room.state[1]["learn"]
    assert (learn["peak"], learn["outcome"], learn["ramp"]) == (None, "pending", [])  # not judged again
    assert learn["gain"] == 0.6  # how much a shot lifts it stays
    assert _dismissed(fake)  # CS-404 goes with what it judged by
    assert fake.sets[STATUS][0] != "frozen" and fake.sets[STATUS][1]["relearning"] is True
    assert TARGET not in _writes(fake)  # the rest of the day keeps its targets
    assert ("Sam asked Auto setpoints to relearn this zone's peak, and it forgot 88.5%. The next ramp runs "
            "until the substrate stops taking water and stays that way for two more shots, and that is its "
            "new peak") in capsys.readouterr().out

    _next_morning(c, fake, room, 31.0, passes=10)  # 40 to 100, 6 points a pass
    assert (_writes(fake)[TARGET], _writes(fake)[CAPACITY]) == (100.0, 100.0)
    vwc, _ = _flat_ramp(c, fake, room, start=31.0)  # stops taking water at 34.8
    assert (learn["outcome"], learn["peak"]) == ("pending", None)  # not until that has held
    vwc, _ = _flat_ramp(c, fake, room, rises=(0.1, 0.0), start=vwc)  # two more ramp shots, and it holds
    assert (learn["outcome"], learn["peak"]) == ("plateau", 34.9)
    _hand_over(c, fake, room, vwc, passes=11)
    assert _writes(fake)[TARGET] == 34.8  # met, so the engine hands over to P2
    assert fake.sets[STATUS][1]["relearning"] is False


def test_a_press_mid_ramp_hands_over_to_p2_once_the_zone_has_held_where_it_stopped_taking_water(monkeypatch):
    c, fake, room = _rig()
    monkeypatch.setattr(c, "_who_changed", lambda entity, value, since: None)
    _stale(room)
    vwc, now = _flat_ramp(c, fake, room)  # flat shots far under 88.5: not believed, the ramp goes on
    assert room.state[1]["learn"]["outcome"] == "pending" and TARGET not in _writes(fake)
    _Clock.current = now + timedelta(minutes=2)
    _press(fake)
    _tick(c, fake, room, vwc, _Clock.current)
    assert room.state[1]["learn"]["outcome"] == "pending"  # forgotten, and not held yet
    vwc, _ = _flat_ramp(c, fake, room, rises=(0.1, 0.0), start=vwc)  # two more ramp shots, and it holds
    assert (room.state[1]["learn"]["outcome"], room.state[1]["learn"]["peak"]) == ("plateau", round(vwc, 1))
    _hand_over(c, fake, room, vwc, passes=4)  # big moves go 6 points a pass
    assert _writes(fake)[TARGET] == round(vwc - 0.1, 1)  # met, so the engine hands over to P2


MORNING_9_DEC = {  # its targets on the morning of 9 Dec 2026
    "number.crop_steering_zone_1_p1_target_vwc": ("82.8", {}),
    "number.crop_steering_zone_1_field_capacity": ("84.8", {}),
    "number.crop_steering_zone_1_p2_vwc_threshold": ("53", {}),
    "number.crop_steering_zone_1_p3_emergency_vwc_threshold": ("50", {}),
    "number.crop_steering_zone_1_p2_shot_size": ("2.5", {}),
}


def test_a_press_as_the_ramp_ends_leaves_it_and_the_next_ramp_runs_past_the_old_target(monkeypatch, capsys):
    """A grow, 9 Dec 2026: pressed as the ramp ended at 87.3%, it judged that ramp again and learned
    65.5%, from the shots that had settled, and the Peak target went down to 66.5% with it. That ramp
    is now left alone, and the next one finds the peak with no target in its way."""
    c, fake, room = _rig(numbers=MORNING_9_DEC)
    monkeypatch.setattr(c, "_who_changed", lambda entity, value, since: None)
    _stale(room, peak=81.8)
    _, now = _flat_ramp(c, fake, room, rises=(0.0, 1.0, 2.0, 3.5), start=59.0)  # settled 59, 60, 62, 65.5
    c._advance_shot_counters(room, 1, 4.0)  # the last ramp shot, from 65.5%
    _Clock.current = now + timedelta(minutes=14)
    room.state[1]["phase"] = "P2"  # 87.3% met the 82.8% target, so the engine ended the ramp
    _press(fake, ago_s=60)
    for minute in range(14, 40):
        _Clock.current = now + timedelta(minutes=minute)
        _tick(c, fake, room, 87.3 if minute == 14 else 86.7, _Clock.current)
    learn = room.state[1]["learn"]
    assert (learn["peak"], learn["outcome"], learn["ramp"]) == (None, "pending", [])
    assert TARGET not in _writes(fake)  # neither down to 66.5% nor lifted in P2
    assert "Someone asked Auto setpoints to relearn this zone's peak, and it forgot 81.8%. The next ramp" in (
        capsys.readouterr().out)

    _next_morning(c, fake, room, 56.0, passes=3)  # 82.8 to 100, 6 points a pass
    assert (_writes(fake)[TARGET], _writes(fake)[CAPACITY]) == (100.0, 100.0)
    # Past 82.8% to 87.3%, where it stops taking water, then two more ramp shots in which that holds.
    vwc, _ = _flat_ramp(c, fake, room, rises=(2.0, 2.0, 4.0, 23.0, 0.2, 0.1, 0.1, 0.0), start=56.0)
    assert (learn["outcome"], learn["peak"]) == ("plateau", 87.4)
    _hand_over(c, fake, room, vwc, passes=3)
    assert _writes(fake)[TARGET] == 87.3


def test_each_press_is_dealt_with_once_and_a_restart_does_not_take_it_for_new(monkeypatch, capsys, tmp_path):
    c, fake, room = _rig()
    monkeypatch.setattr(c, "_who_changed", lambda entity, value, since: None)
    c._state_path = str(tmp_path / "state.json")
    _stale(room)
    _press(fake)
    _tick(c, fake, room, 30.0, _Clock.current)
    assert room.state[1]["learn"]["peak"] is None
    room.state[1]["learn"]["peak"] = 31.0  # learned again since
    _tick(c, fake, room, 30.0, _Clock.current + timedelta(minutes=1))
    assert room.state[1]["learn"]["peak"] == 31.0
    c._save_state()
    c._load_state()  # what a restarted controller reads back
    _tick(c, fake, room, 30.0, _Clock.current + timedelta(minutes=2))
    assert room.state[1]["learn"]["peak"] == 31.0
    assert capsys.readouterr().out.count("asked Auto setpoints to relearn") == 1


def test_a_press_first_seen_more_than_half_an_hour_late_is_noted_not_acted_on(monkeypatch, capsys):
    c, fake, room = _rig()
    monkeypatch.setattr(c, "_who_changed", lambda entity, value, since: None)
    _stale(room)
    _press(fake, ago_s=controller.RELEARN_REQUEST_S + 60)
    _tick(c, fake, room, 30.0, _Clock.current)
    assert room.state[1]["learn"]["peak"] == 88.5
    assert "was not acted on: too long ago" in capsys.readouterr().out


def test_a_button_never_pressed_or_missing_does_nothing(monkeypatch):
    c, fake, room = _rig()
    monkeypatch.setattr(c, "_who_changed", lambda *_: (_ for _ in ()).throw(AssertionError("asked")))
    _stale(room)
    _tick(c, fake, room, 30.0, _Clock.current)  # no button: an integration older than the button
    fake.set_state(BUTTON, "unknown")  # never pressed
    _tick(c, fake, room, 30.0, _Clock.current + timedelta(minutes=1))
    assert room.state[1]["learn"]["peak"] == 88.5 and room.state[1]["learn"]["relearned"] is None


def _learned():
    return {**au.fresh(), "peak": 88.5, "hold_days": 2, "prev_peak": 87.0, "prev_hold": 1, "gain": 0.6,
            "day_rate": 1.2, "night_rate": 0.8, "day_n": 3, "night_n": 3, "outcome": "suspect",
            "stalled_at": 81.2, "ramp": [{"pct": 3.0, "rise": 0.0, "settled": 81.2, "flat": True}],
            "pending": {"t": 1.0, "pre": 81.2, "pct": 3.0, "ramp": True},
            "relearned": "2026-12-09T20:58:00+00:00"}


def test_relearning_forgets_the_peak_and_its_hold_and_keeps_the_rest():
    learn = _learned()
    au.relearn(learn, "P1")
    assert (learn["peak"], learn["hold_days"], learn["prev_peak"], learn["outcome"], learn["stalled_at"]) == (
        None, 0, None, "pending", None)
    assert (learn["gain"], learn["day_rate"], learn["night_rate"], learn["day_n"]) == (0.6, 1.2, 0.8, 3)
    assert learn["ramp"] and learn["pending"]  # the ramp going now finds the new peak
    assert au.frozen_reason(learn) is None and au.seeking(learn)


def test_a_ramp_already_over_is_not_judged_again():
    for phase in ("P2", "P3"):
        learn = _learned()
        au.relearn(learn, phase)
        assert (learn["ramp"], learn["pending"]) == ([], None)
        assert au.ramp_outcome(learn, phase, 81.0) == "pending" and learn["peak"] is None


def test_a_relearning_zones_targets_are_out_of_its_ramps_way_until_it_gives_a_peak():
    learn = _learned()
    au.relearn(learn, "P2")
    current = {"p1_target_vwc": 67.4, "field_capacity": 69.4, "p2_vwc_threshold": 61.2,
               "p3_emergency_vwc_threshold": 50.0, "p2_shot_size": 2.5}
    assert au.wanted(learn, current, 60.0, "P2", None) == {}  # the rest of the day keeps its targets
    for phase in ("P0", "P1"):  # the next ramp, from lights-on
        assert au.wanted(learn, current, 56.0, phase, None) == {
            "p1_target_vwc": au.SEEK_PCT, "field_capacity": au.SEEK_PCT}
    assert au.status(learn, True)[1]["relearning"] is True
    learn["peak"] = 87.3  # the ramp gave it
    assert not au.seeking(learn) and au.status(learn, True)[1]["relearning"] is False


def test_a_zone_that_was_never_pressed_keeps_its_first_ramp_to_the_operators_targets():
    learn = au.fresh()  # no peak learned yet, and no press
    assert not au.seeking(learn)
    assert au.p1_target(learn, 30.0, "P0") is None and au.p1_target(learn, 30.0, "P1") is None


def test_the_press_dealt_with_is_kept_and_an_older_record_loads_without_one():
    assert au.restore({**au.fresh(), "relearned": "2026-11-20T09:31:00+00:00"})["relearned"] == "2026-11-20T09:31:00+00:00"
    older = {k: v for k, v in au.fresh().items() if k != "relearned"}
    assert au.restore(older)["relearned"] is None
    assert au.restore({**au.fresh(), "relearned": 7})["relearned"] is None


T0, MIN = 1_800_000_000.0, 60.0
# Another grow on 12 Dec 2026, the morning that relearned its peak. The room's reading (the lower of its two
# probes) right before each ramp shot, from 49.2% at lights-on, and each shot's size. Its probes had
# not seen the water for the first ten, which crept up about half a point a shot. The tenth reading is
# the 51.2% the probe sent in that second (the controller read 50.8%). Then the water reached them,
# and from the twelfth the room's reading was its second zone's, full at about 84.5%. The last two are the two
# more ramp shots a relearn now takes.
CREEP_START = 49.2
CREEP_PRE = [47.0, 46.5, 46.6, 47.5, 48.0, 48.4, 48.9, 49.4, 50.1, 51.2, 64.7, 81.3, 83.8, 84.4, 84.4, 84.6]
CREEP_PCT = [3.0, 3.2, 3.5, 3.8, 4.0, 4.2, 4.5, 4.8, 5.0, 5.2, 5.5, 5.8, 6.0, 6.2, 6.5, 6.8]


def _creep(learn, shots):
    """The grow's ramp shots `shots` (indexes into CREEP_PRE), 14 minutes apart, each settling the one before."""
    if learn["day"] is None:
        learn.update(gain=1.5, relearned="2026-12-11T05:34:16+00:00")
        au.new_day(learn, "2026-12-12", CREEP_START)
    for k in shots:
        au.shot(learn, "P1", CREEP_PCT[k], CREEP_PRE[k], T0 + k * 14 * MIN)
    return T0 + max(shots) * 14 * MIN


def test_a_relearn_does_not_take_a_probe_still_creeping_up_for_a_full_substrate():
    # Its first ten shots climbed 2 points from lights-on, each lifting it far less than a shot should,
    # which is a plateau for a zone that has a peak to check it against.
    learn = au.fresh()
    _creep(learn, range(10))
    assert au.ramp_outcome(learn, "P1") == "pending" and au.p1_target(learn, 51.2, "P1") == au.SEEK_PCT
    _creep(learn, range(10, 14))  # the water reaches the probes, and the room's reading stops at 84.4%
    assert au.ramp_outcome(learn, "P1") == "pending"  # it has only just stopped rising
    _creep(learn, range(14, 16))  # two more ramp shots, and it holds
    assert (au.ramp_outcome(learn, "P1"), learn["peak"], learn["hold_days"]) == ("plateau", 84.6, au.HOLD_DAYS)
    assert au.p1_target(learn, 84.6, "P1") == 84.5 and not au.seeking(learn)  # met, so P1 hands over


def test_a_relearns_plateau_that_rises_again_within_two_shots_was_not_its_top():
    learn = {**au.fresh(), "gain": 1.5, "relearned": "2026-12-11T05:34:16+00:00"}
    au.new_day(learn, "2026-12-12", 60.0)
    outcomes = []
    for k, vwc in enumerate([60.0, 63.0, 66.0, 66.1, 66.2, 69.0, 72.0, 72.1, 72.2, 72.2, 72.3]):
        au.shot(learn, "P1", 4.0, vwc, T0 + k * 14 * MIN)
        outcomes.append(au.ramp_outcome(learn, "P1"))
    assert outcomes[:-1] == ["pending"] * 10  # flat at 66% for two shots, then on up to 72%
    assert (outcomes[-1], learn["peak"]) == ("plateau", 72.3)


def test_a_relearning_ramp_that_runs_out_of_shots_before_its_plateau_holds_learns_nothing():
    learn = au.fresh()
    last = _creep(learn, range(10))  # the creep, and the engine ends the ramp at its last shot
    au.tick(learn, 51.4, "P2", last + au.SETTLE_MIN * MIN, True, 0.0, au.SETTLE_MIN)  # it settles
    assert au.ramp_outcome(learn, "P2", 51.4, met=False) == "suspect"
    assert learn["peak"] is None and au.seeking(learn) and au.unheld(learn)
    assert au.frozen_reason(learn) == (
        "the ramp relearning its peak ended at 51.4% before the moisture held for 2 more ramp shots, so it "
        "learned no peak, and the next ramp tries again")
    assert au.p1_target(learn, 51.4, "P2") is None  # the rest of the day keeps its targets
    au.new_day(learn, "2026-12-13", 47.0)
    assert au.frozen_reason(learn) is None and au.p1_target(learn, 47.0, "P0") == au.SEEK_PCT  # it relearns


def test_a_relearning_ramp_that_met_the_target_it_ran_to_learns_where_it_got_to():
    # With Auto setpoints off it keeps to the Peak target as set, and a reading of 100% meets SEEK_PCT.
    learn = au.fresh()
    last = _creep(learn, range(12))  # still climbing at 81.3% when the 82% target is met
    au.tick(learn, 82.3, "P2", last + au.SETTLE_MIN * MIN, True, 0.0, au.SETTLE_MIN)
    assert (au.ramp_outcome(learn, "P2", 82.3, met=True), learn["peak"]) == ("reached", 82.3)
    assert au.p1_target(learn, 82.3, "P2") == 83.3  # tomorrow aims a point higher


def test_a_relearning_ramp_whose_shots_never_lift_the_moisture_is_still_a_delivery_problem():
    learn = {**au.fresh(), "relearned": "2026-12-11T05:34:16+00:00"}
    au.new_day(learn, "2026-12-12", 50.0)
    for k, vwc in enumerate([50.0, 50.1, 50.0, 50.2]):
        au.shot(learn, "P1", 4.0, vwc, T0 + k * 14 * MIN)
    au.tick(learn, 50.1, "P2", T0 + (3 * 14 + au.SETTLE_MIN) * MIN, True, 0.0, au.SETTLE_MIN)
    assert au.ramp_outcome(learn, "P2", 50.1) == "suspect" and not au.unheld(learn)
    assert "not reaching" in au.frozen_reason(learn)


def test_a_relearning_ramp_may_fire_two_shots_more_than_maximum_p1_shots():
    c, fake, room = _rig()
    fake.set_state("number.crop_steering_zone_1_p1_maximum_shots", "15")
    st = room.state[1]
    st["learn"] = {**au.fresh(), "relearned": "2026-12-11T05:34:16+00:00"}
    for phase, most in (("P0", 17), ("P1", 17), ("P2", 15), ("P3", 15)):
        st["phase"] = phase
        assert c._params(room, 1).p1_max_shots == most, phase
    st["phase"], st["learn"]["peak"] = "P1", 84.6  # the ramp gave it
    assert c._params(room, 1).p1_max_shots == 15
    st["learn"] = {**au.fresh()}  # a zone that was never pressed
    assert c._params(room, 1).p1_max_shots == 15


def _relearning_ramp(c, fake, room, rises):
    """A press before lights-on's ramp, then that ramp's shots through the real hooks."""
    room.state[1]["phase"] = "P0"
    _press(fake)
    _tick(c, fake, room, 30.0, _Clock.current)
    assert au.seeking(room.state[1]["learn"])
    return _flat_ramp(c, fake, room, rises=rises)


def test_a_relearn_whose_ramp_ends_before_its_plateau_holds_says_so_and_relearns_next_morning(monkeypatch):
    c, fake, room = _rig()
    monkeypatch.setattr(c, "_who_changed", lambda entity, value, since: None)
    _stale(room)
    vwc, now = _relearning_ramp(c, fake, room, rises=(1.8, 1.8, 0.1, 0.1))  # stops at 33.8, out of shots
    room.state[1]["phase"] = "P2"  # the engine ended the ramp, short of its target
    _tick(c, fake, room, vwc, now + timedelta(minutes=1))
    learn = room.state[1]["learn"]
    assert (learn["outcome"], learn["peak"], round(learn["stalled_at"], 1)) == ("suspect", None, 33.8)
    alert = _alerts(fake)[-1]
    assert "no new peak from this morning's ramp" in alert["title"] and "CS-404" in alert["title"]
    assert alert["message"].startswith(
        "This morning's ramp, relearning the zone's peak, ended at 33.8% before the moisture had held still "
        "for 2 more ramp shots. A probe the water hasn't reached yet reads that way, so it learned no peak.")
    assert fake.sets[STATUS][1]["relearning"] is True
    _next_morning(c, fake, room, 31.0, passes=1)
    assert _writes(fake)[TARGET] >= 46.0  # back on its way up to 100%, for the next ramp


def test_with_auto_setpoints_off_a_relearning_ramp_that_meets_the_peak_target_as_set_learns_it(monkeypatch):
    c, fake, room = _rig(auto="off")
    monkeypatch.setattr(c, "_who_changed", lambda entity, value, since: None)
    _stale(room)
    vwc, now = _relearning_ramp(c, fake, room, rises=(3.0, 3.0, 2.5, 2.0))  # 30% to 40.5%, its 40% met
    room.state[1].update(phase="P2", p1_at_peak=True)  # the engine ended the ramp at its target
    _tick(c, fake, room, vwc, now + timedelta(minutes=1))
    learn = room.state[1]["learn"]
    assert (learn["outcome"], learn["peak"]) == ("reached", 40.5) and _writes(fake) == {}


def test_a_relearning_ramps_shots_go_in_at_the_size_set():
    c, fake, room = _rig()
    st = room.state[1]
    st["learn"] = {**au.fresh(), "relearned": "2026-12-11T05:34:16+00:00"}
    for phase, relearning in (("P0", True), ("P1", True), ("P2", False), ("P3", False)):
        st["phase"] = phase
        assert c._params(room, 1).relearning is relearning, phase
    st["phase"], st["learn"]["peak"] = "P1", 84.6  # the ramp gave it, so its next shots are EC sized again
    assert c._params(room, 1).relearning is False
