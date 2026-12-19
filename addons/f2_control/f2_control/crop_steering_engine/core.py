# -*- coding: utf-8 -*-
"""crop_steering_engine.core — the PURE crop-steering decision core.

No Home Assistant, no I/O. A plain function over two dataclasses, unit-testable
offline, so it can run identically inside the f2-control add-on, a standalone
service, a worker, or a test — the host no longer matters.
"""
import dataclasses
import math
from dataclasses import dataclass

PHASES = ("P0", "P1", "P2", "P3")

# Minutes after a shot ends before a pore-EC reading counts as SETTLED. For the first half hour or so
# after a shot the probe reads the fresh feed front and the free water still draining, not the slab
# (seen live: 6-8 mS/cm during the morning ramp on zones whose quiet readings were ~4.5).
# The controller takes a settled reading only this long after the last shot, and an EC correction that
# acts on one waits the same time, so each correction is judged by a reading taken after the last drained.
EC_SETTLE_MIN = 45.0


class Reason(str):
    """decide()'s reason: still exactly the text it always was (logged, published, compared as a
    string), plus WHICH rule produced it (`kind`) and whether that shot may exceed the zone's daily
    budget (`cap_exempt`). Anything that only ever used the text is unaffected."""

    def __new__(cls, text="", kind="idle", cap_exempt=False):
        obj = super().__new__(cls, text)
        obj.kind = kind
        obj.cap_exempt = bool(cap_exempt)
        return obj


# Which shots may take a zone over its daily budget. The budget is a BUDGET, not a wall: routine and
# EC-correction shots stop at it, rescues do not. P1 ramp shots are exempt because the ramp runs in full
# and in order, whatever it is set to: it is bounded by p1_maximum_shots and its shot size, not the budget.
# Kinds that never fire: idle (nothing due), block_high_ec, hold_high_ec, block_daily_cap.
CAP_EXEMPT = {
    "flush_high_ec": True,  # anti-lockout: pore EC at max_ec
    "p0_ec_flush": False,
    "p1_ramp": True,
    "p1_flush": False,  # the ramp is at its ceiling; only EC is keeping P1 open
    "p1_runoff": False,  # past the peak on purpose, to run off: steering, so the budget holds it
    "p2_rescue": True,  # pore EC within 1 of max_ec
    "p2_dilute": False,
    "p2_topup": False,
    "p3_emergency": True,
    "p3_hold": False,  # holds the overnight dryback at its target: steering, not a rescue
    "p2_hold": False,  # the same line, by day, on one valve (dryback_zone): steering, not a rescue
    "watchdog": True,
}


# ============================================================
# PURE DECISION CORE  (no HA, no IO -> unit-testable)
# ============================================================
@dataclass
class ZoneParams:
    p1_target: float            # P1 ramp ceiling (= WC% max)
    p2_threshold: float         # P2 re-water floor (= WC% min, EC-steered)
    p2_shot_size: float
    p1_initial: float
    p1_incr: float
    p1_max_shots: int
    p1_time_between_min: float
    dryback_target: float       # P3 overnight dryback, % below the day's peak, where P3 holds the zone
    #                             (and P0's, when additional_dryback is not given)
    p0_max_wait_min: float
    ec_target_p0: float
    ec_target_p1: float
    ec_target_p2: float
    p3_emergency_floor: float
    p3_emergency_shot: float
    max_daily_volume: float
    field_capacity: float
    max_ec: float
    stacking_on: bool
    watchdog_hours: float = 3.0   # lights-on "no zone starves" backstop (0 = off)
    p2_min_interval_min: float = 10.0   # min minutes between EC-correction shots (flush/dilute/rescue) —
    #                                     anti short-cycle: a no-runoff nibble every tick STACKS EC instead
    #                                     of diluting it (the pump-cycling failure mode). Let each shot drain
    #                                     + re-read before the next. VWC top-ups have their own gap, below.
    p2_time_between_min: float = 0.0    # min minutes from the last shot to a P2 maintenance (top-up) shot, so
    #                                     it soaks down to the probe before moisture is judged again. Judged
    #                                     sooner, the reading has not moved yet and shots stack a minute apart
    #                                     (seen live: three in four minutes). 0 = off, as before.
    p3_time_between_min: float | None = None  # min minutes from the last shot to a P3 shot, rescue or
    #                                     dryback hold, so it soaks down to the probe before moisture is
    #                                     judged again. Without it a zone still reading under the rescue
    #                                     level got another rescue every minute until the water arrived.
    #                                     0 = off. None: as before (a hold waits p2_time_between_min, a
    #                                     rescue waits for nothing).
    p1_min_shots: int = 0           # P1 cannot graduate on "target reached" until this many ramp shots have
    #                                 landed (0 = off). The ramp runs as configured; max shots still bounds it.
    p1_additional_runoff: float = 0.0  # Athena's P1 runoff, % of the substrate: once moisture reaches the
    #                                 ramp's ceiling, P1 keeps firing ramp-sized shots until this much more
    #                                 water has gone through (ZoneSnapshot.p1_runoff_pct), then hands over.
    #                                 0 = off: the ramp ends at the ceiling, as before. Max shots and the
    #                                 daily budget still bound it.
    additional_dryback: float | None = None  # P0 ends once VWC is this % below its lights-on reading:
    #                                 Athena's 1-5% "additional dryback" before the first shot. None: the
    #                                 P3 dryback_target, as before (a P3-sized number that the latest-first-
    #                                 shot time always beat).
    ec_sizing: bool = True          # ramp and maintenance shots are sized by pore EC (ec_adjust). False: they
    #                                 go in as set, for a probe whose EC reads far from the substrate's (a
    #                                 bulk reading against pore-water targets halves every shot). The other EC
    #                                 rules (flushes, dilution, P1's EC check) are not this.
    relearning: bool = False        # the zone's ramp is relearning its peak (the controller's Relearn peak).
    #                                 Its P1 shots go in at the size set whatever pore EC reads, so the ramp
    #                                 that finds the new peak is made of the shots the grower set. On 12 Dec
    #                                 2026 a grow's EC read 1.6 against a P1 target of 5, every ramp shot went in
    #                                 halved, and its relearn took 14 shots over three hours. Its maintenance
    #                                 shots and the other EC rules are not this.


@dataclass
class ZoneSnapshot:
    vwc: float
    ec: float | None            # None = unavailable/stale; never substitute a low reading
    phase: str                  # 'P0'..'P3'
    peak_vwc: float
    dryback_pct: float
    dryback_rate: float         # %/h
    shot_count: int
    phase_minutes: float
    minutes_since_shot: float
    daily_vol: float
    ec_smooth: float | None
    lights_on: bool
    lights_just_on: bool
    hours_to_lights_on: float
    hours_to_lights_off: float
    uptime_min: float
    feed_ec: float = 3.0          # the feed's EC, for the dilutive-flush tests; the controller reads none
    new_grow_day: bool = False    # wall-clock fallback: True when in the lights-on window AND the daily
    #                               budget has NOT yet been reset for THIS grow-day (photoperiod).
    ec_settled: float | None = None  # pore EC read >= EC_SETTLE_MIN after the last shot (or the last such
    #                                  reading, held while shots come closer together). When given, EVERY
    #                                  EC rule uses it instead of `ec`; None = fall back to `ec` as before.
    steering_held: bool = False   # the caller holds routine steering (a grow-strategy plan that is held,
    #                               stale or missing): only the water-safety rules fire, the P3 emergency
    #                               and the watchdog. Phases still move.
    dryback_vwc: float | None = None  # zones one valve waters together each dry back from their own peak
    #                                   (owner, 27 Nov 2026): the reading of the zone furthest into its own
    #                                   dryback, whose own peak and dryback are then peak_vwc and
    #                                   dryback_pct. P0's and P3's relative rules go by it, the absolute
    #                                   ones by `vwc`, the room's reading. None: the zone's own, `vwc`.
    dryback_zone: int | None = None   # that zone's number, for the reasons; None on a zone's own valve
    p1_at_peak: bool = False      # this P1 has had a reading at the ramp's ceiling (the caller remembers it
    #                               until P1 ends). With additional runoff on, moisture draining back under
    #                               the ceiling between its shots does not start the ramp again.
    p1_runoff_pct: float = 0.0    # the water put through this P1 since that reading, % of the substrate: the
    #                               additional runoff so far, from what each shot delivered.
    hold_unshown: bool = False    # the last dryback hold shot hasn't shown on the probe it went by (on one
    #                               valve, that zone's own): its reading hasn't risen since. The next hold
    #                               waits for it, so shots a slow probe can't see yet don't stack up. The
    #                               caller watches the reading and forgets the shot at the next ramp.


def p0_dryback(p: ZoneParams) -> float:
    """How far below its lights-on reading P0 lets a zone dry before the ramp starts."""
    return p.dryback_target if p.additional_dryback is None else p.additional_dryback


# The additional runoff counts as through once less than this is left of it, % of the substrate: no runoff
# shot is smaller, and a shot cut short by a few seconds does not leave a sliver of one to fire.
RUNOFF_DONE_PCT = 0.25


def p1_ceiling(p: ZoneParams) -> float:
    """PURE. Where the ramp stops: the peak VWC target, or full saturation where that is lower."""
    return min(p.p1_target, p.field_capacity)


def p1_runoff_left(s: ZoneSnapshot, p: ZoneParams) -> float | None:
    """PURE. How much of P1's additional runoff is still to go through, % of the substrate. None with it
    off. 0 once it is through (within RUNOFF_DONE_PCT), and once the daily budget is spent: a runoff shot
    is not exempt from the budget (CAP_EXEMPT), so the ramp then ends as it would without one."""
    if not p.p1_additional_runoff or p.p1_additional_runoff <= 0:
        return None
    left = p.p1_additional_runoff - max(0.0, s.p1_runoff_pct or 0.0)
    if left < RUNOFF_DONE_PCT or s.daily_vol >= p.max_daily_volume:
        return 0.0
    return left


def p1_peak_reached(s: ZoneSnapshot, p: ZoneParams) -> bool:
    """PURE. Is this P1 at its peak: moisture at the ramp's ceiling now, or, with additional runoff on, at
    any reading since P1 began (p1_at_peak). Between runoff shots the free water drains and the reading
    falls back under the ceiling, which must not start the ramp again. Without additional runoff it is
    the reading now, as it always was."""
    if s.vwc >= p1_ceiling(p):
        return True
    return bool(s.p1_at_peak) and p1_runoff_left(s, p) is not None


def _runoff_words(s: ZoneSnapshot, p: ZoneParams) -> str:
    """decide()'s words for P1's additional runoff when the ramp hands over: "P1 runoff 5.0/5%", and
    " cut at daily budget" when the budget ended it before it was through."""
    done = max(0.0, s.p1_runoff_pct or 0.0)
    cut = p.p1_additional_runoff - done >= RUNOFF_DONE_PCT
    return f"P1 runoff {done:.1f}/{p.p1_additional_runoff:g}%" + (" cut at daily budget" if cut else "")


def p3_gaps(p: ZoneParams) -> tuple[float, float]:
    """PURE. The minutes a P3 shot waits after the last shot: (dryback hold, rescue). Both are the P3
    time between shots; without one, a hold waits the P2 time between shots and a rescue nothing."""
    if p.p3_time_between_min is None:
        return p.p2_time_between_min, 0.0
    return p.p3_time_between_min, p.p3_time_between_min


def dryback_reading(s: ZoneSnapshot) -> float:
    """The reading P0's and P3's relative rules compare with the peak they dry back from: in a room
    whose zones share one valve, the zone furthest into its own dryback (`dryback_vwc`), else `vwc`."""
    return s.vwc if s.dryback_vwc is None else s.dryback_vwc


def _zone_tag(s: ZoneSnapshot) -> str:
    """ " Z2" after a reason that went by one zone of several on one valve (dryback_zone), else ""."""
    return "" if s.dryback_zone is None else f" Z{s.dryback_zone}"


def p3_hold_level(s: ZoneSnapshot, p: ZoneParams) -> float | None:
    """The VWC P3 holds a zone at overnight: the day's peak less the P3 dryback target, a relative %
    (a 30% dryback from an 86.5% peak ends at 60.55%). None until a peak has been seen."""
    return s.peak_vwc * (1.0 - p.dryback_target / 100.0) if s.peak_vwc > 0 else None


def ec_scale(ec: float | None, target: float) -> float:
    """PURE. The factor ec_adjust sizes a shot by: pore EC against its phase's EC target. 1.0 without a
    usable reading or target, and from 0.8 to 1 times the target."""
    if ec is None or not math.isfinite(ec) or target <= 0:
        return 1.0
    r = ec / target
    if r > 1.5:
        return 2.0
    if r > 1.2:
        return 1.5
    if r > 1.0:
        return 1.2
    if r < 0.5:
        return 0.5
    if r < 0.8:
        return 0.7
    return 1.0


def ec_adjust(size: float, ec: float | None, target: float) -> float:
    """Scale a shot by pore-EC vs target: high EC -> bigger (dilute), low EC -> smaller (conserve)."""
    return size * ec_scale(ec, target)


# How decide() says a shot EC sized (ec_sized), by its factor: where EC is against the target, and what
# that did to the shot. log_words puts it in plain words; a grower set the size and sees another go in.
EC_SIZED = {
    2.0: ("over 1.5x", "doubled"),
    1.5: ("over 1.2x", "raised"),
    1.2: ("over", "raised"),
    0.7: ("under 0.8x", "cut"),
    0.5: ("under half", "halved"),
}


def ec_sized(size: float, ec: float | None, target: float) -> str:
    """PURE. decide()'s note on a shot set to `size` that EC sized (ec_adjust), as
    "EC 0.62 under half the 5 target: 5% halved to 2.5%"; "" when it goes in as set."""
    factor = ec_scale(ec, target)
    if factor == 1.0:
        return ""
    where, done = EC_SIZED[factor]
    return f"EC {round(ec, 2):g} {where} the {target:g} target: {size:g}% {done} to {round(size * factor, 1):g}%"


def _as_set_note(size: float, ec: float | None, target: float) -> str:
    """decide()'s note on a relearning ramp's shot (ZoneParams.relearning) that EC sizing would have
    changed, which goes in as set, as " | EC 1.6 under half the 5 target: 6% as set while relearning".
    "" when sizing would have left it as set too."""
    factor = ec_scale(ec, target)
    if factor == 1.0:
        return ""
    where, _done = EC_SIZED[factor]
    return f" | EC {round(ec, 2):g} {where} the {target:g} target: {size:g}% as set while relearning"


def _ec_note(size: float, ec: float | None, target: float) -> str:
    """ec_sized as a segment of decide()'s reason, after the rule that fired: " | EC ...", or ""."""
    note = ec_sized(size, ec, target)
    return f" | {note}" if note else ""


def ec_sizing(s: ZoneSnapshot, p: ZoneParams) -> dict | None:
    """PURE. How pore EC sizes this zone's routine shots now (ec_adjust), for the dashboard beside the
    sizes they are set to: the reading decide() uses (the settled one when there is one) and, for the
    ramp (P1) and maintenance (P2) shots, their EC target and the factor it gives (1, as set, for a
    relearning ramp's). None without a usable reading: every shot then goes in as set."""
    settled = s.ec_settled is not None and math.isfinite(s.ec_settled)
    ec = s.ec_settled if settled else s.ec
    if ec is None or not math.isfinite(ec):
        return None
    sized = ec if p.ec_sizing else None  # switched off: every shot goes in as set
    return {
        "ec": round(ec, 2),
        "P1": {"target": p.ec_target_p1, "scale": ec_scale(None if p.relearning else sized, p.ec_target_p1)},
        "P2": {"target": p.ec_target_p2, "scale": ec_scale(sized, p.ec_target_p2)},
    }


def decide(s: ZoneSnapshot, p: ZoneParams):
    """PURE control step. Returns (new_phase, new_p2_threshold, fire, size, reason).

    Mirrors the distilled algorithm: phase transition -> EC steering (P2) ->
    irrigation decision -> the cap/EC safety subset. Gate checks that need live HA
    (holds, refills, zone-enable) are applied in the IO shell.

    `reason` is a Reason: the same text as always, plus `.kind` (the rule that produced it) and
    `.cap_exempt` (whether this shot may exceed the daily budget; see CAP_EXEMPT).
    """
    phase = s.phase
    p2_thr = p.p2_threshold
    treason = ""
    # Every EC rule reads the SETTLED pore EC when the caller supplies one (see EC_SETTLE_MIN): a raw
    # reading taken minutes after a shot is the feed front passing the probe, not the slab.
    settled = s.ec_settled is not None and math.isfinite(s.ec_settled)
    ec = s.ec_settled if settled else s.ec
    ec_known = ec is not None and math.isfinite(ec)
    sized_by = ec if p.ec_sizing else None  # what ec_adjust sizes a routine shot by; None: as set

    # ---- PHASE TRANSITIONS (checked before irrigation) ----
    if not s.lights_on and phase != "P3":
        phase, treason = "P3", "lights-off -> P3"
    elif phase == "P3" and (s.lights_just_on or (s.lights_on and s.new_grow_day)):
        why = "lights-on -> P0" if s.lights_just_on else "new grow-day -> P0 (missed light edge)"
        phase, treason = "P0", why
    elif phase in ("P1", "P2") and s.lights_on and s.new_grow_day:
        # Still in yesterday's daytime phases when a new photoperiod has begun (the controller was not
        # running across lights-off, or the schedule moved): today starts at P0 with its own budget and
        # counters, instead of carrying yesterday's spent budget through the whole day.
        phase, treason = "P0", "new grow-day -> P0 (reset)"
    elif phase == "P0":
        # Only a zone under its rescue level skips the morning dryback. The night's dryback ends well
        # under the daytime maintenance trigger on any Athena-style plan (a 35% dryback from a 65% peak
        # ends near 42%, under a 60% trigger), so a test against the trigger skipped P0 every morning.
        if s.vwc < p.p3_emergency_floor:
            phase, treason = "P1", f"P0 bypass VWC {s.vwc:.0f}<rescue {p.p3_emergency_floor:.0f}"
        elif s.dryback_pct >= p0_dryback(p):
            phase, treason = "P1", f"P0 dryback done {s.dryback_pct:.1f}%{_zone_tag(s)}"
        elif s.phase_minutes >= p.p0_max_wait_min:
            phase, treason = "P1", f"P0 timeout {s.phase_minutes:.0f}min"
    elif phase == "P1":
        # Ramp to the ACHIEVABLE ceiling, graduate once pore EC is flushed back to band.
        p1_ceiling = min(p.p1_target, p.field_capacity)
        # P1 is the ramp AS CONFIGURED and ends only when the ramp is complete: target reached (with the
        # minimum shots in and any additional runoff through) or the maximum shots delivered. There is
        # deliberately NO time-based exit - a zone gate-blocked before or during the ramp (a refill, a
        # hold) waits in P1 and resumes; phases always run in order. Lights-off -> P3 (above) is the
        # only other way out.
        min_in = s.shot_count >= p.p1_min_shots
        # Additional runoff off (None), every test below is the reading against the ceiling, as always.
        left = p1_runoff_left(s, p)
        top = p1_peak_reached(s, p)
        if top and not left and ec_known and ec <= p.ec_target_p1 * 1.15 and min_in:
            phase, treason = "P2", (
                f"P1 recovered {s.vwc:.0f}>={p1_ceiling:.0f} EC ok {ec:.1f}" if left is None
                else f"{_runoff_words(s, p)} EC ok {ec:.1f}")
        elif not ec_known and top and not left and s.shot_count > 0 and min_in:
            # Do not claim EC recovery or keep watering an already-full slab blindly.
            phase, treason = "P2", (
                "P1 VWC recovered after watering, EC unknown (flush unverified)" if left is None
                else f"{_runoff_words(s, p)}, EC unknown (flush unverified)")
        elif s.shot_count >= p.p1_max_shots:
            phase, treason = "P2", f"P1 max shots {s.shot_count}/{p.p1_max_shots}"
        elif top and min_in and s.daily_vol >= p.max_daily_volume:
            # The ramp is complete and only pore EC holds P1 open, but the flush it wants is not exempt
            # from the daily budget, which is spent: staying would hold the zone here with nothing to fire.
            phase, treason = "P2", "P1 complete at ceiling, EC flush over daily budget"
    elif phase == "P2":
        # predictive P3: only if starting dryback NOW would finish by lights-on.
        if s.uptime_min >= 10 and s.vwc >= p.p3_emergency_floor and s.hours_to_lights_off <= 3.0:
            rate = s.dryback_rate if (s.dryback_rate and s.dryback_rate > 0) else 0.1
            # Target is relative % of detected peak; measured rate is VWC
            # percentage points/hour. Predict only the still-needed point drop.
            target_vwc = s.peak_vwc * (1.0 - p.dryback_target / 100.0)
            remaining_points = max(0.0, dryback_reading(s) - target_vwc)
            hours_needed = remaining_points / rate if s.peak_vwc > 0 else float("inf")
            if hours_needed <= 12 and s.hours_to_lights_on <= hours_needed:
                phase, treason = "P3", f"predictive P3 (need {hours_needed:.1f}h, {s.hours_to_lights_on:.1f}h to on)"

    # ---- EC STEERING (P2) ----
    # The IO shell (f2-control add-on) owns the P2 EC-steer: it steps a persisted
    # ec_offset (EC Stacking) and bakes it into p.p2_threshold
    # BEFORE calling decide(). Applying a second ec_smooth-based nudge here would
    # double-correct the operator's tuned offset, so p2_thr just tracks that offset
    # threshold. (clamped lo/hi inside the shell.)

    # ---- IRRIGATION DECISION (priority order) ----
    fire, size, ir, kind = False, 0.0, "", "idle"

    # anti short-cycle: an EC-correction shot must drain + re-read before the next, else small no-runoff
    # shots STACK EC instead of diluting it (the pump-cycling-every-minute failure mode seen live).
    # Judged on a SETTLED reading it also waits for the next settled one: a held value cannot see what the
    # last correction did, and re-firing on it would flush every few minutes for ever.
    ec_gap = max(p.p2_min_interval_min, EC_SETTLE_MIN) if settled else p.p2_min_interval_min
    ec_gap_ok = s.minutes_since_shot >= ec_gap
    settle_ok = not settled or s.minutes_since_shot >= EC_SETTLE_MIN
    # an EC correction also needs water that can dilute: feed below pore EC, and room left in the slab
    flush_ok = ec_known and s.feed_ec < ec and s.vwc < p.field_capacity - 2.0

    # PRIORITY 1 — ANTI-LOCKOUT: high pore EC FLUSHES in ANY phase, never locks out. While steering is held
    # the flush waits too (it steers to max_ec, a setpoint the plan manages); the blocks below still apply.
    if ec_known and ec >= p.max_ec:
        if not flush_ok:
            why = "feed not dilutive" if s.feed_ec >= ec else "slab saturated"
            reason = treason + (" | " if treason else "") + f"BLOCK high EC {ec:.1f}, {why} (self-clears)"
            return phase, round(p2_thr, 1), False, 0.0, Reason(reason, "block_high_ec")
        if ec_gap_ok:
            if not s.steering_held:
                excess = max(ec - p.max_ec, 0.0)
                size = p.p2_shot_size * (1.5 + min(excess, 3.0) * 0.3)
                fire, ir, kind = True, f"FLUSH high EC {ec:.1f}>={p.max_ec:.1f} (anti-lockout)", "flush_high_ec"
        else:
            # over the ceiling but a flush just fired — hold this tick so it can drain (no machine-gun, no normal shot)
            reason = treason + (" | " if treason else "") + f"HOLD high EC {ec:.1f}, flush draining ({s.minutes_since_shot:.0f}/{ec_gap:.0f}min)"
            return phase, round(p2_thr, 1), False, 0.0, Reason(reason, "hold_high_ec")

    # PRIORITY 2 — normal per-phase rules. While steering is held only the P3 emergency runs: a held plan
    # stops the steering, never the water-safety rules (the watchdog below runs either way).
    if not fire and not s.steering_held:
        if phase == "P0":
            # P0 is the morning dryback: it fires only a genuine EC flush, gated like every other flush.
            if (ec_known and p.ec_target_p0 > 0 and ec / p.ec_target_p0 > 2.5
                    and flush_ok and ec_gap_ok):
                fire, size, ir, kind = True, 10.0, f"P0 EC flush {ec:.1f}", "p0_ec_flush"
        elif phase == "P1":
            p1_ceiling = min(p.p1_target, p.field_capacity)
            ec_high = ec_known and ec > p.ec_target_p1 * 1.15 and flush_ok
            # Past the peak with additional runoff still to go through, each shot is a runoff shot: the
            # ramp's next size, spaced like the ramp, never more than is left. It does not need room in
            # the slab, as a flush does: running off is what it is for.
            left = p1_runoff_left(s, p)
            runoff = bool(left) and p1_peak_reached(s, p)
            ramp = s.vwc < p1_ceiling and not runoff
            if s.minutes_since_shot >= p.p1_time_between_min and (ramp or runoff or (ec_high and settle_ok)):
                raw = min(p.p1_initial + p.p1_incr * s.shot_count,
                          p.p1_initial + p.p1_incr * p.p1_max_shots)
                if runoff:
                    ir, kind = (f"P1 runoff shot {s.p1_runoff_pct:.1f}/{p.p1_additional_runoff:g}% "
                                f"(peak {p1_ceiling:.0f} reached)", "p1_runoff")
                elif ramp:
                    ir, kind = f"P1 ramp VWC {s.vwc:.0f}<{p1_ceiling:.0f}", "p1_ramp"
                else:
                    ir, kind = f"P1 flush/runoff EC {ec:.1f} (at ceiling {p1_ceiling:.0f})", "p1_flush"
                ramp_by = None if p.relearning else sized_by  # a relearning ramp's shots go in as set
                fire, size = True, ec_adjust(raw, ramp_by, p.ec_target_p1)
                if runoff and size > left:
                    size = left  # the last runoff shot puts through only what is left of it
                else:
                    ir += _ec_note(raw, ramp_by, p.ec_target_p1)
                    if p.relearning:
                        ir += _as_set_note(raw, sized_by, p.ec_target_p1)
        elif phase == "P2":
            topup = s.vwc < p2_thr and s.minutes_since_shot >= p.p2_time_between_min
            if ec_known and ec >= p.max_ec - 1.0:
                if flush_ok and ec_gap_ok:
                    fire, size, ir, kind = True, p.p2_shot_size * 1.5, f"P2 rescue flush EC {ec:.1f}", "p2_rescue"
                elif topup:
                    fire, size, ir, kind = True, ec_adjust(p.p2_shot_size, sized_by, p.ec_target_p2), f"P2 top-up VWC {s.vwc:.0f}<{p2_thr:.0f}", "p2_topup"
                    ir += _ec_note(p.p2_shot_size, sized_by, p.ec_target_p2)
            elif ec_known and p.ec_target_p2 > 0 and ec / p.ec_target_p2 > 1.2 and flush_ok and ec_gap_ok:
                fire, size, ir, kind = True, p.p2_shot_size * 1.5, f"P2 dilute EC {ec:.1f}", "p2_dilute"
            elif topup:
                fire, size, ir, kind = True, ec_adjust(p.p2_shot_size, sized_by, p.ec_target_p2), f"P2 top-up VWC {s.vwc:.0f}<{p2_thr:.0f}", "p2_topup"
                ir += _ec_note(p.p2_shot_size, sized_by, p.ec_target_p2)
    # A rescue, like every P3 shot, waits the P3 time between shots after the last shot: judged sooner,
    # the reading has not moved yet and rescues stack a minute apart.
    hold_gap, rescue_gap = p3_gaps(p)
    if (not fire and phase == "P3" and s.vwc < p.p3_emergency_floor
            and s.minutes_since_shot >= rescue_gap):
        fire, size, ir, kind = True, p.p3_emergency_shot, f"P3 emergency VWC {s.vwc:.0f}<{p.p3_emergency_floor:.0f}", "p3_emergency"
    # P3 holds the overnight dryback at its target instead of letting a fast night dry on to the rescue
    # level: a rescue-sized shot each time the zone dries to the hold level, the P3 time between shots
    # apart. The P2 early move to P3 only ever starts the dryback sooner; this is what stops it. It
    # steers, so a held plan stops it and the daily budget holds it (CAP_EXEMPT); the rescue stays the
    # floor beneath it. A hold shot the probe hasn't shown yet holds the next one back (hold_unshown):
    # one grow's probe showed none of a night's hold shots for over 4 hours, and 11 went in, one every 32
    # minutes, before it rose from 52.9% to 87% (9 Dec 2026). The rescue never waits for it.
    hold, dried = p3_hold_level(s, p), dryback_reading(s)
    if (not fire and phase == "P3" and not s.steering_held and hold is not None and dried < hold
            and s.minutes_since_shot >= hold_gap and not s.hold_unshown):
        why = (f"P3 hold dryback VWC {dried:.1f}<{hold:.1f} ({p.dryback_target:g}% of peak {s.peak_vwc:.1f})"
               f"{_zone_tag(s)}")
        fire, size, ir, kind = True, p.p3_emergency_shot, why, "p3_hold"
    # On one valve (dryback_zone) the same line holds by day. P2's trigger goes by the room's reading and
    # its peak, so a zone that dries back faster than the others passed its own line in the afternoon,
    # and P3 then watered it back up at lights-off: a grow's zone, peaking at 97.1% while the room's reading
    # peaked at 80.9%, came into the night at 56.7%, 11 points under its own 68% line (9 Dec 2026). Now
    # the first zone to reach its own line waters them all in P2 too, as in P3 and P0, so none dries
    # back further than asked. A zone on its own valve is measured from one peak day and night already.
    if (not fire and phase == "P2" and s.dryback_zone is not None and not s.steering_held
            and hold is not None and dried < hold and s.minutes_since_shot >= hold_gap
            and not s.hold_unshown):
        why = (f"P2 hold dryback VWC {dried:.1f}<{hold:.1f} ({p.dryback_target:g}% of peak {s.peak_vwc:.1f})"
               f"{_zone_tag(s)}")
        fire, size, ir, kind = True, p.p3_emergency_shot, why, "p2_hold"

    # PRIORITY 3 — LIGHTS-ON WATERING WATCHDOG: backstop so no enabled zone ever starves. Never in P0: at
    # lights-on the whole night counts as "no water", and P0 is the dryback the day is meant to start with.
    watchdog_due = (p.watchdog_hours > 0 and s.lights_on and phase != "P0"
                    and s.minutes_since_shot > p.watchdog_hours * 60.0 and s.vwc < p2_thr)
    watchdog_ir = f"WATCHDOG {s.minutes_since_shot / 60.0:.1f}h no water (VWC {s.vwc:.0f}<{p2_thr:.0f})"
    if not fire and watchdog_due:
        fire, size, ir, kind = True, p.p2_shot_size, watchdog_ir, "watchdog"

    # ---- SAFETY: daily cap is a BUDGET, not a wall — exemptions are by kind (CAP_EXEMPT) ----
    if fire and not CAP_EXEMPT[kind] and s.daily_vol >= p.max_daily_volume:
        if watchdog_due:
            # The routine shot is over budget, but the zone has had no water for watchdog_hours in
            # daylight and sits under its re-water threshold: it gets the watchdog's cap-exempt shot,
            # not nothing (seen live: a zone left dry from 14:06 to lights-off behind a spent budget).
            fire, size, ir, kind = True, p.p2_shot_size, watchdog_ir + ", over the daily budget", "watchdog"
        else:
            fire, ir, kind = False, f"BLOCK daily-cap {s.daily_vol:.0f}/{p.max_daily_volume:.0f}L (budget, emergencies exempt)", "block_daily_cap"

    reason = treason + (" | " if (treason and ir) else "") + ir
    if not ec_known:
        reason += (" | " if reason else "") + "EC unknown: base VWC watering, salt protection unverified"
    return phase, round(p2_thr, 1), fire, round(size, 1), Reason(reason, kind, fire and CAP_EXEMPT.get(kind, False))


def next_shot_size(s: ZoneSnapshot, p: ZoneParams) -> float:
    """PURE. The size of this zone's next routine shot, % of substrate, as decide() would size it now:
    in P0 the ramp's first shot; in P1 its next ramp shot (or runoff shot, past the peak with additional
    runoff to go through), or a maintenance shot once the ramp is done (at its ceiling, or every ramp shot
    in); in P2 a maintenance shot; in P3 a rescue-sized one. For planning water (a reservoir refilled
    before it runs short), not a forecast of when it fires; EC corrections and flushes are left out."""
    settled = s.ec_settled is not None and math.isfinite(s.ec_settled)
    ec = (s.ec_settled if settled else s.ec) if p.ec_sizing else None
    ramp_ec = None if p.relearning else ec  # a relearning ramp's shots go in as set
    if s.phase in ("P0", "P1"):
        count = s.shot_count if s.phase == "P1" else 0
        ceiling = min(p.p1_target, p.field_capacity)
        left = p1_runoff_left(s, p) if s.phase == "P1" else None
        if count < p.p1_max_shots and left and p1_peak_reached(s, p):
            raw = min(p.p1_initial + p.p1_incr * count, p.p1_initial + p.p1_incr * p.p1_max_shots)
            return min(ec_adjust(raw, ramp_ec, p.ec_target_p1), left)
        if count < p.p1_max_shots and (s.phase == "P0" or s.vwc < ceiling):
            raw = min(p.p1_initial + p.p1_incr * count, p.p1_initial + p.p1_incr * p.p1_max_shots)
            return ec_adjust(raw, ramp_ec, p.ec_target_p1)
        return ec_adjust(p.p2_shot_size, ec, p.ec_target_p2)
    if s.phase == "P2":
        return ec_adjust(p.p2_shot_size, ec, p.ec_target_p2)
    return p.p3_emergency_shot


def waiting_for(s: ZoneSnapshot, p: ZoneParams) -> list:
    """PURE. What would move this zone next, by the rules decide() applies, and what they compare.

    A list of conditions; whichever comes first acts. Each is {"rule", "shot", "to"} (a shot, or the
    phase it leads to) with a reading test {"metric": "vwc"|"ec", "op", "value", "now"}, a wait
    {"in_min"}, or both when a shot needs both. The EC reading is the settled one when there is one,
    as decide() uses. In P1 with additional runoff on, `p1_done` also carries what is left of it
    (`runoff_left`) and whether the peak is reached: the ramp then ends only once both hold, and past
    the peak the next shot is `p1_runoff`. In P3, `p3_hold` carries `unshown` while the last hold shot
    hasn't shown on its probe (hold_unshown): the next one waits for it. In P2 on one valve
    (dryback_zone), `p2_hold` is the same line by day. A held plan (steering_held)
    leaves out the routine shots it stops. It says what the engine checks, not what will happen: the controller's gates (switches,
    feed water, the daily water limit), the EC flush and rescue rules, the watchdog and P2's early move
    to P3 in the last three hours before lights-off are not in it, and nothing is forecast.
    """
    settled = s.ec_settled is not None and math.isfinite(s.ec_settled)
    ec = s.ec_settled if settled else s.ec
    ec_known = ec is not None and math.isfinite(ec)
    items = []

    def add(rule, shot=False, to=None, metric=None, op=None, value=None, now=None, in_min=None, **extra):
        item = {"rule": rule, "shot": shot, "to": to}
        if metric is not None:
            item.update(metric=metric, op=op, value=round(value, 2),
                        now=None if now is None else round(now, 2))
        if in_min is not None:
            item["in_min"] = round(max(0.0, in_min), 1)
        item.update(extra)
        items.append(item)

    if s.phase == "P0":
        add("p0_timeout", to="P1", in_min=p.p0_max_wait_min - s.phase_minutes)
        add("p0_bypass", to="P1", metric="vwc", op="<", value=p.p3_emergency_floor, now=s.vwc)
        if s.peak_vwc > 0:
            add("p0_dryback", to="P1", metric="vwc", op="<=",
                value=s.peak_vwc * (1.0 - p0_dryback(p) / 100.0), now=dryback_reading(s),
                **({} if s.dryback_zone is None else {"zone": s.dryback_zone}))
    elif s.phase == "P1":
        ceiling = min(p.p1_target, p.field_capacity)
        # Additional runoff (None: off). Past the peak with some still to go through, the next shot is a
        # runoff shot, which waits only the time between P1 shots: no reading test.
        left = p1_runoff_left(s, p)
        top = p1_peak_reached(s, p)
        if s.shot_count < p.p1_max_shots and not s.steering_held:
            if left and top:
                add("p1_runoff", shot=True, in_min=p.p1_time_between_min - s.minutes_since_shot,
                    runoff=round(p.p1_additional_runoff, 2), runoff_done=round(max(0.0, s.p1_runoff_pct), 2),
                    runoff_left=round(left, 2))
            else:
                add("p1_ramp", shot=True, metric="vwc", op="<", value=ceiling, now=s.vwc,
                    in_min=p.p1_time_between_min - s.minutes_since_shot)
        # With no EC reading the ramp ends only after a shot has gone in.
        shots = p.p1_min_shots if ec_known else max(p.p1_min_shots, 1)
        add("p1_done", to="P2", metric="vwc", op=">=", value=ceiling, now=s.vwc,
            shots_left=max(0, shots - s.shot_count),
            ec_max=round(p.ec_target_p1 * 1.15, 2) if ec_known else None,
            ec_now=round(ec, 2) if ec_known else None,
            # With additional runoff on, the ramp also waits for it to go through once at the peak.
            **({} if left is None else {"runoff": round(p.p1_additional_runoff, 2),
                                        "runoff_left": round(left, 2), "peak_reached": top}))
        add("p1_max_shots", to="P2", shots_left=max(0, p.p1_max_shots - s.shot_count))
    elif s.phase == "P2":
        if not s.steering_held:
            add("p2_topup", shot=True, metric="vwc", op="<", value=p.p2_threshold, now=s.vwc,
                in_min=(p.p2_time_between_min - s.minutes_since_shot
                        if p.p2_time_between_min > 0 else None))
            if ec_known and p.ec_target_p2 > 0:
                add("p2_dilute", shot=True, metric="ec", op=">", value=p.ec_target_p2 * 1.2, now=ec)
            # On one valve, each zone's own dryback line by day too, as decide() holds it.
            hold = p3_hold_level(s, p)
            if s.dryback_zone is not None and hold is not None:
                hold_gap, _rescue_gap = p3_gaps(p)
                add("p2_hold", shot=True, metric="vwc", op="<", value=hold, now=dryback_reading(s),
                    in_min=hold_gap - s.minutes_since_shot if hold_gap > 0 else None,
                    dryback=round(p.dryback_target, 2), peak=round(s.peak_vwc, 1), zone=s.dryback_zone,
                    **({"unshown": True} if s.hold_unshown else {}))
        add("lights_off", to="P3", in_min=s.hours_to_lights_off * 60.0)
    elif s.phase == "P3":
        hold_gap, rescue_gap = p3_gaps(p)
        add("p3_emergency", shot=True, metric="vwc", op="<", value=p.p3_emergency_floor, now=s.vwc,
            in_min=rescue_gap - s.minutes_since_shot if rescue_gap > 0 else None)
        hold = p3_hold_level(s, p)
        if hold is not None and not s.steering_held:
            # `unshown`: the last hold shot hasn't shown on its probe yet, and the next waits for it.
            add("p3_hold", shot=True, metric="vwc", op="<", value=hold, now=dryback_reading(s),
                in_min=hold_gap - s.minutes_since_shot if hold_gap > 0 else None,
                dryback=round(p.dryback_target, 2), peak=round(s.peak_vwc, 1),
                **({} if s.dryback_zone is None else {"zone": s.dryback_zone}),
                **({"unshown": True} if s.hold_unshown else {}))
        add("lights_on", to="P0", in_min=s.hours_to_lights_on * 60.0)
    return items


def pick_sibling(blind_p1_target, healthy):
    """PURE. A blind-probe zone copies the recipe-closest healthy sibling (nearest p1_target;
    tie -> lowest zone). `healthy` = list of (zone, p1_target); returns the zone or None."""
    best = None
    for zone, tgt in healthy:
        dist = abs(tgt - blind_p1_target)
        if best is None or dist < best[0] or (dist == best[0] and zone < best[1]):
            best = (dist, zone)
    return best[1] if best else None


def feed_grace_ok(now_ts, last_good_ts, grace_min):
    """PURE. Is a last-known-good feed-EC reading still inside the grace window (epoch-seconds)?
    True iff last_good_ts is not None AND younger than grace_min minutes. None -> False (fail closed)."""
    if last_good_ts is None:
        return False
    return (now_ts - last_good_ts) < grace_min * 60.0


def cross_zone_outliers(snaps):
    """PURE. snaps: {zone -> ZoneSnapshot|None}. Flag a zone drinking < 40% of the cross-zone median
    daily_vol (median >= 5L). Returns [(zone, reason), …]."""
    vols = [(z, s.daily_vol) for z, s in snaps.items() if s is not None]
    out = []
    if len(vols) >= 2:
        vs = sorted(v for _, v in vols)
        med = vs[len(vs) // 2]
        if med >= 5.0:
            for z, v in vols:
                if v < 0.4 * med:
                    out.append((z, f"Zone {z} {v:.0f}L vs ~{med:.0f}L on the other rows, under-drinking (probe, valve or delivery?)"))
    return out


def detect_vmax(wetup_vwc, min_points=4, plateau_delta=0.6, plateau_runs=2):
    """PURE. Detect a zone's P1 wet-up ceiling (Vmax) from an ordered series of
    post-shot VWC readings during the morning ramp.

    A shot that raises VWC by <= `plateau_delta` points is marginal uptake; once
    `plateau_runs` consecutive marginal shots occur, the substrate has reached its
    field-capacity ceiling. Returns (vmax, confidence in 0..1), or (None, 0.0) when
    there isn't enough data or no plateau yet (still wetting up).

    Advisory only: the caller publishes it as a sensor. It does NOT change any
    irrigation decision in this version.
    """
    pts = [float(v) for v in wetup_vwc if v is not None]
    if len(pts) < min_points:
        return None, 0.0
    deltas = [pts[i + 1] - pts[i] for i in range(len(pts) - 1)]
    run, plateau_at = 0, None
    for i, d in enumerate(deltas):
        if d <= plateau_delta:  # marginal / flat / slight drop
            run += 1
            if run >= plateau_runs:
                plateau_at = i + 1  # point index where the plateau locked
                break
        else:
            run = 0
    if plateau_at is None:
        return None, 0.0
    vmax = max(pts[: plateau_at + 1])
    split = plateau_at - plateau_runs + 1
    early = [d for d in deltas[:split] if d > 0]
    tail = deltas[split : plateau_at + 1]
    early_rate = (sum(early) / len(early)) if early else plateau_delta
    tail_rate = (sum(abs(d) for d in tail) / len(tail)) if tail else 0.0
    contrast = (1.0 - tail_rate / early_rate) if early_rate > 0 else 0.0
    coverage = min(len(pts) / 8.0, 1.0)
    conf = 0.65 * max(0.0, min(1.0, contrast)) + 0.35 * coverage
    return round(vmax, 1), round(max(0.0, min(1.0, conf)), 2)


# clamp ranges for config validation, (lo, hi) per field. Each takes the whole range its Home
# Assistant setting accepts, so the engine never clips a value the setting took (a Maximum EC of 20
# once ran as 15, with CS-401 saying so). What the clamp still catches is a value the setting never
# took, one saved before its range changed or written some other way.
# Maximum EC keeps its floor of 3, and its setting starts there too. Set under the feed's EC, it
# would hold every shot, rescue and watchdog included, while the substrate EC sat between the two
# (PRIORITY 1 in decide), and for good under a probe that reads low.
# The four moisture levels take exactly their setting's range. Their tops are 100: what bounds the
# order between them (the ramp stops at field capacity; the P2 trigger stays at least 1 point
# under the peak and 3 over the rescue level), not a fixed number. A probe reads on its own scale
# (a THC-S in coco peaks in the 80s; Athena's examples put field capacity at 50% and a saturated
# slab at 70%), so only the floors guard, against a slipped digit such as 6.5 for 65; they stay
# where they were, so a room steering low (a peak of 20, a trigger of 15) waters as set.
_PARAM_BOUNDS = {
    "p1_target": (20.0, 100.0), "p2_threshold": (10.0, 100.0),
    "ec_target_p0": (0.5, 20.0), "ec_target_p1": (0.5, 20.0), "ec_target_p2": (0.5, 20.0),
    "dryback_target": (2.0, 80.0), "p3_emergency_floor": (10.0, 65.0),
    "field_capacity": (40.0, 100.0), "max_ec": (3.0, 20.0), "watchdog_hours": (0.0, 12.0),
    "p2_shot_size": (0.5, 30.0), "p1_initial": (0.1, 20.0), "p1_incr": (0.0, 10.0),
    "p1_max_shots": (1.0, 40.0), "p1_time_between_min": (1.0, 120.0),
    "p2_time_between_min": (0.0, 120.0), "p3_time_between_min": (0.0, 120.0),
    "p0_max_wait_min": (5.0, 600.0), "p3_emergency_shot": (0.1, 15.0),
    "max_daily_volume": (0.0, 2000.0), "additional_dryback": (1.0, 40.0),
    "p1_additional_runoff": (0.0, 25.0),
}


def validate_params(p):
    """PURE. Clamp out-of-range params; return (clamped_ZoneParams, [warnings])."""
    warns, fixes = [], {}
    for name, (lo, hi) in _PARAM_BOUNDS.items():
        v = getattr(p, name)
        if v is None:  # an optional knob left unset
            continue
        if v < lo or v > hi:
            nv = max(lo, min(hi, v))
            if name == "p1_max_shots":
                nv = int(nv)
            fixes[name] = nv
            warns.append(f"{name}={v:g} out of [{lo:g},{hi:g}] -> clamped to {nv:g}")
    # the ramp minimum can never exceed the ramp maximum (else P1 could only exit at max shots anyway)
    eff_p1max = int(fixes.get("p1_max_shots", p.p1_max_shots))
    if p.p1_min_shots > eff_p1max:
        fixes["p1_min_shots"] = eff_p1max
        warns.append(f"p1_min_shots={p.p1_min_shots:g} > p1_max_shots={eff_p1max:g} -> clamped to {eff_p1max:g}")
    return (dataclasses.replace(p, **fixes) if fixes else p), warns


# ---- STATUS REPUBLISH helpers (PURE) — reproduce the master sensor.crop_steering_* vocabulary ----
_SYS_UNSAFE = ("over_saturated", "ec_limit_exceeded")
_SYS_WARN = ("approaching_saturation", "approaching_ec_limit", "ec_unknown")


def zone_safety_status(vwc, ec, field_capacity, max_ec):
    """PURE. Per-zone safety label (safe / over_saturated / ec_limit_exceeded /
    approaching_saturation / approaching_ec_limit). vwc/ec may be None (blind)."""
    if vwc is not None and field_capacity and vwc >= field_capacity:
        return "over_saturated"
    if ec is not None and max_ec and ec >= max_ec:
        return "ec_limit_exceeded"
    if vwc is not None and field_capacity and vwc >= field_capacity - 5:
        return "approaching_saturation"
    if ec is not None and max_ec and ec >= max_ec - 1:
        return "approaching_ec_limit"
    if ec is None or not math.isfinite(ec):
        return "ec_unknown"
    return "safe"


def system_safety_status(zone_labels):
    """PURE. Roll per-zone safety labels into (status, unsafe, warning, safe) counts."""
    labels = list(zone_labels)
    unsafe = sum(1 for s in labels if s in _SYS_UNSAFE)
    warning = sum(1 for s in labels if s in _SYS_WARN)
    status = "unsafe" if unsafe else ("warning" if warning else "safe")
    return status, unsafe, warning, max(0, len(labels) - unsafe - warning)


def zone_status_label(phase, fire, blocked, blind, reason=""):
    """PURE. Human one-liner for the per-zone status tile. A zone with no moisture reading (`blind`)
    is said only as that: how it is watered meanwhile is the caller's to say (the controller knows
    whether it copies another zone's shots, runs on a timer or still waits)."""
    if blind:
        return "No moisture reading"
    if blocked:
        return ("Blocked: " + str(blocked))[:80]
    if "BLOCK" in (reason or ""):
        # decide()'s own blocks: the daily water limit, or high EC that a flush can't bring down.
        if "daily-cap" in reason:
            return "Blocked by the daily water limit"
        return "Blocked by high EC" if "high EC" in reason else "Blocked"
    if fire:
        if "P3 hold" in (reason or "") or "P2 hold" in (reason or ""):
            return "Holding dryback"
        return {"P0": "Flushing", "P1": "Refilling", "P2": "Topping up", "P3": "Emergency"}.get(phase, "Watering")
    return {"P0": "Drying back", "P1": "Ramping", "P2": "Optimal", "P3": "Overnight dryback"}.get(phase, "Idle")
