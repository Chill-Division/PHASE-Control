"""Which notifications reach a phone, and which phones.

The controller app sent every alert to the one notify service in its options, and again every 30
minutes while its cause lasted. One grow's last 72 hours before this had 77 alerts, 71 of them CS-101
and none urgent. The installation now keeps one set of settings, chosen in the dashboard's Settings
(phone_notifications.py). Every push goes through crop_steering.phone_push, which applies them, and
each room's descriptor publishes them with the phones Home Assistant knows. CS-601 and CS-602 come
from the integration (health.py), because their cause keeps the app from sending anything itself.
"""

from __future__ import annotations

import ast
import asyncio
import copy
import json
import re
import sys
import types
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
import yaml

from . import ha_stubs

ha_stubs.install()

from custom_components.crop_steering import health  # noqa: E402
from custom_components.crop_steering import phone_notifications as pn  # noqa: E402
from custom_components.crop_steering.const import DOMAIN  # noqa: E402
from homeassistant.exceptions import HomeAssistantError  # noqa: E402

INTEGRATION = (
    Path(__file__).resolve().parents[1] / "custom_components" / "crop_steering"
)
PIXEL = "notify.mobile_app_pixel_8"
IPHONE = "notify.mobile_app_iphone_15"
TELEGRAM = "notify.telegram"
GONE = "notify.mobile_app_old_phone"
ADMIN, STAFF = "admin-user", "staff-user"
T0 = datetime(2026, 12, 17, 9, 0, tzinfo=timezone.utc)
HELPER = "input_boolean.f2_control_enabled"
HEARTBEAT = "sensor.crop_steering_controller_heartbeat"
OFFLINE = "PHASE Control: engine not running (CS-602)"
DEFAULTS = {
    "level": "everything",
    "phones": [],
    "critical": False,
    "vitals": True,
    "vitals_sticky": False,
}
BASE = {
    "group": "phase-control",
    "url": "/phase-control",
    "clickAction": "/phase-control",
}
URGENT = {"ttl": 0, "priority": "high"}
VITALS_OFF = (PIXEL, {"message": "clear_notification", "data": {"tag": "phase-vitals"}})
CRITICAL = {
    "channel": "alarm_stream",
    "push": {
        "sound": {"name": "default", "critical": 1, "volume": 1.0},
        "interruption-level": "critical",
    },
}


def minutes(n):
    return timedelta(minutes=n)


# ------------------------------------------------------------------------------ Home Assistant
class Services:
    """Home Assistant's actions, with a notify service for each phone and the calls made."""

    def __init__(self, notify=()):
        self.registered = {}
        self.calls = []
        self.notify = {service.split(".", 1)[1] for service in notify}

    def async_register(self, domain, name, handler, schema=None, **_response):
        self.registered[(domain, name)] = handler

    def async_remove(self, domain, name):
        self.registered.pop((domain, name), None)

    def has_service(self, domain, name):
        return domain == "notify" and name in self.notify

    def async_services_for_domain(self, domain):
        return {name: object() for name in self.notify} if domain == "notify" else {}

    async def async_call(self, domain, service, data, blocking=False, context=None):
        if domain == "notify" and service not in self.notify:
            raise HomeAssistantError(f"Action {domain}.{service} not found")
        self.calls.append((f"{domain}.{service}", copy.deepcopy(data)))


class Entries:
    """The config entries, of this integration's rooms and of the phones the app registered."""

    def __init__(self, rooms=(), phones=()):
        self.rooms, self.phones = list(rooms), list(phones)

    def async_entries(self, domain):
        return list(self.phones if domain == "mobile_app" else self.rooms)


class Bus:
    def __init__(self):
        self.listeners = []

    def async_listen(self, event_type, listener):
        self.listeners.append((event_type, listener))
        return lambda: self.listeners.remove((event_type, listener))

    def fire(self, event_type, **data):
        for kind, listener in list(self.listeners):
            if kind == event_type:
                listener(SimpleNamespace(data=data))


def registration(name, os_name):
    """A phone as the Home Assistant app registered it (the mobile_app config entry)."""
    return SimpleNamespace(title=name, data={"device_name": name, "os_name": os_name})


@pytest.fixture
def ha(monkeypatch):
    """The parts of Home Assistant these modules import: storage that outlives a restart, the
    dispatcher, the Repairs cards' words, slugify and the service events."""
    disk = {}

    class Store:
        def __init__(self, hass, version, key):
            self.key = key

        async def async_load(self):
            return copy.deepcopy(disk.get(self.key))

        async def async_save(self, data):
            disk[self.key] = copy.deepcopy(data)

    storage = types.ModuleType("homeassistant.helpers.storage")
    storage.Store = Store
    monkeypatch.setitem(sys.modules, "homeassistant.helpers.storage", storage)

    dispatcher = types.ModuleType("homeassistant.helpers.dispatcher")
    dispatcher.sent = []
    dispatcher.async_dispatcher_send = lambda hass, signal, *a: dispatcher.sent.append(
        signal
    )
    monkeypatch.setitem(sys.modules, "homeassistant.helpers.dispatcher", dispatcher)

    async def async_get_translations(hass, language, category, integrations=None):
        # As Home Assistant reads them, from translations/<language>.json, flattened.
        path = INTEGRATION / "translations" / f"{language}.json"
        strings = json.loads(path.read_text(encoding="utf-8"))
        return {
            f"component.{domain}.{category}.{key}.{part}": text
            for domain in integrations
            for key, value in strings.get(category, {}).items()
            for part, text in value.items()
        }

    translation = types.ModuleType("homeassistant.helpers.translation")
    translation.async_get_translations = async_get_translations
    monkeypatch.setitem(sys.modules, "homeassistant.helpers.translation", translation)

    monkeypatch.setattr(
        sys.modules["homeassistant.util"],
        "slugify",
        lambda text: re.sub(r"[^a-z0-9]+", "_", text.lower()).strip("_"),
        raising=False,
    )
    const = sys.modules["homeassistant.const"]
    monkeypatch.setattr(
        const, "EVENT_SERVICE_REGISTERED", "service_registered", raising=False
    )
    monkeypatch.setattr(
        const, "EVENT_SERVICE_REMOVED", "service_removed", raising=False
    )
    monkeypatch.setattr(
        sys.modules["homeassistant.core"],
        "SupportsResponse",
        SimpleNamespace(ONLY="only", OPTIONAL="optional"),
        raising=False,
    )
    return SimpleNamespace(disk=disk, sent=dispatcher.sent)


def make_hass(notify=(PIXEL, IPHONE, TELEGRAM), phones=(), rooms=(), states=None):
    hass = ha_stubs.FakeHass(states=states)
    hass.services = Services(notify)
    hass.config_entries = Entries(rooms, phones)
    hass.bus = Bus()
    hass.config = SimpleNamespace(language="en")
    hass.tasks = []
    hass.async_create_task = hass.tasks.append
    users = {
        ADMIN: SimpleNamespace(is_admin=True),
        STAFF: SimpleNamespace(is_admin=False),
    }
    hass.auth = SimpleNamespace(async_get_user=AsyncMock(side_effect=users.get))
    return hass


def setup(hass, entry=None):
    entry = entry or ha_stubs.FakeEntry(data={"room_slug": "default"}, entry_id="rooma")
    asyncio.run(pn.async_setup_phone_notifications(hass, entry))
    return hass.data[DOMAIN]["_phone_notifications"]


def call(hass, name, data=None, user=None):
    handler = hass.services.registered[(DOMAIN, name)]
    request = SimpleNamespace(
        service=name,
        data=dict(data or {}),
        context=SimpleNamespace(user_id=user),
        return_response=True,
    )
    response = asyncio.run(handler(request))
    drain(hass)  # what it left to run alongside, as Home Assistant's loop runs it
    return response


def push(hass, **data):
    data.setdefault("title", "Watering held, a leak? (CS-709)")
    data.setdefault("message", "Two shots in a row took far more than usual.")
    data.setdefault("tag", "phase-leak_rooma")
    return call(hass, "phone_push", data)


def drain(hass):
    """Run the pushes and clears the health check left to run."""
    while hass.tasks:
        asyncio.run(hass.tasks.pop(0))


def sent(hass):
    """Each notify call, as (service, what it was called with)."""
    return [(service, data) for service, data in hass.services.calls]


# ----------------------------------------------------------------------- the stored settings
def test_a_new_installation_keeps_sending_everything_to_the_apps_phone(ha):
    hass = make_hass()
    manager = setup(hass)
    published = manager.published()
    assert {key: published[key] for key in DEFAULTS} == DEFAULTS
    assert published["app_phone"] is None
    # Nothing is written until something is chosen or the app names its phone.
    assert pn.STORAGE_KEY not in ha.disk


def test_a_stored_record_is_read_and_anything_unreadable_is_its_default(ha):
    ha.disk[pn.STORAGE_KEY] = {
        "level": "loud",
        "phones": ["notify/mobile_app_pixel_8", PIXEL, "light.kitchen", 3],
        "critical": "yes",
        "vitals": False,
        "vitals_sticky": True,
        "app_phone": "notify/Mobile_App_Pixel_8",
        "pushed": {"phase-engine_offline": "2026-12-17T08:00:00+00:00", "x": "never"},
    }
    manager = setup(make_hass())
    assert manager.settings == {
        "level": "everything",
        "phones": [PIXEL],
        "critical": False,
        "vitals": False,
        "vitals_sticky": True,
    }
    assert manager.app_phone == PIXEL
    assert manager.pushed == {"phase-engine_offline": T0 - timedelta(hours=1)}


# ----------------------------------------------------------------------------------- saving
def test_saving_needs_an_administrator(ha):
    hass = make_hass()
    manager = setup(hass)
    with pytest.raises(
        HomeAssistantError,
        match=r"^crop_steering\.phone_notifications_save requires an authenticated Home "
        r"Assistant administrator$",
    ):
        call(hass, "phone_notifications_save", {"level": "off"}, STAFF)
    assert manager.settings == DEFAULTS
    assert pn.STORAGE_KEY not in ha.disk and ha.sent == []


@pytest.mark.parametrize("user", [ADMIN, None], ids=["administrator", "automation"])
def test_any_of_the_settings_is_saved_and_every_room_publishes_it(ha, user):
    hass = make_hass()
    setup(hass)
    saved = call(hass, "phone_notifications_save", {"level": "urgent"}, user)
    assert {key: saved[key] for key in DEFAULTS} == {**DEFAULTS, "level": "urgent"}
    assert set(saved) == {*DEFAULTS, "app_phone", "choices", "press"}
    assert ha.sent == [pn.SIGNAL]
    # Only what is given changes. A phone is kept once, as notify.x.
    saved = call(
        hass,
        "phone_notifications_save",
        {"phones": [PIXEL, "notify/mobile_app_iphone_15", PIXEL], "critical": True},
        user,
    )
    assert (saved["level"], saved["phones"], saved["critical"]) == (
        "urgent",
        [PIXEL, IPHONE],
        True,
    )
    stored = ha.disk[pn.STORAGE_KEY]
    assert {key: stored[key] for key in DEFAULTS} == {
        **DEFAULTS,
        "level": "urgent",
        "phones": [PIXEL, IPHONE],
        "critical": True,
    }


@pytest.mark.parametrize(
    "changes",
    [
        {"level": "loud"},
        {"phones": [GONE]},
        {"phones": ["light.kitchen"]},
        {"phones": PIXEL},
        {"critical": "yes"},
        {"vitals_sticky": 1},
        {"colour": "red"},
        {"level": "off", "phones": [GONE]},
    ],
)
def test_a_setting_that_cannot_be_saved_is_refused_and_nothing_changes(ha, changes):
    hass = make_hass()
    manager = setup(hass)
    with pytest.raises(HomeAssistantError):
        call(hass, "phone_notifications_save", changes, ADMIN)
    assert manager.settings == DEFAULTS
    assert pn.STORAGE_KEY not in ha.disk and ha.sent == []


def test_a_chosen_phone_that_is_away_stays_chosen_while_other_settings_are_saved(ha):
    hass = make_hass()
    setup(hass)
    call(hass, "phone_notifications_save", {"phones": [PIXEL]}, ADMIN)
    hass.services.notify.discard("mobile_app_pixel_8")  # signed out, or still starting
    saved = call(
        hass, "phone_notifications_save", {"phones": [PIXEL], "level": "off"}, ADMIN
    )
    assert (saved["phones"], saved["level"]) == ([PIXEL], "off")
    with pytest.raises(
        HomeAssistantError, match="no notify service notify.mobile_app_iphone"
    ):
        call(
            hass,
            "phone_notifications_save",
            {"phones": [PIXEL, "notify.mobile_app_iphone_16"]},
            ADMIN,
        )


# ----------------------------------------------------------------------------- what is sent
def test_a_routine_alert_carries_its_tag_group_and_the_way_to_the_dashboard(ha):
    hass = make_hass()
    setup(hass)
    call(hass, "phone_notifications_save", {"phones": [PIXEL]}, ADMIN)
    assert push(hass) == {"sent": [PIXEL], "skipped": None}
    assert sent(hass) == [
        (
            PIXEL,
            {
                "title": "Watering held, a leak? (CS-709)",
                "message": "Two shots in a row took far more than usual.",
                "data": {"tag": "phase-leak_rooma", **BASE},
            },
        )
    ]


def test_an_urgent_alert_arrives_at_once(ha):
    hass = make_hass()
    setup(hass)
    call(hass, "phone_notifications_save", {"phones": [PIXEL]}, ADMIN)
    push(hass, urgent=True)
    assert sent(hass)[0][1]["data"] == {"tag": "phase-leak_rooma", **BASE, **URGENT}


def test_an_urgent_alert_rings_through_silent_mode_while_critical_is_on(ha):
    hass = make_hass()
    setup(hass)
    call(
        hass,
        "phone_notifications_save",
        {"phones": [PIXEL], "critical": True},
        ADMIN,
    )
    push(hass, urgent=True)
    push(hass, tag="phase-probe_rooma_z1")  # a routine one never does
    assert [data["data"] for _service, data in sent(hass)] == [
        {"tag": "phase-leak_rooma", **BASE, **URGENT, **CRITICAL},
        {"tag": "phase-probe_rooma_z1", **BASE},
    ]


def test_the_vitals_summary_alerts_once_and_quietly(ha):
    hass = make_hass()
    setup(hass)
    call(
        hass,
        "phone_notifications_save",
        {"phones": [PIXEL], "critical": True},
        ADMIN,
    )
    # The vitals summary is never urgent, whatever it is called with.
    push(hass, kind="vitals", tag="phase-vitals", urgent=True)
    assert sent(hass)[0][1]["data"] == {
        "tag": "phase-vitals",
        **BASE,
        "alert_once": True,
        "push": {"interruption-level": "passive"},
    }


def test_sticky_vitals_cannot_be_swiped_away(ha):
    hass = make_hass()
    setup(hass)
    call(
        hass,
        "phone_notifications_save",
        {"phones": [PIXEL], "vitals_sticky": True},
        ADMIN,
    )
    push(hass, kind="vitals", tag="phase-vitals")
    data = sent(hass)[0][1]["data"]
    assert (data["persistent"], data["sticky"], data["alert_once"]) == (
        True,
        True,
        True,
    )


def test_a_clear_takes_the_tagged_notification_off_every_phone_at_any_level(ha):
    hass = make_hass()
    setup(hass)
    call(
        hass,
        "phone_notifications_save",
        {"phones": [PIXEL, TELEGRAM], "level": "off"},
        ADMIN,
    )
    # No title or message needed. A notify service that is not a phone's own would show the
    # words, so it is left out.
    assert call(hass, "phone_push", {"tag": "phase-leak_rooma", "clear": True}) == {
        "sent": [PIXEL],
        "skipped": None,
    }
    assert sent(hass) == [
        (PIXEL, {"message": "clear_notification", "data": {"tag": "phase-leak_rooma"}})
    ]


def test_any_other_notify_service_gets_the_title_and_message_only(ha):
    hass = make_hass()
    setup(hass)
    call(hass, "phone_notifications_save", {"phones": [TELEGRAM, PIXEL]}, ADMIN)
    assert push(hass, urgent=True) == {"sent": [TELEGRAM, PIXEL], "skipped": None}
    assert sent(hass)[0] == (
        TELEGRAM,
        {
            "title": "Watering held, a leak? (CS-709)",
            "message": "Two shots in a row took far more than usual.",
        },
    )
    assert sent(hass)[1][1]["data"]["tag"] == "phase-leak_rooma"


# ----------------------------------------------------------------------- a push's own button
ROOMS = (
    ha_stubs.FakeEntry(data={"room_slug": "default"}, entry_id="rooma"),
    ha_stubs.FakeEntry(
        data={"room_slug": "gr2", "room_prefix": "gr2_"}, entry_id="roomb"
    ),
)
CLEAR_A = "button.crop_steering_clear_leak_warning"
CLEAR_B = "button.crop_steering_gr2_clear_leak_warning"
TAPPED = "mobile_app_notification_action"


def test_a_leak_warning_can_carry_a_button_that_clears_it_from_the_phone(ha):
    hass = make_hass(rooms=ROOMS)
    manager = setup(hass)
    assert manager.published()["press"] is True  # so the app knows it may give one
    call(hass, "phone_notifications_save", {"phones": [PIXEL, TELEGRAM]}, ADMIN)
    push(hass, urgent=True, tag="phase-leak_gr2", press=CLEAR_B)
    assert sent(hass)[0][1]["data"] == {
        "tag": "phase-leak_gr2",
        **BASE,
        **URGENT,
        "actions": [{"action": f"phase_press:{CLEAR_B}", "title": "Clear warning"}],
    }
    assert "data" not in sent(hass)[1][1]  # a chat shows no button


@pytest.mark.parametrize(
    "press",
    [
        "button.crop_steering_zone_1_test_shot",  # one of PHASE Control's, but it waters
        "button.crop_steering_gr3_clear_leak_warning",  # no such room
        "switch.crop_steering_engine_enabled",
    ],
)
def test_a_push_can_only_carry_a_rooms_clear_leak_warning(ha, caplog, press):
    hass = make_hass(rooms=ROOMS)
    setup(hass)
    call(hass, "phone_notifications_save", {"phones": [PIXEL]}, ADMIN)
    assert push(hass, urgent=True, press=press) == {"sent": [PIXEL], "skipped": None}
    assert sent(hass)[0][1]["data"] == {"tag": "phase-leak_rooma", **BASE, **URGENT}
    assert "It went without one" in caplog.text


def test_the_vitals_summary_never_carries_a_button(ha):
    hass = make_hass(rooms=ROOMS)
    setup(hass)
    call(hass, "phone_notifications_save", {"phones": [PIXEL]}, ADMIN)
    push(hass, kind="vitals", tag="phase-vitals", press=CLEAR_A)
    assert "actions" not in sent(hass)[0][1]["data"]


def test_tapping_the_button_on_a_phone_presses_the_rooms_clear_leak_warning(ha):
    hass = make_hass(rooms=ROOMS)
    setup(hass)
    hass.bus.fire(TAPPED, action=f"phase_press:{CLEAR_B}")
    drain(hass)
    assert hass.services.calls == [("button.press", {"entity_id": CLEAR_B})]


@pytest.mark.parametrize(
    "action",
    [
        "phase_press:button.crop_steering_zone_1_test_shot",
        "phase_press:button.crop_steering_gr3_clear_leak_warning",
        "ALARM",  # another notification's button
        None,
    ],
)
def test_a_tap_presses_nothing_but_a_rooms_clear_leak_warning(ha, action):
    hass = make_hass(rooms=ROOMS)
    setup(hass)
    hass.bus.fire(TAPPED, action=action)
    drain(hass)
    assert hass.services.calls == []


# ------------------------------------------------------------------------------- the levels
def test_off_sends_nothing(ha):
    hass = make_hass()
    setup(hass)
    call(hass, "phone_notifications_save", {"phones": [PIXEL], "level": "off"}, ADMIN)
    for kind, urgent in (("alert", False), ("alert", True), ("vitals", False)):
        assert push(hass, kind=kind, urgent=urgent) == {"sent": [], "skipped": "off"}
    assert sent(hass) == []


def test_urgent_only_sends_the_urgent_alerts_and_the_vitals_summary(ha):
    hass = make_hass()
    setup(hass)
    call(
        hass, "phone_notifications_save", {"phones": [PIXEL], "level": "urgent"}, ADMIN
    )
    assert push(hass) == {"sent": [], "skipped": "not_urgent"}
    assert push(hass, urgent=True) == {"sent": [PIXEL], "skipped": None}
    assert push(hass, kind="vitals", tag="phase-vitals")["sent"] == [PIXEL]
    assert len(sent(hass)) == 2
    hass.services.calls.clear()
    call(hass, "phone_notifications_save", {"vitals": False}, ADMIN)
    assert push(hass, kind="vitals", tag="phase-vitals") == {
        "sent": [],
        "skipped": "vitals_off",
    }
    assert sent(hass) == [VITALS_OFF]  # the summary already there is taken off


def test_the_vitals_summary_stays_off_the_phones_while_vitals_are_off(ha):
    hass = make_hass()
    setup(hass)
    call(hass, "phone_notifications_save", {"phones": [PIXEL], "vitals": False}, ADMIN)
    assert push(hass, kind="vitals", tag="phase-vitals")["skipped"] == "vitals_off"
    assert push(hass) == {"sent": [PIXEL], "skipped": None}


# ---------------------------------------------------- the vitals summary taken off the phones
# The vitals summary is one notification each summary updates (tag phase-vitals). On Android a
# sticky one can't be swiped away, so a phone it stops going to has it taken off.
def vitals_off(*phones):
    return [
        (phone, {"message": "clear_notification", "data": {"tag": "phase-vitals"}})
        for phone in phones
    ]


def rig_with_vitals(ha, **settings):
    """The vitals summary going to Pixel 8, iPhone 15 and a Telegram chat."""
    hass = make_hass()
    setup(hass)
    phones = {"phones": [PIXEL, IPHONE, TELEGRAM], **settings}
    call(hass, "phone_notifications_save", phones, ADMIN)
    hass.services.calls.clear()
    return hass


@pytest.mark.parametrize(
    "changes",
    [{"vitals": False}, {"level": "off"}, {"vitals_sticky": False}],
    ids=["vitals off", "level off", "no longer sticky"],
)
def test_the_vitals_summary_leaves_every_phone_it_stops_going_to(ha, changes):
    hass = rig_with_vitals(ha, vitals_sticky=True)
    call(hass, "phone_notifications_save", changes, ADMIN)
    # Each phone's own service, once. Telegram would show the words, and has nothing to take off.
    assert sent(hass) == vitals_off(PIXEL, IPHONE)


def test_a_phone_taken_out_has_the_vitals_summary_taken_off_it(ha):
    hass = rig_with_vitals(ha)
    call(hass, "phone_notifications_save", {"phones": [PIXEL, TELEGRAM]}, ADMIN)
    assert sent(hass) == vitals_off(IPHONE)


def test_the_apps_phone_has_the_vitals_taken_off_once_a_phone_is_chosen(ha):
    hass = make_hass()
    setup(hass)
    push(
        hass, fallback="notify/mobile_app_iphone_15", kind="vitals", tag="phase-vitals"
    )
    hass.services.calls.clear()
    call(hass, "phone_notifications_save", {"phones": [PIXEL]}, ADMIN)
    assert sent(hass) == vitals_off(IPHONE)


def test_a_new_app_phone_has_the_vitals_taken_off_the_one_before(ha):
    hass = make_hass()
    setup(hass)
    push(hass, fallback="notify/mobile_app_iphone_15")
    hass.services.calls.clear()
    push(hass, fallback="notify/mobile_app_pixel_8")
    calls = sent(hass)
    assert vitals_off(IPHONE)[0] in calls
    # and the push itself goes to the new one
    ((phone, data),) = [one for one in calls if one not in vitals_off(IPHONE)]
    assert (phone, data["data"]["tag"]) == (PIXEL, "phase-leak_rooma")
    # With a phone chosen the app's phone gets nothing, so it has nothing to take off.
    call(hass, "phone_notifications_save", {"phones": [TELEGRAM]}, ADMIN)
    hass.services.calls.clear()
    push(hass, fallback="notify/mobile_app_iphone_15")
    assert [service for service, _data in sent(hass)] == [TELEGRAM]


@pytest.mark.parametrize(
    "settings, changes",
    [
        ({"level": "off"}, {"vitals": False}),
        ({"level": "off"}, {"phones": [PIXEL]}),
        ({"vitals": False}, {"level": "off", "vitals_sticky": False}),
        ({}, {"critical": True, "level": "urgent", "vitals_sticky": True}),
        ({}, {"phones": [PIXEL, IPHONE, TELEGRAM, "notify.mobile_app_ipad"]}),
    ],
    ids=[
        "already off",
        "a phone out while off",
        "vitals already off",
        "still going",
        "a phone added",
    ],
)
def test_nothing_is_taken_off_a_phone_the_summary_still_goes_to_or_never_did(
    ha, settings, changes
):
    hass = rig_with_vitals(ha, **settings)
    hass.services.notify.add("mobile_app_ipad")
    call(hass, "phone_notifications_save", changes, ADMIN)
    assert sent(hass) == []


def test_a_phone_home_assistant_no_longer_has_is_not_sent_anything(ha, caplog):
    hass = rig_with_vitals(ha)
    hass.services.notify.discard("mobile_app_iphone_15")  # signed out of the app
    call(hass, "phone_notifications_save", {"phones": [PIXEL]}, ADMIN)
    assert sent(hass) == []
    assert "not sent" not in caplog.text  # not tried, so no warning in the log either


# ------------------------------------------------------------------------ the app's own phone
def test_with_no_phone_chosen_a_push_goes_to_the_apps_phone_which_is_remembered(ha):
    hass = make_hass()
    manager = setup(hass)
    assert push(hass, fallback="notify/mobile_app_pixel_8") == {
        "sent": [PIXEL],
        "skipped": None,
    }
    assert manager.published()["app_phone"] == PIXEL
    assert ha.disk[pn.STORAGE_KEY]["app_phone"] == PIXEL
    assert ha.sent == [pn.SIGNAL]  # every room publishes it
    push(hass, fallback="notify.mobile_app_pixel_8")
    assert ha.sent == [pn.SIGNAL]  # the same phone again changes nothing


def test_the_phones_chosen_take_precedence_over_the_apps_phone(ha):
    hass = make_hass()
    manager = setup(hass)
    call(hass, "phone_notifications_save", {"phones": [IPHONE]}, ADMIN)
    assert push(hass, fallback="notify/mobile_app_pixel_8")["sent"] == [IPHONE]
    assert manager.app_phone == PIXEL  # still kept, for when none is chosen


def test_the_apps_phone_is_used_for_a_push_that_names_none(ha):
    hass = make_hass()
    setup(hass)
    push(hass, fallback="notify/mobile_app_pixel_8")
    hass.services.calls.clear()
    assert push(hass)["sent"] == [PIXEL]


def test_an_app_with_no_notification_service_forgets_its_phone(ha):
    hass = make_hass()
    manager = setup(hass)
    push(hass, fallback="notify/mobile_app_pixel_8")
    hass.services.calls.clear()
    assert push(hass, fallback="") == {"sent": [], "skipped": "no_phone"}
    assert manager.app_phone is None
    assert sent(hass) == [VITALS_OFF]  # nothing pushed, and the vitals taken off it


def test_a_fallback_that_is_not_a_notify_service_is_never_called(ha):
    hass = make_hass()
    manager = setup(hass)
    assert push(hass, fallback="homeassistant/restart") == {
        "sent": [],
        "skipped": "no_phone",
    }
    assert manager.app_phone is None and sent(hass) == []


def test_a_push_names_what_it_is_about_and_says_something(ha):
    hass = make_hass()
    setup(hass)
    with pytest.raises(HomeAssistantError, match="tag"):
        push(hass, tag=" ")
    with pytest.raises(HomeAssistantError, match="message"):
        push(hass, message="")
    with pytest.raises(HomeAssistantError, match="kind"):
        push(hass, kind="loud")


# ---------------------------------------------------------------------------------- the test
def test_a_test_goes_to_each_phone_as_an_urgent_alert_whatever_the_level(ha):
    hass = make_hass()
    setup(hass)
    call(
        hass,
        "phone_notifications_save",
        {"phones": [PIXEL, TELEGRAM], "level": "off"},
        ADMIN,
    )
    assert call(hass, "phone_test", user=ADMIN) == {
        "sent": [PIXEL, TELEGRAM],
        "failed": [],
    }
    (pixel, pixel_data), (telegram, telegram_data) = sent(hass)
    assert pixel_data["title"] == "PHASE Control test"
    assert pixel_data["data"] == {"tag": "phase-test", **BASE, **URGENT}
    assert telegram_data == {
        "title": "PHASE Control test",
        "message": pixel_data["message"],
    }
    assert "silent" not in pixel_data["message"]


def test_a_test_rings_through_silent_mode_while_critical_is_on(ha):
    hass = make_hass()
    setup(hass)
    call(
        hass,
        "phone_notifications_save",
        {"phones": [PIXEL], "critical": True},
        ADMIN,
    )
    call(hass, "phone_test", user=ADMIN)
    ((_phone, data),) = sent(hass)
    assert data["data"] == {"tag": "phase-test", **BASE, **URGENT, **CRITICAL}
    assert "silent" in data["message"]


def test_a_phone_the_test_did_not_reach_is_said_with_why(ha):
    hass = make_hass(notify=(PIXEL, GONE))
    setup(hass)
    call(hass, "phone_notifications_save", {"phones": [GONE, PIXEL]}, ADMIN)
    hass.services.notify.discard("mobile_app_old_phone")
    assert call(hass, "phone_test", user=ADMIN) == {
        "sent": [PIXEL],
        "failed": [
            {"phone": GONE, "error": "Action notify.mobile_app_old_phone not found"}
        ],
    }


def test_the_test_goes_to_the_apps_phone_when_none_is_chosen(ha):
    hass = make_hass()
    setup(hass)
    assert call(hass, "phone_test", user=ADMIN) == {"sent": [], "failed": []}
    push(hass, fallback="notify/mobile_app_pixel_8")
    assert call(hass, "phone_test", user=ADMIN)["sent"] == [PIXEL]


def test_testing_needs_an_administrator(ha):
    hass = make_hass()
    setup(hass)
    call(hass, "phone_notifications_save", {"phones": [PIXEL]}, ADMIN)
    with pytest.raises(HomeAssistantError, match="phone_test requires"):
        call(hass, "phone_test", user=STAFF)
    assert sent(hass) == []


# ------------------------------------------------------------------------ the phones to choose
def test_the_phones_to_choose_are_home_assistants_app_phones_named_and_typed(ha):
    hass = make_hass(
        notify=(
            PIXEL,
            IPHONE,
            "notify.mobile_app_ipad",
            "notify.mobile_app_macbook",
            GONE,
            TELEGRAM,
            "notify.notify",
        ),
        phones=(
            registration("Pixel 8", "Android"),
            registration("iPhone 15", "iOS"),
            registration("iPad", "iPadOS"),
            registration("MacBook", "macOS"),
        ),
    )
    assert setup(hass).published()["choices"] == [
        {"service": "notify.mobile_app_ipad", "name": "iPad", "os": "iOS"},
        {"service": IPHONE, "name": "iPhone 15", "os": "iOS"},
        {"service": "notify.mobile_app_macbook", "name": "MacBook", "os": None},
        # a phone's service with no registration behind it is still a phone
        {"service": GONE, "name": "old_phone", "os": None},
        {"service": PIXEL, "name": "Pixel 8", "os": "Android"},
    ]


def test_a_phone_signing_in_or_out_publishes_the_choices_again(ha):
    hass = make_hass()
    setup(hass)
    hass.bus.fire("service_registered", domain="notify", service="mobile_app_pixel_9")
    hass.bus.fire("service_removed", domain="notify", service="mobile_app_pixel_8")
    assert ha.sent == [pn.SIGNAL, pn.SIGNAL]
    hass.bus.fire("service_registered", domain="notify", service="telegram")
    hass.bus.fire("service_registered", domain="light", service="mobile_app_x")
    assert ha.sent == [pn.SIGNAL, pn.SIGNAL]


def test_the_services_and_listeners_go_with_the_last_room(ha):
    hass = make_hass()
    rooma = ha_stubs.FakeEntry(data={"room_slug": "default"}, entry_id="rooma")
    roomb = ha_stubs.FakeEntry(data={"room_slug": "roomb"}, entry_id="roomb")
    manager = setup(hass, rooma)
    assert setup(hass, roomb) is manager  # one for the whole installation
    names = {name for _domain, name in hass.services.registered}
    assert names == set(pn.SERVICES)
    asyncio.run(pn.async_unload_phone_notifications(hass, rooma))
    assert len(hass.services.registered) == 3 and len(hass.bus.listeners) == 3
    asyncio.run(pn.async_unload_phone_notifications(hass, roomb))
    assert hass.services.registered == {} and hass.bus.listeners == []
    assert "_phone_notifications" not in hass.data[DOMAIN]


# ------------------------------------------------------------------------------ the descriptor
def _descriptor_method(name):
    """A method of the room's descriptor (sensor.py), run without Home Assistant's sensor."""
    source = INTEGRATION / "sensor.py"
    tree = ast.parse(source.read_text(encoding="utf-8"))
    sensor = next(
        node
        for node in tree.body
        if isinstance(node, ast.ClassDef)
        and node.name == "CropSteeringEngineConfigSensor"
    )
    method = next(
        node
        for node in sensor.body
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))
        and node.name == name
    )
    method.decorator_list = []
    module = ast.fix_missing_locations(ast.Module(body=[method], type_ignores=[]))
    from custom_components.crop_steering.room import build_engine_config

    namespace = {
        "__name__": "custom_components.crop_steering.sensor",
        "__package__": "custom_components.crop_steering",
        "build_engine_config": build_engine_config,
        "HEARTBEAT": "controller_heartbeat",
        "SOFTWARE_VERSION": "1.12.3",
        "DOMAIN": DOMAIN,
        "Any": object,
    }
    exec(compile(module, str(source), "exec"), namespace)
    return namespace[name]


def _descriptor(hass):
    entry = ha_stubs.FakeEntry(data={"room_slug": "default"}, entry_id="rooma")
    return SimpleNamespace(
        hass=hass,
        _entry=entry,
        _prefix="",
        _slug="default",
        _num_zones=1,
        _zones={},
        _hw={},
        _shutting_down_at=None,
    )


def test_every_rooms_descriptor_publishes_the_phone_notifications(ha):
    hass = make_hass(phones=(registration("Pixel 8", "Android"),))
    manager = setup(hass)
    attributes = _descriptor_method("extra_state_attributes")(_descriptor(hass))
    assert attributes["phone_notifications"] == manager.published()
    assert attributes["phone_notifications"]["choices"][-1] == {
        "service": PIXEL,
        "name": "Pixel 8",
        "os": "Android",
    }
    json.dumps(attributes)  # Home Assistant keeps attributes as JSON


def test_a_descriptor_without_the_settings_publishes_none_and_the_app_sends_as_before(
    ha,
):
    attributes = _descriptor_method("extra_state_attributes")(_descriptor(make_hass()))
    assert "phone_notifications" not in attributes


def test_the_descriptor_publishes_again_when_the_settings_change(ha, monkeypatch):
    connected = []
    dispatcher = sys.modules["homeassistant.helpers.dispatcher"]
    dispatcher.async_dispatcher_connect = lambda hass, signal, target: connected.append(
        (signal, target)
    ) or (lambda: None)
    shutdown = types.ModuleType("custom_components.crop_steering.shutdown")
    shutdown.shutting_down_signal = lambda entry_id: f"shutting_down_{entry_id}"
    monkeypatch.setitem(sys.modules, shutdown.__name__, shutdown)
    entity = _descriptor(make_hass())
    entity.async_on_remove = lambda unsub: None
    entity.async_write_ha_state = object()
    entity._shutting_down = object()
    asyncio.run(_descriptor_method("async_added_to_hass")(entity))
    assert (pn.SIGNAL, entity.async_write_ha_state) in connected


# ----------------------------------------------------------- CS-601 and CS-602 (health.py)
class Room:
    """A room whose health check runs at the times a test gives, with a phone chosen."""

    def __init__(
        self, ha, *, start, states=None, phones=(PIXEL,), entry=None, rooms=None
    ):
        self.entry = entry or ha_stubs.FakeEntry(
            data={"room_slug": "default", "zones": {}}, entry_id="rooma"
        )
        self.hass = make_hass(rooms=rooms or [self.entry], states=states)
        self.manager = setup(self.hass, self.entry)
        if phones:
            asyncio.run(self.manager.save({"phones": list(phones)}))
        health.phone_watch(self.hass, self.entry, now=start)

    def check(self, at):
        health.run_health_check(self.hass, self.entry, now=at)
        drain(self.hass)
        calls = sent(self.hass)
        self.hass.services.calls.clear()
        return calls

    def beat(self, at, state="healthy"):
        self.hass.states.set(HEARTBEAT, state, {"enable_flag": HELPER}, at)


def _card(base, **placeholders):
    issues = json.loads(
        (INTEGRATION / "translations" / "en.json").read_text(encoding="utf-8")
    )["issues"]
    title, text = issues[base]["title"], issues[base]["description"]
    for name, value in placeholders.items():
        title = title.replace(f"{{{name}}}", value)
        text = text.replace(f"{{{name}}}", value)
    return title, text


def test_nothing_reaches_a_phone_in_the_first_15_minutes_after_setup(ha):
    # Home Assistant has just started, and the heartbeat is missing until the app reports again.
    room = Room(ha, start=T0, states={HELPER: "off"})
    for after in (1, 5, 10, 15):
        assert room.check(T0 + minutes(after)) == []
    assert "engine_offline" in room.hass._issues  # the card is up meanwhile
    # Missing since the first check, a minute after setup. The push comes at the first check 15
    # minutes after that.
    title, text = _card("engine_offline")
    assert room.check(T0 + minutes(20)) == [
        (
            PIXEL,
            {
                "title": title,
                "message": text,
                "data": {"tag": "phase-engine_offline", **BASE, **URGENT},
            },
        )
    ]
    assert title == OFFLINE


def test_a_crashed_app_reaches_the_phones_15_minutes_after_its_last_report(ha):
    room = Room(ha, start=T0 - timedelta(days=1), states={HELPER: "off"})
    room.beat(T0)
    for after in (5, 10, 14):
        assert room.check(T0 + minutes(after)) == []
    assert "engine_offline" in room.hass._issues  # the card from 10 minutes
    ((phone, data),) = room.check(T0 + minutes(15))
    assert (phone, data["title"], data["data"]["tag"]) == (
        PIXEL,
        OFFLINE,
        "phase-engine_offline",
    )


def test_an_app_stopped_for_an_update_or_a_restart_has_30_minutes(ha):
    room = Room(ha, start=T0 - timedelta(days=1), states={HELPER: "off"})
    room.beat(T0, "stopped")
    for after in (5, 15, 25, 29):
        assert room.check(T0 + minutes(after)) == []
    assert len(room.check(T0 + minutes(30))) == 1


def test_an_app_back_within_its_30_minutes_reaches_no_phone(ha):
    room = Room(ha, start=T0 - timedelta(days=1), states={HELPER: "off"})
    room.beat(T0, "stopped")
    assert room.check(T0 + minutes(20)) == []
    for after in (25, 30, 60):
        room.beat(T0 + minutes(after - 1))
        assert room.check(T0 + minutes(after)) == []


def test_an_urgent_card_comes_again_each_hour_while_it_lasts(ha):
    room = Room(ha, start=T0 - timedelta(days=1), states={HELPER: "off"})
    room.beat(T0)
    assert len(room.check(T0 + minutes(15))) == 1
    for after in range(20, 75, 5):
        assert room.check(T0 + minutes(after)) == [], after
    ((_phone, again),) = room.check(T0 + minutes(75))
    assert again["data"]["tag"] == "phase-engine_offline"


def test_the_phones_copy_goes_when_the_cause_ends(ha):
    room = Room(ha, start=T0 - timedelta(days=1), states={HELPER: "off"})
    room.beat(T0)
    room.check(T0 + minutes(15))
    assert "phase-engine_offline" in ha.disk[pn.STORAGE_KEY]["pushed"]
    room.beat(T0 + minutes(17))  # the app is back
    assert room.check(T0 + minutes(20)) == [
        (
            PIXEL,
            {
                "message": "clear_notification",
                "data": {"tag": "phase-engine_offline"},
            },
        )
    ]
    assert ha.disk[pn.STORAGE_KEY]["pushed"] == {}
    room.beat(T0 + minutes(24))
    assert room.check(T0 + minutes(25)) == []  # said once


def test_a_room_switched_off_pushes_nothing_and_its_card_leaves_the_phones(ha):
    room = Room(
        ha,
        start=T0 - timedelta(days=1),
        states={HELPER: "off", "switch.crop_steering_room_active": "off"},
    )
    room.beat(T0)  # the app stopped reporting two hours before the room was switched on
    for after in range(5, 125, 5):
        assert room.check(T0 + minutes(after)) == []
    room.hass.states.set("switch.crop_steering_room_active", "on")
    assert len(room.check(T0 + minutes(130))) == 1
    room.hass.states.set("switch.crop_steering_room_active", "off")
    assert room.check(T0 + minutes(135)) == [
        (
            PIXEL,
            {
                "message": "clear_notification",
                "data": {"tag": "phase-engine_offline"},
            },
        )
    ]


def test_a_missing_kill_switch_reaches_the_phones_in_its_cards_words(ha):
    room = Room(ha, start=T0)
    switch = "switch.crop_steering_engine_enabled"

    def check(after):
        # The app reports every minute, and names the room's own switch as its kill switch.
        at = T0 + minutes(after)
        room.hass.states.set(HEARTBEAT, "healthy", {"enable_flag": switch}, at)
        return room.check(at)

    for after in (1, 5, 10, 15):
        assert check(after) == []
    title, text = _card("kill_switch_missing", switch=switch)
    assert check(20) == [
        (
            PIXEL,
            {
                "title": title,
                "message": text,
                "data": {"tag": "phase-kill_switch_missing", **BASE, **URGENT},
            },
        )
    ]
    assert switch in text and "{switch}" not in text
    room.hass.states.set(switch, "off")  # found again
    assert check(25)[0][1]["message"] == "clear_notification"


def test_a_push_still_on_the_phones_is_taken_off_after_a_restart(ha):
    room = Room(ha, start=T0 - timedelta(days=1), states={HELPER: "off"})
    room.beat(T0)
    assert len(room.check(T0 + minutes(15))) == 1
    # Home Assistant restarts. The app comes back with it, and the phone still shows the card.
    later = T0 + minutes(40)
    after = Room(ha, start=later, states={HELPER: "off"}, phones=())
    assert after.manager.settings["phones"] == [PIXEL]  # kept across the restart
    after.beat(later + minutes(1))
    assert after.check(later + minutes(1)) == [
        (
            PIXEL,
            {
                "message": "clear_notification",
                "data": {"tag": "phase-engine_offline"},
            },
        )
    ]


def test_a_card_that_lasts_through_a_restart_keeps_its_hour(ha):
    room = Room(ha, start=T0 - timedelta(days=1), states={HELPER: "off"})
    room.beat(T0)
    room.check(T0 + minutes(15))
    later = T0 + minutes(40)
    after = Room(ha, start=later, states={HELPER: "off"}, phones=())
    for wait in (1, 5, 10, 15, 20, 30):  # the heartbeat is missing since the restart
        assert after.check(later + minutes(wait)) == [], wait
    assert len(after.check(later + minutes(35))) == 1  # an hour after the last


def test_a_card_waits_while_the_level_is_off_and_goes_once_it_allows(ha):
    room = Room(ha, start=T0 - timedelta(days=1), states={HELPER: "off"}, phones=())
    asyncio.run(room.manager.save({"phones": [PIXEL], "level": "off"}))
    room.beat(T0)
    for after in (15, 20, 25):
        assert room.check(T0 + minutes(after)) == []
    assert room.manager.pushed == {}
    asyncio.run(room.manager.save({"level": "urgent"}))
    assert len(room.check(T0 + minutes(30))) == 1


def test_a_card_reaches_the_apps_phone_while_none_is_chosen(ha):
    room = Room(ha, start=T0 - timedelta(days=1), states={HELPER: "off"}, phones=())
    room.beat(T0)
    assert room.check(T0 + minutes(15)) == []  # no phone known yet, so nothing kept
    assert room.manager.pushed == {}
    asyncio.run(room.manager.remember_app_phone("notify/mobile_app_pixel_8"))
    ((phone, _data),) = room.check(T0 + minutes(20))
    assert phone == PIXEL


def test_each_room_of_several_names_itself_in_its_push(ha):
    rooma = ha_stubs.FakeEntry(
        data={"room_slug": "default", "room_name": "Room A", "zones": {}},
        entry_id="rooma",
    )
    roomb = ha_stubs.FakeEntry(
        data={
            "room_slug": "roomb",
            "room_prefix": "roomb_",
            "room_name": "Room B",
            "zones": {},
        },
        entry_id="roomb",
    )
    flag = "switch.crop_steering_roomb_engine_enabled"
    room = Room(
        ha,
        start=T0 - timedelta(days=1),
        states={flag: "off"},
        entry=roomb,
        rooms=[rooma, roomb],
    )
    room.hass.states.set(
        "sensor.crop_steering_roomb_controller_heartbeat",
        "healthy",
        {"enable_flag": flag},
        T0,
    )
    ((_phone, data),) = room.check(T0 + minutes(15))
    assert (data["title"], data["data"]["tag"]) == (
        "Room B: engine not running (CS-602)",
        "phase-engine_offline_roomb",
    )
    assert data["message"] == _card("engine_offline")[1]


def test_without_the_settings_the_health_check_sends_nothing(ha):
    hass = make_hass(states={HELPER: "off"})
    entry = ha_stubs.FakeEntry(data={"room_slug": "default", "zones": {}})
    for after in (1, 20, 90):
        health.run_health_check(hass, entry, now=T0 + minutes(after))
    assert hass.tasks == [] and "engine_offline" in hass._issues


def test_when_a_card_is_due():
    started, since, after = T0, T0, minutes(15)
    due = health.phone_due
    assert not due(T0 + minutes(14), started, since, None, after)
    assert due(T0 + minutes(15), started, since, None, after)
    # Never in the first 15 minutes after setup, however long the cause has lasted.
    assert not due(T0 + minutes(10), started, T0 - timedelta(days=1), None, after)
    # Once on the phones, again an hour after the last.
    pushed = T0 + minutes(15)
    assert not due(pushed + minutes(59), started, since, pushed, after)
    assert due(pushed + minutes(60), started, since, pushed, after)


# ------------------------------------------------------------------- described for Home Assistant
def test_each_service_is_described_where_home_assistant_reads_it():
    # services.yaml, as for every other service of this integration.
    described = yaml.safe_load(
        (INTEGRATION / "services.yaml").read_text(encoding="utf-8")
    )
    for name in pn.SERVICES:
        assert described[name]["name"] and described[name]["description"], name
        for field, about in (described[name].get("fields") or {}).items():
            assert about["name"] and about["description"], (name, field)
    assert set(described["phone_push"]["fields"]) == {
        "title",
        "message",
        "tag",
        "urgent",
        "kind",
        "clear",
        "press",
        "fallback",
    }
    assert set(described["phone_notifications_save"]["fields"]) == set(DEFAULTS)
