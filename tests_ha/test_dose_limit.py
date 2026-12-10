"""A dose that would run longer than a doser may (feed.MAX_DOSE_S, the controller's own limit), in a
real Home Assistant. The feed_save service refuses it. A room whose feed settings were stored with one
before that still loads: its feed plan says why, and the real controller reads that plan, the
reservoir's level and minimum included, and starts no batch from it. Before, the controller could not
read such a plan at all, so the minimum went unkept and every refill stopped."""

from datetime import datetime

import pytest
from homeassistant.exceptions import HomeAssistantError
from test_feed_batches import FLOWER, PLAN, RESERVOIR
from test_setup_entry import _install
from test_setup_save_plumbing import _payload, _room, _service
from test_upgrade_in_place import _upgrade

# Bloom: 5 parts of 1.667 mL per litre in a 145 L fill is 1208 mL, 121 minutes at 10 mL a minute.
LONG = "Flower: 1208 mL of Bloom on doser 3 would take 121 minutes at 10 mL a minute"


async def _mapped(hass, hass_admin_user):
    room = await _room(hass, hass_admin_user)
    await _service(
        hass, hass_admin_user, "setup_save", _payload(room, hardware=RESERVOIR)
    )
    await hass.async_block_till_done()


async def test_a_dose_too_long_is_refused_by_the_feed_save_service(
    hass, hass_admin_user
):
    hass.states.async_set("sensor.res_distance", "300", {"unit_of_measurement": "mm"})
    for entity in list(RESERVOIR.values())[1:]:
        hass.states.async_set(entity, "off")
    await _install(hass)
    await _mapped(hass, hass_admin_user)
    doc = await _service(hass, hass_admin_user, "feed_get", {"room_id": "room:"})
    document = {
        "batch_l": 145,
        "order": [4, 3, 2, 1],
        "recipes": [FLOWER],
        "stage": "flower",
    }

    async def save(flow):
        return await _service(
            hass,
            hass_admin_user,
            "feed_save",
            {
                "room_id": "room:",
                "expected_revision": doc["revision"],
                "document": {**document, "dosers": {"3": {"flow_ml_min": flow}}},
            },
        )

    with pytest.raises(HomeAssistantError, match=LONG):
        await save(10)
    saved = await save(60)  # 20 minutes: it runs
    assert saved["revision"] == doc["revision"] + 1
    assert hass.states.get(PLAN).attributes["problem"] is None


async def test_a_room_stored_with_a_dose_too_long_loads_says_why_and_keeps_its_minimum(
    hass, hass_storage, hass_admin_user, controller_for
):
    stored = {
        "revision": 7,
        "fill_s": 690,
        "batch_l": 145.0,
        "full_mm": 125.0,
        "empty_mm": 850.0,
        "min_pct": 5.0,
        "pause_s": 10,
        "mix_s": 10,
        "dosers": {"3": {"flow_ml_min": 10.0}},
        "order": [4, 3, 2, 1],
        "recipes": [FLOWER],
        "stage": "flower",
    }
    key = "crop_steering.feed.seeded2x17wizard0000000000000001"
    hass_storage[key] = {"version": 1, "minor_version": 1, "key": key, "data": stored}
    hass.states.async_set("sensor.res_distance", "300", {"unit_of_measurement": "mm"})
    for entity in list(RESERVOIR.values())[1:]:
        hass.states.async_set(entity, "off")
    await _upgrade(hass, "entry_2_17_wizard.json")
    await _mapped(hass, hass_admin_user)

    doc = await _service(hass, hass_admin_user, "feed_get", {"room_id": "room:"})
    assert doc["error"] is None and doc["revision"] == 7  # loaded as it was stored
    plan = hass.states.get(PLAN).attributes
    assert plan["problem"].startswith(LONG)

    c, _fake, _clock = controller_for({})
    room = c.rooms[0]
    c._batch_tick(room, datetime.now())
    reading = room._res
    assert reading["plan"] is not None and reading["plan"]["problem"].startswith(LONG)
    assert reading["min"] == 5.0
    assert reading["pct"] == pytest.approx((850 - 300) / 725 * 100)
    refusal = c._batch_refusal(room, room.hw["reservoir"], reading["plan"])
    assert refusal.startswith(LONG)
