"""A zone set up with no EC probe, in a real Home Assistant and handed to the real controller. EC
probes are optional: its EC sensor lists no mapped probe, so the controller steers it by moisture
alone and raises no CS-104, and the room's card lists nothing about EC. It used to raise CS-104 every
30 minutes for good. A zone with an EC probe mapped that reads nothing still raises it."""

from homeassistant.data_entry_flow import FlowResultType
from homeassistant.helpers.entity_component import async_update_entity

from custom_components.crop_steering.plumbing import infer
from test_real_flow import VALVE, ZONES, _seed, _to_zones_step
from test_setup_entry import _install

EC = "sensor.crop_steering_ec_zone_1"
NEEDS_YOU = "sensor.crop_steering_needs_you"


async def _install_without_ec(hass):
    """The wizard, answered with a moisture probe and no EC probe for the zone."""
    _seed(hass)
    zones = {key: value for key, value in ZONES.items() if key != "zone_1_ec"}
    flow_id = await _to_zones_step(hass, infer({}))
    result = await hass.config_entries.flow.async_configure(flow_id, zones)
    assert result["step_id"] == "hardware", result.get("errors")
    result = await hass.config_entries.flow.async_configure(flow_id, {})
    assert result["type"] is FlowResultType.CREATE_ENTRY, result
    await hass.async_block_till_done()


def _alerts(fake, code):
    return [
        data
        for domain, service, data in fake.calls
        if (domain, service) == ("persistent_notification", "create")
        and f"({code})" in data.get("title", "")
    ]


async def test_a_zone_with_no_ec_probe_raises_no_cs_104(hass, controller_for):
    await _install_without_ec(hass)
    assert hass.states.get(EC).attributes["mapped"] == []
    c, fake, _clock = controller_for({"enable_flag": "switch.crop_steering_engine_enabled"})
    room = c.rooms[0]
    assert room.hw["valves"] == {1: VALVE}
    c.loop_once(_clock_now())
    assert not _alerts(fake, "CS-104")
    notices = fake.sets[NEEDS_YOU][1]["notices"]
    assert not [n for n in notices if "EC" in f"{n['title']} {n['detail']}"]


async def test_a_mapped_ec_probe_that_reads_nothing_still_raises_it(hass, controller_for):
    await _install(hass)  # zone 1 has an EC probe mapped
    hass.states.async_set("sensor.room_a_ec", "unavailable")
    await async_update_entity(hass, EC)  # the zone's EC sensor reads its probes on its next poll
    await hass.async_block_till_done()
    assert hass.states.get(EC).state == "unknown"
    assert hass.states.get(EC).attributes["mapped"] == ["sensor.room_a_ec"]
    c, fake, _clock = controller_for({"enable_flag": "switch.crop_steering_engine_enabled"})
    c.loop_once(_clock_now())
    assert len(_alerts(fake, "CS-104")) == 1


def _clock_now():
    from datetime import datetime

    return datetime(2026, 9, 23, 12, 0)
