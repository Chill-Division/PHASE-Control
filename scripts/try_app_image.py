#!/usr/bin/env python3
"""Run the controller app's image the way the Supervisor runs it, and check what a box needs of it.

    docker build -t phase-controller:try addons/f2_control
    python scripts/try_app_image.py phase-controller:try

The controller's tests drive its code. This drives what is built around it: the base image, the
Python and nginx in it, and how the container starts, stops and dies. Needs Docker and Python alone.
CI runs it on every change (the app image job).

A stand-in answers on this machine for the Supervisor and Home Assistant. It holds one room of one
zone with a pump and no main line, and its switches take a moment to report OFF, as real plugs do.
"""

import json
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
NAME = "phase-controller-try"
TIME_ZONE = "Pacific/Auckland"
PUMP, VALVE = "switch.room_pump", "switch.room_valve"
ENGINE = "switch.crop_steering_engine_enabled"
TEST_SHOT = "button.crop_steering_zone_1_test_shot"
HEARTBEAT = "sensor.crop_steering_controller_heartbeat"
# How late a switch reports OFF. On live installs a pump's report is usually under a second, and 1.6 s
# has been seen (Controller._confirm_switches).
OFF_LATE_S = 1.6


def now():
    return datetime.now(timezone.utc).isoformat()


class House:
    """The stand-in Home Assistant's states."""

    def __init__(self):
        self.lock = threading.RLock()
        self.watchdog = False  # the app's own, on its page in the Supervisor
        self.states = {}
        for entity, state in {
            PUMP: "off",
            VALVE: "off",
            ENGINE: "off",
            TEST_SHOT: "unknown",
            "switch.crop_steering_room_active": "on",
            "switch.crop_steering_zone_1_enabled": "on",
            "switch.crop_steering_zone_1_manual_override": "off",
            "sensor.crop_steering_vwc_zone_1": "62.0",
            "sensor.crop_steering_ec_zone_1": "3.0",
            "number.crop_steering_lights_on_hour": "0",
            "number.crop_steering_lights_off_hour": "24",
            "number.crop_steering_max_shot_duration": "600",
        }.items():
            self.set(entity, state)
        self.set(
            "sensor.crop_steering_engine_config",
            "default",
            {
                "prefix": "",
                "slug": "default",
                "room_name": "Room A",
                "plumbing": "pump_valves",
                "setup_revision": 1,
                "active": True,
                "num_zones": 1,
                "active_zone_ids": [1],
                "zone_names": {"1": "Bench 1"},
                "pump": PUMP,
                "mainline": "",
                "valves": {"1": VALVE},
                "enable_flag": ENGINE,
            },
        )

    def set(self, entity, state, attributes=None):
        with self.lock:
            old = self.states.get(entity, {})
            at = now()
            self.states[entity] = {
                "entity_id": entity,
                "state": str(state),
                "attributes": (
                    old.get("attributes", {}) if attributes is None else attributes
                ),
                "last_changed": (
                    old["last_changed"] if old.get("state") == str(state) else at
                ),
                "last_updated": at,
            }

    def get(self, entity):
        with self.lock:
            return dict(self.states.get(entity, {}))

    def state(self, entity):
        return self.get(entity).get("state")

    def switch(self, entity, want):
        if want == "on":
            self.set(entity, "on")
        else:
            threading.Timer(OFF_LATE_S, self.set, (entity, "off")).start()

    def running(self):
        return [entity for entity in (PUMP, VALVE) if self.state(entity) == "on"]


class Answers(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    house = None

    def log_message(self, *_args):
        pass

    def send(self, body, status=200):
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        path = self.path.split("?")[0].removeprefix("/core/api")
        if path == "/core/state":
            return self.send({"state": "RUNNING"})
        if path == "/config":
            return self.send({"time_zone": TIME_ZONE})
        if path == "/addons/self/info":
            return self.send({"result": "ok", "data": {"watchdog": self.house.watchdog}})
        if path == "/states":
            with self.house.lock:
                return self.send(list(self.house.states.values()))
        if path.startswith("/states/"):
            state = self.house.get(path.removeprefix("/states/"))
            return self.send(state or {"message": "Entity not found."}, 200 if state else 404)
        return self.send([])  # history and logbook: nothing recorded

    def do_POST(self):
        path = self.path.removeprefix("/core/api")
        body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
        if path.startswith("/states/"):
            self.house.set(path.removeprefix("/states/"), body["state"], body.get("attributes") or {})
        elif path == "/addons/self/options":
            self.house.watchdog = body["watchdog"]
        elif path.startswith("/services/switch/turn_"):
            self.house.switch(body["entity_id"], path.rsplit("_", 1)[1])
        self.send([])


def docker(*command, check=True):
    done = subprocess.run(["docker", *command], capture_output=True, text=True)
    if check and done.returncode:
        raise SystemExit(f"docker {' '.join(command)}\n{done.stderr}")
    return done.stdout.strip()


def logs():
    done = subprocess.run(["docker", "logs", NAME], capture_output=True, text=True)
    return done.stdout + done.stderr


def until(what, test, seconds=30):
    """Wait for `test`, and give what it returned and how long it took."""
    started = time.monotonic()
    while time.monotonic() - started < seconds:
        found = test()
        if found:
            return found, time.monotonic() - started
        time.sleep(0.1)
    raise SystemExit(f"FAIL  {what}, not within {seconds} s\n\nThe app's log:\n{logs()}")


def expect(what, found, wanted=True):
    if found != wanted:
        raise SystemExit(f"FAIL  {what}: {found!r}, not {wanted!r}\n\nThe app's log:\n{logs()}")
    print(f"ok    {what}", flush=True)


def reports(house):
    """The heartbeat of a running controller with the room taken on."""
    beat = house.get(HEARTBEAT)
    attributes = beat.get("attributes", {})
    return beat if beat.get("state") == "healthy" and not attributes.get("setup_pending") else None


def start_a_shot(house):
    """Steering, with the zone's Test Shot pressed: ten seconds of water. It is pressed again until it
    is taken, as a press is refused while the controller still waits for the room's settings, which
    this room has few of."""
    house.set(ENGINE, "on")

    def watering():
        if house.state(VALVE) != "on":
            house.set(TEST_SHOT, now())
            time.sleep(1)
        return house.state(VALVE) == "on"

    until("a test shot opens the valve", watering)
    time.sleep(1)


def main(image):
    house = Answers.house = House()
    server = ThreadingHTTPServer(("0.0.0.0", 0), Answers)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    data = Path(tempfile.mkdtemp(prefix="phase-data-"))
    (data / "options.json").write_text(json.dumps({"loop_seconds": 2, "enable_flag": ENGINE}))
    config = (ROOT / "addons/f2_control/config.yaml").read_text("utf-8")
    version = re.search(r'^version: "(.+)"$', config, re.M)[1]
    stop_s = int(re.search(r"^timeout: (\d+)$", config, re.M)[1])  # then the Supervisor kills the app
    docker("rm", "-f", NAME, check=False)
    docker(
        *("run", "-d", "--name", NAME, "--add-host", "supervisor:host-gateway"),
        *("-e", f"HA_URL=http://supervisor:{server.server_port}/core/api"),
        *("-e", "SUPERVISOR_TOKEN=a-token", "-e", f"TZ={TIME_ZONE}"),
        *("-v", f"{data}:/data", "-p", "127.0.0.1::8420", image),
    )
    try:
        size = docker("run", "--rm", "--entrypoint", "du", image, "-sxk", "/").split()[0]
        print(f"      {image}: {int(size) / 1000:.0f} MB unpacked", flush=True)
        beat, took = until("the controller reports", lambda: reports(house))
        expect(f"it reports, {took:.1f} s after starting", True)
        expect("as the version in its config", beat["attributes"]["controller_version"], version)
        expect("on Home Assistant's time zone", "timezone: matches Home Assistant" in logs())
        expect("with its own Watchdog switched on", house.watchdog)
        port = docker("port", NAME, "8420/tcp").rsplit(":", 1)[1]
        for page in ("index.html", "dashboard.html"):
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/{page}", timeout=10) as answer:
                shown = answer.read()
            expect(f"it serves {page}", shown == (ROOT / "addons/f2_control/www/public" / page).read_bytes())

        start_a_shot(house)
        started = time.monotonic()
        docker("stop", "-t", str(stop_s), NAME)
        took = time.monotonic() - started
        expect("stopped in the middle of a shot, it has switched the valve and the pump off", house.running(), [])
        expect("and has said that it stopped", house.state(HEARTBEAT), "stopped")
        saved = json.loads((data / "state.json").read_text())["default"]
        expect("and has counted the water", saved["1"]["daily_vol"] > 0)
        expect("with nothing left to close at the next start", "_shot_inflight" in saved, False)
        expect(f"all in {took:.1f} s, and no longer than that takes", took < 8)

        house.set(HEARTBEAT, "unknown", {})
        house.watchdog = False  # as somebody who wants it off would
        docker("start", NAME)
        until("the controller reports again", lambda: reports(house))
        expect("a Watchdog switched off since stays off", house.watchdog, False)
        start_a_shot(house)
        docker("kill", NAME)
        time.sleep(3)
        expect("killed in the middle of a shot, both stay on", house.running(), [PUMP, VALVE])
        docker("start", NAME)
        _, took = until("both are off again", lambda: not house.running())
        expect(f"and started again, it switches both off, {took:.1f} s later", True)
    finally:
        docker("rm", "-f", NAME, check=False)
        server.shutdown()
        shutil.rmtree(data, ignore_errors=True)  # the app's own files in it are root's


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    main(sys.argv[1])
