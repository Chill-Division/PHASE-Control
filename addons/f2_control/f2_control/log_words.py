"""The controller's log in plain words: what a zone is doing and why, and who changed a setting, the
way the dashboard says it. Only the log's wording lives here. What the engine decides, and the texts
decide() publishes to Home Assistant, stay the engine's own (crop_steering_engine.core): these read
those texts and say them for a person, and anything they do not recognise is logged as it is."""

import re

# Each setting's short name, as the dashboard shows it (frontend/src/lib/setting-words.ts, `short`).
# tests/test_log_words.py reads that file and holds the two together.
SETTING_NAMES = {
    "p0_maximum_wait_time": "Latest first shot",
    "p0_dryback_drop_percent": "Additional dryback",
    "p1_target_vwc": "Peak target",
    "p1_initial_shot_size": "First P1 shot",
    "p1_shot_size_increment": "Each P1 shot adds",
    "p1_time_between_shots": "Time between P1 shots",
    "p1_maximum_shots": "Maximum P1 shots",
    "p1_minimum_shots": "Minimum P1 shots",
    "p1_additional_runoff": "Additional runoff",
    "p2_vwc_threshold": "Maintenance trigger",
    "p2_shot_size": "Maintenance shot",
    "p2_time_between_shots": "Time between P2 shots",
    "p3_emergency_vwc_threshold": "Rescue level",
    "p3_emergency_shot_size": "Rescue shot",
    "p3_time_between_shots": "Time between P3 shots",
    "field_capacity": "Full saturation",
    "max_daily_volume": "Daily water limit",
    "maximum_ec": "Maximum EC",
    "watchdog_hours": "Watchdog interval",
    "max_shot_duration": "Longest shot",
    "substrate_volume": "Substrate per plant",
    "plant_count": "Plants",
    "drippers_per_plant": "Drippers per plant",
    "dripper_flow_rate": "Dripper flow",
    "pump_prime_time": "Pump prime",
    "main_line_lead_time": "Main line lead",
    "lights_on_hour": "Lights on",
    "lights_off_hour": "Lights off",
}
_EC_TARGETS = {"0": "P0 EC target", "1": "P1 EC target", "2": "P2 EC target"}
_MODES = {"veg": "Veg", "vegetative": "Veg", "gen": "Gen", "generative": "Gen"}


def setting_name(key):
    """A setting's short name from its key, a zone's without its "zone_N_": "p2_vwc_threshold" is
    "Maintenance trigger", "ec_target_veg_p1" "P1 EC target (Veg)". A key nobody has named
    reads as its own words."""
    ec = re.fullmatch(r"ec_target_(?:(veg|gen)_)?p([012])", key)
    if ec:
        name = _EC_TARGETS[ec.group(2)]
        return f"{name} ({_MODES[ec.group(1)]})" if ec.group(1) else name
    dryback = re.fullmatch(r"(?:(vegetative|generative)_)?dryback_target", key)
    if dryback:
        mode = dryback.group(1)
        return f"P3 dryback target ({_MODES[mode]})" if mode else "P3 dryback target"
    key = "max_shot_duration" if key == "maximum_shot_duration" else key
    return SETTING_NAMES.get(key) or key.replace("_", " ").capitalize()


def amount(value, unit=""):
    """A value as the dashboard shows it, to at most two decimals, with its unit: "63.3%", "10",
    "15 min", "2.8 mS/cm"."""
    shown = f"{value:.2f}".rstrip("0").rstrip(".")
    shown = "0" if shown == "-0" else shown
    if not unit:
        return shown
    return f"{shown}%" if unit == "%" else f"{shown} {unit}"


def change(name, unit, old, new, who=None):
    """A setting change in one sentence, as Today's events says it: "Sam raised Maximum P1 shots to
    10 (was 6)"; with nobody known, "Maximum P1 shots raised to 10 (was 6)"."""
    way = "raised" if new > old else "lowered"
    to, was = amount(new, unit), amount(old, unit)
    return f"{who} {way} {name} to {to} (was {was})" if who else f"{name} {way} to {to} (was {was})"


def who(entries, value, people):
    """Who changed a setting to `value`, from its logbook entries (Home Assistant's, oldest first): an
    automation or a script by its name, a user by their person's name. None when that is not known,
    as for a user who is nobody's person."""
    for entry in reversed(entries or []):
        if not _same_state(entry.get("state"), value):
            continue
        kind, name = entry.get("context_event_type"), entry.get("context_name")
        if kind == "automation_triggered":
            return f'Automation "{name}"' if name else "An automation"
        if kind == "script_started":
            return f'Script "{name}"' if name else "A script"
        return people.get(entry.get("context_user_id"))
    return None


def _same_state(state, value):
    """A logbook entry's state is the value: as numbers for a setting, as written for a button press
    (its state is the time it was pressed)."""
    try:
        return float(state) == float(value)
    except (TypeError, ValueError):
        return state is not None and str(state) == str(value)


# Why a zone changed phase: decide()'s transition texts, said for a person.
_TRANSITIONS = [
    (r"lights-off -> P3", lambda m: "lights off"),
    (r"lights-on -> P0", lambda m: "lights on"),
    (r"new grow-day -> P0 \(missed light edge\)", lambda m: "a new grow-day, its lights-on missed"),
    (
        r"new grow-day -> P0 \(reset\)",
        lambda m: "a new grow-day began before this zone finished the last one",
    ),
    (
        r"P0 bypass VWC (\S+)<rescue (\S+)",
        lambda m: f"VWC {m[1]}% is under the {m[2]}% rescue level, so the ramp starts at once",
    ),
    # An older controller skipped P0 at the maintenance trigger, and its log lines still read.
    (
        r"P0 bypass VWC (\S+)<=rewater (\S+)",
        lambda m: f"VWC {m[1]}% is at or under the maintenance trigger ({m[2]}%), "
        "no morning dryback needed",
    ),
    (r"P0 dryback done (\S+)%", lambda m: f"the morning dryback reached {m[1]}%"),
    (r"P0 timeout (\S+)min", lambda m: f"the latest first shot came, {m[1]} min into P0"),
    (
        r"P1 recovered (\S+)>=(\S+) EC ok (\S+)",
        lambda m: f"VWC {m[1]}% reached the {m[2]}% peak target, EC {m[3]} back in range",
    ),
    (
        r"P1 VWC recovered after watering[;,] EC unknown \(flush unverified\)",
        lambda m: "VWC reached the peak target, and EC is unknown, so its flush is unverified",
    ),
    (
        r"P1 runoff (\S+)/(\S+)%( cut at daily budget)? EC ok (\S+)",
        lambda m: _runoff_through(m) + f", EC {m[4]} back in range",
    ),
    (
        r"P1 runoff (\S+)/(\S+)%( cut at daily budget)?, EC unknown \(flush unverified\)",
        lambda m: _runoff_through(m) + ", but EC is unknown, so its flush is unverified",
    ),
    (r"P1 max shots (\S+)/(\S+)", lambda m: f"all {m[2]} ramp shots are in"),
    (
        r"P1 complete at ceiling[;,] EC flush over daily budget",
        lambda m: "the ramp is complete, and the EC flush it wants would pass the daily water limit",
    ),
    (
        r"predictive P3 \(need (\S+)h, (\S+)h to on\)",
        lambda m: f"the overnight dryback needs {m[1]} h and lights-on is {m[2]} h away, "
        "so it starts now",
    ),
]


def _runoff_through(m):
    """P1's additional runoff at the hand-over: all of it through, or as much as the daily water limit
    let through."""
    if m[3]:
        return f"the daily water limit is spent, so the additional runoff stopped at {m[1]}% of {m[2]}%"
    return f"the {m[2]}% additional runoff is through ({m[1]}%)"


# A reason that went by one zone of several on one valve ends its rule's text with that zone: " Z2"
# (crop_steering_engine's dryback_zone).
_ZONE_TAG = re.compile(r" Z(\d+)$")


def _zone_name(names, zone):
    return (names or {}).get(int(zone)) or f"zone {zone}"


def transition(text, names=None):
    """Why a zone changed phase, from decide()'s reason (its transition comes first). `names`: the
    room's zone names by number, for a transition one zone of several on one valve made."""
    first = str(text or "").split(" | ")[0]
    tag = _ZONE_TAG.search(first)
    if tag:
        first = first[: tag.start()]
    for pattern, words in _TRANSITIONS:
        found = re.fullmatch(pattern, first)
        if found:
            return words(found) + (f", first in {_zone_name(names, tag[1])}" if tag else "")
    return first


# A shot by the rule that fired it (Reason.kind): what it is, and why, from its text.
_SHOTS = {
    "p1_ramp": (
        "ramp shot",
        r"P1 ramp VWC (\S+)<(\S+)",
        lambda m: f"VWC {m[1]}% under the {m[2]}% peak target",
    ),
    "p1_flush": (
        "EC flush",
        r"P1 flush/runoff EC (\S+) \(at ceiling (\S+)\)",
        lambda m: f"EC {m[1]} too high, with VWC already at the {m[2]}% ceiling",
    ),
    "p1_runoff": (
        "runoff shot",
        r"P1 runoff shot (\S+)/(\S+)% \(peak (\S+) reached\)",
        lambda m: f"{m[1]}% of the {m[2]}% additional runoff through since VWC reached the {m[3]}% peak target",
    ),
    "p2_topup": (
        "maintenance shot",
        r"P2 top-up VWC (\S+)<(\S+)",
        lambda m: f"VWC {m[1]}% under the {m[2]}% maintenance trigger",
    ),
    "p2_dilute": (
        "dilution shot",
        r"P2 dilute EC (\S+)",
        lambda m: f"EC {m[1]} more than 1.2 times the P2 EC target",
    ),
    "p2_rescue": (
        "rescue flush",
        r"P2 rescue flush EC (\S+)",
        lambda m: f"EC {m[1]} within 1 of the maximum",
    ),
    "flush_high_ec": (
        "high-EC flush",
        r"FLUSH high EC (\S+)>=(\S+)",
        lambda m: f"EC {m[1]} at or over the {m[2]} maximum",
    ),
    "p0_ec_flush": (
        "EC flush",
        r"P0 EC flush (\S+)",
        lambda m: f"EC {m[1]} more than 2.5 times the P0 EC target",
    ),
    "p3_emergency": (
        "rescue shot",
        r"P3 emergency VWC (\S+)<(\S+)",
        lambda m: f"VWC {m[1]}% under the {m[2]}% rescue level",
    ),
    "p3_hold": (
        "dryback hold shot",
        r"P3 hold dryback VWC (\S+)<(\S+) \((\S+)% of peak (\S+)\)",
        lambda m: f"VWC {m[1]}% under {m[2]}%, the {m[3]}% P3 dryback from today's {m[4]}% peak",
    ),
    # By day on one valve, the same line (decide()'s p2_hold): always one zone's own.
    "p2_hold": (
        "dryback hold shot",
        r"P2 hold dryback VWC (\S+)<(\S+) \((\S+)% of peak (\S+)\)",
        lambda m: f"VWC {m[1]}% under {m[2]}%, the {m[3]}% P3 dryback from today's {m[4]}% peak",
    ),
    "watchdog": (
        "watchdog shot",
        r"WATCHDOG (\S+)h no water \(VWC (\S+)<(\S+)\)((?: —|,) over the daily budget)?",
        lambda m: f"no water for {m[1]} h and VWC {m[2]}% under the {m[3]}% maintenance trigger"
        + (", past the daily water limit" if m[4] else ""),
    ),
    "blind_copy": (
        "copied shot",
        r"COPY Z(\d+) \(VWC probe dead\)",
        lambda m: f"its probe is out, so it follows zone {m[1]}",
    ),
    "blind_copy_rescue": (
        "copied rescue shot",
        r"COPY Z(\d+) \(VWC probe dead\)",
        lambda m: f"its probe is out, so it follows zone {m[1]}",
    ),
    "blind_fallback": (
        "timed shot",
        r"FALLBACK schedule \(no live probe\)",
        lambda m: "no probe reads, so it is watered on a timer",
    ),
    "test_shot": (
        "test shot",
        r"TEST shot (\d+) s \(asked for\)",
        lambda m: f"{m[1]} s asked for, to test the watering",
    ),
}
# An engine before 1.12 wrote it with a semicolon.
_EC_UNKNOWN = ("EC unknown: base VWC watering, salt protection unverified",
               "EC unknown: base VWC watering; salt protection unverified")
# decide()'s note on a shot pore EC sized (crop_steering_engine.ec_sized): the size it was set to goes in
# bigger or smaller, and the log says from what and why.
_EC_SIZED = re.compile(
    r"EC (\S+) (under half|under 0\.8x|over 1\.5x|over 1\.2x|over) the (\S+) target: (\S+)% (\w+) to (\S+)%"
)
# decide()'s note on a shot of a ramp relearning its peak that EC sizing would have changed, which goes in
# as set (crop_steering_engine.ZoneParams.relearning). The log says what EC reads and why it is as set.
_EC_AS_SET = re.compile(
    r"EC (\S+) (under half|under 0\.8x|over 1\.5x|over 1\.2x|over) the (\S+) target: (\S+)% as set while relearning"
)
_EC_WHERE = {
    "under half": "under half",
    "under 0.8x": "under 0.8 times",
    "over 1.5x": "over 1.5 times",
    "over 1.2x": "over 1.2 times",
    "over": "over",
}
# The controller's note on a shot it cut to what the reservoir has above its minimum, because the
# reservoir was too full for its refill (controller._reservoir_part): the log says from what and why.
_RESERVOIR_CUT = re.compile(r"reservoir (\S+)%, too low for this shot and too full for its refill: (\S+)% cut to (\S+)%")


def shot(reason, names=None):
    """A shot in words: (what it is, why), as "ramp shot", "VWC 61% under the 88% peak target".
    `names`: the room's zone names by number, for a dryback hold one zone of several on one valve
    called for, which is said by that zone's own reading and peak."""
    text = str(reason or "")
    kind = getattr(reason, "kind", None)
    what, pattern, why = _SHOTS.get(kind, ("shot", None, None))
    found = re.search(pattern, text) if pattern else None
    said = why(found) if found else ", ".join(_rule(part) for part in _segments(text)) or text
    zone = re.match(r" Z(\d+)", text[found.end():]) if found and kind in ("p2_hold", "p3_hold") else None
    if zone:
        said = (f"{_zone_name(names, zone[1])} at {found[1]}%, under {found[2]}%, the {found[3]}% P3 "
                f"dryback from its own {found[4]}% peak")
    sized = _EC_SIZED.search(text)
    if sized:
        ec, where, target, size, done, _now = sized.groups()
        said += f", {done} from {size}% because root-zone EC {ec} is {_EC_WHERE[where]} its {target} target"
    as_set = _EC_AS_SET.search(text)
    if as_set:
        ec, where, target, _size = as_set.groups()
        said += (f", at the size set because the ramp is relearning its peak, though root-zone EC {ec} is "
                 f"{_EC_WHERE[where]} its {target} target")
    if any(note in text for note in _EC_UNKNOWN):
        said += ", and EC is unknown, so it waters by moisture alone"
    cut = _RESERVOIR_CUT.search(text)
    if cut:
        level, whole, _part = cut.groups()
        said += (f", cut from {whole}% because the reservoir, at {level}%, was too low for the whole shot "
                 "and too full for its refill")
    return what, said


# Why the engine holds a zone it would otherwise water.
_HOLDS = [
    (
        r"BLOCK high EC ([\d.]+)(?: —|,) (.+) \(self-clears\)",
        lambda m: f"EC {m[1]} over the maximum and a flush can't bring it down now ({m[2]}), "
        "so nothing runs until one can",
    ),
    (
        r"HOLD high EC ([\d.]+)(?: —|,) flush draining \((\S+)/(\S+)min\)",
        lambda m: f"EC {m[1]} over the maximum, and the last flush is draining ({m[2]} of {m[3]} min)",
    ),
    (
        r"BLOCK daily-cap (\S+)/(\S+)L \(blind irrigation budget\)",
        lambda m: f"the daily water limit is spent ({m[1]} of {m[2]} L), and a zone without "
        "its probe gets no more",
    ),
    (
        r"BLOCK daily-cap (\S+)/(\S+)L \(budget[;,] emergencies exempt\)",
        lambda m: f"the daily water limit is spent ({m[1]} of {m[2]} L), and rescue shots still run",
    ),
    (
        r"probe unreadable (\S+) min: waiting (\S+) min before watering without it",
        lambda m: f"the probe has been unreadable {m[1]} min, and it is watered without it after {m[2]}",
    ),
]


def hold(reason):
    """Why a zone the engine would water is held, or "" when nothing is due: it is simply holding."""
    text = str(reason or "")
    parts = [_rule(part) for part in _segments(text)]
    if any(note in text for note in _EC_UNKNOWN):
        parts.append("EC unknown, watering by moisture alone")
    return ", ".join(parts)


def _segments(text):
    """decide()'s reason in its parts, without the transition (said on its own line), the EC notes
    and a reservoir cut (said once)."""
    return [
        part
        for part in str(text or "").split(" | ")
        if part
        and part not in _EC_UNKNOWN
        and not _EC_SIZED.fullmatch(part)
        and not _EC_AS_SET.fullmatch(part)
        and not _RESERVOIR_CUT.fullmatch(part)
        and not _is_transition(part)
    ]


def _rule(text):
    for pattern, words in _HOLDS:
        found = re.fullmatch(pattern, text)
        if found:
            return words(found)
    return text


def _is_transition(text):
    text = _ZONE_TAG.sub("", text)
    return any(re.fullmatch(pattern, text) for pattern, _ in _TRANSITIONS)
