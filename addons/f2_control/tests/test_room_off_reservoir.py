"""A room switched off (nothing growing) raises no reservoir notification. Switching it off took down
the ones it had, and its reservoir's level, refills and leak check concern no one until it is back
on. A refill asked for there was refused with CS-703 and a level sensor reading nothing raised CS-705,
over and over for as long as the room stayed off. A hardware hold (CS-301) still comes."""

import controller
from test_nutrient_batch import _alerts, _press, _room, _tick, clock  # noqa: F401 (its clock)

ROOM_ACTIVE = "switch.crop_steering_room_active"


def test_a_refill_asked_for_in_an_off_room_raises_nothing():
    c, fake, room = _room()
    fake.set_state(ROOM_ACTIVE, "off")
    _tick(c, room)
    _press(c, fake, room)
    assert room.batch["step"] == "idle" and not _alerts(fake, "CS-703")


def test_a_level_sensor_reading_nothing_in_an_off_room_raises_nothing_until_it_is_back_on():
    c, fake, room = _room(level="unavailable")
    fake.set_state(ROOM_ACTIVE, "off")
    for _ in range(controller.LEVEL_MISSING_PASSES + 2):
        _tick(c, room)
    assert not _alerts(fake, "CS-705")
    fake.set_state(ROOM_ACTIVE, "on")
    _tick(c, room)
    assert len(_alerts(fake, "CS-705")) == 1


def test_an_off_room_still_reports_a_hardware_hold():
    c, fake, room = _room()
    fake.set_state(ROOM_ACTIVE, "off")
    room.hardware_fault = {"entities": ["switch.p"], "reason": "valve 1 did not switch off", "switches": []}
    c._recover_hardware_faults()
    assert _alerts(fake, "CS-301")
