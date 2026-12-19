"""A zone with no moisture reading says how it is watered meanwhile. Its label used to say the probe
was dead and the zone copying, whatever the controller did. It copies another zone's shots only while
one reads, runs on a timer otherwise, and waits its first BLIND_GRACE_MIN minutes."""
from datetime import datetime, timedelta

import cards
from test_zone_status_one_owner import _room

AT = datetime(2026, 9, 23, 12, 0)
LABEL = "sensor.crop_steering_zone_{}_status_app"


def _label(fake, zone):
    return fake.sets[LABEL.format(zone)][0]


def test_a_zone_without_a_reading_first_waits_then_takes_the_shots_of_a_zone_that_reads():
    c, fake = _room()  # zone 1 reads, zone 2 has no probe
    c.loop_once(AT)
    assert _label(fake, 2) == "No moisture reading, waiting 15 minutes"
    c.loop_once(AT + timedelta(minutes=20))
    assert _label(fake, 2) == "No moisture reading, watered with Zone 1's shots"
    c.rooms[0].zone_names = {1: "Bench A"}  # a named zone is said by its name
    c.loop_once(AT + timedelta(minutes=22))
    assert _label(fake, 2) == "No moisture reading, watered with Bench A's shots"
    assert _label(fake, 1) == "Optimal"


def test_with_no_zone_reading_each_is_watered_on_a_timer():
    c, fake = _room()
    c.loop_once(AT)
    fake.set_state("sensor.crop_steering_vwc_zone_1", "unavailable")
    c.loop_once(AT + timedelta(minutes=20))
    assert _label(fake, 2) == "No moisture reading, watered on a timer"
    c.loop_once(AT + timedelta(minutes=40))
    assert _label(fake, 1) == "No moisture reading, watered on a timer"


def test_the_card_says_which_limit_holds_a_zone_and_reads_an_older_controllers_label():
    def why(label):
        return cards.needs_you(zones=[{"zone": 1, "name": "Zone 1", "label": label}])[0]["detail"]

    assert why("Blocked by the daily water limit").endswith("held by its daily water limit.")
    assert why("Blocked by high EC").endswith("held by high EC.")
    assert why("Blocked — EC/cap").endswith("held by its daily water limit or its EC limit.")  # older controller
