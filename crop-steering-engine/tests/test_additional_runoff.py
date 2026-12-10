"""P1's additional runoff: once the ramp reaches its peak, P1 keeps going until this much more water, % of
the substrate, has gone through, then hands over to P2. Athena puts P1's runoff at 2-7% (p. 36).

The caller (the controller) remembers that the peak was reached this P1 (ZoneSnapshot.p1_at_peak) and
counts what each shot delivered since (p1_runoff_pct). These tests hold decide(), waiting_for() and
next_shot_size() to that, and to the rule that with it off (0, the default) nothing changes.
"""

import dataclasses

import pytest

from crop_steering_engine import (
    CAP_EXEMPT,
    RUNOFF_DONE_PCT,
    decide,
    next_shot_size,
    p1_ceiling,
    p1_peak_reached,
    p1_runoff_left,
    validate_params,
    waiting_for,
)
from test_core import P, S


def ramp_params(**kw):
    """A zone ramping to 80% (full saturation 85%) in 2% shots that grow by 0.5%, 15 minutes apart."""
    d = dict(p1_target=80, field_capacity=85, p1_initial=2, p1_incr=0.5, p1_max_shots=12,
             p1_min_shots=0, p1_time_between_min=15, ec_target_p1=5, max_daily_volume=300,
             p1_additional_runoff=5)
    d.update(kw)
    return P(**d)


def at(vwc, **kw):
    """The zone in P1, EC fine (4.5 against a P1 target of 5: no flush, shots go in as set), its last
    shot long ago."""
    d = dict(phase="P1", vwc=vwc, ec=4.5, ec_smooth=4.5, shot_count=4, minutes_since_shot=99,
             daily_vol=10)
    d.update(kw)
    return S(**d)


def rules(items):
    return [item["rule"] for item in items]


def by_rule(items, rule):
    return next(item for item in items if item["rule"] == rule)


# ---------------------------------------------------------------- off is exactly as before


def test_it_is_off_by_default():
    assert P().p1_additional_runoff == 0
    assert p1_runoff_left(at(80), P()) is None


@pytest.mark.parametrize("vwc", [70, 79.9, 80, 84, 86])
@pytest.mark.parametrize("ec", [None, 3, 9.5])
@pytest.mark.parametrize("shots", [0, 2, 12])
def test_off_the_snapshot_fields_change_nothing(vwc, ec, shots):
    """With it off, whatever the caller remembers (a peak reached, water counted) is ignored."""
    p = ramp_params(p1_additional_runoff=0)
    plain = at(vwc, ec=ec, ec_smooth=ec, shot_count=shots)
    remembered = dataclasses.replace(plain, p1_at_peak=True, p1_runoff_pct=12.0)
    assert decide(remembered, p) == decide(plain, p)
    assert waiting_for(remembered, p) == waiting_for(plain, p)
    assert next_shot_size(remembered, p) == next_shot_size(plain, p)


def test_off_the_ramp_hands_over_at_the_peak_as_before():
    p = ramp_params(p1_additional_runoff=0)
    phase, _thr, fire, _size, reason = decide(at(80.4), p)
    assert phase == "P2" and not fire and reason.startswith("P1 recovered 80>=80 EC ok 4.5")


# ---------------------------------------------------------------- before the peak: the ramp as always


def test_before_the_peak_the_ramp_is_unchanged():
    on, off = ramp_params(), ramp_params(p1_additional_runoff=0)
    s = at(72, shot_count=2)
    assert decide(s, on) == decide(s, off)
    phase, _thr, fire, size, reason = decide(s, on)
    assert (phase, fire, size, reason.kind, reason.cap_exempt) == ("P1", True, 3.0, "p1_ramp", True)


# ---------------------------------------------------------------- at the peak: runoff shots


def test_at_the_peak_it_stays_in_p1_and_fires_a_runoff_shot_the_ramps_next_size():
    phase, _thr, fire, size, reason = decide(at(80.4, shot_count=4), ramp_params())
    assert phase == "P1" and fire
    assert size == 4.0  # 2 + 4 x 0.5: the ramp's fifth shot
    assert reason.kind == "p1_runoff" and not reason.cap_exempt
    assert reason == "P1 runoff shot 0.0/5% (peak 80 reached)"
    assert CAP_EXEMPT["p1_runoff"] is False


def test_runoff_shots_wait_the_time_between_p1_shots():
    p = ramp_params()
    early = decide(at(80.4, p1_at_peak=True, p1_runoff_pct=2.0, minutes_since_shot=14), p)
    assert early[0] == "P1" and early[2] is False and early[4] == ""
    due = decide(at(80.4, p1_at_peak=True, p1_runoff_pct=2.0, minutes_since_shot=15), p)
    assert due[2] is True and due[4].kind == "p1_runoff"


def test_a_reading_drained_back_under_the_peak_still_gets_runoff_not_the_ramp():
    """Between runoff shots the free water drains and the reading falls under the ceiling: the ramp
    must not start again, and P1 must not wait for the reading to climb back."""
    s = at(78.2, p1_at_peak=True, p1_runoff_pct=2.0, shot_count=5)
    phase, _thr, fire, size, reason = decide(s, ramp_params())
    assert phase == "P1" and fire and reason.kind == "p1_runoff"
    assert size == 3.0  # what is left of the 5%, not the ramp's 4.5% sixth shot
    assert reason.startswith("P1 runoff shot 2.0/5% (peak 80 reached)")


def test_the_last_runoff_shot_puts_through_only_what_is_left():
    phase, _thr, fire, size, reason = decide(at(81, p1_at_peak=True, p1_runoff_pct=4.2), ramp_params())
    assert fire and size == 0.8 and reason.kind == "p1_runoff"
    assert "EC" not in reason  # no EC sizing note on a shot cut to the runoff's remainder


def test_runoff_shots_are_ec_sized_like_the_ramp():
    # Pore EC 6.0 is over 1.15 x the P1 target of 5: the ramp's 4% goes in at 1.2 times, 4.8%.
    _phase, _thr, fire, size, reason = decide(at(80.4, ec=6.0, ec_smooth=6.0), ramp_params(p1_additional_runoff=10))
    assert fire and reason.kind == "p1_runoff" and size == 4.8
    assert "EC 6 over the 5 target: 4% raised to 4.8%" in reason


@pytest.mark.parametrize("done", [5.0, 4.8, 5 - RUNOFF_DONE_PCT + 0.01, 7.5])
def test_once_it_is_through_p1_hands_over_to_p2(done):
    phase, _thr, fire, _size, reason = decide(at(79.0, p1_at_peak=True, p1_runoff_pct=done), ramp_params())
    assert phase == "P2" and not fire
    assert reason.startswith(f"P1 runoff {done:.1f}/5% EC ok 4.5")


def test_still_more_than_the_tolerance_left_it_carries_on():
    s = at(79.0, p1_at_peak=True, p1_runoff_pct=5 - RUNOFF_DONE_PCT - 0.01)
    phase, _thr, fire, size, reason = decide(s, ramp_params())
    assert phase == "P1" and fire and reason.kind == "p1_runoff" and size == pytest.approx(0.3, abs=0.05)


def test_the_remembered_peak_counts_only_with_runoff_on():
    """Without the setting, a reading under the ceiling is the ramp again, as it always was."""
    s = at(78.2, p1_at_peak=True, p1_runoff_pct=2.0, shot_count=5)
    assert p1_peak_reached(s, ramp_params()) is True
    assert p1_peak_reached(s, ramp_params(p1_additional_runoff=0)) is False
    assert decide(s, ramp_params(p1_additional_runoff=0))[4].kind == "p1_ramp"


def test_the_ceiling_is_full_saturation_when_that_is_lower():
    p = ramp_params(p1_target=88, field_capacity=84)
    assert p1_ceiling(p) == 84
    assert decide(at(84.2), p)[4] == "P1 runoff shot 0.0/5% (peak 84 reached)"


# ---------------------------------------------------------------- what still bounds it


def test_maximum_p1_shots_still_ends_p1_with_runoff_left():
    s = at(80.6, p1_at_peak=True, p1_runoff_pct=2.0, shot_count=12)
    phase, _thr, _fire, _size, reason = decide(s, ramp_params(p1_max_shots=12))
    assert phase == "P2" and reason.startswith("P1 max shots 12/12")


def test_a_spent_daily_budget_ends_the_runoff_where_it_is():
    s = at(80.6, p1_at_peak=True, p1_runoff_pct=2.0, daily_vol=300)
    phase, _thr, fire, _size, reason = decide(s, ramp_params(max_daily_volume=300))
    assert phase == "P2" and not fire
    assert reason.startswith("P1 runoff 2.0/5% cut at daily budget EC ok 4.5")
    assert p1_runoff_left(s, ramp_params(max_daily_volume=300)) == 0.0


def test_a_spent_budget_with_high_ec_hands_over_as_before():
    s = at(80.6, ec=9.0, ec_smooth=9.0, p1_at_peak=True, p1_runoff_pct=2.0, daily_vol=300)
    phase, _thr, _fire, _size, reason = decide(s, ramp_params(max_daily_volume=300, max_ec=12))
    assert phase == "P2" and reason.startswith("P1 complete at ceiling; EC flush over daily budget")


def test_minimum_p1_shots_still_hold_p1_after_the_runoff_and_the_ramp_finishes_them():
    """The runoff is through but the minimum shots are not: P1 carries on as it would at its peak
    without runoff, a ramp shot whenever moisture is back under the ceiling."""
    p = ramp_params(p1_min_shots=8)
    under = at(78.0, p1_at_peak=True, p1_runoff_pct=5.0, shot_count=6)
    phase, _thr, fire, _size, reason = decide(under, p)
    assert phase == "P1" and fire and reason.kind == "p1_ramp" and reason.cap_exempt
    over = at(80.5, p1_at_peak=True, p1_runoff_pct=5.0, shot_count=6)
    assert decide(over, p)[0] == "P1" and decide(over, p)[2] is False
    assert decide(at(78.0, p1_at_peak=True, p1_runoff_pct=5.0, shot_count=8), p)[0] == "P2"


def test_high_ec_at_the_peak_gets_runoff_first_then_the_ec_flush_as_before():
    p = ramp_params(ec_target_p1=3, p1_additional_runoff=3)
    hot = dict(ec=5.0, ec_smooth=5.0, feed_ec=1.5)
    pending = decide(at(80.2, p1_at_peak=True, p1_runoff_pct=1.0, **hot), p)
    assert pending[0] == "P1" and pending[4].kind == "p1_runoff"
    through = decide(at(80.2, p1_at_peak=True, p1_runoff_pct=3.0, **hot), p)
    assert through[0] == "P1" and through[4].kind == "p1_flush"  # unchanged from here on
    assert through == decide(at(80.2, **hot), ramp_params(ec_target_p1=3, p1_additional_runoff=0))


def test_without_an_ec_reading_it_hands_over_once_the_runoff_is_through():
    p = ramp_params()
    blind = dict(ec=None, ec_smooth=None)
    assert decide(at(80.4, p1_at_peak=True, p1_runoff_pct=1.0, **blind), p)[4].kind == "p1_runoff"
    phase, _thr, _fire, _size, reason = decide(at(79.5, p1_at_peak=True, p1_runoff_pct=5.0, **blind), p)
    assert phase == "P2" and reason.startswith("P1 runoff 5.0/5%, EC unknown (flush unverified)")


def test_a_held_plan_holds_the_runoff_and_p1_waits():
    phase, _thr, fire, _size, _reason = decide(at(80.4, steering_held=True), ramp_params())
    assert phase == "P1" and not fire


def test_lights_off_and_a_new_grow_day_still_end_p1():
    p = ramp_params()
    assert decide(at(80.4, p1_at_peak=True, p1_runoff_pct=1.0, lights_on=False), p)[0] == "P3"
    assert decide(at(80.4, p1_at_peak=True, p1_runoff_pct=1.0, new_grow_day=True), p)[0] == "P0"


def test_the_watchdog_and_the_anti_lockout_flush_are_untouched():
    p = ramp_params(max_ec=9)
    flush = decide(at(80.4, ec=9.5, ec_smooth=9.5, feed_ec=2.0, p1_at_peak=True), p)
    assert flush[4].kind == "flush_high_ec"


# ---------------------------------------------------------------- what the dashboard is told


def test_waiting_for_before_the_peak_says_the_ramp_and_the_runoff_to_come():
    items = waiting_for(at(72, shot_count=2, minutes_since_shot=5), ramp_params())
    assert rules(items) == ["p1_ramp", "p1_done", "p1_max_shots"]
    done = by_rule(items, "p1_done")
    assert done["runoff"] == 5 and done["runoff_left"] == 5 and done["peak_reached"] is False


def test_waiting_for_past_the_peak_says_the_runoff_shot_and_what_is_left():
    items = waiting_for(at(78.5, p1_at_peak=True, p1_runoff_pct=1.5, minutes_since_shot=10), ramp_params())
    assert rules(items) == ["p1_runoff", "p1_done", "p1_max_shots"]
    shot = by_rule(items, "p1_runoff")
    assert shot == {"rule": "p1_runoff", "shot": True, "to": None, "in_min": 5.0, "runoff": 5,
                    "runoff_done": 1.5, "runoff_left": 3.5}
    done = by_rule(items, "p1_done")
    assert done["runoff_left"] == 3.5 and done["peak_reached"] is True


def test_waiting_for_once_through_and_off():
    through = waiting_for(at(79, p1_at_peak=True, p1_runoff_pct=5.0, shot_count=6), ramp_params(p1_min_shots=8))
    assert rules(through) == ["p1_ramp", "p1_done", "p1_max_shots"]
    assert by_rule(through, "p1_done")["runoff_left"] == 0
    off = waiting_for(at(72), ramp_params(p1_additional_runoff=0))
    assert "runoff" not in by_rule(off, "p1_done") and "runoff_left" not in by_rule(off, "p1_done")


def test_waiting_for_and_decide_agree_on_the_runoff_shot():
    p = ramp_params()
    for since in (0, 7, 14.9, 15, 40):
        s = at(79.2, p1_at_peak=True, p1_runoff_pct=2.0, minutes_since_shot=since)
        shot = by_rule(waiting_for(s, p), "p1_runoff")
        assert (shot["in_min"] == 0) == decide(s, p)[2]


def test_next_shot_size_is_the_runoff_shot():
    p = ramp_params()
    assert next_shot_size(at(80.4, shot_count=4), p) == 4.0
    assert next_shot_size(at(78, p1_at_peak=True, p1_runoff_pct=4.5, shot_count=5), p) == 0.5
    # Through, at the peak: a maintenance shot is next, as at any ramp's end without runoff.
    through = next_shot_size(at(80.4, p1_at_peak=True, p1_runoff_pct=5.0), p)
    assert through == next_shot_size(at(80.4), ramp_params(p1_additional_runoff=0))


# ---------------------------------------------------------------- the setting's range


@pytest.mark.parametrize("given, kept", [(-2, 0), (0, None), (25, None), (40, 25)])
def test_the_engine_keeps_it_within_0_to_25(given, kept):
    vp, warnings = validate_params(ramp_params(p1_additional_runoff=given))
    if kept is None:
        assert vp.p1_additional_runoff == given and not warnings
    else:
        assert vp.p1_additional_runoff == kept
        assert warnings == [f"p1_additional_runoff={given:g} out of [0,25] -> clamped to {kept:g}"]


# ---------------------------------------------------------------- a whole morning


def run_morning(runoff, knee=80.0, drain=0.5):
    """P1 from 62%, one decide() a minute, with a crude pot: a shot's water arrives at once, water over
    the knee (full saturation) drains away at `drain` of the excess a minute, and that is the runoff.
    The caller's bookkeeping is the controller's: remember the peak, count what each shot delivered
    since. Returns (shots, % put through past the peak, % that ran off, the phase at the end)."""
    p = ramp_params(p1_additional_runoff=runoff, p1_target=knee, field_capacity=knee + 5)
    water, shots, since, phase = 62.0, 0, 99.0, "P1"
    at_peak, counted, ran_off = False, 0.0, 0.0
    for _minute in range(6 * 60):
        if water > knee:
            out = (water - knee) * drain
            water -= out
            ran_off += out
        s = at(water, shot_count=shots, minutes_since_shot=since, p1_at_peak=at_peak,
               p1_runoff_pct=counted, daily_vol=0)
        phase, _thr, fire, size, _reason = decide(s, p)
        if phase != "P1":
            break
        at_peak = at_peak or water >= p1_ceiling(p)
        if fire:
            if at_peak:
                counted += size
            water += size
            shots, since = shots + 1, 0.0
        else:
            since += 1.0
    ran_off += max(0.0, water - knee)  # what is still draining when P1 ends runs off too
    return shots, round(counted, 2), round(ran_off, 2), phase


def test_a_morning_without_runoff_stops_at_the_peak():
    shots, counted, ran_off, phase = run_morning(0)
    assert phase == "P2" and counted == 0
    assert ran_off < 4  # only the last ramp shot's overshoot


@pytest.mark.parametrize("runoff", [2, 5, 7, 12.5])
def test_a_morning_with_runoff_puts_that_much_through_and_hands_over(runoff):
    base_shots, *_ = run_morning(0)
    shots, counted, ran_off, phase = run_morning(runoff)
    assert phase == "P2"
    assert runoff - RUNOFF_DONE_PCT <= counted <= runoff + 0.05  # the last shot is cut to what is left
    assert shots > base_shots
    _s, _c, base_ran_off, _p = run_morning(0)
    assert ran_off == pytest.approx(base_ran_off + counted, abs=0.6)  # the pot was full: it all ran off
