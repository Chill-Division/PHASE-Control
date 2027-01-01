"""A tiny in-memory Home Assistant double for driving controller.py in tests.

Patches the controller module's REST shims (ha_get / ha_call / ha_get_all / ha_set / ha_remove)
and load_options so a Controller can be constructed and stepped with no live HA and
no /data files.
"""
from __future__ import annotations

from datetime import datetime, timezone

_CURRENT_TIMESTAMP = object()


class _Read(tuple):
    """(state, attributes, last_updated), plus `last_changed` as Home Assistant reports it."""

    last_changed = None


class FakeHA:
    def __init__(self):
        # entity_id -> (state, attributes, last_updated_iso)
        self.states: dict[str, tuple] = {}
        self.changed: dict[str, str] = {}  # entity_id -> last_changed_iso (when the VALUE last changed)
        self.calls: list[tuple] = []  # (domain, service, data)
        self.sets: dict[str, tuple] = {}  # entity_id -> (state, attributes)
        self.removed: list[str] = []  # entity_ids whose state the controller took away
        self.history: dict[str, list] = {}  # entity_id -> what ha_history returns (a test's own)
        self.running = True  # False: Home Assistant is away (restarting, updating) - see ha_running

    # ---- state helpers ----
    def set_state(self, entity_id, state, attributes=None, last_updated=_CURRENT_TIMESTAMP):
        if last_updated is _CURRENT_TIMESTAMP:
            last_updated = datetime.now(timezone.utc).isoformat()
        previous = self.states.get(entity_id)
        if previous is None or previous[0] != str(state):
            self.changed[entity_id] = last_updated
        self.states[entity_id] = (str(state), attributes or {}, last_updated)

    # ---- controller shims ----
    def ha_get(self, entity, timeout=8):
        if not self.running:  # unreachable: nothing reads, as the controller's ha_get gives it
            return _Read((None, {}, None))
        read = _Read(self.states.get(entity, (None, {}, None)))
        read.last_changed = self.changed.get(entity) if entity in self.states else None
        return read

    def ha_call(self, domain, service, **data):
        if not self.running:  # unreachable: the call never gets there
            return False
        self.calls.append((domain, service, data))
        # emulate a switch actually toggling, so valve read-back sees the new state; as in Home
        # Assistant, its attributes (its friendly name) stay
        if domain == "switch" and "entity_id" in data:
            previous = self.states.get(data["entity_id"])
            self.set_state(
                data["entity_id"],
                "on" if service == "turn_on" else "off",
                previous[1] if previous else None,
            )
        return True

    def ha_history(self, entity, since, timeout=12):
        """What the recorder holds from `since`: a test's own list, else the state the entity is in now."""
        if not self.running:
            return None
        if entity in self.history:
            return self.history[entity]
        if entity not in self.states:
            return None
        return [(self.states[entity][0], self.changed.get(entity))]

    def ha_running(self, timeout=5):
        return self.running

    def ha_get_all(self):
        out = []
        for eid, (state, attrs, _lu) in self.states.items():
            out.append({"entity_id": eid, "state": state, "attributes": attrs})
        return out

    def ha_set(self, entity, state, attributes=None, timeout=None):
        if self.running:
            self.sets[entity] = (state, attributes or {})

    def ha_remove(self, entity, timeout=None):
        if self.running:
            self.removed.append(entity)


def install(controller, fake: FakeHA, options: dict):
    """Point the controller module's IO functions at `fake` and its options at `options`.

    Returns the original callables so a test can restore them if needed.
    """
    orig = (
        controller.load_options,
        controller.ha_get,
        controller.ha_call,
        controller.ha_get_all,
        controller.ha_set,
        controller.ha_history,
        controller.ha_running,
        controller.ha_remove,
    )
    controller.load_options = lambda: dict(options)
    controller.ha_get = fake.ha_get
    controller.ha_call = fake.ha_call
    controller.ha_get_all = fake.ha_get_all
    controller.ha_set = fake.ha_set
    controller.ha_remove = fake.ha_remove
    controller.ha_history = fake.ha_history
    controller.ha_running = fake.ha_running
    return orig
