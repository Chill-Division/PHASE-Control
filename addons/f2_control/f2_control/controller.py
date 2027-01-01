# -*- coding: utf-8 -*-
"""PHASE Controller: the standalone crop-steering controller (a Home Assistant add-on).

The synchronous I/O shell: ONE sync process, plain REST polling of HA, no asyncio, no
coroutine trap. Imports the pure crop-steering-engine for decisions; this file is
the thin IO shell (read sensors -> decide -> drive valves with readback) plus
durable state, status republish, a 30-min vitals notification, and a hard kill-switch.

Multi-room (Stage 2): the engine drives EVERY configured room. The default room is
un-prefixed (entity ids exactly as a single-room install) and is built from the add-on
options. Additional rooms are discovered from the integration's published
`sensor.crop_steering_<prefix>engine_config` descriptors; each is a fully self-contained
control loop — own zones, hardware (pump/mainline/valves), kill switch,
photoperiod and durable state, namespaced `crop_steering_<slug>_*`. New rooms are
fail-safe OFF until their per-room kill switch is turned on. The rooms share only this
one process (one shot fires at a time) and the notify service.

Talks to HA through the Supervisor proxy (http://supervisor/core/api) with the
auto-injected SUPERVISOR_TOKEN. Safe-offs the hardware on exit.
"""
import contextlib
import dataclasses
import json
import math
import os
import re
import signal
import statistics
import sys
import time
import traceback
from datetime import date, datetime, timedelta, timezone

import requests
import auto_setpoints
import cards
import log_words
import setpoint_supervisor
from strategy_runtime import parse_snapshot, parameter_override, strategy_block

from crop_steering_engine import (
    EC_SETTLE_MIN,
    Reason,
    decide,
    ec_sizing,
    next_shot_size,
    p1_ceiling,
    waiting_for,
    ZoneParams,
    ZoneSnapshot,
    validate_params,
    pick_sibling,
    cross_zone_outliers,
    detect_vmax,
    zone_safety_status,
    system_safety_status,
    zone_status_label,
)
from crop_steering_engine.core import _PARAM_BOUNDS

# Every setting CS-401 can name (_range_alerts), by the engine's name for it. Those validate_params holds
# to a range, and the minimum P1 shots it holds to the maximum.
RANGE_SETTINGS = (*_PARAM_BOUNDS, "p1_min_shots")

# ---------------------------------------------------------------- HA REST (Supervisor proxy)
BASE = os.environ.get("HA_URL", "http://supervisor/core/api")
TOKEN = os.environ.get("SUPERVISOR_TOKEN") or os.environ.get("HA_TOKEN", "")
HDR = {"Authorization": f"Bearer {TOKEN}", "Content-Type": "application/json"}
# The Supervisor itself, which proxies Home Assistant's API at BASE. None when BASE is a Home Assistant
# directly, as on a development machine.
SUPERVISOR = BASE.removesuffix("/core/api") if BASE.endswith("/core/api") else None
_S = requests.Session()
# What each room's heartbeat is called, after its prefix, and what it was up to 2.1.0. The old name said
# AI, which nothing here is: every shot comes from a published rule and the room's own settings.
HEARTBEAT, OLD_HEARTBEAT = "controller_heartbeat", "ai_heartbeat"


def log(*a):
    """One line of the app's log: the local date and time, then what happened."""
    print(datetime.now().strftime("%Y-%m-%d %H:%M:%S"), *a, flush=True)


class HAState(tuple):
    """What ha_get returns: (state, attributes, last_updated), unpacked exactly as it always was, plus
    `last_changed`: when the state VALUE last changed, as Home Assistant reports it (None if unknown)."""

    def __new__(cls, state=None, attributes=None, last_updated=None, last_changed=None):
        obj = super().__new__(cls, (state, {} if attributes is None else attributes, last_updated))
        obj.last_changed = last_changed
        return obj


def ha_get(entity, timeout=8):
    """Return (state_str, attributes, last_updated_iso) or (None, {}, None); see HAState."""
    try:
        r = _S.get(f"{BASE}/states/{entity}", headers=HDR, timeout=timeout)
        if r.status_code != 200:
            return HAState()
        d = r.json()
        return HAState(d.get("state"), d.get("attributes", {}), d.get("last_updated"), d.get("last_changed"))
    except Exception:
        return HAState()


def _span(delta):
    """A timedelta in words: "12 s", "3 min 5 s", "1 h 4 min"."""
    seconds = max(0, int(round(delta.total_seconds())))
    if seconds < 60:
        return f"{seconds} s"
    minutes, seconds = divmod(seconds, 60)
    if minutes < 60:
        return f"{minutes} min {seconds} s" if seconds else f"{minutes} min"
    hours, minutes = divmod(minutes, 60)
    return f"{hours} h {minutes} min" if minutes else f"{hours} h"


def _and_list(items):
    """["a", "b", "c"] -> "a, b and c"."""
    items = list(items)
    return ", ".join(items[:-1]) + (" and " if len(items) > 1 else "") + (items[-1] if items else "")


def _aware(stamp):
    """An ISO timestamp -> timezone-aware datetime, or None (missing, malformed or naive)."""
    try:
        parsed = datetime.fromisoformat(str(stamp).replace("Z", "+00:00"))
    except (TypeError, ValueError):
        return None
    return parsed if parsed.tzinfo is not None else None


def ha_get_all():
    """Return the full /api/states list (or [] on failure). Used once at startup for
    multi-room discovery — find every sensor.crop_steering_*engine_config descriptor."""
    try:
        r = _S.get(f"{BASE}/states", headers=HDR, timeout=12)
        if r.status_code != 200:
            return []
        return r.json() or []
    except Exception:
        return []


def ha_history(entity, since, timeout=12):
    """Every state `entity` has had from `since` (an aware datetime) to now, oldest first, as
    [(state, last_changed_iso), ...]; the first is the state it was already in at `since`.
    None when Home Assistant can't say: unreachable, an error, or nothing recorded for it."""
    try:
        r = _S.get(
            f"{BASE}/history/period/{since.isoformat()}",
            headers=HDR,
            params={
                "filter_entity_id": entity,
                "end_time": datetime.now(timezone.utc).isoformat(),
                "minimal_response": "",
                "no_attributes": "",
            },
            timeout=timeout,
        )
        if r.status_code != 200:
            return None
        rows = (r.json() or [[]])[0]
        return [(row.get("state"), row.get("last_changed")) for row in rows] or None
    except Exception:
        return None


def ha_call(domain, service, **data):
    try:
        r = _S.post(
            f"{BASE}/services/{domain}/{service}", headers=HDR, json=data, timeout=12
        )
        if r.status_code >= 300:
            log("call_service FAILED", domain, service, "HTTP", r.status_code)
            return False
        return True
    except Exception as e:
        log("call_service failed", domain, service, e)
        return False


def ha_set(entity, state, attributes=None, timeout=8):
    try:
        _S.post(
            f"{BASE}/states/{entity}",
            headers=HDR,
            json={"state": state, "attributes": attributes or {}},
            timeout=timeout,
        )
    except Exception:
        pass


def ha_remove(entity, timeout=5):
    """Take away a state this app posted. It would stay until Home Assistant next restarts."""
    try:
        _S.delete(f"{BASE}/states/{entity}", headers=HDR, timeout=timeout)
    except Exception:
        pass


def ha_set_changed(entity, state, attributes):
    """As ha_set, but only when something other than its `updated` time has changed. Home Assistant puts
    every write in its database, and a report made each minute with nothing new in it was most of what
    some of these entities took there.

    What Home Assistant holds is read each time, not remembered here: a state set this way is gone after
    a Home Assistant restart, which can come and go between two passes."""
    held = ha_get(entity)
    want = json.loads(json.dumps(attributes))  # as Home Assistant gives them back
    have = held[1] if isinstance(held[1], dict) else {}
    if held[0] == str(state) and {**have, "updated": None} == {**want, "updated": None}:
        return
    ha_set(entity, state, attributes)


def ha_running(timeout=5):
    """Whether Home Assistant answers and has finished starting. False while it restarts, updates or
    starts up: the Supervisor's proxy answers 502 while Core is down, and Core says NOT_RUNNING or
    STARTING until its integrations have loaded (/api/core/state, which the Supervisor itself asks; on
    the test VM, 2026.11.2, a restart read unreachable for 6 s, then NOT_RUNNING for 3 s). Any other
    answer counts as running, so this pauses the controller only while Home Assistant is plainly away."""
    try:
        r = _S.get(f"{BASE}/core/state", headers=HDR, timeout=timeout)
    except Exception:
        return False
    if r.status_code >= 500:
        return False
    if r.status_code != 200:
        return True
    try:
        state = (r.json() or {}).get("state")
    except Exception:
        return True
    return state in (None, "RUNNING")


# ---------------------------------------------------------------- config (defaults; override via /data/options.json)
def load_options():
    opts = {}
    for p in ("/data/options.json",):
        try:
            with open(p) as fh:
                opts = json.load(fh)
        except Exception:
            pass
    return opts


def read_controller_version(module_dir=None):
    """This app's own version, from the config.yaml it was BUILT from: the very file Supervisor
    reads, so there is no second number to keep in step. The Dockerfile copies it next to this
    module as addon.yaml; in a source checkout it is one directory up. "unknown" rather than a
    guess when neither is readable."""
    here = module_dir or os.path.dirname(os.path.abspath(__file__))
    for path in (os.path.join(here, "addon.yaml"), os.path.join(here, os.pardir, "config.yaml")):
        try:
            with open(path, encoding="utf-8") as fh:
                found = re.search(r"""^version:\s*["']?([^"'\s#]+)""", fh.read(), re.M)
        except OSError:
            continue
        if found:
            return found.group(1)
    return "unknown"


CONTROLLER_VERSION = read_controller_version()
# The integration and this app are released as a pair, one version number for both (CS-406). Updating
# one and then the other takes a few minutes, so the notification comes only once they have differed
# this long, and it goes by itself once they match.
VERSIONS_APART_MIN = 30

# config.yaml's shipped lights option. It matches the facility this was first written for, so a
# legacy room may rely on it; on a wizard-made room it is a value nobody chose.
SHIPPED_LIGHTS = (10.0, 22.0)

# The setup wizard's default room names, the old ones too: a room still called one was named by
# nobody, so notifications leave it out (_room_name). PHASE Control since 1.0.3, PHASE Steering in
# 1.0.2, Crop Steering (System) before.
DEFAULT_ROOM_NAMES = ("default", "crop steering", "crop steering system", "phase steering", "phase control")

# A zone with no usable moisture reading, by why: title and the advice that fits. The codes and
# their full entries live in docs/error-codes.json with every other code.
_PROBE_ALERTS = {
    "CS-101": (
        "moisture reading hasn't changed",
        "This is normal for a cube with no plant in it, and on a quiet night. Little is drunk, so "
        "the number doesn't move. With a plant in it, check the probe is still in its cube, as one "
        "pulled out reads steady too. Watering goes back to normal by itself once the reading "
        "changes (this notification stays until you dismiss it). In an empty room, setting the room "
        "to Room off stops these notifications.",
    ),
    "CS-102": (
        "moisture sensor not reporting",
        "Check the probe is powered and online, and that the zone's moisture sensor is mapped "
        "correctly in Settings → Rooms & hardware.",
    ),
    "CS-103": (
        "moisture reading out of range",
        "Check the probe's calibration, and that the sensor mapped to this zone reports moisture "
        "in %.",
    ),
}
# What to do about a moisture reading that hasn't changed (CS-101) while the zone's EC has, so the probe
# is probably still working (Controller._unchanged): at 100%, the top of its scale, or below it.
_WORKING_ADVICE = {
    "top": "Check the probe isn't sitting in water or run-off, and that it is calibrated for this "
    "substrate. Watering goes back to normal by itself once the reading changes (this notification "
    "stays until you dismiss it).",
    "steady": "This is normal for a cube with no plant in it or one too small to drink much, and on a "
    "quiet night. Little is drunk, so the number doesn't move. Watering goes back to normal by itself "
    "once the reading changes (this notification stays until you dismiss it). In an empty room, "
    "setting the room to Room off stops these notifications.",
}


# What CS-101 advises for a reading that didn't move when its zone was watered (_unchanged).
_WATERED_ADVICE = (
    "Check the probe is pushed into its cube and connected, and that the dripper on that cube runs. "
    "Watering goes back to normal by itself once the reading changes (this notification stays until you "
    "dismiss it)."
)


def _probe_why(code, sentence, advice=None):
    """What Controller._unreadable says: (code, sentence, advice), the code's own advice unless another
    fits better."""
    return code, sentence, advice or _PROBE_ALERTS[code][1]

# What follows a shot cancelled before its water started (CS-302, CS-303, CS-304): _execute_shot's
# error cleanup switches off everything the shot may have opened and latches a hardware hold unless
# it all reads back OFF. While Home Assistant isn't answering it latches nothing (_latch_unless_away).
_CANCELLED_SHOT_CLEANUP = (
    "The controller switches off the pump, main line and valve and checks they read OFF. If one "
    "doesn't (it is offline, or still on), it latches a hardware hold (CS-301), and nothing on this "
    "hardware is watered until the hold is cleared. While Home Assistant isn't answering it latches "
    "nothing, and checks the switches again once Home Assistant is back. Otherwise the next shot is "
    "tried as normal."
)

# Switch read-back after a close: see Controller._confirm_switches.
CONFIRM_FIRST_READ_S, CONFIRM_POLL_S, CONFIRM_TIMEOUT_S = 1.0, 0.5, 6.0

# How a switch failed to read OFF after a close (Controller._close_failures), in the words the
# hardware fault (CS-301) names it with: in its notification, its log line and the zone's status.
CLOSE_FAILURES = {
    "refused": "was not switched off: Home Assistant returned an error",
    "on": f"still read ON {CONFIRM_TIMEOUT_S:g} s after it was switched off",
    "unavailable": "read unavailable: Home Assistant could not reach it",
    "unknown": "read unknown instead of OFF",
    "unreadable": "could not be read from Home Assistant",
    "late": f"reported OFF only after the {CONFIRM_TIMEOUT_S:g} s check",
}

# The shortest shot the controller runs, in seconds (a shot sized shorter is lengthened to this).
MIN_SHOT_S = 5

# A probe unreadable for less than this many minutes is a blip (Home Assistant restarting, a sensor
# reconnecting): its zone gets no timer shot and no probe alert until it has been out this long.
BLIND_GRACE_MIN = 15

# A setting (a room's number) unreadable for fewer than this many passes is still loading: while Home
# Assistant starts or the integration reloads, its numbers are missing for a moment, and a shot sized
# on the engine's built-in values would be a guess. The zone waits instead: as long as CS-402 waits
# before it says a setting is missing, after which the engine waters on its built-in value.
SETTINGS_WAIT_PASSES = 3
# What Controller._on reads as ON. A hold (hold_entities) in one of these states stops a shot starting
# (_blocked) and ends one in flight (_wait_shot): the same test, so the two can never disagree.
ON_STATES = ("on", "true", "open", "1", "home")
# What a read gives when it says nothing: Home Assistant unreachable (None), or the entity not loaded.
UNREAD_STATES = ("none", "unknown", "unavailable", "")

# The pump runs this long before the main line opens, and the main line this long before the zone
# valve: the room's Pump Prime Time and Main Line Lead Time, capped at the most those settings take,
# and these defaults under an integration older than them (the waits were fixed at 2 s and 1 s).
PUMP_PRIME_S, PUMP_PRIME_MAX_S = 2.0, 20.0
MAIN_LINE_LEAD_S, MAIN_LINE_LEAD_MAX_S = 1.0, 10.0

# A switch a shot opened changed state inside this window of the shot's recorded start, in seconds:
# the pump prime and the main-line lead (at most 20 s and 10 s) and, at worst, a slow Home Assistant
# acknowledging each command. A switch that changed outside it was already on, or has been touched by a person since,
# unless its recorded history shows only Home Assistant losing it and finding it again (_on_since_shot).
INFLIGHT_OPEN_WINDOW_S = (-5.0, 60.0)


def _on_since_shot(history, started):
    """Has a switch been ON since the shot opened it? -> True / False, or None when its history can't tell.

    `history` is ha_history's [(state, last_changed), ...] from the start of the opening window. The shot
    opened the switch if it turned ON inside INFLIGHT_OPEN_WINDOW_S of `started`. It stays the shot's
    while nothing but "unavailable" or "unknown" comes after: a Home Assistant restart or the switch
    reconnecting moves last_changed to that moment without anyone touching the switch. ON before the
    shot, first ON after the window, or an OFF after the shot opened it is a person's."""
    if not history or started is None:
        return None
    lo, hi = INFLIGHT_OPEN_WINDOW_S
    opened = False
    for state, stamp in history:
        when = _aware(stamp)
        if when is None:
            return None
        offset = (when - started).total_seconds()
        if state == "on":
            if offset < lo:
                return False  # already on before the shot
            if offset <= hi:
                opened = True
            elif not opened:
                return False  # first switched on after the shot
        elif state == "off":
            if opened:
                return False  # switched off since the shot opened it
        elif state not in ("unavailable", "unknown"):
            return None
    return True if opened else None

# The shots a plan hold never stops, by decide()'s Reason.kind. A plan decides how a zone is steered, not
# whether a starving zone gets water: while the plan is held, stale or missing, routine steering waits
# (decide() is asked for the rescues alone: ZoneSnapshot.steering_held), but the P3 emergency and the
# lights-on watchdog still fire, and so do a blind zone's safety schedule and its copy of a sibling's
# rescue, and a test shot a person asked for (its zone's Test Shot button). Every other gate (kill
# switch, faults, zone switches, the daily budget) still applies to them.
PLAN_HOLD_EXEMPT = frozenset({"p3_emergency", "watchdog", "blind_fallback", "blind_copy_rescue", "test_shot"})

# A room's choice of how Water today reads, select.crop_steering_<prefix>water_today_view. The integration
# offers ["Zone total", PER_PLANT] (WATER_TODAY_VIEWS in its const.py); the vitals follow it.
PER_PLANT = "Per plant"

# ---------------------------------------------------------------- phone notifications
# Once the integration has phone settings (Settings → Phone notifications in PHASE Control), each room's
# descriptor publishes them as `phone_notifications`, and every push goes through its
# crop_steering.phone_push. That sends it to the phones chosen there, as their level allows (Urgent only,
# Everything or Off). Under an integration without them, alerts and the vitals go straight to the
# notify_service option, as they always did.
#
# Urgent codes are those docs/error-codes.json marks "urgent", less CS-601 and CS-602, which the
# integration sends because the app can't report its own stop. Every other code is routine.
URGENT_CODES = frozenset({
    "CS-201", "CS-202", "CS-203", "CS-204", "CS-207", "CS-208", "CS-301", "CS-308", "CS-704", "CS-708", "CS-709",
    "CS-710", "CS-801", "CS-802",
})
# A problem reaches a phone once, tagged phase-<key> to match its notification's f2_<key>, and a later
# push with that tag replaces the earlier one. An urgent problem comes again this often while its cause
# lasts (_phone_cause). A routine one never does.
PHONE_REMIND_MIN = 60
# The leak check's warnings, each about one shot, come again only when another shot is judged the same,
# at most every PHONE_REMIND_MIN, never on the clock. Nothing changes until the next shot, and through a
# dryback that can be hours away. A grow, 21 Dec 2026: one shot's CS-708 came again every hour, at 15:40
# and still at 18:40, while the substrate dried back with no shot due. Each push of one has a button that
# clears it (_phone_press), under an integration whose pushes can carry one.
PHONE_SHOT_CODES = frozenset({"CS-708", "CS-710"})
# These reach a phone only once their cause has lasted this long, though their notification is raised at
# once. A restart can raise one for a moment, as a setup is taken on again.
PHONE_WAIT_CODES = frozenset({"CS-201", "CS-202", "CS-203", "CS-204", "CS-704"})
PHONE_WAIT_MIN = 15
# A problem not raised for this long is over, unless the controller can check its cause (_phone_cause).
# Raised again after that, it is a new problem, and reaches a phone again.
PHONE_QUIET_MIN = 120
# An error no code here expects ends a room's pass. After this many in a row the room is said to be
# stopped by it (CS-208). One alone is only logged, as the next pass, a minute later, is a fresh try.
ROOM_ERROR_PASSES = 3
# Rescue shots (CS-801) and safety shots after hours without water (CS-802), by decide()'s Reason.kind,
# with the start of their notification's key. The first in a zone each grow day (lights-on to lights-on)
# reaches a phone at once. Any more that day come together in one update, at most this often.
SAFETY_SHOTS = {"p3_emergency": "rescue", "watchdog": "safety"}
SAFETY_CODES = frozenset({"CS-801", "CS-802"})
SAFETY_UPDATE_MIN = 60


_SIGN = {"<": "<", "<=": "≤", ">": ">", ">=": "≥"}


def _num(value):
    """A threshold or a reading for people: at most two decimals, none that are zero."""
    try:
        return f"{float(value):.2f}".rstrip("0").rstrip(".")
    except (TypeError, ValueError):
        return "?"


def _local_clock(stamp):
    """An ISO time as the controller published it, as a local HH:MM, or None when it isn't one."""
    try:
        return datetime.fromisoformat(str(stamp)).astimezone().strftime("%H:%M")
    except (TypeError, ValueError):
        return None


def _hold_words(hold, shot, when, test, reading, whose):
    """A dryback hold's next shot in next_text's words (`shot`: what to call it), or None without one:
    its level, which dryback from which peak, and what it waits for, the time between shots or the
    probe showing the last one (`unshown`), until HOLD_WAIT_MAX_MIN after it (`unshown_until`)."""
    if not hold:
        return None
    # Which dryback, from which peak: never a dryback from the reading beside it.
    mine = hold.get("zone_name")
    dryback = (f"the {_num(hold.get('dryback'))}% dryback"
               + (f" from {'its own' if mine else 'the'} {_num(hold['peak'])}% peak" if hold.get("peak") else ""))
    under = hold.get("now") is not None and hold["now"] < (hold.get("value") or 0)
    level = f"({whose(hold)} {_num(hold.get('now'))}% under {_num(hold.get('value'))}%, {dryback})"
    if hold.get("unshown"):
        probe = f"{mine}'s probe" if mine else "its probe"
        until = _local_clock(hold.get("unshown_until"))
        shown = (f"once {probe} shows the {_local_clock(hold.get('unshown_at')) or 'last'} one"
                 + (f" or at {until}" if until else ""))
        return (f"{shot} {shown} {level}" if under
                else f"{shot} when {test(hold, '%', whose(hold))}{reading(hold, '%')}, {shown}, {dryback}")
    wait = when(hold)  # under its level, it may still wait out the time between shots
    return (f"{shot} at {wait} {level}" if under and wait
            else f"{shot} when {test(hold, '%', whose(hold))}{reading(hold, '%')}, {dryback}")


def next_text(conditions, at):
    """What would move a zone next, in one line: the engine's own conditions (waiting_for, as
    published on sensor.crop_steering_<prefix>zone_N_waiting_for_app) in the words the dashboard's
    "Next:" uses (frontend/src/lib/waiting-for.ts waitingText). `at` is when they were worked out, a
    local time: a wait ends `in_min` after it. "" when there is nothing to say."""
    items = [c for c in conditions or [] if isinstance(c, dict)]

    def find(rule):
        return next((c for c in items if c.get("rule") == rule), None)

    def when(item):
        minutes = (item or {}).get("in_min")
        return (at + timedelta(minutes=minutes)).strftime("%H:%M") if minutes else None

    def test(item, unit, label):
        return f"{label} {_SIGN.get(item.get('op'), item.get('op'))} {_num(item.get('value'))}{unit}"

    def reading(item, unit):
        return "" if item.get("now") is None else f" (now {_num(item['now'])}{unit})"

    def more(count, word):
        return f"{count} more {word}{'' if count == 1 else 's'}"

    def whose(item):
        # A one-valve room's dryback goes by the zone furthest into its own: that zone's reading.
        return f"{item['zone_name']}'s VWC" if item.get("zone_name") else "VWC"

    def nearest(levels):
        # Whichever level drying reaches first: the nearest under its reading, which may be the room's
        # (the trigger) or one zone's (its dryback). On one reading, the higher level.
        return min(levels, key=lambda c: (c["now"] - c["value"]) if c.get("now") is not None else -c["value"],
                   default=None)

    timer = find("blind_timer")
    if timer:  # no moisture reading: watered on a timer
        due = when(timer)
        return f"timer shot {'at ' + due if due else 'due'}, then one every {_num(timer.get('every_min'))} min"
    timeout = find("p0_timeout")
    if timeout:
        # Whichever moisture level drying reaches first: the trigger, or the P3 dryback's level.
        levels = [c for c in (find("p0_bypass"), find("p0_dryback")) if c and c.get("value") is not None]
        first = nearest(levels)
        by = when(timeout)
        text = f"P1 by {by}" if by else "P1 now"
        return text + (f", or sooner at {test(first, '%', whose(first))}{reading(first, '%')}" if first else "")
    done = find("p1_done")
    if done:
        parts = []
        ramp, runoff = find("p1_ramp"), find("p1_runoff")
        if runoff:  # past the peak: P1's additional runoff, a shot each time between P1 shots
            due = when(runoff)
            parts.append(f"runoff shot {'at ' + due if due else 'due'} "
                         f"({_num(runoff.get('runoff_done'))}% of {_num(runoff.get('runoff'))}% through)")
        elif ramp:
            below = ramp.get("now") is not None and ramp["now"] < (ramp.get("value") or 0)
            due = when(ramp)
            parts.append(
                f"ramp shot {'at ' + due if due else 'due'} (VWC {_num(ramp['now'])}% under {_num(ramp.get('value'))}%)"
                if below
                else f"ramp shot when {test(ramp, '%', 'VWC')}{reading(ramp, '%')}"
            )
        shots = f" after {more(done['shots_left'], 'shot')}" if done.get("shots_left") else ""
        ec = ""
        if done.get("ec_max") is not None:
            ec = f" with pwEC ≤ {_num(done['ec_max'])}" + (
                "" if done.get("ec_now") is None else f" (now {_num(done['ec_now'])})"
            )
        most = (find("p1_max_shots") or {}).get("shots_left")
        # With additional runoff on, P2 waits for it too: still to come after the peak, what is left of it
        # past the peak, or nothing more once it is through.
        left = done.get("runoff_left")
        if left is None:
            first = f"P2 at {test(done, '%', 'VWC')}"
        elif not done.get("peak_reached"):
            first = f"P2 once {test(done, '%', 'VWC')} and then {_num(left)}% has run off"
        else:
            first = f"P2 after {_num(left)}% more runoff" if left else "P2"
        # Maximum P1 shots counts every P1 shot, the runoff's too.
        shot = "ramp shot" if left is None else "P1 shot"
        parts.append(first + shots + ec + (f", or after {more(most, shot)}" if most else ""))
        return " · ".join(parts)
    topup, off = find("p2_topup"), find("lights_off")
    if topup or off:
        # A held plan leaves the routine shots out: then only lights-off is left.
        dilute = find("p2_dilute")
        # Under the trigger, a maintenance shot may still wait out the time between P2 shots.
        wait = when(topup) if topup else None
        below = wait and topup.get("now") is not None and topup["now"] < (topup.get("value") or 0)
        parts = [
            (f"shot at {wait} (VWC {_num(topup['now'])}% under {_num(topup.get('value'))}%)" if below
             else f"shot when {test(topup, '%', 'VWC')}{reading(topup, '%')}") if topup else None,
            _hold_words(find("p2_hold"), "dryback hold shot", when, test, reading, whose),
            f"dilution if {test(dilute, '', 'pwEC')}{reading(dilute, '')}" if dilute else None,
            # By, not at: in its last three hours P2 moves early when the night is too short to dry.
            f"P3 by {when(off) or 'lights-off'}" if off else None,
        ]
        return " · ".join(part for part in parts if part)
    rescue, hold = find("p3_emergency"), find("p3_hold")
    if rescue and hold and (hold.get("value") or 0) <= (rescue.get("value") or 0):
        hold = None  # a rescue level at or over the dryback's end fires first, every time
    if rescue or hold:
        on = find("lights_on")
        # Under its level, a rescue may still wait out the time between P3 shots, as a hold may.
        due = when(rescue) if rescue else None
        rescuing = due and rescue.get("now") is not None and rescue["now"] < (rescue.get("value") or 0)
        parts = [
            _hold_words(hold, "shot", when, test, reading, whose),
            # The reading is said once: with the hold, beside it.
            (f"rescue shot at {due} (VWC {_num(rescue['now'])}% under {_num(rescue.get('value'))}%)" if rescuing
             else f"rescue shot if {test(rescue, '%', 'VWC')}{'' if hold else reading(rescue, '%')}") if rescue else None,
            f"P0 at {when(on) or 'lights-on'}" if on else None,
        ]
        return " · ".join(part for part in parts if part)
    return ""

# How a room is plumbed, as DECLARED in the integration's setup and published as the descriptor's
# `plumbing`: layout -> (has a pump switch, has a main-line valve). The integration carries the same
# table (custom_components/crop_steering/plumbing.py); tests/test_plumbing.py pins the two together.
PLUMBING_LAYOUTS = {
    "valves_only": (False, False),
    "pump_valves": (True, False),
    "mainline_valves": (False, True),
    "pump_mainline_valves": (True, True),
    "pump_one_valve": (True, False),
}
# The layouts whose one valve waters every zone of the room at once (owner, 2026-10-22: a pump and a
# fertigation valve for three zones). The zones keep their own probes and readings, and share one phase,
# one set of targets and every shot (_valve_group).
ONE_VALVE_LAYOUTS = frozenset({"pump_one_valve"})
# How long a zone's moisture that has stopped changing is still steered by, in minutes. A reading that
# had stayed the same for 20 minutes was not steered by (_read_sensor). In a one-valve room its zone left
# the room's reading, which jumped to the others': one grow's probes held still for up to 80 minutes on
# quiet nights (30 Oct 2026) and the jumps passed for drybacks, and another's 100% made the day's peak
# while its other zone was out (3 Nov). A zone with a valve of its own went blind and was watered on its
# timer. A third grow's held still at 69.8% for 36 minutes on a quiet night in early veg (25 Nov), its EC
# still moving,
# and the timer's shot wet it back up to its peak 2.5 hours before lights-on. Two readings still leave
# after 20 minutes (_group_readings, _own_moisture): 100%, the top of the scale, which a probe sitting
# in water reads, and one under the rescue level, which would fire rescue shots that no daily limit stops.
STILL_KEEP_MIN = 120
# How long a zone's EC may stay the same and still be steered by, in minutes. Moisture that hasn't changed
# for 20 minutes is not steered by (_read_sensor), but a root-zone EC holds still for hours: a THC-S
# reports it in coarse steps, and Home Assistant keeps no reading that repeats the last, so a steady EC
# looked like a dead probe. One grow's held still for up to 3.9 hours (20-22 Nov 2026), and at 20 minutes it
# was dropped for 40% of its P2 time: EC shot sizing, dilution, flushes and EC learning all paused, and
# CS-104 was raised each time. An EC correction already waits EC_SETTLE_MIN for a settled reading, so
# trusting a still one longer can't make corrections come closer together.
EC_STILL_KEEP_MIN = 360
# A run of lights-off shots that a zone's own probe doesn't show (CS-105). With the lights off plants
# drink little, so a reading that keeps falling through shots says the water isn't reaching the probe, or
# is taking hours to. Each shot that doesn't show is followed by the next once the time between P3 shots
# has passed, and they add up. In one grow a zone's dryback hold took 7 to 11 shots a night, 28 to 44% of
# its pot, before its reading rose, 3 to 5 hours after the first (30 Nov to 6 Dec 2026), and its valve
# watered the grow's other zone with every one. Only a shot into a zone at least UNSHOWN_ROOM_PTS under its peak of the day
# starts a run: near full, water runs through and a reading rightly stays put. It changes no watering.
# Since a dryback hold shot the probe hasn't shown holds the next one back (_hold_watch), a run of one
# such shot is said as well, as a run of UNSHOWN_SHOTS rescues is: rescue shots never wait.
UNSHOWN_SHOTS = 4  # shots in the run before it is said
UNSHOWN_MIN = 60  # minutes from the run's first shot before it is said
UNSHOWN_FALL_PTS = 1.0  # how far under its reading at the first shot the zone has fallen
UNSHOWN_RISE_PTS = 2.0  # a rise this far off the run's lowest reading answers it, as one over its first does
UNSHOWN_GAP_MIN = 120  # a longer wait for the next shot ends the run
UNSHOWN_ROOM_PTS = 10.0  # how far under its peak of the day a zone has room for a shot to show
# The longest the next dryback hold shot waits for the probe to show the last one (_hold_watch). A probe
# the water reaches only once the cube is nearly full may never show one hold shot. On the night of
# 11 Dec 2026 neither of a grow's probes rose after its one 4% hold shot at 23:43, and with nothing after
# it one zone dried from 61.9% to 49.4% by lights-on. So the next may go in once this has passed, one every
# HOLD_WAIT_MAX_MIN at most while none shows, instead of stacking or stopping.
HOLD_WAIT_MAX_MIN = 120
# How long after a shot a zone's moisture reading starts to count toward its peak of the day, in minutes
# (_drained). Until then the probe can read water still running through, and P3's dryback, a percentage
# of that peak, held the zone short of the dryback set. On 12 Dec 2026 a grow's zone read over 88% for half an
# hour as its ramp ran through it, peaking at 92.3%, and settled at 84.4% within the hour. Its 30%
# dryback line was 64.6%, not 59.1%, and three hold shots held it at a 24% dryback from where it
# settles. The quiet time Auto setpoints reads drybacks after (auto_setpoints.QUIET_MIN).
PEAK_SETTLE_MIN = auto_setpoints.QUIET_MIN


def _shows(start, low, reading):
    """Whether a zone's probe has shown the shots that went in since it read `start`: its reading has
    risen UNSHOWN_RISE_PTS off its lowest since (`low`), or a point over where it was. CS-105's run and
    the dryback hold's wait (_hold_watch) end on it."""
    return reading >= low + UNSHOWN_RISE_PTS or reading >= start + 1.0


def combine_readings(values, method="Average"):
    """Readings made one, as the integration makes a zone's probes one (calculations.combine_probes):
    their average (also for a method it does not know), median, lowest or highest. None for none."""
    values = [float(v) for v in values]
    if not values:
        return None
    if method == "Median":
        value = statistics.median(values)
    elif method == "Lowest":
        value = min(values)
    elif method == "Highest":
        value = max(values)
    else:
        value = sum(values) / len(values)
    return round(value, 2)


def with_plumbing(hw, descriptor):
    """Carry a declared layout, and a mapped reservoir, into a room's hardware map. A room that never
    declared one, or has no reservoir, keeps exactly the map it always had, so an install from before
    either behaves (and fingerprints) as it did.

    The integration publishes a pump or main line that isn't mapped as "". Here it is None, which is
    what a shot's record (_inflight_record) and the rooms on one line (_line_in_use) go by."""
    for key in ("pump", "mainline"):
        hw[key] = hw.get(key) or None
    if (descriptor or {}).get("plumbing"):
        hw["plumbing"] = descriptor["plumbing"]
    reservoir = reservoir_map(descriptor)
    if reservoir:
        hw["reservoir"] = reservoir
    return hw


# ---------------------------------------------------------------- nutrient batches
# A room's reservoir, refilled and dosed by this controller: the integration's feed.py says how
# much, Rooms & hardware maps the switches, and the descriptor carries them only when mapped.
# Why a room is held while a saved setup change waits for the controller to take it on: in the zone
# status ("Blocked: …", 80 characters), the heartbeat's setup_pending and CS-207's "Blocked by". It
# said "Setup changed; disarm current and requested engine flags and verify hardware OFF" before 1.4.1.
SETUP_WAITING = "Setup change waiting (taken on while watering is off)"
# The same when only hardware still running holds it: watering is off, the change switches nothing
# differently, or a restart is taking on again the setup it had.
SETUP_RUNNING = "Setup change waiting (taken on once every pump and valve reads off)"
RESERVOIR_KEYS = (
    "reservoir_distance_sensor",
    "fresh_water_switch",
    "recirc_switch",
    *(f"doser_{number}_switch" for number in range(1, 7)),
)
# A batch's steps: filling (the fresh water runs), filling_mixing (from half-way, the pump and the
# recirculation line running too, for one pause before the first dose), dosing (one doser on), pausing
# (between dosers) and mixing (recirculating after the last dose: until the fill's end, and at least
# its mix time). The fresh water runs until the fill's end (fill_end) whatever the step, so the doses
# go in while it fills. settling, an older controller's circulation before the first dose, is still
# known in a saved record, so a batch a restart interrupted there is switched off.
BATCH_STEPS = ("filling", "filling_mixing", "dosing", "pausing", "mixing", "settling")
# Steps that end by switching off something that must not run long: the fresh water, a doser. While
# one runs in any room, no room starts a shot, which would hold this loop past the moment to stop it.
# Any other step runs the fresh water too until the fill's end (batch_timed).
BATCH_TIMED = ("filling", "filling_mixing", "dosing")
# How each step reads where a shot waits for it, and in the log.
BATCH_STEP_WORDS = {"filling": "filling", "filling_mixing": "filling and mixing", "dosing": "dosing",
                    "pausing": "between dosers", "mixing": "mixing", "settling": "mixing"}
# Why a shot waits while the room's recirculation solenoid reads on with no refill running
# (Controller._recirc_on), where it waits and in the log. The dashboard knows it by its start.
RECIRC_HOLD = "recirculation on (a shot would only go back into the reservoir)"
# A shot that takes far more from the reservoir than this room's shots usually do: water escaping, from
# a burst line, a loose fitting or a lateral off its clip (a grow, 21 Nov 2026: from the 10:15 shot each
# 7.2 L shot took about 40 L, until the tank ran dry). Judged once the level has settled after a shot,
# against how far this room's shots USUALLY take the level down for their litres, learned from its own
# shots: a room whose drippers give more than set takes more from its tank every shot (one grow's took 1.45
# times their litres), and that is its normal. In points of the level, so a room whose refills have
# never shown what 1% holds (filled by hand) is judged too; its litres are said where they have.
DRAW_SETTLE_S = 120.0  # after a shot, how long before the level counts as settled
DRAW_STALE_S = 1800.0  # a shot judged by now never will be (no reading since): the next starts afresh
DRAW_LEARN_SHOTS = 3  # shots whose average is the room's usual before any is judged a leak
DRAW_ALPHA = 0.3  # from then on, the weight of each new normal shot in it...
DRAW_STEP = (0.5, 2.0)  # ...which counts as at most this far from the usual: one odd reading moves it little
DRAW_MIN_L = 2.0  # what a shot (or shots in a row) must give to be judged on the level at all
# The leak check's settings when the integration sends none (one from before it): a shot is leaky once
# it takes this many times its usual and at least this many litres more; watering holds at the second.
LEAK_FACTOR, LEAK_MIN_L = 3.0, 10.0
LEAK_NOISE_PCT = 2.0  # ...and more than this many points of the level over its usual: a level's wobble
# A shot that takes almost nothing from the reservoir, this share of what this room's shots usually take
# for their litres or less, and the leak litres (and LEAK_NOISE_PCT) short of it or more, is dry: its
# water most likely didn't reach the plants. A pump that lost its prime, a valve that didn't open or a
# blocked filter does that. A grow, 17 Dec 2026: the reservoir ran dry at 07:18, and the 13 ramp shots after
# its refill took nothing from it while every probe kept drying. Each taught the check that the grow's shots
# take less, until it held a sixth of what they take, and the next two normal shots read as a leak. A dry
# shot is said at once (CS-710), and it teaches nothing. Neither does one that takes this share or less but
# is within the margin of it, a small shot on a level that wobbles, which nothing says.
DRY_SHARE = 1 / 3
# Under this many litres from the reservoir for each litre of shots, a usual can't be what a room's shots
# take: it most likely came from dry shots, learned before they taught nothing. Forgotten once
# (_draw_plausible), and the check learns it again.
DRAW_PLAUSIBLE_L = 0.5
# Why a shot waits while two shots in a row took far more from the reservoir than usual. Still run: the
# shots a plan hold never stops (PLAN_HOLD_EXEMPT: the rescues and a test shot), and any shot for a zone
# at or under its rescue level, or whose watchdog is due (_leak_block). Better to try and get some water
# on the plants than to let them die (the owner, 21 Nov 2026). The dashboard knows it by its start.
LEAK_HOLD = "leak suspected: two shots took far more from the reservoir than usual"
BATCH_LOW_PASSES = 3  # passes a refill must read due before an automatic one starts (one bad echo)
FILL_RISE_PCT = 5.0  # half-way through its fill, the reservoir must read at least this much fuller
LEARN_RISE_PCT = 10.0  # a refill that raised it less than this does not teach its litres per 1%
# Before a refill has shown how much its fill raises the level, one asked for by hand starts only from
# this low, or the room's minimum if higher: a timed fill into a fuller reservoir could overflow it.
UNLEARNED_FILL_FROM_PCT = 10.0
LEVEL_MISSING_PASSES = 5  # passes the level sensor may read nothing before it is reported (CS-705)
# The refill reminder (CS-706), while nothing refills the reservoir by itself: said after
# BATCH_LOW_PASSES passes in a row at or under the room's reminder level, again each day it stays
# there, and taken down once the level reads this many points above it.
REMIND_EVERY_S = 86400.0
REMIND_CLEAR_PCT = 5.0
# The card's refill estimate (cards.refill_estimate), as the dashboard's Reservoir card works it out:
# from the level's last REFILL_CARD_HOURS (a little over the day it goes by), again every REFILL_CARD_S.
REFILL_CARD_HOURS = 25
REFILL_CARD_S = 600.0
# Between passes, while a batch fills or doses, how often it is checked for a reason to stop (the
# room's watering switched off, a switch gone off): the fresh water stops within seconds, not a pass.
# Every running batch is checked this often for Home Assistant going away, so a restart between two
# passes pauses it (_ha_answers) instead of looking like its switches being switched off.
BATCH_WATCH_S = 5.0
# While Home Assistant is away (a restart, an update), how often it is looked for again.
HA_AWAY_POLL_S = 5.0
# Once Home Assistant is back, how long a paused refill waits for its switches to read again (ESPHome
# devices reconnect a few seconds after Home Assistant has started) before it stops instead.
RESUME_GRACE_S = 180.0
# A refill paused by the controller app stopping (an update, a Rebuild, a restart) carries on when the
# app is back within this long; back later (stopped by hand, say), it stops as before.
APP_RESUME_S = 600.0
# How far before Home Assistant was seen going away to look in a switch's history for when it went
# off: Home Assistant switches it off as it shuts down, a moment before it stops answering, and a
# step that isn't watched between passes may only see that at the next pass.
WENT_OFF_LOOKBACK_S = 180.0
MAX_DOSE_S = 1800.0  # a doser's longest run; a plan asking more is not run
# A "Mix a Batch Now" press older than this when the controller first sees it is not acted on: it
# waited while the controller was stopped, and a batch must not start hours after it was asked for.
BATCH_REQUEST_S = 1800.0
# A test refill a person ran anyway (Settings → Rooms & hardware) says so on the feed plan sensor, mix_force_until,
# set this long after the moment just before its press (the integration's feed_api.FORCE_S).
MIX_FORCE_S = 120.0
TEST_SHOT_S = 10  # how long a zone's Test Shot waters it
# A zone's Relearn Peak press older than this when the controller first sees it (pressed while the
# controller was stopped for longer) is noted, not acted on.
RELEARN_REQUEST_S = 1800.0
# A Test Shot press older than this when the controller sees it is not acted on: the person testing is
# watching the drippers, and a shot long after they asked for it tests nothing for them.
TEST_REQUEST_S = 600.0


def reservoir_map(descriptor):
    """The room's reservoir and dosers from its descriptor, or None when none is mapped."""
    d = descriptor or {}
    dosers = {n: d[f"doser_{n}_switch"] for n in range(1, 7) if d.get(f"doser_{n}_switch")}
    parts = {
        "distance": d.get("reservoir_distance_sensor") or None,
        "fresh": d.get("fresh_water_switch") or None,
        "recirc": d.get("recirc_switch") or None,
    }
    if not dosers and not any(parts.values()):
        return None
    return {**parts, "dosers": dosers}


def fresh_batch():
    return {
        "step": "idle",
        "started": None,
        "until": None,  # when the step in progress ends
        "index": 0,  # the dose in progress, or next after a pause
        "on_at": None,  # when the doser in progress was switched on
        "plan": None,  # what this batch runs: the feed plan as it was when it started
        "dosed": {},  # doser -> mL it gave
        "last_request": None,  # the "Mix a Batch Now" press last dealt with
        "last": None,  # how the last batch ended
        "low_seen": 0,  # passes in a row a refill read due
        "armed": True,  # an automatic batch may start: false after one, until a refill reads not due
        "litres_per_pct": None,  # what 1% of the reservoir holds, learned from refills; None until one
        "start_pct": None,  # the level when the batch running now started, or None
        "fill_end": None,  # when its fresh water stops; None once it has
        "interrupted": None,  # stopped by the app stopping: said once when it starts again
        "switches": None,  # what this batch drives, taken when it starts (so a restart can stop them)
        "reminded_at": None,  # when the refill reminder (CS-706) was said; None while it is not up
        # When Home Assistant was seen going away while this batch ran: it is paused, and carried on
        # or stopped cleanly once Home Assistant is back (_batch_resume). None while it runs.
        "away": None,
        # When the controller app stopped while this batch ran (_safe_off): it is paused too, and the
        # app carries it on if it is back within APP_RESUME_S. None while it runs.
        "app_stopped": None,
        # How far this room's shots usually take the reservoir's level down, points a litre of shots
        # (learned from shots judged normal, _draw_judge), and how many have taught it: None and 0
        # until one has.
        "draw_pct_per_l": None,
        "draw_n": 0,
        "leaky": 0,  # shots in a row that took far more than usual (CS-708 at the first)
        "dry": 0,  # shots in a row that took almost nothing (CS-710 at the first)
        # Watering held for a leak, from the second such shot (CS-709): when, and what it took. None
        # while not held. Switching the room's watering off clears it.
        "leak_hold": None,
        # The room's Relearn Leak Check press last dealt with (_draw_relearn), and whether a usual
        # learned before dry shots taught nothing has had its one check (_draw_plausible).
        "draw_relearned": None,
        "draw_checked": False,
        # The room's Clear Leak Warning press last dealt with (_draw_clear).
        "draw_cleared": None,
    }


def restore_batch(saved):
    """A saved batch record, or a fresh one; a value of the wrong kind falls back to its default."""
    batch = fresh_batch()
    if not isinstance(saved, dict):
        return batch
    kinds = {"step": str, "index": int, "dosed": dict, "low_seen": int, "armed": bool, "draw_n": int, "leaky": int,
             "dry": int, "draw_checked": bool}
    for key, default in batch.items():
        value = saved.get(key, default)
        wanted = kinds.get(key)
        if wanted is not None and type(value) is not wanted:
            continue
        if key in ("litres_per_pct", "start_pct", "draw_pct_per_l") and value is not None and not (
            type(value) in (int, float) and math.isfinite(value) and (value > 0 or key == "start_pct")
        ):
            continue
        if key in ("fill_end", "reminded_at", "away", "app_stopped", "draw_relearned", "draw_cleared") and value is not None and not isinstance(
            value, str
        ):
            continue
        if key in ("plan", "last", "interrupted", "switches", "leak_hold") and value is not None and not isinstance(
            value, dict
        ):
            continue
        batch[key] = value
    if batch["step"] not in ("idle", *BATCH_STEPS):
        batch["step"] = "idle"
    return batch


def batch_timed(batch):
    """Whether a batch runs something that must not run long: a timed step (BATCH_TIMED), or any step
    while its fresh water still runs, until the fill's end (the doses go in while it fills)."""
    step = batch.get("step")
    return step in BATCH_TIMED or (step not in (None, "idle") and batch.get("fill_end") is not None)


def feed_plan(attrs):
    """The feed plan sensor's attributes as a batch runs them, or None when they cannot be. Every
    dose is checked again here: a doser never runs on a number this cannot read. A dose longer than
    MAX_DOSE_S is the plan's problem, so no batch starts, rather than the whole plan unread: the
    plan also carries the reservoir's level and minimum, which watering is held at."""
    if not isinstance(attrs, dict):
        return None
    try:
        plan = {key: float(attrs[key]) for key in ("fill_s", "batch_l", "pause_s", "mix_s")}
        # The reservoir's distances, minimum and refill reminder: an integration from before them has
        # none (0: no level, no minimum, no reminder); settle_s is an older integration's, read and
        # not used.
        for key in ("full_mm", "empty_mm", "min_pct", "remind_pct", "settle_s"):
            plan[key] = float(attrs.get(key) or 0.0)
        doses, too_long = [], None
        for dose in attrs.get("doses") or []:
            number, ml, seconds = int(dose["doser"]), float(dose["ml"]), float(dose["seconds"])
            if not 1 <= number <= 6 or not 0 <= ml < 1e6 or not 0 <= seconds:
                return None
            label = str(dose.get("label") or f"Doser {number}")
            if seconds > MAX_DOSE_S and too_long is None:
                too_long = (f"{ml:g} mL of {label} on doser {number} would take {math.ceil(seconds / 60)} "
                            f"minutes, and a doser runs at most {MAX_DOSE_S / 60:.0f} minutes")
            doses.append({"doser": number, "label": label, "ml": ml, "seconds": seconds})
    except (KeyError, TypeError, ValueError):
        return None
    if not all(math.isfinite(value) and value >= 0 for value in plan.values()):
        return None
    plan.update(stage=attrs.get("stage"), problem=attrs.get("problem") or too_long, doses=doses,
                feed_ec=_recipe_feed_ec(attrs.get("feed_ec")), **_leak_settings(attrs))
    return plan


def _leak_settings(attrs):
    """The leak check's settings from the feed plan sensor: an integration from before them sends none,
    and the check runs on its own defaults (LEAK_FACTOR, LEAK_MIN_L, holding). A factor of 0 is off."""
    def number(key, default, low, high):
        try:
            value = float(attrs[key])
        except (KeyError, TypeError, ValueError):
            return default
        return value if math.isfinite(value) and low <= value <= high else default

    hold = attrs.get("leak_hold")
    return {
        "leak_factor": number("leak_factor", LEAK_FACTOR, 0.0, 20.0),
        "leak_min_l": number("leak_min_l", LEAK_MIN_L, 0.0, 500.0),
        "leak_hold": hold if isinstance(hold, bool) else True,
    }


def _recipe_feed_ec(value):
    """The feed recipe in use's feed EC, mS/cm, or None: not given, from an integration from before
    recipes had one, or not a number from 0.1 to 10 (the most a recipe accepts)."""
    try:
        ec = float(value)
    except (TypeError, ValueError):
        return None
    return ec if math.isfinite(ec) and 0.1 <= ec <= 10.0 else None


def level_mm(reading):
    """A distance sensor's reading in mm (it may report mm, cm or m), or None."""
    state, attrs = reading[0], (reading[1] or {})
    try:
        value = float(state)
    except (TypeError, ValueError):
        return None
    factor = {"mm": 1.0, "cm": 10.0, "m": 1000.0, "": 1.0}.get(
        str(attrs.get("unit_of_measurement", "")).strip().lower()
    )
    return value * factor if factor is not None and math.isfinite(value) else None


def level_pct(mm, full_mm, empty_mm):
    """How full the reservoir is, %: 100 at its distance when full, 0 at its distance when empty (the
    sensor is above the water, so the distance grows as it empties), clamped between. None without a
    reading, or without both distances in the right order."""
    if mm is None or not 0 < full_mm < empty_mm:
        return None
    mm = min(max(mm, full_mm), empty_mm)
    return 100.0 - (mm - full_mm) / (empty_mm - full_mm) * 100.0


def _when(value):
    try:
        return datetime.fromisoformat(value) if value else None
    except (TypeError, ValueError):
        return None


def _shown(value):
    """A time this process keeps (naive, local), with its UTC offset, for the dashboard: a browser in
    another time zone then reads the same moment."""
    at = _when(value) if isinstance(value, str) else value
    return at.astimezone().isoformat(timespec="seconds") if at is not None else None


def _local(value):
    """A time Home Assistant reports (with its UTC offset) as this process's local time, or None."""
    at = _when(value)
    if at is not None and at.tzinfo is not None:
        at = at.astimezone().replace(tzinfo=None)
    return at


def plumbing_hold(hw, zones=()):
    """Why a room must not be watered given the plumbing it DECLARED, or None.

    Undeclared (every install set up before this existed): None - pump and main-line are used when
    mapped and skipped when not, as before. Declared: the switches have to match the declaration.
    Without this, a pumped room whose pump mapping was cleared (or lost) looked exactly like a
    one-switch tent: the valve opened, no pump ran, and the shot was counted as delivered while
    the plants got nothing. A declaration turns that silent dry run into a hold with a reason.

    `zones`, the room's zones in use, are held to their valves too: one valve for all of them where
    the room says so (ONE_VALVE_LAYOUTS), else a valve each, declared or not. Two zones on one valve
    without it were watered once for each zone that wanted water, every zone getting that many times
    the water while each counted one shot.
    """
    layout = (hw or {}).get("plumbing")
    valves = (hw or {}).get("valves") or {}
    used = {zone: valves.get(zone) for zone in zones if valves.get(zone)}
    if layout in ONE_VALVE_LAYOUTS and len(set(used.values())) > 1:
        return (
            "setup says one valve waters every zone, but its zones are mapped to different valves ("
            + ", ".join(f"zone {zone} {valve}" for zone, valve in sorted(used.items()))
            + ") - not watering until they agree; map the one valve in the PHASE Control setup"
        )
    if layout not in ONE_VALVE_LAYOUTS:
        shared = {}
        for zone, valve in sorted(used.items()):
            shared.setdefault(valve, []).append(zone)
        for valve, on in shared.items():
            if len(on) > 1:
                return (
                    f"zones {', '.join(map(str, on[:-1]))} and {on[-1]} are mapped to one valve ({valve}) - "
                    "not watering them once for each zone: give each zone its own valve, or set the "
                    "room's plumbing to a pump, then one valve for all the zones"
                )
    if not layout:
        return None
    needs = PLUMBING_LAYOUTS.get(layout)
    if needs is None:
        return (
            f"setup declares a plumbing layout this controller does not know ({layout!r}) - not "
            "watering on a guess; update the controller app to match the integration"
        )
    for key, needed, label in (
        ("pump", needs[0], "pump"),
        ("mainline", needs[1], "main-line valve"),
    ):
        mapped = bool(hw.get(key))
        if needed and not mapped:
            return (
                f"setup says this room has a {label}, but no {label} switch is mapped - not watering "
                f"without it; map the {label} in the PHASE Control setup, or change the room's plumbing"
            )
        if mapped and not needed:
            return (
                f"setup says this room has no {label}, but a {label} switch is mapped ({hw[key]}) - "
                "not watering until they agree; clear it, or change the room's plumbing"
            )
    return None


class Room:
    """One fully-isolated grow room the engine steers. `prefix` is "" for the default
    (un-prefixed) room or "<slug>_" for an additional room, applied to every
    crop_steering_* entity id. Holds the room's config AND its mutable runtime state
    so rooms never clobber each other."""

    def __init__(
        self,
        slug,
        prefix,
        zones,
        hardware,
        enable_flag,
        opt_lon,
        opt_loff,
    ):
        self.slug = slug  # "default" or the room slug
        self.prefix = prefix  # "" or "<slug>_"
        self.zones = zones  # {z: {"vwc": entity, "ec": entity}}
        self.hw = hardware  # {"pump":.., "mainline":.., "valves":{z:..}}
        self.enable_flag = (
            enable_flag  # the per-room KILL SWITCH (must be ON to actuate)
        )
        # lights: fall back to these option values until the integration entity is read
        self.opt_lon = opt_lon
        self.opt_loff = opt_loff
        self.lights_on_hour = opt_lon
        self.lights_off_hour = opt_loff
        self._lights_logged = False
        # per-room mutable runtime state
        self.state = {}  # {z: zone_state}
        self.hardware_fault = (
            None  # durable hold; explicit OFF + verified hardware recovery
        )
        # write-ahead record of the shot in flight: what it opened and when (see _execute_shot)
        self.shot_inflight = None
        self.batch = fresh_batch()  # the room's nutrient batch (see Controller._batch_tick)
        self._vmax_wetup = {}  # z -> P1 wet-up VWC series (resets each P0)
        self._vmax = {}  # z -> (vmax, confidence) advisory
        self._blind_zones = set()
        self._blind_since = {}  # z -> when its probe was first seen unreadable in this run of it
        self._test_seen = {}  # z -> its Test Shot button's state last seen (the time it was last pressed)
        self._was_lights_on = None
        # when this room was seen switched off (see _room_switched_on); durable, None when not known
        self._off_since = None
        # what the room last reported, repeated while a shot holds the loop (Controller._keep_alive)
        self._beat = None  # (hardware_fault, room_active) of its last heartbeat
        self._beat_at = None  # and when, by time.monotonic()
        self._statuses = {}  # z -> (label, reason) of its zones' last status
        self._status_at = {}  # z -> when, by time.monotonic()


class Controller:
    def __init__(self):
        o = load_options()
        # ---- shared (cross-room) config ----
        # notify_service is OPTIONAL with an empty default: unset = no mobile push (persistent
        # notifications still fire), never a fallback to the developer's phone.
        self.notify_service = (o.get("notify_service") or "").strip()
        self.notify_min = float(o.get("notify_min", 30))
        self.instance_name = o.get("instance_name", "PHASE Control")
        # External operator holds (tank dosing / manual fill / flush). Facility-specific, so
        # they are an OPTION with an empty default — an install without them never holds on
        # them. Configure your own input_boolean/switch ids to enable.
        self.hold_entities = [e for e in (o.get("hold_entities") or []) if e]
        self.blind_fallback_min = float(o.get("blind_fallback_min", 90))
        self.loop_seconds = float(o.get("loop_seconds", 60))
        self.flow_lps = float(
            o.get("flow_lps", 0.02)
        )  # generic last-resort fallback — real flow is computed live per zone
        self.substrate_l = float(
            o.get("substrate_l", 5)
        )  # generic last-resort fallback — real volume read live from the integration
        self._opt_lon = float(o.get("lights_on_hour", SHIPPED_LIGHTS[0]))
        self._opt_loff = float(o.get("lights_off_hour", SHIPPED_LIGHTS[1]))
        # Live installs always use /data/state.json (HA-managed, survives Rebuild). The env
        # override exists so a test/dev rig can redirect the file BEFORE this constructor's
        # own _load_state()/adoption pass reads and writes it.
        self._state_path = os.environ.get("F2_STATE_PATH") or "/data/state.json"
        self._old_beat = self._keep_old_heartbeat(o.get("old_heartbeat_name"))
        self._busy = False
        self._shot_room = None  # the room whose shot is in flight (see _execute_shot / _safe_off)
        # When Home Assistant was seen going away (a restart, an update) and when it was seen back
        # (_ha_answers): None while it answers, and before it has ever been away.
        self._ha_away_since = None
        self._ha_back_at = None
        self._started = datetime.now()  # a refill the app stopped is judged by how long it was down
        self._alerted = {}
        self._alert_codes = {}  # key -> the code last raised under it (see _alert_due)
        self._fused_id_cache = (
            {}
        )  # (prefix,metric,zone) -> resolved fused-sensor entity_id
        self._activity = []
        # Each setting's value at its last read, and when: a change is logged with who made it.
        self._settings_seen = {}
        self._people_cache = (0.0, {})  # (when read, user id -> person name)
        self._last_notify = None
        # Whether a vitals notification may be up in Home Assistant. After a restart it may be.
        self._vitals_up = True
        # And whether its copy may be on a phone (_vitals_off_phones). After a restart it may be.
        self._vitals_phone = True
        # What the phones have of each standing problem, by its key (_phone_alert), the copies still to
        # be taken off them (_phone_clear), and the phone settings last read from each room's descriptor
        # (_phone_settings). Kept in memory, as _alerted is.
        self._phone = {}
        self._phone_clears = {}
        self._phone_known = {}
        self._start = datetime.now()
        self._last_discovery = self._start
        self.rediscover_seconds = float(o.get("rediscover_seconds", 300))
        self._defaulted = (
            {}
        )  # entity_id -> consecutive loops it fell back to an engine default
        self._defaulted_this_loop = set()
        self._n_defaulted = 0

        # ---- the DEFAULT room ----
        # Hardware (pump/mainline/valves) comes from the integration's published
        # engine_config descriptor — the operator maps it once in the PHASE Control UI.
        # `hardware`/`zones` keys in options.json still win when present, but they are NOT
        # in the Supervisor schema (the UI rejects unknown keys) — they exist for the test
        # harness and hand-built dev setups only. There is NO facility-specific fallback:
        # an unmapped room holds SAFE (see _blocked) rather than actuating another
        # install's entities.
        # Sensors are owned by the INTEGRATION: it fuses every probe you map to a zone
        # into sensor.crop_steering_vwc_zone_N / _ec_zone_N; the engine reads those.
        desc = self._default_descriptor()
        self._options = o
        self._default_provisional = False
        zones_opt = o.get("zones")
        if zones_opt:
            zones = {int(k): v for k, v in zones_opt.items()}
        else:
            zone_ids, self._default_provisional = self._default_zone_ids(o, desc)
            zones = self._default_zone_map(zone_ids)
        hw = o.get("hardware")
        if not hw:
            valves = {int(k): v for k, v in (desc.get("valves") or {}).items() if v}
            if valves:
                # A zone needs its valve. Pump and mainline are used when mapped and skipped when
                # not: a tent with one smart plug is a complete room (see _execute_shot).
                hw = with_plumbing({
                    "pump": desc.get("pump") or None,
                    "mainline": desc.get("mainline") or None,
                    "valves": valves,
                }, desc)
            else:
                # unmapped — _blocked() holds every zone and alerts until it's configured
                hw = {"pump": None, "mainline": None, "valves": {}}
        hw["valves"] = {int(k): v for k, v in hw["valves"].items()}
        default_room = Room(
            slug="default",
            prefix="",
            zones=zones,
            hardware=hw,
            enable_flag=self._default_enable_flag(o, desc),
            opt_lon=self._opt_lon,
            opt_loff=self._opt_loff,
        )
        if self._default_provisional and not default_room.zones:
            log(
                "config: the PHASE Control integration has not published a room yet, so there is "
                "nothing to drive. Add it in Home Assistant (Settings > Devices & services > Add "
                "integration > PHASE Control). This controller checks every loop and picks the room "
                "up by itself: no restart needed."
            )
        elif not default_room.hw.get("valves"):
            log(
                "config: default room has NO hardware mapped — holding safe. Map each zone's valve "
                "(and the pump and mainline, if the room has them) in the PHASE Control integration "
                "(or the add-on `hardware` option)."
            )
        self.rooms = [default_room]
        # ---- additional rooms: discovered from the integration's published descriptors ----
        self.rooms.extend(self._discover_rooms())

        if len(self.rooms) > 1:
            log(
                "rooms:",
                ", ".join(
                    f"{r.slug}(prefix='{r.prefix}', {len(r.zones)}z, kill={r.enable_flag})"
                    for r in self.rooms
                ),
            )

        # state for all rooms (nested by slug; old flat single-room files load as 'default')
        self._load_state()
        self._apply_setup_descriptors()  # Gate tombstones/revisions before the very first shot.
        signal.signal(signal.SIGTERM, self._safe_exit)
        signal.signal(signal.SIGINT, self._safe_exit)

    @staticmethod
    def _default_zone_map(zone_ids):
        return {
            z: {
                "vwc": f"sensor.crop_steering_vwc_zone_{z}",
                "ec": f"sensor.crop_steering_ec_zone_{z}",
            }
            for z in zone_ids
        }

    def _default_zone_ids(self, options, descriptor):
        """Which zones the default room has -> (zone ids, provisional).

        `provisional` means the answer is only a stand-in because the integration could not be
        asked yet; the room is then re-resolved every loop until it can (see _rediscover).

        The `num_zones` option (default 3) is documented as "only used if Home Assistant isn't
        reachable at startup". It was ALSO used when Home Assistant was up and the integration
        simply had not been set up yet, which is every first install where the app is started
        first: a one-zone tent got zones 2 and 3 that do not exist, each reporting "no hardware
        mapped", until the new setup happened to be adopted. Nothing is invented now.
        """
        # The descriptor owns the zone list. Sensors can appear one at a time while HA starts,
        # and retired sensors can outlive their zones; neither should redefine a configured room.
        if descriptor:
            ids = descriptor.get("active_zone_ids")
            if isinstance(ids, list) and ids and all(type(z) is int and 1 <= z <= 64 for z in ids):
                return sorted(ids), False
            count = int(descriptor.get("num_zones") or len(descriptor.get("valves") or {}) or 0)
            if count:
                return list(range(1, count + 1)), False
        n = self._detect_zones("", 0)
        if n:
            # Without a descriptor this may still be a partial startup inventory. Keep checking
            # until the room definition arrives, unless the operator supplied the hardware map.
            return list(range(1, n + 1)), not bool(options.get("hardware"))
        fallback = list(range(1, int(options.get("num_zones", 3)) + 1))
        if options.get("hardware"):  # hand-mapped in the app options: their zone count stands
            return fallback, False
        if ha_get_all():  # Home Assistant answers, and there is no room in it yet
            return [], True
        return fallback, True  # Home Assistant unreachable: the documented fallback, for now

    def _default_enable_flag(self, options, descriptor):
        legacy = "input_boolean.f2_control_enabled"
        requested = descriptor.get("enable_flag")
        configured = options.get("enable_flag", legacy)
        # Fresh native setups have a real integration switch and no legacy YAML
        # helper. Do not make the old schema default mask that new explicit flag.
        if (
            descriptor.get("setup_revision", 0) > 0
            and requested
            and configured == legacy
            and ha_get(legacy)[0] is None
        ):
            return requested
        return configured or requested or legacy

    def _default_descriptor(self):
        """The DEFAULT room's engine_config descriptor (prefix ""), published by the
        integration from the config-entry hardware map. Returns {} when it isn't present
        yet (HA still booting or the integration not set up) — the room then holds until it
        appears (re-resolved by _rediscover). Explicit add-on options override this."""
        for ent in ha_get_all():
            eid = ent.get("entity_id", "")
            if eid.startswith("sensor.crop_steering_") and eid.endswith(
                "engine_config"
            ):
                a = ent.get("attributes", {}) or {}
                if not a.get("prefix"):
                    return a
        return {}

    def _discover_rooms(self):
        """Find additional rooms from sensor.crop_steering_<prefix>engine_config descriptors
        the integration publishes. The DEFAULT room (prefix "") is skipped — it's built from
        the add-on options + default descriptor above.
        """
        rooms = []
        for ent in ha_get_all():
            eid = ent.get("entity_id", "")
            if not (
                eid.startswith("sensor.crop_steering_")
                and eid.endswith("engine_config")
            ):
                continue
            a = ent.get("attributes", {}) or {}
            if a.get("active", True) is False:
                continue
            prefix = a.get("prefix", "")
            if not prefix:
                continue  # the default room is handled from options, never from the sensor
            try:
                valves = {int(k): v for k, v in (a.get("valves") or {}).items()}
                num = int(a.get("num_zones") or len(valves) or 0)
                zones = {
                    z: {
                        "vwc": f"sensor.crop_steering_{prefix}vwc_zone_{z}",
                        "ec": f"sensor.crop_steering_{prefix}ec_zone_{z}",
                    }
                    for z in a.get("active_zone_ids", range(1, num + 1))
                }
                hw = with_plumbing({
                    "pump": a.get("pump"),
                    "mainline": a.get("mainline"),
                    "valves": valves,
                }, a)
                if not (valves and zones):
                    log(
                        f"room '{a.get('slug')}' engine_config incomplete — skipped (no zone valves or zones)"
                    )
                    continue
                rooms.append(
                    Room(
                        slug=a.get("slug") or prefix.rstrip("_"),
                        prefix=prefix,
                        zones=zones,
                        hardware=hw,
                        enable_flag=a.get("enable_flag")
                        or f"switch.crop_steering_{prefix}engine_enabled",
                        opt_lon=self._opt_lon,
                        opt_loff=self._opt_loff,
                    )
                )
            except Exception as e:
                log("room discovery error for", eid, e)
        return rooms

    # ---------- entity id helper ----------
    def _cs(self, room, domain, key):
        """A room-namespaced crop_steering entity id, e.g. _cs(room,'sensor','vwc_zone_1')
        -> 'sensor.crop_steering_vwc_zone_1' (default) / 'sensor.crop_steering_veg_vwc_zone_1'.
        """
        return f"{domain}.crop_steering_{room.prefix}{key}"

    # ---------- durable state ----------
    def _fresh_zone(self):
        return {
            "phase": "P2",
            "peak": 0.0,
            # In a one-valve room, this zone's own highest moisture of the room's day (_group_peak);
            # None until it has one: a file from before it, or a zone just added.
            "own_peak": None,
            "win": [],
            "last_shot": None,
            # True while `last_shot` is only the moment the room was switched on (the timers count
            # from it) and no water has been delivered since: it must never be shown as an irrigation.
            "last_shot_is_anchor": False,
            "shots": 0,
            "daily_vol": 0.0,
            "ec_smooth": None,
            # pore EC from the last reading taken EC_SETTLE_MIN after a shot, and when (see _settled_ec)
            "ec_settled": None,
            "ec_settled_at": None,
            "last_phase_change": datetime.now(),
            "ec_offset": 0.0,
            "last_ec_steer": None,
            "last_daily_reset": None,
            "water_history": None,
            "water_history_legacy_excluded_l": 0.0,
            "learn": auto_setpoints.fresh(),
            # P1's additional runoff: whether this P1 has had a reading at the ramp's ceiling, and the
            # water put through since, % of the zone's substrate (_advance_shot_counters). Both start
            # again whenever P1 does.
            "p1_at_peak": False,
            "p1_runoff_pct": 0.0,
            # This grow day's rescue and safety shots, by decide()'s kind (SAFETY_SHOTS). Each says how
            # many, the first and the latest, and how many of them Home Assistant's notification and the
            # phones have been told (_safety_shot). Kept across a restart, and emptied at lights-on.
            "safety_shots": {},
            # The settings whose CS-401 notification may be up, by the engine's names (_range_alerts).
            # None until the first pass has taken down any a state file from before the list left up.
            "range_alerts": None,
        }

    @staticmethod
    def _saved_safety_shots(saved):
        """The rescue and safety shots a state file kept for a zone, those that read whole."""
        if not isinstance(saved, dict):
            return {}
        return {
            kind: dict(rec)
            for kind, rec in saved.items()
            if kind in SAFETY_SHOTS
            and isinstance(rec, dict)
            and isinstance(rec.get("day"), str)
            and _when(rec.get("first")) is not None
            and _when(rec.get("last")) is not None
            and all(type(rec.get(k)) is int and rec[k] >= 0 for k in ("count", "told", "pushed"))
        }

    def _apply_saved_zone(self, fresh, d):
        """Overlay a saved zone dict onto a fresh one — tolerant of missing/unknown keys
        and bad timestamps (the in-place-upgrade contract)."""
        if not isinstance(d, dict):
            return fresh
        s = fresh
        s["learn"] = auto_setpoints.restore(d.get("learn"))
        for k in (
            "phase",
            "peak",
            "shots",
            "daily_vol",
            "ec_smooth",
            "ec_offset",
        ):
            if d.get(k) is not None:
                s[k] = d[k]
        for k in ("last_shot", "last_phase_change", "last_ec_steer", "ec_settled_at"):
            if d.get(k):
                try:
                    s[k] = datetime.fromisoformat(d[k])
                except (ValueError, TypeError):
                    pass
        try:
            settled = float(d.get("ec_settled"))
            if math.isfinite(settled):
                s["ec_settled"] = settled
        except (TypeError, ValueError):
            pass
        try:
            own_peak = float(d.get("own_peak"))
            if math.isfinite(own_peak):
                s["own_peak"] = own_peak
        except (TypeError, ValueError):
            pass
        if isinstance(d.get("p1_at_peak"), bool):
            s["p1_at_peak"] = d["p1_at_peak"]
        try:
            runoff = float(d.get("p1_runoff_pct"))
            if math.isfinite(runoff) and runoff >= 0:
                s["p1_runoff_pct"] = runoff
        except (TypeError, ValueError):
            pass
        s["safety_shots"] = self._saved_safety_shots(d.get("safety_shots"))
        alerts = d.get("range_alerts")
        if isinstance(alerts, list) and all(isinstance(name, str) for name in alerts):
            s["range_alerts"] = sorted(set(alerts))
        if isinstance(d.get("last_shot_is_anchor"), bool):
            s["last_shot_is_anchor"] = d["last_shot_is_anchor"]
        else:
            # Old files do not distinguish an irrigation from a switch-on stamp. Daily counters
            # reset and water history expires (or predates its introduction), so no recorded water
            # cannot prove this was an anchor. Preserve the timestamp the prior version published.
            s["last_shot_is_anchor"] = False
        if d.get("last_daily_reset"):
            try:
                s["last_daily_reset"] = date.fromisoformat(d["last_daily_reset"])
            except (ValueError, TypeError):
                pass
        history = d.get("water_history")
        if isinstance(history, list):
            # Reject malformed/duplicate buckets; old files simply initialize on first use.
            valid = {}
            for item in history:
                try:
                    day = date.fromisoformat(item["grow_day"])
                    litres = float(item["litres"])
                    if not math.isfinite(litres) or litres < 0:
                        continue
                    valid[day] = {"grow_day": day.isoformat(), "litres": litres,
                                  "complete": item.get("complete") is True}
                except (KeyError, TypeError, ValueError):
                    continue
            s["water_history"] = [valid[day] for day in sorted(valid)[-7:]]
        try:
            excluded = float(d.get("water_history_legacy_excluded_l", 0.0))
            if math.isfinite(excluded) and excluded >= 0:
                s["water_history_legacy_excluded_l"] = excluded
        except (TypeError, ValueError):
            pass
        return s

    def _read_state_file(self):
        """Parse /data/state.json into a per-room dict. Nested by slug
        ({"default": {"1": {...}}, "veg": {...}}); an OLD flat single-room file
        ({"1": {...}}) is mapped to the 'default' room. {} on any read/parse failure."""
        try:
            with open(self._state_path) as fh:
                saved = json.load(fh)
        except (FileNotFoundError, ValueError, OSError):
            return {}
        if not isinstance(saved, dict):
            return {}
        flat = any(str(k).isdigit() for k in saved)
        return {"default": saved} if flat else saved

    def _load_room_state(self, room, per_room=None):
        """Seed one room's zones fresh, then overlay any saved state for its slug."""
        if per_room is None:
            per_room = getattr(self, "_saved_room_blocks", None)
            if per_room is None:
                per_room = self._read_state_file()
        room.state = {z: self._fresh_zone() for z in room.zones}
        room.hardware_fault = None
        room.shot_inflight = None
        room.strategy_required = False
        room._strategy_persisted = True
        room._off_since = None
        running = getattr(room, "batch", None)
        running = running if isinstance(running, dict) and running.get("step") != "idle" else None
        room.batch = running or fresh_batch()  # a batch in progress is not reloaded under itself
        block = per_room.get(room.slug)
        if isinstance(block, dict):
            if running is None:
                room.batch = restore_batch(block.get("_batch"))
            room.strategy_required = bool(block.get("_strategy_required", False))
            try:
                room._off_since = datetime.fromisoformat(block["_room_off_since"])
            except (KeyError, TypeError, ValueError):
                pass
            fault = block.get("_hardware_fault")
            if "_hardware_fault" in block:
                # Old files have no metadata. Malformed new metadata must not clear a hold.
                room.hardware_fault = self._fault_record(
                    fault, self._hardware_entities(room)
                )
            if "_shot_inflight" in block:
                room.shot_inflight = self._inflight_record(block["_shot_inflight"])
                if room.shot_inflight is None:
                    self._say(room, None, f"unreadable interrupted-shot record ignored: {block['_shot_inflight']!r}")
            for z in room.zones:
                d = block.get(str(z)) or block.get(z)
                room.state[z] = self._apply_saved_zone(room.state[z], d)

    def _load_state(self):
        """Load /data/state.json into every room (non-ephemeral, survives restart/Rebuild)."""
        per_room = self._read_state_file()
        # HA descriptors may be temporarily missing at startup. Keep their durable
        # state independently of discovery, including faults on shared hardware.
        self._saved_room_blocks = per_room
        for room in self.rooms:
            self._load_room_state(room, per_room)
            # A batch saved in progress: this process died part-way (a crash, a power cut). Its first
            # pass switches it off (_batch_tick). One the app paused as it stopped (_safe_off) is not.
            room._batch_crashed = room.batch["step"] != "idle" and not room.batch.get("app_stopped")

    def _rediscover(self, now):
        """Periodic re-scan so rooms added in the integration UI (or whose descriptor wasn't
        published yet at add-on startup) join without a restart, and so a default room that
        started unmapped picks up its hardware once HA is up. New rooms join fail-safe OFF
        (their kill switch defaults off); existing rooms and their runtime state are untouched.
        """
        self._last_discovery = now
        # (1) resolve the default room's hardware/zones if it started unmapped (HA was down)
        default = self.rooms[0]
        if default.slug == "default" and getattr(self, "_default_provisional", False):
            desc = self._default_descriptor()
            zone_ids, self._default_provisional = self._default_zone_ids(self._options, desc)
            if set(zone_ids) != set(default.zones):
                was = sorted(default.zones)
                default.zones = self._default_zone_map(zone_ids)
                self._load_room_state(default)
                log(f"config: default room zones resolved: {was or 'none'} -> {sorted(zone_ids) or 'none'}")
            if desc:
                default.enable_flag = self._default_enable_flag(self._options, desc)
        if default.slug == "default" and not default.hw.get("valves"):
            desc = self._default_descriptor()
            valves = {int(k): v for k, v in (desc.get("valves") or {}).items() if v}
            if valves:
                default.hw = with_plumbing({
                    "pump": desc.get("pump") or None,
                    "mainline": desc.get("mainline") or None,
                    "valves": valves,
                }, desc)
                if not default.zones:
                    n = self._detect_zones(
                        "", int(desc.get("num_zones") or len(valves))
                    )
                    default.zones = {
                        z: {
                            "vwc": f"sensor.crop_steering_vwc_zone_{z}",
                            "ec": f"sensor.crop_steering_ec_zone_{z}",
                        }
                        for z in range(1, n + 1)
                    }
                    self._load_room_state(default)
                log(
                    f"config: default room hardware now mapped ({desc.get('pump') or 'valves only'}) — resuming"
                )
        # (2) add any newly-published additional rooms
        known = {r.slug for r in self.rooms}
        for room in self._discover_rooms():
            if room.slug in known:
                continue
            self._load_room_state(room)
            self.rooms.append(room)
            log(f"room '{room.slug}' discovered live — joined fail-safe OFF")
        self._apply_setup_descriptors()

    def _check_setups(self):
        """Between the re-scans, every pass: a room whose own descriptor carries a newer setup
        revision than the one in force is taken through the gate now, so a saved change waits a
        pass for watering to be off, not the five minutes to the next re-scan (a grow, 2026-10-19:
        watering switched back on within the five minutes held the room until it was cycled off
        again)."""
        newer = {}
        for room in self.rooms:
            _state, attrs, _ = ha_get(f"sensor.crop_steering_{room.prefix}engine_config")
            if isinstance(attrs, dict):
                room._beat_known = attrs.get("heartbeat") == HEARTBEAT
            revision = (attrs or {}).get("setup_revision", 0)
            if type(revision) is int and revision > getattr(room, "setup_revision", 0):
                newer[room.prefix] = attrs
        if newer:
            self._apply_setup_descriptors(newer)

    @staticmethod
    def _switch_map(fingerprint):
        """A setup's fingerprint without what the controller only reads (the reservoir's distance
        sensor, an older version's feed sensors): what it puts in charge of the hardware. None
        when there is none to compare."""
        try:
            saved = json.loads(fingerprint)
        except (TypeError, ValueError):
            return None
        if not isinstance(saved, dict):
            return None
        for key in ("feed_ec_sensor", "feed_ph_sensor"):
            saved.pop(key, None)
        # A layout never declared is what the switches imply (the integration's switch_map does the
        # same): declaring that very layout is not a change.
        if not saved.get("plumbing"):
            needs = (bool(saved.get("pump")), bool(saved.get("mainline")))
            saved["plumbing"] = next(
                name for name, layout in PLUMBING_LAYOUTS.items() if layout == needs
            )
        reservoir = dict(saved.pop("reservoir", None) or {})
        reservoir.pop("reservoir_distance_sensor", None)
        if reservoir:
            saved["reservoir"] = reservoir
        return saved

    def _switches_alike(self, adopted, fingerprint):
        """Whether a new setup switches exactly what the one in force does: then it puts nothing new
        in charge of the hardware, and is taken on without the engine switch cycled off."""
        before = self._switch_map(adopted)
        return before is not None and before == self._switch_map(fingerprint)

    @staticmethod
    def _setup_fingerprint(attrs, room):
        """What adopting this descriptor would put in force. Saved with the adopted revision so a
        restarted controller can tell "the setup I already adopted" from "a changed setup that
        happens to carry the same number"."""
        zone_ids = attrs.get(
            "active_zone_ids", list(range(1, int(attrs.get("num_zones", 0)) + 1))
        )
        adopted = {
            "active": attrs.get("active", True),
            "zones": sorted(zone_ids),
            "pump": attrs.get("pump"),
            "mainline": attrs.get("mainline"),
            "valves": {str(k): v for k, v in (attrs.get("valves") or {}).items()},
            "enable_flag": attrs.get("enable_flag") or room.enable_flag,
        }
        # Only when declared: a room that never declared its plumbing must keep the fingerprint
        # it saved before this field existed, or the update would strand it behind a disarm cycle.
        if attrs.get("plumbing"):
            adopted["plumbing"] = attrs["plumbing"]
        # Likewise the reservoir and its dosers: this controller drives them, so a changed mapping
        # is a changed setup; a room without one keeps the fingerprint it always had.
        reservoir = {key: attrs[key] for key in RESERVOIR_KEYS if attrs.get(key)}
        if reservoir:
            adopted["reservoir"] = reservoir
        return json.dumps(adopted, sort_keys=True)

    @staticmethod
    def _without_feed(fingerprint):
        """A fingerprint saved before 2.26.0 names the room's feed EC and pH sensors, which the setup no
        longer has: compared without them, the same room resumes after the update instead of waiting
        for its engine switch to be cycled."""
        try:
            saved = json.loads(fingerprint)
        except (TypeError, ValueError):
            return fingerprint
        if not isinstance(saved, dict):
            return fingerprint
        saved.pop("feed_ec_sensor", None)
        saved.pop("feed_ph_sensor", None)
        return json.dumps(saved, sort_keys=True)

    @staticmethod
    def _entry_id(attrs):
        """Which Home Assistant config entry published this descriptor, or None when it does not
        say (every integration before 2.19.3) or says something that is not a plain string."""
        value = (attrs or {}).get("entry_id")
        return value if type(value) is str and value else None

    def _is_another_room(self, room, attrs, saved):
        """True when this descriptor comes from a DIFFERENT room than the one adopted: the
        integration was deleted in Home Assistant and set up again behind the same entity ids.

        A re-created room's setup revision starts again at 1, which is not higher than the one
        held, so it used to be skipped: the controller went on driving the map of a room that no
        longer existed, behind a kill-switch id the new room shares. Adoption is re-opened here
        and nothing more; it still goes through the gate below (kill switch OFF, hardware OFF).

        First sight of an `entry_id` (the integration was updated under a running room, or the
        state file is from before this) is remembered and changes nothing.
        """
        entry_id = self._entry_id(attrs)
        if entry_id is None:
            return False
        known = getattr(room, "_setup_entry_id", None)
        if known is None and isinstance(saved, dict):
            known = saved.get("entry_id") if type(saved.get("entry_id")) is str else None
        if not known:
            room._setup_entry_id = entry_id
            if getattr(room, "_setup_fingerprint_adopted", None):
                self._save_state()  # written down now, not at some later adoption
            return False
        if entry_id == known:
            room._setup_entry_id = known
            return False
        if getattr(room, "setup_revision", 0):
            log(
                f"room '{room.slug}' was deleted in Home Assistant and set up again: its setup is "
                "adopted afresh, once the kill switch and the hardware read OFF"
            )
        room.setup_revision = 0
        room._setup_fingerprint_adopted = None  # the saved block keeps describing the OLD room
        return True

    def _apply_setup_descriptors(self, descriptors=None):
        """Adopt explicit versioned setup changes only after both maps are safe OFF.

        Missing legacy revision leaves add-on overrides untouched. Tombstones do
        not delete counters, and missing descriptors never imply room removal.

        A restart forgets nothing: the adopted revision and its fingerprint are saved, and the
        same pair after a restart is RESUMED with the kill switch left as it is (hardware must
        still read OFF). Without this, a host reboot left every zone of a live room blocked behind
        a disarm cycle nobody knew was needed, and two hours of the P1 ramp were lost.

        A change that switches nothing differently (a sensor, a name) is taken on with the engine
        switch on: it puts nothing new in charge of the hardware (a grow, 2026-10-19: mapping the
        reservoir's distance sensor held the room until watering was cycled off again).

        `descriptors` maps a room's prefix to its descriptor; without it, every published one is
        read (the re-scan).
        """
        if descriptors is None:
            descriptors = {}
            for entity in ha_get_all():
                eid = entity.get("entity_id", "")
                attrs = entity.get("attributes") or {}
                if (
                    eid.startswith("sensor.crop_steering_")
                    and eid.endswith("engine_config")
                    and "prefix" in attrs
                ):
                    descriptors[attrs["prefix"]] = attrs
        for room in self.rooms:
            attrs = descriptors.get(room.prefix)
            if not attrs:
                continue
            room._beat_known = attrs.get("heartbeat") == HEARTBEAT
            room.zone_names = self._zone_names(attrs)  # display only; a rename needs no adoption
            room.room_name = self._room_name(attrs)
            saved = (getattr(self, "_saved_room_blocks", {}).get(room.slug) or {}).get("_setup")
            another_room = self._is_another_room(room, attrs, saved)
            revision = attrs.get("setup_revision", 0)
            if type(revision) is not int or revision <= getattr(
                room, "setup_revision", 0
            ):
                continue
            room._setup_pending = SETUP_WAITING
            try:
                fingerprint = self._setup_fingerprint(attrs, room)
                switch_free = self._switches_alike(
                    getattr(room, "_setup_fingerprint_adopted", None), fingerprint
                )
                resuming = (
                    getattr(room, "setup_revision", 0) == 0
                    and not another_room  # a different room is gated, however alike it looks
                    and isinstance(saved, dict)
                    and type(saved.get("revision")) is int
                    and saved["revision"] == revision
                    and self._without_feed(saved.get("fingerprint")) == fingerprint
                )
                active = attrs.get("active", True)
                zone_ids = attrs.get(
                    "active_zone_ids",
                    list(range(1, int(attrs.get("num_zones", 0)) + 1)),
                )
                if (
                    type(active) is not bool
                    or not isinstance(zone_ids, list)
                    or any(type(z) is not int or not 1 <= z <= 64 for z in zone_ids)
                ):
                    raise ValueError("Invalid setup active zone list")
                valves = {int(k): v for k, v in (attrs.get("valves") or {}).items()}
                desired_hw = with_plumbing({
                    "pump": attrs.get("pump"),
                    "mainline": attrs.get("mainline"),
                    "valves": valves,
                }, attrs)
                desired_flag = attrs.get("enable_flag") or room.enable_flag
                hardware = set(self._hardware_entities(room)) | {
                    v
                    for v in [
                        desired_hw["pump"],
                        desired_hw["mainline"],
                        *valves.values(),
                    ]
                    if v
                }
                flags = {room.enable_flag, desired_flag}
                if (
                    room.prefix == ""
                    and room.enable_flag == "input_boolean.f2_control_enabled"
                    and desired_flag == "switch.crop_steering_engine_enabled"
                    and ha_get(room.enable_flag)[0] is None
                ):
                    flags.discard(
                        room.enable_flag
                    )  # absent legacy helper on a fresh setup
                armed = sorted(flag for flag in flags if ha_get(flag)[0] != "off")
                running = sorted(e for e in hardware if ha_get(e)[0] != "off")
                # Watering on holds a change that switches something differently (a restart's
                # unchanged setup excepted); anything else waits only for hardware still running.
                for_watering = bool(armed) and not resuming and not switch_free
                if running or for_watering:
                    room._setup_pending = SETUP_WAITING if for_watering else SETUP_RUNNING
                    if active:  # an archived room is meant to stay dry: no noise about it
                        loop = float(getattr(self, "loop_seconds", 60))
                        within = "a minute" if loop <= 60 else f"{int(loop)} seconds"
                        waiting = armed + running if for_watering else running
                        self._alert(
                            f"setup_{room.slug}",
                            "CS-201",
                            "setup change waiting, not watering",
                            (f"This room's setup (revision {revision}) is being taken on again after a "
                             "restart" if resuming else
                             f"A changed setup (revision {revision}) was saved")
                            + ", and nothing in this room is watered until the controller takes it on. "
                            "It does that only while these read off: "
                            f"{', '.join(waiting)}. "
                            + (f"Once they do, it takes the setup on within {within}, this notice "
                               "clears, and the room carries on as before." if not for_watering
                               else "Switch watering off" + (" and turn the rest off" if running else "")
                               + f". Within {within} the controller takes the change on and this "
                               "notice clears. Then switch watering back on."),
                            room=room,
                        )
                    continue
                if active and any(not valves.get(z) for z in zone_ids):
                    raise ValueError("Active setup has a zone without a valve")
                zones = {
                    z: {
                        "vwc": f"sensor.crop_steering_{room.prefix}vwc_zone_{z}",
                        "ec": f"sensor.crop_steering_{room.prefix}ec_zone_{z}",
                    }
                    for z in zone_ids
                }
                for zone in zones:
                    if zone not in room.state:
                        saved = (
                            getattr(self, "_saved_room_blocks", {}).get(room.slug) or {}
                        ).get(str(zone))
                        room.state[zone] = self._apply_saved_zone(
                            self._fresh_zone(), saved
                        )
                room.zones, room.hw, room.enable_flag = zones, desired_hw, desired_flag
                room.setup_active, room.setup_revision = active, revision
                room._setup_fingerprint_adopted = fingerprint
                room._setup_entry_id = self._entry_id(attrs) or getattr(room, "_setup_entry_id", None)
                room._setup_pending = None
                ha_call("persistent_notification", "dismiss", notification_id=f"f2_setup_{room.slug}")
                self._alerted.pop(f"setup_{room.slug}", None)
                self._phone_clear(f"setup_{room.slug}", room)
                self._fused_id_cache = {
                    key: value
                    for key, value in self._fused_id_cache.items()
                    if key[0] != room.prefix
                }
                self._save_state()
                log(
                    f"room '{room.slug}' setup revision {revision} "
                    + ("resumed after restart (unchanged since it was adopted; hardware verified OFF)"
                       if resuming and armed
                       else "adopted with watering on: it switches nothing differently"
                       if switch_free and armed
                       else "adopted with verified OFF hardware")
                )
            except (TypeError, ValueError, KeyError) as error:
                room._setup_pending = f"Invalid setup descriptor: {error}"

    def _serialize_zone(self, s):
        ls, lpc, les, ldr, esa = (
            s.get("last_shot"),
            s.get("last_phase_change"),
            s.get("last_ec_steer"),
            s.get("last_daily_reset"),
            s.get("ec_settled_at"),
        )
        return {
            "phase": s.get("phase"),
            "peak": s.get("peak"),
            "own_peak": s.get("own_peak"),
            "shots": s.get("shots"),
            "daily_vol": s.get("daily_vol"),
            "water_history": s.get("water_history"),
            "water_history_legacy_excluded_l": s.get("water_history_legacy_excluded_l", 0.0),
            "learn": s.get("learn"),
            "ec_smooth": s.get("ec_smooth"),
            "ec_settled": s.get("ec_settled"),
            "ec_settled_at": esa.isoformat() if isinstance(esa, datetime) else None,
            "ec_offset": float(s.get("ec_offset") or 0.0),
            "last_shot": ls.isoformat() if isinstance(ls, datetime) else None,
            "last_shot_is_anchor": bool(s.get("last_shot_is_anchor")),
            "last_phase_change": lpc.isoformat() if isinstance(lpc, datetime) else None,
            "last_ec_steer": les.isoformat() if isinstance(les, datetime) else None,
            "last_daily_reset": ldr.isoformat() if isinstance(ldr, date) else None,
            "p1_at_peak": bool(s.get("p1_at_peak")),
            "p1_runoff_pct": float(s.get("p1_runoff_pct") or 0.0),
            "safety_shots": s.get("safety_shots") or {},
            "range_alerts": s.get("range_alerts"),
        }

    def _save_state(self, to_disk=False):
        """Save every room's state to state.json. With `to_disk`, return only once the disk has it.

        Home Assistant OS holds what is written for up to 30 seconds (its data partition is mounted
        commit=30), so a power cut in that time takes a save with it. Three saves wait for the disk:
        what a shot is about to open, what a refill is, and a hardware hold. Nothing in the room runs on
        a timer at any of them. No other save may wait: a disk busy with a backup can take seconds, and
        a valve or a doser would stay open for them."""
        # Preserve undiscovered rooms and unknown metadata/zones. A descriptor going
        # missing must never delete counters or erase a latched shared-hardware hold.
        out = dict(getattr(self, "_saved_room_blocks", {}))
        for room in self.rooms:
            prior = out.get(room.slug)
            block = dict(prior) if isinstance(prior, dict) else {}
            block.update(
                {str(z): self._serialize_zone(s) for z, s in room.state.items()}
            )
            if getattr(room, "strategy_required", False):
                block["_strategy_required"] = True
            else:
                block.pop("_strategy_required", None)
            if room.hardware_fault:
                block["_hardware_fault"] = room.hardware_fault
            else:
                block.pop("_hardware_fault", None)
            if getattr(room, "shot_inflight", None):
                block["_shot_inflight"] = room.shot_inflight
            else:
                block.pop("_shot_inflight", None)
            if hasattr(room, "_room_active_known"):
                block["_room_active"] = room._room_active_known
            if getattr(room, "_off_since", None):
                block["_room_off_since"] = room._off_since.isoformat()
            else:
                block.pop("_room_off_since", None)
            if getattr(room, "batch", None):
                block["_batch"] = room.batch
            if getattr(room, "_setup_fingerprint_adopted", None):  # else keep whatever was saved
                block["_setup"] = {
                    "revision": room.setup_revision,
                    "fingerprint": room._setup_fingerprint_adopted,
                }
                if getattr(room, "_setup_entry_id", None):  # which room it was (see _is_another_room)
                    block["_setup"]["entry_id"] = room._setup_entry_id
            out[room.slug] = block
        try:
            tmp = self._state_path + ".tmp"
            with open(tmp, "w") as fh:
                json.dump(out, fh)
                if to_disk:
                    fh.flush()
                    os.fsync(fh.fileno())
            os.replace(tmp, self._state_path)
            if to_disk:
                self._folder_to_disk(os.path.dirname(self._state_path) or ".")
            self._saved_room_blocks = out
            return True
        except OSError as e:
            log("state save failed", e)
            return False

    @staticmethod
    def _folder_to_disk(path):
        """The new name of a file just replaced, which its folder holds. The save itself is good either
        way, so a system that can't do this to a folder is no failed save."""
        with contextlib.suppress(OSError):
            folder = os.open(path, os.O_RDONLY)
            try:
                os.fsync(folder)
            finally:
                os.close(folder)

    # ---------- HA read helpers ----------
    def _num(self, entity, default):
        v, attributes, _ = ha_get(entity)
        try:
            value = float(v) if v not in (None, "unknown", "unavailable", "") else None
        except Exception:
            value = None
        if value is None:
            return float(default)
        self._note_setting(entity, value, attributes)
        return value

    def _zone_num(self, room, zone, suffix, default, optional=False):
        override = parameter_override(
            getattr(room, "strategy_snapshot", None), zone, suffix
        )
        if override is not None:
            return float(override)
        per = f"number.crop_steering_{room.prefix}zone_{zone}_{suffix}"
        v, _, _ = ha_get(per)
        if v not in (None, "unknown", "unavailable", ""):
            return self._num(per, default)
        glob = f"number.crop_steering_{room.prefix}{suffix}"
        gv, _, _ = ha_get(glob)
        if gv not in (None, "unknown", "unavailable", ""):
            return self._num(glob, default)
        # Neither the per-zone NOR the global setpoint entity exists → the engine is silently
        # running its built-in default. On a healthy install the integration creates the global,
        # so this only trips on a real misconfig (renamed/removed entity). Record it so
        # _check_defaulted_setpoints can surface it — EXCEPT engine-only knobs the integration
        # deliberately doesn't create (optional=True): those default by design, never alert.
        if not optional:
            self._defaulted_this_loop.add(glob)
            room.__dict__.setdefault("_settings_missing", set()).add(glob)
        return float(default)

    def _room_duration_cap(self, room):
        """Read the canonical room cap, or its same-room legacy entity if absent."""
        cap, entity = self._duration_cap_read(room)
        if cap is None:
            self._alert(
                f"duration_config_{room.slug}",
                "CS-203",
                "maximum shot length not valid, not watering",
                "The room's maximum shot length must be a number of at least 5 seconds, and it "
                "isn't, so no shot is started. The value set here is never replaced by a default."
                f"\n\nSetting: {entity}",
                room=room,
            )
        return cap

    @staticmethod
    def _duration_cap_read(room):
        """The room's longest shot in seconds and the entity it was read from, as (cap, entity). The cap is
        None when the entity is there and doesn't hold a number of at least 5 (CS-203)."""
        for suffix in ("max_shot_duration", "maximum_shot_duration"):
            entity = f"number.crop_steering_{room.prefix}{suffix}"
            raw, attributes, updated = ha_get(entity)
            if raw is None and not attributes and updated is None:
                continue
            try:
                value = float(raw)
            except (TypeError, ValueError):
                value = None
            if value is not None and math.isfinite(value) and value >= 5:
                return value, entity
            return None, entity
        # Keep the existing installation fallback only when neither room entity exists.
        return 900.0, None

    def _lead_time(self, room, key, default, top):
        """A room's Pump Prime Time or Main Line Lead Time, in seconds, from 0 to `top`. An
        integration older than this controller has neither, and the wait it always had applies."""
        value = self._num_or_none(f"number.crop_steering_{room.prefix}{key}")
        if value is None or not math.isfinite(value):
            return default
        return max(0.0, min(top, value))

    def _num_or_none(self, entity):
        """Read a number entity as float, or None if it doesn't exist / isn't a number."""
        v, attributes, _ = ha_get(entity)
        try:
            value = float(v) if v not in (None, "unknown", "unavailable", "") else None
        except Exception:
            return None
        if value is not None:
            self._note_setting(entity, value, attributes)
        return value

    def _note_setting(self, entity, value, attributes):
        """A setting read with another value than at its last read: the log says who changed it and
        how. The first read after a start only notes it; Auto setpoints' own writes are said where
        they are made (_auto_write)."""
        if not entity.startswith("number.crop_steering_") or not math.isfinite(value):
            return
        now = datetime.now()
        settings = self.__dict__.setdefault("_settings_seen", {})
        seen = settings.get(entity)
        settings[entity] = (value, now)
        if seen is None or seen[0] == value:
            return
        room, zone, key = self._setting_place(entity)
        unit = str((attributes or {}).get("unit_of_measurement") or "")
        who = self._who_changed(entity, value, seen[1] - timedelta(minutes=1))
        text = log_words.change(log_words.setting_name(key), unit, seen[0], value, who)
        if room is None:
            log(text)
        else:
            self._say(room, zone, text)

    def _setting_place(self, entity):
        """The room, zone (None for a room-wide one) and key of a setting's number entity."""
        rest = entity[len("number.crop_steering_"):]
        for room in sorted(getattr(self, "rooms", []), key=lambda r: len(r.prefix), reverse=True):
            if rest.startswith(room.prefix):
                key = rest[len(room.prefix):]
                zoned = re.fullmatch(r"zone_(\d+)_(.+)", key)
                return (room, int(zoned[1]), zoned[2]) if zoned else (room, None, key)
        return None, None, rest

    def _who_changed(self, entity, value, since):
        """Who changed a setting to `value` since `since` (local time), from Home Assistant's
        logbook: an automation or a script by its name, a person by theirs; None when it can't say."""
        try:
            r = _S.get(
                f"{BASE}/logbook/{since.astimezone().isoformat()}",
                params={"entity": entity, "end_time": datetime.now().astimezone().isoformat()},
                headers=HDR,
                timeout=8,
            )
            entries = r.json() if r.status_code == 200 else []
        except Exception:
            return None
        return log_words.who(entries if isinstance(entries, list) else [], value, self._people())

    def _people(self):
        """Each Home Assistant user's person name ({user id: "Sam"}), read again at most every ten
        minutes: only a setting change asks."""
        read, people = getattr(self, "_people_cache", (0.0, {}))
        if not read or time.monotonic() - read > 600:
            people = {
                s["attributes"]["user_id"]: s["attributes"].get("friendly_name") or s["entity_id"][7:]
                for s in ha_get_all()
                if str(s.get("entity_id", "")).startswith("person.")
                and (s.get("attributes") or {}).get("user_id")
            }
            self._people_cache = (time.monotonic(), people)
        return people

    def _detect_zones(self, prefix, fallback):
        """Count zones from the integration's fused VWC sensors. Returns the number of
        consecutive fused VWC sensors that exist under EITHER naming convention —
        sensor.crop_steering_<prefix>vwc_zone_N (current) or the registry-sticky legacy
        sensor.crop_steering_<prefix>zone_N_vwc — or `fallback` if none do (e.g. HA not
        reachable yet at startup)."""
        n = 0
        for z in range(1, 25):
            new, _, _ = ha_get(f"sensor.crop_steering_{prefix}vwc_zone_{z}")
            if new is None:
                old, _, _ = ha_get(f"sensor.crop_steering_{prefix}zone_{z}_vwc")
                if old is None:
                    break
            n += 1
        return n or fallback

    def _fused_id(self, prefix, metric, z, override=None):
        """Resolve a zone's fused sensor entity_id, tolerating BOTH naming conventions.

        The integration's CURRENT object_id is `crop_steering_<prefix>{metric}_zone_N`, but
        HA entity_ids are sticky to the registry from first creation: a box originally set up
        under an older integration that keyed the sensor `zone_N_{metric}` KEEPS that id
        forever, even after the code switched conventions. The engine reads by entity_id, so a
        mismatch makes it blind (the bug that froze every zone in P2). This probes HA for
        whichever id actually exists and caches the hit. If neither is present yet (HA not up
        at startup) it returns the current-convention id WITHOUT caching, so it re-resolves
        once the entity appears. An explicit `override` (a user-mapped id from the `zones`
        option) wins when it exists."""
        key = (prefix, metric, z)
        hit = self._fused_id_cache.get(key)
        if hit:
            return hit
        current = f"sensor.crop_steering_{prefix}{metric}_zone_{z}"
        legacy = f"sensor.crop_steering_{prefix}zone_{z}_{metric}"
        for cand in ([override] if override else []) + [current, legacy]:
            v, _, _ = ha_get(cand)
            if v not in (None, "unknown", "unavailable", ""):
                self._fused_id_cache[key] = cand
                return cand
        return override or current

    def _on(self, entity, default=False):
        v, _, _ = ha_get(entity)
        if v in (None, "unknown", "unavailable", ""):
            return default
        return str(v).lower() in ON_STATES

    def _read_sensor(self, entity, lo=0.0, hi=200.0, max_age_min=20, to_ms_cm=False):
        return self._read_aged(entity, lo, hi, max_age_min, to_ms_cm)[0]

    def _read_aged(self, entity, lo=0.0, hi=200.0, max_age_min=20, to_ms_cm=False):
        """`_read_sensor`'s reading, and the minutes since it last changed: (value, minutes). The value
        is None where `_read_sensor` finds none, the minutes None without a valid time."""
        v, attrs, lu = ha_get(entity)
        if v in (None, "unknown", "unavailable", ""):
            return None, None
        try:
            f = float(v)
        except Exception:
            return None, None
        if to_ms_cm:  # an EC probe in uS/cm (micro sign, Greek mu or plain "u") is a thousandth of that in mS/cm
            unit = str((attrs or {}).get("unit_of_measurement") or "").lower().replace(" ", "")
            if unit in ("µs/cm", "μs/cm", "us/cm"):
                f /= 1000.0
        if not math.isfinite(f) or f < lo or f > hi:
            return None, None
        try:
            if not lu:
                return None, None
            ts = datetime.fromisoformat(str(lu).replace("Z", "+00:00"))
            if ts.tzinfo is None:
                return None, None
            age = (datetime.now(timezone.utc) - ts).total_seconds()
        except (ValueError, TypeError, OverflowError):
            return None, None
        if age < -60.0 or age > max_age_min * 60.0:
            return None, age / 60.0
        return f, age / 60.0

    def _veg(self, room, zone):
        v, _, _ = ha_get(f"select.crop_steering_{room.prefix}zone_{zone}_steering_mode")
        if v in (None, "unknown", "unavailable", ""):
            v, _, _ = ha_get(f"select.crop_steering_{room.prefix}growth_stage")
        return str(v or "Generative").lower().startswith("veg")

    def _lights_on(self, room, now):
        h = now.hour + now.minute / 60.0
        on, off = room.lights_on_hour, room.lights_off_hour
        return (on <= h < off) if on <= off else (h >= on or h < off)

    def _hours_to(self, now, target):
        h = now.hour + now.minute / 60.0
        d = target - h
        return d if d >= 0 else d + 24.0

    def _grow_day_start(self, room, now):
        return (
            now.date()
            if (now.hour + now.minute / 60.0) >= room.lights_on_hour
            else (now - timedelta(days=1)).date()
        )

    def _refresh_lights(self, room):
        """Lights are configured once in the integration, per room. Read them live from
        number.crop_steering_<prefix>lights_on_hour / _off_hour each loop, keeping the hours last
        read through a loop that can't read them, and falling back to the add-on option only when
        none have been read since start (an older integration without the entities). Log the
        source once per room, and alert once if the integration value disagrees with the
        (now-legacy) add-on option."""
        lon = self._num_or_none(f"number.crop_steering_{room.prefix}lights_on_hour")
        loff = self._num_or_none(f"number.crop_steering_{room.prefix}lights_off_hour")
        if lon is not None and loff is not None:
            src = "integration"
            room._lights_last_read = (lon, loff)
        elif getattr(room, "_lights_last_read", None):
            # One unreadable loop (Home Assistant restarting, an integration reload, a timed-out
            # read) must not swap in the option: with the integration on 7-20 and the option on
            # 10-22, 08:30 read as lights-off, the zone was forced to P3, and the next loop's
            # lights-on edge restarted its day, daily volume and shot count included.
            (lon, loff), src = room._lights_last_read, "integration (last reading)"
        else:
            lon, loff, src = (
                room.opt_lon,
                room.opt_loff,
                "add-on option (integration entity missing)",
            )
        if not room._lights_logged:
            tag = "" if room.prefix == "" else f"[{room.slug}] "
            log(f"config: {tag}lights {int(lon)}:00-{int(loff)}:00 (source: {src})")
            if (
                src == "integration"
                and room.prefix == ""
                and (lon != room.opt_lon or loff != room.opt_loff)
                and not self._lights_option_was_never_the_source(room)
            ):
                self._alert(
                    "lights_source",
                    "CS-403",
                    "lights hours now come from the integration",
                    f"The engine uses lights on at {int(lon)}:00 and off at {int(loff)}:00 from the "
                    "integration. The controller app's own option still says "
                    f"{int(room.opt_lon)}:00-{int(room.opt_loff)}:00, which is used only when the "
                    "integration's hours can't be read and haven't been since the controller app "
                    "started. Set it to the same hours so that can't move lights-on. If the "
                    "integration's hours are wrong, change its Lights on hour and Lights off hour."
                    "\n\nSettings: number.crop_steering_lights_on_hour, number.crop_steering_lights_off_hour",
                    room=room,
                )
            room._lights_logged = True
        room.lights_on_hour, room.lights_off_hour = float(lon), float(loff)

    def _lights_option_was_never_the_source(self, room):
        """A room made by the setup wizard, on an app whose lights option nobody touched.

        The wizard asks for the lights hours and the integration holds the answer; the option is
        still the shipped 10-22, so "the add-on option still says 10:00-22:00" told every new
        install about a setting they never made. A room on the legacy kill-switch helper may rely
        on exactly that shipped value, and an option somebody changed is somebody's intent: both
        still get the alert."""
        if (room.opt_lon, room.opt_loff) != SHIPPED_LIGHTS:
            return False
        flag = str(self._default_descriptor().get("enable_flag") or "")
        return flag.startswith("switch.crop_steering_")

    # ---------- params + snapshot ----------
    def _params(self, room, zone, ec_known=True):
        veg = self._veg(room, zone)
        sfx = "veg" if veg else "gen"
        base = self._zone_num(room, zone, "p2_vwc_threshold", 45)
        p1t = self._zone_num(room, zone, "p1_target_vwc", 60)
        fc = self._zone_num(room, zone, "field_capacity", 70)
        efloor = self._zone_num(room, zone, "p3_emergency_vwc_threshold", 40)
        # EC-steer offset is shell-owned (decide() no longer nudges). Bake it into the
        # P2 rewater threshold, clamped to the same safe band the engine used: never
        # below the emergency-floor band, never above the ramp ceiling.
        # Keep learned state for recovery, but never apply stale EC steering while blind to EC.
        p2_thr = base + (float(room.state[zone].get("ec_offset", 0.0)) if ec_known else 0.0)
        p2_thr = max(efloor + 3.0, min(min(p1t, fc) - 1.0, p2_thr))
        raw = ZoneParams(
            p1_target=p1t,
            p2_threshold=p2_thr,
            p2_shot_size=self._zone_num(room, zone, "p2_shot_size", 5),
            p1_initial=self._zone_num(room, zone, "p1_initial_shot_size", 2),
            p1_incr=self._zone_num(room, zone, "p1_shot_size_increment", 0.5),
            p1_max_shots=int(self._zone_num(room, zone, "p1_maximum_shots", 12)),
            p1_min_shots=int(self._zone_num(room, zone, "p1_minimum_shots", 0)),
            # Optional: an integration older than this controller has no such setting, and P1 then ends
            # at its peak as before, without holding the room for a missing setpoint.
            p1_additional_runoff=self._zone_num(
                room, zone, "p1_additional_runoff", 0, optional=True
            ),
            p1_time_between_min=self._zone_num(room, zone, "p1_time_between_shots", 15),
            # Optional: an integration older than this controller has no such setting, and the
            # default then applies without holding the room for a missing setpoint.
            p2_time_between_min=self._zone_num(
                room, zone, "p2_time_between_shots", 5, optional=True
            ),
            # Every P3 shot waits it, rescue and dryback hold alike. Optional for the same reason.
            p3_time_between_min=self._zone_num(
                room, zone, "p3_time_between_shots", 10, optional=True
            ),
            dryback_target=self._zone_num(
                room,
                zone,
                f"{'vegetative' if veg else 'generative'}_dryback_target",
                20,
            ),
            p0_max_wait_min=self._zone_num(room, zone, "p0_maximum_wait_time", 45),
            # Athena's additional dryback: P0 ends this far below the lights-on reading. Optional: an
            # integration older than this controller leaves it at 3 without holding the room.
            additional_dryback=self._zone_num(
                room, zone, "p0_dryback_drop_percent", 3, optional=True
            ),
            ec_target_p0=self._zone_num(room, zone, f"ec_target_{sfx}_p0", 4),
            ec_target_p1=self._zone_num(room, zone, f"ec_target_{sfx}_p1", 5),
            ec_target_p2=self._zone_num(room, zone, f"ec_target_{sfx}_p2", 6),
            p3_emergency_floor=efloor,
            p3_emergency_shot=self._zone_num(room, zone, "p3_emergency_shot_size", 2),
            # Fallback used ONLY when a zone has no readable max_daily_volume entity — e.g. a zone the
            # engine detected from its VWC sensor but the integration never built a cap entity for
            # (num_zones < detected zones). Must fail LOW: the integration's own entity maxes at 200 L,
            # so the engine can never grant more daily water than the UI can express. Was 300 (above the
            # UI max) which let orphaned zones free-run to 300 L/day while wired zones honoured their cap.
            max_daily_volume=self._zone_num(room, zone, "max_daily_volume", 150),
            field_capacity=fc,
            max_ec=self._zone_num(room, zone, "maximum_ec", 9),
            stacking_on=self._on(
                f"switch.crop_steering_{room.prefix}ec_stacking_enabled", False
            ),
            # The room's EC Shot Sizing: on, and on an integration from before the switch, the engine
            # sizes ramp and maintenance shots by pore EC, as it always has; off, they go in as set.
            ec_sizing=self._on(f"switch.crop_steering_{room.prefix}ec_shot_sizing", True),
            watchdog_hours=self._zone_num(room, zone, "watchdog_hours", 3),
        )
        p, warns = validate_params(raw)
        self._range_alerts(room, zone, warns)
        if self._relearn_ramp(room, zone):
            # Room for a plateau found at its last shot to hold for two more before it is believed
            # (auto_setpoints._held). Added after the range check, so the setting stays as set and only
            # this ramp goes past it. Its shots go in at the size set, whatever pore EC reads
            # (ZoneParams.relearning), so the ramp that finds the peak is made of the shots set.
            p = dataclasses.replace(p, p1_max_shots=p.p1_max_shots + auto_setpoints.SEEK_EXTRA_SHOTS,
                                    relearning=True)
        return p

    def _range_alerts(self, room, zone, warns):
        """CS-401, one notification for each of the zone's settings the engine doesn't use as set
        (validate_params's `warns`), raised again every 30 minutes while it lasts (_alert). Each comes
        down at the first pass that finds its setting back in range, and its copy on the phones with it.

        The zone's state keeps the settings whose notification may be up (`range_alerts`), so one raised
        before a restart comes down too. A state file from before that list, or a new zone, holds None.
        Then any setting's notification may be up, and each is taken down once, from Home Assistant only,
        because a phone's copy from before a restart isn't known. Home Assistant not answering leaves the
        rest for the next pass."""
        st = room.state[zone]
        out = {w.split("=")[0]: w for w in warns}
        saved = st.get("range_alerts")
        up = set(RANGE_SETTINGS if saved is None else saved)
        for name in sorted(up - set(out)):
            key = f"cfg_{room.slug}_z{zone}_{name}"
            self._alerted.pop(key, None)
            self._alert_codes.pop(key, None)
            if not ha_call("persistent_notification", "dismiss", notification_id=f"f2_{key}"):
                break
            up.discard(name)
            self._phone_clear(key, room)
        for name, w in out.items():
            self._alert(
                f"cfg_{room.slug}_z{zone}_{name}",
                "CS-401",
                "setting outside the engine's range",
                "A setting is outside what the engine accepts, so the engine uses the nearest "
                "allowed value instead. Each setting's box takes no more than the engine does, so "
                "this value was saved before its range changed, or set some other way. Set it "
                "inside the range shown, and this notification goes within a minute. Where the "
                "detail compares two settings (a minimum above its maximum), change either one."
                f"\n\nDetail: {w}",
                room=room,
                zone=zone,
            )
            up.add(name)
        if saved != sorted(up):
            st["range_alerts"] = sorted(up)
            self._save_state()

    @staticmethod
    def _relearn_ramp(room, zone):
        """The zone is in a ramp relearning its peak, from lights-on to its hand-over. A Relearn Peak press
        forgot the peak and no ramp has given a new one yet (auto_setpoints.seeking)."""
        st = room.state[zone]
        learn = st.get("learn")
        return (st.get("phase") in ("P0", "P1") and isinstance(learn, dict)
                and learn.get("peak") is None and learn.get("relearned") is not None)

    @classmethod
    def _valve_mates(cls, room, zone):
        """The zones a shot on `zone` waters: every zone of a one-valve room, else the zone alone."""
        group = cls._valve_group(room)
        return group if group and zone in group else [zone]

    @staticmethod
    def _valve_group(room):
        """The zones one valve waters together, the one that decides for them first, or None: a room
        that declares one valve for every zone (ONE_VALVE_LAYOUTS), with more than one zone in use.
        The first zone's settings are the room's. Its pass decides for all of them on all their readings
        (_group_readings), the others take on its phase and day (_follow_lead), and its shot is counted
        on each of them (_count_shot)."""
        if room.hw.get("plumbing") not in ONE_VALVE_LAYOUTS or len(room.zones) < 2:
            return None
        return sorted(room.zones)

    def _group_readings(self, room, group):
        """A one-valve room's one moisture reading and one EC -> (vwc, ec, own, still): its zones' readings
        made one the way its first zone makes its own probes one (that zone's moisture or EC method),
        each zone's own (vwc, ec), None where it can't be read, and the zones whose moisture is in though
        it has stayed the same for more than 20 minutes (STILL_KEEP_MIN)."""
        own, still, rescue = {}, set(), None
        for zone in group:
            vwc, minutes = self._read_aged(
                self._fused_id(room.prefix, "vwc", zone, room.zones[zone].get("vwc")),
                lo=0,
                hi=100,
                max_age_min=STILL_KEEP_MIN,
            )
            if vwc is not None and minutes > 20:
                if rescue is None:
                    rescue = self._zone_num(room, group[0], "p3_emergency_vwc_threshold", 40)
                if vwc >= 100 or vwc < rescue:
                    vwc = None
                else:
                    still.add(zone)
            ec = self._read_sensor(
                self._fused_id(room.prefix, "ec", zone, room.zones[zone].get("ec")), lo=0, hi=20,
                max_age_min=EC_STILL_KEEP_MIN,
            )
            own[zone] = (vwc, ec)
        made = []
        for index, metric in enumerate(("vwc", "ec")):
            method = ha_get(f"select.crop_steering_{room.prefix}zone_{group[0]}_{metric}_method")[0]
            values = [read[index] for read in own.values() if read[index] is not None]
            made.append(combine_readings(values, method or "Average"))
        return made[0], made[1], own, still

    def _group_peak(self, room, group, own, now):
        """A one-valve room's peak, from its zones' own: each zone keeps its own highest moisture of the
        room's day once the last shot has drained (`own_peak`, _drained), and the room's peak is those of
        the zones in its reading this pass, made
        one as their readings are (the first zone's moisture method), so the reading and the peak it
        dries back from are of the same zones. Taken from the room's reading, a zone that left it left a
        peak behind (a grow, 3 Nov 2026: one zone's 100% made the day's peak while its other zone was
        out, and the night was held to a 60% line instead of about 52%), and one leaving or coming back
        made a dryback that wasn't there (another grow, 2 Nov: P0 ended early)."""
        lead = room.state[group[0]]
        peaks = []
        for zone in group:
            st = room.state[zone]
            if st.get("own_peak") is None:  # a file from before it: the room's peak so far
                st["own_peak"] = float(lead.get("peak") or 0.0)
            vwc = own[zone][0]
            if vwc is not None:
                if self._drained(lead, now):  # the room's shots are its first zone's
                    st["own_peak"] = max(st["own_peak"], vwc)
                peaks.append(st["own_peak"])
        method = ha_get(f"select.crop_steering_{room.prefix}zone_{group[0]}_vwc_method")[0]
        peak = combine_readings(peaks, method or "Average")
        if peak is not None:
            lead["peak"] = peak

    @staticmethod
    def _group_dryback(room, group, own):
        """The zone of a one-valve room furthest into its own dryback, by its own reading and its own
        peak of the day: (zone, reading, peak, dryback %), or None while no zone in the room's reading
        has both. Each zone dries back from its own peak (owner, 27 Nov 2026: in a grow one zone peaked at
        99.4%, the other at 86.4%, and one 60.5% line from the room's 86.4% held both). P0's and P3's relative
        rules go by this zone (ZoneSnapshot.dryback_vwc), so the first zone to reach its own line waters
        them all, and none dries back further than asked."""
        lead = None
        for zone in group:
            vwc, own_peak = own.get(zone, (None, None))[0], room.state[zone].get("own_peak") or 0.0
            if vwc is None or own_peak <= 0:
                continue
            peak = max(own_peak, vwc)  # a zone wetter than its drained peak is no way into its dryback
            dried = (peak - vwc) / peak * 100.0
            if lead is None or dried > lead[3]:
                lead = (zone, vwc, peak, dried)
        return lead

    @staticmethod
    def _drained(st, now):
        """Whether a zone's moisture now counts toward its peak of the day: the zone has had no shot, or
        its last was PEAK_SETTLE_MIN or more ago. A restart's anchor is no shot (as in _settled_ec)."""
        last = st.get("last_shot")
        return (last is None or bool(st.get("last_shot_is_anchor"))
                or (now - last).total_seconds() >= PEAK_SETTLE_MIN * 60.0)

    @staticmethod
    def _day_peak(st, vwc, key="peak"):
        """A zone's peak of the day as its dryback goes by and the dashboard says it: its highest drained
        reading (`key`: "own_peak" in a one-valve room), never under its reading now (`vwc`, None
        without one), so a zone still draining from a shot is no way into its dryback."""
        peak = st.get(key) or 0.0
        return max(peak, vwc) if vwc is not None else peak

    def _restart_own_peaks(self, room, own=None):
        """A new day for a one-valve room's peak: each zone's own starts again from its reading now (`own`,
        _group_readings), or from the next one it gives."""
        for zone in self._valve_group(room) or ():
            vwc = (own or {}).get(zone, (None, None))[0]
            room.state[zone]["own_peak"] = vwc if vwc is not None else 0.0

    # What a one-valve room's other zones take on from its first zone's pass (_valve_group): the phase
    # and the day it is in, its shot count and its EC steer, so each says what the room does. Not its
    # water: a shot gives each zone its own flow's worth (_shares), and each counts its own.
    _FOLLOWED = ("phase", "last_phase_change", "peak", "shots", "last_daily_reset",
                 "last_shot", "last_shot_is_anchor", "ec_offset", "last_ec_steer",
                 "p1_at_peak", "p1_runoff_pct")

    def _follow_lead(self, room, group):
        lead = room.state[group[0]]
        changed = False
        for zone in group[1:]:
            st = room.state[zone]
            # Owner, 2026-10-26: a grow's second zone copied the first's water today every pass, so with
            # 5 plants and 2 on the one valve it read 2.5 times the first's a plant. Each zone counts its
            # own, from nothing at the grow-day the first zone starts.
            if st.get("last_daily_reset") != lead.get("last_daily_reset"):
                st["daily_vol"] = 0.0
                changed = True
            for key in self._FOLLOWED:
                if st.get(key) != lead.get(key):
                    st[key] = lead.get(key)
                    changed = True
        if changed:
            self._save_state()

    def _report_unread_zones(self, room, own, still, now):
        """A one-valve room is watered on the readings its zones give: one zone's probe that can't be
        read leaves the room's reading and is said, as any dead probe is. One kept though its reading
        hasn't changed (`still`, STILL_KEEP_MIN) is said when it would have been out as long. With none
        readable the first zone's pass is blind, and says so itself."""
        since = room.__dict__.setdefault("_unread_since", {})
        unread = [zone for zone, (vwc, _ec) in own.items() if vwc is None]
        for zone in own:
            if (zone not in unread and zone not in still) or len(unread) == len(own):
                since.pop(zone, None)
                continue
            out_min = (now - since.setdefault(zone, now)).total_seconds() / 60.0
            if out_min < BLIND_GRACE_MIN:
                continue
            looking = self._fused_id(room.prefix, "vwc", zone, room.zones[zone].get("vwc"))
            code, what, advice = self._unreadable(
                looking, ec_entity=self._fused_id(room.prefix, "ec", zone, room.zones[zone].get("ec"))
            )
            plan = (
                "One valve waters this room's zones together, and this reading stays in the room's until "
                f"it has stayed the same for {STILL_KEEP_MIN // 60} hours. After that they are watered on "
                "the others' readings."
                if zone in still
                else "One valve waters this room's zones together, so until it reads again they are "
                "watered on the others' readings."
            )
            self._alert(
                f"blind_{room.slug}_z{zone}",
                code,
                _PROBE_ALERTS[code][0],
                f"{what} {plan} {advice}\n\nSensor: {looking}",
                room=room,
                zone=zone,
            )

    def _own_moisture(self, room, zone, now):
        """The moisture a zone with a valve of its own is steered by, or None. A reading that has stopped
        changing still counts for up to STILL_KEEP_MIN, as in a one-valve room (_group_readings), but
        not at 100% or under the zone's rescue level. Nor once it hasn't moved in the 20 minutes since
        a shot (_unanswered_shot): the zone's own reading decides its shots, so a probe stuck low would
        ask for water shot after shot (in a one-valve room the other zones' readings move the room's)."""
        vwc, minutes = self._read_aged(
            self._fused_id(room.prefix, "vwc", zone, room.zones[zone].get("vwc")),
            lo=0,
            hi=100,
            max_age_min=STILL_KEEP_MIN,
        )
        unanswered = self._unanswered_shot(room, zone, now, minutes)
        if vwc is None or minutes <= 20:  # 20 minutes, _read_sensor's: a reading that moves
            return vwc
        if vwc >= 100 or vwc < self._zone_num(room, zone, "p3_emergency_vwc_threshold", 40):
            return None
        if unanswered is not None and unanswered > 20:
            return None
        return vwc

    @staticmethod
    def _unanswered_shot(room, zone, now, minutes=None):
        """Minutes since the zone's first shot its moisture hasn't moved for, or None. Every delivered shot
        is noted, the first of a run of them kept (_advance_shot_counters); a reading that has changed
        since (`minutes`, how long it has stayed the same) answers it. Counted from the first, a probe
        stuck low can't keep itself in with a shot every few minutes. Kept in memory only: after a
        restart the next shot is the first."""
        shots = room.__dict__.setdefault("_unanswered", {})
        first = shots.get(zone)
        if first is None:
            return None
        if minutes is not None and now - timedelta(minutes=minutes) > first:
            shots.pop(zone)  # the reading has moved since
            return None
        return (now - first).total_seconds() / 60.0

    def _snapshot(self, room, zone, now, lights_on, lights_just_on, readings=None, dryback=None):
        """The zone as decide() sees it, from its own moisture and EC, or from `readings` (a one-valve
        room's, read for all its zones: _group_readings). `dryback`, a one-valve room's zone furthest
        into its own dryback (_group_dryback), gives its peak and dryback and the reading they go by."""
        st = room.state[zone]
        if readings is not None:
            vwc, ec = readings
        else:
            vwc = self._own_moisture(room, zone, now)
            ec = self._read_sensor(
                self._fused_id(room.prefix, "ec", zone, room.zones[zone].get("ec")),
                lo=0,
                hi=20,
                max_age_min=EC_STILL_KEEP_MIN,  # a root-zone EC holds still for hours
            )
        if vwc is None:
            return None, self._params(room, zone)
        if readings is None:  # a one-valve room's zones are watched on their own readings (_loop_room)
            self._hold_watch(room, zone, vwc, now)
        if vwc > st["peak"] and self._drained(st, now):
            st["peak"] = vwc
        peak = self._day_peak(st, vwc)
        st["win"] = (st["win"] + [(now, vwc)])[-30:]
        rate = 0.0
        if len(st["win"]) >= 3:
            t0, v0 = st["win"][0]
            dt_h = (now - t0).total_seconds() / 3600.0
            if dt_h > 0:
                rate = max(0.0, (v0 - vwc) / dt_h)
        ec_settled = self._settled_ec(st, ec, now)
        new_grow_day = self._new_grow_day(room, st, now, lights_on)
        # What a flush or a diluting shot waters with: the feed recipe in use's feed EC; without one,
        # the engine's own 3.0 mS/cm.
        feed_ec = self._feed_ec(room)
        snap = ZoneSnapshot(
            vwc=vwc,
            ec=ec,
            phase=st["phase"],
            peak_vwc=peak if dryback is None else dryback[2],
            dryback_pct=(
                ((peak - vwc) / peak * 100 if peak > 0 else 0)
                if dryback is None else dryback[3]
            ),
            dryback_vwc=None if dryback is None else dryback[1],
            dryback_zone=None if dryback is None else dryback[0],
            dryback_rate=rate,
            shot_count=st["shots"],
            phase_minutes=(now - st["last_phase_change"]).total_seconds() / 60.0,
            minutes_since_shot=(
                (now - st["last_shot"]).total_seconds() / 60.0
                if st["last_shot"]
                else 1e9
            ),
            daily_vol=st["daily_vol"],
            ec_smooth=st["ec_smooth"] if ec is not None else None,
            lights_on=lights_on,
            lights_just_on=lights_just_on,
            hours_to_lights_on=self._hours_to(now, room.lights_on_hour),
            hours_to_lights_off=self._hours_to(now, room.lights_off_hour),
            uptime_min=(now - self._start).total_seconds() / 60.0,
            new_grow_day=new_grow_day,
            ec_settled=ec_settled,
            # a held plan holds the steering; decide() then fires only the rescues (PLAN_HOLD_EXEMPT)
            steering_held=bool(strategy_block(getattr(room, "strategy_snapshot", None), zone)),
            p1_at_peak=bool(st.get("p1_at_peak")),
            p1_runoff_pct=float(st.get("p1_runoff_pct") or 0.0),
            # the last dryback hold shot hasn't shown on the probe it went by: the next waits (_hold_shot)
            hold_unshown=(zone if dryback is None else dryback[0]) in (getattr(room, "_hold_wait", None) or {}),
            **({"feed_ec": feed_ec} if feed_ec is not None else {}),
        )
        return snap, self._params(room, zone, ec_known=ec is not None)

    @staticmethod
    def _feed_ec(room):
        """The feed's EC for this room's dilution tests: the Feed EC of the feed recipe in use, as the
        room's feed plan gave it this pass (_reservoir_reading), or None. A room without a reservoir
        has no feed recipe, so none."""
        reading = getattr(room, "_res", None) or {}
        return (reading.get("plan") or {}).get("feed_ec")

    def _settled_ec(self, st, ec, now):
        """The pore EC the engine's EC rules act on (ZoneSnapshot.ec_settled).

        A reading counts as settled only EC_SETTLE_MIN after the last shot ended: before that the probe
        reads the feed front passing it (6-8 mS/cm during the 22 Sep ramp, on zones whose quiet readings
        were ~4.5). Between settled readings the last one stands. None while the probe itself reads
        nothing valid, and before the first settled reading (decide() then uses the raw reading, as it
        always did). Only settled readings feed ec_smooth, and through it the EC offset step."""
        if ec is None:
            return None
        last = st.get("last_shot")
        if last is None or st.get("last_shot_is_anchor") or (now - last).total_seconds() >= EC_SETTLE_MIN * 60.0:
            previous = st.get("ec_smooth")
            st["ec_smooth"] = (
                ec if previous is None or not math.isfinite(previous)
                else 0.3 * ec + 0.7 * previous
            )
            st["ec_settled"], st["ec_settled_at"] = ec, now
            return ec
        held = st.get("ec_settled")
        return held if isinstance(held, (int, float)) and math.isfinite(held) else None

    def _new_grow_day(self, room, st, now, lights_on):
        """Lights on, and this zone's daily counters have not been reset for the current grow-day. A zone
        with no dated reset at all (fresh state) only counts from P3, as it always has: a missing date
        never restarts a zone that is already running its day."""
        if not lights_on:
            return False
        ldr = st.get("last_daily_reset")
        if ldr is None:
            return st.get("phase") == "P3"
        return ldr < self._grow_day_start(room, now)

    def _starts_day(self, room, st, now, lights_on, lights_just_on):
        """Will this tick move the zone into P0 on the lights-on / new-grow-day rule (as decide() and
        _blind_time_transition do)?"""
        phase = st.get("phase")
        if not lights_on or phase == "P0":
            return False
        new_day = self._new_grow_day(room, st, now, lights_on)
        return (phase == "P3" and (lights_just_on or new_day)) or (phase in ("P1", "P2") and new_day)

    # ---------- auto setpoints (the engine still fires every shot) ----------
    def _auto_tick(self, room, zone, snap, p, lights_on, now):
        """Learn this zone from its own shots every loop. Rewrite its targets only when the room's
        opt-in switch is on, only on its own per-zone numbers, and never while a grow plan owns the room."""
        st = room.state[zone]
        if not isinstance(st.get("learn"), dict):
            st["learn"] = auto_setpoints.fresh()
        learn = st["learn"]
        st["last_vwc"] = snap.vwc
        note = stop = None
        # the pore EC the engine's own rules act on (settled when there is one), so the P1 EC gate helper
        # reasons about the same number the engine does
        ec_rules = getattr(snap, "ec_settled", None)
        ec_rules = snap.ec if ec_rules is None else ec_rules
        self._relearn_if_asked(room, zone, learn, now)
        auto_setpoints.new_day(learn, self._grow_day_start(room, now).isoformat(), snap.vwc)
        settles = learn["settles"]
        auto_setpoints.tick(learn, snap.vwc, st["phase"], now.timestamp(), lights_on,
                            snap.dryback_rate, self._minutes_since_shot(st, now))
        self._say_settles(room, zone, learn, settles)
        enabled = self._on(f"switch.crop_steering_{room.prefix}auto_setpoints", False)
        planned = bool(getattr(room, "strategy_required", False))
        was, gain = learn["outcome"], learn["gain"]
        outcome = auto_setpoints.ramp_outcome(learn, st["phase"], snap.vwc, met=bool(st.get("p1_at_peak")))
        if outcome != was:
            self._say(room, zone, f"Auto setpoints: today's ramp outcome {outcome} (peak {learn['peak']}%)")
            if gain is None and learn["gain"] is not None:  # the ramp's steep shots gave it (_seed_gain)
                steep = max(r.get("steep") or 0.0 for r in learn["ramp"])
                cap = auto_setpoints.GAIN_MAX
                self._say(room, zone, f"Auto setpoints: the ramp's shots lifted this zone {steep:g} points a 1% "
                                      f"shot, more than the {cap:g} it believes, so it plans with {cap:g} until a "
                                      "ramp shows less. A pot size or plant count set larger than the substrate, "
                                      "or a probe under a dripper, reads this steep")
            if outcome == "suspect" and auto_setpoints.unheld(learn):
                # A ramp relearning the peak that ended before its plateau had held (auto_setpoints._held).
                # The zone is still relearning, so there is nothing to pause, and the next ramp tries again.
                self._alert(f"auto_{room.slug}_z{zone}", "CS-404", "no new peak from this morning's ramp",
                            f"This morning's ramp, relearning the zone's peak, ended at "
                            f"{learn['stalled_at']:.1f}% before the moisture had held still for "
                            f"{auto_setpoints.SEEK_HOLD_SHOTS} more ramp shots. A probe the water hasn't "
                            "reached yet reads that way, so it learned no peak. Watering carries on with the "
                            "current targets, and the next morning's ramp relearns the peak. If this happens "
                            "again, raise Maximum P1 shots, and check the zone's drippers and probe.",
                            room=room, zone=zone)
            elif outcome == "suspect":
                # Every ramp is judged, with Auto setpoints on or off. With it off there is nothing to pause.
                why = auto_setpoints.frozen_reason(learn)
                said = (f"Automatic adjustment of this zone's targets is paused, because this morning's "
                        f"ramp didn't look right ({why})." if enabled else
                        f"This morning's ramp didn't look right ({why}). Auto setpoints is off, so no "
                        "target changes either way.")
                self._alert(f"auto_{room.slug}_z{zone}", "CS-404",
                            "automatic targets paused" if enabled else "this morning's ramp didn't look right",
                            f"{said} Watering carries on with the current targets, and the next morning's "
                            "ramp is judged again. If the plants or the probe changed, the zone's Relearn "
                            "peak (Strategy → Today, under Auto setpoints) forgets the old peak.",
                            room=room, zone=zone)
            self._save_state()
        if enabled and not planned:
            current = {
                "p1_target_vwc": p.p1_target, "field_capacity": p.field_capacity,
                "p2_vwc_threshold": self._zone_num(room, zone, "p2_vwc_threshold", 45, optional=True),
                "p3_emergency_vwc_threshold": p.p3_emergency_floor, "p2_shot_size": p.p2_shot_size,
            }
            h = now.hour + now.minute / 60.0
            ctx = dict(
                lights_on_h=room.lights_on_hour, lights_off_h=room.lights_off_hour,
                minutes_since_lights_on=((h - room.lights_on_hour) % 24) * 60.0 if lights_on else None,
                shots_today=st["shots"], dryback_pct=p.dryback_target, p0_wait_min=p.p0_max_wait_min,
                p1_shot_pct=p.p1_initial, p1_gap_min=p.p1_time_between_min,
                start_vwc=learn["ramp_start"] if learn["ramp_start"] is not None else snap.vwc,
                generative=not self._veg(room, zone),
            )
            want = auto_setpoints.wanted(learn, current, snap.vwc, st["phase"], ctx)
            planned_day = auto_setpoints.day_plan(learn, current, ctx)
            note = planned_day[1].note if planned_day else None
            stop = auto_setpoints.clock(planned_day[1].p2_stop_h) if planned_day else None
            for suffix, value, _why in setpoint_supervisor.writes(current, want):
                self._auto_write(room, zone, suffix, current[suffix], value, learn, now)
            if st["phase"] == "P1" and learn["outcome"] == "plateau":
                gate = auto_setpoints.p1_ec_gate(ec_rules, p.ec_target_p1, p.ec_target_p2)
                if gate is not None:  # let the hand-over through; see p1_ec_gate
                    mode = "veg" if self._veg(room, zone) else "gen"
                    self._auto_write(room, zone, f"ec_target_{mode}_p1", p.ec_target_p1, gate, learn, now)
        shown = enabled and not planned
        state, attrs = auto_setpoints.status(learn, enabled, note if shown else None, stop if shown else None)
        if enabled and planned:
            state, attrs["frozen_reason"] = "frozen", "an armed irrigation strategy owns this room's targets"
        attrs.update(
            updated=now.isoformat(), engine="crop-steering-controller", friendly_name=f"Zone {zone} auto setpoints",
            managed=[f"number.crop_steering_{room.prefix}zone_{zone}_{s}" for s in auto_setpoints.MANAGED],
        )
        ha_set_changed(f"sensor.crop_steering_{room.prefix}zone_{zone}_auto_setpoints", state, attrs)

    def _say_settles(self, room, zone, learn, was):
        """The log's line when maintenance shots that kept nothing near the zone's peak have just shown
        where it settles once drained (auto_setpoints._top_up), and the state saved with it. The trigger's
        own change, while Auto setpoints sets it, comes in the next pass and has its own line."""
        level = learn["settles"]
        if level is None or level == was:
            return
        than = f"under its {learn['peak']:g}% peak" if was is None else f"lower than the {was:g}% it had learned"
        self._say(room, zone, f"Auto setpoints: {auto_setpoints.CEILING_SHOTS} maintenance shots in a row kept "
                              f"nothing, so this zone settles at {level:g}% once a shot's water has drained, "
                              f"{than}. While Auto setpoints sets the maintenance trigger, the trigger stays "
                              f"one maintenance shot under {level:g}% until Relearn peak")
        self._save_state()

    def _relearn_if_asked(self, room, zone, learn, now):
        """A new press of the zone's Relearn Peak button: Auto setpoints forgets the zone's peak
        (auto_setpoints.relearn), its CS-404 goes, and the log says who asked and which ramp finds the
        new peak: today's from P0, the one going now in P1, the next one after the ramp is over. While
        Auto setpoints writes (on, and no schedule running), that ramp's targets are lifted out of its
        way (auto_setpoints.seeking). The press is kept with what the zone learned (`relearned`), so a
        restart never takes an old one for new, and one older than RELEARN_REQUEST_S when first seen
        is noted, not acted on. It waters nothing."""
        entity = f"button.crop_steering_{room.prefix}zone_{zone}_relearn_peak"
        pressed = ha_get(entity)[0]
        if pressed in (None, "", "unknown", "unavailable") or pressed == learn.get("relearned"):
            return
        learn["relearned"] = pressed
        at = _local(pressed)
        if at is None or abs((now - at).total_seconds()) > RELEARN_REQUEST_S:
            self._say(room, zone, f"Relearn Peak pressed at {pressed[:16]} was not acted on: too long ago")
            self._save_state()
            return
        was, phase = learn["peak"], room.state[zone].get("phase")
        auto_setpoints.relearn(learn, phase)
        self._save_state()
        self._resolve_alert(f"auto_{room.slug}_z{zone}")  # CS-404: what it judged by is gone
        who = self._who_changed(entity, pressed, at - timedelta(minutes=1))
        forgot = f"it forgot {was:g}%" if was is not None else "it had none learned yet"
        ramp = {"P0": "Today's ramp", "P1": "This ramp"}.get(phase, "The next ramp")
        if not self._on(f"switch.crop_steering_{room.prefix}auto_setpoints", False):
            ends = "keeps to the Peak target as set while Auto setpoints is off, and gives the new peak"
        elif getattr(room, "strategy_required", False):
            ends = "keeps to the schedule's Peak target, and gives the new peak"
        else:
            ends = ("runs until the substrate stops taking water and stays that way for two more shots, "
                    "and that is its new peak")
        self._say(room, zone, f"{who or 'Someone'} asked Auto setpoints to relearn this zone's peak, and "
                  f"{forgot}. {ramp} {ends}")

    def _auto_write(self, room, zone, suffix, old, value, learn, now):
        entity = f"number.crop_steering_{room.prefix}zone_{zone}_{suffix}"
        if ha_get(entity)[0] in (None, "unknown", "unavailable", ""):
            return  # no per-zone number on this install: room-level values are the operator's, never ours
        written = room.__dict__.setdefault("_auto_written", {})
        last = written.get((zone, suffix))
        if last and last[0] == value and (now - last[1]).total_seconds() < 300:
            return  # HA has not reflected the last write yet: do not spam it
        written[(zone, suffix)] = (value, now)
        ha_call("number", "set_value", entity_id=entity, value=value)
        self.__dict__.setdefault("_settings_seen", {})[entity] = (value, now)  # said here, not again
        learn["last_change"] = f"{now.strftime('%H:%M')} {suffix} {old:g} -> {value:g}"
        tag = "" if room.prefix == "" else f"{room.slug} "
        self._activity.insert(0, f"{now.strftime('%H:%M')} {tag}Z{zone} auto {suffix} {old:g} -> {value:g}"[:120])
        self._say(room, zone, log_words.change(log_words.setting_name(suffix), "%", old, value, "Auto setpoints"))

    # ---------- nutrient batches: the reservoir refilled, mixed and dosed ----------
    def _batch_hold(self, room):
        """Why a shot waits for a nutrient batch, or None. A room's batch holds its every shot (the
        pump is mixing), and one filling or dosing in any room holds every room's (batch_timed)."""
        step = room.batch["step"]
        if step != "idle":
            return f"refilling its reservoir ({BATCH_STEP_WORDS.get(step, step)})"
        for other in self.rooms:
            if other is not room and batch_timed(other.batch):
                name = getattr(other, "room_name", None) or other.slug
                words = BATCH_STEP_WORDS.get(other.batch["step"], other.batch["step"])
                return f"waiting for {name}'s reservoir refill ({words})"
        return None

    def _recirc_on(self, room):
        """The room's recirculation solenoid when it reads on with no refill running, or None. The pump's
        water then goes back into the reservoir, not to the drippers: a grow, 10 Nov 2026, the solenoid
        left on, 14 shots in an hour and a half went round the tank, its level never fell (so no refill
        started) and the plants dried. A refill runs it on purpose, and its own hold says so
        (_batch_hold). A switch that reads neither on nor off holds nothing here."""
        recirc = (room.hw.get("reservoir") or {}).get("recirc")
        if recirc and room.batch["step"] == "idle" and str(ha_get(recirc)[0]).lower() == "on":
            return recirc
        return None

    def _fill_wait(self, room):
        """Why this room's refill waits, in words, or None: another room's reservoir is taking fresh
        water. The rooms share the supply, and two fills at once each get less water in their fill time
        than their doses are mixed for (owner, 3 Nov 2026: two grows refilled in the same minute, and
        both came out too strong). A refill due, or asked for, starts once that room's fresh water stops.
        Two rooms fill together only when both are allowed to (their Refill One Reservoir at a Time
        switches off): either one set to one at a time keeps them apart."""
        alone = self._fills_alone(room)
        for other in self.rooms:
            if other is not room and other.batch["step"] != "idle" and other.batch.get("fill_end") is not None:
                if alone or self._fills_alone(other):
                    name = getattr(other, "room_name", None) or other.slug
                    return f"{name}'s reservoir is taking fresh water, and one room fills at a time"
        return None

    def _fills_alone(self, room):
        """The room's Refill One Reservoir at a Time switch: on, and on an integration from before it or
        one not answering."""
        return self._on(f"switch.crop_steering_{room.prefix}refill_one_at_a_time", True)

    def _test_shot(self, room, zone, now):
        """A new press of the zone's Test Shot button: this pass's decision for the zone, a TEST_SHOT_S
        shot sized from its flow, or None. It then goes through every gate a shot does but a held plan
        (PLAN_HOLD_EXEMPT). The first state seen is a starting point, not a press: it may be from
        before this controller started."""
        pressed = ha_get(f"button.crop_steering_{room.prefix}zone_{zone}_test_shot")[0]
        if pressed in (None, "", "unavailable") or pressed == room._test_seen.get(zone):
            return None
        first = zone not in room._test_seen
        room._test_seen[zone] = pressed
        if first or pressed == "unknown":
            return None
        at = _local(pressed)
        if at is None or abs((now - at).total_seconds()) > TEST_REQUEST_S:
            self._say(room, zone, f"Test Shot pressed at {pressed[:16]} was not acted on: too long ago")
            return None
        flow, substrate = self._zone_flow_lps(room, zone), self._substrate_l(room, zone)
        sized = math.isfinite(flow) and flow > 0 and math.isfinite(substrate) and substrate > 0
        # Unsized, _act_zone says why (CS-204) and runs nothing.
        size = TEST_SHOT_S * flow / substrate * 100.0 if sized else 0.0
        return True, size, Reason(f"TEST shot {TEST_SHOT_S} s (asked for)", "test_shot")

    def _shot_litres(self, room, zone, size):
        """What a shot of `size` % takes from the reservoir: that much of the zone's substrate, and in a
        one-valve room of every zone's, which the one shot waters (_valve_group)."""
        litres = 0.0
        for mate in self._valve_mates(room, zone):
            substrate = self._substrate_l(room, mate)
            litres += size / 100.0 * substrate if math.isfinite(substrate) and substrate > 0 else 0.0
        return litres

    def _draw_rate(self, room):
        """How far a litre of this room's shots takes its reservoir's level down, in points: what its
        shots have really taken (the leak check's usual, _usual_draw), or what a refill showed 1% holds,
        whichever is more, so a shot planned to fit never takes it further than planned. None before
        either is known. A grow, 26 Nov 2026: its shots took about 1.3 times their litres from the
        reservoir, and four of its eight refills from 23 Nov started at 0% to 4%, under its 5% minimum."""
        batch = room.batch
        per_pct = batch.get("litres_per_pct")
        rates = [rate for rate in (self._usual_draw(batch), 1.0 / per_pct if per_pct else None) if rate]
        return max(rates) if rates else None

    def _reservoir_part(self, room, zone, size, reason):
        """The part of a shot its reservoir has room for, as (size, reason), or None. A shot that would
        take the reservoir under its minimum waits for a refill (_reservoir_block), but a refill can't
        start while the reservoir is too full for its fill (_fill_overflow), and only a shot takes it
        lower. A grow, 26 Nov 2026: at 13%, with its 145 L fill adding about 88%, nothing was watered from
        08:19, and CS-703 said every half hour that the refill could not start. So the shot gives what
        the reservoir has above its minimum, and the refill starts once it reads that low (_batch_idle). Not a test shot, which runs
        its 10 s to test the drippers, and not when the fill is too big even at the minimum
        (_refill_cannot: watering is held and said so, CS-704)."""
        reading, per_pct, rate = getattr(room, "_res", None), room.batch.get("litres_per_pct"), self._draw_rate(room)
        if (getattr(reason, "kind", None) == "test_shot" or not reading or reading["pct"] is None
                or reading["min"] <= 0 or not per_pct or not rate or not reading.get("plan")):
            return None
        left = reading["pct"] - (getattr(room, "_drawn_l", 0.0) or 0.0) * rate  # after this pass's shots
        whole = self._shot_litres(room, zone, size)
        if whole <= 0 or left <= reading["min"] or left - whole * rate >= reading["min"]:
            return None  # nothing to give, or it fits as it is
        if left + reading["plan"]["batch_l"] / per_pct <= 100.0 or self._refill_cannot(room):
            return None  # it waits for the refill, which fits now, or no refill can start (CS-704)
        part = max(math.floor(size * (left - reading["min"]) / (whole * rate) * 100.0) / 100.0, 0.01)
        note = (f"reservoir {left:.0f}%, too low for this shot and too full for its refill: "
                f"{log_words.amount(size)}% cut to {log_words.amount(part)}%")
        cut = Reason(f"{reason} | {note}", getattr(reason, "kind", "idle"), getattr(reason, "cap_exempt", False))
        if hasattr(reason, "copies"):
            cut.copies = reason.copies
        return part, cut

    def _reservoir_block(self, room, zone, size):
        """Why a shot waits for the reservoir, or None: it would take the reservoir under its minimum,
        with what this pass's shots have taken (or, before the room's shots or a refill have shown how
        far a litre takes its level, the reservoir already reads under it). With automatic refills on
        the shot waits for one, which the next passes start (_refill_due counts the litres waiting).
        Without, or when one cannot start, watering is held, and said so (CS-704), until it reads
        enough again. One too full for its fill is cut first (_reservoir_part)."""
        reading = getattr(room, "_res", None)
        if not reading or reading["pct"] is None or reading["min"] <= 0:
            return None
        rate = self._draw_rate(room)
        litres = (getattr(room, "_drawn_l", 0.0) or 0.0) + self._shot_litres(room, zone, size)
        if reading["pct"] - litres * (rate or 0.0) >= reading["min"]:
            return None
        room._waiting_l = max(getattr(room, "_waiting_l", 0.0) or 0.0, litres)
        level = f"the reservoir reads {reading['pct']:.0f}%"
        why = (f"{level}, and this shot would take it under its {reading['min']:g}% minimum" if rate
               else f"{level}, under its {reading['min']:g}% minimum")
        cannot = self._refill_cannot(room)
        if cannot is None:
            return f"waiting for a reservoir refill: {why}"
        self._alert(
            f"res_low_{room.slug}",
            "CS-704",
            "watering held, reservoir too low",
            f"{why[:1].upper()}{why[1:]}, so no zone is watered from it. A pump that runs it dry loses "
            f"its prime. It can't refill by itself now ({cannot}). Refill it with a test refill (Settings "
            "→ Rooms & hardware) or by hand. Watering goes on by itself once it reads enough.",
            room=room,
        )
        return f"reservoir too low: {why} ({cannot})"

    # ---------- the leak check: what each shot takes from the reservoir ----------
    def _reservoir_pct_now(self, room):
        """How full the room's reservoir reads now, %, or None: no level set up, or no reading."""
        res = room.hw.get("reservoir") or {}
        plan = (getattr(room, "_res", None) or {}).get("plan")
        if not res.get("distance") or not plan:
            return None
        return level_pct(self._level_now(res["distance"]), plan.get("full_mm", 0.0), plan.get("empty_mm", 0.0))

    def _draw_begin(self, room):
        """Before a shot opens anything: the reservoir's level, to judge what the shot takes from it
        (_draw_judge). A shot that comes before the last one has been judged (its level settling, or
        read again) is judged together with it, from the level before the first: in a room whose zones
        have a valve each, the shots of one pass are judged as one."""
        now = datetime.now()
        pending = getattr(room, "_draw", None)
        if pending and (now - (pending["closed"] or pending["at"])).total_seconds() < DRAW_STALE_S:
            pending.pop("after", None)  # this shot joins it: a reading taken before it says nothing now
            pending.pop("first", None)
            return
        room._draw = None
        if self._tank_shared(room):  # another room's shots would count as this one's
            return
        before = self._reservoir_pct_now(room)
        room._draw = None if before is None else {"before": before, "litres": 0.0, "at": now, "closed": None}

    def _tank_shared(self, room):
        """Does another room read the same level sensor: one reservoir for both. Its level can't tell one
        room's shots from the other's, so the leak check doesn't judge either."""
        level = (room.hw.get("reservoir") or {}).get("distance")
        return bool(level) and any((other.hw.get("reservoir") or {}).get("distance") == level
                                   for other in self.rooms if other is not room)

    def _draw_shot(self, room, litres):
        """A shot has given `litres` (every zone it watered): its level is judged once it settles."""
        pending = getattr(room, "_draw", None)
        if pending is not None:
            pending["litres"] += litres
            pending["shots"] = pending.get("shots", 0) + 1
            pending["closed"] = datetime.now()

    @staticmethod
    def _usual_draw(batch):
        """How far this room's shots usually take its reservoir's level down, points a litre of shots,
        once DRAW_LEARN_SHOTS have taught it (and it moves at all), else None."""
        usual = batch.get("draw_pct_per_l")
        return usual if (batch.get("draw_n") or 0) >= DRAW_LEARN_SHOTS and usual and usual > 0 else None

    def _draw_judge(self, room, now):
        """How far the shot (or shots in a row) took the reservoir's level down, once it has settled,
        against how far this room's shots usually take it for their litres: far further is leaky
        (_leaky_shot), almost nothing is dry (_dry_shot), anything else teaches the usual (_normal_draw).
        The first DRAW_LEARN_SHOTS only teach it. One that reads leaky or dry is read again a pass later.
        A leak is judged on the fuller of the two readings, so one bad echo is no leak, and a dry shot on
        the emptier, so a level slow to show the drop is no dry shot. Nothing is judged with the room's
        leak check off, across a refill, when the level rose, or on a shot too small to show."""
        pending = getattr(room, "_draw", None)
        if not pending:
            return
        if pending["closed"] is None:  # the shot gave no water (a shot runs within one pass)
            room._draw = None
            return
        if (now - pending["closed"]).total_seconds() < DRAW_SETTLE_S:
            return
        batch = room.batch
        plan = (getattr(room, "_res", None) or {}).get("plan") or _leak_settings({})
        refilled, reading = _when(batch.get("started")), self._reservoir_pct_now(room)
        if (plan["leak_factor"] <= 0 or batch.get("step") != "idle" or reading is None
                or (refilled is not None and refilled >= pending["at"]) or pending["litres"] < DRAW_MIN_L):
            room._draw = None
            return
        litres, before, first = pending["litres"], pending["before"], pending.get("after")
        per_l, per_pct = self._usual_draw(batch), batch.get("litres_per_pct")
        usual = litres * per_l if per_l else None
        # The litres over the usual a leak must take, or under it a dry shot must fall, in points: by what
        # 1% holds once a refill has shown it, else as this room's own shots take the level down.
        margin = max(plan["leak_min_l"] / per_pct if per_pct else plan["leak_min_l"] * (per_l or 0.0),
                     LEAK_NOISE_PCT)

        def leaky(took):  # points of the level
            return usual is not None and took >= usual * plan["leak_factor"] and took - usual >= margin

        def low(took):  # a dry shot's share or less: it teaches nothing, whatever the margin
            return usual is not None and took <= usual * DRY_SHARE

        if first is None:
            took = before - reading
            if took < 0:  # the level rose: water went in, by hand or otherwise
                room._draw = None
                return
            verdict = "leaky" if leaky(took) else "low" if low(took) else None
            if verdict:  # read again next pass
                pending["after"], pending["first"] = reading, verdict
                return
        else:  # read twice
            if before - max(first, reading) < 0:
                room._draw = None
                return
            if pending.get("first", "leaky") == "leaky":  # by the fuller reading
                took = before - max(first, reading)
                verdict = "leaky" if leaky(took) else None
            else:  # by the emptier
                took = before - min(first, reading)
                verdict = "low" if low(took) else None
        room._draw = None
        what = {"litres": litres, "shots": pending.get("shots", 1), "took": took, "usual": usual,
                "per_pct": per_pct}
        if verdict == "leaky":
            self._leaky_shot(room, now, what, plan)
        elif verdict == "low":
            # Dry once it is the margin short too. Within it, a small shot on a level that wobbles: said
            # by no one, and still taught nothing, as it would pull the usual down.
            if usual - took >= margin:
                self._dry_shot(room, what)
        else:
            self._normal_draw(room, what)
        self._save_state()

    def _normal_draw(self, room, what):
        """A shot that took what this room's shots usually do: it ends a leak warning or a dry-shot
        warning, and teaches the usual, unless watering is held for a leak (only a rescue or a test runs
        then)."""
        batch = room.batch
        if batch.get("leaky") or batch.get("dry"):
            batch["leaky"] = batch["dry"] = 0
            self._resolve_alert(f"leak_{room.slug}")
            self._resolve_alert(f"dry_{room.slug}")
            self._say(room, None, f"the reservoir's drop is back to normal: {self._leak_words(what)}")
        if batch.get("leak_hold"):
            return
        sample, usual, n = what["took"] / what["litres"], batch.get("draw_pct_per_l"), batch.get("draw_n") or 0
        if usual is None or n <= 0:
            learned = sample
        elif n < DRAW_LEARN_SHOTS:  # the average of the first
            learned = usual + (sample - usual) / (n + 1)
        else:
            low, high = DRAW_STEP
            learned = usual + DRAW_ALPHA * (min(max(sample, usual * low), usual * high) - usual)
        batch["draw_pct_per_l"], batch["draw_n"] = round(learned, 4), n + 1

    def _leaky_shot(self, room, now, what, plan):
        """A shot that took far more from the reservoir than usual: said at the first (CS-708), and at the
        second in a row watering is held (CS-709), when the room's leak check holds (its default). Water
        left the reservoir, so a dry-shot warning ends."""
        batch = room.batch
        if batch.get("dry"):
            batch["dry"] = 0
            self._resolve_alert(f"dry_{room.slug}")
        batch["leaky"] = (batch.get("leaky") or 0) + 1
        self._say(room, None, f"leak warning: {self._leak_words(what)}")
        if batch["leaky"] >= 2 and plan["leak_hold"]:
            if not batch.get("leak_hold"):
                batch["leak_hold"] = {"at": now.isoformat(), **{k: round(v, 2) if isinstance(v, float) else v
                                                                for k, v in what.items()}}
                self._say(room, None, "watering held: two shots in a row took far more from the reservoir than usual")
            self._resolve_alert(f"leak_{room.slug}")  # the hold's notification says it all
            self._alert_leak_hold(room)
            return
        self._alert(
            f"leak_{room.slug}",
            "CS-708",
            "a shot took far more from the reservoir than usual",
            f"{self._leak_words(what, start=True)}. Water may be escaping, from a burst line, a loose fitting "
            "or a lateral off its clip. Check the lines and fittings. "
            + ("If the next shot does the same, watering in this room is held." if plan["leak_hold"]
               else "Watering carries on, because this room's leak check is set not to hold it.")
            + " If nothing is leaking, Clear warning under Feed → Reservoir → Leak check ends this warning.",
            room=room,
        )

    def _dry_shot(self, room, what):
        """A shot that took almost nothing from the reservoir (DRY_SHARE): its water most likely didn't
        reach the plants. Said at once (CS-710), with each one after it as the notification's repeat
        allows, until a shot takes what is usual. It teaches nothing and holds nothing. If the shots
        water the plants after all, Learn again (_draw_relearn) teaches the check what they take now. A
        leak warning ends, its leaky shots no longer in a row."""
        batch = room.batch
        batch["dry"] = (batch.get("dry") or 0) + 1
        if batch.get("leaky"):
            batch["leaky"] = 0
            self._resolve_alert(f"leak_{room.slug}")
        self._say(room, None, f"dry shot: {self._leak_words(what)}")
        self._alert(
            f"dry_{room.slug}",
            "CS-710",
            "a shot took almost nothing from the reservoir",
            f"{self._leak_words(what, start=True)}, so its water most likely didn't reach the plants. Check the "
            "pump, which may have lost its prime if the reservoir ran dry, and that the valves open and water "
            "comes out of the drippers. If the plants are getting their water, the room's shots now take less "
            "from the reservoir than before. Press Learn again under Feed → Reservoir → Leak check, and the "
            "check learns what they take now.",
            room=room,
        )

    def _draw_relearn(self, room, now):
        """A new press of the room's Relearn Leak Check button (the dashboard's Learn again): the check
        forgets how far this room's shots usually take the reservoir down (_draw_forget), and the next
        DRAW_LEARN_SHOTS teach it again. The press is kept with the room's batch record, so a restart
        never takes an old one for new, and one older than RELEARN_REQUEST_S when first seen is noted, not
        acted on. It waters nothing."""
        entity = f"button.crop_steering_{room.prefix}relearn_leak_check"
        pressed = ha_get(entity)[0]
        batch = room.batch
        if pressed in (None, "", "unknown", "unavailable") or pressed == batch.get("draw_relearned"):
            return
        batch["draw_relearned"] = pressed
        at = _local(pressed)
        if at is None or abs((now - at).total_seconds()) > RELEARN_REQUEST_S:
            self._say(room, None, f"Relearn Leak Check pressed at {pressed[:16]} was not acted on: too long ago")
            self._save_state()
            return
        who = self._who_changed(entity, pressed, at - timedelta(minutes=1))
        usual, per_pct = self._usual_draw(batch), batch.get("litres_per_pct")
        if usual is None:
            forgot = "It had learned nothing yet."
        elif per_pct:
            forgot = (f"It forgot that this room's shots take about {usual * per_pct:.2f} L from the reservoir "
                      "for each litre they give.")
        else:
            forgot = (f"It forgot that this room's shots take its level down about {usual:.2f}% for each litre "
                      "they give.")
        self._draw_forget(room, f"{who or 'Someone'} asked the leak check to learn again. {forgot}")

    def _draw_clear(self, room, now):
        """A new press of the room's Clear Leak Warning button, from the dashboard's Clear warning or the
        button on the warning's phone notification. The leak check's warning about one shot ends (CS-708
        or CS-710), and its notification and phone copy go. The check keeps what it has learned, and
        judges the next shot by it as it would have. A leak hold (CS-709) doesn't end with it. Switching
        the room's watering off and on does that, or Learn again. The press is kept with the room's batch
        record, as Relearn Leak Check's is, so a restart never takes an old one for new, and one older
        than RELEARN_REQUEST_S when first seen is noted, not acted on. It waters nothing."""
        entity = f"button.crop_steering_{room.prefix}clear_leak_warning"
        pressed = ha_get(entity)[0]
        batch = room.batch
        if pressed in (None, "", "unknown", "unavailable") or pressed == batch.get("draw_cleared"):
            return
        batch["draw_cleared"] = pressed
        at = _local(pressed)
        if at is None or abs((now - at).total_seconds()) > RELEARN_REQUEST_S:
            self._say(room, None, f"Clear Leak Warning pressed at {pressed[:16]} was not acted on: too long ago")
            self._save_state()
            return
        who = self._who_changed(entity, pressed, at - timedelta(minutes=1)) or "Someone"
        if batch.get("leak_hold"):
            self._save_state()
            self._say(room, None, f"{who} pressed Clear Leak Warning, but watering is held for a leak, which it "
                      "doesn't end. Switching the room's watering off and back on ends the hold, and so does "
                      "Learn again.")
            return
        if not (batch.get("leaky") or batch.get("dry")):
            self._save_state()
            self._say(room, None, f"{who} pressed Clear Leak Warning, but the leak check had no warning up")
            return
        what = "leak warning (CS-708)" if batch.get("leaky") else "dry-shot warning (CS-710)"
        batch["leaky"] = batch["dry"] = 0
        self._save_state()
        self._leak_alerts_down(room, (f"leak_{room.slug}", f"dry_{room.slug}"))
        self._say(room, None, f"{who} cleared the leak check's {what}. It judges the next shot by what it has "
                  "learned, as before.")

    def _draw_plausible(self, room):
        """Once for each room's batch record: a usual under DRAW_PLAUSIBLE_L litres from the reservoir for
        each litre of shots is forgotten (_draw_forget). Dry shots most likely taught it, before they
        taught nothing. One grow's was 0.24 L on 18 Dec 2026, where its shots take about 1.45 L."""
        batch = room.batch
        if batch.get("draw_checked"):
            return
        batch["draw_checked"] = True
        usual, per_pct = self._usual_draw(batch), batch.get("litres_per_pct")
        if usual is not None and per_pct and usual * per_pct < DRAW_PLAUSIBLE_L:
            self._draw_forget(
                room,
                f"The leak check had learned that this room's shots take only {usual * per_pct:.2f} L from the "
                "reservoir for each litre they give. Under half a litre, that most likely came from shots that "
                "gave no water, so it learns again.",
            )
        else:
            self._save_state()

    def _draw_forget(self, room, said):
        """The leak check forgets the room's usual, and the next DRAW_LEARN_SHOTS shots teach it again,
        none judged until then. Its warnings go, and so does a leak hold: what they were judged by is
        gone. A shot waiting to be judged is judged as the first of the new ones."""
        batch = room.batch
        held = bool(batch.get("leak_hold"))
        batch.update(draw_pct_per_l=None, draw_n=0, leaky=0, dry=0, leak_hold=None)
        self._save_state()
        self._leak_alerts_down(room, (f"leak_hold_{room.slug}", f"leak_{room.slug}", f"dry_{room.slug}"))
        self._say(room, None, f"{said} The next {DRAW_LEARN_SHOTS} shots teach it again, and none is judged "
                  "until then." + (" Watering is no longer held." if held else ""))

    @staticmethod
    def _leak_warning(batch):
        """The leak check's warning about one shot while it stands and holds nothing, as the dashboard
        knows it, "leaky" (CS-708) or "dry" (CS-710), else None. A leaky shot that held watering is the
        hold's (CS-709)."""
        if batch.get("leaky") and not batch.get("leak_hold"):
            return "leaky"
        return "dry" if batch.get("dry") else None

    def _leak_alerts_down(self, room, keys):
        """Take the leak check's notifications `keys` down, and their copies on the phones, also those up
        since before a restart, which _resolve_alert doesn't know of."""
        for key in keys:
            self._alerted.pop(key, None)
            self._alert_codes.pop(key, None)
            ha_call("persistent_notification", "dismiss", notification_id=f"f2_{key}")
            self._phone_clear(key, room)

    @staticmethod
    def _leak_words(what, start=False):
        """What a shot took from the reservoir, against what this room's shots that size usually take:
        "a 7.2 L shot took 19% of the reservoir (about 39 L), where this room's shots that size usually
        take 5.0% (about 10 L)". The litres once a refill has shown what 1% holds."""
        per_pct = what.get("per_pct")

        def amount(points):
            pct = f"{points:.1f}%" if points < 10 else f"{points:.0f}%"
            return f"{pct} (about {points * per_pct:.0f} L)" if per_pct else pct

        litres, shots = what["litres"], what.get("shots", 1)
        shot = f"{litres:.1f} L of shots in a row" if shots > 1 else f"a {litres:.1f} L shot"
        if start:
            shot = shot[:1].upper() + shot[1:]
        words = f"{shot} took {amount(what['took']).replace('%', '% of the reservoir', 1)}"
        if what.get("usual") is not None:
            words += f", where this room's shots that size usually take {amount(what['usual'])}"
        return words

    def _alert_leak_hold(self, room):
        """The leak hold's notification (CS-709): raised when watering is held, and again while it holds
        a shot (every 30 minutes at most, _alert), so a restart that loses it brings it back."""
        hold = room.batch.get("leak_hold") or {}
        last = ""
        if all(isinstance(hold.get(k), (int, float)) for k in ("litres", "took", "usual")):
            last = f" Most recently, {self._leak_words(hold)}."
        self._alert(
            f"leak_hold_{room.slug}",
            "CS-709",
            "watering held, a leak?",
            "Two shots in a row took far more from the reservoir than this room's shots usually do." + last
            + " Water is probably escaping, from a burst line, a loose fitting or a lateral off its clip, so "
            "only rescue shots run in this room: for a zone at its rescue level, the watchdog's for a zone "
            "left dry too long, and a zone without a probe reading on its timer. Fix the leak, then switch "
            "the room's watering off (Watching only) and back on to carry on. If nothing is leaking and the "
            "shots take what they always have, press Learn again under Feed → Reservoir → Leak check. That "
            "ends the hold, and the check learns again what this room's shots take.",
            room=room,
        )

    def _leak_block(self, room, zone, snaps, params, reason):
        """The leak hold (CS-709), or None: a shot waits while two shots in a row took far more from the
        reservoir than usual, except a rescue, which a plan hold doesn't stop either (PLAN_HOLD_EXEMPT:
        the P3 emergency, the watchdog's, a dead probe's safety timer and its copy of a sibling's
        rescue, and a test shot a person asked for), and any shot for a zone that needs water to live
        (_leak_rescue; a dead probe's copy of another zone's shot goes by that zone). Better to try and
        get some water on the plants than to let them die, whatever is lost."""
        if not room.batch.get("leak_hold"):
            return None
        kind = getattr(reason, "kind", None)
        if kind in PLAN_HOLD_EXEMPT:
            self._say(room, zone, f"{LEAK_HOLD}, but a {log_words.shot(reason)[0]} still runs")
            return None
        looked = getattr(reason, "copies", zone) if kind == "blind_copy" else zone
        why = self._leak_rescue(snaps.get(looked), params.get(looked))
        if why:
            self._say(room, zone, f"{LEAK_HOLD}, but {why}: its shot still runs")
            return None
        self._alert_leak_hold(room)
        return LEAK_HOLD

    @staticmethod
    def _leak_rescue(snap, p):
        """Why a zone's shot runs through a leak hold whatever shot it is, or None: the zone reads at or
        under its rescue level (its emergency floor), in any phase, or its watchdog is due (in daylight
        and out of P0, no water for its watchdog hours and under its maintenance trigger). decide()
        calls a held zone's shot by its routine's name, a P2 top-up say, while the routine is due, so
        the watchdog's own shot never comes: the routine's runs in its place."""
        if snap is None or p is None:
            return None
        if snap.vwc <= p.p3_emergency_floor:
            return "this zone is at its rescue level"
        if (p.watchdog_hours > 0 and snap.lights_on and snap.phase != "P0"
                and snap.minutes_since_shot > p.watchdog_hours * 60.0 and snap.vwc < p.p2_threshold):
            return f"this zone has had no water for {snap.minutes_since_shot / 60.0:.1f} h (its watchdog)"
        return None

    def _leak_hold_cleared(self, room):
        """Switching the room's watering off (or the room off) ends a leak hold: someone has seen to it,
        or will before switching it back on. So does the room's leak check being set not to hold, or
        switched off."""
        batch = room.batch
        if not batch.get("leak_hold"):
            return
        plan = (getattr(room, "_res", None) or {}).get("plan") or _leak_settings({})
        if plan["leak_hold"] and plan["leak_factor"] > 0:
            if str(ha_get(room.enable_flag)[0]).lower() != "off" and self._room_active(room):
                return
            why = "the room's watering was switched off"
        else:
            why = "the room's leak check was set not to hold"
        batch.update(leak_hold=None, leaky=0)
        self._save_state()
        self._leak_alerts_down(room, (f"leak_hold_{room.slug}", f"leak_{room.slug}"))
        self._say(room, None, f"leak hold cleared: {why}")

    def _refill_cannot(self, room):
        """Why the reservoir can't be refilled by itself now, or None: automatic refills off, the last
        refill not raising it, a batch that can't start (_batch_refusal), or a fill too big for the
        reservoir even at its minimum (_fill_too_big)."""
        if not self._on(f"switch.crop_steering_{room.prefix}auto_batches", False):
            return "automatic refills are off"
        if not room.batch["armed"]:
            return "the last refill did not raise it"
        return self._batch_refusal(room, room.hw["reservoir"], room._res["plan"]) or self._fill_too_big(room)

    def _fill_too_big(self, room):
        """Why the room's fill can't go into its reservoir even once shots have taken it down to its
        minimum, or None: the fill adds more than the reservoir holds above its minimum, as a refill has
        shown, so a refill could overflow it there too, and no shot takes it lower."""
        reading, per_pct = getattr(room, "_res", None) or {}, room.batch.get("litres_per_pct")
        plan, minimum = reading.get("plan"), reading.get("min") or 0.0
        if not plan or not per_pct or minimum <= 0:
            return None
        rise = plan["batch_l"] / per_pct
        if minimum + rise <= 100.0:
            return None
        return (f"its {plan['batch_l']:g} L fill adds about {rise:.0f}%, more than the {100.0 - minimum:g}% "
                f"above its {minimum:g}% minimum, so even there a refill could overflow it")

    def _fill_fits_at_minimum(self, room, plan):
        """Would the room's fill go into its reservoir once shots have taken it down to its minimum, as a
        refill has shown what 1% holds: then a refill too full to start now starts after the next shot,
        cut to what the reservoir has above its minimum if it must be (_reservoir_part)."""
        reading, per_pct = getattr(room, "_res", None) or {}, room.batch.get("litres_per_pct")
        minimum = reading.get("min") or 0.0
        return bool(plan and per_pct and minimum > 0 and minimum + plan["batch_l"] / per_pct <= 100.0)

    def _watering_held(self, room):
        """The room's shots wait for its reservoir with nothing to refill it by itself: why, and why it
        can't refill ({"why", "cannot"}), or None. From the moment its next round of shots would take it
        under its minimum (_refill_due), not only once a shot comes due and waits (CS-704): a grow, 4 Nov
        2026, at 4% for hours with nothing on the dashboard but its line, Holding."""
        if self._refill_due(room) is not True:
            return None
        cannot = self._refill_cannot(room)
        return {"why": self._refill_why(room), "cannot": cannot} if cannot else None

    def _plan_next_round(self, room, snaps, params):
        """Litres the room's next round of shots takes from its reservoir: every zone's next routine
        shot as the engine would size it from where the zone is now (next_shot_size), or a maintenance
        shot for a zone without a probe. What a refill is planned against (_refill_due)."""
        litres = 0.0
        group = self._valve_group(room)
        for zone in room.zones:
            p = params.get(zone)
            if p is None or (group and zone in group[1:]):  # watered by the first zone's (_shot_litres)
                continue
            st, snap = room.state[zone], snaps.get(zone)
            size = (next_shot_size(dataclasses.replace(
                        snap, phase=st["phase"], shot_count=st["shots"],
                        p1_at_peak=bool(st.get("p1_at_peak")),
                        p1_runoff_pct=float(st.get("p1_runoff_pct") or 0.0)), p)
                    if snap is not None else p.p2_shot_size)
            litres += self._shot_litres(room, zone, size)
        return litres

    def _batch_tick(self, room, now):
        """Start, move on or stop this room's nutrient batch, and report it. First in every pass; the
        loop wakes when a step is due (_sleep_for)."""
        batch, res = room.batch, room.hw.get("reservoir")
        if getattr(room, "_batch_crashed", False):
            room._batch_crashed = False
            self._batch_stop(room, now, "the controller app stopped without finishing it", every_switch=True)
        elif batch.get("interrupted"):
            was = batch["interrupted"]
            batch["interrupted"] = None
            self._save_state()
            self._alert(
                f"batch_{room.slug}",
                "CS-701",
                "nutrient batch stopped part-way",
                f"The nutrient batch ({was.get('stage') or 'no stage'}) stopped part-way while "
                f"{was.get('step')}, because the controller app was stopped. Everything it had switched on "
                "was switched off. Check how full the reservoir is and which nutrients went in (Feed → "
                "Reservoir, last batch). Dose what is missing by hand, or empty and refill it and mix a new "
                "batch.",
                room=room,
            )
        room._res = self._reservoir_reading(room, res) if res is not None else None
        try:  # the leak check must never stop a refill's next step
            self._draw_plausible(room)
            self._draw_relearn(room, now)
            self._draw_clear(room, now)
            self._draw_judge(room, now)
            self._leak_hold_cleared(room)
        except Exception as e:
            log("leak check error", room.slug, e)
        if batch["step"] != "idle":
            if res is None:
                self._batch_stop(room, now, "its reservoir is no longer mapped in Settings → Rooms & hardware")
            elif batch.get("app_stopped") and self._app_down_s(batch) > APP_RESUME_S:
                down = _span(timedelta(seconds=self._app_down_s(batch)))
                self._batch_stop(room, now, f"the controller app was stopped for {down}, too long to carry it on")
            elif batch.get("away"):
                self._batch_resume(room, now)
            else:
                self._batch_step(room, now, res)
        elif res is not None:
            self._batch_idle(room, now, res)
            self._refill_reminder(room, now, res)
        if res is not None:
            self._batch_publish(room, now, res)
        # A held shot raised it (_blocked); it goes once the recirculation reads off, due shot or not.
        if f"recirc_{room.slug}" in self._alerted and not self._recirc_on(room):
            self._resolve_alert(f"recirc_{room.slug}")

    def _reservoir_reading(self, room, res):
        """The room's reservoir this pass: its feed plan, the level sensor's distance (mm) and how full
        that is (%), and its minimum. Says once (CS-705) when a level that is set up reads nothing."""
        plan = feed_plan(ha_get(f"sensor.crop_steering_{room.prefix}feed_plan")[1])
        mm = self._level_now(res["distance"]) if res.get("distance") else None
        full, empty = (plan["full_mm"], plan["empty_mm"]) if plan else (0.0, 0.0)
        pct = level_pct(mm, full, empty)
        if res.get("distance") and 0 < full < empty:
            missing = getattr(room, "_res_missing", 0) + 1 if mm is None else 0
            room._res_missing = missing
            if missing >= LEVEL_MISSING_PASSES:
                self._alert(
                    f"res_level_{room.slug}",
                    "CS-705",
                    "reservoir level not reading",
                    f"The reservoir's level sensor ({res['distance']}) has read nothing for "
                    f"{missing} minutes. Watering carries on, but the controller can't tell how much is "
                    "left. No refill starts, and nothing keeps the reservoir above its minimum. Check "
                    "the sensor.",
                    room=room,
                )
            elif not missing:
                self._resolve_alert(f"res_level_{room.slug}")
        return {"plan": plan, "mm": mm, "pct": pct, "min": (plan or {}).get("min_pct", 0.0) or 0.0}

    def _refill_reminder(self, room, now, res):
        """Remind a person to refill the reservoir by hand (CS-706) while nothing refills it by itself:
        automatic refills are off, or the room has no fresh-water or recirculation solenoid, pump or
        doser to refill with. Said once the level has read at or under the room's reminder level for
        BATCH_LOW_PASSES passes in a row (one bad echo), again each day it stays there (REMIND_EVERY_S,
        kept across a restart), and taken down once it reads REMIND_CLEAR_PCT above it. A reminder at or
        under the minimum is none: watering waits there instead (CS-704). A level that reads nothing,
        or a batch running, changes nothing."""
        batch, reading = room.batch, room._res
        if batch["step"] != "idle" or reading["pct"] is None:
            return
        remind = (reading["plan"] or {}).get("remind_pct", 0.0) or 0.0
        hardware = res.get("fresh") and res.get("recirc") and room.hw.get("pump") and res.get("dosers")
        auto = self._on(f"switch.crop_steering_{room.prefix}auto_batches", False)
        if remind <= reading["min"] or (hardware and auto) or not self._room_active(room):
            room._remind_seen = 0
            self._end_reminder(room)
            return
        pct = reading["pct"]
        if pct > remind:
            room._remind_seen = 0
            if pct >= remind + REMIND_CLEAR_PCT:
                self._end_reminder(room)
            return
        room._remind_seen = getattr(room, "_remind_seen", 0) + 1
        last = _when(batch["reminded_at"])
        if room._remind_seen < BATCH_LOW_PASSES or (
            last is not None and 0 <= (now - last).total_seconds() < REMIND_EVERY_S
        ):
            return
        per_pct = batch.get("litres_per_pct")
        held = f" (about {pct * per_pct:.0f} L)" if per_pct else ""
        minimum = reading["min"]
        if minimum > 0:
            need, rate = getattr(room, "_next_round_l", 0.0) or 0.0, self._draw_rate(room)
            rounds = int((pct - minimum) // (need * rate)) if rate and need else None
            stop = f"Watering stops at its {minimum:g}% minimum" + (
                "" if rounds is None
                else ", within the next round of shots" if rounds < 1
                else f", about {rounds} round{'s' if rounds > 1 else ''} of shots from now"
            ) + "."
        else:
            stop = "It has no minimum, so watering carries on until it runs dry."
        if self._alert(
            f"res_remind_{room.slug}",
            "CS-706",
            f"reservoir down to {pct:.0f}%, refill it",
            f"The reservoir is down to {pct:.0f}%{held}. Refill it by hand. {stop} This reminder comes "
            f"again each day the reservoir stays at or under {remind:g}%, and goes once it reads "
            f"{remind + REMIND_CLEAR_PCT:g}%.",
            room=room,
        ):  # Home Assistant has it: not again today
            batch["reminded_at"] = now.isoformat()
            self._save_state()

    def _end_reminder(self, room):
        """Take the refill reminder down, and let it be said again the next time the level runs low.
        Its time is kept across a restart, so this takes down one said before the restart too."""
        if room.batch.get("reminded_at") is None:
            return
        room.batch["reminded_at"] = None
        self._save_state()
        key = f"res_remind_{room.slug}"
        self._alerted.pop(key, None)
        self._alert_codes.pop(key, None)
        ha_call("persistent_notification", "dismiss", notification_id=f"f2_{key}")
        self._phone_clear(key, room)

    def _level_now(self, entity):
        """The level sensor's distance now, in mm (level_mm), or None when it reads nothing (unavailable,
        unknown, not a number). How long since it last changed says nothing: a still reservoir reads
        the same, and Home Assistant's ESPHome integration drops a reading that repeats the last, so a
        steady sensor and a silent one look alike from here. A sensor whose readings have failed is the
        sensor's to report (ESPHome's `timeout` filter sends unknown)."""
        return level_mm(ha_get(entity))

    def _refill_due(self, room):
        """Would the room's next round of shots take its reservoir under its minimum: True or False,
        None when it can't tell (no level, or no minimum). The round is every zone's next shot
        (_plan_next_round), in % of the reservoir once the room's shots or a refill have shown how far a
        litre takes its level (_draw_rate). Before that, the level alone: due once it reads under the
        minimum."""
        reading = getattr(room, "_res", None)
        if not reading or reading["pct"] is None or reading["min"] <= 0:
            return None
        rate = self._draw_rate(room)
        litres = max(getattr(room, "_next_round_l", 0.0) or 0.0, getattr(room, "_waiting_l", 0.0) or 0.0)
        return reading["pct"] - litres * (rate or 0.0) < reading["min"]

    def _fill_overflow(self, room, plan, requested, forced=False):
        """Why the fill could overflow the reservoir now, or None. Once a refill has shown what 1%
        holds, the fill must fit under 100%; before that, one asked for by hand starts only from
        UNLEARNED_FILL_FROM_PCT (or the minimum, if higher). A level that is set up and reads nothing
        could be anything; without a level set up there is nothing to check. `forced`: a person checked
        that the fill fits (a test refill run anyway), so it is not refused for that, but a level that
        reads nothing still is: half-way through the fill it could not show that the reservoir fills,
        and the refill would stop there, the pump never started, with half its fresh water in."""
        reading = getattr(room, "_res", None) or {}
        pct = reading.get("pct")
        if pct is None:
            distance = (room.hw.get("reservoir") or {}).get("distance")
            if distance and 0 < plan.get("full_mm", 0.0) < plan.get("empty_mm", 0.0):
                return f"the reservoir level ({distance}) reads nothing, so a fill could overflow it"
            return None
        if forced:
            return None
        per_pct = room.batch.get("litres_per_pct")
        if per_pct:
            rise = plan["batch_l"] / per_pct
            if pct + rise > 100.0:
                return (f"the reservoir reads {pct:.0f}%, and its {plan['batch_l']:g} L fill adds about "
                        f"{rise:.0f}%, so it could overflow")
            return None
        start = max(UNLEARNED_FILL_FROM_PCT, plan.get("min_pct") or 0.0)
        if requested and pct > start:
            return (f"the reservoir reads {pct:.0f}%: until a refill has shown how far its "
                    f"{plan['batch_l']:g} L fill raises it, one is asked for by hand only from {start:.0f}% or "
                    "less, so it cannot overflow")
        return None

    def _batch_idle(self, room, now, res):
        """No batch running: start one when "Mix a Batch Now" was pressed, or, with automatic batches
        on, when the reservoir has read almost empty for BATCH_LOW_PASSES passes in a row."""
        batch = room.batch
        plan = room._res["plan"]
        due = self._refill_due(room)
        if not due:
            self._resolve_alert(f"res_low_{room.slug}")  # watering is not held for it (any more)
            room._overflow_said = False  # the next time a refill waits for a shot to make room, say so
        if due is False:
            if not batch["armed"]:
                batch["armed"] = True  # the next time it runs short may start a batch
                self._save_state()
        wait = self._fill_wait(room)
        if not wait:
            room._fill_wait_said = None
        requested = forced = False
        pressed = ha_get(f"button.crop_steering_{room.prefix}mix_batch")[0]
        if pressed not in (None, "", "unavailable") and pressed != batch["last_request"]:
            # The button's state is when it was last pressed. The first one this controller sees is a
            # starting point, not a request: it may be from before the controller knew the button.
            requested = batch["last_request"] is not None and pressed != "unknown"
            if requested and wait:
                # Not dealt with yet: it starts once the other room's fresh water stops, if that is
                # within BATCH_REQUEST_S of the press, as any press.
                return self._fill_waits(room, now, wait)
            batch["last_request"] = pressed
            self._save_state()
            at = _local(pressed)
            if requested and (at is None or abs((now - at).total_seconds()) > BATCH_REQUEST_S):
                requested = False
                self._batch_note(
                    room, now, f"Mix a Batch Now pressed at {pressed[:16]} was not acted on: too long ago"
                )
            forced = requested and self._mix_forced(room, pressed)
        auto = False
        if due and batch["armed"] and self._on(f"switch.crop_steering_{room.prefix}auto_batches", False):
            batch["low_seen"] += 1
            auto = batch["low_seen"] >= BATCH_LOW_PASSES
        else:
            batch["low_seen"] = 0
        if not (requested or auto):
            return
        if wait:
            # Due while another room fills: it stays due, and starts at the first pass after.
            return self._fill_waits(room, now, wait)
        refusal = self._batch_refusal(room, res, plan)
        overflow = None if refusal else self._fill_overflow(room, plan, requested, forced)
        if overflow and not requested and self._fill_fits_at_minimum(room, plan):
            # Too full for its fill now, but not once shots have taken it down to its minimum: the next
            # shot makes the room, cut to what the reservoir has above its minimum if it must be
            # (_reservoir_part), and this starts after it. Nothing to raise: a grow, 26 Nov 2026, said
            # CS-703 every half hour from 08:24 while nothing was watered.
            batch["low_seen"] = 0
            if not getattr(room, "_overflow_said", False):
                room._overflow_said = True
                self._batch_note(room, now, f"reservoir refill waits for the next shot to make room: {overflow}")
            return
        why = refusal or overflow
        if why:
            batch["low_seen"] = 0
            self._alert(
                f"batch_start_{room.slug}",
                "CS-703",
                "a nutrient batch could not start",
                "A nutrient batch was "
                + ("asked for" if requested else "due, the reservoir running short,")
                + f" but could not start ({why}). Nothing was switched on. Once that is sorted, run a test "
                "refill (Settings → Rooms & hardware)"
                + (", or wait for the next automatic one." if not requested else "."),
                room=room,
            )
            return
        self._batch_start(room, now, res, plan, ("asked for, run anyway" if forced else "asked for")
                          if requested else self._refill_why(room))

    def _mix_forced(self, room, pressed):
        """Was this Mix a Batch Now press a test refill a person ran anyway: the feed plan sensor says
        so from just before the press until MIX_FORCE_S after it. Both times are Home Assistant's, and
        the sensor is read afresh, so a word written just before the press is never missed."""
        until = _when((ha_get(f"sensor.crop_steering_{room.prefix}feed_plan")[1] or {}).get("mix_force_until"))
        at = _when(pressed)
        if until is None or at is None or until.tzinfo is None or at.tzinfo is None:
            return False
        return 0 < (until - at).total_seconds() <= MIX_FORCE_S

    def _fill_waits(self, room, now, wait):
        """Say once, in the log, that this room's refill waits for another room's fill."""
        if getattr(room, "_fill_wait_said", None) != wait:
            room._fill_wait_said = wait
            self._batch_note(room, now, f"reservoir refill waits: {wait}")

    def _refill_why(self, room):
        """Why an automatic refill starts, in words: the level and what the next round needs."""
        reading = room._res
        need = getattr(room, "_next_round_l", 0.0) or 0.0
        if self._draw_rate(room) and need:
            return (f"the reservoir reads {reading['pct']:.0f}%, and the next round of shots ({need:.1f} L) "
                    f"would take it under its {reading['min']:g}% minimum")
        return f"the reservoir reads {reading['pct']:.0f}%, under its {reading['min']:g}% minimum"

    def _batch_refusal(self, room, res, plan):
        """Why a batch cannot start now, or None."""
        if not res.get("fresh"):
            return "no fresh-water switch is mapped in Settings → Rooms & hardware"
        if not res.get("recirc"):
            return "no recirculation solenoid is mapped in Settings → Rooms & hardware"
        if not room.hw.get("pump"):
            return "the room has no pump mapped, and a batch mixes with it"
        if plan is None:
            return (
                f"its feed plan (sensor.crop_steering_{room.prefix}feed_plan) cannot be read: update the "
                "PHASE Control integration"
            )
        if plan.get("problem"):
            return str(plan["problem"]).rstrip(".")
        if not plan["doses"]:
            return "the feed plan doses nothing"
        missing = [dose["doser"] for dose in plan["doses"] if dose["doser"] not in res["dosers"]]
        if missing:
            return f"doser {missing[0]} has no switch mapped in Settings → Rooms & hardware"
        if not self._on(room.enable_flag, False):
            return f"the room's watering switch ({room.enable_flag}) is off"
        if not self._room_active(room):
            return "the room is switched off"
        if self._hardware_fault_block(room):
            return "a hardware fault is latched"
        if getattr(room, "_setup_pending", None):
            return "a setup change is waiting to be accepted"
        # Everything the batch switches, and the room's watering line, must read OFF: nothing else is
        # using the pump or the reservoir, and mixing cannot water a zone.
        used = [
            res["fresh"],
            res["recirc"],
            room.hw["pump"],
            room.hw.get("mainline"),
            *room.hw.get("valves", {}).values(),
            *(res["dosers"][dose["doser"]] for dose in plan["doses"]),
        ]
        for entity in dict.fromkeys(e for e in used if e):
            state = str(ha_get(entity)[0]).lower()
            if state != "off":
                return f"{entity} reads {'nothing' if state in ('none', '') else state}, not off"
        return None

    def _batch_start(self, room, now, res, plan, why):
        batch = room.batch
        batch.update(
            step="filling",
            started=now.isoformat(),
            index=0,
            on_at=None,
            plan=plan,
            dosed={},
            low_seen=0,
            armed=False,
            switches={
                "fresh": res["fresh"],
                "recirc": res["recirc"],
                "pump": room.hw["pump"],
                "dosers": {str(n): entity for n, entity in res["dosers"].items()},
            },
        )
        batch.update(start_pct=(getattr(room, "_res", None) or {}).get("pct"), **self._fill_times(plan))
        # before anything opens: a crash from here on stops it at the next start
        self._save_state(to_disk=True)
        batch.update(self._fill_times(plan))  # timed from here, as the disk can take a moment
        if not self._batch_switch(res["fresh"], "on"):
            return self._batch_stop(room, now, f"the fresh water ({res['fresh']}) did not switch on")
        self._batch_note(
            room, now, f"reservoir refill started, {plan.get('stage')} ({why}): fresh water for {plan['fill_s']:g} s"
        )

    @staticmethod
    def _fill_times(plan):
        """The fill runs in two halves: the fresh water alone, then the pump and the recirculation line
        with it once the level shows it is filling, and the doses go in during that half (_batch_step)."""
        on_at = datetime.now()
        return {
            "fill_end": (on_at + timedelta(seconds=plan["fill_s"])).isoformat(),
            "until": (on_at + timedelta(seconds=plan["fill_s"] / 2.0)).isoformat(),
        }

    def _batch_switch(self, entity, want):
        ha_call("switch", "turn_on" if want == "on" else "turn_off", entity_id=entity)
        return self._confirm_switches([entity], want)

    def _batch_interrupted(self, room):
        """Why a running batch must stop, or None: the room's watering switch or the room switched
        off, a hardware fault, or a switch the step keeps on no longer reading on. As Home Assistant
        shuts down it switches the room's pumps, valves and dosers off itself, and then nothing can be
        read: that pauses the batch (_batch_pause) and is no reason to stop it."""
        flag = str(ha_get(room.enable_flag)[0]).lower()
        if flag not in ON_STATES:
            if flag in UNREAD_STATES:
                if self._batch_pause(room):
                    return None
                return f"the room's watering switch ({room.enable_flag}) can't be read"
            return f"the room's watering switch ({room.enable_flag}) was switched off"
        if not self._room_active(room):
            return "the room was switched off"
        if room.hardware_fault:
            return "a hardware fault was latched"
        for entity in self._batch_needs(room):
            state = str(ha_get(entity)[0]).lower()
            if state != "on":
                if self._batch_pause(room):
                    return None
                return f"{entity} was switched off" if state == "off" else f"{entity} went offline"
        return None

    def _batch_needs(self, room):
        """What the batch's step keeps on: the fresh water until the fill's end, the recirculation
        line and the pump from half-way, and the doser while it doses."""
        batch = room.batch
        switches = batch.get("switches") or {}
        step = batch["step"]
        need = [switches.get("fresh")] if batch.get("fill_end") is not None else []
        if step != "filling":
            need += [switches.get("recirc"), switches.get("pump")]
        if step == "dosing":
            need.append(self._batch_doser(room))
        return [e for e in need if e]

    def _batch_pause(self, room, now=None):
        """When Home Assistant is going away (_ha_going_away), pause the room's batch until it is back
        (_batch_resume), and True; else False."""
        if not self._ha_going_away(room):
            return False
        self._batch_paused(room, now or datetime.now())
        return True

    def _batch_paused(self, room, now):
        """The room's running batch waits for Home Assistant, from the first time it is seen going; a
        later look keeps that time."""
        batch = room.batch
        if batch.get("step") == "idle" or batch.get("away"):
            return
        batch["away"] = now.isoformat()
        self._save_state()
        self._batch_note(room, now, "reservoir refill paused until Home Assistant is back")

    def _went_off_at(self, entity, since):
        """When `entity` went from ON to anything else after `since` (a local time), from Home
        Assistant's history, as a local time; None when history can't say: unreachable, not recorded,
        or never ON since then."""
        rows = ha_history(entity, since.astimezone())
        seen_on = False
        for state, changed in rows or ():
            if str(state).lower() == "on":
                seen_on = True
            elif seen_on:
                at = _aware(changed)
                return at.astimezone().replace(tzinfo=None) if at else None
        return None

    def _app_down_s(self, batch):
        """How long the controller app was stopped while this batch was paused: from when it stopped
        to when this process started (not to now, which may also include Home Assistant starting)."""
        stopped = _when(batch.get("app_stopped"))
        return max(0.0, (self._started - stopped).total_seconds()) if stopped else 0.0

    @staticmethod
    def _paused_by(batch):
        return "the controller app restarted" if batch.get("app_stopped") else "Home Assistant restarted"

    def _batch_resume(self, room, now):
        """Carry on a refill that Home Assistant going away paused (`away`), or stop it cleanly.

        As Home Assistant shuts down for a restart or an update the integration switches the room's
        pumps, valves and dosers off (a device with its own failsafe does the same when it loses Home
        Assistant), so what the step had on may read OFF now:
          * a dose was running: it was cut short, so the batch stops and says how much went in, up to
            when the doser went off (its history), or when Home Assistant was seen going;
          * otherwise each switch the step needs that reads OFF goes back on, the fresh water first and
            the recirculation line before the pump, and the fill's end and the step's end move on by
            as long as each was off, from its history. One whose history can't say moves on by
            nothing: the fill comes out short of its time, never over it.
        A switch that still can't be read RESUME_GRACE_S after Home Assistant is back stops the batch;
        so does the room's watering switched off meanwhile, or the room, or a hardware fault."""
        if self._ha_going_away(room):
            return  # still shutting down: the room's descriptor says so
        batch = room.batch
        switches = batch.get("switches") or {}
        step = batch["step"]
        away = _when(batch.get("away")) or now
        since = max(away, self._ha_back_at or away, self._started)
        cause = self._paused_by(batch)
        waiting = (now - since).total_seconds() < RESUME_GRACE_S
        flag = str(ha_get(room.enable_flag)[0]).lower()
        if flag in UNREAD_STATES:
            if waiting:
                return
            return self._batch_stop(
                room, now, f"the room's watering switch ({room.enable_flag}) can't be read since {cause}"
            )
        if flag not in ON_STATES:
            return self._batch_stop(room, now, f"the room's watering switch ({room.enable_flag}) was switched off")
        if not self._room_active(room):
            return self._batch_stop(room, now, "the room was switched off")
        if room.hardware_fault:
            return self._batch_stop(room, now, "a hardware fault was latched")
        need = self._batch_needs(room)
        reads = {e: str(ha_get(e)[0]).lower() for e in need}
        unread = [e for e, state in reads.items() if state not in ("on", "off")]
        if unread:
            if waiting:
                return
            return self._batch_stop(room, now, f"{', '.join(unread)} did not come back after {cause}")
        if step == "dosing":
            doser = self._batch_doser(room)
            dose = batch["plan"]["doses"][batch["index"]]
            off_at = None
            if reads.get(doser) == "off":
                on_at = _when(batch.get("on_at"))
                off_at = (self._went_off_at(doser, on_at) if on_at else None) or away
            return self._batch_stop(
                room, now,
                f"{cause} while doser {dose['doser']} was dosing, so its dose was cut short",
                dose_off_at=off_at,
            )
        moved = {}  # each switch that reads OFF: how long it was off, or None when history can't say
        for entity in need:
            if reads[entity] == "off":
                went = self._went_off_at(entity, away - timedelta(seconds=WENT_OFF_LOOKBACK_S))
                moved[entity] = max(0.0, (now - went).total_seconds()) if went else None
        fresh, recirc, pump = switches.get("fresh"), switches.get("recirc"), switches.get("pump")
        for entity in (e for e in (fresh, recirc, pump) if e in moved):
            if not self._batch_switch(entity, "on"):
                return self._batch_stop(room, now, f"{entity} did not switch back on after {cause}")
        fill_end, until = _when(batch.get("fill_end")), _when(batch.get("until"))
        if fill_end is not None and moved.get(fresh):
            fill_end += timedelta(seconds=moved[fresh])
            batch["fill_end"] = fill_end.isoformat()
        shift = moved.get(fresh if step == "filling" else pump)
        if until is not None and shift:
            until += timedelta(seconds=shift)
        if step == "mixing" and fill_end is not None and (until is None or fill_end > until):
            until = fill_end  # the mix runs at least until the fill's end, as it was planned
        if until is not None:
            batch["until"] = until.isoformat()
        batch.update(away=None, app_stopped=None)
        self._save_state()
        self._batch_note(room, now, self._resumed_words(switches, moved, cause))

    @staticmethod
    def _resumed_words(switches, moved, cause="Home Assistant restarted"):
        if not moved:
            return "reservoir refill carried on: nothing it had on went off while Home Assistant was away"
        names = {switches.get("fresh"): "the fresh water", switches.get("recirc"): "the recirculation",
                 switches.get("pump"): "the pump"}
        back = [names[e] for e in names if e in moved]
        words = f"reservoir refill carried on after {cause}: {_and_list(back)} back on"
        off = moved.get(switches.get("fresh"), 0.0)
        if switches.get("fresh") in moved:
            words += (f", the fill running {_span(timedelta(seconds=off))} longer for the time it was off" if off
                      else ", though when the fresh water went off can't be read, so the fill may come out short")
        return words

    def _batch_doser(self, room):
        batch = room.batch
        dose = batch["plan"]["doses"][batch["index"]]
        return ((batch.get("switches") or {}).get("dosers") or {}).get(str(dose["doser"]))

    def _batch_step(self, room, now, res):
        batch = room.batch
        plan, switches = batch.get("plan") or {}, batch.get("switches") or {}
        why = self._batch_interrupted(room)
        if batch.get("away"):
            return  # Home Assistant is shutting down: paused until it is back
        if why:
            return self._batch_stop(room, now, why)
        # The fresh water stops at the fill's end, whatever the step: the doses go in while it fills, and
        # one may be running still.
        fill_end = _when(batch.get("fill_end"))
        if fill_end is not None and datetime.now() >= fill_end:
            if not self._switch_off_confirmed([switches["fresh"]]):
                return self._batch_stop(room, now, f"the fresh water ({switches['fresh']}) did not switch off")
            batch["fill_end"] = None
            self._save_state()
        until = _when(batch["until"])
        if until is not None and datetime.now() < until:
            return
        step = batch["step"]
        if step == "filling":
            # Half-way: the level must show it is filling before the pump runs from it.
            start = batch.get("start_pct")
            level = (level_pct(self._level_now(res["distance"]), plan.get("full_mm", 0.0), plan.get("empty_mm", 0.0))
                     if res.get("distance") and start is not None else None)
            if start is not None and (level is None or level < start + FILL_RISE_PCT):
                return self._batch_stop(room, now, (start, level), did_not_fill=True)
            # the recirculation line first, then the pump: it never runs against a closed line
            if not (self._batch_switch(switches["recirc"], "on") and self._batch_switch(switches["pump"], "on")):
                return self._batch_stop(room, now, "the pump or the recirculation solenoid did not switch on")
            # The first dose one pause after the pump starts, so the line is running: the doses go in
            # while the fresh water still runs, and normally all are in before the fill's end.
            lead = plan.get("pause_s") or 0
            batch.update(step="filling_mixing", until=(datetime.now() + timedelta(seconds=lead)).isoformat())
            self._batch_note(room, now, "reservoir refill half-way"
                             + (f", filling ({start:.0f}% → {level:.0f}%)" if start is not None else "")
                             + ": pump and recirculation on, the doses next while it fills")
        elif step in ("filling_mixing", "settling"):  # settling: an older controller's step, saved part-way
            self._batch_dose(room, now, 0)
        elif step == "dosing":
            self._batch_dose_done(room, now)
        elif step == "pausing":
            self._batch_dose(room, now, batch["index"])
        elif step == "mixing":
            # The fresh water is off by now (above); one whose fill's end could not be read goes too.
            fresh = [switches["fresh"]] if batch.get("fill_end") is not None else []
            if not self._switch_off_confirmed([*fresh, switches["pump"], switches["recirc"]]):
                return self._batch_stop(room, now, "the pump or the recirculation solenoid did not switch off")
            return self._batch_finish(room, now, "done")
        self._save_state()

    def _batch_dose(self, room, now, index):
        """Switch on the dose at `index` (after the settle or a pause), or go on to mixing after the
        last. The doser is recorded before it is switched on."""
        batch = room.batch
        doses = batch["plan"]["doses"]
        while index < len(doses) and doses[index]["seconds"] <= 0:
            index += 1
        if index >= len(doses):
            # Recirculating until the fill's end, and at least its mix time after the last dose.
            end = datetime.now() + timedelta(seconds=batch["plan"]["mix_s"])
            fill_end = _when(batch.get("fill_end"))
            if fill_end is not None and fill_end > end:
                end = fill_end
            batch.update(step="mixing", index=index, on_at=None, until=end.isoformat())
            return
        on_at = datetime.now()
        batch.update(
            step="dosing",
            index=index,
            on_at=on_at.isoformat(),
            until=(on_at + timedelta(seconds=doses[index]["seconds"])).isoformat(),
        )
        self._save_state()
        doser = self._batch_doser(room)
        if not doser or not self._batch_switch(doser, "on"):
            return self._batch_stop(room, now, f"doser {doses[index]['doser']} ({doser}) did not switch on")

    def _batch_given(self, room, off_at):
        """What the dose in progress gave by `off_at`, in mL: the recipe's amount once it has run its
        planned time (the tenths of a second this controller takes to switch a doser are not counted
        as more), and its share of it when stopped before then."""
        batch = room.batch
        dose = batch["plan"]["doses"][batch["index"]]
        on_at = _when(batch["on_at"])
        ran = max(0.0, (off_at - on_at).total_seconds()) if on_at else 0.0
        given = dose["ml"] * min(ran, dose["seconds"]) / dose["seconds"] if dose["seconds"] > 0 else 0.0
        batch["dosed"][str(dose["doser"])] = round(given, 1)

    @staticmethod
    def _batch_doses(batch):
        """The batch's doses in the order they go in: each doser, its nutrient, the recipe's mL and
        what it gave (None before its turn)."""
        return [
            {"doser": d["doser"], "label": d.get("label") or "", "ml": d["ml"],
             "given": batch["dosed"].get(str(d["doser"]))}
            for d in (batch.get("plan") or {}).get("doses") or []
            if d.get("seconds", 0) > 0
        ]

    def _batch_dose_done(self, room, now):
        batch = room.batch
        off_at = datetime.now()
        confirmed = self._switch_off_confirmed([self._batch_doser(room)])
        self._batch_given(room, off_at)
        if not confirmed:
            dose = batch["plan"]["doses"][batch["index"]]
            return self._batch_stop(room, now, f"doser {dose['doser']} ({self._batch_doser(room)}) did not switch off")
        following = batch["index"] + 1
        if following < len(batch["plan"]["doses"]) and batch["plan"]["pause_s"] > 0:
            pause = batch["plan"]["pause_s"]
            batch.update(step="pausing", index=following, on_at=None, until=(datetime.now() + timedelta(seconds=pause)).isoformat())
        else:
            self._batch_dose(room, now, following)

    def _batch_stop(self, room, now, why, *, did_not_fill=False, every_switch=False, dose_off_at=None):
        """End a batch before it finished: switch off what it had on (a doser and the fresh water
        first, the pump before its line), record it, and say so. `why` is the level read after the
        fill when it did not fill. A switch that will not read OFF latches the hardware hold.
        `dose_off_at`: when the dose in progress stopped, when that was before now.

        While Home Assistant isn't answering nothing can be switched off or read back, so the batch
        pauses instead, and is judged again once Home Assistant is back (_batch_resume)."""
        batch = room.batch
        if not every_switch and not ha_running():
            return self._batch_paused(room, now)
        step, switches = batch["step"], batch.get("switches") or {}
        # The fresh water runs until the fill's end, whatever the step (the doses go in while it fills).
        fresh = [switches.get("fresh")] if batch.get("fill_end") is not None else []
        if every_switch:
            off = [*(switches.get("dosers") or {}).values(), switches.get("fresh"), switches.get("pump"), switches.get("recirc")]
        elif step == "filling":
            off = [switches.get("fresh")]
        elif step == "dosing":
            off = [self._batch_doser(room), *fresh, switches.get("pump"), switches.get("recirc")]
        else:
            off = [*fresh, switches.get("pump"), switches.get("recirc")]
        off = [e for e in dict.fromkeys(off) if e]
        off_at = datetime.now()
        failures = self._switch_off_failures(off) if off else []
        if failures and not every_switch and not ha_running():  # Home Assistant went away as it stopped
            return self._batch_paused(room, now)
        confirmed = not failures
        if step == "dosing" and not every_switch:
            self._batch_given(room, min(dose_off_at, off_at) if dose_off_at else off_at)
        stage = (batch.get("plan") or {}).get("stage") or "no stage"
        where = {"filling": "filling", "filling_mixing": "filling", "settling": "starting to mix",
                 "dosing": "dosing", "pausing": "dosing", "mixing": "mixing"}.get(step, step)
        given = ", ".join(
            f"{d['label'] or 'doser ' + str(d['doser'])} {d['given']:g} mL"
            for d in self._batch_doses(batch) if d["given"] is not None
        ) or "nothing"
        # Said before the hardware hold below is latched. A switch is said to be off only once it reads
        # back OFF (confirmed), and otherwise the hold (CS-301) names the one that does not.
        if did_not_fill:
            start, level = why
            self._batch_finish(room, now, "stopped: the reservoir did not fill")
            self._alert(
                f"batch_{room.slug}",
                "CS-702",
                "the reservoir did not fill",
                "The fresh water ran for half its fill time, but the reservoir reads "
                + ("nothing" if level is None else f"{level:.0f}%")
                + f" (it started at {start:.0f}%). It is not filling. "
                + ("The fresh water was switched off and the pump never started" if confirmed else
                   "The controller switched the fresh water off, but could not confirm it reads off, so "
                   "it may still be running (the hardware hold, CS-301, names it). The pump never started")
                + f", so nothing was mixed or dosed (refill {stage}). Watering "
                "stays held while the reservoir is under its minimum. Check the water supply, the "
                "fresh-water solenoid and the level sensor, then run a test refill (Settings → Rooms & "
                "hardware).",
                room=room,
            )
        else:
            self._batch_finish(room, now, f"stopped: {why}")
            self._alert(
                f"batch_{room.slug}",
                "CS-701",
                "nutrient batch stopped part-way",
                f"The nutrient batch ({stage}) stopped part-way while {where}, because {why}. "
                + ("Everything it had switched on was switched off." if confirmed else
                   "The controller switched off everything it had on, but could not confirm every switch "
                   "reads off, so one may still be running (the hardware hold, CS-301, names it).")
                + f" Given so far: {given}. Check how full the reservoir is and which nutrients went "
                "in. Dose what is missing by hand, or empty and refill it and mix a new batch.",
                room=room,
            )
        if not confirmed:
            self._latch_hardware_fault(
                room, f"a nutrient batch switch did not read OFF ({', '.join(off)})", failures
            )

    def _batch_finish(self, room, now, result):
        batch = room.batch
        plan = batch.get("plan") or {}
        batch["last"] = {"at": now.isoformat(), "result": result, "stage": plan.get("stage"),
                         "dosed": dict(batch["dosed"]), "doses": self._batch_doses(batch)}
        learned = self._learn_litres(room, plan) if result == "done" else None
        batch.update(step="idle", until=None, on_at=None, index=0, start_pct=None, fill_end=None, away=None,
                     app_stopped=None)
        self._save_state()
        self._batch_note(room, now, f"reservoir refill {plan.get('stage')} {result}" + (f"; {learned}" if learned else ""))

    def _learn_litres(self, room, plan):
        """What 1% of the reservoir holds, from a refill that went all the way: its fill's litres over
        how far the level rose. Averaged with what earlier refills showed. Returns what was learned,
        in words, or None (no level, or too small a rise to go by)."""
        batch, res = room.batch, room.hw.get("reservoir") or {}
        start = batch.get("start_pct")
        end = (level_pct(self._level_now(res["distance"]), plan.get("full_mm", 0.0), plan.get("empty_mm", 0.0))
               if res.get("distance") else None)
        if start is None or end is None or end - start < LEARN_RISE_PCT or not plan.get("batch_l"):
            return None
        sample = plan["batch_l"] / (end - start)
        old = batch.get("litres_per_pct")
        batch["litres_per_pct"] = round(sample if not old else 0.7 * old + 0.3 * sample, 3)
        return (f"its {plan['batch_l']:g} L raised it from {start:.0f}% to {end:.0f}%: about "
                f"{batch['litres_per_pct']:.2f} L per 1%")

    def _batch_note(self, room, now, text):
        tag = "" if room.prefix == "" else f"{room.slug} "
        self._activity.insert(0, f"{now.strftime('%H:%M')} {tag}{text}"[:120])
        self._say(room, None, text)

    def _batch_publish(self, room, now, res):
        """sensor.crop_steering_<prefix>batch_status: the step (idle while none runs) and what the
        dashboard shows of it."""
        batch = room.batch
        running = batch["step"] != "idle"
        reading = getattr(room, "_res", None) or {}
        plan = (batch.get("plan") if running else reading.get("plan")) or {}
        dose = plan["doses"][batch["index"]] if running and batch["step"] == "dosing" else None
        ha_set_changed(
            f"sensor.crop_steering_{room.prefix}batch_status",
            batch["step"],
            {
                "friendly_name": "Nutrient batch",
                "engine": "crop-steering-controller",
                "stage": plan.get("stage"),
                "until": _shown(batch["until"]),
                # when the fresh water stops (None once it has): the doses go in while it fills
                "fill_until": _shown(batch.get("fill_end")) if running else None,
                "doser": dose["doser"] if dose else None,
                "nutrient": dose["label"] if dose else None,
                "doses": [{**d, "dosed": batch["dosed"].get(str(d["doser"]))} for d in plan.get("doses") or []],
                "level_mm": reading.get("mm"),
                "level_pct": None if reading.get("pct") is None else round(reading["pct"], 1),
                "full_mm": plan.get("full_mm"),
                "empty_mm": plan.get("empty_mm"),
                "min_pct": plan.get("min_pct"),
                "litres_per_pct": batch.get("litres_per_pct"),
                # how far this room's shots usually take its level down, points a litre of shots (None
                # until learned), and the leak hold (CS-709), while watering waits on it
                "usual_draw": self._usual_draw(batch),
                "leak_hold": batch.get("leak_hold"),
                # the leak check's warning about one shot while it stands and holds nothing, "leaky"
                # (CS-708) or "dry" (CS-710), which Clear warning ends (_draw_clear), else None
                "leak_warning": self._leak_warning(batch),
                # will the room's next round of shots take it under its minimum (None: can't tell)
                "due": self._refill_due(room) if not running else None,
                "next_round_l": round(getattr(room, "_next_round_l", 0.0) or 0.0, 2),
                "auto": self._on(f"switch.crop_steering_{room.prefix}auto_batches", False),
                "armed": batch["armed"],
                "last": {**batch["last"], "at": _shown(batch["last"].get("at"))} if batch["last"] else None,
                "blocked": None if running else self._batch_refusal(room, res, plan or None) or self._fill_wait(room),
                # watering waits for the reservoir with nothing to refill it by itself (CS-704)
                "watering_held": None if running else self._watering_held(room),
                "updated": _shown(now),
            },
        )

    def _batch_watch(self, room, now):
        """Between passes, while this room's batch fills or doses: stop it at once when it must stop.
        Its steps still move on in the passes (_sleep_for wakes the loop when one is due). Any running
        batch is also watched for Home Assistant going away, which pauses it (_ha_answers): a restart
        between two passes must not read as its switches being switched off."""
        if room.batch.get("step") == "idle" or not self._ha_answers(now) or room.batch.get("away"):
            return
        if not batch_timed(room.batch):
            return
        why = self._batch_interrupted(room)
        if room.batch.get("away"):
            return  # Home Assistant is shutting down: paused, not stopped
        if why:
            self._batch_stop(room, now, why)
            if room.hw.get("reservoir") is not None:
                self._batch_publish(room, now, room.hw["reservoir"])

    def _wait_for_next_pass(self):
        """Sleep until the next pass (_sleep_for). While a batch runs, wake every BATCH_WATCH_S to
        watch it (_batch_watch)."""
        deadline = time.monotonic() + self._sleep_for(datetime.now())
        while True:
            left = deadline - time.monotonic()
            if left <= 0:
                return
            running = [room for room in self.rooms if room.batch.get("step") != "idle"]
            time.sleep(min(left, BATCH_WATCH_S) if running else left)
            for room in running:
                try:
                    self._batch_watch(room, datetime.now())
                except Exception as e:
                    self._say(room, None, f"batch error: {e}")

    def _sleep_for(self, now):
        """Until the next pass: the loop's own interval, or sooner when a batch step is due or its fill
        ends, so the fresh water or a doser is switched off on time. While Home Assistant is away, every
        HA_AWAY_POLL_S: soon enough to carry a paused refill on, and no faster, as nothing can be done."""
        if self._ha_away_since is not None:
            return min(self.loop_seconds, HA_AWAY_POLL_S)
        wait = self.loop_seconds
        for room in self.rooms:
            if room.batch.get("step") == "idle":
                continue
            for key in ("until", "fill_end"):
                at = _when(room.batch.get(key))
                if at is not None:
                    wait = min(wait, max(0.2, (at - now).total_seconds()))
        return wait

    # ---------- room status (On / Off) ----------
    def _room_active(self, room):
        """OFF = nothing growing: no irrigation and no alerts for this room. A switch that has never
        been seen (an integration older than this add-on) means ON, so behaviour never changes
        silently. One that has been seen and cannot be read right now (Home Assistant restarting)
        keeps its last value: an idle room is not woken, reset and re-alerted by every restart."""
        v, _, _ = ha_get(f"switch.crop_steering_{room.prefix}room_active")
        if str(v).lower() in ("on", "off"):
            room._room_active_known = str(v).lower() == "on"
        elif not hasattr(room, "_room_active_known"):
            saved = (getattr(self, "_saved_room_blocks", {}).get(room.slug) or {}).get("_room_active")
            room._room_active_known = True if saved is None else bool(saved)
        return room._room_active_known

    def _room_switched_off(self, room):
        """Stand the room down. Its standing alerts are about a room that is now deliberately idle. They
        go from the phones too, and so do the night's rescue and safety shots (_end_safety_shots)."""
        self._say(room, None, "room switched off: irrigation and alerts stand down")
        for zone in room.zones:
            self._end_safety_shots(room, zone)
        for key in [k for k in self._alerted if f"_{room.slug}_" in k or k.endswith(f"_{room.slug}")]:
            ha_call("persistent_notification", "dismiss", notification_id=f"f2_{key}")
            del self._alerted[key]
            self._phone_clear(key, room)

    # A room switched back on within this many hours of being seen going off carries on where it was.
    ROOM_RESUME_H = 24

    def _room_switched_on(self, room):
        """Switched back on within ROOM_RESUME_H of being seen going off, a room carries on where it
        was: its phases, today's counters and what it has learned. Turning a room off and on to clear a
        fault must not restart its day: on 25 Sep 2026 three zones in P2 went back to a P1 ramp at
        20:53, an hour before lights-off. A room off for longer, or since before the controller last
        started, is a new crop: yesterday's phase, counters and learned ceiling belong to the last one,
        so it starts a fresh run, and its grow-day begins at once when the lights are on, else at
        lights-on. Water history is a record, so it always stays."""
        off_since, room._off_since = getattr(room, "_off_since", None), None
        now = datetime.now()
        if off_since is not None and timedelta(0) <= now - off_since < timedelta(hours=self.ROOM_RESUME_H):
            minutes = (now - off_since).total_seconds() / 60.0
            self._say(room, None, f"room switched on after {minutes:.0f} min off: carrying on where it was")
            self._save_state()
            return
        self._say(room, None, "room switched on: starting a fresh run")
        for zone in room.zones:
            old = room.state[zone]
            room.state[zone] = {
                **self._fresh_zone(),
                "phase": "P3",
                "last_shot": datetime.now(),  # the blind-probe schedule counts from switch-on, not from "never"
                "last_shot_is_anchor": True,  # ...but it is not an irrigation, and is never shown as one
                "water_history": old.get("water_history"),
                "water_history_legacy_excluded_l": old.get("water_history_legacy_excluded_l", 0.0),
            }
        room._vmax, room._vmax_wetup = {}, {}
        self._save_state()

    # A shot holds the loop, which is synchronous, and a batch of them can hold it past every "not
    # reporting" limit: at the 25 Sep 2026 lights-on, three floor shots in a row kept every room
    # quiet for 8.2 minutes while the controller was busy watering. _wait_shot repeats what each
    # room last reported meanwhile.
    KEEP_ALIVE_S = 60
    # ...at most this many repeats in one round of _wait_shot's checks. A 24-zone room has 25
    # reports, each allowed a second to connect and a second to read: a stalled Home Assistant could
    # hold one round for 50 s, the kill switch unread and the valve open.
    KEEP_ALIVE_WRITES = 2

    @staticmethod
    def _ec_cards(room):
        """The room's zones whose CS-104 card this process put up and hasn't taken down, and those whose
        EC it has read since it started: (up, read)."""
        if getattr(room, "_ec_up", None) is None:
            room._ec_up, room._ec_read = set(), set()
        return room._ec_up, room._ec_read

    def _ec_unmapped(self, room, zone):
        """No EC probe is mapped to the zone: the integration's EC sensor for it lists none (`mapped`).
        False when it says nothing of it: an integration from before `mapped`, or an EC sensor the
        app's `zones` option names, so a missing reading there is still said (CS-104)."""
        attrs = ha_get(self._fused_id(room.prefix, "ec", zone, room.zones[zone].get("ec")))[1] or {}
        mapped = attrs.get("mapped") if isinstance(attrs, dict) else None
        return isinstance(mapped, list) and not mapped

    def _ec_reads_again(self, room, zone):
        """The zone's EC reads again: its CS-104 card goes, and so, at its first reading after a start,
        does one raised before it (a notification stays in Home Assistant until it is dismissed). The
        card's 30-minute window stays (_alerted), so an EC that comes and goes is said no more often than
        it was while its card stayed up."""
        up, read = self._ec_cards(room)
        if zone not in up and zone in read:
            return
        up.discard(zone)
        read.add(zone)
        ha_call("persistent_notification", "dismiss", notification_id=f"f2_ec_unknown_{room.slug}_z{zone}")
        self._phone_clear(f"ec_unknown_{room.slug}_z{zone}", room)

    def _keep_old_heartbeat(self, asked):
        """Whether this system goes on getting the heartbeat under its old name (OLD_HEARTBEAT) as well.

        Cards copied onto somebody's own dashboard up to 2.1.0 read it there, and so may their
        automations, and nothing here can change those. So a system that has had the old name keeps a
        small copy of it, until `old_heartbeat_name` is switched off in the app's Configuration. A new
        system never has it. A mark beside state.json says which this is, as the app's own state is there
        from its second start on, whichever it was."""
        if isinstance(asked, bool):
            return asked
        mark = os.path.join(os.path.dirname(self._state_path), "heartbeat_name")
        try:
            with open(mark) as fh:
                return fh.read().strip() == "both"
        except OSError:
            pass
        both = os.path.exists(self._state_path)
        try:
            with open(mark, "w") as fh:
                fh.write("both" if both else "new")
        except OSError as e:
            log(f"whether to keep the heartbeat's old name could not be saved: {e}")
        return both

    def _post_heartbeat(self, room, state, attributes, **kw):
        """Post the room's heartbeat, and under its old name what still reads that needs: everything,
        for an integration from before the new one (its room descriptor doesn't name it), and only that
        the controller is there, for a copied card (_keep_old_heartbeat)."""
        new, old = (f"sensor.crop_steering_{room.prefix}{name}" for name in (HEARTBEAT, OLD_HEARTBEAT))
        ha_set(new, state, attributes, **kw)
        known = getattr(room, "_beat_known", None)  # None: no descriptor read yet
        kept = getattr(self, "_old_beat", False)
        if known is False or (known is None and kept):
            ha_set(old, state, attributes, **kw)
        elif kept:
            ha_set(old, state, {"last_beat": attributes["last_beat"], "renamed_to": new}, **kw)
        elif known and not getattr(room, "_old_beat_gone", False):
            room._old_beat_gone = True  # once: nothing posts it from here on
            ha_remove(old)

    def _heartbeat(self, room, now, hardware_fault, room_active=True, timeout=None):
        room._beat, room._beat_at = (hardware_fault, room_active), time.monotonic()
        self._post_heartbeat(
            room,
            "healthy",
            {
                "engine": "crop-steering-controller",
                # which controller is actually RUNNING, for the dashboard's sidebar
                "controller_version": CONTROLLER_VERSION,
                "last_beat": now.isoformat(),
                # the kill switch this room ACTUALLY uses — the integration's health
                # check reads this so a custom enable_flag isn't flagged as "missing"
                "enable_flag": room.enable_flag,
                "hardware_fault": hardware_fault,
                "strategy_snapshot_version": 1,
                "setup_lifecycle_version": 1,
                "strategy_required": getattr(room, "strategy_required", False),
                "strategy_error": (getattr(room, "strategy_snapshot", None) or {}).get("error"),
                "setup_revision": getattr(room, "setup_revision", 0),
                "setup_active": getattr(room, "setup_active", True),
                "setup_pending": getattr(room, "_setup_pending", None),
                "room_active": room_active,
                # how long a zone's EC may stay the same and still count (EC_STILL_KEEP_MIN): the
                # dashboard shows it as current that long; moisture keeps its 20 minutes
                "max_ec_age_s": EC_STILL_KEEP_MIN * 60,
            },
            **({"timeout": timeout} if timeout else {}),
        )

    def _keep_alive(self, remaining):
        """While a shot holds the loop, repeat each part of a room's last report once it is a minute
        old: its heartbeat with a fresh time, and its zones' status labels as they were. A round
        repeats at most KEEP_ALIVE_WRITES of them, heartbeats first, then the oldest labels, so the
        shot reads its kill switch again within about one of its 2 s rounds however many zones there
        are; the rest follow in the next rounds. The writes are optional, so they are kept short and
        fit in the time the shot has left with a second to spare. requests applies a timeout to the
        connect and to the read separately, so each write gets half its share; as with the shot's
        reads, a slow network can still overshoot."""
        timeout = min(0.5, (remaining - 1) / (2 * self.KEEP_ALIVE_WRITES))
        if timeout < 0.25:
            return
        now = time.monotonic()
        beats = [
            (room._beat_at, room, None)
            for room in self.rooms
            if room._beat is not None and now - room._beat_at >= self.KEEP_ALIVE_S
        ]
        labels = [
            (room._status_at[zone], room, zone)
            for room in self.rooms
            # a zone the room no longer has (its zone count changed in place) is not brought back
            for zone in room.zones
            if zone in room._statuses and now - room._status_at[zone] >= self.KEEP_ALIVE_S
        ]
        due = sorted(beats, key=lambda d: d[0]) + sorted(labels, key=lambda d: d[0])
        for _at, room, zone in due[: self.KEEP_ALIVE_WRITES]:
            if zone is None:
                self._heartbeat(room, datetime.now(), *room._beat, timeout=timeout)
            else:
                self._publish_zone_status(room, zone, *room._statuses[zone], timeout=timeout)

    def _report_before_acting(self, room, decisions, snaps, now):
        """What _keep_alive repeats is a room's last report, and a room has none that holds when
        this process has not reported it yet, or when its last report said "Room off" and it has
        just been switched on. Before this pass's shots, report it afresh: the heartbeat, and the
        label of each zone that is not watered this pass, as the pass will give it. A zone that is
        to be watered gets no label here (whether its shot is blocked is known only as its turn
        comes), so a stale "Room off" is never repeated for it while it waters."""
        room._statuses, room._status_at = {}, {}
        snapshot = getattr(room, "strategy_snapshot", None)
        # A hardware fault holds every zone of the room, wanting water or not: none reads "Optimal".
        held = self._hardware_fault_short(room)
        group = self._valve_group(room)
        for zone, (fire, _size, reason) in decisions.items():
            # A one-valve room reads as one: its first zone's snapshot is all its zones' readings.
            reads = group[0] if group and zone in group else zone
            if not fire:
                self._publish_zone_status(
                    room, zone,
                    self._status_label(room, room.state[zone]["phase"], False,
                                       held or strategy_block(snapshot, zone),
                                       not held and reads not in snaps, reason),
                    reason,
                )
        self._heartbeat(room, now, self._hardware_fault_block(room))

    @staticmethod
    def _status_label(room, phase, fire, blocked, blind, reason):
        """The zone's label (zone_status_label), with a zone that has no moisture reading said the
        way it is watered meanwhile: another zone's shots, a timer, or nothing yet in its first
        BLIND_GRACE_MIN minutes. The dashboard reads the same from the reason (controller-health.ts)."""
        if not blind:
            return zone_status_label(phase, fire, blocked, False, reason)
        kind, copies = getattr(reason, "kind", None), getattr(reason, "copies", None)
        if kind in ("blind_copy", "blind_copy_rescue") and copies:
            name = (getattr(room, "zone_names", None) or {}).get(copies) or f"Zone {copies}"
            return f"No moisture reading, watered with {name}'s shots"
        if "blind irrigation budget" in str(reason or ""):
            return "No moisture reading, daily water limit reached"
        if kind == "blind_fallback":
            return "No moisture reading, watered on a timer"
        if kind == "blind_wait":
            return f"No moisture reading, waiting {BLIND_GRACE_MIN} minutes"
        return zone_status_label(phase, fire, blocked, True, reason)

    @staticmethod
    def _publish_zone_status(room, zone, label, reason, timeout=None):
        """The zone's status label, for the integration's zone_N_status to show. The controller writes
        only this _app entity: zone_N_status belongs to the integration, and two writers made it flip
        between two vocabularies about twice a minute."""
        room._statuses[zone], room._status_at[zone] = (label, reason), time.monotonic()
        ha_set(
            f"sensor.crop_steering_{room.prefix}zone_{zone}_status_app",
            label,
            {"reason": reason, "friendly_name": f"Zone {zone} status (controller)", "engine": "crop-steering-controller"},
            **({"timeout": timeout} if timeout else {}),
        )

    @staticmethod
    def _publish_waiting_for(room, zone, snap, p, now, timer=None, peak=None):
        """What would move the zone next (crop_steering_engine.waiting_for), for the dashboard's zone
        card and grow-day line, and how pore EC sizes its shots now (ec_sizing), for the shot sizes on
        Today. No snapshot (no probe, or the room is off): an empty list and no sizing, so an old one
        never lingers, unless the zone is watered on a timer for want of a reading (`timer`: the
        minutes to its next timer shot, and to each after it): then that shot, in the zone's phase.
        A wait's clock time is `at` plus its in_min. A condition one zone of a one-valve room goes by
        carries that zone's name, and `peak` is the zone's own highest reading of the day, its P3
        dryback's peak (the dashboard's Overnight dryback card says the line it holds tonight)."""
        if snap is not None:
            conditions = waiting_for(snap, p)
        elif timer is not None:
            conditions = [{"rule": "blind_timer", "shot": True, "to": None,
                           "in_min": round(max(0.0, timer[0]), 1), "every_min": timer[1]}]
        else:
            conditions = []
        names = getattr(room, "zone_names", {}) or {}
        waits = getattr(room, "_hold_wait", None) or {}
        for item in conditions:
            if item.get("zone") is not None:
                item["zone_name"] = names.get(item["zone"]) or f"Zone {item['zone']}"
            wait = waits.get(item.get("zone", zone)) if item.get("unshown") else None
            if wait is not None:  # the hold shot its probe has yet to show: when, and from what reading
                item["unshown_at"] = wait["at"].astimezone().isoformat(timespec="seconds")
                item["unshown_from"] = round(wait["start"], 1)
                # When the next may go in anyway, the probe or not (_hold_watch).
                until = wait["at"] + timedelta(minutes=HOLD_WAIT_MAX_MIN)
                item["unshown_until"] = until.astimezone().isoformat(timespec="seconds")
        # Kept for the vitals notification's "Next:" lines (_maybe_notify).
        if getattr(room, "_waiting", None) is None:
            room._waiting = {}
        room._waiting[zone] = (conditions, now)
        ha_set(
            f"sensor.crop_steering_{room.prefix}zone_{zone}_waiting_for_app",
            snap.phase if snap is not None else room.state[zone]["phase"] if timer is not None else "none",
            {
                "conditions": conditions,
                "ec_sizing": ec_sizing(snap, p) if snap is not None and p is not None else None,
                "peak": round(peak, 1) if peak else None,
                "at": now.astimezone().isoformat(timespec="seconds"),
                "friendly_name": f"Zone {zone} waiting for (controller)",
                "engine": "crop-steering-controller",
            },
        )

    @staticmethod
    def _no_reading_words(room, zone, d):
        """A zone without a moisture reading that is neither watered nor held this pass, for the room's
        decision: how it is watered meanwhile, with another zone's shots or on a timer, and when."""
        if getattr(d["reason"], "kind", None) in ("blind_copy", "blind_copy_rescue"):
            return f"no moisture reading: watered with {d['reason'].split()[1]}'s shots"
        conditions, at = (getattr(room, "_waiting", None) or {}).get(zone, ([], None))
        timer = next((c for c in conditions if c.get("rule") == "blind_timer"), None)
        if timer is None or at is None:
            return "no moisture reading"
        return (f"no moisture reading: watered on a timer, the next shot at "
                f"{(at + timedelta(minutes=timer['in_min'])):%H:%M}, then one every {_num(timer['every_min'])} min")

    def _publish_room_off(self, room, now):
        """An OFF room still reports in, so the dashboard shows why it is idle and the integration
        never mistakes a deliberately idle room for a dead engine."""
        px = room.prefix
        try:
            for zone in room.zones:
                self._publish_zone_status(room, zone, "Room off", "Room off (nothing growing)")
                self._publish_waiting_for(room, zone, None, None, now)
                if room.state.get(zone, {}).get("last_shot_is_anchor"):
                    # a room switched on and off again without watering: take back the false
                    # "last irrigation" an earlier controller published for it
                    ha_set(f"sensor.crop_steering_{px}zone_{zone}_last_irrigation_app", "unknown",
                           {"device_class": "timestamp"})
            ha_set_changed(f"sensor.crop_steering_{px}app_status", "room_off",
                           {"engine": "crop-steering-controller", "updated": now.isoformat()})
            ha_set(f"sensor.crop_steering_{px}current_decision", "Room off - nothing growing",
                   {"fired": [], "blocked": [], "blind": []})
            self._heartbeat(room, now, self._hardware_fault_block(room), room_active=False)
        except Exception as e:
            log("publish failed", room.slug, e)

    # ---------- gates ----------
    def _blocked(self, room, zone, reason=None):
        if getattr(room, "_setup_pending", None):
            return room._setup_pending
        if getattr(room, "setup_active", True) is False:
            return "Room archived in integration setup"
        if not self._room_active(room):
            return "Room off (nothing growing)"
        mixing = self._batch_hold(room)
        if mixing:
            return mixing
        planned_hold = strategy_block(getattr(room, "strategy_snapshot", None), zone)
        if planned_hold:
            if getattr(reason, "kind", None) not in PLAN_HOLD_EXEMPT:
                return planned_hold
            self._say(room, zone, f"{planned_hold}, but a {log_words.shot(reason)[0]} still runs")
        fault = self._hardware_fault_block(room)
        if fault:
            return fault
        hw = room.hw
        if not hw["valves"].get(zone):
            return (
                "no hardware mapped. Set this zone's valve (and the pump and main line, if the room "
                "has them) in Settings → Rooms & hardware, or the app's `hardware` option"
            )
        plumbing = plumbing_hold(hw, room.zones)
        if plumbing:
            self._alert(
                f"plumbing_{room.slug}",
                "CS-202",
                "plumbing and switches disagree, not watering",
                "The plumbing this room was set up with and the switches mapped to it don't "
                "match, so nothing in this room is watered until they do. The detail below says "
                "what to change, in Settings → Rooms & hardware."
                f"\n\nDetail: {plumbing}.",
                room=room,
            )
            return plumbing
        # The room's watering switch, in the dashboard's words: off is Watching only (before 1.3.1 this
        # said "room off (kill switch)", which read like Room off). Unreadable is treated as off.
        flag, _, _ = ha_get(room.enable_flag)
        if flag in (None, "unknown", "unavailable", ""):
            return "watering switch unavailable"
        if str(flag).lower() not in ON_STATES:
            return "watering off (Watching only)"
        loading = self._settings_loading(room)
        if loading:
            return loading
        if not self._on(f"switch.crop_steering_{room.prefix}zone_{zone}_enabled", True):
            return "zone disabled"
        if self._on(
            f"switch.crop_steering_{room.prefix}zone_{zone}_manual_override", False
        ):
            return "manual override"
        for mate in self._valve_mates(room, zone):  # one valve: a zone paused holds them all
            if mate == zone:
                continue
            if not self._on(f"switch.crop_steering_{room.prefix}zone_{mate}_enabled", True):
                return f"{self._zone_title(room, mate)} paused (one valve waters every zone)"
            if self._on(f"switch.crop_steering_{room.prefix}zone_{mate}_manual_override", False):
                return f"{self._zone_title(room, mate)} on manual override (one valve waters every zone)"
        # External operator holds (tank dosing / manual fill / flush) are configurable
        # (self.hold_entities, empty by default) — an install without them never holds here.
        for f in self.hold_entities:
            if self._on(f, False):
                return f"external hold ({f.split('.')[-1]})"
        # Left on, the recirculation solenoid takes every shot back into the reservoir. It is not
        # switched off here: people circulate the tank by hand on purpose. The notification goes once
        # it reads off (_batch_tick).
        recirc = self._recirc_on(room)
        if recirc:
            self._alert(
                f"recirc_{room.slug}",
                "CS-707",
                "watering held, recirculation on",
                f"The reservoir's recirculation solenoid ({recirc}) is on, so a shot would only pump the "
                "water back into the reservoir. No zone in this room is watered while it is on. The "
                "controller leaves it on, in case it is on for a reason, such as circulating the tank "
                "by hand. Switch it off when you're done, and watering goes on by itself.",
                room=room,
            )
            return RECIRC_HOLD
        # Last, once nothing else holds the zone: a switch that reads neither on nor off (its device
        # offline, Home Assistant still starting) accepts a command without switching and cannot be read
        # back after the shot. On 25 Sep 2026 a shot opened onto an offline pump, could not be confirmed
        # closed, and latched a hold that stopped the room for 7 hours. Nothing is opened until the
        # whole feed path reads again, and nothing latches.
        offline = [e for e in (hw.get("pump"), hw.get("mainline"), hw["valves"].get(zone))
                   if e and str(ha_get(e)[0]).lower() not in ("on", "off")]
        if offline:
            return f"{', '.join(offline)} offline (reads neither on nor off)"
        return None

    # ---------- alerts / notify ----------
    @staticmethod
    def _zone_names(attrs):
        """The names the operator gave the zones ({2: "Bench B"}), from the room's descriptor. A zone
        still called "Zone N", or a descriptor without names, has none."""
        names = (attrs or {}).get("zone_names")
        found = {}
        for key, name in (names.items() if isinstance(names, dict) else ()):
            try:
                zone = int(key)
            except (TypeError, ValueError):
                continue
            if isinstance(name, str) and name.strip() and name.strip() != f"Zone {zone}":
                found[zone] = name.strip()[:40]
        return found

    @staticmethod
    def _room_name(attrs):
        """The name the operator gave the room, from its descriptor. "" when it has none: an older
        integration publishes none, and the wizard's own default is not a name anyone chose."""
        name = (attrs or {}).get("room_name")
        if not isinstance(name, str):
            return ""
        name = name.strip()[:40]
        return "" if name.lower() in DEFAULT_ROOM_NAMES else name

    def _where(self, room, zone=None):
        """Where a notification is about, the way the operator named it: "Room A · Bench B (Z2)". An
        install with one unnamed room says nothing about the room; the internal "default" is
        never shown unless two rooms would otherwise read the same."""
        name = getattr(room, "room_name", "")
        if not name and len(self.rooms) > 1:
            name = room.slug
        if zone is None:
            return name
        return " · ".join(p for p in (name, self._zone_title(room, zone)) if p)

    def _say(self, room, zone, text):
        """One line of the log about a room, or one of its zones, named as the operator named them."""
        where = self._where(room, zone)
        log(f"{where} · {text}" if where else text)

    @staticmethod
    def _readings(room, zone, snap):
        """A zone's readings in the log, and its water today: "VWC 61.2% · EC 2.9 · 5.3 L today"."""
        vwc = "no probe reading" if snap is None else f"VWC {snap.vwc:.1f}%"
        ec = "" if snap is None else " · no EC reading" if snap.ec is None else f" · EC {snap.ec:.1f}"
        water = float(room.state.get(zone, {}).get("daily_vol") or 0.0)
        return f"{vwc}{ec} · {water:.1f} L today"

    @staticmethod
    def _log_names(room):
        """Each zone's name for the log, by number: the operator's, else "Zone N"."""
        names = getattr(room, "zone_names", {}) or {}
        return {zone: names.get(zone) or f"Zone {zone}" for zone in room.zones}

    @staticmethod
    def _zone_title(room, zone):
        """A zone in a notification: "Bench B (Z2)" when the operator named it, else "Zone 2". The
        number is always there, because the entity ids and the log say zone N."""
        name = getattr(room, "zone_names", {}).get(zone)
        return f"{name} (Z{zone})" if name else f"Zone {zone}"

    def _versions_alert(self, integration, now):
        """CS-406: the integration (`integration`, as its room descriptor reports it) and this app report
        different versions (cards.version_item). Said once for each pair of versions, once they have
        differed for VERSIONS_APART_MIN, and not again every half hour: it stays until it is dismissed
        or they match. Taken down once they match, also when it was raised before this app last
        started. Nothing to compare while either version is unknown. Kept in memory only."""
        if CONTROLLER_VERSION == "unknown" or not integration:
            return
        item = cards.version_item(integration, CONTROLLER_VERSION)
        if item is None:
            self._versions_apart = self._versions_said = None
            if self._alerted.get("versions") is not None:
                self._resolve_alert("versions")
            elif not getattr(self, "_versions_settled", False):  # one raised before this app started
                ha_call("persistent_notification", "dismiss", notification_id="f2_versions")
            self._versions_settled = True
            return
        self._versions_settled = False
        pair = (integration, CONTROLLER_VERSION)
        if getattr(self, "_versions_said", None) == pair:
            return
        since = getattr(self, "_versions_apart", None) or now
        self._versions_apart = since
        if (now - since).total_seconds() / 60.0 >= VERSIONS_APART_MIN and self._alert(
                "versions", "CS-406", item["title"], item["detail"]):
            self._versions_said = pair

    def _resolve_alert(self, key):
        """Take down notification f2_{key} once what it said is over, and its copy on the phones."""
        if self._alerted.pop(key, None) is not None:
            self._alert_codes.pop(key, None)
            ha_call("persistent_notification", "dismiss", notification_id=f"f2_{key}")
            self._phone_clear(key)

    def _alert_due(self, key, code=None):
        """Whether `key` may be raised now: out of its 30-minute repeat window, or raised under a
        different code at least 5 minutes ago. One key can carry several codes (a probe going from
        CS-101 to CS-102, a zone from CS-206 to CS-205), and its card must not keep the old
        diagnosis for half an hour; the 5 minutes stop a flapping cause re-raising it every loop."""
        last = self._alerted.get(key)
        if not last:
            return True
        age = (datetime.now() - last).total_seconds()
        if code is not None and self._alert_codes.get(key, code) != code:
            return age >= 300
        return age >= 1800

    def _alert(self, key, code, title, message, room=None, zone=None):
        """Raise notification `f2_{key}` with its error code (docs/error-codes.json; the dashboard's
        Help lists the same catalog). The key, and so the notification id, never changes
        with the wording: an update replaces an old notification instead of adding a second one.
        Returns whether Home Assistant has it now.

        Under an integration with phone settings the phones hear of it as _phone_alert says, also from a
        call inside the 30 minutes, which may be when a push that waits is due, or an urgent one's
        reminder. Without them the push goes with each notification, as it always did."""
        # A room with nothing growing raises no reservoir notification (CS-7xx): its level, refills and
        # leak check concern no one until it is switched back on, and _room_switched_off took down
        # those it had. A hardware hold (CS-301) still comes.
        if room is not None and code.startswith("CS-7") and not self._room_active(room):
            return False
        shown, said = self._alert_words(code, title, message, room, zone)
        phones = self._phone_settings()
        if not self._alert_due(key, code):
            if phones is not None:
                self._phone_alert(key, code, shown, said, room, zone, created=False)
            return False
        log("ALERT", shown, "-", " ".join(message.split()))
        # The 30-minute quiet period starts only once Home Assistant HAS the notification: an alert
        # raised while it is unreachable (the moment a close fails, typically) is raised again on the
        # next call, not silenced for half an hour. The phone push goes with it, never without it.
        if not ha_call(
            "persistent_notification",
            "create",
            title=shown,
            message=said,
            notification_id=f"f2_{key}",
        ):
            return False
        self._alerted[key] = datetime.now()
        self._alert_codes[key] = code
        if phones is not None:
            self._phone_alert(key, code, shown, said, room, zone, created=True)
        elif code not in SAFETY_CODES:  # a rescue or safety shot's pushes are _say_safety_shots's
            dom, _, svc = self.notify_service.partition("/")
            if dom and svc:
                ha_call(dom, svc, title=shown, message=said)
        return True

    def _alert_words(self, code, title, message, room=None, zone=None):
        """A notification's title and message as Home Assistant and the phones show them. The title says
        where it is and gives its code, and the message ends with a line that sends people to the code's
        entry."""
        where = self._where(room, zone) if room is not None else ""
        title = f"{where}: {title} ({code})" if where else f"{title[:1].upper()}{title[1:]} ({code})"
        message = (
            f"{message}\n\nCode {code}. What it means and what to do: "
            "PHASE Control → Help → Error codes."
        )
        return title, message

    # ---------- phone notifications (see URGENT_CODES) ----------
    def _phone_settings(self):
        """The installation's phone settings as the integration publishes them on its rooms' descriptors
        (`phone_notifications`), or None under an integration without them. A descriptor that reads
        nothing keeps what was last read from it. So a moment when Home Assistant doesn't answer never
        sends a push straight to the notify_service option, past the level chosen for the phones."""
        known = self.__dict__.setdefault("_phone_known", {})
        for room in getattr(self, "rooms", None) or []:
            state, attrs = ha_get(f"sensor.crop_steering_{room.prefix}engine_config")[:2]
            if str(state).lower() not in UNREAD_STATES:
                found = attrs.get("phone_notifications") if isinstance(attrs, dict) else None
                known[room.prefix] = found if isinstance(found, dict) else None
            if known.get(room.prefix) is not None:
                return known[room.prefix]
        return None

    def _phone_push(self, tag, title, message, urgent=False, kind="alert", clear=False, press=None):
        """One call to the integration's crop_steering.phone_push. It sends the push to the phones chosen
        in PHASE Control, or to this app's notify_service option (`fallback`) until any are, as the level
        chosen there allows. `clear` takes the copy tagged `tag` off them instead. The option goes with
        every call, empty when it is, because the integration keeps the last one it was given for its own
        pushes (CS-601, CS-602). `press` gives the push a button that presses that one (_phone_press).
        True once Home Assistant took the call, whether or not the level let anything go."""
        extra = {"press": press} if press else {}
        return ha_call("crop_steering", "phone_push", title=title, message=message, tag=tag, urgent=urgent,
                       kind=kind, clear=clear, fallback=(getattr(self, "notify_service", "") or "").strip(),
                       **extra)

    def _phone_send(self, tag, title, message, urgent=False, kind="alert"):
        """A push that is not one of _alert's (the vitals, a grow day's rescue shots), through the
        integration's phone settings when it has them, else straight to the notify_service option as
        before. True once sent, or with nowhere to send it."""
        if self._phone_settings() is not None:
            return self._phone_push(tag, title, message, urgent=urgent, kind=kind)
        dom, _, svc = (getattr(self, "notify_service", "") or "").partition("/")
        return ha_call(dom, svc, title=title, message=message) if dom and svc else True

    def _phone_alert(self, key, code, title, message, room, zone, created):
        """The phones' side of notification f2_{key}, under an integration with phone settings. A
        problem reaches them once, an urgent one again every PHONE_REMIND_MIN while its cause lasts, and
        CS-201 to CS-204 and CS-704 only once theirs has lasted PHONE_WAIT_MIN (_phone_due).

        `created` says Home Assistant took the notification in this call. Otherwise it still has the one
        raised inside the last 30 minutes. A problem starts when Home Assistant takes the notification
        under a code the phones don't have for its key, so a different code under the same key is a new
        push. It lasts until the controller takes the notification down (_phone_clear), its cause ends
        or it hasn't been raised for PHONE_QUIET_MIN (_phone_tick). Rescue and safety shots go by their
        own rules (_say_safety_shots)."""
        if code in SAFETY_CODES:
            return
        try:
            phone = self.__dict__.setdefault("_phone", {})
            now = datetime.now()
            rec = phone.get(key)
            if (rec is None or rec["code"] != code
                    or (now - rec["seen"]).total_seconds() > PHONE_QUIET_MIN * 60):
                if not created:
                    return  # Home Assistant still shows the code it was raised with, not this one
                rec = phone[key] = {"code": code, "since": now, "sent": None}
            rec.update(title=title, message=message, seen=now, room=room, zone=zone)
            self._phone_due(key, rec, now)
        except Exception as e:  # a phone must never stop an alert, or the shot that raised it
            log("phone notification error", key, e)

    def _phone_due(self, key, rec, now, timed=False):
        """Push the problem `rec` now if it is due. That is its first push, once a code that waits
        (PHONE_WAIT_CODES) has waited PHONE_WAIT_MIN, or an urgent one's reminder PHONE_REMIND_MIN after
        the last. `timed` says the clock asks (_phone_tick), not a raise, and a leak check warning
        (PHONE_SHOT_CODES) gets no reminder from it. Callers send it only while its cause lasts. Only a
        push Home Assistant took counts as sent, so a failed one goes again at the next chance."""
        urgent = rec["code"] in URGENT_CODES
        if rec["sent"] is None:
            if rec["code"] in PHONE_WAIT_CODES and (now - rec["since"]).total_seconds() < PHONE_WAIT_MIN * 60:
                return
        elif (not urgent or (timed and rec["code"] in PHONE_SHOT_CODES)
              or (now - rec["sent"]).total_seconds() < PHONE_REMIND_MIN * 60):
            return
        if self._phone_push(f"phase-{key}", rec["title"], rec["message"], urgent=urgent,
                            press=self._phone_press(rec)):
            rec["sent"] = now
            self.__dict__.setdefault("_phone_clears", {}).pop(key, None)  # this push replaced that copy

    def _phone_press(self, rec):
        """The button a problem's push carries, as the entity its tap presses, or None. A leak check
        warning (PHONE_SHOT_CODES) gets its room's Clear Leak Warning (_draw_clear), when the
        integration's published settings say a push can carry one (`press`)."""
        room = rec.get("room")
        if rec["code"] not in PHONE_SHOT_CODES or room is None or not (self._phone_settings() or {}).get("press"):
            return None
        return f"button.crop_steering_{room.prefix}clear_leak_warning"

    def _phone_cause(self, rec):
        """Whether an urgent problem's cause still holds, for its hourly reminder, as True or False. None
        for CS-207, which is raised every pass while it lasts, so its reminder comes as it is raised.
        A hold is checked by whether it is still in place. CS-301 is raised once a fault, CS-708 and
        CS-710 once a shot and CS-709 as the hold starts or holds a shot, and CS-202, CS-203, CS-204 and
        CS-704 only as a shot comes due, so their callers can be quiet for hours while the cause lasts.
        CS-708 and CS-710 come again only with another shot (PHONE_SHOT_CODES). Their cause keeps the
        problem open, so its phone copy goes once a shot takes what is usual or Clear warning ends it."""
        room, zone, code = rec.get("room"), rec.get("zone"), rec["code"]
        if room is None:
            return None
        batch = getattr(room, "batch", None) or {}
        if code == "CS-201":  # a setup change waiting, until it is taken on
            return getattr(room, "_setup_pending", None) in (SETUP_WAITING, SETUP_RUNNING)
        if code == "CS-202":  # the plumbing and switches disagree
            return plumbing_hold(room.hw, room.zones) is not None
        if code == "CS-203":  # the room's longest shot isn't valid
            return self._duration_cap_read(room)[0] is None
        if code == "CS-204":  # the zone's shot can't be sized
            if zone not in room.zones:
                return False
            flow, substrate = self._zone_flow_lps(room, zone), self._substrate_l(room, zone)
            return not (math.isfinite(flow) and flow > 0 and math.isfinite(substrate) and substrate > 0)
        if code == "CS-208":  # an error ending the room's every pass, until one works
            return (getattr(room, "_errors", None) or 0) >= ROOM_ERROR_PASSES
        if code == "CS-301":  # the hardware hold, until it is cleared (_recover_hardware_faults)
            return bool(room.hardware_fault)
        if code == "CS-308":  # an interrupted shot's switch not reading OFF, until its record closes
            return getattr(room, "shot_inflight", None) is not None
        if code == "CS-704":  # watering held for the reservoir, with nothing to refill it
            if not room.hw.get("reservoir") or not getattr(room, "_res", None):
                return False
            return self._watering_held(room) is not None
        if code == "CS-708":  # the leak warning, until a shot takes what is usual or the hold follows
            return bool(batch.get("leaky")) and not batch.get("leak_hold")
        if code == "CS-709":  # the leak hold, until watering is switched off or the check set not to hold
            return bool(batch.get("leak_hold"))
        if code == "CS-710":  # the dry-shot warning, until a shot takes what is usual
            return bool(batch.get("dry"))
        return None

    def _phone_clear(self, key, room=None, sent=False):
        """The controller took notification f2_{key} down, so its copy goes from the phones too, when one
        was pushed (`sent`, or the problem's phone record says so). Under an integration without phone
        settings nothing is sent, as before. A call that fails goes again each pass (_phone_tick)."""
        try:
            rec = self.__dict__.setdefault("_phone", {}).pop(key, None)
            if not (sent or (rec is not None and rec.get("sent") is not None)):
                return
            clears = self.__dict__.setdefault("_phone_clears", {})
            clears[key] = room if room is not None else (rec or {}).get("room")
            self._phone_take_off(key)
        except Exception as e:  # a phone must never stop a notification being taken down
            log("phone notification error", key, e)

    def _phone_take_off(self, key):
        """Send the clearing of phase-{key} that _phone_clear asked for, and forget it once sent."""
        clears = self.__dict__.setdefault("_phone_clears", {})
        if self._phone_settings() is None or self._phone_push(
                f"phase-{key}", "PHASE Control", "clear_notification", clear=True):
            clears.pop(key, None)

    def _phone_tick(self):
        """Each pass, what reaches a phone without being raised in it. Under an integration with phone
        settings, an urgent problem's reminder while its cause holds (_phone_cause), but never a leak
        check warning's (PHONE_SHOT_CODES), a push whose wait is over, and a push or a clearing that
        failed. A problem whose cause has ended, or that hasn't
        been raised for PHONE_QUIET_MIN, is over, and its notification and phone copy stay up, as Home
        Assistant's does. Then, with or without them, a grow day's further rescue or safety shots
        (_safety_tick)."""
        now = datetime.now()
        if self._phone_settings() is not None:
            for key in list(self.__dict__.setdefault("_phone_clears", {})):
                self._phone_take_off(key)
            phone = self.__dict__.setdefault("_phone", {})
            for key, rec in list(phone.items()):
                try:  # one problem that can't be checked never holds up the others
                    cause = self._phone_cause(rec) if rec["code"] in URGENT_CODES else None
                    if cause:
                        rec["seen"] = now  # still standing, so not quiet
                    elif cause is False or (now - rec["seen"]).total_seconds() > PHONE_QUIET_MIN * 60:
                        del phone[key]
                        continue
                    if cause or rec["sent"] is None:
                        self._phone_due(key, rec, now, timed=True)
                except Exception as e:
                    log("phone notification error", key, e)
        self._safety_tick(now)

    # ---------- rescue and safety shots (CS-801, CS-802) ----------
    def _safety_shot(self, room, zone, reason):
        """A rescue shot (decide()'s p3_emergency, CS-801) or a safety shot after hours without water (its
        watchdog, CS-802) went in. It is counted for the zone's grow day, lights-on to lights-on, and said
        (_say_safety_shots). A zone without a reading that copies another's rescue (blind_copy_rescue)
        says nothing of its own. On one valve it is said on the zone the shot was decided on, the zone
        the shot's log line names."""
        kind = reason.kind
        st = room.state[zone]
        at = st.get("last_shot") or datetime.now()
        day = self._grow_day_start(room, at).isoformat()
        shots = st.setdefault("safety_shots", {})
        rec = shots.get(kind)
        if rec is None or rec.get("day") != day:
            rec = shots[kind] = {"day": day, "count": 0, "first": at.isoformat(), "told": 0, "pushed": 0,
                                 "pushed_at": None}
        rec["count"] += 1
        rec["last"] = at.isoformat()
        rec["why"] = log_words.shot(reason, self._log_names(room))[1]
        self._save_state()
        self._say_safety_shots(room, zone, kind)

    def _say_safety_shots(self, room, zone, kind):
        """The zone's rescue (CS-801) or safety (CS-802) shots this grow day, said. Its notification is
        raised again at each shot, inside its 30 minutes too, so it counts them. On a phone the first comes
        at once, and any more come together in one update, at most every SAFETY_UPDATE_MIN, with the same
        tag. What Home Assistant or a phone didn't take goes again at the next pass (_safety_tick)."""
        rec = (room.state[zone].get("safety_shots") or {}).get(kind)
        if not rec:
            return
        key = f"{SAFETY_SHOTS[kind]}_{room.slug}_z{zone}"
        code = "CS-801" if kind == "p3_emergency" else "CS-802"
        title, words = self._safety_words(room, zone, kind, rec)
        if rec["told"] < rec["count"]:
            self._alerted.pop(key, None)  # a new shot changes the count now, not in half an hour
            if kind == "p3_emergency":
                told = self._alert(key, "CS-801", title, words, room=room, zone=zone)
            else:
                told = self._alert(key, "CS-802", title, words, room=room, zone=zone)
            if not told:
                return
            rec["told"] = rec["count"]
            self._save_state()
        now, last = datetime.now(), _when(rec.get("pushed_at"))
        if rec["pushed"] >= rec["told"] or (
                rec["pushed"] and last is not None and (now - last).total_seconds() < SAFETY_UPDATE_MIN * 60):
            return
        shown, said = self._alert_words(code, title, words, room, zone)
        if self._phone_send(f"phase-{key}", shown, said, urgent=True):
            rec["pushed"], rec["pushed_at"] = rec["told"], now.isoformat()
            self._save_state()

    def _safety_words(self, room, zone, kind, rec):
        """What a zone's rescue (CS-801) or safety (CS-802) shots this grow day say, as (title, message).
        One shot says when and why. More say how many, when the first was, and when the latest was and
        why."""
        rescue = kind == "p3_emergency"
        shot, when = ("rescue shot", "tonight") if rescue else ("safety shot", "today")
        first, last, count = _when(rec["first"]), _when(rec["last"]), rec["count"]
        why = f" ({rec['why']})" if rec.get("why") else ""
        if count == 1:
            said = f"The controller gave this zone a {shot} at {last:%H:%M}{why}."
        elif count == 2:
            said = (f"This zone has had 2 {shot}s {when}. The first was at {first:%H:%M}, and another "
                    f"followed at {last:%H:%M}{why}.")
        else:
            said = (f"This zone has had {count} {shot}s {when}. The first was at {first:%H:%M}, and "
                    f"{count - 1} more have followed since, the latest at {last:%H:%M}{why}.")
        if len(self._valve_mates(room, zone)) > 1:
            said += f" One valve waters every zone in this room, so they all got {'it' if count == 1 else 'them'}."
        if rescue:
            return "rescue shot fired", said + (
                " A zone that needs one has dried further than its plan meant it to. Check its drippers, and "
                "that their water reaches the pot. If it needs them most nights, ease its overnight dryback. "
                "This notification counts its rescue shots tonight, and goes at lights-on.")
        return "safety shot, no water for hours", said + (
            " With the lights on, steering should have watered it long before this, so something kept it "
            "from doing so. Its day on the Overview and the activity log show the shots held, and why. "
            "This notification goes at lights-on.")

    def _end_safety_shots(self, room, zone):
        """The zone's daily reset at lights-on, or its room switched off. Its rescue and safety shot
        notifications go from Home Assistant and the phones, and their count starts again."""
        st = room.state.get(zone) or {}
        shots = st.get("safety_shots") or {}
        if not shots:
            return
        st["safety_shots"] = {}
        for kind, rec in shots.items():
            key = f"{SAFETY_SHOTS.get(kind, kind)}_{room.slug}_z{zone}"
            self._alerted.pop(key, None)
            self._alert_codes.pop(key, None)
            if rec.get("told"):  # kept across a restart, so one raised before it goes too
                ha_call("persistent_notification", "dismiss", notification_id=f"f2_{key}")
            if rec.get("pushed"):
                self._phone_clear(key, room, sent=True)
        self._save_state()

    def _safety_tick(self, now):
        """Each pass, a rescue or safety shot whose notification Home Assistant didn't take is raised
        again, and a grow day's further shots reach the phones once SAFETY_UPDATE_MIN has passed since
        the last push (_say_safety_shots)."""
        for room in getattr(self, "rooms", None) or []:
            if getattr(room, "setup_active", True) is False:
                continue
            today = self._grow_day_start(room, now).isoformat()
            for zone, st in list(room.state.items()):
                for kind, rec in list((st.get("safety_shots") or {}).items()):
                    if rec.get("day") != today or rec["pushed"] >= rec["told"] >= rec["count"]:
                        continue
                    try:
                        self._say_safety_shots(room, zone, kind)
                    except Exception as e:  # saying it never stops the pass
                        log("rescue shot notice error", room.slug, zone, e)

    def _unreadable(self, entity, lo=0.0, hi=100.0, max_age_min=20, ec_entity=None, watered_min=None):
        """Why `_read_sensor` found no usable moisture reading at `entity`, as (code, sentence, advice).
        The same tests in the same order, on one more read of the entity. A reading that hasn't changed
        is said with what the zone's EC (`ec_entity`) did meanwhile, or with the zone's shot it didn't
        move for (`watered_min`, minutes since it: _unchanged)."""
        v, _attrs, lu = ha_get(entity)
        if v is None:
            return _probe_why("CS-102", "This zone's moisture sensor can't be found in Home Assistant, so the controller has no reading to steer by.")
        if v in ("unknown", "unavailable", ""):
            return _probe_why("CS-102", f"This zone's moisture sensor reads '{v or 'empty'}', so the controller has no reading to steer by.")
        try:
            f = float(v)
        except (TypeError, ValueError):
            return _probe_why("CS-102", f"This zone's moisture sensor reads '{v}', which isn't a number, so the controller has no reading to steer by.")
        if not math.isfinite(f) or f < lo or f > hi:
            return _probe_why("CS-103", f"This zone's moisture sensor reads {v}, which can't be a moisture reading ({lo:g}-{hi:g}%), so the controller ignores it.")
        try:
            ts = datetime.fromisoformat(str(lu).replace("Z", "+00:00"))
            age_min = (datetime.now(timezone.utc) - ts).total_seconds() / 60.0
        except (ValueError, TypeError, OverflowError):
            ts = age_min = None
        if age_min is not None and age_min > max_age_min:
            return self._unchanged(f, age_min, hi, max_age_min, ec_entity, watered_min)
        if age_min is not None and age_min < -1.0:  # _read_sensor: age < -60 s
            return _probe_why("CS-102", (
                f"This zone's moisture reading is stamped {-age_min:.0f} minutes in the future, so "
                "the controller can't trust it. Home Assistant's clock and this app's clock disagree."
            ))
        if age_min is None:
            return _probe_why("CS-102", "This zone's moisture sensor has no valid time for its last reading, so the controller has no reading to steer by.")
        return _probe_why("CS-102", "This zone's moisture sensor had no usable reading a moment ago, so the controller had nothing to steer by.")

    def _unchanged(self, f, age_min, top, max_age_min, ec_entity, watered_min=None):
        """CS-101 for a moisture reading of `f` that has stayed the same for `age_min` minutes, said with
        what the zone's EC did meanwhile. Moisture and EC come from one probe in most rooms, so an EC that
        has changed within `max_age_min` says that probe is probably still working: its moisture is
        steady, or stuck at `top`, the top of its scale (a grow, 3 Nov 2026: 100% for over an hour, said
        as a probe that might have stopped). An EC that has stayed the same too is said as well. A shot it
        hasn't moved for, more than `max_age_min` ago (`watered_min`, _unanswered_shot), is said before
        the EC: a working probe moves when its zone is watered."""
        age = f"{age_min:.0f} minutes" if age_min < 120 else f"{age_min / 60:.1f} hours"
        stayed = f"This zone's moisture reading has stayed at {f:g}% for {age}"
        ec, ec_min = (
            self._read_aged(ec_entity, lo=0, hi=20, max_age_min=max_age_min) if ec_entity else (None, None)
        )
        if ec is not None and f >= top:
            return _probe_why("CS-101", (
                f"{stayed}, but its EC has kept changing, so the probe is probably still working. "
                f"{f:g}% is the top of its scale, which a probe reads sitting in water, or reading wetter "
                "than it was calibrated for."
            ), _WORKING_ADVICE["top"])
        if watered_min is not None and max_age_min < watered_min < age_min:
            watered = f"{watered_min:.0f} minutes" if watered_min < 120 else f"{watered_min / 60:.1f} hours"
            return _probe_why("CS-101", (
                f"{stayed}, though the zone was watered {watered} ago. A working probe moves when its "
                "zone is watered, so this one may have stopped, or its dripper may be blocked or out of "
                "place."
            ), _WATERED_ADVICE)
        if ec is not None:
            return _probe_why("CS-101", (
                f"{stayed}, but its EC has kept changing, so the probe is probably still working and "
                "the moisture just steady."
            ), _WORKING_ADVICE["steady"])
        also = ", and so has its EC" if ec_min is not None and ec_min > max_age_min else ""
        return _probe_why("CS-101", (
            f"{stayed}{also}, so the controller can't tell a working probe from one that has stopped or "
            "been pulled out."
        ))

    def _water_usage(self, room, zone, now):
        """Recorded controller delivery over this grow-day and the previous six.

        Buckets follow room lights-on, independently of phase/reset timing. Old counters
        are never reset here. Import only a dated, current grow-day counter; unknown
        legacy volume stays in daily_vol and is explicitly excluded from this window.
        Missing grow-days remain missing (not invented zeroes). The first observed day
        is partial; subsequent consecutive grow-days have full controller coverage.
        """
        st = room.state[zone]
        today = self._grow_day_start(room, now)
        cutoff = today - timedelta(days=6)
        history = st.get("water_history")
        changed = False
        if history is None:
            legacy = float(st.get("daily_vol") or 0.0)
            legacy = legacy if math.isfinite(legacy) and legacy >= 0 else 0.0
            dated = st.get("last_daily_reset") == today
            history = [{"grow_day": today.isoformat(), "litres": legacy if dated else 0.0,
                        "complete": False}]
            st["water_history_legacy_excluded_l"] = 0.0 if dated else legacy
            changed = True
        history = [item for item in history if cutoff.isoformat() <= item["grow_day"] <= today.isoformat()]
        if history != st.get("water_history"):
            changed = True
        current = next((item for item in history if item["grow_day"] == today.isoformat()), None)
        if current is None:
            consecutive = any(item["grow_day"] == (today - timedelta(days=1)).isoformat()
                              for item in history)
            current = {"grow_day": today.isoformat(), "litres": 0.0, "complete": consecutive}
            history.append(current)
            changed = True
        st["water_history"] = history[-7:]
        if changed:
            self._save_state()
        complete_days = sum(item["complete"] for item in history)
        attrs = {
            "window_start_grow_day": cutoff.isoformat(),
            "window_end_grow_day": today.isoformat(),
            "observed_grow_days": len(history),
            "complete_grow_days": complete_days,
            "history_complete": complete_days == 7,
            "coverage": "complete" if complete_days == 7 else "partial_history",
            "legacy_volume_excluded_l": st.get("water_history_legacy_excluded_l", 0.0),
            "measurement": "estimated controller delivery; current grow-day to date",
        }
        return round(sum(item["litres"] for item in history), 2), attrs

    def _shares(self, room, zone):
        """What a shot on `zone` gives each zone it waters, as a part of what `zone` gets: the zone alone
        gets it all; in a one-valve room (_valve_group) each zone gets its own flow's worth. Read before
        anything opens, as the shot's litres are, so an edit mid-shot rewrites neither."""
        mates = self._valve_mates(room, zone)
        if len(mates) == 1:
            return {zone: 1.0}
        flow = self._zone_flow_lps(room, zone)
        known = math.isfinite(flow) and flow > 0
        return {mate: self._zone_flow_lps(room, mate) / flow if known and mate != zone else 1.0
                for mate in mates}

    def _count_shot(self, room, size_pct, *, delivered_l, steering, shares):
        """A delivered shot's water, counted on every zone it reached (`shares`, from _shares), and what it
        took from the reservoir judged once the level settles (_draw_shot)."""
        self._draw_shot(room, delivered_l * sum(shares.values()))
        for mate, share in shares.items():
            self._advance_shot_counters(room, mate, size_pct, delivered_l=delivered_l * share,
                                        steering=steering)

    def _advance_shot_counters(self, room, zone, size_pct, *, delivered_l=None, steering=True):
        """A delivered shot's water, counted. A test shot (steering False) is water like any other, but
        not one of the day's shots: it is not a ramp shot, and Auto setpoints learns nothing from it."""
        st = room.state[zone]
        now = datetime.now()
        self._water_usage(room, zone, now)
        if delivered_l is None:
            delivered_l = size_pct / 100.0 * self._substrate_l(room, zone)
        day = self._grow_day_start(room, now).isoformat()
        for item in st["water_history"]:
            if item["grow_day"] == day:
                item["litres"] += delivered_l
                break
        if not isinstance(st.get("learn"), dict):
            st["learn"] = auto_setpoints.fresh()
        if steering:
            settles = st["learn"]["settles"]
            auto_setpoints.shot(st["learn"], st.get("phase"), size_pct, st.get("last_vwc"), now.timestamp())
            self._say_settles(room, zone, st["learn"], settles)
            st["shots"] += 1
            if st.get("phase") == "P1" and st.get("p1_at_peak"):
                # Past the peak, what goes in runs off: P1's additional runoff so far, % of the substrate,
                # from what this shot delivered (a shot cut short counts what it gave).
                substrate = self._substrate_l(room, zone)
                if math.isfinite(substrate) and substrate > 0 and math.isfinite(delivered_l):
                    st["p1_runoff_pct"] = float(st.get("p1_runoff_pct") or 0.0) + max(0.0, delivered_l) / substrate * 100.0
        st["last_shot"] = now
        st["last_shot_is_anchor"] = False  # water was delivered: this one is an irrigation
        room.__dict__.setdefault("_unanswered", {}).setdefault(zone, now)  # until the reading moves
        st["daily_vol"] += delivered_l
        self._save_state()
        if steering and st.get("phase") == "P3":
            try:  # a check of what the probe shows never touches the shot's own counting, saved above
                self._unshown_shot(room, zone, now)
            except Exception as e:
                log("unshown shots check error", room.slug, e)

    def _hold_shot(self, room, zone, snap, now):
        """A dryback hold shot went in: the probe it went by has to show it before the next one comes
        (ZoneSnapshot.hold_unshown). On one valve that is the zone furthest into its own dryback, by its
        own reading (snap.dryback_zone), else the zone's own. A grow, 9 Dec 2026: one zone's probe showed none
        of the night's hold shots for over 4 hours, and 11 went in before it rose. Kept in memory only:
        after a restart the next hold shot comes as it always did."""
        who = zone if snap.dryback_zone is None else snap.dryback_zone
        reading = snap.vwc if snap.dryback_vwc is None else snap.dryback_vwc
        room.__dict__.setdefault("_hold_wait", {})[who] = {"at": now, "start": reading, "low": reading}

    def _hold_watch(self, room, zone, reading, now):
        """Whether `zone`'s own moisture (`reading`, this pass's) has shown the dryback hold shot that
        waits on it (_hold_shot), by the rise _shows looks for, or HOLD_WAIT_MAX_MIN have passed since it
        went in. Then the next hold shot may come, and the log says when and why. A new day's morning
        dryback or ramp forgets the shot."""
        waits = getattr(room, "_hold_wait", None) or {}
        wait = waits.get(zone)
        if wait is None:
            return
        if room.state[zone].get("phase") in ("P0", "P1"):
            waits.pop(zone, None)
            return
        if reading is not None:
            wait["low"] = min(wait["low"], reading)
            if _shows(wait["start"], wait["low"], reading):
                waits.pop(zone, None)
                hours = (now - wait["at"]).total_seconds() / 3600.0
                self._say(room, zone, f"its probe shows the {wait['at']:%H:%M} dryback hold shot, at "
                                      f"{round(reading, 1):g}% after {hours:.1f} h, so the next may come")
                return
        if (now - wait["at"]).total_seconds() >= HOLD_WAIT_MAX_MIN * 60:
            waits.pop(zone, None)
            self._say(room, zone, f"its probe hasn't shown the {wait['at']:%H:%M} dryback hold shot in "
                                  f"{HOLD_WAIT_MAX_MIN // 60} hours, so the next may come")

    def _unshown_shot(self, room, zone, now):
        """A lights-off shot into `zone`, for the run of them its own probe hasn't shown (CS-105,
        _unshown_check). The first starts the run from the zone's own reading before it, if the zone has
        UNSHOWN_ROOM_PTS of room under its peak of the day, and a wait over UNSHOWN_GAP_MIN starts it
        again. Kept in memory only: after a restart the next shot starts a run."""
        runs = room.__dict__.setdefault("_unshown", {})
        run = runs.get(zone)
        if run is not None and (now - run["last"]).total_seconds() / 60.0 > UNSHOWN_GAP_MIN:
            del runs[zone]
            run = None
        if run is None:
            before = (getattr(room, "_own_reading", None) or {}).get(zone)
            st, group = room.state[zone], self._valve_group(room)
            peak = st.get("own_peak") if group and zone in group else st.get("peak")
            if before is None or not peak or before > peak - UNSHOWN_ROOM_PTS:
                return
            run = runs[zone] = {"first": now, "start": before, "low": before, "shots": 0, "said": False}
        run["shots"] += 1
        run["last"] = now

    def _unshown_check(self, room, zone, reading, now):
        """Whether the zone's own moisture (`reading`, this pass's) has shown its run of lights-off shots
        (CS-105). Said once, when the run has had UNSHOWN_SHOTS shots, or one dryback hold shot the next
        waits on (_hold_watch), over UNSHOWN_MIN minutes or more, and the reading has fallen
        UNSHOWN_FALL_PTS under where it started without showing them (_shows). Showing them answers it,
        and the log says when, after how long and how many shots. Lights-on ends a run. The reading is
        kept for the next shot's run (_unshown_shot)."""
        try:
            self._unshown_run(room, zone, reading, now)
        except Exception as e:  # a check of what the probe shows never stops the pass
            log("unshown shots check error", room.slug, e)

    def _unshown_run(self, room, zone, reading, now):
        """_unshown_check's work."""
        room.__dict__.setdefault("_own_reading", {})[zone] = reading
        runs = getattr(room, "_unshown", None) or {}
        run = runs.get(zone)
        if run is None:
            return
        if room.state[zone].get("phase") != "P3":
            runs.pop(zone, None)
            return
        if reading is None:
            return
        run["low"] = min(run["low"], reading)
        if _shows(run["start"], run["low"], reading):
            runs.pop(zone, None)
            if run["said"]:
                hours = (now - run["first"]).total_seconds() / 3600.0
                self._say(room, zone, f"moisture rising again, at {round(reading, 1):g}%, {hours:.1f} h "
                                      + ("after the shot it didn't show" if run["shots"] == 1 else
                                         f"and {run['shots']} shots after the first it didn't show")
                                      + " (CS-105)")
            return
        waiting = zone in (getattr(room, "_hold_wait", None) or {})  # its dryback hold waits on this run
        if (not run["said"] and (run["shots"] >= UNSHOWN_SHOTS or waiting)
                and (now - run["first"]).total_seconds() / 60.0 >= UNSHOWN_MIN
                and reading <= run["start"] - UNSHOWN_FALL_PTS):
            run["said"] = self._alert(
                f"unshown_{room.slug}_z{zone}",
                "CS-105",
                "moisture not rising after shots",
                self._unshown_words(room, zone, run, reading),
                room=room,
                zone=zone,
            )

    def _unshown_words(self, room, zone, run, reading):
        """CS-105 in words: the zone's run of shots, what its moisture did, what waits for the reading and
        what doesn't, and what to check. In a room on one valve every zone has had them."""
        group = self._valve_group(room)
        shared = bool(group) and zone in group and len(group) > 1
        count = "1 shot" if run["shots"] == 1 else f"{run['shots']} shots"
        return (
            f"{self._log_names(room)[zone]} has had {count} since {run['first']:%H:%M}, and "
            f"its moisture has kept falling, from {round(run['start'], 1):g}% to "
            f"{round(reading, 1):g}%. With the lights off, plants drink little, so the water isn't "
            "reaching its probe, or is taking hours to. Until the reading rises, the next dryback hold shot "
            f"waits for it, for up to {HOLD_WAIT_MAX_MIN // 60} hours, but rescue shots don't. Under the rescue level, one follows another once the "
            "time between P3 shots has passed, so they add up"
            + (", and every zone on its valve gets them too." if shared else ".")
            + " Check the probe is pushed firmly into the substrate, a few centimetres from a dripper, and "
            "that the dripper on that plant runs. This notification stays until you dismiss it."
        )

    # ---------- hardware (sync; this process does one thing) ----------
    @staticmethod
    def _hardware_entities(room):
        reservoir = room.hw.get("reservoir") or {}
        return {
            e
            for e in (
                room.hw.get("pump"),
                room.hw.get("mainline"),
                *room.hw.get("valves", {}).values(),
                reservoir.get("fresh"),
                reservoir.get("recirc"),
                *(reservoir.get("dosers") or {}).values(),
            )
            if e
        }

    @staticmethod
    def _fault_record(fault, fallback_entities=()):
        entities = fault.get("entities") if isinstance(fault, dict) else None
        # Which switches did not read OFF, and how: a fault saved before 1.0.4 has none.
        switches = fault.get("switches") if isinstance(fault, dict) else None
        return {
            "switches": [
                s
                for s in (switches if isinstance(switches, list) else [])
                if isinstance(s, dict) and isinstance(s.get("problem"), str)
            ],
            "reason": (
                str(fault.get("reason", "unconfirmed hardware close"))
                if isinstance(fault, dict)
                else "unconfirmed hardware close"
            ),
            "entities": (
                entities
                if isinstance(entities, list)
                and entities
                and all(isinstance(e, str) and e for e in entities)
                else sorted(fallback_entities)
            ),
        }

    @staticmethod
    def _fault_words(fault):
        """What a hardware fault was, in words: where, then each switch that did not read OFF and
        how ("zone 1 shot end: Pump (switch.pump) still read ON 6 s after it was switched off")."""
        told = []
        for s in fault.get("switches") or []:
            what = CLOSE_FAILURES.get(s["problem"], f"read “{s.get('state')}” instead of OFF")
            entity = s.get("entity_id")
            if not entity:
                told.append(f"a pump or valve {what}")
                continue
            name = s.get("name")
            told.append(f"{name} ({entity}) {what}" if name and name != entity else f"{entity} {what}")
        return f"{fault['reason']}: {'; '.join(told)}" if told else fault["reason"]

    def _hardware_fault_block(self, room):
        entities = self._hardware_entities(room)
        for owner in self.rooms:
            fault = owner.hardware_fault
            if fault and (owner is room or entities.intersection(fault["entities"])):
                if owner is room:
                    return f"hardware fault (CS-301): {self._fault_words(fault)}"
                return (
                    f"hardware fault in {self._where(owner) or owner.slug} (CS-301), which shares "
                    f"this hardware: {self._fault_words(fault)}"
                )
        discovered = {r.slug for r in self.rooms}
        for slug, block in getattr(self, "_saved_room_blocks", {}).items():
            if (
                slug in discovered
                or not isinstance(block, dict)
                or "_hardware_fault" not in block
            ):
                continue
            fault = self._fault_record(block["_hardware_fault"])
            # If orphan metadata is damaged there is no safe hardware mapping to
            # infer: hold until its owner returns and can be verified explicitly.
            if not fault["entities"] or entities.intersection(fault["entities"]):
                return (
                    f"hardware fault in undiscovered room {slug}: {fault['reason']}; "
                    "restore the room descriptor before verified disarm/recovery"
                )
        return None

    def _hardware_fault_short(self, room):
        """A hardware fault holding this room, as each zone's status says it: briefly, with its code
        ("hardware fault (CS-301)"); the room's alert and notification name the switch. None when
        there is none."""
        block = self._hardware_fault_block(room)
        return block.split(":", 1)[0] if block else None

    def _latch_hardware_fault(self, room, reason, switches=None):
        room.hardware_fault = {
            "reason": reason,
            "entities": sorted(self._hardware_entities(room)),
            "switches": list(switches or []),
        }
        saved = self._save_state(to_disk=True)
        self._alert_hardware_fault(room, saved)

    def _latch_unless_away(self, room, where, failures):
        """A shot's close that did not read back OFF latches the hardware hold, unless Home Assistant
        isn't answering: then it says nothing about the switches. The shot stays recorded
        (shot_inflight), and once Home Assistant is back the reconciler finds its valve, main line and
        pump OFF (Home Assistant switches them off as it shuts down) and closes the record, or closes
        them, and latches the hold only if one then will not read OFF (_reconcile_room_inflight)."""
        if ha_running():
            return self._latch_hardware_fault(room, where, failures)
        log(f"[{room.slug}] {where}: Home Assistant isn't answering, so the shot's switches can't be "
            "confirmed OFF; they are checked again once it is back")

    def _alert_hardware_fault(self, room, saved=True):
        self._alert(
            f"hardware_fault_{room.slug}",
            "CS-301",
            "CRITICAL hardware fault, watering stopped",
            f"{self._fault_words(room.hardware_fault)}.\n\nA pump or valve did not confirm it had "
            "switched OFF, so watering is stopped on this hardware and in every room that shares "
            f"it. Switch watering off ({room.enable_flag}) in each of those rooms, then check the "
            "switch named above at the device and in Home Assistant. The hold clears by itself within "
            "a minute once watering is off in each of those rooms and every pump, valve and doser in "
            "them reads OFF. A switch that reads unavailable or unknown keeps the hold. Then switch "
            "watering back on."
            + (
                ""
                if saved
                else " THE FAULT COULD NOT BE SAVED. Do not restart the controller before it is repaired."
            ),
            room=room,
        )

    def _recover_hardware_faults(self):
        for room in self.rooms:
            fault = room.hardware_fault
            if not fault:
                continue
            entities = set(fault["entities"])
            affected = [
                r
                for r in self.rooms
                if r is room or entities.intersection(self._hardware_entities(r))
            ]
            if not all(ha_get(r.enable_flag)[0] == "off" for r in affected):
                continue
            for affected_room in affected:
                entities.update(self._hardware_entities(affected_room))
            if not entities or not all(ha_get(e)[0] == "off" for e in entities):
                continue
            room.hardware_fault = None
            # an interrupted shot's record is settled too: every switch it could name reads OFF
            inflight, room.shot_inflight = getattr(room, "shot_inflight", None), None
            if not self._save_state():
                room.hardware_fault = fault  # clearing must also survive a restart
                room.shot_inflight = inflight
                continue
            log(
                f"[{room.slug}] hardware hold (CS-301) cleared: watering is off and every pump and valve "
                "reads OFF; switch watering back on to resume"
            )
            # The next hold is a new fault: announce it, don't take it for this one still quiet.
            self._alerted.pop(f"hardware_fault_{room.slug}", None)
        for room in self.rooms:
            if room.hardware_fault and f"hardware_fault_{room.slug}" not in self._alerted:
                # A hold latched while Home Assistant was unreachable (a failed close, typically) was never
                # announced, and one found at start-up is announced once: say it until HA has it.
                self._alert_hardware_fault(room)

    @staticmethod
    def _inflight_record(saved):
        """A saved write-ahead shot record (see _execute_shot), or None when absent or unusable. Up to
        2.0.1 a room with no main line or no pump saved it as "", which counts as None here: refusing
        the record left what its shot had opened ON after a crash or a power cut."""
        if not isinstance(saved, dict):
            return None
        entities = {key: saved.get(key) or None for key in ("valve", "mainline", "pump")}
        if (
            type(saved.get("zone")) is not int
            or not isinstance(saved.get("started"), str)
            or not any(entities.values())
            or not all(v is None or (isinstance(v, str) and v) for v in entities.values())
        ):
            return None
        return {"zone": saved["zone"], **entities, "started": saved["started"]}

    def _reconcile_inflight(self):
        """Top of every loop, so also at start-up: settle any shot whose close was never confirmed."""
        for room in self.rooms:
            record = getattr(room, "shot_inflight", None)
            if record and not self._busy:
                try:
                    self._reconcile_room_inflight(room, record)
                except Exception as e:  # the recovery path must never stop the loop
                    log("interrupted-shot check failed", room.slug, e)

    def _reconcile_room_inflight(self, room, rec):
        """Close what an interrupted shot opened, and nothing else.

        The record names the valve, main line and pump the shot opened, and when (_execute_shot writes it
        before opening anything). People run this hardware by hand: the tank is circulated for well over
        20 minutes to heat it, and zones are hand-watered with the valves and main line open. So:
          * nothing is touched while the room's kill switch is not ON: the operator has taken over;
          * a switch is closed only if it has been ON since this shot opened it (Home Assistant's
            last_changed inside INFLIGHT_OPEN_WINDOW_S of the record's start, or, when a Home Assistant
            restart or the switch reconnecting has moved last_changed, its recorded history ON since
            then). One a person has switched since, or that was already on, is theirs: it is left
            alone, and so is everything upstream of it (valve -> main line -> pump), and the record is
            closed;
          * the main line and pump are left alone while another valve on the same line is open, and the
            pump while any hold (dosing, fill, flush, circulation) is on;
          * manifold, circulation and tank-fill relays are never touched: the record only names the
            room's mapped valve, main line and pump.
        """
        zone = rec["zone"]
        tag = " · ".join(p for p in (self._where(room, zone), f"interrupted shot (started {rec['started']})") if p)
        order = [e for e in (rec.get("valve"), rec.get("mainline"), rec.get("pump")) if e]
        reads = {e: ha_get(e) for e in order}
        if all(read[0] == "off" for read in reads.values()):
            self._clear_inflight(room, f"{tag}: its valve/main line/pump read OFF - record closed")
            return
        flag = ha_get(room.enable_flag)[0]
        if flag is None:
            return  # Home Assistant unreachable: nothing can be read or closed; try again next loop
        if flag != "on":
            if not getattr(room, "_inflight_waiting_logged", False):
                still_on = ", ".join(e for e in order if reads[e][0] != "off")
                log(f"{tag}: kill switch {room.enable_flag} is {flag}, so the operator has it - "
                    f"leaving {still_on} alone")
                room._inflight_waiting_logged = True
            return
        close, left, unsure, why = self._inflight_plan(room, rec, reads)
        if close:
            failures = self._switch_off_failures(close)
            if failures:
                if not room.hardware_fault:
                    self._latch_hardware_fault(room, f"zone {zone} interrupted shot", failures)
                self._alert(
                    f"inflight_{room.slug}",
                    "CS-308",
                    "CRITICAL, an interrupted shot's hardware is still ON",
                    f"A shot that started {rec['started']} never finished cleanly (the controller "
                    "stopped or lost Home Assistant part-way through, or a switch did not confirm OFF "
                    "at the end of it). What it opened was switched off, but at least one switch still "
                    "does not read OFF, so water may still be running. The hardware hold (CS-301) names "
                    "it. The controller tries again every "
                    f"loop.\n\nSwitched off: {', '.join(close)}",
                    room=room,
                    zone=zone,
                )
                return
            log(f"{tag}: switched off {', '.join(close)} (ON since the shot opened them)")
        if unsure:
            self._alert(
                f"inflight_{room.slug}",
                "CS-309",
                "an interrupted shot's hardware may still be ON",
                f"A shot that started {rec['started']} never finished, and what it opened can't be "
                "read (or Home Assistant gives no time for its last change, or no history since the "
                "shot began), so the controller can't tell whether a person has switched it since. It leaves it alone and checks "
                "again every loop. Check it now and switch it off by hand if water is running. Once "
                "it can be read, the controller switches off only what it can prove this shot "
                "opened, and leaves anything else on for you to deal with."
                f"\n\nCan't be read: {', '.join(unsure)}",
                room=room,
                zone=zone,
            )
            return
        if left:
            self._clear_inflight(room, f"{tag}: left {', '.join(left)} alone ({why}) - record closed")
            return
        self._clear_inflight(room, f"{tag}: closed and read back OFF - record closed")

    def _inflight_plan(self, room, rec, reads):
        """Which of a recorded shot's switches are provably its own -> (close, left, unsure, why).

        Walks valve -> main line -> pump. A switch is the shot's own while it has been ON since the shot
        opened it (last_changed inside INFLIGHT_OPEN_WINDOW_S of the record's start; when last_changed is
        outside it, the switch's recorded history decides, because a Home Assistant restart or a
        reconnect moves last_changed too). The walk stops at the first switch that is not: one a person
        switched since, or that was on before, is theirs (`left`, with everything upstream of it), and so
        are the main line and pump while another valve on the line is open, and the pump while a hold is
        on. One that cannot be read, has no change time, or has no readable history stops it too
        (`unsure`): whose it is cannot be told."""
        order = [e for e in (rec.get("valve"), rec.get("mainline"), rec.get("pump")) if e]
        started = _aware(rec.get("started"))
        lo, hi = INFLIGHT_OPEN_WINDOW_S
        close, line_in_use = [], None
        for i, ent in enumerate(order):
            read = reads[ent]
            if read[0] == "off":
                continue
            changed = _aware(getattr(read, "last_changed", None))
            if read[0] != "on" or changed is None or started is None:
                return close, [], order[i:], ""
            if not lo <= (changed - started).total_seconds() <= hi:
                # A Home Assistant restart or the switch reconnecting also moves last_changed: ask the
                # recorder whether anyone switched it since the shot opened it.
                own = _on_since_shot(ha_history(ent, started + timedelta(seconds=lo)), started)
                if own is None:
                    return close, [], order[i:], ""
                if not own:
                    return close, order[i:], [], f"{ent} changed at {changed.isoformat()}, not when the shot opened it"
            if ent != rec.get("valve"):
                if line_in_use is None:
                    line_in_use = self._line_in_use(room, rec)
                if line_in_use:
                    return close, order[i:], [], "another valve on this line is open"
            if ent == rec.get("pump") and any(self._on(f, False) for f in self.hold_entities):
                return close, order[i:], [], "a hold (dosing / fill / flush / circulation) is on"
            close.append(ent)
        return close, [], [], ""

    def _switch_off_confirmed(self, entities):
        """Switch these off, the valve first and then back up the line as after a normal shot, and
        report whether every one reads back OFF."""
        return not self._switch_off_failures(entities)

    def _switch_off_failures(self, entities):
        """As _switch_off_confirmed, saying which did not read back OFF and how (_close_failures):
        empty when every one did."""
        refused = []
        for index, entity in enumerate(entities):
            if index == 1:
                time.sleep(1)
            if not ha_call("switch", "turn_off", entity_id=entity):
                refused.append(entity)
        if not refused and self._confirm_switches(entities, "off"):
            return []
        return self._close_failures(entities, refused)

    @staticmethod
    def _close_failures(entities, refused=()):
        """Each switch that did not read OFF after a close, and how (CLOSE_FAILURES): Home Assistant
        refused to switch it off, or it reads ON, unavailable, unknown or nothing. When every one
        reads OFF by now, one was late: the read-back gave up first, so the hold stands and says so."""
        failures = []
        for entity in entities:
            state, attributes = ha_get(entity)[:2]
            if entity not in refused and state == "off":
                continue
            problem = (
                "refused"
                if entity in refused
                else state
                if state in ("on", "unavailable", "unknown")
                else "unreadable"
                if state is None
                else "other"
            )
            record = {"entity_id": entity, "problem": problem}
            name = attributes.get("friendly_name") if isinstance(attributes, dict) else None
            if isinstance(name, str) and name.strip():
                record["name"] = name.strip()
            if problem == "other":
                record["state"] = state
            failures.append(record)
        return failures or [{"entity_id": None, "problem": "late"}]

    def _line_in_use(self, room, rec):
        """Another valve fed by this shot's main line or pump is open: someone is watering through it."""
        line = {rec.get("mainline"), rec.get("pump")} - {None}
        for other in self.rooms:
            if other is not room and not line & {other.hw.get("mainline"), other.hw.get("pump")}:
                continue
            for valve in other.hw.get("valves", {}).values():
                if valve and valve != rec.get("valve") and ha_get(valve)[0] == "on":
                    return True
        return False

    def _clear_inflight(self, room, message):
        room.shot_inflight = None
        room._inflight_waiting_logged = False
        self._save_state()
        log(message)
        if self._alerted.pop(f"inflight_{room.slug}", None):
            ha_call("persistent_notification", "dismiss", notification_id=f"f2_inflight_{room.slug}")
            self._phone_clear(f"inflight_{room.slug}", room)

    def _wait_shot(self, room, zone, duration_s, started=None):
        """Wait to a monotonic deadline, including HA latency and valve-open command time.

        Check kill/override, the holds and the shot's valve between <=2 s sleeps using bounded
        reads. This remains synchronous: other rooms wait and network/device delays can delay
        shutdown. Returns actual seconds elapsed and what ended the shot early, or None:
          ("abort", entity): a definitive kill OFF / room OFF / zone OFF / override ON. The
            operator's own switches are read first in every round, so they win.
          ("external", entity): something else closed the feed path: a hold (hold_entities) reads
            ON (the test _blocked applies before a shot), or the shot's own valve reads OFF. The
            caller closes only what is still this shot's (_close_cut_short).
        An unreadable entity retains the existing in-flight policy: it ends nothing.
        """
        started = time.monotonic() if started is None else started
        deadline = started + duration_s
        step = 2.0
        valve = room.hw.get("valves", {}).get(zone)
        valve_seen_on = False
        stops = [
            (room.enable_flag, "off"),
            (f"switch.crop_steering_{room.prefix}room_active", "off"),
        ]
        for mate in self._valve_mates(room, zone):  # one valve: any zone it waters switched off stops it
            stops += [
                (f"switch.crop_steering_{room.prefix}zone_{mate}_enabled", "off"),
                (f"switch.crop_steering_{room.prefix}zone_{mate}_manual_override", "on"),
            ]
        while time.monotonic() < deadline:
            for entity, stop_state in stops:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    break
                # Account for network time, and never start an eight-second read when
                # less than that remains. HTTP/socket scheduling can still overshoot;
                # return measured time rather than pretending sleep time was delivery.
                state = ha_get(entity, timeout=min(step, remaining))[0]
                if state == stop_state:
                    return time.monotonic() - started, ("abort", entity)
            for entity in [e for e in (*self.hold_entities, valve) if e]:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    break
                state = ha_get(entity, timeout=min(step, remaining))[0]
                if entity != valve:
                    ended = str(state).lower() in ON_STATES
                else:
                    # Right after turn_on Home Assistant can still show the valve's old OFF (a Zigbee
                    # plug reports its new state up to ~1.6 s late): only an OFF after it was seen ON
                    # is somebody closing it.
                    ended = state == "off" and valve_seen_on
                    valve_seen_on = valve_seen_on or state == "on"
                if ended:
                    return time.monotonic() - started, ("external", entity)
            self._keep_alive(deadline - time.monotonic())
            remaining = deadline - time.monotonic()
            if remaining > 0:
                time.sleep(min(step, remaining))
        return time.monotonic() - started, None

    def _close_cut_short(self, room, zone, by, elapsed, duration_s, valve_opened):
        """Close a shot that something else cut short (see _wait_shot) -> seconds its valve was open.

        The shot's valve and main line are its own: each is switched off unless it already reads OFF
        (a guard automation closed it first; it is not touched again). So is its pump, but never while
        a hold is ON: dosing, a fill, a flush or circulation owns the pump now, as in _inflight_plan.
        Only what this switches off is read back, so a feed path somebody else closed never latches a
        hardware hold. A switch of the shot's own that will not close still does, and the shot stays
        recorded for the reconciler.

        The seconds come from Home Assistant's last_changed for the valve when it reads OFF and that
        change falls between this shot opening it and the interruption being seen: it closed before
        the controller looked. Otherwise (still open, or no usable change time) they run to when the
        interruption was seen.
        """
        valve, mainline, pump = room.hw["valves"].get(zone), room.hw.get("mainline"), room.hw.get("pump")
        reads = {e: ha_get(e) for e in (valve, mainline, pump) if e}
        close = [e for e in (valve, mainline) if e and reads[e][0] != "off"]
        left = []
        if pump and reads[pump][0] != "off":
            (left if any(self._on(f, False) for f in self.hold_entities) else close).append(pump)
        failures = self._switch_off_failures(close) if close else []
        if failures:
            self._latch_unless_away(room, f"zone {zone} shot cut short", failures)
        else:
            room.shot_inflight = None  # as after a normal close: nothing of this shot's is left open
        changed = _aware(getattr(reads[valve], "last_changed", None)) if reads[valve][0] == "off" else None
        closed_after = (changed - valve_opened).total_seconds() if changed else None
        open_s = closed_after if closed_after is not None and 0 <= closed_after <= elapsed else elapsed
        what = (f"the hold {by} turned ON" if by != valve
                else f"Home Assistant switched its valve {by} OFF as it shut down" if self._ha_going_away(room)
                else f"its valve {by} was switched OFF by something other than this controller")
        outcome = " ".join(
            ([f"Switched off {', '.join(close)}."] if close else [])
            + ([f"Left {', '.join(left)} on, because a hold owns it now."] if left else [])
        ) or "Nothing it had opened was still on."
        self._say(room, zone, f"shot cut short after {open_s:.1f} of {duration_s:.0f} s: {what}. {outcome}")
        self._alert(
            f"cutshort_{room.slug}_z{zone}",
            "CS-307",
            "shot stopped early, something else closed the feed",
            f"The shot ended after {open_s:.0f} of {duration_s:.0f} seconds because {what}. Only "
            f"those {open_s:.0f} seconds of water are counted. {outcome}",
            room=room,
            zone=zone,
        )
        return open_s

    @staticmethod
    def _confirm_switches(entities, want):
        """True only when every switch reads back `want`.

        Zigbee/MQTT plugs accept a command at once but report the new state later
        (a pump's OFF report: usually under 1 s, 1.6 s seen on a live install). A read-back
        that gives up too early latches a false hardware hold; one that waits too long
        stalls every room (this loop is synchronous) before a real stuck-open is caught.
        """
        # First read at 1 s, exactly as before, so a plug that reports promptly costs nothing extra.
        # A late report is then re-read every 0.5 s up to 6 s in all: nearly four times the worst lag
        # seen, and still short enough that a genuinely stuck-open valve latches the hold within the
        # same minute's loop. The pump has already been commanded OFF by the time this runs.
        deadline = time.monotonic() + CONFIRM_TIMEOUT_S
        time.sleep(CONFIRM_FIRST_READ_S)
        while True:
            if all(ha_get(ent)[0] == want for ent in entities):
                return True
            if time.monotonic() >= deadline:
                return False
            time.sleep(CONFIRM_POLL_S)

    def _execute_shot(self, room, zone, duration_s, size_pct, *, flow_lps=None, plan_exempt=False, steering=True):
        if self._hardware_fault_block(room):
            return
        if getattr(room, "shot_inflight", None):
            self._say(room, zone, "shot held: an interrupted shot's hardware is not accounted for yet")
            return
        plumbing = plumbing_hold(room.hw, room.zones)
        if plumbing:  # never open a valve on a room whose declared pump is not there to run
            self._say(room, zone, f"shot held: {plumbing}")
            return
        # A shot a plan hold never stops (PLAN_HOLD_EXEMPT) does not wait on the plan here either.
        strategy_hold = None if plan_exempt else self._strategy_preflight(room, zone, datetime.now())
        if strategy_hold:
            self._say(room, zone, f"shot held: {strategy_hold}")
            return
        # Freeze hydraulic sizing before opening hardware. Editing plant count,
        # substrate or dripper configuration mid-shot must not rewrite its litres.
        nominal_l = (flow_lps * duration_s if flow_lps is not None
                     else size_pct / 100.0 * self._substrate_l(room, zone))
        shares = self._shares(room, zone)
        try:  # the reservoir's level before anything opens (the leak check), which never stops a shot
            self._draw_begin(room)
        except Exception as e:
            log("leak check error", room.slug, e)
        self._busy = True
        self._shot_room = room  # the room whose shot is in flight right now (see _safe_off)
        hw = room.hw
        valve = hw["valves"].get(zone)
        pump, mainline = hw.get("pump"), hw.get("mainline")
        # Read before anything opens, so nothing waits on Home Assistant between the steps.
        prime = self._lead_time(room, "pump_prime_time", PUMP_PRIME_S, PUMP_PRIME_MAX_S) if pump else 0.0
        lead = (self._lead_time(room, "main_line_lead_time", MAIN_LINE_LEAD_S, MAIN_LINE_LEAD_MAX_S)
                if mainline else 0.0)
        # WRITE-AHEAD: what this shot is about to open, and when, saved BEFORE anything opens. If the
        # controller dies, is killed or loses Home Assistant mid-shot, the next loop closes exactly what
        # this shot opened, from this record, and nothing else (see _reconcile_room_inflight).
        room.shot_inflight = {
            "zone": zone, "valve": valve, "mainline": mainline, "pump": pump,
            "started": datetime.now(timezone.utc).isoformat(),
        }
        self._save_state(to_disk=True)
        shutdown_checked = False
        valve_started = None
        counted = False
        stopping = False
        try:
            # OPEN sequence — FAIL CLOSED: if any service call errors, cut what's on, alert, and DO NOT count the shot
            # (otherwise daily_vol / last_shot lie after an auth/entity/service failure and a zone silently starves).
            # Pump and mainline are optional (a one-switch tent has neither): each is sequenced when
            # mapped and skipped, with its lead time, when not. The valve is always required.
            if pump and not ha_call("switch", "turn_on", entity_id=pump):
                self._alert(
                    f"hw_{room.slug}_z{zone}",
                    "CS-302",
                    "shot cancelled, the pump didn't switch on",
                    "Home Assistant returned an error when the pump was switched on. No water was "
                    f"delivered and the shot was not counted. {_CANCELLED_SHOT_CLEANUP}"
                    f"\n\nPump: {pump}",
                    room=room,
                    zone=zone,
                )
                return
            if pump:
                time.sleep(prime)
            if mainline and not ha_call("switch", "turn_on", entity_id=mainline):
                if pump:
                    ha_call("switch", "turn_off", entity_id=pump)
                self._alert(
                    f"hw_{room.slug}_z{zone}",
                    "CS-303",
                    "shot cancelled, the main-line valve didn't switch on",
                    "Home Assistant returned an error when the main-line valve was switched on. No "
                    f"water was delivered and the shot was not counted. {_CANCELLED_SHOT_CLEANUP}"
                    f"\n\nMain-line valve: {mainline}",
                    room=room,
                    zone=zone,
                )
                return
            if mainline:
                time.sleep(lead)
            valve_started = time.monotonic()
            valve_opened = datetime.now(timezone.utc)  # on Home Assistant's clock too: see _close_cut_short
            if not ha_call("switch", "turn_on", entity_id=valve):
                for upstream in (mainline, pump):
                    if upstream:
                        ha_call("switch", "turn_off", entity_id=upstream)
                self._alert(
                    f"hw_{room.slug}_z{zone}",
                    "CS-304",
                    "shot cancelled, the zone valve didn't switch on",
                    "Home Assistant returned an error when this zone's valve was switched on. No "
                    f"water was delivered and the shot was not counted. {_CANCELLED_SHOT_CLEANUP}"
                    f"\n\nValve: {valve}",
                    room=room,
                    zone=zone,
                )
                return
            elapsed, aborted = self._wait_shot(
                room, zone, duration_s, started=valve_started
            )
            if aborted and aborted[0] == "external":
                # Something else closed the feed path (dosing, a tank fill, a guard automation, a person).
                # Only what is still this shot's is closed, so the error cleanup below, which switches off
                # all three (a pump a hold now owns too), must never run for it: anything left recorded is
                # settled by the reconciler at the next loop.
                shutdown_checked = True
                elapsed = self._close_cut_short(room, zone, aborted[1], elapsed, duration_s, valve_opened)
                # Counted as a kill-switch abort is: the shot counts, with only the water it delivered.
                run = elapsed / duration_s if duration_s > 0 else 1.0
                counted = True
                self._count_shot(room, size_pct * run, delivered_l=nominal_l * run, steering=steering,
                                 shares=shares)
                return
            # CLOSE sequence. A failed close (e.g. HA went unreachable mid-shot) leaves the valve
            # OPEN and the SOFTWARE CANNOT fix it — only the hardware fail-safe (NC valve /
            # pump-relay-default-off / independent watchdog) can. So check EVERY turn_off + the
            # read-back and ALERT loudly on any non-close (the old code ignored turn_off failures
            # and a dead-HA read-back masked a stuck-open valve as "closed" — silent danger).
            refused = [] if ha_call("switch", "turn_off", entity_id=valve) else [valve]
            # Delivery is estimated, not flow-metered. Include the acknowledgement
            # interval conservatively because the exact physical close time is unknown.
            elapsed = max(elapsed, time.monotonic() - valve_started)
            upstream = [e for e in (mainline, pump) if e]  # closed valve first, then back up the line
            if upstream:
                time.sleep(1)
            for ent in upstream:
                if not ha_call("switch", "turn_off", entity_id=ent):
                    refused.append(ent)
            # Only a definitive OFF is safe, including pump/mainline read-back.
            closed = self._confirm_switches((valve, *upstream), "off")
            if refused or not closed:
                # Which one, and how, as it is now: before the second try below changes it.
                failures = self._close_failures((valve, *upstream), refused)
                for ent in reversed(upstream):
                    ha_call("switch", "turn_off", entity_id=ent)
                self._latch_unless_away(room, f"zone {zone} shot end", failures)
            else:
                room.shot_inflight = None  # closed and read back OFF: this shot left nothing open
            shutdown_checked = True
            # Count the shot — water WAS delivered, so daily_vol/last_shot must reflect it (else the
            # daily cap under-counts and the zone can over-water). A kill-switch/override abort mid-shot
            # only delivered part of the shot, so scale the volume by the fraction actually run.
            delivered_pct = size_pct * (elapsed / duration_s if duration_s > 0 else 1.0)
            counted = True
            self._count_shot(
                room, delivered_pct,
                delivered_l=nominal_l * (elapsed / duration_s if duration_s > 0 else 1.0),
                steering=steering, shares=shares,
            )
            if aborted:
                by = aborted[1]
                why = {
                    room.enable_flag: "the engine switch was turned off",
                    f"switch.crop_steering_{room.prefix}room_active": "Room Active was switched off",
                    **{
                        f"switch.crop_steering_{room.prefix}zone_{mate}_enabled": (
                            f"{self._zone_title(room, mate)}, on the same valve, was switched off"
                            if mate != zone else "this zone was switched off"
                        )
                        for mate in self._valve_mates(room, zone)
                    },
                }.get(by, "manual override was turned on")
                self._alert(
                    f"killshot_{room.slug}_z{zone}",
                    "CS-305",
                    "shot stopped early",
                    f"The shot was stopped after {elapsed:.0f} of {duration_s:.0f} seconds, because "
                    f"{why} ({by}). The valve and anything upstream were switched off, and the water "
                    "delivered so far is counted.",
                    room=room,
                    zone=zone,
                )
        except SystemExit:
            # SIGTERM/SIGINT mid-shot (the app stopped or updated): _safe_exit has already closed what this
            # shot has open, by the reconciler's rules, so the cleanup below must not switch the rest off.
            # Count the water this shot delivered before the process goes, or the next start would water
            # the zone as if it had had none.
            stopping = True
            if valve_started is not None and not counted:
                counted = True
                run = (time.monotonic() - valve_started) / duration_s if duration_s > 0 else 1.0
                self._count_shot(room, size_pct * run, delivered_l=nominal_l * run, steering=steering,
                                 shares=shares)
            raise
        except Exception as e:
            log("shot error", room.slug, zone, e)
        finally:
            try:
                # Early command failures and unexpected exceptions need the SAME hold
                # guarantee as normal shutdown; no path may start the next row blindly.
                if not shutdown_checked and not stopping:
                    closing = [
                        e for e in (valve, hw.get("mainline"), hw.get("pump")) if e
                    ]
                    refused = [
                        ent
                        for ent in closing
                        if not ha_call("switch", "turn_off", entity_id=ent)
                    ]
                    # Read back as patiently as after a normal close: a plug that reports OFF 1.6 s
                    # late is not a stuck pump (the 15 Sep false hold, on this very path).
                    closed = self._confirm_switches(closing, "off")
                    if refused or not closed:
                        self._latch_unless_away(
                            room,
                            f"zone {zone} shot error cleanup",
                            self._close_failures(closing, refused),
                        )
                    else:
                        room.shot_inflight = None
                        self._save_state()
            finally:
                self._busy = False
                self._shot_room = None

    def _safe_off(self):
        """Stopping (SIGTERM: the app stopped, updated or restarted): close only what this controller has
        in flight, by the reconciler's rules (_inflight_plan), and nothing else.

        With no shot in flight nothing is switched off: the tank is circulated for well over 20 minutes to
        heat it and zones are hand-watered with the valves and main line open, and stopping the app must
        end neither. The shot running NOW is closed whatever its kill switch reads (it is this process's
        own); an older interrupted shot is left to the operator while its kill switch is not ON, as in the
        loop. Anything that cannot be closed and read back OFF stays recorded for the next start.

        A nutrient batch in progress is this process's own too: everything it switched on is switched
        off, without waiting to read it back (the app has 30 s to stop in), and the batch pauses. An
        app back within APP_RESUME_S (an update, a Rebuild) carries it on as after a Home Assistant
        restart (_batch_resume); one back later stops it, and says so (_batch_tick)."""
        for room in self.rooms:
            batch = getattr(room, "batch", None)
            if not batch or batch["step"] == "idle":
                continue
            switches = batch.get("switches") or {}
            for entity in dict.fromkeys(
                e
                for e in (*(switches.get("dosers") or {}).values(), switches.get("fresh"),
                          switches.get("pump"), switches.get("recirc"))
                if e
            ):
                ha_call("switch", "turn_off", entity_id=entity)
            now = datetime.now()
            batch["app_stopped"] = now.isoformat()
            batch["away"] = batch.get("away") or now.isoformat()
            self._say(room, None, f"stopping: reservoir refill paused while {BATCH_STEP_WORDS.get(batch['step'], batch['step'])}; "
                      f"it carries on if the app is back within {APP_RESUME_S / 60:g} min")
        for room in self.rooms:
            rec = getattr(room, "shot_inflight", None)
            if not rec:
                continue
            order = [e for e in (rec.get("valve"), rec.get("mainline"), rec.get("pump")) if e]
            reads = {e: ha_get(e) for e in order}
            if all(read[0] == "off" for read in reads.values()):
                room.shot_inflight = None
                continue
            if room is not getattr(self, "_shot_room", None) and ha_get(room.enable_flag)[0] != "on":
                continue
            close, left, unsure, why = self._inflight_plan(room, rec, reads)
            if close and not self._switch_off_confirmed(close):
                self._say(room, None, f"stopping: {', '.join(close)} not confirmed OFF, left recorded for the next start")
                continue
            if close:
                self._say(room, None, f"stopping: switched off {', '.join(close)} (the shot in flight)")
            if left:
                self._say(room, None, f"stopping: left {', '.join(left)} alone ({why})")
            if not unsure:
                room.shot_inflight = None

    def _safe_exit(self, *_):
        log("SIGTERM — closing what is in flight, saving state, exiting")
        try:
            self._safe_off()
            self._save_state()
            self._say_stopped(datetime.now())
        finally:
            sys.exit(0)

    def _say_stopped(self, now):
        """The app is stopping (an update, a restart or by hand): each room's heartbeat says so, so the
        dashboard shows a stopped controller, and when, rather than a missing one. It keeps what the
        integration reads to find the engine switch, and leaves out strategy_snapshot_version, so no
        grow plan is armed on a stopped controller. Last, and quickly: the app is killed 30 s
        after it is asked to stop (`timeout` in its config.yaml), and closing a shot comes first."""
        for room in self.rooms:
            self._post_heartbeat(
                room,
                "stopped",
                {
                    "engine": "crop-steering-controller",
                    "controller_version": CONTROLLER_VERSION,
                    "stopped_at": now.isoformat(),
                    "last_beat": now.isoformat(),
                    "enable_flag": room.enable_flag,
                    "hardware_fault": self._hardware_fault_block(room),
                    "setup_revision": getattr(room, "setup_revision", 0),
                    "setup_active": getattr(room, "setup_active", True),
                    "room_active": getattr(room, "_room_active_known", True),
                },
                timeout=2,
            )

    @staticmethod
    def _step_ec_offset(cur, ec_smooth, ec_target_p2, base):
        if ec_target_p2 <= 0:
            return cur
        if ec_smooth < ec_target_p2 * 0.90:
            target = -1.0
        elif ec_smooth > ec_target_p2 * 1.10:
            target = 1.0
        else:
            target = 0.0
        step = max(-1.0, min(1.0, target - cur))
        return max(-0.20 * base, min(0.20 * base, cur + step))

    def _minutes_since_shot(self, st, now):
        ls = st.get("last_shot")
        return (now - ls).total_seconds() / 60.0 if ls else 1e9

    # ---- shot sizing from LIVE config (not a hardcoded option) — a shot is size% of substrate volume ----
    def _substrate_l(self, room, zone):
        """ZONE-TOTAL substrate (L) = per-plant block x plant_count. The substrate_volume entity is the
        PER-PLANT block size (e.g. 6 L); flow_lps is zone-total (plant_count x drippers x L/hr), so the
        duration + daily-volume math need zone-total substrate or shots come out plant_count-times short
        (the machine-gun: per-plant 6 L / zone flow -> ~36x too short, VWC never rises).
        """
        per_plant = self._zone_num(room, zone, "substrate_volume", self.substrate_l)
        pc = self._zone_num(room, zone, "plant_count", 0)
        return per_plant * pc if pc > 0 else per_plant

    def _zone_flow_lps(self, room, zone):
        """Real zone delivery rate (L/s) = plants x drippers/plant x dripper L/hr / 3600.
        plant_count CANCELS against the zone-total substrate in the duration math, so default it
        to 1 here — that way the dripper flow rate + drippers/plant ALWAYS drive shot length even
        when plant_count hasn't been set. Only fall back to the option if drippers/flow are unset.
        """
        # Missing legacy sizing can use the option, but explicit invalid sizing
        # must hold rather than silently substituting a different delivery rate.
        for suffix in ("drippers_per_plant", "dripper_flow_rate"):
            for scope in (f"zone_{zone}_", ""):
                value = self._num_or_none(
                    f"number.crop_steering_{room.prefix}{scope}{suffix}"
                )
                if value is not None:
                    if not math.isfinite(value) or value <= 0:
                        return 0.0
                    break
        pc = self._zone_num(room, zone, "plant_count", 0) or 1
        dpp = self._zone_num(room, zone, "drippers_per_plant", 1)
        fr = self._zone_num(
            room,
            zone,
            "dripper_flow_rate",
            self._num(f"number.crop_steering_{room.prefix}dripper_flow_rate", 0),
        )  # L/hr per dripper; preserve the legacy global fallback.
        if dpp > 0 and fr > 0:
            return pc * dpp * fr / 3600.0
        return self.flow_lps

    def _budget_spent(self, room, zone, p, st):
        """Less of the zone's daily budget is left than the shortest shot (MIN_SHOT_S at its flow)."""
        left = p.max_daily_volume - float(st.get("daily_vol") or 0.0)
        flow = self._zone_flow_lps(room, zone)
        return math.isfinite(flow) and flow > 0 and left < MIN_SHOT_S * flow

    def _act_zone(self, room, zone, p, snap, decision, block, lights_on, now):
        st = room.state[zone]
        fire, size, reason = decision
        if (
            snap is not None
            and fire
            and block
            and lights_on
            and p.watchdog_hours > 0
            and snap.minutes_since_shot > p.watchdog_hours * 60
            and snap.vwc < p.p2_threshold
        ):
            self._alert(
                f"wd_{room.slug}_z{zone}",
                "CS-207",
                "URGENT, drying out and not being watered",
                f"This zone is dry (moisture {snap.vwc:.0f}%, below its {p.p2_threshold:.0f}% trigger) and "
                + (
                    "has never been watered by the controller"
                    if snap.minutes_since_shot > 1e8
                    else f"hasn't been watered for {snap.minutes_since_shot/60.0:.1f} hours"
                )
                + ", but watering is blocked. If you switched it off on purpose, this is a reminder "
                f"that the plants are drying out.\n\nBlocked by: {block}",
                room=room,
                zone=zone,
            )
        if fire and block:
            what, why = log_words.shot(reason, self._log_names(room))
            self._say(room, zone, f"{st['phase']} · {self._readings(room, zone, snap)} · held: {block}, "
                                  f"instead of a {what} ({why})")
        elif fire:
            flow = self._zone_flow_lps(room, zone)
            substrate = self._substrate_l(room, zone)
            if not (
                math.isfinite(flow)
                and flow > 0
                and math.isfinite(substrate)
                and substrate > 0
            ):
                self._alert(
                    f"sizing_{room.slug}_z{zone}",
                    "CS-204",
                    "shot size can't be worked out, not watering",
                    "To size a shot the controller needs this zone's pot size (litres per plant), "
                    "plant count, drippers per plant and dripper flow. Its pot size, drippers per plant "
                    "or dripper flow is zero or less, or isn't a number. Set them in Settings → Rooms & "
                    "hardware.",
                    room=room,
                    zone=zone,
                )
                return
            test = getattr(reason, "kind", None) == "test_shot"
            raw_dur = float(TEST_SHOT_S) if test else size / 100.0 * substrate / flow
            max_dur = self._room_duration_cap(room)
            if max_dur is None:
                return
            # Hydraulic sizing determines nominal runtime; the room's duration
            # limit bounds every physical shot independently of its requested volume.
            dur = max(MIN_SHOT_S, min(int(max_dur), int(raw_dur)))
            if raw_dur > max_dur:
                self._alert(
                    f"durcap_{room.slug}_z{zone}",
                    "CS-306",
                    "shot shortened to the safety limit",
                    f"The planned shot would run {int(raw_dur)} seconds, longer than the room's "
                    f"{int(max_dur)}-second limit, so it runs for {int(max_dur)} seconds and delivers "
                    "less than planned. Check this zone's pot size and dripper flow. If they are "
                    "right, raise the room's Longest shot.",
                    room=room,
                    zone=zone,
                )
            # A shot that is not exempt from the daily budget gets only what is left of it (22 Sep: a
            # 607 s, ~28 L flush fired with ~2 L of an 80 L budget left). Copied / blind-schedule
            # decisions are never exempt either (their Reason, or plain text, is not cap_exempt).
            if p is not None and not getattr(reason, "cap_exempt", False):
                left_l = p.max_daily_volume - float(st.get("daily_vol") or 0.0)
                allowed = int(left_l / flow) if left_l > 0 else 0
                if allowed < MIN_SHOT_S:
                    held = f"BLOCK daily-cap ({max(left_l, 0.0):.2f} L left)"
                    self._alert_daily_cap(room, zone, st, snap is None, held)
                    what, why = log_words.shot(reason)
                    self._say(room, zone, f"{st['phase']} · {self._readings(room, zone, snap)} · held: the daily "
                                          f"water limit is spent ({max(left_l, 0.0):.2f} L left), instead of a "
                                          f"{what} ({why})")
                    return False, 0.0, held
                if dur > allowed:
                    self._say(room, zone, f"shot cut from {dur} s to {allowed} s: {left_l:.2f} L of the "
                                          "daily water limit left")
                    size, dur = round(size * allowed / dur, 2), allowed
            what, why = log_words.shot(reason, self._log_names(room))
            mates = self._valve_mates(room, zone)
            litres = flow * dur if len(mates) == 1 else sum(self._zone_flow_lps(room, z) for z in mates) * dur
            every = f" for {len(mates)} zones" if len(mates) > 1 else ""
            self._say(room, zone, f"{st['phase']} {what} {log_words.amount(size)}% for {dur} s "
                                  f"(~{litres:.1f} L{every}): {why}")
            # Count configured flow x actual runtime, including caps, truncation,
            # the minimum duration and partial aborts. Preserve this flow snapshot
            # so later sizing edits cannot change an already delivered volume.
            self._execute_shot(room, zone, dur, size, flow_lps=flow,
                               plan_exempt=getattr(reason, "kind", None) in PLAN_HOLD_EXEMPT, steering=not test)
        else:
            if "BLOCK" in reason and (
                getattr(reason, "kind", None) == "block_daily_cap" or "daily-cap" in reason
            ):
                self._alert_daily_cap(room, zone, st, snap is None, reason)
            elif "BLOCK" in reason:
                self._alert(
                    f"block_{room.slug}_z{zone}",
                    "CS-206",
                    "root-zone EC too high, not watering",
                    "Root-zone EC is at or above this zone's maximum, and a flush can't bring it down "
                    "right now. Moisture is within 2 points of Full saturation, or the root zone is no "
                    "saltier than the feed (the Feed EC of the feed recipe in use, or 3.0 mS/cm without "
                    "one). So the controller holds the zone, and no shot runs, the overnight emergency "
                    "shot and the no-water-for-hours safety shot included. The hold lifts by itself once "
                    "a flush could help. If the plants may dry out first, check the EC probe and the "
                    "recipe's Feed EC now."
                    f"\n\nDetail ({st['phase']}): {reason}",
                    room=room,
                    zone=zone,
                )
            # Every minute, each zone's readings and what it waits for. A gate that is closed is said
            # out loud in every phase: overnight nothing is due, and a room blocked since a restart used
            # to look exactly like a healthy one until lights-on.
            held = [text for text in (log_words.hold(reason), block) if text]
            waiting = (getattr(room, "_waiting", None) or {}).get(zone)
            upcoming = next_text(*waiting) if waiting else ""
            self._say(room, zone, " · ".join(
                [st["phase"], self._readings(room, zone, snap)]
                + [f"held: {text}" for text in held]
                + ([] if held else ["holding"])
                + ([f"next: {upcoming}"] if upcoming else [])
            ))

    def _alert_daily_cap(self, room, zone, st, blind, detail):
        """CS-205. A zone with a working probe still gets its rescue shots past its daily limit; a zone
        without one gets nothing more, because its copied and timed shots all count against it."""
        self._alert(
            f"block_{room.slug}_z{zone}",
            "CS-205",
            "daily water limit reached",
            (
                "This zone has had its daily water limit. It has no usable moisture reading, so "
                "every shot it gets is copied or timed and none is exempt. It gets no more water "
                "until lights-on starts the next day, the overnight emergency shot included. Check "
                "its probe (this zone's moisture notification says what is wrong)."
                if blind
                else "This zone has had its daily water limit, so routine top-ups, the overnight shots "
                "that hold the dryback target, EC-correction shots and any additional runoff after the "
                "ramp's peak stop until lights-on starts "
                "the next day. The ramp up to its peak, the overnight emergency shot, the "
                "no-water-for-hours safety shot and high-EC flushes still run."
            )
            + f"\n\nDetail ({st['phase']}): {detail}",
            room=room,
            zone=zone,
        )

    def _settings_loading(self, room):
        """Why the room waits for its settings, or None: a setting this pass could not read, missing
        for fewer than SETTINGS_WAIT_PASSES passes (see there)."""
        waiting = sorted(
            e for e in getattr(room, "_settings_missing", ())
            if self._defaulted.get(e, 0) < SETTINGS_WAIT_PASSES
        )
        if not waiting:
            return None
        more = f" and {len(waiting) - 2} more" if len(waiting) > 2 else ""
        return f"waiting for its settings to load ({', '.join(waiting[:2])}{more})"

    def _check_defaulted_setpoints(self):
        """Turn the per-loop 'setpoint entity missing' set into a rate-limited alert once an
        entity has been missing for >=3 consecutive loops (ignores one-off read blips). Clears
        automatically when the entity reappears."""
        cur = self._defaulted_this_loop
        for eid in list(self._defaulted):
            if eid not in cur:
                del self._defaulted[eid]
        for eid in cur:
            self._defaulted[eid] = self._defaulted.get(eid, 0) + 1
        persistent = sorted(e for e, n in self._defaulted.items() if n >= 3)
        self._n_defaulted = len(persistent)
        if persistent:
            # Name the ones that size how much water a zone gets, when they are among them.
            key = [what for part, what in (("max_daily_volume", "the daily water limit"),
                                           ("plant_count", "the plant count"))
                   if any(part in e for e in persistent)]
            self._alert(
                "defaulted_setpoints",
                "CS-402",
                "settings missing, running on built-in values",
                "These settings can't be read in Home Assistant, so the engine uses its built-in "
                "values for them"
                + (f", {' and '.join(key)} included. Keep the room on Watching only until they are back"
                   if key else ". Check those values suit this room")
                + ". Reload the integration, and if Repairs lists settings that are not where the "
                "controller looks, follow code CS-605.\n\n"
                + "\n".join(persistent[:20]),
            )

    def loop_once(self, now):
        if self._busy:
            return
        if not self._ha_answers(now):
            return  # nothing can be read or switched: the pass waits for Home Assistant
        for room in self.rooms:  # first, so a doser or the fresh water stops on time
            try:  # a batch fault must never stop the room being watered
                self._batch_tick(room, now)
            except Exception as e:
                log("batch error", room.slug, e)
        try:
            self._recover_hardware_faults()
        except Exception as e:
            log("hardware hold check error", e)
        self._reconcile_inflight()
        self._defaulted_this_loop = set()
        if (
            getattr(self, "_default_provisional", False)
            or (now - self._last_discovery).total_seconds() >= self.rediscover_seconds
        ):
            try:
                self._rediscover(now)
            except Exception as e:
                log("rediscover error", e)
        else:
            try:
                self._check_setups()
            except Exception as e:
                log("setup check error", e)
        all_pub = {}
        for room in self.rooms:
            pub = self._room_pass(room, now)
            if pub is not None:
                all_pub[room.slug] = pub
        self._check_defaulted_setpoints()
        self._maybe_notify(all_pub, now)
        try:  # a phone that can't be reached never stops the loop
            self._phone_tick()
        except Exception as e:
            log("phone notification error", e)

    def _room_pass(self, room, now):
        """One room's part of a pass -> what it published, or None when an error ended it. The error
        stays in its room (_room_error): out of the loop, it would take every room after it along, on
        every pass, with only a line in the log."""
        try:
            self._refresh_lights(room)
            pub = self._loop_room(room, now)
            self._publish_status(room, pub, now)
            self._publish_cards(room, pub, now)
        except Exception as error:
            self._room_error(room, error)
            return None
        errors = getattr(room, "_errors", None)
        if errors != 0:  # None: this process's first, and CS-208 asks for a restart, so it may be up
            if errors:
                self._say(room, None, f"checked without an error again, after {errors} that ended in one")
            room._errors, room._error_said = 0, None
            key = f"room_error_{room.slug}"
            self._alerted.pop(key, None)
            self._alert_codes.pop(key, None)
            ha_call("persistent_notification", "dismiss", notification_id=f"f2_{key}")
            self._phone_clear(key, room)
        return pub

    def _room_error(self, room, error):
        """An error ended the room's pass. It is logged, in full the first time, and after
        ROOM_ERROR_PASSES in a row the room is said to be stopped (CS-208). What the room last reported
        no longer holds, so nothing repeats it (_keep_alive): its heartbeat goes old, and the dashboard
        shows the room as not reporting."""
        room._errors = (getattr(room, "_errors", None) or 0) + 1
        room._beat, room._statuses, room._status_at = None, {}, {}
        said = f"{type(error).__name__}: {error}"
        if getattr(room, "_error_said", None) == said:
            self._say(room, None, f"room error: {said}")
        else:
            room._error_said = said
            self._say(room, None, f"room error: {said}\n{traceback.format_exc().rstrip()}")
        if room._errors < ROOM_ERROR_PASSES:
            return
        try:
            self._alert(
                f"room_error_{room.slug}",
                "CS-208",
                "stopped by an error, not watering",
                f"The controller's last {room._errors} checks of this room each ended in an error it didn't "
                "expect, so nothing here can be relied on to be watered. Your other rooms carry on as "
                "normal. It tries again every minute, and this notification goes by itself once a check "
                "works. Restart the PHASE Controller app under Settings → Apps. If this comes back, water "
                f"by hand and report it with the app's log.\n\nError: {said}",
                room=room,
            )
        except Exception as e:  # saying it must not do what it is about
            log("room error not said", room.slug, e)

    def _ha_answers(self, now):
        """Whether Home Assistant answers and is running (ha_running). While it restarts or updates
        nothing can be read or switched, so the controller waits for it: every pass returns at once,
        a refill running is paused (its `away`, _batch_resume carries it on once Home Assistant is
        back), and a switch that can't be read is never taken for one switched off. Said once when it
        goes, and once when it is back."""
        if ha_running():
            away, self._ha_away_since = self._ha_away_since, None
            if away is not None:
                self._ha_back_at = now
                log(f"Home Assistant is back after {_span(now - away)}: carrying on")
            return True
        if self._ha_away_since is None:
            self._ha_away_since = now
            log("Home Assistant is not answering (restarting or updating?): waiting for it, and "
                "switching nothing until it is back")
        self._pause_batches(now)
        return False

    def _pause_batches(self, now):
        """Every running refill waits for Home Assistant (_batch_resume)."""
        for room in self.rooms:
            self._batch_paused(room, now)

    def _ha_going_away(self, room):
        """Home Assistant is shutting down, or not answering: a switch of the room's that went off now
        was switched off by Home Assistant, not a person. As it shuts down the integration says so on
        the room's descriptor (`shutting_down_at`) before it switches the room's pumps, valves and
        dosers off, and the controller can still read it for a moment."""
        if not ha_running():
            return True
        _state, attrs, _ = ha_get(f"sensor.crop_steering_{room.prefix}engine_config")
        return bool((attrs or {}).get("shutting_down_at"))

    def _blind_time_transition(self, room, zone, now, lights_on, lights_just_on):
        """Time-only phase forces for a BLIND zone (dead/missing probe), so it can never
        strand overnight while `decide()` is skipped: lights-off -> P3, and P3 -> P0 at the
        new photoperiod (with the daily-counter reset, mirroring the P0 branch in _loop_room),
        also from a P1/P2 left over from a grow-day the controller did not see end (as decide()).
        The VWC-driven transitions (P0->P1->P2, predictive P3) need a probe and stay paused.
        """
        st = room.state[zone]
        gds = self._grow_day_start(room, now)
        new_grow_day = self._new_grow_day(room, st, now, lights_on)
        new_phase = None
        if not lights_on and st["phase"] != "P3":
            new_phase = "P3"
        elif st["phase"] == "P3" and (lights_just_on or new_grow_day):
            new_phase = "P0"
        elif st["phase"] in ("P1", "P2") and new_grow_day:
            new_phase = "P0"
        if new_phase and new_phase != st["phase"]:
            if new_phase == "P0":
                st["daily_vol"], st["shots"] = 0.0, 0
                st["ec_offset"], st["last_ec_steer"] = 0.0, None
                st["last_daily_reset"] = gds
                st["p1_at_peak"], st["p1_runoff_pct"] = False, 0.0
                self._end_safety_shots(room, zone)  # the night's rescue shots are said and done
            st["phase"] = new_phase
            st["last_phase_change"] = now
            self._save_state()

    def _apply_phase_request(self, room, zone, st, now):
        """Move a zone to the phase the operator picked on its Set Phase select, once. The select is
        set back to Keep first; if that write fails the request waits for the next loop, so a phase
        the engine has since moved on from is never applied twice. The move is made as the engine's
        own would be: P1 ramps from its first shot again, and P0 measures its dry-back from the
        moisture now (_snapshot takes the peak from the next reading). Nothing else is reset, today's
        water included, and the engine's rules carry on from the new phase: lights-off still moves
        a zone to P3 and lights-on to P0."""
        entity = f"select.crop_steering_{room.prefix}zone_{zone}_set_phase"
        wanted = ha_get(entity)[0]
        if wanted not in ("P0", "P1", "P2", "P3"):
            return
        if not ha_call("select", "select_option", entity_id=entity, option="Keep"):
            return
        was = st["phase"]
        if wanted == was:
            return
        if wanted == "P0":
            st["peak"] = 0.0
            self._restart_own_peaks(room)
        if wanted in ("P0", "P1"):  # a ramp starts again from nothing: no peak reached, no runoff yet
            st["p1_at_peak"], st["p1_runoff_pct"] = False, 0.0
        if wanted == "P1":
            st["shots"] = 0
        st["phase"], st["last_phase_change"] = wanted, now
        tag = "" if room.prefix == "" else f"{room.slug} "
        self._activity.insert(0, f"{now.strftime('%H:%M')} {tag}Z{zone} phase {was} -> {wanted}, set by hand"[:120])
        self._say(room, zone, f"{was} → {wanted}: set by hand")
        self._save_state()

    def _strategy_preflight(self, room, zone, now):
        if getattr(room, "_strategy_batch_invalid", False):
            return "Strategy changed or held; recompute the irrigation batch on the next loop"
        previous = getattr(room, "strategy_snapshot", None) or {}
        before = (
            previous.get("required", False),
            previous.get("managed", set()),
            previous.get("zones", {}),
        )
        self._load_strategy_snapshot(room, now)
        current = room.strategy_snapshot
        hold = strategy_block(current, zone)
        if hold:
            room._strategy_batch_invalid = True
            return hold
        after = (
            current.get("required", False),
            current.get("managed", set()),
            current.get("zones", {}),
        )
        if before != after:
            room._strategy_batch_invalid = True
            return (
                "Strategy changed; recompute the irrigation decision on the next loop"
            )
        return None

    def _load_strategy_snapshot(self, room, now):
        state, attrs, _ = ha_get(self._cs(room, "sensor", "strategy_plan"))
        was_required = getattr(room, "strategy_required", False)
        snapshot = parse_snapshot(
            state, attrs, room.prefix, now.timestamp(), was_required
        )
        if (
            snapshot["required"]
            and not snapshot["error"]
            and snapshot["managed"] != set(room.zones)
        ):
            snapshot["error"] = (
                "Strategy zones do not match room setup; disarm and reconcile the draft"
            )
        changed = was_required != snapshot["required"]
        room.strategy_required = snapshot["required"]
        if changed:
            room._strategy_persisted = False
        if not getattr(room, "_strategy_persisted", True):
            if self._save_state():
                room._strategy_persisted = True
            else:
                # Never permit activation or a return to legacy behaviour without
                # preserving that decision across a controller/container restart.
                room.strategy_required = was_required or snapshot["required"]
                snapshot["required"] = True
                snapshot["error"] = "Strategy state could not be persisted"
        room.strategy_snapshot = snapshot

    def _loop_room(self, room, now):
        """One room's full control pass: snapshot -> decide -> act -> build the publish dict.
        Reads/writes only this room's prefixed entities + its own state."""
        if getattr(room, "setup_active", True) is False:
            return {}
        room._settings_missing = set()  # what this pass fills in with a built-in value (_zone_num)
        active, was = self._room_active(room), getattr(room, "_was_room_active", None)
        room._was_room_active = active
        if not active:
            if was is True:  # seen going off: how long it stays off decides what switching it on does
                room._off_since = datetime.now()
                self._save_state()
            if was is not False:
                self._room_switched_off(room)
            self._publish_room_off(room, now)
            return {}  # no snapshot, no decision, no blind schedule, no alerts, no vitals line
        if was is False:
            self._room_switched_on(room)
        self._load_strategy_snapshot(room, now)
        # Only a newly computed batch can clear a prior preflight invalidation.
        room._strategy_batch_invalid = False
        lights_on = self._lights_on(room, now)
        was_off = not (
            room._was_lights_on if room._was_lights_on is not None else lights_on
        )
        lights_just_on = lights_on and was_off
        snaps, decisions, healthy, blind, params = {}, {}, [], [], {}
        # One valve for every zone: the first zone's pass decides for them all, on all their readings.
        group = self._valve_group(room)
        followers = set(group[1:]) if group else set()
        readings, own, waiting, dryback = None, {}, {}, None
        if group:
            for zone in group[1:]:  # a phase picked on any of them moves them all
                self._apply_phase_request(room, zone, room.state[group[0]], now)
            vwc, ec, own, still = self._group_readings(room, group)
            readings = (vwc, ec)
            self._group_peak(room, group, own, now)
            dryback = self._group_dryback(room, group, own)
            for zone in group:  # whether each zone's own probe has shown the hold shot it waits on
                self._hold_watch(room, zone, own.get(zone, (None, None))[0], now)
            self._report_unread_zones(room, own, still, now)
        for zone in room.zones:
            st = room.state[zone]
            if zone in followers:
                self._water_usage(room, zone, now)  # its water is its own, counted by _count_shot
                self._unshown_check(room, zone, own.get(zone, (None, None))[0], now)
                continue
            self._apply_phase_request(room, zone, st, now)
            self._water_usage(room, zone, now)
            if self._starts_day(room, st, now, lights_on, lights_just_on):
                # This tick starts the zone's day: yesterday's EC steer must not shape it. The P0 reset
                # below clears it as well, but only after decide() has read the P2 threshold with
                # yesterday's offset baked in.
                st["ec_offset"], st["last_ec_steer"] = 0.0, None
            snap, p = self._snapshot(room, zone, now, lights_on, lights_just_on, readings, dryback)
            params[zone] = p
            # A zone's own moisture: on one valve the snapshot reads the room's.
            mine = own.get(zone, (None, None))[0] if group else (snap.vwc if snap is not None else None)
            self._unshown_check(room, zone, mine, now)
            if snap is None:
                room._blind_since.setdefault(zone, now)
                blind.append((zone, p))
                continue
            room._blind_since.pop(zone, None)
            snaps[zone] = snap
            if snap.ec is None and self._ec_unmapped(room, zone):
                # No EC probe mapped: EC is optional and the zone steers by moisture alone, so there is
                # nothing to say. A card raised before the probe was unmapped goes.
                self._ec_reads_again(room, zone)
            elif snap.ec is None:
                if self._alert(
                    f"ec_unknown_{room.slug}_z{zone}",
                    "CS-104",
                    "root-zone EC not available",
                    "There is no usable root-zone EC reading for this zone. It is missing, "
                    f"unavailable, out of range, or hasn't changed for {EC_STILL_KEEP_MIN // 60} hours. "
                    "Watering carries on by moisture alone. EC-based shot sizing and EC learning are "
                    "paused, and salt build-up can't be checked or flushed."
                    f"\n\nSensor: {self._fused_id(room.prefix, 'ec', zone, room.zones[zone].get('ec'))}",
                    room=room,
                    zone=zone,
                ):
                    self._ec_cards(room)[0].add(zone)
            else:
                self._ec_reads_again(room, zone)
            healthy.append((zone, p.p1_target))
            if st["phase"] == "P1" and not st.get("p1_at_peak") and snap.vwc >= p1_ceiling(p):
                # The ramp's peak reached: remembered until P1 ends, so the reading draining back under
                # it between additional-runoff shots does not start the ramp again, and from here what
                # goes in is counted as runoff (_advance_shot_counters).
                st["p1_at_peak"] = True
                snap = snaps[zone] = dataclasses.replace(snap, p1_at_peak=True)
                self._save_state()
            new_phase, new_thr, fire, size, reason = decide(snap, p)
            if fire and not getattr(reason, "cap_exempt", False) and self._budget_spent(room, zone, p, st):
                # Less of the daily budget is left than the shortest shot: decide again as the engine
                # does with the budget spent (the watchdog rescue, P1 completing at its ceiling) instead
                # of firing a shot _act_zone could only refuse.
                snap = snaps[zone] = dataclasses.replace(snap, daily_vol=max(snap.daily_vol, p.max_daily_volume))
                new_phase, new_thr, fire, size, reason = decide(snap, p)
            shown = snap  # what waiting_for reads: the snapshot, in the phase the zone is now in
            if new_phase != st["phase"]:
                said = log_words.transition(reason, self._log_names(room))
                if str(reason).startswith("P1 max shots") and self._relearn_ramp(room, zone):
                    said += (f", {auto_setpoints.SEEK_EXTRA_SHOTS} more than Maximum P1 shots for the ramp "
                             "relearning its peak")
                self._say(room, zone, f"{st['phase']} → {new_phase}: {said}")
                if new_phase == "P0":
                    st["daily_vol"], st["shots"], st["peak"] = 0.0, 0, snap.vwc
                    if group:
                        self._restart_own_peaks(room, own)
                    for mate in group or (zone,):  # a hold shot still waiting to show is the night's
                        (getattr(room, "_hold_wait", None) or {}).pop(mate, None)
                    st["ec_offset"], st["last_ec_steer"] = 0.0, None
                    st["last_daily_reset"] = self._grow_day_start(room, now)
                    room._vmax_wetup[zone] = []  # fresh wet-up curve for today's ramp
                    for mate in group or (zone,):  # the night's rescue and safety shots are said and done
                        self._end_safety_shots(room, mate)
                if new_phase in ("P0", "P1"):  # the ramp starts again: no peak reached, no runoff yet
                    st["p1_at_peak"], st["p1_runoff_pct"] = False, 0.0
                if new_phase == "P1":
                    st["shots"] = 0
                    # A ramp that starts at its peak (P0 timed out on a wet zone) is there already: this
                    # pass's shot, if decide() fired one, is runoff and is counted as such.
                    st["p1_at_peak"] = snap.vwc >= p1_ceiling(p)
                st["phase"] = new_phase
                st["last_phase_change"] = now
                self._save_state()
                # The snapshot was taken in the old phase: what the new one starts from.
                shown = dataclasses.replace(
                    snap, phase=new_phase, phase_minutes=0.0,
                    **({"peak_vwc": snap.vwc if snap.dryback_vwc is None else snap.dryback_vwc,
                        "dryback_pct": 0.0} if new_phase == "P0" else {}),
                    **({"shot_count": 0, "p1_at_peak": st["p1_at_peak"], "p1_runoff_pct": 0.0}
                       if new_phase == "P1" else {}),
                )
            self._publish_waiting_for(room, zone, shown, p, now,
                                      peak=self._day_peak(st, own.get(zone, (None, None))[0], "own_peak")
                                      if group else self._day_peak(st, snap.vwc))
            waiting[zone] = (shown, p)
            # The EC steer runs on ec_smooth, which only settled readings feed (see _settled_ec).
            if (snap.ec is not None and snap.ec_smooth is not None and p.stacking_on
                    and st["phase"] == "P2" and p.ec_target_p2 > 0):
                base = self._zone_num(room, zone, "p2_vwc_threshold", 45)
                les = st.get("last_ec_steer")
                if les is None or (now - les).total_seconds() >= 1800:
                    st["ec_offset"] = self._step_ec_offset(
                        float(st.get("ec_offset", 0.0)),
                        snap.ec_smooth,
                        p.ec_target_p2,
                        base,
                    )
                    st["last_ec_steer"] = now
                    self._save_state()
            # Vmax advisory: watch the P1 wet-up for the field-capacity ceiling.
            # Published as a sensor only — it does NOT change any irrigation decision.
            if st["phase"] == "P1":
                series = room._vmax_wetup.setdefault(zone, [])
                series.append(snap.vwc)
                room._vmax_wetup[zone] = series[-40:]
                v, c = detect_vmax(room._vmax_wetup[zone])
                if v is not None:
                    room._vmax[zone] = (v, c)
            decisions[zone] = (fire, size, reason)
            try:  # learning and setpoint upkeep must never be able to stop a zone being watered
                self._auto_tick(room, zone, snap, p, lights_on, now)
            except Exception as e:
                log("auto setpoints error", room.slug, zone, e)
        timers = {}  # a zone without a reading and no other zone's shots to take: its timer shots
        for zone, p in blind:
            st = room.state[zone]
            # A dead probe must NOT freeze the daily cycle: still honour the time-based
            # phase forces (lights-off -> P3, P3 -> P0 at the new photoperiod). Only the
            # VWC-driven transitions are paused while blind.
            self._blind_time_transition(room, zone, now, lights_on, lights_just_on)
            out_min = (now - room._blind_since[zone]).total_seconds() / 60.0
            # No probe, nothing to compare: what it waits for is its next timer shot, once the grace
            # is over and the time between them has gone (none when it takes another zone's shots).
            mss = self._minutes_since_shot(st, now)
            timers[zone] = None if healthy else (
                max(BLIND_GRACE_MIN - out_min, self.blind_fallback_min - mss), self.blind_fallback_min)
            self._publish_waiting_for(room, zone, None, p, now, timer=timers[zone],
                                      peak=room.state[zone].get("own_peak" if group else "peak"))
            waiting[zone] = (None, p)
            if out_min < BLIND_GRACE_MIN:
                # 25 Sep 2026: the probes read unknown for a minute, and a timer shot fired at once.
                decisions[zone] = (False, 0.0, Reason(
                    f"probe unreadable {out_min:.0f} min: waiting {BLIND_GRACE_MIN} min before watering "
                    "without it", "blind_wait"))
                continue
            if healthy:
                sib = pick_sibling(p.p1_target, healthy)
                s_fire, s_size, s_reason = decisions[sib]
                rescue = getattr(s_reason, "kind", None) in PLAN_HOLD_EXEMPT
                decisions[zone] = (s_fire, s_size, Reason(f"COPY Z{sib} (VWC probe dead)",
                                                          "blind_copy_rescue" if rescue else "blind_copy"))
                decisions[zone][2].copies = sib  # a leak hold goes by the zone it copies (_leak_block)
                plan = (
                    "Until it reads normally again, this zone gets the same shots as "
                    f"{self._zone_title(room, sib)}, whose probe is working."
                )
            else:
                decisions[zone] = (
                    mss >= self.blind_fallback_min,
                    p.p2_shot_size,
                    Reason("FALLBACK schedule (no live probe)", "blind_fallback"),
                )
                plan = (
                    "Until it reads normally again, this zone is watered on a timer while the room is "
                    f"Steering. It gets one shot every {int(self.blind_fallback_min)} minutes, day and "
                    "night, each the size of its maintenance shot, until its daily water limit is spent. "
                    "An irrigation strategy's hold doesn't stop them. Phase changes that go by moisture "
                    "wait for the probe."
                )
            # Re-alert each tick — _alert's 30-min debounce throttles it to a repeating
            # reminder so a dead probe can't sit unnoticed (the silent-freeze lesson). Why it
            # is unusable is read every tick, so a changed cause replaces the card's diagnosis.
            looking = self._fused_id(room.prefix, "vwc", zone, room.zones[zone].get("vwc"))
            code, what, advice = self._unreadable(
                looking,
                ec_entity=self._fused_id(room.prefix, "ec", zone, room.zones[zone].get("ec")),
                watered_min=self._unanswered_shot(room, zone, now),
            )
            self._alert(
                f"blind_{room.slug}_z{zone}",
                code,
                _PROBE_ALERTS[code][0],
                f"{what} {plan} {advice}\n\nSensor: {looking}",
                room=room,
                zone=zone,
            )
            room._blind_zones.add(zone)
        room._blind_zones = {z for z in room._blind_zones if z not in snaps}
        room._drawn_l = room._waiting_l = 0.0  # this pass's shots, and any waiting for a refill
        for zone in room.zones:  # a test shot asked for takes the zone's turn this pass
            test = self._test_shot(room, zone, now)
            if test:  # in a one-valve room the room's turn: its one shot waters every zone
                decisions[group[0] if zone in followers else zone] = test
        if group:
            self._follow_lead(room, group)
            for zone in group[1:]:
                params[zone] = self._params(room, zone)
                if group[0] in decisions:
                    decisions[zone] = decisions[group[0]]
                if group[0] in waiting:
                    self._publish_waiting_for(room, zone, *waiting[group[0]], now, timer=timers.get(group[0]),
                                              peak=self._day_peak(room.state[zone],
                                                                  own.get(zone, (None, None))[0], "own_peak"))
        if room._beat is None or not room._beat[1]:
            self._report_before_acting(room, decisions, snaps, now)
        pub = {}
        for zone in room.zones:
            if zone not in decisions or zone in followers:
                continue
            fire, size, reason = decisions[zone]
            # A dead probe cannot establish an emergency on THIS row. Copy/fallback
            # shots therefore keep its own budget, even when the sibling is flushing.
            if (
                zone not in snaps
                and fire
                and room.state[zone]["daily_vol"] >= params[zone].max_daily_volume
            ):
                fire, size = False, 0.0
                reason = (
                    f"BLOCK daily-cap {room.state[zone]['daily_vol']:.0f}/"
                    f"{params[zone].max_daily_volume:.0f}L (blind irrigation budget)"
                )
                decisions[zone] = (fire, size, reason)
            # A held plan is shown on every zone it holds: decide() no longer returns the steering shot it
            # would have stopped (ZoneSnapshot.steering_held), so the hold is said here instead.
            block = (self._blocked(room, zone, reason) if fire
                     else strategy_block(getattr(room, "strategy_snapshot", None), zone))
            if fire and not block:
                block = self._leak_block(room, zone, snaps, params, reason)
            if fire and not block:
                part = self._reservoir_part(room, zone, size, reason)
                if part is not None:  # what the reservoir has above its minimum: its refill follows
                    size, reason = part
                    decisions[zone] = (fire, size, reason)
                else:
                    block = self._reservoir_block(room, zone, size)
            shot_before = room.state[zone].get("last_shot")
            acted = self._act_zone(
                room,
                zone,
                params[zone],
                snaps.get(zone),
                decisions[zone],
                block,
                lights_on,
                now,
            )
            if acted is not None:  # held back at the daily budget after all: publish what happened
                fire, size, reason = decisions[zone] = acted
            if (fire and not block and getattr(reason, "kind", None) in ("p2_hold", "p3_hold") and zone in snaps
                    and room.state[zone].get("last_shot") != shot_before):  # delivered, so counted
                self._hold_shot(room, zone, snaps[zone], now)
            if (fire and not block and getattr(reason, "kind", None) in SAFETY_SHOTS and zone in snaps
                    and room.state[zone].get("last_shot") != shot_before):  # delivered, so said (CS-801, CS-802)
                try:  # saying it never stops the pass
                    self._safety_shot(room, zone, reason)
                except Exception as e:
                    log("rescue shot notice error", room.slug, zone, e)
            if fire and not block:
                room._drawn_l += self._shot_litres(room, zone, size)
            snap = snaps.get(zone)
            # Estimated hours to the next P2 top-up: time for VWC to dry from now down to the
            # (EC-adjusted) re-water threshold at the current dryback rate. Only meaningful in P2;
            # 0 = due now, None elsewhere. Drives the dashboard's "next" on the frequency card.
            pz = params[zone]
            next_h = None
            if snap is not None and room.state[zone]["phase"] == "P2":
                if snap.vwc <= pz.p2_threshold:
                    next_h = 0.0
                elif snap.dryback_rate and snap.dryback_rate > 0:
                    next_h = round(
                        min((snap.vwc - pz.p2_threshold) / snap.dryback_rate, 48.0), 2
                    )
            pub[zone] = {
                "phase": room.state[zone]["phase"],
                "vwc": snap.vwc if snap else None,
                "ec": snap.ec if snap else None,
                "ec_settled": snap.ec_settled if snap else None,
                "fire": fire,
                "block": block,
                "reason": reason,
                "blind": snap is None,
                "p": params[zone],
                "vmax": room._vmax.get(zone),
                "next_h": next_h,
            }
        if group and group[0] in pub:
            first = pub[group[0]]
            for zone in group[1:]:  # what the room's one shot did, said on every zone it waters
                pub[zone] = {**first, "phase": room.state[zone]["phase"], "ec_settled": None,
                             "p": params[zone], "vmax": None}
            for zone in group:  # each zone's own readings, for its own safety status
                pub[zone]["vwc"], pub[zone]["ec"] = own.get(zone, (None, None))
        for z, why in cross_zone_outliers(snaps):
            self._alert(
                f"xzone_{room.slug}_{z}",
                "CS-501",
                "much less water than the other zones",
                "This zone has been given far less water today than the room's other zones. "
                "Plants that drink less, a probe sitting in a wetter spot, or a valve or dripper "
                f"problem can all do this. Watering carries on as normal.\n\nDetail: {why}",
                room=room,
                zone=z,
            )
        room._next_round_l = self._plan_next_round(room, snaps, params)
        # How fast each zone dries now, points an hour: what the card's next event predicts by.
        room._card_rates = {zone: shown.dryback_rate for zone, (shown, _p) in waiting.items() if shown is not None}
        room._was_lights_on = lights_on
        return pub

    def _publish_status(self, room, pub, now):
        if not pub:
            return
        px = room.prefix
        try:
            labels = []
            for zone in sorted(pub):
                d = pub[zone]
                p = d["p"]
                saf = zone_safety_status(d["vwc"], d["ec"], p.field_capacity, p.max_ec)
                labels.append(saf)
                ha_set(
                    f"sensor.crop_steering_{px}zone_{zone}_phase",
                    d["phase"],
                    {"reason": d["reason"], "engine": "crop-steering-controller"},
                )
                ha_set(
                    f"sensor.crop_steering_{px}zone_{zone}_safety_status",
                    saf,
                    {
                        "vwc": d["vwc"],
                        "ec": d["ec"],
                        # the pore EC the EC rules act on: a reading EC_SETTLE_MIN after a shot, held between
                        "ec_settled": d.get("ec_settled"),
                        "ec_valid": d["ec"] is not None,
                        "ec_degraded": d["ec"] is None,
                        "ec_fallback": "base_vwc" if d["ec"] is None else None,
                        "field_capacity": p.field_capacity,
                        "max_ec_limit": p.max_ec,
                    },
                )
                tested = d["fire"] and not d["block"] and getattr(d["reason"], "kind", None) == "test_shot"
                held = self._hardware_fault_short(room)
                self._publish_zone_status(
                    room, zone,
                    "Test shot" if tested
                    else zone_status_label(d["phase"], False, held, False, d["reason"]) if held
                    else self._status_label(room, d["phase"], d["fire"], d["block"], d["blind"], d["reason"]),
                    d["reason"],
                )
                # Advisory Vmax (detected P1 wet-up ceiling); operator eyeballs it,
                # nothing auto-tunes from it yet.
                vm = d.get("vmax")
                if vm and vm[0] is not None:
                    ha_set(
                        f"sensor.crop_steering_{px}zone_{zone}_vmax_detected",
                        vm[0],
                        {
                            "confidence": vm[1],
                            "unit_of_measurement": "%",
                            "friendly_name": f"Zone {zone} detected Vmax (advisory)",
                            "engine": "crop-steering-controller",
                        },
                    )
                ls = room.state[zone].get("last_shot")
                if ls is not None:
                    ha_set(
                        f"sensor.crop_steering_{px}zone_{zone}_last_irrigation_app",
                        # Internal times stay local-naive; publish the event's local
                        # UTC offset, including historical daylight-saving changes.
                        # The switch-on stamp is NOT an irrigation: say "unknown", which also
                        # overwrites the false time an earlier controller left in Home Assistant.
                        "unknown" if room.state[zone].get("last_shot_is_anchor")
                        else ls.astimezone().isoformat(),
                        {"device_class": "timestamp"},
                    )
                # Daily volume fed + shot count today — the dashboard's "Volume fed vs cap"
                # + "Irrigation frequency" tiles read these. The data lives in zone state;
                # republish it (resets at the P3->P0 lights-on rollover, like the counters).
                zst = room.state[zone]
                ha_set(
                    f"sensor.crop_steering_{px}zone_{zone}_daily_water_app",
                    round(float(zst.get("daily_vol") or 0.0), 2),
                    {
                        "unit_of_measurement": "L",
                        "device_class": "water",
                        "state_class": "total",
                        "friendly_name": f"Zone {zone} water today",
                        "engine": "crop-steering-controller",
                    },
                )
                weekly, coverage = self._water_usage(room, zone, now)
                ha_set(
                    f"sensor.crop_steering_{px}zone_{zone}_weekly_water_app",
                    weekly,
                    {"unit_of_measurement": "L", "device_class": "water",
                     "state_class": "total", "friendly_name": f"Zone {zone} water over seven grow-days",
                     "engine": "crop-steering-controller", **coverage},
                )
                ha_set(
                    f"sensor.crop_steering_{px}zone_{zone}_irrigation_count_app",
                    int(zst.get("shots") or 0),
                    {
                        "state_class": "total",
                        "friendly_name": f"Zone {zone} shots today",
                        "engine": "crop-steering-controller",
                    },
                )
                # Estimated hours to the next P2 shot (drives the dashboard "next"). Only published
                # when computable (P2 + a real dryback rate); skipped otherwise so the card shows "—".
                nh = d.get("next_h")
                if nh is not None:
                    ha_set(
                        f"sensor.crop_steering_{px}prediction_zone_{zone}_next_irrigation_hours",
                        nh,
                        {
                            "unit_of_measurement": "h",
                            "friendly_name": f"Zone {zone} next irrigation",
                            "engine": "crop-steering-controller",
                        },
                    )
            sys_stat, unsafe, warn, safe = system_safety_status(labels)
            ha_set(
                f"sensor.crop_steering_{px}system_safety_status",
                sys_stat,
                {"unsafe_zones": unsafe, "warning_zones": warn, "safe_zones": safe},
            )
            ha_set(
                f"sensor.crop_steering_{px}app_current_phase",
                ", ".join(f"Z{z}:{pub[z]['phase']}" for z in sorted(pub)),
                {"friendly_name": "Zone Phases"},
            )
            room_held = any(
                d["block"] and "fail-closed" in str(d["block"]) for d in pub.values()
            )
            hardware_fault = self._hardware_fault_block(room)
            ha_set_changed(
                f"sensor.crop_steering_{px}app_status",
                (
                    "error"
                    if room_held or hardware_fault
                    else ("irrigating" if self._busy else "safe_idle")
                ),
                {"engine": "crop-steering-controller", "updated": now.isoformat()},
            )
            self._heartbeat(room, now, hardware_fault)
            fired = [
                f"Z{z} {d['phase']} {d['reason']}"
                for z, d in sorted(pub.items())
                if d["fire"] and not d["block"]
            ]
            held = [
                f"Z{z} {d['phase']} {d['block'] or d['reason']}"
                for z, d in sorted(pub.items())
                if d["block"] or "BLOCK" in d["reason"]
            ]
            # A grow, 4 Nov 2026: probes renamed by a firmware update read nothing for hours, and the room
            # said "all zones in band" between its timer shots. A zone without a reading is never in band.
            blind = [
                f"Z{z} {d['phase']} {self._no_reading_words(room, z, d)}"
                for z, d in sorted(pub.items())
                if d["blind"] and not d["fire"] and not d["block"] and "BLOCK" not in d["reason"]
            ]
            ha_set(
                f"sensor.crop_steering_{px}current_decision",
                (
                    fired[0]
                    if fired
                    else held[0] if held else blind[0] if blind else "Holding, all zones in band"
                )[:255],
                {"fired": fired, "blocked": held, "blind": blind},
            )
            tag = "" if px == "" else f"{room.slug} "
            # A hold is listed once, when it starts, whatever its numbers do meanwhile. Listed every
            # minute, one dry zone in a room switched to Watching only filled the feed within the hour.
            was, room._held = getattr(room, "_held", {}), {}
            for ln in held:
                zone, phase, why = ln.split(" ", 2)
                room._held[zone] = (phase, re.sub(r"[\d.]+", "#", why))
            for ln in fired + [ln for ln in held if was.get(z := ln.split(" ", 1)[0]) != room._held[z]]:
                self._activity.insert(0, f"{now.strftime('%H:%M')} {tag}{ln}"[:120])
            del self._activity[60:]
            ha_set(
                f"sensor.crop_steering_{px}activity_log",
                (self._activity[0] if self._activity else "idle")[:255],
                {
                    "feed": "\n".join(self._activity[:50]),
                    "event_count": len(self._activity),
                },
            )
        except Exception as e:
            log("publish failed", room.slug, e)

    def _publish_cards(self, room, pub, now):
        """The sensors the dashboard's cards for Home Assistant read (cards.py, Settings → Cards): the
        room's next event, what needs someone, and when its reservoir needs refilling. A card never
        stops a room being watered: anything that goes wrong here is logged and the pass carries on."""
        if getattr(room, "setup_active", True) is False:
            return
        try:
            flag = ha_get(room.enable_flag)[0]  # the room's watering switch, read once for both
            self._publish_next_event(room, pub, now, flag)
            self._publish_needs_you(room, pub, flag)
            self._publish_refill_by(room, now)
        except Exception as e:
            log("cards publish failed", room.slug, e)

    def _publish_next_event(self, room, pub, now, flag):
        """sensor.crop_steering_<prefix>next_event: the room's next shot, phase change or lights,
        whichever comes first (cards.next_event), its time the state. A room that is off has none."""
        active = bool(pub)
        watering = active and flag not in (None, "unknown", "unavailable", "") and str(flag).lower() in ON_STATES
        names, group = self._log_names(room), self._valve_group(room)
        statuses, rates = getattr(room, "_statuses", {}) or {}, getattr(room, "_card_rates", {}) or {}
        zones = []
        for zone in room.zones if active else ():
            if group and zone in group[1:]:
                continue  # a one-valve room's first zone decides for them all
            conditions, at = (getattr(room, "_waiting", None) or {}).get(zone, ([], None))
            held = str((statuses.get(zone) or ("",))[0]).startswith("Blocked")
            events = [] if at is None else cards.zone_events(
                conditions, at, rates.get(zone), room.state[zone].get("shots"), watering and not held)
            zones.append(("All zones" if group else names[zone], events))
        lit = self._lights_on(room, now)
        hour = room.lights_off_hour if lit else room.lights_on_hour
        edge = now.replace(hour=0, minute=0, second=0, microsecond=0) + timedelta(hours=float(hour))
        while edge <= now:
            edge += timedelta(days=1)
        event = cards.next_event(zones, (edge, "Lights off" if lit else "Lights on", "P3" if lit else "P0"),
                                 now) if active else None
        ha_set(
            f"sensor.crop_steering_{room.prefix}next_event",
            event["at"].astimezone().isoformat(timespec="seconds") if event else "unknown",
            {
                "friendly_name": "Next event",
                "device_class": "timestamp",
                "icon": "mdi:calendar-clock",
                # what happens, whose, whether its time is predicted from the drying rate, its phase
                "what": event["what"] if event else "Room off",
                "who": event["who"] if event else None,
                "estimate": event["estimate"] if event else False,
                "phase": event["phase"] if event else None,
                "watering": watering,
                "engine": "crop-steering-controller",
            },
        )

    def _publish_needs_you(self, room, pub, flag):
        """sensor.crop_steering_<prefix>needs_you: what needs someone in the room (cards.needs_you), the
        most urgent first, its count the state. That the controller has stopped it can't say: the card
        says that from the heartbeat."""
        active = bool(pub)
        names, statuses = self._log_names(room), getattr(room, "_statuses", {}) or {}
        zones = [
            {"zone": zone, "name": names[zone], "label": (statuses.get(zone) or ("",))[0],
             "vwc_missing": pub[zone]["vwc"] is None,
             # A zone with no EC probe mapped has no EC to miss.
             "ec_missing": pub[zone]["ec"] is None and not self._ec_unmapped(room, zone)}
            for zone in sorted(pub)
        ]
        stock = ha_get(f"sensor.crop_steering_{room.prefix}stock_low")[1] or {}
        tanks = stock.get("tanks") if isinstance(stock.get("tanks"), list) else []
        descriptor = ha_get(f"sensor.crop_steering_{room.prefix}engine_config")[1] or {}
        snapshot = getattr(room, "strategy_snapshot", None) or {}
        items = cards.needs_you(
            zones=zones,
            room_active=active,
            hardware_fault=self._hardware_fault_block(room),
            reservoir_hold=self._watering_held(room) if active and getattr(room, "_res", None) else None,
            strategy_error=snapshot.get("error") if getattr(room, "strategy_required", False) else None,
            switch_missing=room.enable_flag if flag in (None, "unknown", "unavailable", "") else None,
            stock_low=[t for t in tanks if isinstance(t, dict) and t.get("low") is True],
            versions=(descriptor.get("integration_version"), CONTROLLER_VERSION),
        )
        try:  # a version check never stops the room's card being published
            self._versions_alert(descriptor.get("integration_version"), datetime.now())
        except Exception as e:
            log("version check error", room.slug, e)
        ha_set(
            f"sensor.crop_steering_{room.prefix}needs_you",
            len(items),
            {
                "friendly_name": "Needs you",
                "icon": "mdi:alert-circle-outline" if items else "mdi:check-circle-outline",
                # each {"severity": "critical" | "warning" | "info", "title", "detail"}, "zone" on a zone's own
                "notices": items,
                "engine": "crop-steering-controller",
            },
        )

    def _publish_refill_by(self, room, now):
        """sensor.crop_steering_<prefix>refill_needed_by: when the room's reservoir gets down to its
        minimum (cards.refill_estimate), from its level's last REFILL_CARD_HOURS, worked out again every
        REFILL_CARD_S as the dashboard's Reservoir card does. Only for a reservoir whose level is set up.
        Refilled by hand, it says when the reminder to refill comes too."""
        res, reading = room.hw.get("reservoir"), getattr(room, "_res", None) or {}
        plan = reading.get("plan") or {}
        if not res or not res.get("distance") or not 0 < plan.get("full_mm", 0.0) < plan.get("empty_mm", 0.0):
            return
        kept = getattr(room, "_refill_card", None)
        if kept is None or time.monotonic() - kept[0] >= REFILL_CARD_S:
            since = now.astimezone() - timedelta(hours=REFILL_CARD_HOURS)
            unit = {"unit_of_measurement": (ha_get(res["distance"])[1] or {}).get("unit_of_measurement", "")}
            readings = []
            for state, stamp in ha_history(res["distance"], since) or []:
                when = _aware(stamp)
                pct = level_pct(level_mm((state, unit)), plan["full_mm"], plan["empty_mm"])
                if when is not None and pct is not None:
                    readings.append((when.timestamp(), pct))
            current, minimum = reading.get("pct"), reading.get("min") or 0.0
            stamp = now.astimezone().timestamp()
            at, per_day, reason = cards.refill_estimate(readings, current, minimum, stamp)
            hardware = res.get("fresh") and res.get("recirc") and room.hw.get("pump") and res.get("dosers")
            selfish = bool(hardware) and self._on(f"switch.crop_steering_{room.prefix}auto_batches", False)
            remind = plan.get("remind_pct") or 0.0
            remind_at = None
            if remind > minimum and not selfish and current is not None and current > remind:
                remind_at = cards.refill_estimate(readings, current, remind, stamp)[0]

            def shown(value):
                if value is None or value == math.inf:
                    return None
                return datetime.fromtimestamp(value).astimezone().isoformat(timespec="seconds")

            room._refill_card = (time.monotonic(), shown(at), {
                "friendly_name": "Refill needed by",
                "device_class": "timestamp",
                "icon": "mdi:water-sync" if selfish else "mdi:water-alert",
                "level": None if current is None else round(current, 1),
                "minimum": minimum,
                "per_day": None if per_day is None else round(per_day, 1),
                # past 30 days it says "more than 30 days away"; with no time, `reason` says why
                "far": at == math.inf,
                "reason": reason,
                "self_refilling": selfish,
                "remind_pct": remind if remind > minimum and not selfish else None,
                "remind_at": shown(remind_at),
                "engine": "crop-steering-controller",
            })
        ha_set(f"sensor.crop_steering_{room.prefix}refill_needed_by", room._refill_card[1] or "unknown",
               room._refill_card[2])

    def _maybe_notify(self, all_pub, now):
        # The rooms whose "Vitals Notification" switch is on are in the notification. On until
        # switched off, and an integration without the switch counts as on. With every room off none
        # is sent, and the last one goes at once rather than staying up. The report on
        # sensor.f2_control_vitals still has every room. Alerts (_alert) never come this way.
        sending = {
            room.slug
            for room in self.rooms
            if all_pub.get(room.slug)
            and self._on(f"switch.crop_steering_{room.prefix}notify_vitals", True)
        }
        if not sending and self._vitals_up:
            self._vitals_up = not ha_call("persistent_notification", "dismiss", notification_id="f2_vitals")
        if not sending and getattr(self, "_vitals_phone", True):
            self._vitals_phone = not self._vitals_off_phones()
        if (
            self._last_notify
            and (now - self._last_notify).total_seconds() < self.notify_min * 60
        ):
            return
        self._last_notify = now
        any_live = False
        blocks = []
        # A room's name heads its lines only when there is more than one to tell apart; watering
        # switched off is said, watering on is the normal case and is not.
        several = sum(1 for room in self.rooms if all_pub.get(room.slug)) > 1
        for room in self.rooms:
            pub = all_pub.get(room.slug) or {}
            if not pub:
                continue
            on = self._on(room.enable_flag, False)
            any_live = any_live or on
            name = room.slug if room.prefix else self.instance_name
            lines = []
            if several:
                lines.append(name + ("" if on else " (watering off)"))
            elif not on:
                lines.append("Watering off")
            indent = "  " if several else ""
            # "Include Predictions in Notifications": each zone's next step under its line. On until
            # switched off; an integration without the switch counts as on.
            predictions = self._on(f"switch.crop_steering_{room.prefix}notify_predictions", True)
            waiting = getattr(room, "_waiting", None) or {}
            per_plant = ha_get(f"select.crop_steering_{room.prefix}water_today_view")[0] == PER_PLANT
            for z in sorted(pub):
                d = pub[z]
                st = room.state[z]
                mss = self._minutes_since_shot(st, now)
                ago = "never" if mss > 1e8 else f"{mss/60:.1f}h"
                # A reading or peak not known yet is said in words, never a dash.
                vwc = f"VWC {d['vwc']:.0f}%" if d["vwc"] is not None else "no VWC"
                ec = f"EC {d['ec']:.1f}" if d["ec"] is not None else "no EC"
                fc = f" (FC≈{st['peak']:.0f})" if st.get("peak") else ""
                water = f"{st['daily_vol']:.1f}L day"
                if per_plant:  # each plant's share; a zone without a plant count stays in litres
                    plants = self._zone_num(room, z, "plant_count", 0)
                    if plants >= 1 and float(plants).is_integer():
                        ml = st["daily_vol"] * 1000 / plants
                        # As the dashboard reads it: whole mL below a litre, litres to two places from
                        # one up, judged by the mL as shown (999.6 mL is 1.00 L, not "1000 mL").
                        water = f"{ml:.0f} mL/plant day" if round(ml) < 1000 else f"{ml / 1000:.2f} L/plant day"
                # ≈, never ~: Home Assistant shows the notification as Markdown, where the text between
                # two tildes is struck through, from the first zone's peak to the next zone's.
                lines.append(
                    f"{indent}Z{z} {d['phase']}: {vwc} {ec}{fc} | {water} | last {ago}"
                )
                if predictions and z in waiting:
                    upcoming = next_text(*waiting[z])
                    if upcoming:
                        lines.append(f"{indent}Next: {upcoming}")
            blocks.append((room.slug, "\n".join(lines)))
        if not blocks:
            return
        # No clock: the notification shows when it came. A warning still leads.
        head = (
            [f"⚠️ {self._n_defaulted} setpoint(s) missing → engine defaults"]
            if self._n_defaulted
            else []
        )
        msg = "\n".join(head + [block for _slug, block in blocks])
        sent = [block for slug, block in blocks if slug in sending]
        if sent:
            text = "\n".join(head + sent)
            # Under an integration with phone settings it goes to the phones as their vitals setting
            # says, tagged so each one replaces the last. Without them, to the notify_service option.
            self._phone_send("phase-vitals", f"{self.instance_name} vitals", text, kind="vitals")
            self._vitals_phone = True
            if ha_call(
                "persistent_notification",
                "create",
                title=f"{self.instance_name} vitals",
                message=text,
                notification_id="f2_vitals",
            ):
                self._vitals_up = True
        ha_set(
            "sensor.f2_control_vitals",
            now.strftime("%H:%M"),
            {"vitals": msg, "live": any_live},
        )

    def _vitals_off_phones(self):
        """With every room's vitals switched off, their copy goes from the phones too (phase-vitals). One
        kept on an Android phone can't be swiped away. Only under an integration with phone settings.
        True once done, or with nothing to do it with."""
        if self._phone_settings() is None:
            return True
        return self._phone_push("phase-vitals", f"{self.instance_name} vitals", "clear_notification",
                                kind="vitals", clear=True)

    def _log_timezone(self):
        """All phase logic runs on container-local `datetime.now()`. If the Supervisor's TZ
        injection or tzdata is missing, the container is UTC and every lights/dryback/daily-reset
        window silently shifts by the site's offset. Log the effective offset at startup and
        alert if it disagrees with Home Assistant's configured zone."""
        now_local = datetime.now().astimezone()
        off = now_local.utcoffset()
        off_h = off.total_seconds() / 3600.0 if off else 0.0
        log(
            f"timezone: container local {now_local:%Y-%m-%d %H:%M} "
            f"(UTC{off_h:+.1f}h) TZ={os.environ.get('TZ', 'unset')}"
        )
        try:
            r = _S.get(f"{BASE}/config", headers=HDR, timeout=8)
            ha_tz = (r.json() or {}).get("time_zone") if r.status_code == 200 else None
        except Exception:
            ha_tz = None
        if not ha_tz:
            return
        try:
            from zoneinfo import ZoneInfo

            ha_off = datetime.now(ZoneInfo(ha_tz)).utcoffset().total_seconds() / 3600.0
        except Exception as e:  # tzdata missing, unknown zone, etc.
            log("timezone: could not resolve HA zone", ha_tz, e)
            return
        if abs(ha_off - off_h) > 0.01:
            self._alert(
                "tz_mismatch",
                "CS-405",
                "timezone mismatch, the day may be shifted",
                f"The controller app's clock is on UTC{off_h:+.1f}h, but Home Assistant is set to "
                f"{ha_tz} (UTC{ha_off:+.1f}h). Lights on and off, dryback and the daily reset all go "
                "by the app's clock, so the whole grow-day is shifted by the difference. Update or "
                "rebuild the controller app. If it stays, check the time zone under Settings → "
                "System → General, then restart the app, which checks this only as it starts.",
            )
        else:
            log(f"timezone: matches Home Assistant ({ha_tz})")

    def _watchdog_on(self):
        """Switch on this app's own Watchdog, once. With it the Supervisor starts the app again when it
        crashes, and the next start switches off what an interrupted shot left on. It is off on a new
        install, and a controller that crashed then stayed down until somebody noticed.

        Once: a mark beside state.json says it has been seen to, so a Watchdog somebody switches off
        later stays off. Every app may read and set its own page with the token it has."""
        mark = os.path.join(os.path.dirname(self._state_path), "watchdog_seen_to")
        if SUPERVISOR is None or not TOKEN or os.path.exists(mark):
            return
        try:
            r = _S.get(f"{SUPERVISOR}/addons/self/info", headers=HDR, timeout=8)
            r.raise_for_status()
            if not r.json()["data"]["watchdog"]:
                r = _S.post(f"{SUPERVISOR}/addons/self/options", headers=HDR, json={"watchdog": True}, timeout=8)
                r.raise_for_status()
                log("this app's Watchdog is now on: Home Assistant starts it again if it ever crashes. "
                    "Switched off under Settings → Apps → PHASE Controller, it stays off")
            with open(mark, "w"):
                pass
        except Exception as e:  # the next start tries again
            log("this app's Watchdog could not be checked, so see that it is on under Settings → Apps → "
                f"PHASE Controller: {e}")

    def run(self):
        log(
            f"PHASE Controller {CONTROLLER_VERSION} starting | rooms",
            ", ".join(r.slug for r in self.rooms),
            "| notify",
            self.notify_service or "(none)",
            f"| loop {self.loop_seconds:.0f}s",
        )
        log("token present:", bool(TOKEN), "| base:", BASE)
        self._log_timezone()
        self._watchdog_on()
        while True:
            try:
                self.loop_once(datetime.now())
            except Exception as e:
                log("loop error", e)
            self._wait_for_next_pass()


if __name__ == "__main__":
    Controller().run()
