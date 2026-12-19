"""On one valve, each zone's own dryback line holds by day as well as overnight.

A grow, 9 Dec 2026: P2's trigger goes by the room's one reading, the lower probe, and Auto setpoints planned
the afternoon from the room's 80.9% peak. One zone, peaking at 97.1%, dried past its own 68% line in the
afternoon and came into the night at 56.7%, and P3, which measures each zone from its own peak, watered
it back up overnight. Now the first zone to reach its own line waters them all in P2 too, so none starts
the night under it. A zone on its own valve is measured from one peak day and night already.
"""

from crop_steering_engine import CAP_EXEMPT, decide, waiting_for, zone_status_label
from test_core import P, S

# Zone 1, furthest into its own dryback: its own 97.1% peak, a 30% line at 67.97%. The room's
# reading, the lower probe, is 66% and over its 55.2% afternoon trigger.
AFTERNOON = dict(phase="P2", vwc=66.0, peak_vwc=97.1, dryback_vwc=67.5, dryback_zone=1, minutes_since_shot=40,
                 lights_on=True, hours_to_lights_off=5)


def params(**kw):
    return P(**dict(dict(dryback_target=30, p2_threshold=55.2, p3_emergency_floor=48, p3_emergency_shot=4,
                         p3_time_between_min=30), **kw))


def test_on_one_valve_the_first_zone_at_its_own_line_waters_them_all_by_day():
    phase, _, fire, size, reason = decide(S(**AFTERNOON), params())
    assert (phase, fire, size) == ("P2", True, 4)
    assert reason.kind == "p2_hold" and reason == "P2 hold dryback VWC 67.5<68.0 (30% of peak 97.1) Z1"
    assert reason.cap_exempt is False and CAP_EXEMPT["p2_hold"] is False
    assert zone_status_label("P2", fire, None, False, reason) == "Holding dryback"


def test_over_its_line_nothing_fires():
    assert decide(S(**dict(AFTERNOON, dryback_vwc=68.2)), params())[2] is False


def test_a_zone_on_its_own_valve_keeps_p2_as_it_was():
    own = dict(AFTERNOON, dryback_vwc=None, dryback_zone=None, vwc=67.5)
    assert decide(S(**own), params())[2] is False


def test_it_waits_out_the_time_between_p3_shots_and_its_probe():
    assert decide(S(**dict(AFTERNOON, minutes_since_shot=29)), params())[2] is False
    assert decide(S(**dict(AFTERNOON, hold_unshown=True)), params())[2] is False
    # Without a P3 time between shots, the P2 one, as the night's hold does.
    p = params(p3_time_between_min=None, p2_time_between_min=5)
    assert decide(S(**dict(AFTERNOON, minutes_since_shot=5)), p)[2] is True


def test_the_maintenance_trigger_comes_first_and_a_held_plan_stops_it():
    phase, _, fire, _, reason = decide(S(**dict(AFTERNOON, vwc=55.0)), params())
    assert fire and reason.kind == "p2_topup"
    assert decide(S(**dict(AFTERNOON, steering_held=True)), params())[2] is False


def test_waiting_for_says_it_as_decide_holds_it():
    items = {item["rule"]: item for item in waiting_for(S(**AFTERNOON), params())}
    hold = items["p2_hold"]
    assert (hold["value"], hold["now"], hold["zone"], hold["dryback"], hold["peak"]) == (67.97, 67.5, 1, 30, 97.1)
    assert hold["in_min"] == 0.0 and "unshown" not in hold
    assert items["p2_hold"]["now"] < items["p2_hold"]["value"]
    waits = {item["rule"]: item for item in waiting_for(S(**dict(AFTERNOON, hold_unshown=True)), params())}
    assert waits["p2_hold"]["unshown"] is True
    # On a zone's own valve there is no such line by day.
    own = waiting_for(S(**dict(AFTERNOON, dryback_vwc=None, dryback_zone=None)), params())
    assert "p2_hold" not in {item["rule"] for item in own}
