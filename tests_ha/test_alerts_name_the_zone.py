"""The name typed into the real wizard reaches the real controller's notifications.

First real install: two named zones, and the phone said "default Z2 probe dead". See
addons/f2_control/tests/test_alerts_name_the_zone.py for the controller's own tests; this is the
two halves together: the descriptor a real Home Assistant publishes, read by the real controller.
"""

from datetime import datetime

from homeassistant import config_entries
from homeassistant.data_entry_flow import FlowResultType

from custom_components.crop_steering.plumbing import infer
from test_real_flow import ZONES, _seed
from test_recreated_room_controller import _see
from test_setup_entry import _install, _save_zones
from test_upgrade_in_place import _upgrade

KILL = "switch.crop_steering_engine_enabled"
NOW = datetime(2026, 9, 21, 14, 0, 0)


def _texts(fake):
    return [
        f"{data['title']} | {data['message']}"
        for domain, service, data in fake.calls
        if (domain, service) == ("persistent_notification", "create")
    ]


async def test_fresh_install_a_zone_named_on_rooms_and_hardware_is_named_in_its_alert(
    hass, controller_for, hass_admin_user
):
    await _install(hass)
    await _save_zones(hass, hass_admin_user, zone_1={"name": "Bench A"})
    c, fake, _clock = controller_for({"enable_flag": KILL})
    assert c.rooms[0].zone_names == {1: "Bench A"}
    c.loop_once(NOW)  # a bare install: never watered, so the watchdog speaks
    # The wizard's first question named the room "Tent": that, not the internal "default".
    assert any(text.startswith("Tent · Bench A (Z1): ") for text in _texts(fake)), _texts(fake)
    assert not any("default" in text.split(" | ")[0] for text in _texts(fake)), _texts(fake)

    # Renamed again: the running controller follows, with no restart and no disarm cycle.
    await _save_zones(hass, hass_admin_user, zone_1={"name": "Bench A"})
    _see(hass, fake)
    c._rediscover(NOW)
    assert c.rooms[0].zone_names == {1: "Bench A"}


async def test_fresh_install_a_room_left_at_the_wizards_name_is_not_named(
    hass, controller_for, hass_admin_user
):
    """The wizard offers PHASE Control as the room's name. Left at that, nobody named the room,
    so the controller names the zone alone, as it does a room left at "Crop Steering System"."""
    _seed(hass)
    flow = hass.config_entries.flow
    result = await flow.async_init("crop_steering", context={"source": config_entries.SOURCE_USER})
    result = await flow.async_configure(result["flow_id"], {})  # the name as offered
    result = await flow.async_configure(result["flow_id"], {"num_zones": 1, "plumbing": infer({})})
    result = await flow.async_configure(result["flow_id"], dict(ZONES))
    result = await flow.async_configure(result["flow_id"], {})
    assert result["type"] is FlowResultType.CREATE_ENTRY, result
    await hass.async_block_till_done()
    await _save_zones(hass, hass_admin_user, zone_1={"name": "Bench A"})
    descriptor = hass.states.get("sensor.crop_steering_engine_config")
    assert descriptor.attributes["room_name"] == "PHASE Control"
    c, fake, _clock = controller_for({"enable_flag": KILL})
    assert c.rooms[0].room_name == ""
    c.loop_once(NOW)  # a bare install: never watered, so the watchdog speaks
    assert any(text.startswith("Bench A (Z1): ") for text in _texts(fake)), _texts(fake)
    assert not any("PHASE Control ·" in text for text in _texts(fake)), _texts(fake)


async def test_upgrade_in_place_old_installs_get_their_names_or_the_number(
    hass, controller_for
):
    for name, room in (
        ("entry_2_17_wizard.json", "Flower room"),
        ("entry_2_18_one_switch_tent.json", "Tent"),
        ("entry_env_era.json", ""),  # no room_name stored: no room shown, never "default"
    ):
        _entry, seed = await _upgrade(hass, name)
        c, _fake, _clock = controller_for({"enable_flag": KILL})
        expected = {
            int(number): zone["name"]
            for number, zone in seed["data"]["zones"].items()
            if zone.get("name") and zone["name"] != f"Zone {number}"
        }
        assert c.rooms[0].zone_names == expected, name
        assert c.rooms[0].room_name == room, name
        for entry in hass.config_entries.async_entries("crop_steering"):
            assert await hass.config_entries.async_remove(entry.entry_id)
        await hass.async_block_till_done()
