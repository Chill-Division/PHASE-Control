"""A zone with no EC probe mapped steers by moisture alone, and that is not a fault: EC probes are
optional. It used to raise CS-104 every 30 minutes for as long as it had none, and the Home
Assistant card listed it as having no EC reading. The integration's EC sensor for the zone lists the
probes mapped to it (`mapped`): none means none is mapped. A probe that is mapped and reads nothing
is still said, and so is a missing reading from an integration that does not say (`mapped` absent)."""

from datetime import datetime, timedelta

from test_nutrient_batch import _alerts
from test_zone_status_one_owner import _room

AT = datetime(2026, 9, 23, 12, 0)
EC = "sensor.crop_steering_ec_zone_1"
NEEDS_YOU = "sensor.crop_steering_needs_you"


def _ec(fake, mapped):
    fake.set_state(EC, "unknown", {} if mapped is None else {"mapped": mapped})


def _ec_notices(fake, zone=1):
    return [n for n in fake.sets[NEEDS_YOU][1]["notices"]
            if n.get("zone") == zone and "EC" in f"{n['title']} {n['detail']}"]


def test_a_zone_with_no_ec_probe_mapped_says_nothing_about_ec():
    c, fake = _room()
    _ec(fake, [])
    for minute in (0, 31, 62):
        c.loop_once(AT + timedelta(minutes=minute))
    assert not _alerts(fake, "CS-104")
    assert not _ec_notices(fake)


def test_a_zone_with_no_probes_at_all_is_said_to_have_no_moisture_reading_only():
    c, fake = _room()  # zone 2 has neither probe mapped
    fake.set_state("sensor.crop_steering_vwc_zone_2", "unknown", {"mapped": []})
    fake.set_state("sensor.crop_steering_ec_zone_2", "unknown", {"mapped": []})
    c.loop_once(AT)
    (notice,) = [n for n in fake.sets[NEEDS_YOU][1]["notices"] if n.get("zone") == 2]
    assert notice["title"] == "Zone 2 has no moisture reading"


def test_a_mapped_probe_reading_nothing_still_raises_cs_104():
    c, fake = _room()
    _ec(fake, ["sensor.zone_1_pwec"])
    c.loop_once(AT)
    assert len(_alerts(fake, "CS-104")) == 1
    assert _ec_notices(fake)


def test_an_integration_that_does_not_list_the_probes_gets_cs_104_as_before():
    c, fake = _room()
    _ec(fake, None)
    c.loop_once(AT)
    assert len(_alerts(fake, "CS-104")) == 1


def test_a_card_raised_before_the_probe_was_unmapped_goes():
    c, fake = _room()
    _ec(fake, ["sensor.zone_1_pwec"])
    c.loop_once(AT)
    assert _alerts(fake, "CS-104")
    _ec(fake, [])
    c.loop_once(AT + timedelta(minutes=1))
    dismissed = [d for dom, svc, d in fake.calls if (dom, svc) == ("persistent_notification", "dismiss")]
    assert {"notification_id": "f2_ec_unknown_default_z1"} in dismissed
