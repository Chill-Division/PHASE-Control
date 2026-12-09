"""crop_steering_engine — the pure, HA-independent crop-steering decision core.

Import the engine anywhere (the f2-control add-on, a standalone service, a worker, a test):

    from crop_steering_engine import decide, ZoneParams, ZoneSnapshot
    phase, p2_thr, fire, size, reason = decide(snapshot, params)
"""
from .core import (
    CAP_EXEMPT,
    EC_SETTLE_MIN,
    PHASES,
    RUNOFF_DONE_PCT,
    Reason,
    ZoneParams,
    ZoneSnapshot,
    ec_adjust,
    ec_scale,
    ec_sized,
    ec_sizing,
    decide,
    next_shot_size,
    p1_ceiling,
    p1_peak_reached,
    p1_runoff_left,
    waiting_for,
    pick_sibling,
    feed_grace_ok,
    cross_zone_outliers,
    validate_params,
    detect_vmax,
    zone_safety_status,
    system_safety_status,
    zone_status_label,
)

__all__ = [
    "CAP_EXEMPT", "EC_SETTLE_MIN", "RUNOFF_DONE_PCT", "Reason",
    "PHASES", "ZoneParams", "ZoneSnapshot", "ec_adjust", "ec_scale", "ec_sized", "ec_sizing", "decide", "next_shot_size", "p1_ceiling", "p1_peak_reached", "p1_runoff_left", "waiting_for", "pick_sibling",
    "feed_grace_ok", "cross_zone_outliers", "validate_params", "detect_vmax",
    "zone_safety_status", "system_safety_status", "zone_status_label",
]
__version__ = "0.1.0"
