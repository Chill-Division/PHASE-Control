"""A room's heartbeat is read under whichever of its two names was heard from last (heartbeat.py)."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

from custom_components.crop_steering.heartbeat import heartbeat, heartbeat_ids

NOW = datetime(2027, 1, 2, 9, 0, tzinfo=timezone.utc)
NEW, OLD = heartbeat_ids("veg_")


def _state(minutes_ago, **attributes):
    return SimpleNamespace(
        state="healthy",
        attributes=attributes,
        last_updated=NOW - timedelta(minutes=minutes_ago),
    )


def _read(**states):
    return heartbeat(SimpleNamespace(states=SimpleNamespace(get=states.get)), "veg_")


def test_it_has_the_new_name_first_and_says_nothing_of_ai():
    assert NEW == "sensor.crop_steering_veg_controller_heartbeat"
    assert OLD == "sensor.crop_steering_veg_ai_heartbeat"


def test_a_controller_from_before_the_new_name_is_still_heard():
    old = _state(0, enable_flag="switch.on")
    assert _read(**{OLD: old}) is old
    assert _read() is None


def test_put_back_to_an_older_version_it_is_the_old_name_that_counts():
    """What the newer one posted stays in Home Assistant until that restarts."""
    left, old = _state(30, enable_flag="switch.on"), _state(0, enable_flag="switch.on")
    assert _read(**{NEW: left, OLD: old}) is old
    assert _read(**{NEW: old, OLD: left}) is old


def test_the_copy_kept_for_cards_is_never_taken_for_the_heartbeat():
    """It is written just after the heartbeat, so it is the later one, and it has no kill switch."""
    new, copy = _state(1, enable_flag="switch.on"), _state(0, renamed_to=NEW)
    assert _read(**{NEW: new, OLD: copy}) is new
    assert _read(**{OLD: copy}) is None
