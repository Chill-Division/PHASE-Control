"""The cards Settings → Cards hands out, rendered by Home Assistant's own template engine against what the
controller and the integration publish: what a Markdown card shows is what these render.

The files are the dashboard's own output (frontend/src/lib/ha-cards.ts, for rooms Room A and Room B on a
12-hour clock). frontend/src/lib/ha-cards.test.ts keeps them what the Cards page hands out."""

from datetime import datetime, timedelta
from pathlib import Path

import pytest
import yaml
from homeassistant.helpers.template import Template
from homeassistant.util import dt as dt_util

CARDS = Path(__file__).parent / "fixtures" / "cards"
LOOKS = ("plain", "dark", "light")


def _local(hass, *parts):
    return datetime(*parts, tzinfo=dt_util.get_time_zone(hass.config.time_zone))


def _card(name):
    card = yaml.safe_load((CARDS / f"{name}.yaml").read_text(encoding="utf-8"))
    assert card["type"] == "markdown"
    return card


def _render(hass, name):
    return Template(_card(name)["content"], hass).async_render(parse_result=False)


@pytest.fixture
async def rooms(hass, freezer):
    """Room A reports, Room B's controller last reported 25 minutes ago. Friday 4 Dec 2026, 12:00 in NZ."""
    await hass.config.async_set_time_zone("Pacific/Auckland")
    now = _local(hass, 2026, 12, 4, 12, 0)
    freezer.move_to(now - timedelta(minutes=25))
    hass.states.async_set("sensor.crop_steering_roomb_controller_heartbeat", "healthy", {"last_beat": "x"})
    freezer.move_to(now)
    set_ = hass.states.async_set
    set_("sensor.crop_steering_controller_heartbeat", "healthy", {"last_beat": "x"})
    set_("sensor.crop_steering_next_event", (now + timedelta(minutes=47)).isoformat(),
         {"what": "Maintenance shot", "who": "Zone 1, Bench B", "estimate": True, "phase": "P2"})
    set_("sensor.crop_steering_roomb_next_event", (now + timedelta(minutes=5)).isoformat(),
         {"what": "Ramp-up shot 3", "who": "Zone 1", "estimate": False, "phase": "P1"})
    set_("sensor.crop_steering_needs_you", 1, {"notices": [
        {"severity": "warning", "title": "Bench B has no moisture reading", "detail": "Check the probes.", "zone": 2}]})
    set_("sensor.crop_steering_roomb_needs_you", 0, {"notices": []})
    set_("sensor.crop_steering_refill_needed_by", (now + timedelta(days=2, hours=21, minutes=10)).isoformat(),
         {"level": 46.2, "minimum": 5.0, "per_day": 12.4, "far": False, "reason": None, "self_refilling": False,
          "remind_pct": 20.0, "remind_at": (now + timedelta(days=1, hours=3)).isoformat()})
    set_("sensor.crop_steering_roomb_refill_needed_by", "unknown",
         {"level": 80.0, "minimum": 5.0, "per_day": 0.2, "far": False, "self_refilling": False,
          "reason": "It has hardly been used in the last day."})
    for px, plumbing in (("", "pump_valves"), ("roomb_", "pump_one_valve")):
        set_(f"sensor.crop_steering_{px}engine_config", "ok",
             {"active_zone_ids": [1, 2], "zone_names": {"1": "Zone 1", "2": "Bench B"}, "plumbing": plumbing})
    readings = {"": (("P2", "52.13", "3.2", "20.14", "7"), ("P2", "unavailable", "3.41", "21.0", "7")),
                "roomb_": (("P1", "61.0", "2.9", "8.5", "2"), ("P1", "60.4", "3.0", "8.5", "2"))}
    for px, zones in readings.items():
        for zone, (phase, vwc, ec, water, shots) in enumerate(zones, 1):
            set_(f"sensor.crop_steering_{px}zone_{zone}_phase", phase)
            set_(f"sensor.crop_steering_{px}vwc_zone_{zone}", vwc)
            set_(f"sensor.crop_steering_{px}ec_zone_{zone}", ec)
            set_(f"sensor.crop_steering_{px}zone_{zone}_daily_water_app", water)
            set_(f"sensor.crop_steering_{px}zone_{zone}_irrigation_count_app", shots)
    return now


@pytest.mark.parametrize("look", LOOKS)
async def test_next_up_says_when_and_what(hass, rooms, look):
    text = _render(hass, f"next-{look}")
    assert "Maintenance shot · Zone 1, Bench B<br>**≈ 12:47 pm**, in about 47 min" in text
    assert "**Room B** · " in text and "Controller not running, last report 25 min ago" in text
    assert "Ramp-up shot 3" not in text  # Room B's last report is not live
    if look == "plain":
        assert "<font" not in text and _card("next-plain")["title"] == "Next up"
    else:
        assert '<ha-icon icon="mdi:calendar-clock"></ha-icon> Next up</font>' in text


async def test_next_up_on_a_24_hour_clock_and_a_day_ahead(hass, rooms):
    hass.states.async_set("sensor.crop_steering_next_event", (rooms + timedelta(hours=18)).isoformat(),
                          {"what": "Lights on", "who": "Room", "estimate": False, "phase": "P0"})
    assert "Lights on · Room<br>**tomorrow, 06:00**, in 18 h" in _render(hass, "next-plain-24h")
    assert "Lights on · Room<br>**tomorrow, 6:00 am**, in 18 h" in _render(hass, "next-plain")


async def test_next_up_for_a_room_that_is_off_or_has_no_report_yet(hass, rooms):
    hass.states.async_set("sensor.crop_steering_next_event", "unknown", {"what": "Room off"})
    assert "- **Room A** · Room off" in _render(hass, "next-dark")
    hass.states.async_remove("sensor.crop_steering_next_event")
    assert "- **Room A** · Nothing from the controller yet" in _render(hass, "next-dark")


@pytest.mark.parametrize("look", LOOKS)
async def test_refill_says_when_a_reservoir_needs_refilling(hass, rooms, look):
    text = _render(hass, f"refill-{look}")
    assert "needs refilling by" in text and "**Mon, around 9:00 am**" in text
    assert "In about 3 days, at its 5% minimum. It's at 46% and used 12% in the last day." in text
    assert "The reminder to refill comes at 20%, tomorrow, around 3:00 pm." in text
    assert "- **Room B** · Not known yet. It has hardly been used in the last day." in text


@pytest.mark.parametrize("look", LOOKS)
async def test_needs_you_lists_what_needs_someone(hass, rooms, look):
    text = _render(hass, f"needs-{look}")
    assert "**Room A** · Bench B has no moisture reading" in text
    assert "**Room B** · Controller not running, last report 25 min ago" in text
    assert "Nothing needs you." not in text and "[Open PHASE Control](/phase-control)" in text
    hass.states.async_set("sensor.crop_steering_roomb_controller_heartbeat", "healthy", {"last_beat": "y"})
    hass.states.async_set("sensor.crop_steering_needs_you", 0, {"notices": []})
    assert "Nothing needs you." in _render(hass, f"needs-{look}")


@pytest.mark.parametrize("look", LOOKS)
async def test_room_at_a_glance(hass, rooms, look):
    text = _render(hass, f"glance-{look}")
    assert "| Zone 1 | " in text and "P2 | 52.1% | 3.2 | 20.1 L |" in text
    assert "| Bench B | " in text and "P2 | - | 3.4 | 21.0 L |" in text  # no moisture reading
    assert "**Next** · Maintenance shot · Zone 1, Bench B, ≈ 12:47 pm" in text
    assert "Bench B has no moisture reading" in text
    assert "Controller not running, last report 25 min ago" in text  # Room B


@pytest.mark.parametrize("look", LOOKS)
async def test_todays_water(hass, rooms, look):
    text = _render(hass, f"water-{look}")
    assert "- **Room A** · **41.1 L** in 14 shots<br>Zone 1 20.1 L, Bench B 21.0 L" in text
    assert "- **Room B** · **17.0 L** in 2 shots" in text  # one valve: its shots are every zone's
