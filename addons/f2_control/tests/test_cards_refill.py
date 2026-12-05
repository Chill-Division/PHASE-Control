"""The card's refill estimate, sensor.crop_steering_<prefix>refill_needed_by: when the room's reservoir gets
down to its minimum, worked out from its level's recorded day as the dashboard's Reservoir card does, every
ten minutes, for a reservoir whose level is set up. Refilled by hand, it says when the reminder comes."""
from datetime import timedelta

import pytest

import controller
from test_nutrient_batch import FLOWER, _Clock, _room, _tick, clock, mm  # noqa: F401 - clock: the fake clock

SENSOR = "sensor.crop_steering_refill_needed_by"


def _history(fake, room, start, per_hour, hours=26):
    """A reading every 5 minutes over the last `hours`, falling `per_hour` points an hour to `start`."""
    now = _Clock.current.astimezone()  # aware: the clock's day is the one daylight saving starts
    fake.history[room.hw["reservoir"]["distance"]] = [
        (mm(start + (hours * 60 - n * 5) / 60 * per_hour), (now - timedelta(minutes=hours * 60 - n * 5)).isoformat())
        for n in range(hours * 12 + 1)
    ]


def _published(c, fake, room):
    _tick(c, room)
    c._publish_refill_by(room, _Clock.now())
    return fake.sets[SENSOR]


def test_a_reservoir_refilled_by_hand_says_when_it_needs_refilling_and_when_the_reminder_comes():
    c, fake, room = _room(plan={**FLOWER, "remind_pct": 20.0}, pct=48.0)
    _history(fake, room, 48.0, 0.5)
    state, attrs = _published(c, fake, room)
    at = controller.datetime.fromisoformat(state)
    assert abs((at - _Clock.current.astimezone()).total_seconds() - 86 * 3600) < 3600  # 43 points at 12 a day
    assert attrs["self_refilling"] is False and attrs["minimum"] == 5.0 and attrs["level"] == pytest.approx(48.0)
    assert attrs["per_day"] == pytest.approx(12, abs=0.5) and attrs["far"] is False and attrs["reason"] is None
    reminder = controller.datetime.fromisoformat(attrs["remind_at"])
    assert abs((reminder - _Clock.current.astimezone()).total_seconds() - 56 * 3600) < 3600  # 28 points to 20%
    assert attrs["remind_pct"] == 20.0


def test_it_says_why_it_cant_tell_and_works_it_out_again_every_ten_minutes():
    c, fake, room = _room(pct=48.0)
    _history(fake, room, 48.0, 0.5, hours=10)
    state, attrs = _published(c, fake, room)
    assert state == "unknown" and "a day of recorded level" in attrs["reason"]
    _history(fake, room, 48.0, 0.5)  # a full day recorded, but the last estimate still stands
    assert _published(c, fake, room)[0] == "unknown"
    controller.time.sleep(controller.REFILL_CARD_S)
    assert _published(c, fake, room)[0] != "unknown"


def test_one_the_controller_refills_says_so_and_has_no_reminder():
    c, fake, room = _room(plan={**FLOWER, "remind_pct": 20.0}, pct=48.0, auto="on")
    _history(fake, room, 48.0, 0.5)
    _state, attrs = _published(c, fake, room)
    assert attrs["self_refilling"] is True and attrs["remind_pct"] is None and attrs["remind_at"] is None


def test_a_reservoir_without_its_level_set_up_has_none():
    c, fake, room = _room(plan={**FLOWER, "full_mm": 0.0, "empty_mm": 0.0}, pct=48.0)
    _tick(c, room)
    c._publish_refill_by(room, _Clock.now())
    assert SENSOR not in fake.sets
