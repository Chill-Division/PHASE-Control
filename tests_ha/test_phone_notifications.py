"""Phone notifications in a real Home Assistant: the settings every room's descriptor publishes, the
three services through Home Assistant's own registry, schema checks and auth store, CS-602 on the
integration's own timers, and an alert from the real controller reaching a phone and leaving it.

tests/test_phone_notifications.py has every payload and timing case against the stubs. A test can't
have a phone, so a notify service stands in for one. It has the name Home Assistant gives a phone's
own service (mobile_app_ and the phone's name), validates its calls with notify's own schema, and
keeps what it was sent.
"""

import json
from datetime import datetime, timedelta
from pathlib import Path

import pytest
import voluptuous as vol
from homeassistant.auth.const import GROUP_ID_USER
from homeassistant.components.notify.const import NOTIFY_SERVICE_SCHEMA
from homeassistant.core import Context
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import issue_registry as ir
from homeassistant.helpers.entity_component import async_update_entity

from ha_testing import MockConfigEntry, MockUser, async_fire_time_changed
from test_recreated_room_controller import _see
from test_room_order import SECOND, _add_room
from test_setup_entry import _install

DOMAIN = "crop_steering"
DESCRIPTOR = "sensor.crop_steering_engine_config"
KILL = "switch.crop_steering_engine_enabled"
EC = "sensor.crop_steering_ec_zone_1"
PHONE = "notify.mobile_app_pixel_8"
CHAT = "notify.family_chat"  # a notify service that is not a phone's own
REFUSED = "requires an authenticated Home Assistant administrator"
try:  # Home Assistant validates with probatio from 2026.11, and with voluptuous before it
    import probatio
except ImportError:
    probatio = None
SCHEMA_REFUSED = tuple(
    error for error in (vol.Invalid, getattr(probatio, "Invalid", None)) if error
)
DEFAULTS = {
    "level": "everything",
    "phones": [],
    "critical": False,
    "vitals": True,
    "vitals_sticky": False,
}
OPEN = {"group": "phase-control", "url": "/phase-control", "clickAction": "/phase-control"}
URGENT = {"ttl": 0, "priority": "high"}
CRITICAL = {
    "channel": "alarm_stream",
    "push": {
        "sound": {"name": "default", "critical": 1, "volume": 1.0},
        "interruption-level": "critical",
    },
}
ISSUES = json.loads(
    (
        Path(__file__).resolve().parents[1]
        / "custom_components"
        / "crop_steering"
        / "translations"
        / "en.json"
    ).read_text(encoding="utf-8")
)["issues"]


def _stand_in(hass, service):
    """A notify service standing in for a phone, or a chat. Returns what it is sent."""
    received = []

    async def handle(call):
        received.append(json.loads(json.dumps(dict(call.data))))

    hass.services.async_register(
        "notify", service.split(".", 1)[1], handle, schema=NOTIFY_SERVICE_SCHEMA
    )
    return received


async def _call(hass, name, data=None, user=None):
    response = await hass.services.async_call(
        DOMAIN,
        name,
        dict(data or {}),
        blocking=True,
        return_response=True,
        context=Context(user_id=user.id if user else None),
    )
    await hass.async_block_till_done()
    return response


async def _staff(hass):
    users = await hass.auth.async_get_group(GROUP_ID_USER)
    return MockUser(name="Staff phone", groups=[users]).add_to_hass(hass)


def _published(hass, descriptor=DESCRIPTOR):
    """What the descriptor publishes, as the REST API serves it to the controller app."""
    state = json.loads(hass.states.get(descriptor).as_dict_json)
    return state["attributes"]["phone_notifications"]


# ------------------------------------------------------------------------------ the descriptor
async def test_every_rooms_descriptor_publishes_the_phone_notifications(hass, hass_admin_user):
    await _install(hass)
    await _add_room(hass)
    for descriptor in (DESCRIPTOR, SECOND):
        assert _published(hass, descriptor) == {
            **DEFAULTS,
            "app_phone": None,
            "choices": [],
            "press": True,
        }

    # A phone signs in to the Home Assistant app. Its registration comes, then its notify service.
    MockConfigEntry(
        domain="mobile_app",
        title="Pixel 8",
        data={"device_name": "Pixel 8", "os_name": "Android", "webhook_id": "pixel"},
    ).add_to_hass(hass)
    _stand_in(hass, PHONE)
    await hass.async_block_till_done()
    choice = {"service": PHONE, "name": "Pixel 8", "os": "Android"}
    for descriptor in (DESCRIPTOR, SECOND):
        assert _published(hass, descriptor)["choices"] == [choice]

    # A save reaches every room at once.
    saved = await _call(
        hass,
        "phone_notifications_save",
        {"level": "urgent", "phones": [PHONE]},
        hass_admin_user,
    )
    assert saved == {
        **DEFAULTS,
        "level": "urgent",
        "phones": [PHONE],
        "app_phone": None,
        "choices": [choice],
        "press": True,
    }
    for descriptor in (DESCRIPTOR, SECOND):
        assert _published(hass, descriptor) == saved

    # Signed out, the phone leaves the choices, and stays chosen until someone takes it off.
    hass.services.async_remove("notify", "mobile_app_pixel_8")
    await hass.async_block_till_done()
    assert _published(hass)["choices"] == []
    assert _published(hass)["phones"] == [PHONE]


# ----------------------------------------------------------------------------------- saving
async def test_saving_checks_the_phones_against_home_assistants_notify_services(
    hass, hass_admin_user
):
    await _install(hass)
    _stand_in(hass, PHONE)
    saved = await _call(
        hass, "phone_notifications_save", {"phones": [PHONE]}, hass_admin_user
    )
    assert saved["phones"] == [PHONE]
    with pytest.raises(HomeAssistantError, match="no notify service notify.mobile_app_gone"):
        await _call(
            hass,
            "phone_notifications_save",
            {"phones": [PHONE, "notify.mobile_app_gone"]},
            hass_admin_user,
        )
    # Home Assistant's own schema refuses what is not a setting, before the integration sees it.
    for wrong in ({"level": "loud"}, {"critical": "maybe"}, {"colour": "red"}):
        with pytest.raises(SCHEMA_REFUSED):
            await _call(hass, "phone_notifications_save", wrong, hass_admin_user)
    assert _published(hass) == saved  # as saved, nothing more


async def test_an_ordinary_user_can_not_change_or_test_the_phones(hass, hass_admin_user):
    await _install(hass)
    received = _stand_in(hass, PHONE)
    await _call(hass, "phone_notifications_save", {"phones": [PHONE]}, hass_admin_user)
    staff = await _staff(hass)
    assert not staff.is_admin
    with pytest.raises(HomeAssistantError, match=REFUSED):
        await _call(hass, "phone_notifications_save", {"level": "off"}, staff)
    with pytest.raises(HomeAssistantError, match=REFUSED):
        await _call(hass, "phone_test", None, staff)
    assert received == [] and _published(hass)["level"] == "everything"


async def test_a_push_needs_no_administrator(hass):
    """The controller app calls it with its Supervisor token for every alert."""
    await _install(hass)
    received = _stand_in(hass, PHONE)
    staff = await _staff(hass)
    response = await _call(
        hass,
        "phone_push",
        {
            "title": "Tent: watering held, a leak? (CS-709)",
            "message": "Two shots in a row took far more than usual.",
            "tag": "phase-leak_hold_default",
            "urgent": True,
            "fallback": "notify/mobile_app_pixel_8",
        },
        staff,
    )
    assert response == {"sent": [PHONE], "skipped": None}
    assert received[0]["data"]["tag"] == "phase-leak_hold_default"
    assert _published(hass)["app_phone"] == PHONE  # kept, for CS-601 and CS-602


# -------------------------------------------------------------------------- what is sent
ALERT = {
    "title": "Tent · Bench A (Z1): probe reading stuck (CS-101)",
    "message": "The moisture reading hasn't changed for 3 hours.",
    "tag": "phase-probe_default_z1",
}


@pytest.mark.parametrize(
    "settings, push, data",
    [
        ({}, {}, OPEN),
        ({}, {"urgent": True}, {**OPEN, **URGENT}),
        ({"critical": True}, {"urgent": True}, {**OPEN, **URGENT, **CRITICAL}),
        ({"critical": True}, {}, OPEN),  # a routine alert never rings through silent mode
        (
            {"critical": True},
            {"kind": "vitals", "urgent": True},
            {**OPEN, "alert_once": True, "push": {"interruption-level": "passive"}},
        ),
        (
            {"vitals_sticky": True},
            {"kind": "vitals"},
            {
                **OPEN,
                "alert_once": True,
                "push": {"interruption-level": "passive"},
                "persistent": True,
                "sticky": True,
            },
        ),
    ],
    ids=[
        "routine",
        "urgent",
        "urgent, ringing through silent mode",
        "routine, ringing through silent mode on",
        "vitals",
        "sticky vitals",
    ],
)
async def test_a_push_reaches_the_notify_service_with_exactly_what_a_phone_reads(
    hass, hass_admin_user, settings, push, data
):
    await _install(hass)
    phone, chat = _stand_in(hass, PHONE), _stand_in(hass, CHAT)
    await _call(
        hass,
        "phone_notifications_save",
        {"phones": [PHONE, CHAT], **settings},
        hass_admin_user,
    )
    response = await _call(hass, "phone_push", {**ALERT, **push})
    assert response == {"sent": [PHONE, CHAT], "skipped": None}
    words = {"title": ALERT["title"], "message": ALERT["message"]}
    assert phone == [{**words, "data": {"tag": ALERT["tag"], **data}}]
    assert chat == [words]  # the title and the message, and nothing it may not read


async def test_a_clear_takes_the_tagged_notification_off_each_phone_at_any_level(
    hass, hass_admin_user
):
    await _install(hass)
    phone, chat = _stand_in(hass, PHONE), _stand_in(hass, CHAT)
    await _call(
        hass,
        "phone_notifications_save",
        {"phones": [PHONE, CHAT], "level": "off"},
        hass_admin_user,
    )
    assert await _call(hass, "phone_push", {**ALERT, "urgent": True}) == {
        "sent": [],
        "skipped": "off",
    }
    response = await _call(hass, "phone_push", {"tag": ALERT["tag"], "clear": True})
    assert response == {"sent": [PHONE], "skipped": None}
    assert phone == [{"message": "clear_notification", "data": {"tag": ALERT["tag"]}}]
    assert chat == []  # it would show the words


async def test_a_test_reaches_each_phone_as_an_urgent_alert_whatever_the_level(
    hass, hass_admin_user
):
    await _install(hass)
    phone, chat = _stand_in(hass, PHONE), _stand_in(hass, CHAT)
    _stand_in(hass, "notify.mobile_app_old_phone")
    await _call(
        hass,
        "phone_notifications_save",
        {
            "phones": [PHONE, CHAT, "notify.mobile_app_old_phone"],
            "level": "off",
            "critical": True,
        },
        hass_admin_user,
    )
    hass.services.async_remove("notify", "mobile_app_old_phone")  # signed out since
    response = await _call(hass, "phone_test", None, hass_admin_user)
    assert response["sent"] == [PHONE, CHAT]
    (failed,) = response["failed"]
    assert failed["phone"] == "notify.mobile_app_old_phone"
    assert "not found" in failed["error"]
    (sent,) = phone
    assert sent["title"] == "PHASE Control test"
    assert "silent" in sent["message"]
    assert sent["data"] == {"tag": "phase-test", **OPEN, **URGENT, **CRITICAL}
    assert chat == [{"title": "PHASE Control test", "message": sent["message"]}]


async def test_a_sticky_vitals_summary_is_taken_off_the_phone_it_stops_going_to(
    hass, hass_admin_user
):
    """On Android a sticky vitals summary can't be swiped away, so the save that stops it going to
    a phone takes it off that phone."""
    await _install(hass)
    phone, chat = _stand_in(hass, PHONE), _stand_in(hass, CHAT)
    await _call(
        hass,
        "phone_notifications_save",
        {"phones": [PHONE, CHAT], "vitals_sticky": True},
        hass_admin_user,
    )
    await _call(hass, "phone_push", {**ALERT, "kind": "vitals", "tag": "phase-vitals"})
    phone.clear()
    chat.clear()
    await _call(hass, "phone_notifications_save", {"vitals": False}, hass_admin_user)
    assert phone == [{"message": "clear_notification", "data": {"tag": "phase-vitals"}}]
    assert chat == []  # it would show the words


# --------------------------------------------------------------- CS-602 on the integration's timers
async def _later(hass, freezer, minutes):
    """Move the wall clock on, then run every timer, so the health check runs once (and on the
    first call, its first run 60 seconds after setup too). As test_zone_status_one_owner does."""
    freezer.tick(timedelta(minutes=minutes))
    async_fire_time_changed(hass, fire_all=True)
    await hass.async_block_till_done()


async def test_cs_602_reaches_no_phone_in_the_first_15_minutes_after_setup(
    hass, hass_admin_user, freezer
):
    # Home Assistant has just started. The controller app has not reported, and its heartbeat is
    # missing until it does.
    await _install(hass)
    received = _stand_in(hass, PHONE)
    await _call(hass, "phone_notifications_save", {"phones": [PHONE]}, hass_admin_user)
    for minutes in (1, 4, 5, 5):  # the checks at 1, 5, 10 and 15 minutes
        await _later(hass, freezer, minutes)
        assert received == [], minutes
    assert ir.async_get(hass).async_get_issue(DOMAIN, "engine_offline")  # the card meanwhile

    # Missing since the first check, a minute after setup. 15 minutes on is the check after.
    await _later(hass, freezer, 5)
    card = ISSUES["engine_offline"]
    assert received == [
        {
            "title": card["title"],
            "message": card["description"],
            "data": {"tag": "phase-engine_offline", **OPEN, **URGENT},
        }
    ]

    # The controller reports again, and its copy leaves the phone at the next check.
    hass.states.async_set(
        "sensor.crop_steering_controller_heartbeat", "healthy", {"enable_flag": KILL}
    )
    await _later(hass, freezer, 5)
    assert received[1:] == [
        {"message": "clear_notification", "data": {"tag": "phase-engine_offline"}}
    ]
    assert not ir.async_get(hass).async_get_issue(DOMAIN, "engine_offline")


async def test_however_long_the_app_has_been_away_nothing_goes_in_the_first_15_minutes(
    hass, hass_admin_user, freezer
):
    """The room sets up again (a reload) an hour after the controller app last reported. Its
    cause is long past the 15 minutes, and still nothing goes before the room has been set up 15
    minutes."""
    hass.states.async_set(
        "sensor.crop_steering_controller_heartbeat", "healthy", {"enable_flag": KILL}
    )
    freezer.tick(timedelta(hours=1))
    await _install(hass)
    received = _stand_in(hass, PHONE)
    await _call(hass, "phone_notifications_save", {"phones": [PHONE]}, hass_admin_user)
    for minutes in (1, 4, 5):  # the checks at 1, 5 and 10 minutes
        await _later(hass, freezer, minutes)
        assert received == [], minutes
    await _later(hass, freezer, 5)  # 15 minutes
    (sent,) = received
    assert (sent["title"], sent["data"]["tag"]) == (
        ISSUES["engine_offline"]["title"],
        "phase-engine_offline",
    )


# ---------------------------------------------------- an alert from the real controller app
NOW = datetime(2026, 9, 23, 12, 0)


async def _forward(hass, fake):
    """Send the controller's phone_push calls to this Home Assistant as its REST calls arrive, as
    JSON and with no user of its own. Returns each push with what came back."""
    answered = []
    for domain, service, data in fake.calls:
        if (domain, service) == (DOMAIN, "phone_push"):
            sent = json.loads(json.dumps(data))
            answered.append((sent, await _call(hass, "phone_push", sent)))
    fake.calls.clear()
    return answered


async def test_an_alert_from_the_real_controller_reaches_the_phone_and_leaves_it_once_over(
    hass, controller_for
):
    """An install whose controller app has a phone in its Notification service option, and no
    phone chosen in Settings. The app's alerts reach that phone through phone_push."""
    await _install(hass)  # zone 1 has an EC probe mapped
    received = _stand_in(hass, PHONE)
    hass.states.async_set("sensor.room_a_ec", "unavailable")  # the probe stops reading
    await async_update_entity(hass, EC)
    await hass.async_block_till_done()
    c, fake, _clock = controller_for(
        {"enable_flag": KILL, "notify_service": "notify/mobile_app_pixel_8"}
    )
    c.loop_once(NOW)

    (raised,) = [
        data
        for domain, service, data in fake.calls
        if (domain, service) == ("persistent_notification", "create")
        and "(CS-104)" in data["title"]
    ]
    tag = "phase-" + raised["notification_id"].removeprefix("f2_")
    answered = await _forward(hass, fake)
    ((push, response),) = [(p, r) for p, r in answered if p["tag"] == tag]
    assert (push["clear"], push["fallback"]) == (False, "notify/mobile_app_pixel_8")
    assert response == {"sent": [PHONE], "skipped": None}
    # The phone gets the notification Home Assistant got, in the same words.
    words = {"title": raised["title"], "message": raised["message"]}
    assert {**words, "data": {"tag": tag, **OPEN}} in received
    assert _published(hass)["app_phone"] == PHONE  # and every room says so

    # The probe reads again. The notification goes, and its copy leaves the phone.
    hass.states.async_set("sensor.room_a_ec", "3100", {"unit_of_measurement": "µS/cm"})
    await async_update_entity(hass, EC)
    await hass.async_block_till_done()
    _see(hass, fake)
    received.clear()
    c.loop_once(NOW + timedelta(minutes=1))
    answered = await _forward(hass, fake)
    ((push, response),) = [(p, r) for p, r in answered if p["tag"] == tag]
    assert push["clear"] is True
    assert response == {"sent": [PHONE], "skipped": None}
    assert {"message": "clear_notification", "data": {"tag": tag}} in received


async def test_a_leak_warning_from_the_real_controller_has_a_button_that_clears_it_from_the_phone(
    hass, controller_for
):
    """A grow, 21 Dec 2026: one 3.8 L shot took 41% of the reservoir and nothing was leaking. Its CS-708
    reaches the phone with a Clear warning button. The tap comes back from the Home Assistant app as
    an event, presses the room's Clear Leak Warning, and the controller ends the warning."""
    import controller

    await _install(hass)
    received = _stand_in(hass, PHONE)
    staff = await _staff(hass)
    c, fake, _clock = controller_for(
        {"enable_flag": KILL, "notify_service": "notify/mobile_app_pixel_8"}
    )
    room = c.rooms[0]
    what = {"litres": 3.8, "shots": 1, "took": 41.0, "usual": 4.2, "per_pct": 1.63}
    c._leaky_shot(room, NOW, what, controller._leak_settings({}))

    answered = await _forward(hass, fake)
    ((push, response),) = [(p, r) for p, r in answered if p["tag"] == "phase-leak_default"]
    assert push["press"] == "button.crop_steering_clear_leak_warning"
    assert response == {"sent": [PHONE], "skipped": None}
    (sent,) = [m for m in received if m["data"]["tag"] == "phase-leak_default"]
    action = "phase_press:button.crop_steering_clear_leak_warning"
    assert sent["data"]["actions"] == [{"action": action, "title": "Clear warning"}]

    # Tapped on the phone. The Home Assistant app sends the action back, as the phone's user.
    hass.bus.async_fire(
        "mobile_app_notification_action",
        {"action": action, "tag": "phase-leak_default"},
        context=Context(user_id=staff.id),
    )
    await hass.async_block_till_done()
    pressed = hass.states.get("button.crop_steering_clear_leak_warning")
    assert pressed.state not in ("unknown", "unavailable")
    assert pressed.context.user_id == staff.id  # so the controller can say who cleared it

    # At its next pass the controller ends the warning, and its copy leaves the phone.
    _see(hass, fake)
    c._who_changed = lambda entity, value, since: None  # the logbook is test_relearn_peak's
    received.clear()
    c._draw_clear(room, datetime.now())
    assert room.batch["leaky"] == 0
    answered = await _forward(hass, fake)
    ((push, response),) = [(p, r) for p, r in answered if p["tag"] == "phase-leak_default"]
    assert push["clear"] is True
    assert {"message": "clear_notification", "data": {"tag": "phase-leak_default"}} in received


async def test_a_tap_naming_any_other_button_presses_nothing(hass):
    await _install(hass)
    test_shot = "button.crop_steering_zone_1_test_shot"
    hass.bus.async_fire("mobile_app_notification_action", {"action": f"phase_press:{test_shot}"})
    await hass.async_block_till_done()
    assert hass.states.get(test_shot).state == "unknown"
