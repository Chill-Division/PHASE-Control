"""Each setting is used as set, across the whole range its Home Assistant box takes.

On 18 Dec a grow's Maximum EC took 20 and the engine used 15, with CS-401 saying so. Its box took 1
to 20 and the engine 3 to 15. Other boxes took more than the engine used too, and the daily water
limit's took less than the engine's floor. Every setting of a zone, at either end of its box and in
either steering mode, now reaches the real controller without CS-401.
"""

from test_setup_entry import _install

MODE = "select.crop_steering_zone_1_steering_mode"


async def test_every_setting_is_used_at_either_end_of_its_box(hass, controller_for, monkeypatch):
    await _install(hass)
    c, fake, _clock = controller_for({})
    room = c.rooms[0]
    raised = []
    monkeypatch.setattr(c, "_alert", lambda key, code, *_a, **_k: raised.append((key, code)))
    settings = [
        state
        for state in hass.states.async_all("number")
        if state.entity_id.startswith("number.crop_steering_zone_1_")
    ]
    assert len(settings) > 25
    for mode in ("Vegetative", "Generative"):
        fake.set_state(MODE, mode, fake.states[MODE][1])
        for state in settings:
            saved, attributes, _updated = fake.states[state.entity_id]
            for value in (attributes["min"], attributes["max"]):
                fake.set_state(state.entity_id, str(value), attributes)
                raised.clear()
                c._params(room, 1)
                # Minimum P1 shots over the maximum is a check between two settings, and stays one.
                clipped = [
                    key
                    for key, code in raised
                    if code == "CS-401" and not key.endswith("_p1_min_shots")
                ]
                assert not clipped, (mode, state.entity_id, value, clipped)
            fake.set_state(state.entity_id, saved, attributes)
