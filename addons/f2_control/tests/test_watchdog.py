"""The app switches on its own Watchdog, once.

With it the Supervisor starts a crashed controller again, and the next start switches off what an
interrupted shot left on (test_interrupted_shot.py). It is off on a new install. Somebody who switches
it off afterwards means it, so it is never switched on twice."""
import pytest

import controller
import fake_ha


class Answer:
    def __init__(self, body, status=200):
        self.body, self.status = body, status

    def raise_for_status(self):
        if self.status >= 400:
            raise OSError(f"{self.status} from the Supervisor")

    def json(self):
        return self.body


class Supervisor:
    """What the Supervisor answers an app about itself."""

    def __init__(self, watchdog=False, status=200):
        self.watchdog, self.status, self.asked = watchdog, status, []

    def get(self, url, **_kwargs):
        self.asked.append(("get", url))
        return Answer({"result": "ok", "data": {"watchdog": self.watchdog}}, self.status)

    def post(self, url, json=None, **_kwargs):
        self.asked.append(("post", url, json))
        self.watchdog = json["watchdog"]
        return Answer({"result": "ok", "data": {}}, self.status)


@pytest.fixture
def start(monkeypatch, tmp_path):
    """Start the controller against a Supervisor, as often as a test likes, with one /data."""
    fake = fake_ha.FakeHA()
    fake_ha_names = ("ha_get", "ha_call", "ha_get_all", "ha_set")
    for name in fake_ha_names:
        monkeypatch.setattr(controller, name, getattr(fake, name))
    monkeypatch.setattr(controller, "load_options", lambda: {"num_zones": 1})
    monkeypatch.setattr(controller, "SUPERVISOR", "http://supervisor")
    monkeypatch.setattr(controller, "TOKEN", "a-token")
    monkeypatch.setenv("F2_STATE_PATH", str(tmp_path / "state.json"))
    lines = []
    monkeypatch.setattr(controller, "log", lambda *said: lines.append(" ".join(map(str, said))))

    def go(supervisor):
        monkeypatch.setattr(controller, "_S", supervisor)
        lines.clear()
        controller.Controller()._watchdog_on()
        return [line for line in lines if "Watchdog" in line]

    return go


def test_the_first_start_switches_it_on_and_says_so(start):
    supervisor = Supervisor()
    said = start(supervisor)
    assert supervisor.asked == [
        ("get", "http://supervisor/addons/self/info"),
        ("post", "http://supervisor/addons/self/options", {"watchdog": True}),
    ]
    assert len(said) == 1 and "is now on" in said[0]


@pytest.mark.parametrize("was", [False, True])
def test_one_switched_off_afterwards_stays_off(start, was):
    """Also one that was on already when this first looked."""
    supervisor = Supervisor(watchdog=was)
    start(supervisor)
    assert supervisor.watchdog is True
    supervisor.watchdog, supervisor.asked = False, []
    assert start(supervisor) == [] and supervisor.asked == [] and supervisor.watchdog is False


def test_one_that_is_on_is_left_as_it_is_and_nothing_is_said(start):
    supervisor = Supervisor(watchdog=True)
    assert start(supervisor) == [] and [kind for kind, *_ in supervisor.asked] == ["get"]


def test_a_supervisor_that_refuses_is_asked_again_at_the_next_start(start):
    said = start(Supervisor(status=403))
    assert len(said) == 1 and "could not be checked" in said[0]
    supervisor = Supervisor()
    start(supervisor)
    assert supervisor.watchdog is True


def test_with_no_supervisor_there_is_nothing_to_switch(start, monkeypatch):
    monkeypatch.setattr(controller, "SUPERVISOR", None)
    supervisor = Supervisor()
    assert start(supervisor) == [] and supervisor.asked == []
