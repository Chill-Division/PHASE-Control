"""The controller says which version it is, so the dashboard can show what is actually running.

It reads the number from the config.yaml it was built from (the Dockerfile copies that file next
to the module), so there is nothing to bump anywhere else, and these tests are the "don't forget"
that a second copy would have needed: they fail if the report and config.yaml ever disagree, or
if the Dockerfile stops shipping the file (the image would then report "unknown", silently).
"""
import json
import pathlib
import re

import controller
from test_controller import _build, _desc

ADDON = pathlib.Path(__file__).parents[1]
KILL = "input_boolean.kill"


def _config_version():
    return re.search(r'^version:\s*"?([^"\s]+)', (ADDON / "config.yaml").read_text(), re.M).group(1)


def test_the_controller_reports_the_version_in_config_yaml():
    assert controller.CONTROLLER_VERSION == _config_version()
    assert re.fullmatch(r"\d+\.\d+\.\d+", controller.CONTROLLER_VERSION)


def test_in_the_image_it_is_read_from_the_copy_the_dockerfile_ships(tmp_path):
    (tmp_path / "addon.yaml").write_text('name: x\nversion: "9.8.7"  # from the build\nslug: f2_control\n')
    assert controller.read_controller_version(str(tmp_path)) == "9.8.7"
    dockerfile = (ADDON / "Dockerfile").read_text()
    assert "COPY config.yaml /app/addon.yaml" in dockerfile
    assert dockerfile.index("COPY f2_control /app") < dockerfile.index("COPY config.yaml /app/addon.yaml")
    assert "config.yaml" not in (ADDON / ".dockerignore").read_text()  # or the COPY has nothing to copy


def test_an_unreadable_version_is_reported_as_unknown_not_guessed(tmp_path):
    assert controller.read_controller_version(str(tmp_path / "nowhere" / "deeper")) == "unknown"
    (tmp_path / "addon.yaml").write_text("name: no version line here\n")
    nested = tmp_path / "pkg"
    nested.mkdir()
    assert controller.read_controller_version(str(nested)) == "unknown"


def test_every_heartbeat_carries_it():
    c, fake = _build(
        {"num_zones": 1, "enable_flag": KILL},
        states={"sensor.crop_steering_engine_config": ("ok", _desc(enable_flag=KILL)), KILL: ("off", {})},
    )
    c._heartbeat(c.rooms[0], controller.datetime.now(), None)
    attrs = fake.sets["sensor.crop_steering_controller_heartbeat"][1]  # what the controller published
    assert attrs["controller_version"] == _config_version()
    assert attrs["engine"] == "crop-steering-controller"  # and nothing that was there has gone


def test_the_integrations_version_in_the_descriptor_does_not_touch_the_setup_fingerprint():
    """The integration now publishes `integration_version` in the descriptor. If that leaked into
    the fingerprint, every room would come back from every integration update blocked behind a
    disarm cycle (the 2026-09-20 outage, on a schedule)."""
    room = type("R", (), {"enable_flag": KILL})()
    attrs = _desc(enable_flag=KILL, setup_revision=4, active=True, active_zone_ids=[1])
    before = controller.Controller._setup_fingerprint(attrs, room)
    after = controller.Controller._setup_fingerprint({**attrs, "integration_version": "2.19.1"}, room)
    later = controller.Controller._setup_fingerprint({**attrs, "integration_version": "3.0.0"}, room)
    assert before == after == later
    assert "integration_version" not in json.loads(after)


# CS-406: the two halves report different versions, said as a notification as well as on the cards.
class _Clock(controller.datetime):
    instant = None

    @classmethod
    def now(cls, tz=None):
        return cls.instant.replace(tzinfo=tz) if tz else cls.instant


def _apart(monkeypatch, integration="1.11.1", ours="1.12.0"):
    """One room whose integration reports `integration`, this app `ours`, at 14:00."""
    monkeypatch.setattr(controller, "CONTROLLER_VERSION", ours)
    monkeypatch.setattr(controller, "datetime", _Clock)
    _Clock.instant = _Clock(2026, 12, 10, 14, 0)
    c, fake = _build({"enable_flag": KILL}, states={
        "sensor.crop_steering_engine_config": ("ok", _desc(enable_flag=KILL, integration_version=integration)),
        KILL: ("on", {}),
    })
    return c, fake, c.rooms[0]


def _at(c, room, minutes):
    _Clock.instant = _Clock(2026, 12, 10, 14, 0) + controller.timedelta(minutes=minutes)
    c._publish_needs_you(room, {}, "on")


def _notes(fake, service="create"):
    return [d for dom, svc, d in fake.calls
            if (dom, svc) == ("persistent_notification", service) and d.get("notification_id") == "f2_versions"]


def test_versions_apart_for_30_minutes_are_said_once_and_go_once_they_match(monkeypatch):
    c, fake, room = _apart(monkeypatch)
    for minute in (0, 10, 29):
        _at(c, room, minute)
    assert _notes(fake) == []  # updating one half and then the other raises nothing
    _at(c, room, 30)
    (note,) = _notes(fake)
    assert note["title"] == "Integration out of date (CS-406)"
    assert note["message"].startswith(
        "The integration is 1.11.1 and the controller app is 1.12.0. They're released as a pair, and until "
        "they match, a newer setting may do nothing and the dashboard may describe the controller wrongly. "
        "It doesn't stop watering. Update PHASE Control in Settings → Updates and restart Home Assistant.")
    assert "Code CS-406." in note["message"]
    # Once, not every half hour: it stays until it is dismissed or they match.
    for minute in (61, 120, 300):
        _at(c, room, minute)
    assert len(_notes(fake)) == 1
    # The integration is updated and Home Assistant restarted: it goes.
    room_desc = fake.states["sensor.crop_steering_engine_config"]
    fake.set_state("sensor.crop_steering_engine_config", room_desc[0], {**room_desc[1], "integration_version": "1.12.0"})
    _at(c, room, 301)
    assert len(_notes(fake, "dismiss")) == 1
    _at(c, room, 302)
    assert len(_notes(fake, "dismiss")) == 1  # once


def test_the_card_names_the_code_and_says_which_half_is_behind(monkeypatch):
    import cards
    (item,) = cards.needs_you(zones=[], versions=("1.12.0", "1.11.1"))
    assert (item["severity"], item["title"]) == ("warning", "Controller app out of date (CS-406)")
    # The notification says the same, from the room's card publishing, whether the room is on or not.
    c, fake, room = _apart(monkeypatch, integration="1.12.0", ours="1.11.1")
    _at(c, room, 0)
    _at(c, room, 30)
    assert _notes(fake)[0]["title"] == "Controller app out of date (CS-406)"
    assert "Update the PHASE Controller app in Settings → Updates." in _notes(fake)[0]["message"]


def test_after_a_restart_one_left_up_goes_once_they_match_and_nothing_is_compared_with_unknown(monkeypatch):
    c, fake, room = _apart(monkeypatch, integration="1.12.0", ours="1.12.0")
    _at(c, room, 0)
    _at(c, room, 1)
    assert len(_notes(fake, "dismiss")) == 1 and _notes(fake) == []
    c, fake, room = _apart(monkeypatch, integration="1.11.1", ours="unknown")
    for minute in (0, 30, 60):
        _at(c, room, minute)
    assert _notes(fake) == [] and _notes(fake, "dismiss") == []
