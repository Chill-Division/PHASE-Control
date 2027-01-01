"""Which phones PHASE Control's notifications reach, and which notifications reach them.

The controller app sent every alert to the one notify service in its options, and sent it again
every 30 minutes while its cause lasted. One grow's last 72 hours before this had 77 alerts, 71 of them
CS-101 and none urgent. A phone that buzzes that often is a phone nobody reads, and the alert that
matters goes unseen with the rest.

One set of settings serves the whole installation, chosen in the dashboard's Settings and kept
here. `level` is everything, urgent (only the codes marked urgent in docs/error-codes.json) or off.
`phones` are the notify services to send to, several allowed. With none chosen, a push goes to the
app's own notify service, which the app passes with every push (`fallback`). The last one it
passed is remembered (`app_phone`), so the integration's own pushes reach it too. `critical` makes
an urgent push ring through silent mode (an iPhone's critical alert, Android's alarm stream).
`vitals` sends the vitals summary to the phones as well, on everything and on urgent. On Android,
`vitals_sticky` keeps the vitals notification on the screen, updated in place.

Every push goes through one sender, `crop_steering.phone_push`, which applies the settings. The app
sends its alerts and vitals through it, and the integration its CS-601 and CS-602 Repairs cards
(health.py), which the app can't send about itself. Each room's descriptor publishes the settings
as `phone_notifications`, with the phones Home Assistant knows (`choices`). That attribute is how
the app and the dashboard know this integration has them. An app paired with an integration
without it sends its notifications as it always did.

A push can carry a button of its own (`press`), which a phone signed in to the Home Assistant app
shows under it. The app gives its leak check's warnings (CS-708, CS-710) the room's Clear Leak Warning
(button.py). Tapping it on the phone presses that button, which the app reads, so the warning can be
cleared where it is read. A push can only press a room's Clear Leak Warning, and the published
settings say so (`press`), so the app never offers a button to an integration without them.
"""

from __future__ import annotations

import asyncio
import logging
import re
from datetime import datetime, timezone

from .const import DOMAIN
from .room import room_prefix
from .setup_panel import address

_LOGGER = logging.getLogger(__name__)

STORAGE_KEY = f"{DOMAIN}.phone_notifications"
STORAGE_VERSION = 1
SERVICES = ("phone_notifications_save", "phone_push", "phone_test")
# Sent when what the descriptors publish changes: a save, the app's phone, a phone signed in to the
# Home Assistant app or out of it. Every room's descriptor publishes the settings again.
SIGNAL = f"{DOMAIN}_phone_notifications"

LEVELS = ("everything", "urgent", "off")
KINDS = ("alert", "vitals")
SWITCHES = ("critical", "vitals", "vitals_sticky")
DEFAULTS = {
    "level": "everything",
    "phones": [],
    "critical": False,
    "vitals": True,
    "vitals_sticky": False,
}
# Why a push went to no phone (phone_push's `skipped`).
SKIPPED_OFF = "off"
SKIPPED_NOT_URGENT = "not_urgent"
SKIPPED_VITALS_OFF = "vitals_off"
SKIPPED_NO_PHONE = "no_phone"

# A notify service as Home Assistant names it (notify.x), or as the app's option writes it
# (notify/x).
_NOTIFY = re.compile(r"^notify[./]([a-z0-9_]+)$")
# Each phone signed in to the Home Assistant app has a notify service, mobile_app_ and the phone's
# name. Only these read the tag, the group and the rest of `data`.
MOBILE = "mobile_app_"
# Groups PHASE Control's notifications together on the phone.
GROUP = "phase-control"
CLEAR = "clear_notification"
# A push's own button (`press`), which says PRESS_TITLE on the phone. When it is tapped, the Home
# Assistant app sends NOTIFICATION_ACTION with the action the push gave it, which is PRESS followed by
# the button to press. Only a room's Clear Leak Warning may be pressed this way (pressable).
NOTIFICATION_ACTION = "mobile_app_notification_action"
PRESS = "phase_press:"
PRESS_TITLE = "Clear warning"
PRESSABLE = "clear_leak_warning"
# The controller app's tag for its vitals summary, one notification that each summary updates.
VITALS_TAG = "phase-vitals"
TEST_TAG = "phase-test"
TEST_TITLE = "PHASE Control test"
TEST_MESSAGE = (
    "This is how an urgent notification from PHASE Control arrives on this phone."
)
TEST_CRITICAL = (
    " It sounds even with the phone on silent, where the phone's settings let the Home "
    "Assistant app do that."
)


def notify_id(value) -> str | None:
    """A notify service as notify.x, from notify.x or notify/x. None for anything else, a service
    of another domain included."""
    match = _NOTIFY.match(value.strip().lower()) if isinstance(value, str) else None
    return f"notify.{match[1]}" if match else None


def is_phone(service: str) -> bool:
    """Whether a notify service is a phone's own (mobile_app), which reads `data`."""
    return service.startswith(f"notify.{MOBILE}")


def clean(data) -> dict:
    """The five settings from a stored record, each one missing or unreadable at its default."""
    data = data if isinstance(data, dict) else {}
    phones: list[str] = []
    for phone in data.get("phones") if isinstance(data.get("phones"), list) else []:
        service = notify_id(phone)
        if service and service not in phones:
            phones.append(service)
    return {
        "level": data["level"] if data.get("level") in LEVELS else DEFAULTS["level"],
        "phones": phones,
        **{
            key: data[key] if isinstance(data.get(key), bool) else DEFAULTS[key]
            for key in SWITCHES
        },
    }


def _system(name) -> str | None:
    """iOS or Android, from a phone's registration (`os_name`). None for anything else, such as
    a Mac or a registration that does not say."""
    text = str(name or "").strip().casefold()
    if text in ("ios", "ipados"):
        return "iOS"
    return "Android" if text == "android" else None


def choices(hass) -> list[dict]:
    """The phones signed in to the Home Assistant app, each by its notify service, with the name
    and the system its registration gave. Sorted by name."""
    from homeassistant.util import slugify

    registered = {}
    for entry in hass.config_entries.async_entries("mobile_app"):
        data = getattr(entry, "data", None) or {}
        name = data.get("device_name") or getattr(entry, "title", "") or ""
        if name:
            # The service Home Assistant's notify makes for the phone, named as it names it.
            registered[slugify(f"{MOBILE}{name}")] = (
                name,
                _system(data.get("os_name")),
            )
    found = []
    for service in hass.services.async_services_for_domain("notify"):
        if service.startswith(MOBILE):
            name, system = registered.get(service, (service[len(MOBILE) :], None))
            found.append({"service": f"notify.{service}", "name": name, "os": system})
    return sorted(
        found, key=lambda choice: (choice["name"].casefold(), choice["service"])
    )


def _when(value) -> datetime | None:
    """A stored time, as an aware datetime. None when it can't be read."""
    try:
        when = datetime.fromisoformat(value)
    except (TypeError, ValueError):
        return None
    return when if when.tzinfo else when.replace(tzinfo=timezone.utc)


def pressable(hass) -> set[str]:
    """The buttons a push's own button may press: each room's Clear Leak Warning, by the entity id the
    controller app reads it by."""
    return {
        f"button.{DOMAIN}_{room_prefix(entry)}{PRESSABLE}"
        for entry in hass.config_entries.async_entries(DOMAIN)
    }


def _message(title: str, message: str, data: dict | None) -> dict:
    """What a notify service is called with. `data` goes to phones only. Any other notify service
    gets the title and the message, and nothing it may not read."""
    return {"title": title, "message": message, **({"data": data} if data else {})}


class PhoneNotifications:
    """The installation's one record of its phone notifications, and the one sender."""

    def __init__(self, hass, store=None) -> None:
        if store is None:
            from homeassistant.helpers.storage import Store

            store = Store(hass, STORAGE_VERSION, STORAGE_KEY)
        self.hass = hass
        self.store = store
        self.settings = clean(None)
        self.app_phone: str | None = None
        # The integration's own pushes (CS-601, CS-602) that are still on the phones, by tag, with
        # when each was last sent. Kept with the settings, so one whose cause ends after a restart
        # is still taken off the phones, and its hourly reminder keeps its hour.
        self.pushed: dict[str, datetime] = {}
        self.lock = asyncio.Lock()

    async def async_init(self) -> None:
        data = await self.store.async_load()
        data = data if isinstance(data, dict) else {}
        self.settings = clean(data)
        self.app_phone = notify_id(data.get("app_phone"))
        pushed = data.get("pushed") if isinstance(data.get("pushed"), dict) else {}
        self.pushed = {
            tag: when
            for tag, when in ((tag, _when(value)) for tag, value in pushed.items())
            if isinstance(tag, str) and when is not None
        }

    def published(self) -> dict:
        """The settings as each room's descriptor publishes them, and as a save returns them. `press`
        tells the controller app that a push may carry a button of its own."""
        return {
            **self.settings,
            "phones": list(self.settings["phones"]),
            "app_phone": self.app_phone,
            "choices": choices(self.hass),
            "press": True,
        }

    def phones(self) -> list[str]:
        """The phones a push goes to, those chosen in Settings, else the app's own notify
        service."""
        chosen = list(self.settings["phones"])
        return chosen or ([self.app_phone] if self.app_phone else [])

    async def _write(self) -> None:
        await self.store.async_save(
            {
                **self.settings,
                "app_phone": self.app_phone,
                "pushed": {tag: when.isoformat() for tag, when in self.pushed.items()},
            }
        )

    def _changed(self, changes) -> dict:
        """The settings with `changes` made, each one checked. Raises ValueError for one that
        can't be saved, and nothing is saved then."""
        settings = {**self.settings, "phones": list(self.settings["phones"])}
        for key, value in dict(changes).items():
            if key == "level":
                if value not in LEVELS:
                    raise ValueError(
                        f"The level is everything, urgent or off, not {value!r}"
                    )
            elif key == "phones":
                value = self._chosen(value)
            elif key in SWITCHES:
                if not isinstance(value, bool):
                    raise ValueError(f"{key} is true or false, not {value!r}")
            else:
                raise ValueError(f"{key!r} is not a phone notification setting")
            settings[key] = value
        return settings

    def _chosen(self, phones) -> list[str]:
        """The phones to send to, each a notify service of this Home Assistant, once. One already
        chosen may stay while its service is away (Home Assistant still starting, or the phone
        signed out of its app), so the other settings can still be saved."""
        if not isinstance(phones, list):
            raise ValueError("The phones are a list of notify services")
        chosen: list[str] = []
        for phone in phones:
            service = notify_id(phone)
            if service is None:
                raise ValueError(f"{phone!r} is not a notify service (notify.x)")
            known = service in self.settings["phones"]
            name = service.split(".", 1)[1]
            if not known and not self.hass.services.has_service("notify", name):
                raise ValueError(f"Home Assistant has no notify service {service}")
            if service not in chosen:
                chosen.append(service)
        return chosen

    async def save(self, changes) -> dict:
        """Save any of the five settings, and publish them to every room. A phone the vitals
        summary stops going to has it taken off (_vitals_off)."""
        from homeassistant.helpers.dispatcher import async_dispatcher_send

        async with self.lock:
            before, sticky = self._vitals_phones(), self.settings["vitals_sticky"]
            self.settings = self._changed(changes)
            await self._write()
            after = self._vitals_phones()
        # No longer sticky, so every phone's copy goes, and the next summary comes as an ordinary
        # one.
        unstuck = sticky and not self.settings["vitals_sticky"]
        self._vitals_off([phone for phone in before if unstuck or phone not in after])
        async_dispatcher_send(self.hass, SIGNAL)
        return self.published()

    async def remember_app_phone(self, fallback) -> None:
        """The app's own notify service, as it passed it with a push (`fallback`). None when it
        passed none, or one that is not a notify service. While no phone is chosen, the vitals
        summary goes to it from now on, and is taken off the one before (_vitals_off).
        """
        from homeassistant.helpers.dispatcher import async_dispatcher_send

        phone = notify_id(fallback)
        if phone == self.app_phone:
            return
        async with self.lock:
            before = self._vitals_phones()
            self.app_phone = phone
            await self._write()
            after = self._vitals_phones()
        self._vitals_off([old for old in before if old not in after])
        async_dispatcher_send(self.hass, SIGNAL)

    def _vitals_phones(self) -> list[str]:
        """The phones the vitals summary goes to, none on Off or with the vitals off."""
        going = self.settings["level"] != "off" and self.settings["vitals"]
        return self.phones() if going else []

    def _vitals_off(self, phones) -> None:
        """Take the vitals summary off phones it no longer goes to. On Android a sticky one can't
        be swiped away, and an ordinary one would stay with the last summary it had. Only a
        phone's own service can take it off, and only one Home Assistant still has. Sent
        alongside, so a save never waits on a phone."""
        phones = [
            phone
            for phone in phones
            if is_phone(phone)
            and self.hass.services.has_service("notify", phone.split(".", 1)[1])
        ]
        if phones:
            self.hass.async_create_task(
                self._send(
                    phones,
                    lambda phone: {"message": CLEAR, "data": {"tag": VITALS_TAG}},
                )
            )

    def _data(
        self,
        tag: str,
        *,
        urgent: bool = False,
        vitals: bool = False,
        press: str | None = None,
    ) -> dict:
        """What a phone is sent with the message: the tag a later push replaces it by, the group,
        and where a tap goes. An urgent alert arrives at once, and rings through silent mode when
        `critical` is on. The vitals summary alerts only when it first arrives. With `press`, the
        alert has a button that presses that one."""
        opens = address(self.hass)  # a tap opens the dashboard
        data = {"tag": tag, "group": GROUP, "url": opens, "clickAction": opens}
        if press:
            data["actions"] = [{"action": f"{PRESS}{press}", "title": PRESS_TITLE}]
        if urgent:
            data.update({"ttl": 0, "priority": "high"})
            if self.settings["critical"]:
                data.update(
                    {
                        "channel": "alarm_stream",
                        "push": {
                            "sound": {"name": "default", "critical": 1, "volume": 1.0},
                            "interruption-level": "critical",
                        },
                    }
                )
        if vitals:
            data.update({"alert_once": True, "push": {"interruption-level": "passive"}})
            if self.settings["vitals_sticky"]:
                data.update({"persistent": True, "sticky": True})
        return data

    async def _send(self, phones, build) -> tuple[list[str], list[dict]]:
        """Call each phone's notify service with `build(phone)`, all at once. Returns the phones
        it went to, and each one that failed with why."""

        async def one(phone):
            await self.hass.services.async_call(
                "notify", phone.split(".", 1)[1], build(phone), blocking=True
            )

        results = await asyncio.gather(
            *(one(p) for p in phones), return_exceptions=True
        )
        sent: list[str] = []
        failed: list[dict] = []
        for phone, result in zip(phones, results):
            if isinstance(result, BaseException):
                _LOGGER.warning("Phone notification to %s not sent: %s", phone, result)
                failed.append(
                    {"phone": phone, "error": str(result) or type(result).__name__}
                )
            else:
                sent.append(phone)
        return sent, failed

    def _skipped(self, phones, *, urgent: bool, kind: str) -> str | None:
        """Why a push goes to no phone, or None when it goes."""
        level = self.settings["level"]
        if level == "off":
            return SKIPPED_OFF
        if kind == "vitals":
            if not self.settings["vitals"]:
                return SKIPPED_VITALS_OFF
        elif level == "urgent" and not urgent:
            return SKIPPED_NOT_URGENT
        return None if phones else SKIPPED_NO_PHONE

    async def push(
        self,
        title: str,
        message: str,
        tag: str,
        *,
        urgent: bool = False,
        kind: str = "alert",
        clear: bool = False,
        press: str | None = None,
    ) -> dict:
        """Send one notification to the phones, as the settings allow, or take the one with `tag`
        off them (`clear`, at any level). Returns {"sent": [...], "skipped": why or None}.

        `kind` decides what is sent. An alert is urgent or not, and the vitals summary never is.
        `press` gives an alert a button that presses that one, a room's Clear Leak Warning. Any other
        is left off, and the alert still goes.
        """
        if kind not in KINDS:
            raise ValueError(f"The kind is alert or vitals, not {kind!r}")
        phones = self.phones()
        if clear:
            # Only a phone's own service can take a notification off it. Any other would show
            # the words "clear_notification".
            phones = [phone for phone in phones if is_phone(phone)]
            sent, _failed = await self._send(
                phones, lambda phone: {"message": CLEAR, "data": {"tag": tag}}
            )
            return {"sent": sent, "skipped": None if phones else SKIPPED_NO_PHONE}
        skipped = self._skipped(phones, urgent=urgent, kind=kind)
        if skipped:
            return {"sent": [], "skipped": skipped}
        if press is not None and (kind != "alert" or press not in pressable(self.hass)):
            _LOGGER.warning(
                "A phone notification's button can only press a room's Clear Leak Warning, "
                "not %s. It went without one",
                press,
            )
            press = None
        data = self._data(
            tag,
            urgent=urgent and kind == "alert",
            vitals=kind == "vitals",
            press=press,
        )
        sent, _failed = await self._send(
            phones,
            lambda phone: _message(title, message, data if is_phone(phone) else None),
        )
        return {"sent": sent, "skipped": None}

    async def test(self) -> dict:
        """Send each phone a test as an urgent alert, whatever the level, ringing through silent
        mode when `critical` is on. Returns the phones it went to, and each one that failed.
        """
        message = TEST_MESSAGE + (TEST_CRITICAL if self.settings["critical"] else "")
        data = self._data(TEST_TAG, urgent=True)
        sent, failed = await self._send(
            self.phones(),
            lambda phone: _message(
                TEST_TITLE, message, data if is_phone(phone) else None
            ),
        )
        return {"sent": sent, "failed": failed}

    async def async_raise_card(self, tag: str, title: str, message: str, now) -> dict:
        """Push a Repairs card the integration raised (health.py) as an urgent alert, and keep
        when, for its hourly reminder and for taking it off the phones once its cause ends.
        Nothing is kept for a push that went to no phone, so it goes once it can."""
        result = await self.push(title, message, tag, urgent=True)
        if result["skipped"] is None:
            async with self.lock:
                self.pushed[tag] = now
                await self._write()
        return result

    async def async_clear_card(self, tag: str) -> None:
        """The card's cause is over. Take its push off the phones."""
        async with self.lock:
            if self.pushed.pop(tag, None) is None:
                return
            await self._write()
        await self.push("", "", tag, clear=True)


async def async_setup_phone_notifications(hass, entry) -> None:
    """Once per start, with the first room that sets up and before its entities, whose descriptor
    publishes the settings. Loads them, registers the services, and listens for phones signing in
    to the Home Assistant app or out of it, and for a push's own button tapped on one.
    """
    import voluptuous as vol
    from homeassistant.const import EVENT_SERVICE_REGISTERED, EVENT_SERVICE_REMOVED
    from homeassistant.core import SupportsResponse, callback
    from homeassistant.exceptions import HomeAssistantError
    from homeassistant.helpers import config_validation as cv

    from .admin import async_require_admin

    data = hass.data.setdefault(DOMAIN, {})
    data.setdefault("_phone_notifications_entries", set()).add(entry.entry_id)
    if "_phone_notifications" in data:
        return
    manager = PhoneNotifications(hass)
    data["_phone_notifications"] = manager
    await manager.async_init()

    async def save(call):
        # It decides what reaches every phone of the installation.
        await async_require_admin(hass, call, f"{DOMAIN}.{call.service}")
        try:
            return await manager.save(call.data)
        except ValueError as error:
            raise HomeAssistantError(str(error)) from error

    async def push(call):
        # No administrator check. The controller app calls this for its alerts with its
        # Supervisor token, and all a push does is send a notification.
        tag = str(call.data.get("tag") or "").strip()
        clear = bool(call.data.get("clear", False))
        message = str(call.data.get("message") or "")
        kind = call.data.get("kind", "alert")
        if not tag:
            raise HomeAssistantError("A push needs a tag")
        if not clear and not message.strip():
            raise HomeAssistantError("A push needs a message")
        if kind not in KINDS:
            raise HomeAssistantError(f"The kind is alert or vitals, not {kind!r}")
        if "fallback" in call.data:
            await manager.remember_app_phone(call.data["fallback"])
        press = call.data.get("press")
        return await manager.push(
            str(call.data.get("title") or ""),
            message,
            tag,
            urgent=bool(call.data.get("urgent", False)),
            kind=kind,
            clear=clear,
            press=str(press) if press else None,
        )

    async def test(call):
        # It makes every phone ring, through silent mode when that is on.
        await async_require_admin(hass, call, f"{DOMAIN}.{call.service}")
        return await manager.test()

    hass.services.async_register(
        DOMAIN,
        "phone_notifications_save",
        save,
        schema=vol.Schema(
            {
                vol.Optional("level"): vol.In(LEVELS),
                vol.Optional("phones"): [cv.string],
                **{vol.Optional(key): cv.boolean for key in SWITCHES},
            }
        ),
        supports_response=SupportsResponse.OPTIONAL,
    )
    hass.services.async_register(
        DOMAIN,
        "phone_push",
        push,
        schema=vol.Schema(
            {
                vol.Optional("title", default=""): cv.string,
                vol.Optional("message", default=""): cv.string,
                vol.Required("tag"): cv.string,
                vol.Optional("urgent", default=False): cv.boolean,
                vol.Optional("kind", default="alert"): vol.In(KINDS),
                vol.Optional("clear", default=False): cv.boolean,
                vol.Optional("press"): cv.string,
                vol.Optional("fallback"): cv.string,
            }
        ),
        supports_response=SupportsResponse.OPTIONAL,
    )
    hass.services.async_register(
        DOMAIN,
        "phone_test",
        test,
        schema=vol.Schema({}),
        supports_response=SupportsResponse.OPTIONAL,
    )

    @callback
    def phones_changed(event) -> None:
        # A phone signed in to the Home Assistant app or out of it. Its notify service comes or
        # goes, and every room publishes the phones to choose from again.
        if event.data.get("domain") == "notify" and str(
            event.data.get("service", "")
        ).startswith(MOBILE):
            from homeassistant.helpers.dispatcher import async_dispatcher_send

            async_dispatcher_send(hass, SIGNAL)

    @callback
    def button_tapped(event) -> None:
        # A push's own button was tapped on a phone. It presses the button it was given, while that
        # is still a room's Clear Leak Warning. The press carries the phone's user, so the
        # controller app can say who cleared the warning.
        action = event.data.get("action")
        if not isinstance(action, str) or not action.startswith(PRESS):
            return
        button = action[len(PRESS) :]
        if button not in pressable(hass):
            _LOGGER.warning(
                "A phone notification's button asked to press %s, which is not a room's "
                "Clear Leak Warning. Nothing was pressed",
                button,
            )
            return
        hass.async_create_task(
            hass.services.async_call(
                "button",
                "press",
                {"entity_id": button},
                blocking=True,
                context=getattr(event, "context", None),
            )
        )

    data["_phone_notifications_unsubs"] = [
        hass.bus.async_listen(EVENT_SERVICE_REGISTERED, phones_changed),
        hass.bus.async_listen(EVENT_SERVICE_REMOVED, phones_changed),
        hass.bus.async_listen(NOTIFICATION_ACTION, button_tapped),
    ]


async def async_unload_phone_notifications(hass, entry) -> None:
    data = hass.data.get(DOMAIN, {})
    entries = data.get("_phone_notifications_entries", set())
    entries.discard(entry.entry_id)
    if not entries and data.pop("_phone_notifications", None) is not None:
        for unsub in data.pop("_phone_notifications_unsubs", []):
            unsub()
        for service in SERVICES:
            hass.services.async_remove(DOMAIN, service)
