"""What the integration puts in Home Assistant's database.

Home Assistant keeps every state for ten days unless told otherwise, and the database goes into every
backup. An attribute that changes with each reading, or each minute, makes a new record each time. These
read the real recorder: what is there to look at now, and what was kept of it."""

from datetime import timedelta

import pytest
from homeassistant.components.recorder import get_instance, history
from homeassistant.util import dt as dt_util
from ha_testing import async_wait_recording_done

from test_real_flow import VALVE
from test_setup_entry import _install

MOISTURE, EC = (
    "sensor.crop_steering_vwc_zone_1",
    "sensor.crop_steering_ec_zone_1",
)
PLAN = "sensor.crop_steering_strategy_plan"
DESCRIPTOR = "sensor.crop_steering_engine_config"


@pytest.fixture
def mock_recorder_before_hass(async_test_recorder):
    """The recorder's database is made before Home Assistant is (test_setup_changes_recorded.py)."""


async def _recorded(hass, entity_id):
    """The attributes Home Assistant's history has for the entity's newest state."""
    await hass.async_block_till_done()
    await async_wait_recording_done(hass)
    now = dt_util.utcnow()
    states = await get_instance(hass).async_add_executor_job(
        history.get_significant_states,
        hass,
        now - timedelta(hours=1),
        now + timedelta(minutes=1),
        [entity_id],
    )
    return states[entity_id][-1].attributes


@pytest.mark.parametrize("entity_id", [MOISTURE, EC])
async def test_what_each_probe_reads_is_there_now_and_only_the_reading_is_kept(
    recorder_mock, hass, entity_id
):
    await _install(hass)
    await hass.async_block_till_done()
    now = hass.states.get(entity_id).attributes
    assert now["probes"] and now["combined"] and now["mapped"] and now["method"]
    kept = await _recorded(hass, entity_id)
    assert not {"probes", "combined", "mapped", "method"} & set(kept)
    # What a chart needs is still there.
    assert kept["unit_of_measurement"] == now["unit_of_measurement"]
    assert kept["friendly_name"] == now["friendly_name"]


async def test_the_strategys_plan_is_kept_without_the_times_each_minute_moves(
    recorder_mock, hass
):
    await _install(hass)
    await hass.async_block_till_done()
    now = hass.states.get(PLAN).attributes
    assert now["updated_at"] and now["valid_until"]
    kept = await _recorded(hass, PLAN)
    assert not {"updated_at", "valid_until"} & set(kept)
    assert kept["status"] == now["status"] and "zones" in kept


async def test_the_rooms_setup_is_kept_whole(recorder_mock, hass):
    """The dashboard's day reads how a room was set up then (day-timeline.ts)."""
    await _install(hass)
    await hass.async_block_till_done()
    kept = await _recorded(hass, DESCRIPTOR)
    assert kept["valves"] == {"1": VALVE} and kept["setup_revision"] == 1
