"""P0 skips its morning dryback only for a zone under its rescue level.

P0 used to start the ramp at once whenever moisture was at or under the maintenance trigger. The night's
dryback ends well under the daytime trigger on any Athena-style plan, and on the default settings too (a
35% dryback from a 65% peak ends near 42%, under the 60% trigger), so P0 was skipped every morning and
the additional dryback, Athena's "transpiration before irrigation", never ran. Now only the rescue level,
the emergency floor, starts the ramp at once.
"""

from crop_steering_engine import decide, waiting_for
from test_core import P, S

# The integration's defaults: peak 65, trigger 60, vegetative dryback 35%, rescue 40, additional dryback 3%,
# latest first shot 120 minutes.
DEFAULTS = dict(p1_target=65, p2_threshold=60, dryback_target=35, p3_emergency_floor=40, additional_dryback=3,
                p0_max_wait_min=120, field_capacity=70)


def p0(vwc, **kw):
    """A zone in P0, its lights-on reading 42.3 (the night held at 35% under a 65% peak)."""
    d = dict(phase="P0", vwc=vwc, peak_vwc=42.3, dryback_pct=(42.3 - vwc) / 42.3 * 100, phase_minutes=10,
             ec=3, ec_smooth=3, minutes_since_shot=600)
    d.update(kw)
    return S(**d)


def test_on_the_default_settings_p0_now_waits_for_its_dryback():
    p = P(**DEFAULTS)
    phase, _thr, fire, _size, _reason = decide(p0(42.3), p)
    assert phase == "P0" and not fire  # under the 60% trigger, over the 40% rescue level: P0 runs
    phase, _thr, fire, _size, reason = decide(p0(41.0), p)  # 3.1% below the lights-on reading
    assert phase == "P1" and reason.startswith("P0 dryback done 3.1%")
    assert fire and reason.kind == "p1_ramp"  # and the ramp's first shot fires at once


def test_the_latest_first_shot_still_ends_a_slow_morning():
    p = P(**DEFAULTS)
    assert decide(p0(42.0, phase_minutes=119), p)[0] == "P0"
    phase, _thr, _fire, _size, reason = decide(p0(42.0, phase_minutes=120), p)
    assert phase == "P1" and reason.startswith("P0 timeout 120min")


def test_under_the_rescue_level_the_ramp_starts_at_once():
    p = P(**DEFAULTS)
    phase, _thr, fire, _size, reason = decide(p0(39.5, phase_minutes=0), p)
    assert phase == "P1" and fire
    assert reason.startswith("P0 bypass VWC 40<rescue 40")  # 39.5 reads as 40 in the reason, but is under it
    # At the level is not under it (its dryback held at 0 here, so only the rescue level is tested).
    assert decide(p0(40.0, phase_minutes=0, dryback_pct=0.0), p)[0] == "P0"


def test_a_zone_drying_under_its_rescue_level_during_p0_starts_the_ramp_then():
    p = P(**DEFAULTS)
    assert decide(p0(40.5, phase_minutes=30, dryback_pct=1.0), p)[0] == "P0"
    assert decide(p0(39.9, phase_minutes=31, dryback_pct=1.0), p)[0] == "P1"


def test_waiting_for_says_the_rescue_level():
    items = {item["rule"]: item for item in waiting_for(p0(42.3), P(**DEFAULTS))}
    assert items["p0_bypass"] == {"rule": "p0_bypass", "shot": False, "to": "P1", "metric": "vwc", "op": "<",
                                  "value": 40, "now": 42.3}


def test_one_valve_rooms_compare_the_rescue_level_with_the_rooms_reading():
    """The rescue level is an absolute level, so it goes by the room's combined reading, as before. The
    additional dryback is relative and goes by the zone furthest into its own."""
    p = P(**DEFAULTS)
    room = p0(41.5, dryback_vwc=50.0, dryback_zone=2, peak_vwc=51.0, dryback_pct=2.0)
    assert decide(room, p)[0] == "P0"
    assert decide(p0(39.0, dryback_vwc=50.0, dryback_zone=2, peak_vwc=51.0, dryback_pct=2.0), p)[0] == "P1"


def test_a_morning_dries_from_the_hold_line_then_the_ramp_starts():
    """From lights-on at the night's hold line, drying at 2 points an hour, P0 runs about 38 minutes to
    its 3% additional dryback, then the first ramp shot fires. Under the old trigger rule it fired at
    lights-on."""
    p = P(**DEFAULTS)
    vwc, start = 42.3, None
    for minute in range(0, 120):
        phase, _thr, fire, _size, _reason = decide(p0(vwc, phase_minutes=minute), p)
        if phase == "P1":
            start = minute
            assert fire
            break
        vwc -= 2.0 / 60
    assert start is not None and 35 <= start <= 40
