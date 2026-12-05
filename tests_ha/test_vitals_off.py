"""The room's "Vitals Notification" switch on a real install: on, as the room always was in the
controller's vitals notification, on a new room and on an upgraded one, under the id the controller
reads."""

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
