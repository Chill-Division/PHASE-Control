"""P0 through the real controller: on the default settings the morning now waits for its additional
dryback, as Athena intends, and only a zone under its rescue level is watered at lights-on.

The night held the zone at its 35% dryback from a 65% peak (42.3%), under the 60% maintenance trigger.
P0 used to start the ramp at once there, every morning.
"""
from datetime import timedelta

import pytest

from test_additional_runoff import Clock, _rig, opened, probe

DEFAULTS = {"p1_target_vwc": 65, "field_capacity": 70, "p2_vwc_threshold": 60, "vegetative_dryback_target": 35,
            "p3_emergency_vwc_threshold": 40, "p0_dryback_drop_percent": 3, "p0_maximum_wait_time": 120}


@pytest.fixture(autouse=True)
def night():
    Clock.instant = Clock(2026, 12, 9, 9, 58)  # lights 10-22 in the rig


def _night_before(monkeypatch, tmp_path, vwc):
    c, fake, room = _rig(monkeypatch, tmp_path, runoff=0, extra=DEFAULTS)
    room.state[1].update(phase="P3", peak=65.0, shots=6, daily_vol=30.0,
                         last_daily_reset=(Clock.now() - timedelta(days=1)).date(),
                         last_shot=Clock.now() - timedelta(hours=6))
    probe(fake, vwc)
    c.loop_once(Clock.now())  # still dark
    assert room.state[1]["phase"] == "P3"
    return c, fake, room


def _pass(c, fake, vwc, minutes):
    Clock.instant += timedelta(minutes=minutes)
    probe(fake, vwc)
    c.loop_once(Clock.now())


def test_on_the_default_settings_the_morning_waits_for_its_additional_dryback(monkeypatch, tmp_path, capsys):
    c, fake, room = _night_before(monkeypatch, tmp_path, 42.3)
    _pass(c, fake, 42.3, 2)  # 10:00, lights on
    assert room.state[1]["phase"] == "P0" and opened(fake) == []
    _pass(c, fake, 42.0, 15)  # under the trigger, over the rescue level: P0 waits
    assert room.state[1]["phase"] == "P0" and opened(fake) == []
    _pass(c, fake, 41.0, 25)  # 3.1% below the lights-on reading
    assert room.state[1]["phase"] == "P1" and len(opened(fake)) == 1
    log = capsys.readouterr().out
    assert "P0 → P1: the morning dryback reached 3.1%" in log


def test_a_zone_under_its_rescue_level_is_watered_at_lights_on(monkeypatch, tmp_path, capsys):
    c, fake, room = _night_before(monkeypatch, tmp_path, 39.0)
    _pass(c, fake, 39.0, 2)  # 10:00, lights on: P0 at once, then P1 on the next pass
    _pass(c, fake, 39.0, 1)
    assert room.state[1]["phase"] == "P1" and len(opened(fake)) == 1
    assert "P0 → P1: VWC 39% is under the 40% rescue level, so the ramp starts at once" in capsys.readouterr().out
