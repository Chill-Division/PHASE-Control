"""What the dashboard's sidebar reads: the real descriptor entity says which integration is loaded."""

import json
from pathlib import Path

from test_setup_entry import _install
from test_upgrade_in_place import DESCRIPTOR, _upgrade

MANIFEST = json.loads(
    (Path(__file__).parents[1] / "custom_components/crop_steering/manifest.json").read_text()
)


async def test_a_fresh_install_publishes_the_integration_version(hass):
    await _install(hass)
    assert hass.states.get(DESCRIPTOR).attributes["integration_version"] == MANIFEST["version"]


async def test_an_upgraded_old_install_publishes_it_too_and_its_fingerprint_inputs_do_not_move(hass):
    await _upgrade(hass, "entry_2_18_one_switch_tent.json")
    attrs = hass.states.get(DESCRIPTOR).attributes
    assert attrs["integration_version"] == MANIFEST["version"]
    assert "plumbing" not in attrs  # still undeclared: nothing the controller fingerprints changed


async def test_the_controller_says_cs_406_once_it_and_the_integration_have_differed_30_minutes(
    hass, controller_for, monkeypatch
):
    """The integration's own descriptor says which version it is, and the controller compares its
    own with it: a notification (CS-406) once they have differed for 30 minutes, none before."""
    from datetime import datetime, timedelta

    import controller

    await _install(hass)
    monkeypatch.setattr(controller, "CONTROLLER_VERSION", "0.0.1")

    class Clock(datetime):
        instant = datetime.now()

        @classmethod
        def now(cls, tz=None):
            return cls.instant.replace(tzinfo=tz) if tz else cls.instant

    monkeypatch.setattr(controller, "datetime", Clock)
    c, fake, _clock = controller_for({"enable_flag": "switch.crop_steering_engine_enabled"})
    room = c.rooms[0]
    start = Clock.instant

    def created():
        return [
            data
            for dom, svc, data in fake.calls
            if (dom, svc) == ("persistent_notification", "create")
            and data.get("notification_id") == "f2_versions"
        ]

    c._publish_needs_you(room, {}, "on")
    Clock.instant = start + timedelta(minutes=29)
    c._publish_needs_you(room, {}, "on")
    assert created() == []
    Clock.instant = start + timedelta(minutes=30)
    c._publish_needs_you(room, {}, "on")
    (note,) = created()
    assert note["title"] == "Controller app out of date (CS-406)"
    assert note["message"].startswith(
        f"The integration is {MANIFEST['version']} and the controller app is 0.0.1."
    )
