"""Auto setpoints: learn a zone from its own shots, fail P1 over to P2 when the substrate stops taking
water, carry the achieved peak forward as the P1 target, and keep probing upward for a higher one.

Numbers mirror a grow's zone as measured 2026-09-19: the probe saturates near 36 %, a 3 % shot lifts about
1.8 points, and the live P1 target of 40 % is something that probe has never read.
"""
import json

import pytest

import auto_setpoints as au

T0 = 1_800_000_000.0
MIN = 60.0


def _quiet_days(learn, day_rate=0.72, night_rate=0.37, days=au.MIN_RATE_DAYS):
    """Whole photoperiods and nights of quiet dryback readings; a day's MEAN is folded in at the next lights-on."""
    for d in range(days):
        for k in range(au.MIN_RATE_SAMPLES):
            au.tick(learn, 35.0, "P2", T0 + (d + 1) * 86400 + k * MIN, True, day_rate, 45)
            au.tick(learn, 33.0, "P3", T0 + (d + 1) * 86400 + 50000 + k * MIN, False, night_rate, 300)
        au.new_day(learn, f"quiet-{learn['day_n']}", 31.0)  # day_n moves on each fold, so every label is a new day


def _ramp(learn, rises, start=30.0, pct=3.0, phase="P1", t=T0, spike=0.0):
    """Fire shots and let each settle. `rises` are the SETTLED gains; `spike` is a transient on top."""
    vwc = start
    au.new_day(learn, "2026-09-20", start)
    for k, rise in enumerate(rises):
        ts = t + k * 20 * MIN
        au.shot(learn, phase if k else "P0", pct, vwc, ts)
        au.tick(learn, vwc + rise + spike, "P1", ts + 3 * MIN, True, 0.0, 3)  # the spike, before settling
        vwc += rise
        au.tick(learn, vwc, "P1", ts + au.SETTLE_MIN * MIN, True, 0.0, au.SETTLE_MIN)
    return vwc


# ------------------------------------------------------------------ the behaviour the owner asked for
def test_two_flat_shots_fail_p1_over_to_p2_and_the_peak_becomes_the_target():
    learn = au.fresh()
    _ramp(learn, [1.8, 1.8, 1.7, 0.2, 0.1])  # 30 -> 35.3, then the substrate stops taking water
    assert au.ramp_outcome(learn, "P1") == "plateau"
    assert learn["peak"] == 35.6  # the highest SETTLED reading of the ramp
    # right now: a target the zone has already met, so the engine's own rule graduates P1 -> P2
    assert au.p1_target(learn, vwc=35.5, phase="P1") == 35.4
    # and from P2 on, the achieved peak IS the P1 target going forward
    assert au.p1_target(learn, vwc=35.0, phase="P2") == 35.6


def test_a_clean_ramp_means_tomorrow_aims_higher():
    learn = au.fresh()
    _ramp(learn, [1.8, 1.8, 1.8])  # still responding normally when the target was met
    assert au.ramp_outcome(learn, "P2") == "reached"  # the engine graduated it
    assert learn["peak"] == 35.4 and learn["hold_days"] == 0
    assert au.p1_target(learn, vwc=35.0, phase="P2") == 36.4  # always try to get the max up


def test_after_a_plateau_it_holds_the_peak_for_a_few_days_then_probes_again():
    learn = au.fresh()
    _ramp(learn, [1.8, 1.8, 0.1, 0.1])
    au.ramp_outcome(learn, "P1")
    held = learn["peak"]
    for day in range(1, au.HOLD_DAYS + 1):
        assert au.p1_target(learn, vwc=30.0, phase="P0") == held  # no point burning shots into runoff daily
        au.new_day(learn, f"2026-09-{20 + day}", 30.0)
    assert au.p1_target(learn, vwc=30.0, phase="P0") == held + au.PROBE_STEP_PTS


def test_while_the_ramp_is_still_climbing_the_target_is_left_alone():
    learn = au.fresh()
    _ramp(learn, [1.8, 1.7])
    assert au.ramp_outcome(learn, "P1") == "pending"
    assert au.p1_target(learn, vwc=33.5, phase="P1") is None


# ------------------------------------------------------------------ never learn a false ceiling
def test_shots_that_never_lifted_vwc_are_a_delivery_problem_not_saturation():
    learn = au.fresh()
    _ramp(learn, [0.1, 0.0, 0.1], start=24.0)  # flat from the first shot: water is not reaching the probe
    assert au.ramp_outcome(learn, "P1") == "pending"  # while the ramp goes on, the water may be on its way
    assert au.ramp_outcome(learn, "P2", vwc=24.2) == "suspect"  # the engine ended it, and it never climbed
    assert learn["peak"] is None and au.p1_target(learn, vwc=24.2, phase="P2") is None
    assert "not reaching" in au.frozen_reason(learn)


def _ramp_9_dec(learn, peak=None):
    """A grow, 9 Dec 2026: five ramp shots, each settling the one before it, then the engine ends the ramp
    at 87.3%, 14 minutes after the last shot, which lifted the zone from 65.5%. Returns its time."""
    learn["peak"] = peak
    au.new_day(learn, "2026-12-09", 61.5)
    for k, vwc in enumerate([59.0, 59.0, 60.0, 62.0, 65.5]):  # the reading right before each shot
        au.shot(learn, "P1", 3.0 + k * 0.25, vwc, T0 + k * 13 * MIN)
    last = T0 + 4 * 13 * MIN
    au.tick(learn, 87.3, "P2", last + 14 * MIN, True, 0.0, 14)
    return last


def test_with_no_peak_to_keep_a_ramp_is_judged_once_its_last_shot_has_settled():
    # A Relearn Peak as the grow's ramp ended left no peak to keep, and judged at once, the ramp's highest
    # settled reading was 65.5%, from before its last shot. The Peak target went down to 66.5%.
    learn = au.fresh()
    last = _ramp_9_dec(learn)
    assert au.ramp_outcome(learn, "P2", 87.3) == "pending" and learn["peak"] is None
    assert au.p1_target(learn, vwc=87.3, phase="P2") is None  # nothing moves while it waits
    au.tick(learn, 86.7, "P2", last + au.SETTLE_MIN * MIN, True, 0.0, au.SETTLE_MIN)  # it settles
    assert au.ramp_outcome(learn, "P2", 86.7) == "reached"
    assert learn["peak"] == 86.7 and au.p1_target(learn, vwc=86.7, phase="P2") == 87.7


def test_a_zone_with_a_peak_to_keep_is_judged_once_its_last_shot_has_settled():
    learn = au.fresh()
    last = _ramp_9_dec(learn, peak=81.8)
    assert au.ramp_outcome(learn, "P2", 87.3) == "pending" and learn["peak"] == 81.8
    au.tick(learn, 86.7, "P2", last + au.SETTLE_MIN * MIN, True, 0.0, au.SETTLE_MIN)  # it settles
    assert au.ramp_outcome(learn, "P2", 86.7) == "reached"
    assert learn["peak"] == 86.7  # it holds more than its peak, so the peak goes up
    # A last shot that settles under a peak the zone has held never lowers it.
    learn = au.fresh()
    last = _ramp_9_dec(learn, peak=88.0)
    au.tick(learn, 86.7, "P2", last + au.SETTLE_MIN * MIN, True, 0.0, au.SETTLE_MIN)
    assert (au.ramp_outcome(learn, "P2", 86.7), learn["peak"]) == ("reached", 88.0)


# A grow on 12 Dec 2026, one peak for three zones. The room's reading right before each ramp shot, and each
# shot's size. The engine ended the ramp at its 80% target 12 minutes after the last shot, which settled
# at 80.9% (the room's reading 20 minutes after it).
MET_PRE = [60.0, 62.2, 65.1, 66.0, 67.6, 69.2, 75.1]
MET_PCT = [3.0, 3.2, 3.5, 3.8, 4.0, 4.2, 4.5]


def test_a_ramp_that_meets_its_target_raises_the_peak_to_where_its_last_shot_settles():
    # Judged as the ramp ended, on the shots before its last (75.1% at most), the grow kept the 78.9% it had,
    # and its next ramp aimed at 79.9% again. The relearn the next morning found 84.2%.
    learn = dict(au.fresh(), peak=78.9)
    au.new_day(learn, "2026-12-12", 60.2)
    for k, (vwc, pct) in enumerate(zip(MET_PRE, MET_PCT)):
        au.shot(learn, "P1", pct, vwc, T0 + k * 12 * MIN)
    last = T0 + (len(MET_PRE) - 1) * 12 * MIN
    au.tick(learn, 80.0, "P2", last + 12 * MIN, True, 0.0, 12)  # the engine ends the ramp at its target
    assert au.ramp_outcome(learn, "P2", 80.0) == "pending" and learn["peak"] == 78.9
    au.tick(learn, 80.9, "P2", last + au.SETTLE_MIN * MIN, True, 0.0, au.SETTLE_MIN)
    assert (au.ramp_outcome(learn, "P2", 80.9), learn["peak"]) == ("reached", 80.9)
    assert au.p1_target(learn, 80.9, "P2") == 81.9  # and the next ramp aims a point over it


def test_a_plateau_far_below_the_known_peak_is_not_believed():
    learn = au.fresh()
    learn["peak"] = 36.0
    _ramp(learn, [1.8, 1.6, 0.1, 0.1], start=27.0)  # stalls at 30.6, five points under what it held last week
    assert au.ramp_outcome(learn, "P1") == "pending"  # not full: the ramp goes on
    assert learn["peak"] == 36.0
    # The engine ends the ramp there (its shot limit): water is not getting where it should.
    assert au.ramp_outcome(learn, "P2", vwc=30.6) == "suspect"
    assert learn["peak"] == 36.0
    assert au.frozen_reason(learn).startswith(
        "the ramp ended at 30.6%, 5.4 points under the peak this zone has held (36.0%)"
    )


def test_a_ramp_that_reads_late_or_sits_flat_and_then_reaches_its_target_is_not_suspect():
    # A grow, 24 October 2026: the THC-S read the first ramp shots 34 minutes late, so they settled flat, then
    # the ramp climbed, sat at 77.7 for two shots and reached its target. Judged mid-ramp, it raised CS-404,
    # as on 19 and 20 October: three mornings that all went on to reach the target.
    learn = au.fresh()
    learn["peak"] = 84.6
    au.new_day(learn, "2026-10-24", 62.4)
    pre = [62.4, 62.2, 62.2, 65.3, 77.0, 77.7, 77.7, 79.7]  # the reading right before each ramp shot
    for k, vwc in enumerate(pre):
        au.shot(learn, "P1", 3.0, vwc, T0 + k * 14 * MIN)  # each settles the one before it
        assert au.ramp_outcome(learn, "P1", vwc) == "pending", k
    # The climb after the two late shots teaches one sample once it ends, at the second 77.7%, 15.3
    # points for 15% of the substrate. Until then the zone has no gain, so 77.7%'s 0.7 point counts.
    assert [r["flat"] for r in learn["ramp"]] == [True, True, False, False, False, True, False]
    assert 0.9 < learn["gain"] < 0.95  # 1.02 from the climb, then 0.67 from the last shot
    assert au.ramp_outcome(learn, "P2", 84.8) == "pending"  # the engine ended it at its target
    last = T0 + (len(pre) - 1) * 14 * MIN
    au.tick(learn, 84.8, "P2", last + au.SETTLE_MIN * MIN, True, 0.0, au.SETTLE_MIN)  # settled there
    assert au.ramp_outcome(learn, "P2", 84.8) == "reached"
    assert au.frozen_reason(learn) is None and learn["peak"] == 84.8


# Another grow on 12 Dec 2026. The room's reading right before each ramp shot, and each shot's size. Nine shots
# that each lifted it about half a point, then the water reached its probes, and the climb ended at 84%.
CREEP_PRE = [47.0, 46.5, 46.6, 47.5, 48.0, 48.4, 48.9, 49.4, 50.1, 50.8, 64.7, 81.3, 83.8, 84.4]
CREEP_PCT = [3.0, 3.2, 3.5, 3.8, 4.0, 4.2, 4.5, 4.8, 5.0, 5.2, 5.5, 5.8, 6.0, 6.2]


def _creep_ramp(learn, shots, gain=1.5):
    if learn["day"] is None:
        learn["gain"] = gain
        au.new_day(learn, "2026-12-12", 49.2)
    for k in shots:
        au.shot(learn, "P1", CREEP_PCT[k], CREEP_PRE[k], T0 + k * 14 * MIN)


def test_a_climb_after_a_creep_teaches_one_gain_sample_over_all_their_water():
    learn = au.fresh()
    _creep_ramp(learn, range(12))  # the creep, then 64.7% and 81.3%, still climbing
    assert learn["gain"] == 1.5  # nothing taught yet, not 13.9 points from one 5.2% shot
    assert [r.get("climb", False) for r in learn["ramp"]][-2:] == [True, True]
    _creep_ramp(learn, range(12, 13))  # 83.8%, 2.5 points for a 5.8% shot, weak for a gain of 1.5
    # So the climb ended at 81.3%. From 47% before the creep, 34.3 points for 46.7% of the substrate,
    # 0.73 a 1% shot, and the gain moves from 1.5 toward it.
    assert learn["gain"] == round(1.5 + au.ALPHA * (34.3 / 46.7 - 1.5), 3)


def test_a_climb_still_going_as_the_ramp_ends_teaches_once_at_its_end():
    learn = au.fresh()
    learn["peak"] = 84.0
    _creep_ramp(learn, range(11))  # the creep, then 64.7%, and the engine ends the ramp at its shots
    au.tick(learn, 81.3, "P2", T0 + (10 * 14 + au.SETTLE_MIN) * MIN, True, 0.0, au.SETTLE_MIN)
    assert learn["gain"] == 1.5
    assert au.ramp_outcome(learn, "P2", 81.3) == "reached"
    # 34.3 points for 46.7%, from 47% before the creep to 81.3% at the end.
    assert learn["gain"] == round(1.5 + au.ALPHA * (34.3 / 46.7 - 1.5), 3)


def test_a_climbs_marks_survive_a_restart_and_an_older_record_loads_without_them():
    learn = au.fresh()
    _creep_ramp(learn, range(12))  # mid-climb, so its shots are marked to teach together
    again = au.restore(json.loads(json.dumps(learn)))
    assert again["ramp"] == learn["ramp"] and any(r.get("climb") for r in again["ramp"])
    older = json.loads(json.dumps(learn))
    for entry in older["ramp"]:
        entry.pop("climb", None)  # a record from before the marks
    assert au.restore(older)["ramp"] == older["ramp"]


def test_one_slow_first_shot_is_not_a_creep_and_each_shot_still_teaches():
    learn = au.fresh()
    _ramp(learn, [0.1, 1.8, 1.8, 1.7])
    assert not any(r.get("climb") for r in learn["ramp"])
    assert 0.55 < learn["gain"] < 0.65  # the 1.8-point shots, each its own sample


def test_the_spike_right_after_a_shot_is_not_the_peak():
    learn = au.fresh()
    _ramp(learn, [1.8, 1.8, 0.2, 0.1], spike=2.5)  # free water reads high for minutes, then drains
    au.ramp_outcome(learn, "P1")
    assert learn["peak"] == 33.9  # settled, not 36.4


def test_a_shot_is_judged_by_what_it_retained_right_before_the_next_one():
    # Seen on the twin of a grow's zone: eight minutes after a big shot the probe still rides the spike and
    # reads +1.3..+1.8 even at saturation. Shot-to-shot the same ramp reads 1.6, 1.3, 1.5, then 0.5, 0.2.
    learn = au.fresh()
    au.new_day(learn, "d", 31.5)
    pre = [31.5, 33.1, 34.4, 35.9, 36.45, 36.66]  # the reading right before each shot
    for k, (vwc, pct) in enumerate(zip(pre, [3.0, 2.4, 3.0, 3.6, 4.2, 4.8])):
        au.shot(learn, "P1", pct, vwc, T0 + k * 20 * MIN)
        au.tick(learn, vwc + 1.7, "P1", T0 + k * 20 * MIN + 8 * MIN, True, 0.0, 8)  # the spike: must be ignored
    assert [r["rise"] for r in learn["ramp"]] == [1.6, 1.3, 1.5, 0.55, 0.21]
    assert [r["flat"] for r in learn["ramp"]] == [False, False, False, True, True]  # weak vs the ~0.5/% it learned
    assert au.ramp_outcome(learn, "P1") == "plateau" and learn["peak"] == 36.66


# ------------------------------------------------------------------ learning the zone's numbers
def test_gain_and_dryback_rates_are_learned_and_the_model_completes_with_enough_samples():
    learn = au.fresh()
    _ramp(learn, [1.8, 1.8, 1.8])
    assert 0.55 < learn["gain"] < 0.65  # points per 1% shot
    assert au.model(learn) is None  # rates unknown yet
    au.ramp_outcome(learn, "P2")
    _quiet_days(learn, days=1)
    assert au.model(learn) is None  # one day is not a pattern
    _quiet_days(learn, days=1)
    m = au.model(learn)
    assert m is not None and m.knee == learn["peak"]
    assert abs(m.day_rate - 0.72) < 0.05 and abs(m.night_rate - 0.37) < 0.05


def test_plateau_shots_and_fresh_shots_do_not_poison_the_rates_or_the_gain():
    learn = au.fresh()
    _ramp(learn, [1.8, 1.8, 0.1, 0.1])
    assert 0.55 < learn["gain"] < 0.65  # the two flat shots were not averaged in
    au.tick(learn, 35.0, "P2", T0 + 9000, True, 4.0, 5)  # five minutes after a shot: still draining
    assert learn["day_acc"] == [0.0, 0]


def test_p2_top_ups_near_the_ceiling_never_teach_the_gain():
    # On the twin this was a runaway: near-ceiling shots retain little, the gain halved, the P2 band shrank,
    # the threshold crept up hourly and P2 water tripled.
    learn = au.fresh()
    _ramp(learn, [1.8, 1.8, 1.8, 0.1, 0.1])
    au.ramp_outcome(learn, "P1")
    gain = learn["gain"]
    for k in range(12):
        ts = T0 + 40000 + k * 60 * MIN
        au.shot(learn, "P2", 3.0, learn["peak"] - 1.5, ts)  # a maintenance shot fired just under the peak
        au.tick(learn, learn["peak"] - 1.0, "P2", ts + au.SETTLE_MIN * MIN, True, 0.0, au.SETTLE_MIN)
    assert learn["gain"] == gain


def test_learned_state_survives_a_restart():
    learn = au.fresh()
    _ramp(learn, [1.8, 1.8, 0.1, 0.1])
    au.ramp_outcome(learn, "P1")
    assert au.restore(json.loads(json.dumps(learn))) == learn
    assert au.restore({"peak": "garbage", "ramp": 7}) == au.fresh()  # a corrupt file never crashes the engine


# ------------------------------------------------------------------ a zone too steep to believe
STEEP_RATES = dict(day_rate=0.6, night_rate=1.1, day_n=au.MIN_RATE_DAYS, night_n=au.MIN_RATE_DAYS)
STEEP = dict(p1_target_vwc=86.2, field_capacity=88.2, p2_vwc_threshold=84.7, p3_emergency_vwc_threshold=45.0,
             p2_shot_size=3.0)
STEEP_DAY = dict(lights_on_h=7, lights_off_h=20, shots_today=3, dryback_pct=40.0, p0_wait_min=60, p1_shot_pct=5.0,
                 p1_gap_min=13, start_vwc=73.7, generative=True)


def _steep_morning(learn):
    """A grow's ramp on 30 Nov 2026 as the controller drives it: each shot settles the one before it at the
    reading right before it, and the engine ends the ramp at its 86.2% target. Here the last shot then
    settles at that reading too."""
    au.new_day(learn, "2026-11-30", 73.7)
    for k, (vwc, pct) in enumerate([(73.7, 2.5), (85.7, 2.8), (86.0, 3.0)]):
        au.shot(learn, "P1", pct, vwc, T0 + k * 14 * MIN)
    au.tick(learn, 86.2, "P2", T0 + (2 * 14 + au.SETTLE_MIN) * MIN, True, 0.0, au.SETTLE_MIN)
    return au.ramp_outcome(learn, "P2", 86.2)


def test_a_zone_whose_ramp_shots_with_room_all_read_too_steep_is_planned_with_the_most_believed_gain():
    """A grow, 27 Nov to 1 Dec 2026: each morning one 2.5% shot lifted it from about 74% to 86%, 4.8 points
    a 1% shot, and the ramp's later shots started at its 86.2% peak. With no gain it had no day plan:
    its maintenance trigger sat 1.5 points under its peak all day, nothing stopped the maintenance shots
    for the dryback, and its dawn reading was under the trigger, so P0 was skipped every morning."""
    learn = dict(au.fresh(), peak=86.2, hold_days=2, **STEEP_RATES)
    assert _steep_morning(learn) == "short"
    assert learn["ramp"][0]["steep"] == 4.8 and "steep" not in learn["ramp"][1]  # the second had no room
    assert learn["gain"] == au.GAIN_MAX and au.model(learn) is not None
    watering = dict(STEEP_DAY, minutes_since_lights_on=60)
    day = au.wanted(learn, STEEP, vwc=86.2, phase="P2", plan_ctx=watering)
    night = au.wanted(learn, STEEP, vwc=80.0, phase="P3", plan_ctx=dict(STEEP_DAY, minutes_since_lights_on=None))
    assert day["p2_vwc_threshold"] == round(86.2 - au.GAIN_MAX * 3.0, 1) == 77.2  # one maintenance shot's lift
    assert night["p2_vwc_threshold"] == round(86.2 * 0.6 - 2.0, 1) == 49.7  # under the dryback's end: P0 runs
    _recipe, plan = au.day_plan(learn, STEEP, watering)
    assert au.clock(plan.p2_stop_h) == "13:30"  # generative: maintenance may stop from the middle of the day
    # What the zone had before: no plan, and the default band, day and night.
    without = dict(learn, gain=None)
    assert au.day_plan(without, STEEP, watering) is None
    assert au.wanted(without, STEEP, vwc=86.2, phase="P2", plan_ctx=watering)["p2_vwc_threshold"] == 84.7


def test_a_zone_that_has_a_gain_keeps_it_and_a_steep_shot_is_still_not_believed():
    learn = dict(au.fresh(), peak=86.2, hold_days=2, gain=0.6, **STEEP_RATES)
    assert _steep_morning(learn) == "short"
    assert learn["ramp"][0]["steep"] == 4.8 and learn["gain"] == 0.6


def test_a_ramp_that_teaches_a_gain_it_believes_is_not_overruled_by_its_steep_shot():
    # A probe that reads a shot late: the first one it shows carries the water of those before it.
    learn = au.fresh()
    _ramp(learn, [12.0, 1.8, 1.8, 0.1, 0.1], start=60.0)  # 12 points from a 3% shot: 4 a 1% shot
    assert au.ramp_outcome(learn, "P1") == "plateau"
    assert learn["ramp"][0]["steep"] == 4.0
    assert 0.55 < learn["gain"] < 0.65  # the 1.8-point shots taught it, not GAIN_MAX


def test_a_suspect_ramp_teaches_no_gain_however_steep_its_shots():
    learn = dict(au.fresh(), peak=86.2)
    _ramp(learn, [12.0, 0.1, 0.1], start=60.0)  # one steep shot, then flat 14 points under its known peak
    assert au.ramp_outcome(learn, "P2", 72.2) == "suspect"  # delivery or the probe, not the zone
    assert learn["ramp"][0]["steep"] == 4.0 and learn["gain"] is None


# ------------------------------------------------------------------ what gets written
CURRENT = dict(p1_target_vwc=40.0, field_capacity=55.0, p2_vwc_threshold=34.0, p3_emergency_vwc_threshold=22.0, p2_shot_size=3.0)


def test_wanted_keeps_the_vwc_ladder_attainable_and_in_order():
    learn = au.fresh()
    _ramp(learn, [1.8, 1.8, 0.2, 0.1])
    au.ramp_outcome(learn, "P1")
    want = au.wanted(learn, CURRENT, vwc=33.8, phase="P2", plan_ctx=None)
    assert want["p1_target_vwc"] == 33.9
    assert want["field_capacity"] == 40.0  # target + 2, held at the engine's lower bound
    assert want["p2_vwc_threshold"] == round(33.9 - learn["gain"] * 3.0, 1)  # one maintenance shot under the peak
    assert "p3_emergency_vwc_threshold" not in want  # the rescue level is the operator's, never ours
    # A rescue level crowding the trigger stays where it is: the trigger keeps the ladder over it.
    crowded = au.wanted(learn, dict(CURRENT, p3_emergency_vwc_threshold=31.5), vwc=33.8, phase="P2", plan_ctx=None)
    assert "p3_emergency_vwc_threshold" not in crowded
    assert crowded["p2_vwc_threshold"] == 34.5  # 31.5 + 3
    assert "p3_emergency_vwc_threshold" not in au.MANAGED


def test_with_a_complete_model_the_p2_threshold_is_scheduled_through_the_day():
    learn = au.fresh()
    _ramp(learn, [1.8, 1.8, 1.8, 0.1, 0.1])
    au.ramp_outcome(learn, "P1")
    _quiet_days(learn)
    ctx = dict(lights_on_h=10, lights_off_h=22, shots_today=6, dryback_pct=12.0, p0_wait_min=60,
               p1_shot_pct=3.0, p1_gap_min=20, start_vwc=31.0)
    day = au.wanted(learn, CURRENT, vwc=35.0, phase="P2", plan_ctx=dict(ctx, minutes_since_lights_on=300))
    night = au.wanted(learn, CURRENT, vwc=33.0, phase="P3", plan_ctx=dict(ctx, minutes_since_lights_on=None))
    dawn = au.wanted(learn, CURRENT, vwc=31.0, phase="P0", plan_ctx=dict(ctx, minutes_since_lights_on=20, shots_today=0))
    assert day["p2_vwc_threshold"] == round(learn["peak"] - learn["gain"] * 3.0, 1)  # hold the band by day
    assert night["p2_vwc_threshold"] < 31.0 and dawn["p2_vwc_threshold"] == night["p2_vwc_threshold"]
    # held UNDER the zone overnight and through P0: no lights-on watchdog shot, a real P0, a real dryback


def test_the_steering_mode_sets_how_early_the_afternoon_s_maintenance_shots_may_stop():
    """A dryback the nights cannot reach: vegetative keeps its maintenance shots until 3 hours before
    lights-off, generative until the middle of the day, and the plan says what the zone gets instead."""
    learn = au.fresh()
    _ramp(learn, [1.8, 1.8, 1.8, 0.1, 0.1])
    au.ramp_outcome(learn, "P1")
    _quiet_days(learn)
    ctx = dict(lights_on_h=10, lights_off_h=22, shots_today=6, dryback_pct=30.0, p0_wait_min=60,
               p1_shot_pct=3.0, p1_gap_min=20, start_vwc=31.0, minutes_since_lights_on=420)  # 17:00
    # A rescue level well under where 30% ends: only the zone's uptake limits the dryback here.
    current = dict(CURRENT, p3_emergency_vwc_threshold=15.0)
    band = round(learn["peak"] - learn["gain"] * 3.0, 1)
    veg = au.wanted(learn, current, vwc=35.0, phase="P2", plan_ctx=dict(ctx, generative=False))
    gen = au.wanted(learn, current, vwc=35.0, phase="P2", plan_ctx=dict(ctx, generative=True))
    assert veg["p2_vwc_threshold"] == band  # still watering at 17:00
    assert gen["p2_vwc_threshold"] < band  # drying since 16:00
    _recipe, plan = au.day_plan(learn, current, dict(ctx, generative=False))
    assert plan.note.startswith("30% dryback unreachable at this zone's uptake: about ")
    assert plan.note.endswith(", with maintenance shots until 19:00")
    assert au.day_plan(au.fresh(), current, ctx) is None  # nothing planned before the model is complete
    assert au.status(learn, True, plan.note)[1]["dryback_note"] == plan.note
    assert au.status(learn, True)[1]["dryback_note"] is None
    assert au.status(learn, True, plan.note, au.clock(plan.p2_stop_h))[1]["p2_stop"] == "19:00"
    assert au.status(learn, True)[1]["p2_stop"] is None
    assert (au.clock(17.0), au.clock(25.5), au.clock(19.999)) == ("17:00", "01:30", "20:00")


def test_nothing_is_wanted_until_something_has_been_learned():
    assert au.wanted(au.fresh(), CURRENT, vwc=31.0, phase="P0", plan_ctx=None) == {}


def test_status_tells_the_operator_what_it_is_doing():
    learn = au.fresh()
    assert au.status(learn, enabled=False)[0] == "off"
    assert au.status(learn, enabled=True)[0] == "learning"
    _ramp(learn, [0.1, 0.0, 0.1], start=24.0)
    au.ramp_outcome(learn, "P2")  # a ramp that ended without lifting the reading
    state, attrs = au.status(learn, enabled=True)
    assert state == "frozen" and attrs["p1_outcome"] == "suspect" and attrs["learned_peak"] is None


# ------------------------------------------------------------------ the engine's P1 EC gate
def test_a_p1_ec_target_stricter_than_the_p2_target_must_not_hold_a_plateaued_ramp_in_flush():
    # a live grow's zone on 2026-09-19: pore EC 5.2, P1 EC target 4.5 (gate 5.18), P2 EC target 6.0
    assert au.p1_ec_gate(5.2, 4.5, 6.0) == 4.6  # just enough: 4.6 x 1.15 = 5.29
    assert au.p1_ec_gate(5.0, 4.5, 6.0) is None  # already passes
    assert au.p1_ec_gate(7.5, 4.5, 6.0) is None  # genuinely high EC: the engine's flush is what we want
    assert au.p1_ec_gate(None, 4.5, 6.0) is None


# ------------------------------------------------------------------ end to end against the REAL engine
import math  # noqa: E402

import engine_twin as et  # noqa: E402
import setpoint_supervisor as ss  # noqa: E402

LIVE_Z1 = dict(p1_target_vwc=40.0, p2_vwc_threshold=34.0, p2_shot_size=3.0, p1_initial_shot_size=2.0,
               p1_shot_size_increment=0.5, p1_maximum_shots=10, p1_minimum_shots=2, p1_time_between_shots=20,
               dryback_target=10.0, p0_maximum_wait_time=60, ec_target_p0=3.0, ec_target_p1=4.5, ec_target_p2=6.0,
               p3_emergency_vwc_threshold=22.0, p3_emergency_shot_size=2.0, max_daily_volume=200.0,
               field_capacity=55.0, maximum_ec=8.5, watchdog_hours=3.0)


def _auto(learn):
    """The controller's _auto_tick, against the twin: learn every minute, write what is wanted."""
    def hook(ctx):
        ts = ctx["minute"] * 60.0
        au.new_day(learn, f"day{ctx['minute'] // 1440}", ctx["vwc"])
        if ctx["shot"]:
            au.shot(learn, ctx["phase"], ctx["shot"], ctx["vwc"], ts)
        au.tick(learn, ctx["vwc"], ctx["phase"], ts, ctx["lights_on"], ctx["dryback_rate"], ctx["minutes_since_shot"])
        au.ramp_outcome(learn, ctx["phase"])
        sp = ctx["setpoints"]
        current = {k: sp[k] for k in ("p1_target_vwc", "field_capacity", "p2_vwc_threshold",
                                      "p3_emergency_vwc_threshold", "p2_shot_size")}
        out = ss.writes(current, au.wanted(learn, current, ctx["vwc"], ctx["phase"], None))
        if ctx["phase"] == "P1" and learn["outcome"] == "plateau":
            gate = au.p1_ec_gate(ctx["ec"], sp["ec_target_p1"], sp["ec_target_p2"])
            if gate is not None:
                out.append(("ec_target_p1", gate, "p1 ec gate"))
        return out
    return hook


def _days(trace):
    return [trace[d * 1440:(d + 1) * 1440] for d in range(len(trace) // 1440)]


def test_against_the_real_engine_a_plateau_hands_p1_over_to_p2_and_the_peak_carries_forward():
    import curve_tracker as ct
    zone = ct.ZoneModel(knee=36.0, gain=0.6, day_rate=0.72, night_rate=0.37)
    demand = lambda m, day: 0.6 + 0.63 * math.sin(math.pi * m / day)  # noqa: E731
    base, _ = et.run(zone, LIVE_Z1, 31.5, 5.2, 3.0, days=2, demand=demand)
    learn = au.fresh()
    auto, changes = et.run(zone, LIVE_Z1, 31.5, 5.2, 3.0, days=2, supervisor=_auto(learn), every_min=1, demand=demand)

    def ramp(rows):
        return [r["shot"] for r in rows if r["shot"] and r["phase"] in ("P0", "P1")]

    def p2_start(rows):
        return next(r["h"] % 24 for r in rows if r["phase"] == "P2")

    b1, a1, a2 = _days(base)[0], _days(auto)[0], _days(auto)[1]
    assert len(ramp(b1)) >= 7  # today: the engine chases a 40% target this probe cannot read, to max shots
    # handed over when it stopped rising, with fewer ramp shots and no later. Both runs wait out P0 now
    # (only the rescue level skips it), and the base run's last ramp shot ends its P1 only because its
    # free-water spike reads past 40% for a minute, so the two hand over close together.
    assert len(ramp(a1)) < len(ramp(b1)) and p2_start(a1) <= p2_start(b1)
    assert 35.0 <= learn["peak"] <= 37.5  # it found the real ceiling by itself
    assert any(s == "p1_target_vwc" and new < 38.0 for _h, s, _old, new, _w in changes)
    assert abs(a2[300]["p1_target"] - learn["peak"]) < 0.06  # and that peak IS the P1 target the next day
    b2 = _days(base)[1]
    assert sum(ramp(a2)) < sum(ramp(b2)) * 0.5  # the ramp stops where the substrate does: half the ramp water
    assert sum(r["shot"] for r in a2) < sum(r["shot"] for r in b2)  # and the day as a whole uses less
    thresholds = {new for _h, s, _old, new, _w in changes if s == "p2_vwc_threshold"}
    assert len(thresholds) <= 3  # the band is set from a stable gain: no hourly creep


def test_a_dryback_target_under_the_rescue_level_is_planned_only_as_deep_as_the_rescue_lets_it_go():
    """A grow, 5 Oct 2026: a generative zone peaking at 84.8% with a 45% dryback target (hold 46.6%) and a
    50% rescue level. Auto setpoints stopped maintenance shots half-way through the day for the full
    45%, stepped the trigger down to 44.5% and, to keep the ladder, the rescue level down to 41.5%. The
    rescue is the operator's emergency floor: it stays at 50%, the dryback is planned only as deep as
    it lets the zone go (a hold 5 points over it, the trigger 3 over it), and the note says why."""
    # Drying 3 points an hour by day and 2 by night: fast enough for the stop to move.
    learn = dict(au.fresh(), peak=84.8, gain=0.6, day_rate=3.0, night_rate=2.0,
                 day_n=au.MIN_RATE_DAYS, night_n=au.MIN_RATE_DAYS, outcome="reached", hold_days=2)
    current = dict(p1_target_vwc=84.8, field_capacity=86.8, p2_vwc_threshold=79.5,
                   p3_emergency_vwc_threshold=50.0, p2_shot_size=3.0)
    ctx = dict(lights_on_h=7, lights_off_h=20, shots_today=5, dryback_pct=45.0, p0_wait_min=60,
               p1_shot_pct=3.0, p1_gap_min=15, start_vwc=67.0, generative=True)
    recipe, plan = au.day_plan(learn, current, ctx)
    assert recipe.dryback_pct == pytest.approx((1 - 55.0 / 84.8) * 100)  # about 35%: a hold at 55%
    assert plan.note.startswith(
        "45% dryback would end at 46.6%, under the 50% rescue level, which stops it there: about 35% tonight"
    )
    full = au.day_plan(learn, dict(current, p3_emergency_vwc_threshold=40.0), ctx)[1]
    assert plan.p2_stop_h > full.p2_stop_h  # maintenance shots run on later than for the full 45%
    night = au.wanted(learn, current, vwc=69.1, phase="P3", plan_ctx=dict(ctx, minutes_since_lights_on=None))
    assert "p3_emergency_vwc_threshold" not in night
    assert night["p2_vwc_threshold"] == 53.0  # 3 over the rescue level, 2 under the 55% hold
    # The supervisor writes it, the ladder in order, and never the rescue level.
    writes = ss.writes(current, night)
    assert [suffix for suffix, _value, _why in writes] == ["p2_vwc_threshold"]
    # A rescue level well under the target's hold leaves the target alone, and says nothing of it.
    low = au.day_plan(learn, dict(current, p3_emergency_vwc_threshold=40.0), ctx)
    assert low[0].dryback_pct == 45.0 and "rescue" not in low[1].note


def test_the_overnight_threshold_sits_under_where_the_dryback_target_ends_so_p0_still_runs():
    """A grow, 1 Oct 2026: the plan reckoned only about 25% of a 30% dryback reachable and held the
    threshold 2 points under that, 62.2%, from 17:00 through the night. The night dried to the target
    anyway (P3 now holds the zone there), so at lights-on the zone read under the threshold and P0 was
    skipped: "P0 bypass VWC 61<=rewater 63". The threshold now sits 2 points under where 30% ends."""
    from crop_steering_engine import ZoneSnapshot, decide

    import engine_twin as et

    learn = dict(au.fresh(), peak=85.4, gain=0.6, day_rate=2.0, night_rate=1.38,
                 day_n=au.MIN_RATE_DAYS, night_n=au.MIN_RATE_DAYS, outcome="reached", hold_days=2)
    current = dict(p1_target_vwc=85.4, field_capacity=87.4, p2_vwc_threshold=80.1,
                   p3_emergency_vwc_threshold=50.0, p2_shot_size=3.0)
    ctx = dict(lights_on_h=7, lights_off_h=20, shots_today=8, dryback_pct=30.0, p0_wait_min=60,
               p1_shot_pct=3.0, p1_gap_min=15, start_vwc=61.0, generative=False)
    _recipe, plan = au.day_plan(learn, current, ctx)
    assert round(plan.floor - 2.0, 1) == 62.2  # where the threshold used to sit
    assert plan.note.endswith("with maintenance shots until 17:00")
    night = au.wanted(learn, current, vwc=72.2, phase="P3", plan_ctx=dict(ctx, minutes_since_lights_on=None))
    dawn = au.wanted(learn, current, vwc=60.6, phase="P0",
                     plan_ctx=dict(ctx, minutes_since_lights_on=1, shots_today=0))
    assert night["p2_vwc_threshold"] == dawn["p2_vwc_threshold"] == round(85.4 * 0.7 - 2.0, 1) == 57.8
    assert "p3_emergency_vwc_threshold" not in night  # 50 already sits 3 under it

    # The engine at lights-on, the zone held at its 30% dryback from today's 86.5% peak (60.55%).
    def p0_tick(threshold):
        p = et.params_from(dict(LIVE_Z1, p1_target_vwc=85.4, field_capacity=87.4, p2_vwc_threshold=threshold,
                                dryback_target=30.0, p3_emergency_vwc_threshold=50.0, p0_dryback_drop_percent=3.0))
        s = ZoneSnapshot(vwc=60.6, ec=3.0, phase="P0", peak_vwc=60.6, dryback_pct=0.0, dryback_rate=0.5,
                         shot_count=0, phase_minutes=1.0, minutes_since_shot=600.0, daily_vol=0.0, ec_smooth=3.0,
                         lights_on=True, lights_just_on=False, hours_to_lights_on=24.0, hours_to_lights_off=13.0,
                         uptime_min=600.0)
        return decide(s, p)[0]

    # P0 runs whatever the trigger: only the rescue level skips it. Under the old trigger test the 62.2
    # threshold skipped it, which is what moved the threshold under where 30% ends.
    assert p0_tick(62.2) == "P0"
    assert p0_tick(night["p2_vwc_threshold"]) == "P0"  # its 3% additional dryback first



# ------------------------------------------------------------------ a trigger the zone can't stay over
# A grow on 19 Dec 2026, the room's reading (one zone's probe, the other's at 100% and out of it): the ramp's
# last shot settled at 88.8% while the probe drained from 95%, so the peak went to 88.8% and the trigger
# to 85.5%, one 3% shot under it. The probe settled at 84.1% to 85.9% from 10:06, back under the
# trigger within minutes of each shot, and a maintenance shot went in every 6.5 minutes, 34 by 13:56.
# These are its first three, and the reading before each.
STORM_SHOTS = ((10 * 60 + 6, 85.4), (10 * 60 + 19, 85.6), (10 * 60 + 30, 85.6))
STORM_CURRENT = dict(p1_target_vwc=89.8, field_capacity=91.8, p2_vwc_threshold=85.5,
                     p3_emergency_vwc_threshold=48.0, p2_shot_size=3.0)


def _storm():
    """The grow's record at 09:27 on 19 Dec 2026, its ramp judged: a 88.8% peak, 1.096 points a 1% shot."""
    return dict(au.fresh(), peak=88.8, gain=1.096, outcome="short", hold_days=0, day="2026-12-19")


def _top_ups(learn, shots=STORM_SHOTS, pct=3.0):
    """Maintenance shots at (minutes since midnight, the reading before it), each settling at the next."""
    for minute, vwc in shots:
        au.shot(learn, "P2", pct, vwc, T0 + minute * MIN)


def _trigger(learn, current=STORM_CURRENT):
    return au.wanted(learn, current, vwc=85.5, phase="P2", plan_ctx=None)["p2_vwc_threshold"]


def test_maintenance_shots_that_keep_nothing_near_the_peak_put_the_trigger_under_where_the_zone_settles():
    learn = _storm()
    assert _trigger(learn) == 85.5  # the peak less a 3% shot, over every reading the grow gave after 10:06
    _top_ups(learn, STORM_SHOTS[:2])
    assert learn["settles"] is None and _trigger(learn) == 85.5  # one that kept nothing is not enough
    _top_ups(learn, STORM_SHOTS[2:])  # the third settles the second: two in a row kept nothing
    assert learn["settles"] == 85.6
    assert _trigger(learn) == 82.3 == round(85.6 - 1.096 * 3.0, 1)
    assert 82.3 < 84.1  # the grow's lowest reading after 10:30, so no fourth shot that day
    assert au.status(learn, True)[1]["settles"] == 85.6


def test_shots_that_keep_nothing_further_under_the_trigger_still_go_in():
    """A plant drinking its shots as fast as they go in, or a probe the water reaches late, keeps the
    reading under the trigger too. More than CEILING_NEAR_PTS under it, those shots teach nothing."""
    learn = _storm()
    _top_ups(learn, ((600, 82.0), (606, 82.1), (612, 82.0), (618, 82.1)))
    assert learn["settles"] is None and _trigger(learn) == 85.5


def test_a_reading_that_drops_further_between_shots_is_not_where_the_zone_settles():
    """A probe that reads several points lower for a minute after a shot: that shot kept nothing, but
    the reading it settled at is no level the zone holds, and would put the trigger far down."""
    learn = _storm()
    _top_ups(learn, ((600, 85.4), (606, 79.0), (612, 85.4)))
    assert learn["settles"] is None and learn["top_ups"] == []


def test_a_shot_that_keeps_its_water_starts_the_count_again():
    learn = _storm()
    _top_ups(learn, ((600, 85.4), (606, 85.4), (612, 88.0)))  # the first kept nothing, the second 2.6 points
    assert learn["settles"] is None and learn["top_ups"] == []
    _top_ups(learn, ((640, 85.4),))  # the third, back down from 88% by then, kept nothing
    assert learn["settles"] is None and learn["top_ups"] == [85.4]
    _top_ups(learn, ((646, 85.6),))  # and the fourth: two in a row
    assert learn["settles"] == 85.6


def test_where_the_zone_settles_stays_through_the_days_and_a_restart_until_relearn_peak():
    learn = _storm()
    _top_ups(learn)
    au.new_day(learn, "2026-12-20", 62.8)
    assert learn["settles"] == 85.6 and _trigger(learn) == 82.3  # the next day's trigger starts under it
    assert au.restore(json.loads(json.dumps(learn))) == learn
    # Only lower readings move it: two that keep nothing at 84.9% show the zone settles lower still.
    _top_ups(learn, ((600, 84.9), (606, 84.9), (612, 84.9)))
    assert learn["settles"] == 84.9
    _top_ups(learn, ((620, 86.0), (626, 86.0), (632, 86.0)))
    assert learn["settles"] == 84.9
    au.relearn(learn, "P2")
    assert learn["settles"] is None and learn["top_ups"] == []
    # A record from before it loads with nothing learned, and a damaged one loads as a fresh zone.
    older = {k: v for k, v in _storm().items() if k not in ("settles", "top_ups")}
    assert au.restore(older)["settles"] is None and au.restore(older)["top_ups"] == []
    assert au.restore(dict(_storm(), top_ups="85.6")) == au.fresh()


def test_with_a_day_plan_the_trigger_stays_under_where_the_zone_settles_until_the_planned_stop():
    learn = dict(_storm(), day_rate=1.782, night_rate=1.374, day_n=au.MIN_RATE_DAYS, night_n=au.MIN_RATE_DAYS)
    _top_ups(learn)
    ctx = dict(lights_on_h=7, lights_off_h=20, shots_today=8, dryback_pct=25.0, p0_wait_min=60, p1_shot_pct=6.0,
               p1_gap_min=12, start_vwc=62.8, generative=True)
    day = au.wanted(learn, STORM_CURRENT, vwc=85.6, phase="P2", plan_ctx=dict(ctx, minutes_since_lights_on=210))
    night = au.wanted(learn, STORM_CURRENT, vwc=70.0, phase="P3", plan_ctx=dict(ctx, minutes_since_lights_on=None))
    assert day["p2_vwc_threshold"] == 82.3
    assert night["p2_vwc_threshold"] == round(88.8 * 0.75 - 2.0, 1)  # as before: under where the dryback ends
