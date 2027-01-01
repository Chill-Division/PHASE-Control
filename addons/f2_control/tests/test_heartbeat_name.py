"""The heartbeat is `controller_heartbeat`. Up to 2.1.0 it was `ai_heartbeat`, and nothing here is AI.

Three things still know the old name, and none may be left thinking the controller is down: an
integration that has not been updated yet, a card somebody copied onto their own dashboard, and their
own automations. A new system never has it.
"""
import json
import os
import pathlib

import controller
import fake_ha
import pytest
from test_controller import _desc

KILL = "input_boolean.kill"
NEW, OLD = "sensor.crop_steering_controller_heartbeat", "sensor.crop_steering_ai_heartbeat"


def _start(*, integration="now", ran_before=False, **options):
    """The app starting on a system whose integration is the one of now, an older one (its descriptor
    doesn't name the heartbeat), or not there yet, and which has run the app before or hasn't."""
    state = pathlib.Path(os.environ["F2_STATE_PATH"])
    if ran_before:
        state.write_text("{}")
    fake = fake_ha.FakeHA()
    known = {"heartbeat": "controller_heartbeat"} if integration == "now" else {}
    if integration is not None:
        fake.set_state("sensor.crop_steering_engine_config", "ok", _desc(enable_flag=KILL, **known))
    for entity in (KILL, "switch.p", "switch.m", "switch.v1"):
        fake.set_state(entity, "off")
    fake_ha.install(controller, fake, {"num_zones": 1, "enable_flag": KILL, **options})
    return controller.Controller(), fake


def _beat(c, fake, now=None):
    fake.sets.clear()
    c._heartbeat(c.rooms[0], now or controller.datetime.now(), None)
    return {entity: fake.sets[entity] for entity in (NEW, OLD) if entity in fake.sets}


def test_a_new_system_never_has_the_old_name_even_after_a_restart():
    c, fake = _start()
    assert set(_beat(c, fake)) == {NEW}
    c._save_state()  # from here on the app's own state is there, as on any system
    c, fake = _start()
    assert set(_beat(c, fake)) == {NEW}
    c._say_stopped(controller.datetime.now())
    assert fake.sets[NEW][0] == "stopped" and OLD not in fake.sets


def test_a_system_that_has_had_the_old_name_keeps_a_small_copy_for_its_cards():
    c, fake = _start(ran_before=True)
    beats = _beat(c, fake)
    assert beats[NEW][0] == beats[OLD][0] == "healthy"
    # What a copied card reads is its state and when it was last written, so the time is enough. The rest
    # would go into Home Assistant's database twice.
    assert beats[OLD][1] == {"last_beat": beats[NEW][1]["last_beat"], "renamed_to": NEW}
    c._say_stopped(controller.datetime.now())
    assert fake.sets[OLD][0] == "stopped" and fake.sets[OLD][1]["renamed_to"] == NEW
    c, fake = _start()  # and after a restart
    assert set(_beat(c, fake)) == {NEW, OLD}


@pytest.mark.parametrize("ran_before", [False, True])
def test_an_integration_that_only_knows_the_old_name_gets_all_of_it(ran_before):
    """The app updates on its own, before Home Assistant restarts on the new integration, and a fresh
    install can get the two a release apart: the older one reads nothing else."""
    c, fake = _start(integration="older", ran_before=ran_before)
    beats = _beat(c, fake)
    assert beats[OLD] == beats[NEW] and beats[OLD][1]["enable_flag"] == KILL
    # The integration is updated and Home Assistant restarts: the next pass reads its descriptor
    fake.set_state("sensor.crop_steering_engine_config", "ok", _desc(enable_flag=KILL, heartbeat="controller_heartbeat"))
    c._check_setups()
    after = _beat(c, fake)
    assert (set(after[OLD][1]) == {"last_beat", "renamed_to"}) if ran_before else set(after) == {NEW}
    # What an older integration was given is not left behind on a system that keeps no copy
    assert fake.removed == ([] if ran_before else [OLD])


def test_before_home_assistant_has_said_which_integration_it_has():
    c, fake = _start(integration=None, ran_before=True)
    beats = _beat(c, fake)
    assert beats[OLD] == beats[NEW]  # it may be an older one, as it was until now
    c, fake = _start(integration=None)
    c._old_beat = False  # a new system
    assert set(_beat(c, fake)) == {NEW}


def test_the_switch_in_the_apps_configuration_decides_either_way():
    c, fake = _start(ran_before=True, old_heartbeat_name=False)
    assert set(_beat(c, fake)) == {NEW} and fake.removed == [OLD]
    _beat(c, fake)
    assert fake.removed == [OLD]  # once: nothing posts it from here on
    c, fake = _start(old_heartbeat_name=True)
    assert set(_beat(c, fake)) == {NEW, OLD}
    # Off, it still tells an older integration what it needs
    c, fake = _start(integration="older", old_heartbeat_name=False)
    assert _beat(c, fake)[OLD][1]["enable_flag"] == KILL


def test_a_named_rooms_heartbeat_is_renamed_too():
    c, fake = _start(ran_before=True)
    room = c.rooms[0]
    room.prefix = "veg_"
    fake.sets.clear()
    c._heartbeat(room, controller.datetime.now(), None)
    assert set(fake.sets) == {"sensor.crop_steering_veg_controller_heartbeat", "sensor.crop_steering_veg_ai_heartbeat"}


def test_the_name_in_the_descriptor_is_no_change_of_setup():
    """An update that adds it must not hold a room until its watering is switched off and on."""
    room = type("R", (), {"enable_flag": KILL})()
    attrs = _desc(enable_flag=KILL, setup_revision=4, active=True, active_zone_ids=[1])
    before = controller.Controller._setup_fingerprint(attrs, room)
    after = controller.Controller._setup_fingerprint({**attrs, "heartbeat": "controller_heartbeat"}, room)
    assert before == after and "heartbeat" not in json.loads(after)
