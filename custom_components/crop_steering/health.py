"""Setup health checks, surfaced as Home Assistant Repairs.

Runs shortly after setup and every few minutes, per room (config entry). Each problem becomes
an actionable card in Settings -> Repairs with a plain-language description; it clears itself
when fixed. Read-only (never changes config or hardware).

Two of the cards also go to the phones (phone_notifications.py), because their cause keeps the
controller app from sending anything itself: the app not running (CS-602), and the kill switch it
checks gone missing (CS-601)."""

from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone

from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.helpers import issue_registry as ir

from .const import DOMAIN, PRODUCT_NAME, REPAIRS_DOCS_URL
from .room import room_prefix

_LOGGER = logging.getLogger(__name__)

_DEFAULT_KILL_SWITCH = "input_boolean.f2_control_enabled"
_STALE_MIN = 10
_DEAD = ("unavailable", "unknown", "none", "")
ISSUE_IDS = (
    "kill_switch_missing",
    "engine_offline",
    "zone_no_sensor",
    "fused_sensor_unavailable",
    "strategy_hold",
    "strategy_degraded",
    "entities_moved",
    # Raised and cleared by stock_api.py, not by the checks here; listed so every card this
    # integration can show is in one place.
    "stock_low",
)
# The platforms whose entities the controller reads by exact id and has no other way to find.
# Fused sensors are left out: the controller tolerates their legacy naming and an add-on option
# can map them. The descriptor is found by scanning; the heartbeat is the controller's own.
_READ_BY_ID = ("number", "switch", "select")
_MOVED_SHOWN = 6

# The cards pushed to the phones, as urgent alerts tagged phase-{issue id}.
PHONE_CARDS = ("kill_switch_missing", "engine_offline")
# After the room sets up (Home Assistant starting or updating), the app needs a minute or two to
# report again and Home Assistant to load every helper. No card reaches a phone in this time.
_PHONE_QUIET = timedelta(minutes=15)
# How long a cause lasts before its card reaches a phone, so a restart's moment never does.
_PHONE_AFTER = timedelta(minutes=15)
# An app that said it stopped (its heartbeat reads "stopped") is most often being updated or
# restarted, which takes minutes. Its card waits longer.
_PHONE_AFTER_STOPPED = timedelta(minutes=30)
# Again each hour while the cause lasts.
_PHONE_AGAIN = timedelta(hours=1)
# The checks run every 5 minutes, and one that comes a moment early still counts as on time.
_PHONE_EARLY = timedelta(seconds=30)


def _iid(base: str, slug: str) -> str:
    """Per-room issue id so rooms don't clobber each other's Repairs cards."""
    return base if slug in ("", "default") else f"{base}_{slug}"


def heartbeat_id(entry: ConfigEntry) -> str:
    """The room's heartbeat, which the controller posts every minute."""
    return f"sensor.{DOMAIN}_{room_prefix(entry)}ai_heartbeat"


def offline_raised(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Whether CS-602 is up for the room."""
    slug = entry.data.get("room_slug", "default")
    issue = ir.async_get(hass).async_get_issue(DOMAIN, _iid("engine_offline", slug))
    return issue is not None and issue.active


def clear_all(hass: HomeAssistant, slug: str = "default") -> None:
    """Remove a room's crop-steering Repairs issues (on unload)."""
    for base in ISSUE_IDS:
        ir.async_delete_issue(hass, DOMAIN, _iid(base, slug))


def _issue(hass, present, issue_id, severity, placeholders=None):
    """Create the issue when `present` is True, otherwise clear it."""
    if present:
        ir.async_create_issue(
            hass,
            DOMAIN,
            issue_id,
            is_fixable=False,
            severity=severity,
            translation_key=_base_key(issue_id),
            translation_placeholders=placeholders or {},
            learn_more_url=REPAIRS_DOCS_URL,
        )
    else:
        ir.async_delete_issue(hass, DOMAIN, issue_id)


def _base_key(issue_id: str) -> str:
    """Map a per-room issue id back to its base translation key."""
    for base in ISSUE_IDS:
        if issue_id == base or issue_id.startswith(base + "_"):
            return base
    return issue_id


def _kill_switch(hass: HomeAssistant, prefix: str) -> str:
    """Resolve the kill-switch entity id this room's engine actually uses.

    Best source: the running engine itself — it publishes its configured ``enable_flag``
    on the room's heartbeat sensor, which covers a custom add-on ``enable_flag`` option.
    Fallbacks: the room's engine_config descriptor, then the per-room engine_enabled
    switch (named rooms) or the documented default (default room).

    Except while the engine is BEHIND: its heartbeat reports an older ``setup_revision`` than the
    room publishes. It then holds every zone until it adopts the new setup, and adopting moves it
    to the descriptor's flag, so the flag it names is the one being left behind. That is every
    first install where the controller app was started before the integration was set up: the
    app's shipped option names input_boolean.f2_control_enabled, a fresh install never creates
    it, and this check used to send a new operator off to create a second kill switch that the
    room would never use.
    """
    hb = hass.states.get(f"sensor.{DOMAIN}_{prefix}ai_heartbeat")
    desc = hass.states.get(f"sensor.{DOMAIN}_{prefix}engine_config")
    beat = (getattr(hb, "attributes", {}) or {}) if hb is not None else {}
    room = (getattr(desc, "attributes", {}) or {}) if desc is not None else {}
    have, want = beat.get("setup_revision"), room.get("setup_revision")
    behind = type(have) is int and type(want) is int and want > have
    if beat.get("enable_flag") and not (behind and room.get("enable_flag")):
        return beat["enable_flag"]
    if room.get("enable_flag"):
        return room["enable_flag"]
    if prefix:
        return f"switch.{DOMAIN}_{prefix}engine_enabled"
    return _DEFAULT_KILL_SWITCH


def _strategy_hold(plan, heartbeat):
    """Why the room's grow-strategy plan is holding the steering of its zones -> (reason,
    severity), or (None, None). The controller then waters those zones only with emergency
    and watchdog shots. `heartbeat` is None when the controller is offline (that
    has its own issue)."""
    attrs = (getattr(plan, "attributes", {}) or {}) if plan is not None else {}
    if plan is not None and plan.state == "error":
        return attrs.get("error") or "the plan is in error", ir.IssueSeverity.ERROR
    beat = (getattr(heartbeat, "attributes", {}) or {}) if heartbeat is not None else {}
    if beat.get("strategy_error"):
        return beat["strategy_error"], ir.IssueSeverity.ERROR
    if plan is not None and plan.state in ("active", "disarming"):
        waiting = [
            f"zone {row.get('zone_id')} ({row.get('status')})"
            for row in attrs.get("zones") or []
            if isinstance(row, dict) and row.get("status") != "active"
        ]
        if waiting:
            return (
                "not scheduled today: " + ", ".join(waiting),
                ir.IssueSeverity.WARNING,
            )
    return None, None


def moved_entities(hass: HomeAssistant, entry: ConfigEntry) -> list[tuple[str, str]]:
    """This room's entities that are not where the controller reads them -> [(now, expected)].

    The controller and the dashboard find a setting by its exact entity id
    (`number.crop_steering_<room>zone_1_plant_count`). Home Assistant keeps whatever id an entity
    was first registered under, so a room created by stale code, an id edited in Settings, or a
    collision that left `..._2` behind, leaves the setting somewhere nothing looks: the controller
    runs on its built-in default and says only "setpoint entities missing".

    Reported only when the expected id holds NOTHING (no state, no registry entry). An install
    that works has its entities at these ids already, so this stays quiet there; and nothing is
    renamed for the operator, because an id they chose on purpose is theirs to keep.
    """
    from homeassistant.helpers import entity_registry as er

    registry = er.async_get(hass)
    prefix = room_prefix(entry)
    head = f"{DOMAIN}_{entry.entry_id}_"
    moved = []
    for item in er.async_entries_for_config_entry(registry, entry.entry_id):
        if item.domain not in _READ_BY_ID or not str(item.unique_id).startswith(head):
            continue
        expected = f"{item.domain}.{DOMAIN}_{prefix}{item.unique_id[len(head):]}"
        if (
            item.entity_id != expected
            and registry.async_get(expected) is None
            and hass.states.get(expected) is None
        ):
            moved.append((item.entity_id, expected))
    return sorted(moved)


def _check_moved(hass: HomeAssistant, entry: ConfigEntry, slug: str) -> None:
    try:
        moved = moved_entities(hass, entry)
    except (
        Exception
    ) as e:  # a registry this cannot read is no reason to skip the other checks
        _LOGGER.debug("moved-entity check skipped: %s", e)
        return
    shown = "\n".join(
        f"- `{now}` should be `{expected}`" for now, expected in moved[:_MOVED_SHOWN]
    )
    more = len(moved) - _MOVED_SHOWN
    _issue(
        hass,
        bool(moved),
        _iid("entities_moved", slug),
        ir.IssueSeverity.WARNING,
        {
            "count": str(len(moved)),
            "entities": shown + (f"\n- and {more} more" if more > 0 else ""),
        },
    )


def phone_watch(hass: HomeAssistant, entry: ConfigEntry, now=None) -> dict:
    """This room's record for its phone pushes, of when it set up and when each card's cause was
    first seen. Made at setup (__init__.py), else by the room's first check."""
    watches = hass.data.setdefault(DOMAIN, {}).setdefault("_phone_watch", {})
    if entry.entry_id not in watches:
        watches[entry.entry_id] = {
            "started": now or datetime.now(timezone.utc),
            "seen": {},
        }
    return watches[entry.entry_id]


def phone_due(now, started, since, pushed, after) -> bool:
    """PURE. Whether a card whose cause has lasted since `since` goes to the phones at `now`.

    Never within 15 minutes of the room setting up (`started`). The first push once the cause has
    lasted `after`, then a reminder each hour after the last (`pushed`, None while none of this
    card is on the phones). After a restart that hour runs on from the push before it.
    """
    if now - started < _PHONE_QUIET - _PHONE_EARLY:
        return False
    if pushed is not None:
        return now - pushed >= _PHONE_AGAIN - _PHONE_EARLY
    return now - since >= after - _PHONE_EARLY


def _offline_cause(hb):
    """When CS-602's cause began and how long it lasts before a push, as (since, after). It began
    at the app's last report while its heartbeat is there. While the heartbeat is missing `since`
    is None, and the check that first found it missing counts. A last report that said the app
    stopped waits longer."""
    if hb is None:
        return None, _PHONE_AFTER
    since = hb.last_updated if isinstance(hb.last_updated, datetime) else None
    stopped = str(hb.state).lower() == "stopped"
    return since, _PHONE_AFTER_STOPPED if stopped else _PHONE_AFTER


def _room_name(hass: HomeAssistant, entry: ConfigEntry) -> str | None:
    """The room's name for its pushes where the installation has more than one room, each of which
    sends these cards in the same words. None for an installation of one room."""
    if len(hass.config_entries.async_entries(DOMAIN)) < 2:
        return None
    data = {**(entry.data or {}), **(getattr(entry, "options", None) or {})}
    return data.get("room_name") or data.get("name") or getattr(entry, "title", None)


async def _push_card(hass, manager, tag, base, placeholders, room, now) -> None:
    """Push a card to the phones in its own words, the title and description Repairs shows. In an
    installation of several rooms, the room's name takes the place of the product's at the start
    of the title, as the controller app's alerts name it."""
    try:
        from homeassistant.helpers.translation import async_get_translations

        words = await async_get_translations(
            hass, hass.config.language, "issues", [DOMAIN]
        )
        key = f"component.{DOMAIN}.issues.{base}"
        title, message = words.get(f"{key}.title"), words.get(f"{key}.description")
        if not title or not message:
            _LOGGER.warning("The %s card has no words to push to the phones", base)
            return
        for name, value in placeholders.items():
            title = title.replace(f"{{{name}}}", str(value))
            message = message.replace(f"{{{name}}}", str(value))
        if room:
            lead = f"{PRODUCT_NAME}: "
            title = f"{room}: {title[len(lead):] if title.startswith(lead) else title}"
        await manager.async_raise_card(tag, title, message, now)
    except Exception as error:  # said in the log, and tried again at the next check
        _LOGGER.warning("The %s card was not pushed to the phones: %s", base, error)


async def _clear_card(manager, tag) -> None:
    try:
        await manager.async_clear_card(tag)
    except Exception as error:  # pragma: no cover - defensive
        _LOGGER.warning("%s was not taken off the phones: %s", tag, error)


def _phone(hass: HomeAssistant, entry: ConfigEntry, slug: str, now, causes) -> None:
    """Push CS-601 and CS-602 to the phones once their cause has lasted, again each hour while it
    lasts, and take them off the phones once it ends.

    `causes` gives each card's cause as (since, after, placeholders) while it lasts, else None.
    `since` is when it began, where that is known, and otherwise the check that first found it.
    """
    manager = hass.data.get(DOMAIN, {}).get("_phone_notifications")
    if manager is None:
        return
    watch = phone_watch(hass, entry, now)
    for base, cause in causes.items():
        issue_id = _iid(base, slug)
        tag = f"phase-{issue_id}"
        if cause is None:
            watch["seen"].pop(issue_id, None)
            if tag in manager.pushed:
                hass.async_create_task(_clear_card(manager, tag))
            continue
        since, after, placeholders = cause
        seen = watch["seen"].setdefault(issue_id, now)
        if phone_due(
            now, watch["started"], since or seen, manager.pushed.get(tag), after
        ):
            hass.async_create_task(
                _push_card(
                    hass,
                    manager,
                    tag,
                    base,
                    placeholders,
                    _room_name(hass, entry),
                    now,
                )
            )


def run_health_check(hass: HomeAssistant, entry: ConfigEntry, now=None) -> None:
    """Evaluate one room's setup health and create/clear its Repairs issues."""
    now = now or datetime.now(timezone.utc)
    try:
        prefix = room_prefix(entry)
        slug = entry.data.get("room_slug", "default")
        zones = entry.data.get("zones", {}) or {}
        # Before the room-off stand-down: this is a fault of the setup, not of a room that is
        # resting, and it is best found before the room is switched on.
        _check_moved(hass, entry, slug)

        # Room switched OFF (nothing growing): unplugged probes and an idle engine are expected,
        # so clear this room's issues and stand down. A missing switch (older install) means ON.
        room = hass.states.get(f"switch.{DOMAIN}_{prefix}room_active")
        if room is not None and str(room.state).lower() == "off":
            for base in ISSUE_IDS:
                # Stock runs low whether or not anything grows, and only its own store
                # raises that card again.
                if base not in ("entities_moved", "stock_low"):
                    _issue(hass, False, _iid(base, slug), ir.IssueSeverity.WARNING)
            # Nor does a phone hear of them, and one still on the phones is taken off.
            _phone(hass, entry, slug, now, dict.fromkeys(PHONE_CARDS))
            return

        # Kill switch + engine heartbeat are per-room: the engine drives EVERY configured
        # room, each with its own kill switch and prefixed heartbeat. Resolve them per room
        # so a custom default kill switch and additional rooms are all monitored.
        kill = _kill_switch(hass, prefix)
        kill_missing = hass.states.get(kill) is None
        # The card names the switch, because what to do differs by which one it is.
        _issue(
            hass,
            kill_missing,
            _iid("kill_switch_missing", slug),
            ir.IssueSeverity.ERROR,
            {"switch": kill},
        )
        hb = hass.states.get(heartbeat_id(entry))
        offline = hb is None
        if hb is not None:
            try:
                age_min = (now - hb.last_updated).total_seconds() / 60.0
                offline = age_min > _STALE_MIN or str(hb.state).lower() in _DEAD
            except Exception:  # pragma: no cover - defensive
                offline = False
        _issue(hass, offline, _iid("engine_offline", slug), ir.IssueSeverity.WARNING)
        _phone(
            hass,
            entry,
            slug,
            now,
            {
                "kill_switch_missing": (
                    (None, _PHONE_AFTER, {"switch": kill}) if kill_missing else None
                ),
                "engine_offline": (*_offline_cause(hb), {}) if offline else None,
            },
        )

        # A zone with no VWC sensor mapped -> it can't be steered.
        no_sensor = []
        for zid, zc in zones.items():
            vwc = zc.get("vwc_sensors") or [
                s for s in (zc.get("vwc_front"), zc.get("vwc_back")) if s
            ]
            if not vwc:
                no_sensor.append(str(zid))
        _issue(
            hass,
            bool(no_sensor),
            _iid("zone_no_sensor", slug),
            ir.IssueSeverity.WARNING,
            {"zones": ", ".join(no_sensor)},
        )

        # A fused per-zone sensor (this room's namespace) reads unavailable.
        dead = []
        for zid in zones:
            st = hass.states.get(f"sensor.crop_steering_{prefix}vwc_zone_{zid}")
            if st is not None and str(st.state).lower() in _DEAD:
                dead.append(str(zid))
        _issue(
            hass,
            bool(dead),
            _iid("fused_sensor_unavailable", slug),
            ir.IssueSeverity.WARNING,
            {"zones": ", ".join(dead)},
        )

        # Every hold of the room's grow-strategy plan, and a plan running on its last snapshot.
        plan = hass.states.get(f"sensor.{DOMAIN}_{prefix}strategy_plan")
        reason, severity = _strategy_hold(plan, None if offline else hb)
        _issue(
            hass,
            bool(reason),
            _iid("strategy_hold", slug),
            severity or ir.IssueSeverity.WARNING,
            {"reason": str(reason or "")},
        )
        degraded = (getattr(plan, "attributes", {}) or {}).get("degraded_reason")
        _issue(
            hass,
            bool(degraded),
            _iid("strategy_degraded", slug),
            ir.IssueSeverity.WARNING,
            {"reason": str(degraded or "")},
        )
    except Exception as e:  # pragma: no cover - never let a health check break setup
        _LOGGER.debug("health check skipped: %s", e)
