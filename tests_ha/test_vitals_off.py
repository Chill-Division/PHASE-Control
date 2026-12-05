"""The room's "Vitals Notification" switch on a real install: on, as the room always was in the
controller's vitals notification, on a new room and on an upgraded one, under the id the controller
reads. Switched off, the real controller takes the notification down and sends no more."""

from datetime import datetime, timedelta

from test_setup_entry import _install
from test_upgrade_in_place import _upgrade

SWITCH = "switch.crop_steering_notify_vitals"


async def test_a_new_room_is_in_the_vitals_until_it_is_taken_out(hass, controller_for):
    await _install(hass)
    assert hass.states.get(SWITCH).state == "on"
    c, fake, _clock = controller_for({})
    assert c._on(SWITCH, False) is True  # the id the controller reads
    await hass.services.async_call(
        "switch", "turn_off", {"entity_id": SWITCH}, blocking=True
    )
    fake.set_state(SWITCH, hass.states.get(SWITCH).state)
    assert c._on(SWITCH, True) is False


async def test_an_upgraded_room_stays_in_the_vitals(hass):
    await _upgrade(hass, "entry_2_17_wizard.json")
    assert hass.states.get(SWITCH).state == "on"


def _calls(fake, service):
    return [
        d
        for dom, svc, d in fake.calls
        if (dom, svc) == ("persistent_notification", service)
        and d.get("notification_id") == "f2_vitals"
    ]


async def test_switched_off_the_controller_takes_the_vitals_down(hass, controller_for):
    await _install(hass)
    c, fake, _clock = controller_for({})
    now = datetime.now()
    c.loop_once(now)  # the first pass sends the vitals
    assert len(_calls(fake, "create")) == 1
    await hass.services.async_call(
        "switch", "turn_off", {"entity_id": SWITCH}, blocking=True
    )
    # What the controller reads over REST from now on (the fake is the REST view it was built on).
    fake.set_state(SWITCH, hass.states.get(SWITCH).state)
    fake.calls.clear()
    c.loop_once(now + timedelta(minutes=1))
    assert len(_calls(fake, "dismiss")) == 1
    c._last_notify = None  # the next report is due
    c.loop_once(now + timedelta(minutes=2))
    assert not _calls(fake, "create")
    assert "Z1 " in fake.sets["sensor.f2_control_vitals"][1]["vitals"]  # the report keeps the room
