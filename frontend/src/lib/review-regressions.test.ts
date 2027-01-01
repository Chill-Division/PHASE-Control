import { describe, expect, it } from "vitest";
import { buildRoom, discoverRooms, resolveRequestedRoom, validateChange } from "./model";
import { createDemo } from "./demo";

describe("adapter review regressions", () => {
  it("resolves a room by its id only, not by the old page names", () => {
    const states = createDemo();
    const rooms = discoverRooms(states);
    expect(resolveRequestedRoom(rooms, "room:")?.prefix).toBe("");
    expect(resolveRequestedRoom(rooms, "room:f1_")?.prefix).toBe("f1_");
    for (const old of ["f2", "f1", "missing"])
      expect(resolveRequestedRoom(rooms, old)).toBeUndefined();
  });
  it("keeps default, named f2, and named default room identities distinct", () => {
    const states = createDemo();
    for (const prefix of ["f2_", "default_"]) {
      const entityId = `sensor.crop_steering_${prefix}engine_config`;
      states[entityId] = {
        entity_id: entityId,
        state: "ready",
        attributes: { prefix, slug: prefix.slice(0, -1), num_zones: 1 },
      };
      const numberId = `number.crop_steering_${prefix}zone_1_p1_target_vwc`;
      states[numberId] = {
        entity_id: numberId,
        state: "75",
        attributes: { min: 0, max: 100, step: 1 },
      };
    }
    const rooms = discoverRooms(states);
    expect(new Set(rooms.map((room) => room.id)).size).toBe(rooms.length);
    const selectedId = rooms.find((room) => room.prefix === "f2_")!.id;
    const view = buildRoom(
      states,
      rooms.find((room) => room.id === selectedId)!,
    );
    expect(view.room.prefix).toBe("f2_");
    expect(
      validateChange(view, states, {
        entityId: "number.crop_steering_f2_zone_1_p1_target_vwc",
        value: 76,
      }),
    ).toBeNull();
    expect(
      validateChange(view, states, {
        entityId: "number.crop_steering_zone_1_p1_target_vwc",
        value: 76,
      }),
    ).toBeTruthy();
  });

  it("marks stale readings unavailable without aging static configuration or switches", () => {
    const states = createDemo();
    states["sensor.crop_steering_zone_1_phase"].state = "P1"; // its target is then the peak
    states["sensor.crop_steering_vwc_zone_1"].last_updated = "2020-01-01T00:00:00Z";
    states["sensor.crop_steering_ec_zone_1"].last_updated = new Date(
      Date.now() - (6 * 60 + 1) * 60_000,
    ).toISOString();
    states["number.crop_steering_zone_1_p1_target_vwc"].last_updated = "2020-01-01T00:00:00Z";
    states["switch.crop_steering_zone_1_enabled"].last_updated = "2020-01-01T00:00:00Z";
    const view = buildRoom(states, discoverRooms(states)[0]);
    expect(view.zones[0].vwc.value).toBeNull();
    expect(view.zones[0].ec.value).toBeNull();
    expect(view.zones[0].target.value).toBe(58);
    expect(view.zones[0].enabled).toBe(true);
    expect(view.alerts.some((alert) => /stale/i.test(alert.detail))).toBe(true);
    expect(view.metrics[0].value).toBeNull();
  });

  it("accepts fresh data but fails closed for missing, invalid and future timestamps", () => {
    const states = createDemo();
    const room = discoverRooms(states)[0];
    const reads = Number(states["sensor.crop_steering_vwc_zone_1"].state);
    expect(buildRoom(states, room).zones[0].vwc.value).toBe(reads);
    for (const timestamp of [undefined, "not-a-date", "2099-01-01T00:00:00Z"]) {
      states["sensor.crop_steering_vwc_zone_1"].last_updated = timestamp;
      expect(buildRoom(states, room).zones[0].vwc.value).toBeNull();
    }
    states["sensor.crop_steering_vwc_zone_1"].state = "unknown";
    states["sensor.crop_steering_vwc_zone_1"].last_updated = new Date().toISOString();
    expect(buildRoom(states, room).zones[0].vwc.value).toBeNull();
  });

  it("uses an exposed custom sensor maximum age with heartbeat precedence", () => {
    const states = createDemo();
    states["sensor.crop_steering_vwc_zone_1"].last_updated = new Date(
      Date.now() - 25 * 60_000,
    ).toISOString();
    states["sensor.crop_steering_engine_config"].attributes.max_sensor_age_s = 3600;
    const room = discoverRooms(states)[0];
    const reads = Number(states["sensor.crop_steering_vwc_zone_1"].state);
    expect(buildRoom(states, room).zones[0].vwc.value).toBe(reads);
    states["sensor.crop_steering_controller_heartbeat"].attributes.max_sensor_age_s = 60;
    expect(buildRoom(states, room).zones[0].vwc.value).toBeNull();
  });

  it("keeps an EC that has held still for hours current, as long as the controller says", () => {
    // A grow, 20-22 Nov 2026: its THC-S EC held still for up to 3.9 hours, and was dropped at 20
    // minutes.
    const states = createDemo();
    const room = discoverRooms(states)[0];
    const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
    const ec = () => buildRoom(states, room).zones[0].ec;
    states["sensor.crop_steering_ec_zone_1"].last_updated = ago(3 * 60 + 54);
    expect(ec().value).not.toBeNull();
    states["sensor.crop_steering_ec_zone_1"].last_updated = ago(6 * 60 + 1);
    expect(ec().value).toBeNull();
    const view = buildRoom(states, room);
    expect(view.alerts.find((alert) => /EC: stale/.test(alert.detail))?.detail).toContain(
      "EC: stale (older than 360 minutes).",
    );
    // A controller from before it says nothing: EC goes after 20 minutes, as moisture does.
    delete states["sensor.crop_steering_controller_heartbeat"].attributes.max_ec_age_s;
    states["sensor.crop_steering_ec_zone_1"].last_updated = ago(21);
    expect(ec().value).toBeNull();
    // Nor while the controller is stopped.
    states["sensor.crop_steering_controller_heartbeat"].attributes.max_ec_age_s = 6 * 3600;
    expect(ec().value).not.toBeNull();
    states["sensor.crop_steering_controller_heartbeat"].last_updated = ago(60);
    expect(ec().value).toBeNull();
  });

  it("keeps a still moisture reading current while the controller steers by it, in every room", () => {
    // A grow, 25 Nov 2026: on its own valve, 69.8% for 36 minutes on a quiet night was taken for a
    // dead probe. The controller now keeps steering by a still reading for up to two hours in every
    // room.
    const states = createDemo();
    const room = discoverRooms(states)[0];
    const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
    const steered = (vwc: number | null) => {
      const id = "sensor.crop_steering_zone_1_safety_status";
      states[id] = { entity_id: id, state: "ok", attributes: { vwc }, last_updated: ago(0) };
    };
    const vwc = () => buildRoom(states, room).zones[0].vwc.value;
    const reads = Number(states["sensor.crop_steering_vwc_zone_1"].state);
    states["sensor.crop_steering_vwc_zone_1"].last_updated = ago(40);
    steered(reads);
    expect(vwc()).toBe(reads); // on its own valve
    states["sensor.crop_steering_engine_config"].attributes.plumbing = "pump_one_valve";
    expect(vwc()).toBe(reads); // and in a one-valve room, as before
    // The controller doesn't steer by it: at 100%, under the rescue level, one a shot didn't move, or a
    // controller from before this, which dropped it after 20 minutes on a valve of its own.
    steered(null);
    expect(vwc()).toBeNull();
    steered(reads);
    states["sensor.crop_steering_vwc_zone_1"].last_updated = ago(121); // two hours the same
    expect(vwc()).toBeNull();
    states["sensor.crop_steering_vwc_zone_1"].last_updated = ago(40);
    states["sensor.crop_steering_controller_heartbeat"].last_updated = ago(60); // the controller stopped
    expect(vwc()).toBeNull();
  });
});
