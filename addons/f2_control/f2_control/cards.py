"""What the dashboard's cards for Home Assistant show (Settings → Cards): a room's next event, when its
reservoir needs refilling, and what needs someone. PURE: the controller gathers what they read each pass
and publishes what they return (Controller._publish_cards), on sensors a Markdown card reads.

The cards are like PISTIL's, in PHASE Control's colours, and go straight into Home Assistant. The
next event is whatever comes first, a shot or a phase change, as the top of the Overview's Coming
up. The dashboard draws its grow-day from its own fit of the readings, these go by the controller's
drying rate, so a predicted time can differ from Coming up's by a few minutes."""

import math
import re
from datetime import datetime, timedelta

# The words the dashboard's Coming up uses for a phase change (overview-parts.tsx INTO).
INTO = {
    "P0": "Into P0, the morning dryback",
    "P1": "Into P1, the ramp-up",
    "P2": "Into P2, maintenance",
    "P3": "Into P3, the overnight dryback",
}
# Events this close together, with the same words, are one line: "Zone 1, Zone 2" (Coming up's 10 min).
TOGETHER_S = 600
# A predicted shot further off than this is no prediction worth showing.
LONGEST_H = 24.0


def _minutes(item):
    value = (item or {}).get("in_min")
    try:
        value = float(value)
    except (TypeError, ValueError):
        return None
    return value if math.isfinite(value) else None


def _under(item):
    """The reading is under the condition's level, so its shot waits only for the time between shots."""
    try:
        return float(item["now"]) < float(item["value"])
    except (KeyError, TypeError, ValueError):
        return False


def _dries_to(item, at, rate):
    """When the reading dries down to the condition's level at `rate` points an hour: a prediction,
    None when it can't be one (no reading, not drying)."""
    try:
        drop = float(item["now"]) - float(item["value"])
    except (KeyError, TypeError, ValueError):
        return None
    if not rate or rate <= 0 or not math.isfinite(rate) or drop / rate > LONGEST_H:
        return None
    return at + timedelta(hours=max(0.0, drop) / rate)


def _hold_until(item, at):
    """When a dryback hold shot waiting for its probe to show the last one may go in anyway (the
    controller's `unshown_until`), as a time like `at`, or None: no wait, or a controller that gives
    none, whose waiting hold has no time."""
    if not item.get("unshown"):
        return None
    try:
        until = datetime.fromisoformat(str(item["unshown_until"])).astimezone()
    except (KeyError, TypeError, ValueError):
        return None
    return until if at.tzinfo else until.replace(tzinfo=None)


def zone_events(conditions, at, rate, ramp_shots, watering=True):
    """A zone's next events by what it waits for (crop_steering_engine.waiting_for, worked out at `at`):
    [(when, what, estimate, phase)]. A shot under its level waits out only the time between shots: its
    time is known. One above it comes once the zone dries to it, at `rate` (points an hour): a
    prediction (`estimate`). P0 ends by its longest wait at the latest. `watering` False (the room's
    switch off, or the zone held): no shots, only the move to P1. The lights are the room's
    (next_event's `lights`)."""
    items = [c for c in conditions or [] if isinstance(c, dict)]

    def find(rule):
        return next((c for c in items if c.get("rule") == rule), None)

    def due(item):
        wait = at + timedelta(minutes=_minutes(item) or 0.0)
        until = _hold_until(item, at)  # a hold waiting for its probe, not before that wait ends
        return wait if until is None else max(wait, until)

    events = []
    timer = find("blind_timer")
    if timer:
        if watering:
            events.append((due(timer), "Timer shot", False, None))
        return events
    timeout = find("p0_timeout")
    if timeout:
        first = "First ramp-up shot" if watering else INTO["P1"]
        latest = due(timeout)
        # A zone still at its peak when P1 starts gets no ramp shot (decide()), as the dashboard says too.
        unless = ", unless moisture is still at the peak target" if watering else ""
        events.append((latest, f"{first}, at the latest{unless}", False, "P1"))
        for item in (find("p0_bypass"), find("p0_dryback")):
            if item is None:
                continue
            when = at if _under(item) else _dries_to(item, at, rate)
            if when is not None and when < latest:
                events.append((when, first, not _under(item), "P1"))
        return events
    if not watering:
        return events
    ramp = find("p1_ramp")
    if ramp and _under(ramp):
        events.append((due(ramp), f"Ramp-up shot {int(ramp_shots or 0) + 1}", False, "P1"))
    runoff = find("p1_runoff")  # past the peak, P1's additional runoff: no reading to wait for
    if runoff:
        events.append((due(runoff), "Runoff shot", False, "P1"))
    topup = find("p2_topup")
    if topup:
        if _under(topup):
            events.append((due(topup), "Maintenance shot", False, "P2"))
        else:
            when = _dries_to(topup, at, rate)
            off = _minutes(find("lights_off"))
            if when is not None and (off is None or when < at + timedelta(minutes=off)):
                events.append((max(when, due(topup)), "Maintenance shot", True, "P2"))
    # On one valve, the first zone to reach its own dryback line by day, unless it waits on its probe
    # with no end to the wait given.
    line = find("p2_hold")
    if line and (not line.get("unshown") or _hold_until(line, at) is not None):
        if _under(line):
            events.append((due(line), "Dryback hold shot", False, "P2"))
        else:
            when = _dries_to(line, at, rate)
            off = _minutes(find("lights_off"))
            if when is not None and (off is None or when < at + timedelta(minutes=off)):
                events.append((max(when, due(line)), "Dryback hold shot", True, "P2"))
    rescue, hold = find("p3_emergency"), find("p3_hold")
    if rescue and hold and ((hold.get("value") or 0) <= (rescue.get("value") or 0) or _under(rescue)):
        # decide() checks the rescue first: under its level, or with it at or over where the dryback
        # ends, the next P3 shot is the rescue, never the hold.
        hold = None
    if hold and hold.get("unshown") and _hold_until(hold, at) is None:
        # The last hold shot hasn't shown on its probe, and the next waits for it. A controller that
        # gives no end to that wait leaves no time to give it, and the rescue, which never waits, may
        # come first. One that does gives the hold its time (due).
        hold = None
    on = _minutes(find("lights_on"))
    for item, what in ((hold, "Dryback hold shot"), (rescue, "Rescue shot")):
        if item is None:
            continue
        if _under(item):
            events.append((due(item), what, False, "P3"))
        elif item is rescue and hold is not None:
            continue  # the hold comes first: the rescue level is under it
        else:
            when = _dries_to(item, at, rate)
            if when is not None and (on is None or when < at + timedelta(minutes=on)):
                events.append((max(when, due(item)), what, True, "P3"))
    return events


def next_event(zones, lights, now):
    """The room's next event: the soonest of its zones' (zone_events, as [(name, events)]) and its
    lights' (when, what, phase). Zones with the same event within TOGETHER_S of it are named together,
    "All zones" when that is every zone of several. A time already gone is now: it happens this pass or
    the next. {"at", "what", "who", "estimate", "phase"}, or None with nothing to say."""
    found = []
    for name, events in zones:
        for when, what, estimate, phase in events:
            found.append((max(when, now), what, estimate, phase, name))
    if lights is not None:
        found.append((max(lights[0], now), lights[1], False, lights[2], "Room"))
    if not found:
        return None
    found.sort(key=lambda event: event[0])
    at, what, estimate, phase, name = found[0]
    names = [name]
    for when, other, guess, _phase, who in found[1:]:
        if other == what and who not in names and who != "Room" and (when - at).total_seconds() <= TOGETHER_S:
            names.append(who)
            estimate = estimate or guess
    several = len(zones) > 1
    who = "All zones" if several and len(names) == len(zones) else ", ".join(names)
    return {"at": at, "what": what, "who": who, "estimate": estimate, "phase": phase}


# ---- the reservoir's refill (the dashboard's lib/refill-estimate.ts, the same steps) ----
DAY_S = 86_400
STEP_S = 15 * 60
STEPS = DAY_S // STEP_S
# A rise this big from one quarter-hour to the next is a refill, by hand or not: not use.
REFILL_RISE_PCT = 3.0
# The recorded level must reach back at least this far, counting the level held from before the day.
LEAST_HISTORY_S = 20 * 3600
# A day's use under this, % of the reservoir, is too little to estimate from.
LEAST_USE_PCT = 0.5
# No estimate reaches past this: it says "more than 30 days".
LONGEST_S = 30 * DAY_S


def refill_estimate(readings, current, threshold, now):
    """When the reservoir's level reaches `threshold` %, from `readings` (its recorded level, [(epoch
    seconds, %)], any order) and the level now, all at epoch seconds `now`: the last 24 hours as
    quarter-hour medians, a refill's rise left out, played forward from now in the same daily pattern.
    (at, per_day, reason): `at` is `now` once it is there, math.inf past LONGEST_S, None when it can't
    be told, and then `reason` says why."""
    if current is None:
        return None, None, "The level reads nothing."
    start = now - DAY_S
    day = sorted((r for r in readings if start <= r[0] <= now), key=lambda r: r[0])
    # Home Assistant records a change, not a level that holds still: the level in force before the day
    # counts as recorded (a grow, 5 Nov 2026, watered only in its morning ramp).
    first = min((r[0] for r in readings if r[0] <= now), default=math.inf)
    if first > now - LEAST_HISTORY_S:
        return None, None, "It needs about a day of recorded level first."
    before = [r for r in readings if r[0] < start]
    last = max(before, key=lambda r: r[0])[1] if before else None
    used, i = [], 0
    for n in range(STEPS):
        end, within = start + (n + 1) * STEP_S, []
        while i < len(day) and day[i][0] < end:
            within.append(day[i][1])
            i += 1
        within.sort()
        median = within[len(within) // 2] if within else None
        fall = 0.0 if median is None or last is None else last - median
        used.append(0.0 if fall < -REFILL_RISE_PCT else fall)
        if median is not None:
            last = median
    per_day = sum(used)
    if per_day < LEAST_USE_PCT:
        return None, per_day, "It has hardly been used in the last day."
    if current <= threshold:
        return now, per_day, None
    level, n = current, 0
    while n * STEP_S < LONGEST_S:
        fall = used[n % STEPS]
        if fall > 0 and level - fall <= threshold:
            return now + (n + (level - threshold) / fall) * STEP_S, per_day, None
        level -= fall
        n += 1
    return math.inf, per_day, None


# ---- what needs someone (the dashboard's Needs you, lib/model.ts, as far as the controller knows it) ----
WATCHING_HOLDS = ("watering off (Watching only)", "room off (kill switch)")
# Holds that end by themselves: the room's refill, another room's that shares the water, the settings
# loading, and a shot waiting for the automatic refill the next passes start (controller-health.ts).
ROUTINE_HOLD = re.compile(
    r"^(refilling its reservoir \(|waiting for .+'s reservoir refill \(|waiting for its settings to load"
    r"|waiting for a reservoir refill: )"
)
LEAK_WORDS = ("Two shots in a row took far more from the reservoir than usual. Fix the leak, then switch "
              "watering off and back on to carry on. If nothing is leaking, Learn again on Feed → Reservoir "
              "ends the hold. Until then, only rescue shots run.")
RECIRC_WORDS = "A shot would only go back into the reservoir. Switch it off, and watering carries on by itself."
SEVERITY_RANK = {"critical": 0, "warning": 1, "info": 2}


def set_hold(hold):
    """A hold someone set on purpose, which stays until it is undone: (what it is, for one zone and for
    several, and its words), or None for any other hold (the dashboard's setHoldWords)."""
    if hold == "zone disabled":
        return "is paused", "are paused", "No shots until it's switched back on."
    if hold == "manual override":
        return ("is on manual override", "are on manual override",
                "No shots from the controller until the override is off.")
    if hold.endswith(" paused (one valve waters every zone)"):
        return "is paused", "are paused", f"{hold[0].upper()}{hold[1:]}. No shots until it's switched back on."
    if hold.endswith(" on manual override (one valve waters every zone)"):
        return ("is on manual override", "are on manual override",
                f"{hold[0].upper()}{hold[1:]}. No shots from the controller until the override is off.")
    if hold.startswith("external hold ("):
        return "is held by an external hold", "are held by an external hold", f"E{hold[1:]}. No shots while it's on."
    if hold.startswith("recirculation on ("):
        return ("isn't watered while the recirculation is on", "aren't watered while the recirculation is on",
                RECIRC_WORDS)
    return None


def zone_problem(label, vwc_missing=False, ec_missing=False, reservoir_held=False):
    """What a zone's status label (the controller's, this pass) and its readings say needs someone:
    (severity, what for one zone, what for several, words), or None. Watching only, a setup change on
    its way, the room's hardware fault and, while the room says it (`reservoir_held`), its reservoir
    hold are none: the room says them once."""
    if vwc_missing or ec_missing:
        what = "moisture or EC" if vwc_missing and ec_missing else "moisture" if vwc_missing else "EC"
        return ("warning", f"has no {what} reading", f"have no {what} reading",
                "Check the probes before relying on automatic watering.")
    label = label or ""
    hold = label[len("Blocked: "):] if label.startswith("Blocked: ") else None
    if hold is None:
        if label.startswith("Blocked"):  # the engine's own daily water or EC limit (zone_status_label)
            # "Blocked by the daily water limit", "Blocked by high EC", or an older controller's EC/cap
            # label, which said neither.
            why = ("its daily water limit" if "daily water" in label else "high EC" if "high EC" in label
                   else "its daily water limit or its EC limit")
            return ("critical", "needs attention", "need attention", f"Its shots are held by {why}.")
        return None
    if hold in WATCHING_HOLDS or hold == "watering switch unavailable" or hold.startswith("Setup change"):
        return None
    if hold.startswith("hardware fault") or (reservoir_held and hold.startswith("reservoir too low")):
        return None
    if ROUTINE_HOLD.match(hold):
        words = "waiting for a reservoir refill" if hold.startswith("waiting for a reservoir refill: ") else hold
        return ("info", "is waiting", "are waiting",
                f"{words[0].upper()}{words[1:]}. Watering carries on by itself once that's done.")
    held = set_hold(hold)
    if held:
        return ("warning", *held)
    if hold.startswith("leak suspected: "):
        return ("critical", "is held for a suspected leak (CS-709)", "are held for a suspected leak (CS-709)",
                LEAK_WORDS)
    return "critical", "needs attention", "need attention", f"Its shots are held ({hold})."


def zone_items(zones, reservoir_held=False):
    """Each zone's problem (zone_problem), zones with the same one said once: [{"severity", "title",
    "detail"}], with "zone" for one zone's. `zones`: [{"zone", "name", "label", "vwc_missing",
    "ec_missing"}]."""
    found = {}
    for zone in zones:
        problem = zone_problem(zone.get("label"), zone.get("vwc_missing"), zone.get("ec_missing"), reservoir_held)
        if problem:
            found.setdefault(problem, []).append(zone)
    items = []
    for (severity, one, many, words), group in found.items():
        names = [zone["name"] for zone in group]
        who = names[0] if len(names) == 1 else f"{', '.join(names[:-1])} and {names[-1]}"
        items.append({"severity": severity, "title": f"{who} {one if len(group) == 1 else many}",
                      "detail": words, **({"zone": group[0]["zone"]} if len(group) == 1 else {})})
    return items


def version_item(integration, controller):
    """The integration and the controller report different versions: a Warning (the dashboard's
    versionNotice), None while they match or either reports none. The words of the card's item and
    of CS-406, the notification the controller raises once they have stayed apart, without its code."""
    if not integration or not controller or integration == controller:
        return None

    def parts(version):
        return [int(p) for p in version.split(".")] if re.fullmatch(r"\d+(\.\d+)*", version) else None

    ours, theirs = parts(integration), parts(controller)
    behind = "unknown"
    if ours and theirs:
        width = max(len(ours), len(theirs))
        ours, theirs = ours + [0] * (width - len(ours)), theirs + [0] * (width - len(theirs))
        if ours == theirs:
            return None
        behind = "integration" if ours < theirs else "controller"
    title = {"integration": "Integration out of date", "controller": "Controller app out of date",
             "unknown": "Integration and controller app don't match"}[behind]
    fix = {  # the dashboard's VERSION_FIX
        "integration": "Update PHASE Control in Settings → Updates and restart Home Assistant. A downloaded "
                       "update only runs once Home Assistant restarts.",
        "controller": "Update the PHASE Controller app in Settings → Updates. Restarting the app alone keeps "
                      "the old version.",
        "unknown": "Update both to the same version in Settings → Updates, and restart Home Assistant after "
                   "updating the integration.",
    }[behind]
    return {"severity": "warning", "title": title,
            "detail": f"The integration is {integration} and the controller app is {controller}. They're "
                      "released as a pair, and until they match, a newer setting may do nothing and the "
                      f"dashboard may describe the controller wrongly. It doesn't stop watering. {fix}"}


def needs_you(*, zones, room_active=True, hardware_fault=None, reservoir_hold=None, strategy_error=None,
              switch_missing=None, stock_low=(), versions=(None, None)):
    """What needs someone in a room, the most urgent first: [{"severity", "title", "detail"}, ...],
    with "zone" on a zone's own. A room that is off has only its hardware fault: nothing grows there.
    `hardware_fault`: the controller's hold (CS-301). `reservoir_hold`: {"why", "cannot"} (CS-704).
    `strategy_error`: the strategy snapshot's, while the room needs one. `switch_missing`: the watering
    switch Home Assistant can't read (its entity id, or "" when none is said). `stock_low`: the low
    stock tanks, [{"name", "level_l", "batches_left"}]. `versions`: (integration, controller)."""
    items = []
    if hardware_fault:
        words = re.sub(r"^hardware fault \(CS-301\): ", "", hardware_fault)
        items.append({"severity": "critical", "title": "A pump or valve didn't switch off (CS-301)",
                      "detail": f"{words[0].upper()}{words[1:]}. Switch watering off in this room and in any "
                                "room that shares the hardware, and check it at the device and in Home "
                                "Assistant. Once watering is off in each of them and every pump, valve and "
                                "doser reads off, the hold clears within a minute. A switch that reads "
                                "unavailable keeps it. Then switch watering back on."})
    if not room_active:
        return items
    if reservoir_hold:
        why, cannot = reservoir_hold.get("why") or "", reservoir_hold.get("cannot") or ""
        items.append({"severity": "warning", "title": "Reservoir too low, watering held (CS-704)",
                      "detail": f"{why[:1].upper()}{why[1:]}. It can't refill by itself ({cannot}). Watering "
                                "waits until it's refilled and carries on by itself once it reads enough."})
    if strategy_error:
        items.append({"severity": "critical", "title": "Irrigation strategy unavailable",
                      "detail": "The controller needs the room's irrigation strategy and can't read it, so "
                                "it doesn't know the room's targets."})
    if switch_missing is not None:
        items.append({"severity": "warning", "title": "Watering switch unavailable",
                      "detail": (f"This room's watering switch, {switch_missing}, is missing or unavailable "
                                 "in Home Assistant, so the controller treats watering as off.")
                      if switch_missing else
                      "The controller has no switch to say whether it may water this room."})
    items += zone_items(zones, bool(reservoir_hold))
    low = [t for t in stock_low or () if isinstance(t, dict) and t.get("name")]
    if low:
        def tank(t):
            left = t.get("batches_left")
            batches = "" if not isinstance(left, int) else f" (about {left} batch{'' if left == 1 else 'es'} left)"
            return f"{t['name']} {t.get('level_l')} L{batches}"
        items.append({"severity": "warning",
                      "title": f"Stock {'tank' if len(low) == 1 else 'tanks'} running low",
                      "detail": f"{', '.join(tank(t) for t in low)}. Refill, then press Refilled in Feed → "
                                "Stock tanks."})
    version = version_item(*versions)
    if version:
        items.append({**version, "title": f"{version['title']} (CS-406)"})
    return sorted(items, key=lambda item: SEVERITY_RANK[item["severity"]])
