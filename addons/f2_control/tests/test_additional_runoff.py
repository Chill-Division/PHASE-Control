"""P1's additional runoff, through the real controller: once a zone's ramp reaches its peak target, P1
keeps firing ramp-sized shots until the setting's worth of water, % of the zone's substrate, has gone
through, then hands over to P2.

The controller's part: read the setting (number.crop_steering_<prefix>[zone_N_]p1_additional_runoff,
optional, 0 = off), remember that the peak was reached this P1, count what each shot delivered since
(a shot cut short counts what it gave), keep both in /data/state.json across a restart, start both
again whenever P1 does, and say it all in the log, the waiting-for sensor and the next-step words.
"""
import json
from datetime import datetime, timedelta, timezone

import pytest

import controller
import fake_ha
import log_words

SUBSTRATE_L = 42 * 6.75  # a grow's zone: 42 plants in 6.75 L blocks
FLOW = 42 * 1 * 4 / 3600  # one 4 L/h dripper each, in L/s
VWC, EC = "sensor.crop_steering_vwc_zone_1", "sensor.crop_steering_ec_zone_1"
SETTING, ROOM_SETTING = "number.crop_steering_zone_1_p1_additional_runoff", "number.crop_steering_p1_additional_runoff"
WAITING = "sensor.crop_steering_zone_1_waiting_for_app"


class Clock(datetime):
    """The controller's wall clock, pinned by the test."""

    instant = None

    @classmethod
    def now(cls, tz=None):
        return cls.instant.replace(tzinfo=tz) if tz else cls.instant


class Monotonic:
    def __init__(self):
        self.seconds = 0.0

    def sleep(self, seconds):
        self.seconds += seconds

    def monotonic(self):
        return self.seconds


def _rig(monkeypatch, tmp_path, runoff=5, zones=1, extra=None, state_path=None):
    """A grow's hydraulics, lights 10-22, one zone ramping to 80% (full saturation 85%) in 2% shots that grow
    by 0.5%, 15 minutes apart, its EC on target. `runoff`: the zone's Additional runoff (None: the
    integration has no such setting)."""
    monkeypatch.setattr(controller, "datetime", Clock)
    fake = fake_ha.FakeHA()
    valves = {str(z): f"switch.v{z}" for z in range(1, zones + 1)}
    options = {"num_zones": zones, "enable_flag": "input_boolean.kill",
               "hardware": {"pump": "switch.p", "mainline": "switch.m", "valves": valves}}
    monkeypatch.setattr(controller, "load_options", lambda: options)
    for name in ("ha_get", "ha_call", "ha_get_all", "ha_set"):
        monkeypatch.setattr(controller, name, getattr(fake, name))
    fake.set_state("input_boolean.kill", "on")
    for z in range(1, zones + 1):
        fake.set_state(f"switch.crop_steering_zone_{z}_enabled", "on")
        fake.set_state(f"switch.v{z}", "off")
        fake.set_state(f"select.crop_steering_zone_{z}_steering_mode", "Vegetative")
    for eid in ("switch.p", "switch.m"):
        fake.set_state(eid, "off")
    numbers = {"plant_count": 42, "substrate_volume": 6.75, "drippers_per_plant": 1, "dripper_flow_rate": 4,
               "lights_on_hour": 10, "lights_off_hour": 22, "p1_target_vwc": 80, "field_capacity": 85,
               "p1_initial_shot_size": 2, "p1_shot_size_increment": 0.5, "p1_time_between_shots": 15,
               "p1_maximum_shots": 12, "p1_minimum_shots": 1, "p2_vwc_threshold": 74, "p2_shot_size": 3,
               "ec_target_veg_p0": 3, "ec_target_veg_p1": 3, "ec_target_veg_p2": 3.2, "max_daily_volume": 200,
               "maximum_ec": 9, "vegetative_dryback_target": 35, "p0_maximum_wait_time": 120,
               "p3_emergency_vwc_threshold": 50, "p3_emergency_shot_size": 2, "watchdog_hours": 3}
    numbers.update(extra or {})
    for key, value in numbers.items():
        fake.set_state(f"number.crop_steering_{key}", str(value))
    if runoff is not None:
        fake.set_state(SETTING, str(runoff))
    clock = Monotonic()
    monkeypatch.setattr(controller.time, "sleep", clock.sleep)
    monkeypatch.setattr(controller.time, "monotonic", clock.monotonic)
    with monkeypatch.context() as setup:
        if state_path is None:
            setup.setattr(controller.Controller, "_read_state_file", lambda self: {})
        c = controller.Controller()
    c._state_path = str(state_path or tmp_path / "state.json")
    if state_path is not None:
        c._load_state()
    return c, fake, c.rooms[0]


def probe(fake, vwc, ec=2.8, zone=1):
    """Fresh readings on the controller's clock (EC 2.8 against a P1 target of 3: shots go in as set)."""
    stamp = Clock.now(timezone.utc).isoformat()
    fake.set_state(f"sensor.crop_steering_vwc_zone_{zone}", str(vwc), last_updated=stamp)
    fake.set_state(f"sensor.crop_steering_ec_zone_{zone}", str(ec), last_updated=stamp)


def in_p1(room, zone=1, **state):
    """The zone part way up its ramp: 4 shots in, the last 20 minutes ago."""
    room.state[zone].update({
        "phase": "P1", "shots": 4, "daily_vol": 40.0, "last_daily_reset": Clock.now().date(),
        "last_shot": Clock.now() - timedelta(minutes=20), "last_phase_change": Clock.now(), **state})


def opened(fake, valve="switch.v1"):
    return [d for dom, svc, d in fake.calls if (dom, svc) == ("switch", "turn_on") and d["entity_id"] == valve]


def step(c, fake, vwc, minutes=15):
    """One pass at `vwc`, then the clock on by `minutes`. Returns what this pass delivered, % of the zone."""
    st = c.rooms[0].state[1]
    before = st["daily_vol"]
    probe(fake, vwc)
    c.loop_once(Clock.now())
    Clock.instant += timedelta(minutes=minutes)
    return (st["daily_vol"] - before) / SUBSTRATE_L * 100


@pytest.fixture(autouse=True)
def morning():
    Clock.instant = Clock(2026, 12, 9, 11, 0)  # an hour into the photoperiod


# ---------------------------------------------------------------- the setting


def test_the_zones_own_value_takes_precedence_over_the_rooms(monkeypatch, tmp_path):
    c, fake, room = _rig(monkeypatch, tmp_path, runoff=6)
    fake.set_state(ROOM_SETTING, "2")
    assert c._params(room, 1).p1_additional_runoff == 6
    fake.states.pop(SETTING)
    assert c._params(room, 1).p1_additional_runoff == 2


def test_an_integration_without_it_leaves_it_off_and_holds_nothing(monkeypatch, tmp_path):
    c, _fake, room = _rig(monkeypatch, tmp_path, runoff=None)
    assert c._params(room, 1).p1_additional_runoff == 0
    assert ROOM_SETTING not in c._defaulted_this_loop
    assert ROOM_SETTING not in getattr(room, "_settings_missing", set())


def test_out_of_range_it_is_clamped_and_said(monkeypatch, tmp_path):
    c, fake, room = _rig(monkeypatch, tmp_path, runoff=40)
    assert c._params(room, 1).p1_additional_runoff == 25
    (alert,) = [d for dom, svc, d in fake.calls
                if dom == "persistent_notification" and "p1_additional_runoff" in d.get("message", "")]
    assert "p1_additional_runoff=40 out of [0,25] -> clamped to 25" in alert["message"]


# ---------------------------------------------------------------- a morning through the controller


def test_off_the_ramp_hands_over_at_the_peak_as_before(monkeypatch, tmp_path):
    c, fake, room = _rig(monkeypatch, tmp_path, runoff=0)
    in_p1(room)
    step(c, fake, 80.3)
    assert room.state[1]["phase"] == "P2" and opened(fake) == []
    assert room.state[1]["p1_at_peak"] is True  # remembered either way, used only with runoff on


def test_at_the_peak_it_puts_the_runoff_through_then_hands_over(monkeypatch, tmp_path, capsys):
    c, fake, room = _rig(monkeypatch, tmp_path, runoff=5)
    in_p1(room)
    st = room.state[1]
    assert step(c, fake, 76.0) > 0 and st["p1_at_peak"] is False and st["p1_runoff_pct"] == 0  # a ramp shot
    first = step(c, fake, 80.3)  # the peak: remembered, and this pass's shot is runoff
    assert st["phase"] == "P1" and st["p1_at_peak"] is True
    assert first == pytest.approx(st["p1_runoff_pct"]) and 4.4 <= first <= 4.6  # the ramp's sixth, 4.5%
    second = step(c, fake, 79.4)  # drained back under the peak between shots: still runoff, not the ramp
    assert st["phase"] == "P1" and second == pytest.approx(5 - first, abs=0.1)  # only what is left
    assert st["p1_runoff_pct"] == pytest.approx(5, abs=0.1)
    step(c, fake, 79.6)
    assert st["phase"] == "P2"
    assert len(opened(fake)) == 3
    log = capsys.readouterr().out
    assert "P1 ramp shot 4% for 243 s (~11.3 L): VWC 76% under the 80% peak target" in log
    assert ("P1 runoff shot 4.5% for 273 s (~12.7 L): 0.0% of the 5% additional runoff through since VWC "
            "reached the 80% peak target") in log
    assert "P1 runoff shot 0.5% for 30 s (~1.4 L): 4.5% of the 5% additional runoff through" in log
    assert "CS-402" not in log  # every setting the pass needs is there
    assert "P1 → P2: the 5% additional runoff is through (5.0%), EC 2.8 back in range" in log


def test_the_runoff_shot_waits_the_time_between_p1_shots(monkeypatch, tmp_path):
    c, fake, room = _rig(monkeypatch, tmp_path, runoff=5)
    in_p1(room, p1_at_peak=True, p1_runoff_pct=1.0, last_shot=Clock.now() - timedelta(minutes=5))
    at = Clock.now()
    assert step(c, fake, 80.2, minutes=1) == 0  # 5 of 15 minutes: nothing yet
    conditions = {item["rule"]: item for item in fake.sets[WAITING][1]["conditions"]}
    assert conditions["p1_runoff"]["in_min"] == 10.0 and conditions["p1_runoff"]["runoff_left"] == 4.0
    assert controller.next_text(fake.sets[WAITING][1]["conditions"], at) == (
        "runoff shot at 11:10 (1% of 5% through) · P2 after 4% more runoff with pwEC ≤ 3.45 (now 2.8),"
        " or after 8 more P1 shots")


def test_a_spent_daily_limit_ends_the_runoff_where_it_is(monkeypatch, tmp_path, capsys):
    c, fake, room = _rig(monkeypatch, tmp_path, runoff=5, extra={"max_daily_volume": 50})
    in_p1(room, p1_at_peak=True, p1_runoff_pct=1.2, daily_vol=50.0)
    step(c, fake, 80.2)
    st = room.state[1]
    assert st["phase"] == "P2" and opened(fake) == []
    assert ("P1 → P2: the daily water limit is spent, so the additional runoff stopped at 1.2% of 5%, "
            "EC 2.8 back in range") in capsys.readouterr().out


def test_maximum_p1_shots_still_ends_p1(monkeypatch, tmp_path):
    c, fake, room = _rig(monkeypatch, tmp_path, runoff=10)
    in_p1(room, shots=12, p1_at_peak=True, p1_runoff_pct=2.0)
    step(c, fake, 80.2)
    assert room.state[1]["phase"] == "P2" and opened(fake) == []


def test_a_ramp_that_starts_at_its_peak_counts_its_first_shot_as_runoff(monkeypatch, tmp_path):
    """P0 timed out on a zone still at its peak: the ramp is there already, and the shot fired on the
    pass P1 begins is counted as runoff."""
    c, fake, room = _rig(monkeypatch, tmp_path, runoff=5, extra={"p0_maximum_wait_time": 45})
    room.state[1].update(phase="P0", shots=0, daily_vol=0.0, last_daily_reset=Clock.now().date(),
                         last_phase_change=Clock.now() - timedelta(minutes=50), peak=80.5,
                         last_shot=Clock.now() - timedelta(hours=10))
    delivered = step(c, fake, 80.5)
    st = room.state[1]
    assert st["phase"] == "P1" and st["p1_at_peak"] is True
    assert delivered > 0 and st["p1_runoff_pct"] == pytest.approx(delivered)


# ---------------------------------------------------------------- kept, and started again


def test_the_count_survives_a_restart_and_is_not_put_through_twice(monkeypatch, tmp_path):
    path = tmp_path / "state.json"
    c, fake, room = _rig(monkeypatch, tmp_path, runoff=5, state_path=path)
    in_p1(room)
    step(c, fake, 80.3)
    done = room.state[1]["p1_runoff_pct"]
    assert 3.5 <= done <= 4.1
    saved = json.loads(path.read_text())
    zone = next(iter(saved.values()))["1"] if "1" not in saved else saved["1"]
    assert zone["p1_at_peak"] is True and zone["p1_runoff_pct"] == pytest.approx(done)
    # The controller restarts: a new process reads the file and carries on.
    c2, fake2, room2 = _rig(monkeypatch, tmp_path, runoff=5, state_path=path)
    st = room2.state[1]
    assert (st["phase"], st["p1_at_peak"], st["p1_runoff_pct"]) == ("P1", True, pytest.approx(done))
    left = step(c2, fake2, 79.0)  # under the peak after the restart: still runoff, only what is left
    assert left == pytest.approx(5 - done, abs=0.1)
    step(c2, fake2, 79.0)
    assert st["phase"] == "P2"


@pytest.mark.parametrize("saved", [
    {},  # a state file from before the setting
    {"p1_at_peak": "yes", "p1_runoff_pct": "lots"},
    {"p1_at_peak": None, "p1_runoff_pct": float("nan")},
    {"p1_at_peak": 1, "p1_runoff_pct": -3},
])
def test_an_old_or_damaged_state_file_starts_with_no_peak_and_no_runoff(monkeypatch, tmp_path, saved):
    path = tmp_path / "state.json"
    zone = {"phase": "P1", "shots": 3, "daily_vol": 12.0, **saved}
    path.write_text(json.dumps({"default": {"1": zone}}).replace("NaN", '"NaN"'))
    c, _fake, room = _rig(monkeypatch, tmp_path, runoff=5, state_path=path)
    st = room.state[1]
    assert (st["phase"], st["shots"]) == ("P1", 3)
    assert st["p1_at_peak"] is False and st["p1_runoff_pct"] == 0.0


def test_p1_set_by_hand_starts_the_runoff_again(monkeypatch, tmp_path):
    """A zone moved back to P1 by hand (from P2, with this morning's runoff through) ramps again from
    nothing: no peak reached, no runoff yet."""
    c, fake, room = _rig(monkeypatch, tmp_path, runoff=5)
    in_p1(room, phase="P2", p1_at_peak=True, p1_runoff_pct=5.0)
    fake.set_state("select.crop_steering_zone_1_set_phase", "P1")
    step(c, fake, 70.0)
    st = room.state[1]
    assert st["phase"] == "P1" and st["p1_at_peak"] is False
    assert st["p1_runoff_pct"] == 0.0  # the ramp shot that pass fired is not runoff


def test_a_new_day_starts_with_no_peak_and_no_runoff(monkeypatch, tmp_path):
    c, fake, room = _rig(monkeypatch, tmp_path, runoff=5)
    in_p1(room, p1_at_peak=True, p1_runoff_pct=3.0)
    room.state[1]["last_daily_reset"] = (Clock.now() - timedelta(days=1)).date()
    step(c, fake, 70.0)
    st = room.state[1]
    assert st["phase"] in ("P0", "P1")
    assert st["p1_at_peak"] is False and st["p1_runoff_pct"] == 0.0


def test_a_test_shot_is_not_runoff(monkeypatch, tmp_path):
    c, _fake, room = _rig(monkeypatch, tmp_path, runoff=5)
    in_p1(room, p1_at_peak=True, p1_runoff_pct=1.0)
    c._advance_shot_counters(room, 1, 1.0, delivered_l=3.0, steering=False)
    assert room.state[1]["p1_runoff_pct"] == 1.0


def test_a_shot_cut_short_counts_what_it_gave(monkeypatch, tmp_path):
    c, _fake, room = _rig(monkeypatch, tmp_path, runoff=5)
    in_p1(room, p1_at_peak=True, p1_runoff_pct=1.0)
    c._advance_shot_counters(room, 1, 4.0, delivered_l=SUBSTRATE_L * 0.015)  # a 4% shot that gave 1.5%
    assert room.state[1]["p1_runoff_pct"] == pytest.approx(2.5)


def test_in_p2_or_before_the_peak_nothing_counts(monkeypatch, tmp_path):
    c, _fake, room = _rig(monkeypatch, tmp_path, runoff=5)
    in_p1(room)
    c._advance_shot_counters(room, 1, 3.0, delivered_l=SUBSTRATE_L * 0.03)
    assert room.state[1]["p1_runoff_pct"] == 0.0
    room.state[1].update(phase="P2", p1_at_peak=True)
    c._advance_shot_counters(room, 1, 3.0, delivered_l=SUBSTRATE_L * 0.03)
    assert room.state[1]["p1_runoff_pct"] == 0.0


# ---------------------------------------------------------------- a room on one valve


def test_zones_on_one_valve_follow_the_first_zones_runoff(monkeypatch, tmp_path):
    c, _fake, room = _rig(monkeypatch, tmp_path, runoff=5, zones=2)
    room.state[1].update(phase="P1", p1_at_peak=True, p1_runoff_pct=2.5)
    room.state[2].update(phase="P1", p1_at_peak=False, p1_runoff_pct=0.0)
    c._follow_lead(room, [1, 2])
    assert (room.state[2]["p1_at_peak"], room.state[2]["p1_runoff_pct"]) == (True, 2.5)


# ---------------------------------------------------------------- in words


def test_the_log_says_a_runoff_shot_and_the_hand_over_in_words():
    """The engine's own reasons, in the log's words."""
    from crop_steering_engine import decide
    from test_log_words import P, S

    p = P(p1_additional_runoff=5)
    reason = decide(S(phase="P1", vwc=61, ec=5, shot_count=4), p)[4]
    assert log_words.shot(reason) == (
        "runoff shot", "0.0% of the 5% additional runoff through since VWC reached the 60% peak target")
    through = S(phase="P1", vwc=59, ec=5, shot_count=6, p1_at_peak=True, p1_runoff_pct=5.0)
    assert log_words.transition(decide(through, p)[4]) == (
        "the 5% additional runoff is through (5.0%), EC 5.0 back in range")
    spent = S(phase="P1", vwc=61, ec=5, shot_count=6, p1_at_peak=True, p1_runoff_pct=2.0, daily_vol=300)
    assert log_words.transition(decide(spent, P(p1_additional_runoff=5, max_daily_volume=300))[4]) == (
        "the daily water limit is spent, so the additional runoff stopped at 2.0% of 5%, EC 5.0 back in range")
    blind = S(phase="P1", vwc=59, ec=None, ec_smooth=None, shot_count=6, p1_at_peak=True, p1_runoff_pct=5.0)
    assert log_words.transition(decide(blind, p)[4]) == (
        "the 5% additional runoff is through (5.0%), but EC is unknown, so its flush is unverified")


def test_the_next_step_words_before_and_past_the_peak():
    at = datetime(2026, 12, 9, 8, 0)
    before = [
        {"rule": "p1_ramp", "shot": True, "metric": "vwc", "op": "<", "value": 80, "now": 72, "in_min": 5},
        {"rule": "p1_done", "to": "P2", "metric": "vwc", "op": ">=", "value": 80, "now": 72, "shots_left": 0,
         "ec_max": 3.45, "ec_now": 2.8, "runoff": 5, "runoff_left": 5, "peak_reached": False},
        {"rule": "p1_max_shots", "to": "P2", "shots_left": 6},
    ]
    assert controller.next_text(before, at) == (
        "ramp shot at 08:05 (VWC 72% under 80%) · P2 once VWC ≥ 80% and then 5% has run off with pwEC ≤ 3.45"
        " (now 2.8), or after 6 more P1 shots")
    through = [
        {"rule": "p1_ramp", "shot": True, "metric": "vwc", "op": "<", "value": 80, "now": 79, "in_min": 0},
        {"rule": "p1_done", "to": "P2", "metric": "vwc", "op": ">=", "value": 80, "now": 79, "shots_left": 2,
         "runoff": 5, "runoff_left": 0, "peak_reached": True},
    ]
    assert controller.next_text(through, at) == "ramp shot due (VWC 79% under 80%) · P2 after 2 more shots"


# ---------------------------------------------------------------- the HA cards' next event


def test_the_cards_say_a_runoff_shot_is_next():
    import cards

    at = datetime(2026, 12, 9, 8, 0)
    conditions = [
        {"rule": "p1_runoff", "shot": True, "to": None, "in_min": 6.0, "runoff": 5, "runoff_done": 1.5,
         "runoff_left": 3.5},
        {"rule": "p1_done", "to": "P2", "metric": "vwc", "op": ">=", "value": 80, "now": 79.4,
         "shots_left": 0, "runoff": 5, "runoff_left": 3.5, "peak_reached": True},
        {"rule": "p1_max_shots", "to": "P2", "shots_left": 6},
    ]
    assert cards.zone_events(conditions, at, 1.5, 5) == [(at + timedelta(minutes=6), "Runoff shot", False, "P1")]
    assert cards.zone_events(conditions, at, 1.5, 5, watering=False) == []


# ---------------------------------------------------------------- the engine twin keeps the same books


def test_the_twin_puts_the_runoff_through_and_it_drains_away():
    """The setpoint supervisor's plant twin (engine_twin) keeps P1's runoff as the controller does: a day
    with 5% puts 5% of the substrate through past the peak, and the twin's pot drains it away."""
    import curve_tracker as ct
    import engine_twin as et

    model = ct.ZoneModel(knee=36.0, gain=0.6, day_rate=0.72, night_rate=0.37)
    setpoints = dict(p1_target_vwc=35.5, p2_vwc_threshold=33.0, p2_shot_size=2.0, p1_initial_shot_size=2.0,
                     p1_shot_size_increment=0.5, p1_maximum_shots=20, p1_minimum_shots=1,
                     p1_time_between_shots=20, dryback_target=10.0, p0_maximum_wait_time=60,
                     ec_target_p0=3.0, ec_target_p1=4.5, ec_target_p2=6.0, p3_emergency_vwc_threshold=22.0,
                     p3_emergency_shot_size=2.0, max_daily_volume=200.0, field_capacity=40.0, maximum_ec=8.5,
                     watchdog_hours=3.0)

    def morning(runoff):
        seen = []
        trace, _changes = et.run(model, {**setpoints, "p1_additional_runoff": runoff}, 31.5, 4.4, 3.0,
                                 supervisor=lambda ctx: seen.append(ctx) or [], every_min=1)
        ramp = [r for r in trace if r["phase"] == "P1"]
        p1_pct = sum(r["shot"] for r in ramp)
        p1_end = max(seen.index(ctx) for ctx in seen if ctx["phase"] == "P1")
        return p1_pct, seen[p1_end + 30]["runoff_today"], len([r for r in ramp if r["shot"]])

    base_pct, base_runoff, base_shots = morning(0)
    pct, runoff, shots = morning(5)
    assert shots > base_shots
    assert pct == pytest.approx(base_pct + 5, abs=0.3)  # 5% more of the substrate went in, in P1
    # The pot keeps the half point from the peak target to its knee; the rest drains: 5% x 0.6 points.
    assert runoff - base_runoff == pytest.approx(5 * model.gain - 0.5, abs=0.4)
