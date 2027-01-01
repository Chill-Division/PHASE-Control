"""The controller app's heartbeat: the sensor it posts for each room every minute.

Up to 2.1.0 it was called `ai_heartbeat`. The two halves are updated one after the other, and either
can be put back to an older version, so the other name still counts where it is the one that was heard
from last. The small copy a newer controller keeps under the old name, for cards copied onto people's
own dashboards, says `renamed_to` and is never read here: it carries nothing but the time.
"""

from __future__ import annotations

from .const import DOMAIN, HEARTBEAT, OLD_HEARTBEAT


def heartbeat_ids(prefix: str) -> list[str]:
    """Both names of a room's heartbeat, the one it has now first."""
    return [f"sensor.{DOMAIN}_{prefix}{name}" for name in (HEARTBEAT, OLD_HEARTBEAT)]


def heartbeat(hass, prefix: str):
    """A room's heartbeat state, under whichever name was heard from last. None before the first."""
    found = [
        state
        for state in map(hass.states.get, heartbeat_ids(prefix))
        if state is not None
        and "renamed_to" not in (getattr(state, "attributes", None) or {})
    ]
    if len(found) < 2:
        return found[0] if found else None
    return max(found, key=lambda state: state.last_updated)
