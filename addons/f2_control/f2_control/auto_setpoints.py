"""Auto setpoints: learn a zone from its own shots and keep that zone's targets attainable. Pure, no I/O.

The engine fires every shot by its own rules. This module only decides what the zone's SETPOINTS
should be, from how the probe actually behaved:

  * Every shot's RETAINED gain is recorded: the reading right before the next shot (or 20 minutes
    on), minus the reading before it. Minutes after a shot the probe still rides a free-water spike
    that takes tens of minutes to drain, so anything sooner reads runoff as gain. Retained gains teach
    the zone's gain, its dryback rates and its ceiling.
  * Shots that lift the reading after ramp shots that hardly moved it are those shots' water arriving
    too. So after such a creep the climb teaches one sample once it ends, its rise over all the water
    since the creep began (_pooled_climb), not one each.
  * A gain over GAIN_MAX points a 1% shot is not believed. But a zone whose every ramp shot that could
    teach a gain reads that steep would never learn one, and with no gain it gets no day plan: no
    afternoon stop, a band 1.5 points under its peak, a wet dawn, and a first shot that fills it again.
    Its ramp teaches GAIN_MAX, the most believed, unless the ramp taught a gain it believes.
  * P1 always tries for a higher peak. When the last couple of ramp shots stop lifting VWC, the
    substrate is full: the P1 target drops to what the zone just achieved, so the engine's own
    "target reached" rule hands over to P2. That achieved peak is the P1 target from then on.
  * After a plateau the peak is held for a few days, then probed one point higher again. A ramp that
    reaches its target while still responding means tomorrow aims one point higher. The engine ends
    that ramp as its last shot lands, so it is judged once that shot has settled, and a zone that
    holds more than its peak raises it.
  * A "plateau" is only believed if the ramp really climbed and did not stall far under a peak the
    zone has held before. Flat shots anywhere else are not judged while the ramp goes on: water can
    take half an hour to reach a probe, and a ramp can sit flat for a couple of shots before it
    climbs again. Only a ramp that ENDS far under that peak, or never climbed, is a delivery or probe
    problem: nothing is learned, nothing is rewritten, and the reason is published.
  * A Relearn Peak press forgets the peak, and the zone's next ramp finds a new one. Until it has,
    the zone's Peak target and Full saturation are lifted out of that ramp's way (SEEK_PCT), so it
    ends where the substrate stops taking water, or at its Maximum P1 shots. With no peak to check a
    plateau against, a probe that water reaches late creeps up a little each shot, which reads the
    same as a full substrate. So a relearn believes a plateau only once it has held for two more ramp
    shots (SEEK_HOLD_SHOTS), and the ramp may run that far past its Maximum P1 shots. A relearning
    ramp that ends without one, and short of its target, learns nothing, and the next ramp tries again.
  * By day the maintenance trigger is the peak less what one maintenance shot lifts, so each shot
    tops the zone back up to its peak. A probe still draining when the ramp's last shot settles gives
    a peak over where the zone settles once that water has gone. With the trigger over that level,
    the reading falls back under it within minutes of each shot, and a maintenance shot goes in as
    often as P2 allows. So maintenance shots that keep nothing while the zone reads near its peak show
    where it settles (`settles`, _top_up), and the trigger stays one maintenance shot under that until
    a Relearn Peak press forgets it.
  * The rescue level is the operator's emergency floor and never one of these setpoints. The other
    targets keep clear of it: the maintenance trigger stays the engine's ladder above it, and a
    dryback that would end under it is planned only as deep as it lets the zone go.

`learn` is a plain JSON-safe dict so it persists in the controller's state file.
"""
import copy
import dataclasses

import curve_tracker as ct
import setpoint_supervisor as ss

SETTLE_MIN = 20.0  # minutes before a shot's retained gain is read, unless the next shot arrives first
PLATEAU_SHOTS = 2  # "a couple of shots"
PLATEAU_RISE_PTS = 0.3  # a retained gain under this is no gain...
WEAK_FRACTION = 0.3  # ...and so is one under this share of what the zone's learned gain predicts
MIN_CLIMB_PTS = 2.0  # a believable ramp climbs at least this much before it flattens
SUSPECT_DROP_PTS = 3.0  # stalling this far under a known peak is not saturation
PROBE_STEP_PTS = 1.0  # how much higher to aim when probing for a better peak
HOLD_DAYS = 3  # days to hold a plateau peak before probing above it again
ALPHA = 0.3  # EWMA weight of a new sample
MIN_RATE_SAMPLES = 30  # quiet minutes a photoperiod (or night) must contribute before its mean counts
MIN_RATE_DAYS = 2  # such days needed per light state before the dryback rate is trusted
GAIN_HEADROOM_PTS = 2.0  # only ramp shots fired at least this far under the ceiling teach the gain
# The most a 1% shot is believed to lift a zone, in points. A probe that sees the whole substrate gets
# at most 1; a steeper zone has a probe under a dripper, or a pot size or plant count set larger than
# the substrate the probe sees. A grow, 27 Nov to 1 Dec 2026: each morning one 2.5% shot lifted it from
# about 74% to 86%, 4.8 points a 1% shot, and its later ramp shots started at its peak (_seed_gain).
GAIN_MAX = 3.0
QUIET_MIN = 30.0  # minutes since a shot before a dryback reading is clean (drainage has finished)
DEFAULT_BAND_PTS = 1.5  # P2 band under the peak until the gain is known
LADDER_PTS = 3.0  # the engine's ladder: the maintenance trigger sits at least this far over the rescue level
# A dryback's hold sits at least this far over the rescue level: the trigger after the planned stop is
# 2 points under the hold (setpoint_supervisor.desired) and LADDER_PTS over the rescue.
RESCUE_ROOM_PTS = 2.0 + LADDER_PTS
# CEILING_SHOTS maintenance shots in a row that keep nothing (_flat), each fired and settling no more
# than CEILING_NEAR_PTS under the trigger the zone's peak gives (_band), show where the zone settles
# once a shot's water has drained: the highest reading they settled at (_top_up). A grow, 19 Dec 2026: the
# ramp's last shot settled at 88.8% on a probe still draining from 95%, which lifted the peak from 87.8%
# to 88.8% and the trigger from 84.3% to 85.5%, a 3% shot (1.1 points a 1%) under it. The probe was at
# 85.4% by 10:06 and stayed between 84.1% and 85.9%, back under the trigger within minutes of each shot,
# so a maintenance shot went in every 6.5 minutes, 34 by 13:56. Its first two kept nothing, settling at
# about 85.6%, which puts the trigger at 82.3% after the third. Further under the trigger, a plant
# drinking its shots as fast as they go in, or a probe the water reaches late, reads the same, and those
# shots still go in. A reading that drops further between shots is not where the zone settles either, so
# the trigger never sits more than about two shots' lift and CEILING_NEAR_PTS under the peak.
CEILING_SHOTS = PLATEAU_SHOTS
CEILING_NEAR_PTS = SUSPECT_DROP_PTS
# What Auto setpoints writes. Never the rescue level (p3_emergency_vwc_threshold): that is the
# operator's emergency floor.
MANAGED = ("p1_target_vwc", "field_capacity", "p2_vwc_threshold")
# A relearning zone's Peak target and Full saturation, while its ramp finds the new peak: the most
# either can be, so the ramp ends only where its shots stop lifting the moisture (a plateau) or at its
# Maximum P1 shots, never at a target from before the press. A grow, 9 Dec 2026: Relearn Peak pressed
# with the target at 82.8% could only learn where that target stopped the ramp.
SEEK_PCT = 100.0
# A relearning zone has no peak to check a plateau against, and a probe that water reaches only once
# the substrate is nearly full creeps up about half a point a shot until then, which reads as flat.
# On 12 Dec 2026 a grow's room reading crept from 49.2% at lights-on to 50.8% over ten ramp shots, then
# went to 84% in twenty minutes when the water reached the probes. A reading 0.4 points higher at the
# tenth shot would have been the 2-point climb a plateau needs, and the relearn would have learned 51%.
# Replayed as relearns, most of that grow's mornings from 30 Nov learned a peak 3 to 16 points low, and
# another grow's 8 Dec learned 59% for a zone that filled at about 85%. So a relearn's plateau must hold for
# SEEK_HOLD_SHOTS more ramp shots, each settling less than SEEK_HOLD_PTS over the ramp's highest
# reading before them. On those same mornings none of the low peaks is believed, and the real
# plateaus still are.
SEEK_HOLD_SHOTS = 2
SEEK_HOLD_PTS = 0.5
# How many ramp shots a relearning ramp may fire past its Maximum P1 shots (the controller adds them),
# so a plateau found at its last can still hold.
SEEK_EXTRA_SHOTS = SEEK_HOLD_SHOTS

_NUMBERS = ("peak", "gain", "day_rate", "night_rate", "settles")


def fresh():
    return {"peak": None, "gain": None, "day_rate": None, "night_rate": None, "day_n": 0, "night_n": 0,
            "day_acc": [0.0, 0], "night_acc": [0.0, 0],
            "hold_days": 0, "day": None, "ramp_start": None, "ramp": [], "pending": None,
            "outcome": "pending", "stalled_at": None, "last_change": "", "prev_peak": None, "prev_hold": 0,
            # The zone's Relearn Peak press last dealt with (its button's state, a time), or None.
            "relearned": None,
            # Where the zone settles once a shot's water has drained, when that is under its peak, or None
            # (_top_up). Kept until a Relearn Peak press.
            "settles": None,
            # Where today's maintenance shots that kept nothing near the peak settled, in a row (_top_up).
            "top_ups": []}


def restore(saved):
    """Saved dict -> a valid learn dict. Anything malformed falls back to fresh(): never crash the engine."""
    base = fresh()
    if not isinstance(saved, dict):
        return base
    try:
        out = copy.deepcopy({k: saved.get(k, v) for k, v in base.items()})
        for k in _NUMBERS + ("ramp_start", "stalled_at", "prev_peak"):
            if out[k] is not None:
                out[k] = float(out[k])
        for k in ("day_n", "night_n", "hold_days", "prev_hold"):
            out[k] = int(out[k])
        if out["relearned"] is not None and not isinstance(out["relearned"], str):
            out["relearned"] = None
        if not isinstance(out["ramp"], list) or not all(
            isinstance(r, dict) and {"pct", "rise", "settled"} <= set(r) for r in out["ramp"]
        ):
            return base
        if out["pending"] is not None and not {"t", "pre", "pct", "ramp"} <= set(out["pending"]):
            return base
        for k in ("day_acc", "night_acc"):
            out[k] = [float(out[k][0]), int(out[k][1])]
        if not isinstance(out["top_ups"], list):
            return base
        out["top_ups"] = [float(v) for v in out["top_ups"]]
        return out
    except (TypeError, ValueError):
        return base


def _ewma(old, new):
    return new if old is None else old + ALPHA * (new - old)


def new_day(learn, grow_day, vwc):
    """Idempotent per grow-day: a fresh ramp record, and one day off any plateau hold."""
    if learn["day"] == grow_day:
        return
    learn.update(day=grow_day, ramp_start=vwc, ramp=[], pending=None, outcome="pending", stalled_at=None,
                 top_ups=[])
    learn["hold_days"] = max(0, learn["hold_days"] - 1)
    for rate, n, acc in (("day_rate", "day_n", "day_acc"), ("night_rate", "night_n", "night_acc")):
        total, count = learn[acc]
        if count >= MIN_RATE_SAMPLES:  # yesterday's MEAN: transpiration swings through the day, so one
            learn[rate] = round(_ewma(learn[rate], total / count), 3)  # minute's rate says little
            learn[n] += 1
        learn[acc] = [0.0, 0]


def _flat(learn, rise, pct):
    expected = learn["gain"] * pct if learn["gain"] else 0.0
    return rise < max(PLATEAU_RISE_PTS, WEAK_FRACTION * expected)


def _creep_and_climb(ramp):
    """The ramp's last creep and the climb after it, (creep, climb), or None. The creep is PLATEAU_SHOTS
    or more ramp shots in a row that hardly moved the reading (`flat`), and the climb is the shots since
    that lift it, kept to teach the gain together (`climb`)."""
    k = len(ramp)
    while k and ramp[k - 1].get("climb"):
        k -= 1
    j = k
    while j and ramp[j - 1].get("flat"):
        j -= 1
    if k - j < PLATEAU_SHOTS:
        return None
    return ramp[j:k], ramp[k:]


def _pooled_climb(learn, creep, climb):
    """Teach the gain one sample from a creep and the climb after it, their rise over all their water,
    if the creep started with room under the peak. A climb's shots alone would read the creep's water
    as their own. On 12 Dec 2026, after nine shots that each lifted it about half a point, one 5.2%
    shot lifted a grow's room 13.9 points, 2.7 a 1% shot, and pulled the gain up. With the creep and the
    rest of the climb it is 34.3 points for 46.7% of the substrate, 0.73 a 1% shot."""
    shots = creep + climb
    start = creep[0]["settled"] - creep[0]["rise"]
    if learn["peak"] is not None and start >= learn["peak"] - GAIN_HEADROOM_PTS:
        return
    sample = sum(r["rise"] for r in shots) / sum(r["pct"] for r in shots)
    if sample > GAIN_MAX:
        climb[-1]["steep"] = round(sample, 2)  # not believed, but the ramp's end may fall back on it
    elif sample >= 0.05:
        learn["gain"] = round(_ewma(learn["gain"], sample), 3)


def _settle(learn, vwc):
    """Close out the pending shot: what it RETAINED is this reading minus the one before it fired."""
    p, learn["pending"] = learn["pending"], None
    rise = vwc - p["pre"]
    flat = _flat(learn, rise, p["pct"])
    # Gain is what a shot lifts a substrate that still has room. Near the ceiling (every P2 top-up, the end
    # of every ramp) most of the water runs off, and averaging those in shrinks the gain, which shrinks the
    # P2 band, which fires more near-ceiling shots: a runaway. Only roomy ramp shots teach it.
    roomy = learn["peak"] is None or p["pre"] < learn["peak"] - GAIN_HEADROOM_PTS
    teaches, sample = p["ramp"] and not flat and roomy, rise / p["pct"]
    pool = _creep_and_climb(learn["ramp"]) if p["ramp"] else None
    if pool and flat and pool[1]:  # the climb after a creep has ended, so it teaches as one
        _pooled_climb(learn, *pool)
    if p["ramp"]:
        entry = {"pct": p["pct"], "rise": round(rise, 2), "settled": round(vwc, 2), "flat": flat}
        if pool and not flat:  # climbing after a creep, so taught with it once the climb ends
            entry["climb"], teaches = True, False
        if teaches and sample > GAIN_MAX:
            entry["steep"] = round(sample, 2)  # not believed, but the ramp's end may fall back on it (_seed_gain)
        learn["ramp"].append(entry)
    if teaches and 0.05 <= sample <= GAIN_MAX:
        learn["gain"] = round(_ewma(learn["gain"], sample), 3)
    if p.get("p2"):  # a pending shot saved before maintenance shots were marked teaches nothing here
        _top_up(learn, p, vwc, flat)


def _band(learn, pct):
    """How far under the peak the maintenance trigger sits by day: what a shot of `pct` lifts the zone,
    by its learned gain, or DEFAULT_BAND_PTS until it has one."""
    return learn["gain"] * pct if learn["gain"] else DEFAULT_BAND_PTS


def _top_up(learn, p, vwc, flat):
    """A maintenance shot has settled at `vwc`. CEILING_SHOTS in a row that kept nothing, each fired and
    settling no more than CEILING_NEAR_PTS under the trigger the peak gives, show the zone holds no more
    than where they settled: `settles` becomes the highest of those readings, if that is lower than what
    it was. A shot that kept its water, or read further under before or after, starts the count again.
    Nothing is counted before the zone has a peak."""
    peak = learn["peak"]
    near = peak is not None and min(p["pre"], vwc) >= peak - _band(learn, p["pct"]) - CEILING_NEAR_PTS
    if not (flat and near):
        learn["top_ups"] = []
        return
    learn["top_ups"].append(round(vwc, 2))
    if len(learn["top_ups"]) < CEILING_SHOTS:
        return
    level, learn["top_ups"] = max(learn["top_ups"]), []
    if learn["settles"] is None or level < learn["settles"]:
        learn["settles"] = level


def shot(learn, phase, size_pct, pre_vwc, ts):
    if pre_vwc is None or size_pct <= 0:
        return
    if learn["pending"]:  # the reading right before this shot is what the last one retained
        _settle(learn, pre_vwc)
    learn["pending"] = {"t": ts, "pre": pre_vwc, "pct": size_pct, "ramp": phase in ("P0", "P1"),
                        "p2": phase == "P2"}


def tick(learn, vwc, phase, ts, lights_on, dryback_rate, minutes_since_shot):
    """Settle the last shot once it is old enough, and sample the dryback rate when the zone is quiet."""
    if learn["pending"] and ts - learn["pending"]["t"] >= SETTLE_MIN * 60.0:
        _settle(learn, vwc)
    if minutes_since_shot >= QUIET_MIN and dryback_rate and 0.02 <= dryback_rate <= 5.0:
        acc = learn["day_acc" if lights_on else "night_acc"]
        acc[0], acc[1] = acc[0] + dryback_rate, acc[1] + 1


def _far_under(learn, reading):
    """Too far under a peak the zone has held for the substrate to be full."""
    return learn["peak"] is not None and reading < learn["peak"] - SUSPECT_DROP_PTS


def _held(learn, start):
    """A relearning ramp's plateau once it has held, or None. Two flat ramp shots after a climb of
    MIN_CLIMB_PTS since the ramp started, as any zone's plateau, then SEEK_HOLD_SHOTS more, each
    settling less than SEEK_HOLD_PTS over the ramp's highest reading before them. The peak is the
    ramp's highest settled reading, those last shots included."""
    ramp = learn["ramp"]
    if len(ramp) < PLATEAU_SHOTS + SEEK_HOLD_SHOTS:
        return None
    before, since = ramp[:-SEEK_HOLD_SHOTS], ramp[-SEEK_HOLD_SHOTS:]
    top = max(r["settled"] for r in before)
    if top - start < MIN_CLIMB_PTS or not all(r.get("flat") for r in before[-PLATEAU_SHOTS:]):
        return None
    if any(r["settled"] >= top + SEEK_HOLD_PTS for r in since):
        return None
    return max(r["settled"] for r in ramp)


def ramp_outcome(learn, phase, vwc=None, met=False):
    """pending | reached | short | plateau | suspect. Decided once per day; learning happens here.

    `vwc` is the reading now. When the engine has just ended the ramp, its last shot has not settled
    yet, so the ramp is judged once it has, SETTLE_MIN later or at the next shot. The peak the ramp
    gives is its highest settled reading, and the shot that met the target is the one most likely to
    lift it. A ramp that settles under a peak the zone has held never lowers it.

    `met` is whether today's ramp reached the ceiling it ran to, its Peak target or Full saturation if
    lower (the controller's p1_at_peak). A relearning ramp learns its peak from a plateau that has held
    (_held), or from meeting that ceiling, which is the Peak target as set while Auto setpoints is off,
    or SEEK_PCT.
    """
    if learn["outcome"] != "pending" or not learn["ramp"]:
        return learn["outcome"]
    ramp = learn["ramp"]
    top = max(r["settled"] for r in ramp)
    flat = len(ramp) >= PLATEAU_SHOTS and all(r.get("flat") for r in ramp[-PLATEAU_SHOTS:])
    start = learn["ramp_start"] if learn["ramp_start"] is not None else top
    if phase == "P1":
        # Owner, 2026-10-24: a grow's probe reads a shot 9 to 34 minutes after it fires, the drier the
        # coco the later, and its ramps sit flat for a couple of shots before climbing again. Judged
        # mid-ramp, three ramps that went on to reach their target raised CS-404. Only a plateau near a
        # peak the zone has held is decided here; the ramp's end decides the rest.
        if seeking(learn):  # nothing to check it against, so it must hold (SEEK_HOLD_SHOTS)
            peak = _held(learn, start)
        else:
            peak = top if flat and top - start >= MIN_CLIMB_PTS and not _far_under(learn, top) else None
        if peak is not None:
            learn.update(prev_peak=learn["peak"], prev_hold=learn["hold_days"])
            learn.update(outcome="plateau", peak=peak, hold_days=HOLD_DAYS)
    elif phase in ("P2", "P3"):  # the engine ended the ramp itself
        if (learn["pending"] or {}).get("ramp"):
            # The ramp's last shot has not settled, so it waits for it. A grow, 9 Dec 2026: Relearn Peak
            # was pressed as the ramp ended at 87.3%, and the ramp was judged at once on its settled
            # shots. Its last shot, which had lifted the zone from 65.5% to 87%, was 14 minutes old and
            # did not count, so the zone learned 65.5% and its Peak target went down to 66.5%. A zone
            # with a peak to keep lost the same shot. A ramp that meets its target ends as the shot
            # that got it there lands, so judged at once on the shots before, it could never raise the
            # peak. Another grow, 12 Dec 2026, met its 80% target with a last shot that settled at 80.9%, was
            # judged on the 75.1% before it, and kept 78.9%. The next morning's relearn found 84.2%.
            return learn["outcome"]
        end = top if vwc is None else max(top, vwc)
        held = _held(learn, start) if seeking(learn) else None
        if held is not None:  # it held at the last shots the ramp had
            learn.update(prev_peak=None, prev_hold=learn["hold_days"])
            learn.update(outcome="plateau", peak=held, hold_days=HOLD_DAYS)
        elif seeking(learn) and not (met and end - start >= MIN_CLIMB_PTS):
            # Out of shots with no plateau that held, or with one still to hold. Where it stopped may be
            # a probe the water had not reached yet, so nothing is learned and the next ramp tries again.
            learn.update(outcome="suspect", stalled_at=end)
        elif seeking(learn):  # it met the target it ran to, still taking water
            learn.update(outcome="reached", peak=top)
        elif _far_under(learn, end) or (learn["peak"] is None and end - start < MIN_CLIMB_PTS):
            learn.update(outcome="suspect", stalled_at=end)
        elif not ramp[-1].get("flat") and not flat:  # still taking water when the target was met
            learn.update(outcome="reached", peak=max(top, learn["peak"] or 0.0))  # a plateau hold stays in force
        else:
            learn["outcome"] = "short"
            if learn["peak"] is None or top > learn["peak"]:
                learn["peak"] = top
    if learn["outcome"] in ("plateau", "reached", "short"):  # a suspect ramp teaches nothing
        pool = _creep_and_climb(learn["ramp"])
        if pool and pool[1]:  # a climb after a creep still going as the ramp ended
            _pooled_climb(learn, *pool)
        _seed_gain(learn)
    return learn["outcome"]


def _seed_gain(learn):
    """A zone with no gain, after a ramp whose every shot that could teach one (not flat, with room)
    lifted it more than GAIN_MAX a 1% shot (each `steep`): GAIN_MAX, the most believed. Rejected, those
    shots left the zone without a gain, and so without a day plan, for good: a grow from 27 Nov 2026 held
    its maintenance trigger 1.5 points under its peak all day (DEFAULT_BAND_PTS), never stopped them
    for the dryback, and started each day too wet for its first shot to teach anything else. A gain
    under the truth keeps the band narrower than the zone's own, and a later ramp's believable shots
    move it (_settle). A zone that has a gain keeps it: its steep shots are still not believed."""
    if learn["gain"] is None and any(r.get("steep") for r in learn["ramp"]):
        learn["gain"] = GAIN_MAX


def relearn(learn, phase=None):
    """Forget the zone's peak, as a person asked (its Relearn Peak button): the plants or the probe
    changed, and the substrate no longer fills where it did. The zone's next ramp finds the new peak.
    With no peak to measure it against, a ramp that stops taking water, and stays stopped for two more
    shots, is a plateau wherever it stops, and that is the peak from then on (ramp_outcome). A ramp going now (P0, P1) is that ramp. One
    already over (`phase` P2 or P3) is not judged again, because its readings may be from before the
    change, so today's ramp record goes and the next lights-on starts a new one. Until a ramp gives the
    peak the zone is relearning (seeking), and its targets stay out of that ramp's way (p1_target).
    How much a shot lifts the zone (`gain`) and how fast it dries stay: they still hold. Where it
    settles once drained (`settles`) goes with the peak, as the same change moves it."""
    learn.update(peak=None, hold_days=0, prev_peak=None, prev_hold=0, outcome="pending", stalled_at=None,
                 settles=None, top_ups=[])
    if phase in ("P2", "P3"):
        learn.update(ramp=[], pending=None)


def seeking(learn):
    """Relearning: a Relearn Peak press forgot the zone's peak, and no ramp has given it a new one yet.
    A zone that never learned one and was never pressed is not: its first ramp keeps to the operator's
    targets."""
    return learn["peak"] is None and learn["relearned"] is not None


def frozen_reason(learn):
    if learn["outcome"] != "suspect":
        return None
    if learn["peak"] is not None and learn["stalled_at"] is not None and learn["stalled_at"] < learn["peak"] - SUSPECT_DROP_PTS:
        return (f"the ramp ended at {learn['stalled_at']:.1f}%, {learn['peak'] - learn['stalled_at']:.1f} points "
                f"under the peak this zone has held ({learn['peak']:.1f}%): check delivery and the probe")
    if unheld(learn):
        return (f"the ramp relearning its peak ended at {learn['stalled_at']:.1f}% before the moisture held "
                f"for {SEEK_HOLD_SHOTS} more ramp shots, so it learned no peak, and the next ramp tries again")
    return "ramp shots are not lifting VWC: water is not reaching this probe (check the dripper, line and probe)"


def unheld(learn):
    """A suspect relearning ramp that climbed. It ended before a plateau had held (_held), not because
    its shots never lifted the moisture."""
    start, end = learn["ramp_start"], learn["stalled_at"]
    return (learn["outcome"] == "suspect" and seeking(learn) and start is not None and end is not None
            and end - start >= MIN_CLIMB_PTS)


def p1_target(learn, vwc, phase):
    """The P1 target this zone should hold now, or None to leave the operator's value alone."""
    if phase == "P1":
        if learn["outcome"] == "plateau":  # fail over NOW: a target the zone has already met
            return round(min(learn["peak"], vwc) - 0.1, 1)
        if seeking(learn):  # out of the way of the ramp finding the new peak
            return SEEK_PCT
        return None  # never move the target under a ramp that is still climbing
    if seeking(learn):  # lifted for the ramp from lights-on, and left as it is after one that gave no peak
        return SEEK_PCT if phase == "P0" else None
    if learn["peak"] is None or learn["outcome"] == "suspect":
        return None
    return round(working_peak(learn) + (PROBE_STEP_PTS if learn["hold_days"] == 0 else 0.0), 1)


def working_peak(learn):
    """The learned ceiling."""
    return learn["peak"]


def model(learn):
    """ZoneModel once the ceiling, gain and both dryback rates are learned; else None."""
    if None in (learn["peak"], learn["gain"], learn["day_rate"], learn["night_rate"]):
        return None
    if learn["day_n"] < MIN_RATE_DAYS or learn["night_n"] < MIN_RATE_DAYS:
        return None
    return ct.ZoneModel(knee=learn["peak"], gain=learn["gain"], day_rate=learn["day_rate"], night_rate=learn["night_rate"])


def rescue_allows(peak, rescue):
    """The deepest dryback (a relative %, as the P3 dryback target reads) a zone with this `peak` can be
    planned to reach above its rescue level: one whose hold sits RESCUE_ROOM_PTS over it. 0 when the
    rescue sits that close under the peak."""
    if not peak or peak <= 0:
        return 0.0
    return max(0.0, (1.0 - (rescue + RESCUE_ROOM_PTS) / peak) * 100.0)


def day_plan(learn, current, plan_ctx):
    """Today's plan for this zone (curve_tracker.plan_day), or None until the model is complete.
    Its note says when the P3 dryback target is out of reach and what the zone gets instead. A target
    that would end under the rescue level is planned only as deep as the rescue lets the zone go: the
    rescue would stop it there anyway, and maintenance shots then stop no earlier than that needs."""
    m = model(learn)
    if not (m and plan_ctx):
        return None
    target = plan_ctx["dryback_pct"]
    rescue = current["p3_emergency_vwc_threshold"]
    dryback = min(target, rescue_allows(m.knee, rescue))
    recipe = ct.Recipe(0.0, dryback, plan_ctx["p0_wait_min"], plan_ctx["p1_shot_pct"],
                       plan_ctx["p1_gap_min"], current["p2_shot_size"],
                       generative=bool(plan_ctx.get("generative", False)))
    plan = ct.plan_day(m, recipe, plan_ctx["lights_on_h"], plan_ctx["lights_off_h"], plan_ctx["start_vwc"])
    if dryback < target - 0.01:
        ends = plan.peak * (1.0 - target / 100.0)
        plan = dataclasses.replace(plan, note=(
            f"{target:g}% dryback would end at {ends:.1f}%, under the {rescue:g}% rescue level, which "
            f"stops it there: about {min(dryback, plan.achievable_dryback_pct):.0f}% tonight, with "
            f"maintenance shots until {clock(plan.p2_stop_h)}"))
    return recipe, plan


def wanted(learn, current, vwc, phase, plan_ctx):
    """suffix -> value this zone should hold now. {} until something has been learned.

    plan_ctx (optional, needs a complete model) adds the through-the-day schedule of the P2 threshold:
    {lights_on_h, lights_off_h, minutes_since_lights_on, shots_today, dryback_pct, p0_wait_min,
     p1_shot_pct, p1_gap_min, start_vwc, generative}; `generative` (the zone's steering mode, False
    when missing) sets how early maintenance shots may stop for the dryback.
    """
    target = p1_target(learn, vwc, phase)
    if target is None:
        return {}
    if seeking(learn):  # the ramp's ceiling is all it sets until that ramp gives the new peak
        return {"p1_target_vwc": target, "field_capacity": SEEK_PCT}
    want = {"p1_target_vwc": target, "field_capacity": max(40.0, round(target + 2.0, 1))}
    m = model(learn)
    planned = day_plan(learn, current, plan_ctx)
    if planned:
        recipe, plan = planned
        d = ss.desired(m, recipe, plan, current["p2_shot_size"],
                       {"minutes_since_lights_on": plan_ctx["minutes_since_lights_on"],
                        "shots_today": plan_ctx["shots_today"], "feed_ec": 0.0}, ec_seen_max=0.0)
        want["p2_vwc_threshold"] = d["p2_vwc_threshold"]
    else:
        want["p2_vwc_threshold"] = round(working_peak(learn) - _band(learn, current["p2_shot_size"]), 1)
    if learn["settles"] is not None:
        # A zone that settles under its peak once drained (_top_up): one maintenance shot under where it
        # settles, or the reading would fall back under the trigger after every shot. A trigger already
        # lower, as after the planned stop, overnight and through P0, stays as it is.
        under = round(learn["settles"] - _band(learn, current["p2_shot_size"]), 1)
        want["p2_vwc_threshold"] = min(want["p2_vwc_threshold"], under)
    # The rescue level is never moved: the trigger keeps the engine's ladder over it instead.
    want["p2_vwc_threshold"] = max(want["p2_vwc_threshold"],
                                   round(current["p3_emergency_vwc_threshold"] + LADDER_PTS, 1))
    return want


def clock(hour):
    """A plan's clock hour, which may run past midnight (past 24), as "HH:MM"."""
    minutes = round(hour * 60) % 1440
    return f"{minutes // 60:02d}:{minutes % 60:02d}"


def status(learn, enabled, dryback_note=None, p2_stop=None):
    """`dryback_note`: today's plan saying the P3 dryback target is out of reach (day_plan). `p2_stop`:
    when today's plan stops maintenance shots for the dryback, "HH:MM" (the dashboard labels it)."""
    reason = frozen_reason(learn)
    state = "off" if not enabled else "frozen" if reason else "tracking" if model(learn) else "learning"
    return state, {
        "learned_peak": learn["peak"], "gain": learn["gain"], "day_rate": learn["day_rate"],
        "night_rate": learn["night_rate"], "p1_outcome": learn["outcome"], "hold_days": learn["hold_days"],
        "frozen_reason": reason, "last_change": learn["last_change"], "relearning": seeking(learn),
        "dryback_note": dryback_note or None,
        "p2_stop": p2_stop or None,
        "settles": learn["settles"],
    }


def p1_ec_gate(ec, ec_target_p1, ec_target_p2):
    """The engine only leaves P1 on "target reached" once pore EC <= 1.15 x the P1 EC target; above that
    it keeps flushing at the ceiling until max shots. After a PLATEAU that flush is pure runoff, so a P1
    EC target stricter than the zone's own P2 target must not hold the hand-over. Returns the smallest P1
    EC target that lets it through, or None: never above the P2 target, because pore EC over THAT is
    genuinely high and the engine's flush is exactly what is wanted."""
    if ec is None or not ec_target_p1 or not ec_target_p2:
        return None
    need = round(ec / 1.15 + 0.05, 1)
    return need if ec_target_p1 < need <= ec_target_p2 else None
