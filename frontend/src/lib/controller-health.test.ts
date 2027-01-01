import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildRoom,
  discoverRooms,
  leadingNotices,
  oneValveRoom,
  reservoirHold,
  LEAK_CAUSE,
  PLAN_CAUSE,
  roomStatus,
  setupWait,
} from "./model";
import { onHold, roomMode } from "./room-mode";
import {
  ageText,
  ageTone,
  heartbeatOf,
  HEARTBEATS,
  holdNeedsSomeone,
  noReadingLabel,
  parseControllerTime,
  readHeartbeat,
} from "./controller-health";
import { createDemo, demoBeat } from "./demo";
import type { EntityState, Notice, States } from "./types";

const NOW = Date.parse("2026-09-23T02:00:00Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const entity = (
  entity_id: string,
  state: string,
  attributes: Record<string, unknown> = {},
  last_updated = ago(30_000),
): EntityState => ({ entity_id, state, attributes, last_updated });
const HEARTBEAT = "sensor.crop_steering_controller_heartbeat";
const DECISION = "sensor.crop_steering_current_decision";
/** A healthy two-zone default room: controller reporting, engine on, probes fresh, both in P2. */
function fixture(extra: EntityState[] = []): States {
  const entries = [
    entity("sensor.crop_steering_engine_config", "ready", {
      prefix: "",
      slug: "",
      num_zones: 2,
      enable_flag: "input_boolean.f2_control_enabled",
    }),
    entity("input_boolean.f2_control_enabled", "on"),
    entity(HEARTBEAT, "healthy", { enable_flag: "input_boolean.f2_control_enabled" }),
    entity("sensor.crop_steering_app_status", "safe_idle"),
    entity(DECISION, "Holding — all zones in band", { fired: [], blocked: [] }),
    ...[1, 2].flatMap((zone) => [
      entity(`sensor.crop_steering_vwc_zone_${zone}`, "55"),
      entity(`sensor.crop_steering_ec_zone_${zone}`, "3"),
      entity(`sensor.crop_steering_zone_${zone}_phase`, "P2", { reason: "in band" }),
      entity(`sensor.crop_steering_zone_${zone}_status`, "Optimal", { reason: "in band" }),
    ]),
    ...extra,
  ];
  return Object.fromEntries(entries.map((item) => [item.entity_id, item]));
}
const view = (states: States) => buildRoom(states, discoverRooms(states)[0]);
const status = (states: States) => roomStatus(states, discoverRooms(states)[0], NOW);

beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(NOW);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("a room's heartbeat, under either of its names", () => {
  const [NEW, OLD] = HEARTBEATS.map((name) => `sensor.crop_steering_${name}`);
  const beat = (id: string, minutes: number, attributes = {}) =>
    entity(id, "healthy", attributes, ago(minutes * 60_000));
  const read = (...beats: EntityState[]) =>
    heartbeatOf(Object.fromEntries(beats.map((one) => [one.entity_id, one])), "");
  it("has a name that doesn't say AI", () => {
    expect(NEW).toBe("sensor.crop_steering_controller_heartbeat");
    expect(read(beat(NEW, 0))?.entity_id).toBe(NEW);
    expect(read()).toBeUndefined();
  });
  it("is the old one for a controller app up to 2.1.0, and for one put back to it", () => {
    expect(read(beat(OLD, 0))?.entity_id).toBe(OLD);
    expect(read(beat(NEW, 30), beat(OLD, 0))?.entity_id).toBe(OLD);
    expect(read(beat(NEW, 0), beat(OLD, 30))?.entity_id).toBe(NEW);
  });
  it("is never the copy kept under the old name for cards, though that is written last", () => {
    const copy = beat(OLD, 0, { renamed_to: NEW });
    expect(read(beat(NEW, 1), copy)?.entity_id).toBe(NEW);
    expect(read(copy)).toBeUndefined();
  });
});

describe("controller heartbeat", () => {
  it("is healthy while the controller reports, and raises nothing", () => {
    const room = view(fixture());
    expect(room.alerts).toEqual([]);
    expect(room.zones.map((zone) => zone.stale)).toEqual([false, false]);
  });
  it("raises a critical notice and marks zones stale when the heartbeat is missing", () => {
    const states = fixture();
    delete states[HEARTBEAT];
    const room = view(states);
    expect(room.alerts[0]).toMatchObject({
      id: "room:-controller",
      severity: "critical",
      title: "Controller not running",
    });
    expect(room.alerts[0].detail).toMatch(/sensor\.crop_steering_controller_heartbeat is missing/);
    // Normal for a few minutes after a restart: the controller posts it again on its first pass.
    expect(room.alerts[0].detail).toMatch(
      /that lasts a few minutes\. If it lasts longer, start or restart/,
    );
    expect(room.zones.map((zone) => zone.stale)).toEqual([true, true]);
    // Only an active room: an off room is empty and raises nothing but stuck hardware.
    states["switch.crop_steering_room_active"] = entity("switch.crop_steering_room_active", "off");
    expect(view(states).alerts).toEqual([]);
    expect(view(states).zones.every((zone) => !zone.stale && zone.status === "Room off")).toBe(
      true,
    );
  });
  it("says the controller app stopped, and when, once the controller has said so", () => {
    // SIGTERM: an update, a restart or a stop by hand. It starts again by itself after the first two.
    const stopped = entity(HEARTBEAT, "stopped", { stopped_at: ago(3 * 60_000) }, ago(3 * 60_000));
    const room = view(fixture([stopped]));
    expect(room.alerts[0]).toMatchObject({ severity: "warning", title: "Controller stopped" });
    expect(room.alerts[0].detail).toMatch(
      /^The controller app stopped 3 min ago\. After an update or a restart it starts again by itself/,
    );
    expect(room.zones.map((zone) => zone.stale)).toEqual([true, true]);
    expect(status(fixture([stopped]))).toMatchObject({
      tone: "stopped",
      text: "Not watering",
      reportedAt: NOW - 3 * 60_000,
    });
    expect(status(fixture([stopped])).detail).toMatch(/^The controller app stopped 3 min ago\. /);
  });
  it("reads when it stopped from the controller, then from Home Assistant", () => {
    const at = (attributes: Record<string, unknown>, updated?: string) =>
      readHeartbeat({ ...entity(HEARTBEAT, "stopped", attributes), last_updated: updated }, NOW);
    expect(at({ stopped_at: ago(60_000) }, ago(30_000))).toMatchObject({
      health: "stopped",
      at: NOW - 60_000,
    });
    expect(at({ stopped_at: "soon" }, ago(30_000)).at).toBe(NOW - 30_000);
    expect(at({}).at).toBeNull();
    expect(
      status(fixture([{ ...entity(HEARTBEAT, "stopped"), last_updated: undefined }])).detail,
    ).toMatch(/^The controller app has stopped\. /);
  });
  it.each([
    ["no time at all", { ...entity(HEARTBEAT, "healthy"), last_updated: undefined }],
    [
      "an unparseable beat",
      { ...entity(HEARTBEAT, "healthy", { last_beat: "yesterday" }), last_updated: "garbage" },
    ],
    ["an unavailable entity", entity(HEARTBEAT, "unavailable")],
  ])("treats a heartbeat with %s as not running", (_, heartbeat) => {
    const room = view(fixture([heartbeat as EntityState]));
    expect(room.alerts[0]).toMatchObject({ severity: "critical", title: "Controller not running" });
    expect(room.zones[0].stale).toBe(true);
  });
  it("raises the notice once the beat is older than ten minutes, the integration's own limit", () => {
    // 25 Sep 2026: three shots in a row held a running controller's loop for 8.2 minutes.
    const fresh = view(fixture([entity(HEARTBEAT, "healthy", {}, ago(9 * 60_000))]));
    expect(fresh.alerts).toEqual([]);
    const stale = view(fixture([entity(HEARTBEAT, "healthy", {}, ago(11 * 60_000))]));
    expect(stale.alerts[0].severity).toBe("critical");
    expect(stale.alerts[0].detail).toMatch(/last reported 11 min ago/);
    expect(stale.zones.every((zone) => zone.stale)).toBe(true);
  });
  describe("one valve for every zone", () => {
    // Owner, 2026-10-22: the main pump and one fertigation valve water all the zones at once.
    const VALVE = "switch.fertigation";
    const room = (extra: EntityState[] = []) =>
      fixture([
        entity("sensor.crop_steering_engine_config", "ready", {
          prefix: "",
          slug: "",
          num_zones: 2,
          enable_flag: "input_boolean.f2_control_enabled",
          plumbing: "pump_one_valve",
          valves: { "1": VALVE, "2": VALVE },
        }),
        ...[1, 2].map((zone) =>
          entity(`sensor.crop_steering_zone_${zone}_irrigation_count_app`, "4"),
        ),
        ...extra,
      ]);
    it("counts the room's shots once, not once a zone", () => {
      const states = room();
      expect(oneValveRoom(states, discoverRooms(states)[0])).toBe(true);
      expect(view(states).metrics.find((metric) => metric.key === "shots")?.value).toBe(4);
    });
    it("says the room's one decision once, not once a zone", () => {
      const fired = ["Z1 P2 P2 top-up (demo)", "Z2 P2 P2 top-up (demo)"];
      const states = room([entity(DECISION, fired[0], { fired, blocked: [] })]);
      expect(status(states)).toMatchObject({ tone: "watering", detail: fired[0] });
    });
    it("never says its zones are in band when they have no moisture reading", () => {
      // A grow, 4 Nov 2026: probes renamed by a firmware update read nothing for hours, and between
      // its timer shots the room said "Holding: all zones in band" beside "sensor data unavailable".
      const words =
        "no moisture reading: watered on a timer, the next shot at 23:34, then one every 90 min";
      const blind = [`Z1 P3 ${words}`, `Z2 P3 ${words}`];
      const states = room([
        entity("sensor.crop_steering_engine_config", "ready", {
          prefix: "",
          slug: "",
          num_zones: 2,
          enable_flag: "input_boolean.f2_control_enabled",
          plumbing: "pump_one_valve",
          valves: { "1": VALVE, "2": VALVE },
          zone_names: { "1": "Bench 1", "2": "Bench 3" },
        }),
        entity(DECISION, blind[0], { fired: [], blocked: [], blind }),
        entity("sensor.crop_steering_zone_1_waiting_for_app", "P3", {
          at: ago(0),
          conditions: [{ rule: "blind_timer", shot: true, to: null, in_min: 78, every_min: 90 }],
        }),
      ]);
      const next = new Date(NOW + 78 * 60_000).toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
      });
      expect(status(states)).toMatchObject({
        tone: "warning",
        text: "No moisture reading",
        detail: `Bench 1 and Bench 3 have no moisture reading, so they're watered on a timer, with the next shot at ${next} and then one every 90 minutes. Check their probes, and in Settings → Rooms & hardware which sensors they read.`,
      });
    });
    it("says its one valve is open, not one zone's", () => {
      const states = room([
        entity(
          HEARTBEAT,
          "healthy",
          { enable_flag: "input_boolean.f2_control_enabled" },
          ago(12 * 60_000),
        ),
        { ...entity(VALVE, "on", {}, ago(3 * 60_000)), last_changed: ago(3 * 60_000) },
      ]);
      expect(view(states).alerts[0].detail).toMatch(/^The valve for every zone is open\. /);
      expect(status(states).detail).toMatch(/^The valve for every zone is open\./);
    });
  });
  describe("while a quiet controller has a zone valve open", () => {
    const VALVE = "switch.zone_1_valve";
    const quiet = (opened: number, extra: EntityState[] = []) =>
      fixture([
        entity("sensor.crop_steering_engine_config", "ready", {
          prefix: "",
          slug: "",
          num_zones: 2,
          enable_flag: "input_boolean.f2_control_enabled",
          valves: { "1": VALVE, "2": "switch.zone_2_valve" },
        }),
        entity(
          HEARTBEAT,
          "healthy",
          { enable_flag: "input_boolean.f2_control_enabled" },
          ago(12 * 60_000),
        ),
        { ...entity(VALVE, "on", {}, ago(opened)), last_changed: ago(opened) },
        entity("switch.zone_2_valve", "off"),
        ...extra,
      ]);
    it("says a shot is running, not that the controller is not running", () => {
      const states = quiet(3 * 60_000);
      expect(view(states).alerts).toEqual([
        expect.objectContaining({ severity: "info", title: "Watering" }),
      ]);
      expect(view(states).alerts[0].detail).toMatch(/^Zone 1's valve is open\. .*12 min ago/);
      expect(status(states)).toMatchObject({ tone: "watering", text: "Watering" });
    });
    it("calls a valve open longer than the room's maximum shot what it is: not a shot", () => {
      // The controller's fallback cap is 900 s: a controller that stopped mid-shot left it open.
      const states = quiet(16 * 60_000);
      expect(view(states).alerts[0]).toMatchObject({
        severity: "critical",
        title: "Controller not running",
      });
      expect(status(states)).toMatchObject({ tone: "stale", text: "Data 12 min old" });
      // The room's own cap decides, when it has one.
      const longer = quiet(16 * 60_000, [entity("number.crop_steering_max_shot_duration", "1800")]);
      expect(view(longer).alerts[0].title).toBe("Watering");
    });
    it("reads a valve that is closed, or a controller that is fresh, as nothing special", () => {
      const closed = quiet(3 * 60_000, [entity(VALVE, "off")]);
      expect(view(closed).alerts[0].title).toBe("Controller not running");
      const fresh = quiet(3 * 60_000, [entity(HEARTBEAT, "healthy", {}, ago(60_000))]);
      expect(view(fresh).alerts).toEqual([]);
    });
  });
  it("falls back to the controller's naive local last_beat when Home Assistant gives no time", () => {
    const local = (ms: number) => {
      const at = new Date(NOW - ms);
      const pad = (value: number) => String(value).padStart(2, "0");
      return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}.123456`;
    };
    const beat = (ms: number) =>
      readHeartbeat(
        { ...entity(HEARTBEAT, "healthy", { last_beat: local(ms) }), last_updated: undefined },
        NOW,
      );
    expect(beat(60_000)).toMatchObject({ health: "fresh", at: NOW - 60_000 + 123 });
    expect(beat(11 * 60_000).health).toBe("stale");
    // Home Assistant's own update time wins: it is UTC, so a browser in another zone agrees.
    expect(
      readHeartbeat(entity(HEARTBEAT, "healthy", { last_beat: local(3_600_000) }), NOW).health,
    ).toBe("fresh");
  });
  it("parses naive and offset controller times and rejects anything else", () => {
    expect(parseControllerTime("2026-09-23T14:00:00+12:00")).toBe(NOW);
    expect(parseControllerTime("2026-09-23T02:00:00.5Z")).toBe(NOW + 500);
    expect(parseControllerTime("2026-09-23T14:00:00")).toBe(
      new Date(2026, 8, 23, 14, 0, 0).getTime(),
    );
    for (const value of [undefined, 42, "", "14:00", "2026-09-23 14:00:00", "not a date"])
      expect(parseControllerTime(value)).toBeNull();
  });
  it("colours data age amber after two minutes and red after ten", () => {
    expect(ageTone(119_000)).toBe("fresh");
    expect(ageTone(121_000)).toBe("amber");
    expect(ageTone(601_000)).toBe("red");
    expect(ageTone(null)).toBe("red");
    expect([30_000, 90_000, 14 * 60_000, 3 * 3_600_000, 3 * 86_400_000].map(ageText)).toEqual([
      "<1 min",
      "1 min",
      "14 min",
      "3 h",
      "3 d",
    ]);
  });
});

describe("notices", () => {
  const notice = (id: string, severity: Notice["severity"]): Notice => ({
    id,
    severity,
    title: id,
    detail: "",
  });
  it("orders critical before warning before info, even after an info notice was added first", () => {
    const states = fixture([
      entity("sensor.crop_steering_strategy_plan", "active", {
        enabled: true,
        snapshot_version: 1,
        room_id: "room:",
        updated_at: ago(60_000),
        valid_until: new Date(NOW + 300_000).toISOString(),
        zones: [],
      }),
    ]);
    delete states[HEARTBEAT];
    states["sensor.crop_steering_vwc_zone_2"].state = "unavailable";
    expect(view(states).alerts.map((alert) => [alert.severity, alert.title])).toEqual([
      ["critical", "Controller not running"],
      ["warning", "Zone 2: sensor data unavailable"],
      ["info", "The irrigation strategy controls this room"],
    ]);
  });
  it("never drops a critical notice from the short list", () => {
    const alerts = [
      ...["a", "b", "c", "d"].map((id) => notice(id, "critical")),
      notice("e", "warning"),
      notice("f", "info"),
    ];
    expect(leadingNotices(alerts).map((item) => item.id)).toEqual(["a", "b", "c", "d"]);
    const mixed = [notice("a", "critical"), ...["b", "c", "d"].map((id) => notice(id, "warning"))];
    expect(leadingNotices(mixed).map((item) => item.id)).toEqual(["a", "b", "c"]);
  });
  it("collapses zones with the identical problem into one room notice", () => {
    const states = fixture([
      entity("sensor.crop_steering_engine_config", "ready", {
        prefix: "",
        slug: "",
        num_zones: 3,
        enable_flag: "input_boolean.f2_control_enabled",
      }),
    ]);
    // Zone 3 has no probes at all; zones 1 and 2 lose theirs.
    for (const zone of [1, 2])
      for (const metric of ["vwc", "ec"])
        delete states[`sensor.crop_steering_${metric}_zone_${zone}`];
    const room = view(states);
    expect(room.alerts).toHaveLength(1);
    expect(room.alerts[0]).toMatchObject({
      id: "zones-1-2-3-sensors",
      title: "Zone 1, Zone 2 and Zone 3: sensor data unavailable",
      severity: "warning",
    });
    expect(room.alerts[0].zoneId).toBeUndefined();
    // A different problem stays its own notice, still pointing at its zone.
    states["sensor.crop_steering_ec_zone_3"] = entity("sensor.crop_steering_ec_zone_3", "3");
    states["sensor.crop_steering_vwc_zone_3"] = entity("sensor.crop_steering_vwc_zone_3", "55");
    states["sensor.crop_steering_zone_3_status"] = entity(
      "sensor.crop_steering_zone_3_status",
      "Blocked: manual override",
      { reason: "P2 top-up" },
    );
    expect(view(states).alerts.map((alert) => [alert.title, alert.zoneId])).toEqual([
      ["Zone 1 and Zone 2: sensor data unavailable", undefined],
      ["Zone 3 isn't being watered", 3],
    ]);
  });
});

describe("zone status text", () => {
  const integration = (zone: number, state: string) =>
    entity(`sensor.crop_steering_zone_${zone}_status`, state, { friendly_name: "Zone Status" });
  it("keeps the controller's own label", () => {
    expect(view(fixture()).zones[0].status).toBe("Optimal");
  });
  it("shows the controller's phase-aware label while the integration's is on the sensor", () => {
    const states = fixture([
      integration(1, "Dry - Needs Water"),
      integration(2, "Dry - Needs Water"),
      entity(DECISION, "Z1 P2 top-up", {
        fired: ["Z1 P2 top-up (VWC 51 < 52)"],
        blocked: ["Z2 P2 manual override"],
      }),
    ]);
    expect(view(states).zones.map((zone) => zone.status)).toEqual([
      "Topping up",
      "Blocked: manual override",
    ]);
    states["sensor.crop_steering_zone_1_phase"].attributes.reason = "COPY Z2 (VWC probe dead)";
    states[DECISION].attributes = { fired: [], blocked: [] };
    expect(view(states).zones.map((zone) => zone.status)).toEqual([
      "No moisture reading, watered with Zone 2's shots",
      "Optimal",
    ]);
  });
  it("says how a zone with no moisture reading is watered, as the controller does", () => {
    // It used to say the probe was dead and the zone copying, whatever the controller did.
    expect(noReadingLabel("COPY Z2 (VWC probe dead)", { 2: "Bench D" })).toBe(
      "No moisture reading, watered with Bench D's shots",
    );
    expect(noReadingLabel("COPY Z2 (VWC probe dead)")).toBe(
      "No moisture reading, watered with Zone 2's shots",
    );
    expect(noReadingLabel("FALLBACK schedule (no live probe)")).toBe(
      "No moisture reading, watered on a timer",
    );
    expect(
      noReadingLabel("probe unreadable 4 min: waiting 15 min before watering without it"),
    ).toBe("No moisture reading, waiting 15 minutes");
    expect(noReadingLabel("BLOCK daily-cap 12/12L (blind irrigation budget)")).toBe(
      "No moisture reading, daily water limit reached",
    );
    expect(noReadingLabel("P2 hold")).toBeNull();
  });
  it("tells a P3 shot that holds the dryback from a rescue", () => {
    const states = fixture([integration(1, "Dry - Needs Water")]);
    states["sensor.crop_steering_zone_1_phase"].state = "P3";
    states[DECISION] = entity(DECISION, "Z1 P3 P3 hold dryback VWC 60.4<60.5 (30% of peak 86.5)", {
      fired: ["Z1 P3 P3 hold dryback VWC 60.4<60.5 (30% of peak 86.5)"],
      blocked: [],
    });
    expect(view(states).zones[0].status).toBe("Holding dryback");
    states[DECISION].attributes.fired = ["Z1 P3 P3 emergency VWC 49<50"];
    expect(view(states).zones[0].status).toBe("Emergency");
    // A test shot asked for from Settings → Rooms & hardware, in any phase.
    states[DECISION].attributes.fired = ["Z1 P3 TEST shot 10 s (asked for)"];
    expect(view(states).zones[0].status).toBe("Test shot");
  });
  it("never shows the fixed-threshold 'Dry - Needs Water' during P3, live or not", () => {
    const states = fixture([integration(1, "Dry - Needs Water")]);
    states["sensor.crop_steering_zone_1_phase"].state = "P3";
    expect(view(states).zones[0].status).toBe("Overnight dryback");
    delete states[HEARTBEAT];
    expect(view(states).zones[0]).toMatchObject({ status: "Overnight dryback", stale: true });
  });
  it("calls a zone held for the room's watering switch Watching only, with no notice of its own", () => {
    // A grow, 2026-10-17: "Blocked: room off (kill switch)" raised a Critical "needs attention"
    // card with only View zone on it, beside the status line that already said watering was off.
    for (const words of ["room off (kill switch)", "watering off (Watching only)"]) {
      const states = fixture([
        entity("input_boolean.f2_control_enabled", "off"),
        entity("sensor.crop_steering_zone_1_status", `Blocked: ${words}`, { reason: "P1 ramp" }),
        entity(DECISION, `Z1 P1 ${words}`, { fired: [], blocked: [`Z1 P1 ${words}`] }),
      ]);
      const room = view(states);
      expect(room.zones[0].status).toBe("Watching only");
      expect(room.alerts).toEqual([]);
      // The integration's sensor between the controller's posts: its decision says the same.
      states["sensor.crop_steering_zone_1_status"] = integration(1, "Dry - Needs Water");
      expect(view(states).zones[0].status).toBe("Watching only");
    }
    // A watering switch Home Assistant cannot read is treated as off: the room's own notice says so.
    const unread = fixture([
      entity("input_boolean.f2_control_enabled", "unavailable"),
      entity("sensor.crop_steering_zone_1_status", "Blocked: room off (kill switch)", {
        reason: "P1 ramp",
      }),
    ]);
    expect(view(unread).zones[0].status).toBe("Watering switch unavailable");
    expect(view(unread).alerts.map((alert) => alert.title)).toEqual([
      "Watering switch unavailable",
    ]);
    // Any other hold is still the zone's, with its notice.
    const other = fixture([
      entity("sensor.crop_steering_zone_1_status", "Blocked: manual override", { reason: "P2" }),
    ]);
    expect(view(other).alerts.map((alert) => alert.title)).toEqual(["Zone 1 isn't being watered"]);
  });
  it("calls a hold that ends by itself waiting, an Info, and one someone set a Warning", () => {
    // Owner, 2026-10-25: a grow's batch mixing at the start of P1, with automatic refills set up,
    // raised a Critical "needs attention" for the room.
    const held = (words: string) =>
      view(
        fixture([
          entity("sensor.crop_steering_zone_1_status", `Blocked: ${words}`, { reason: "P1 ramp" }),
        ]),
      );
    for (const words of [
      "refilling its reservoir (mixing)",
      "waiting for Flower 1's reservoir refill (filling)",
      "waiting for its settings to load (P1 target, P2 shot size)",
    ]) {
      const room = held(words);
      expect(room.zones[0].status).toBe(`Waiting: ${words}`);
      expect(room.alerts).toEqual([
        expect.objectContaining({
          title: "Zone 1 is waiting",
          severity: "info",
          detail: `${words[0].toUpperCase()}${words.slice(1)}. Watering carries on by itself once that's done.`,
          zoneId: 1,
        }),
      ]);
    }
    // Owner, 5 Nov 2026: a shot waiting for the automatic refill the next passes start was a
    // Critical "needs attention" for the few minutes before the refill began. Its why runs past the
    // 80 characters a zone's label keeps, so the dashboard leaves it to the Reservoir card.
    const refill =
      "waiting for a reservoir refill: the reservoir reads 6%, and this shot would take it under its 5% minimum";
    for (const words of [refill, `Blocked: ${refill}`.slice(0, 80).slice("Blocked: ".length)]) {
      const room = held(words);
      expect(room.zones[0].status).toBe("Waiting: waiting for a reservoir refill");
      expect(room.alerts).toEqual([
        expect.objectContaining({
          title: "Zone 1 is waiting",
          severity: "info",
          detail: "Waiting for a reservoir refill. Watering carries on by itself once that's done.",
        }),
      ]);
    }
    for (const [words, detail] of [
      ["zone disabled", "Paused. No shots until it's switched back on."],
      [
        "manual override",
        "On manual override. No shots from the controller until the override is off.",
      ],
      [
        "Zone 2 paused (one valve waters every zone)",
        "Zone 2 paused (one valve waters every zone). No shots until it's switched back on.",
      ],
      ["external hold (tank_dosing)", "External hold (tank_dosing). No shots while it's on."],
      // A grow, 10 Nov 2026: the recirculation left on took 14 shots back into the reservoir
      // (CS-707).
      [
        "recirculation on (a shot would only go back into the reservoir)",
        "Recirculation is on, so a shot would only go back into the reservoir. Switch it off, and watering carries on by itself.",
      ],
    ])
      expect(held(words).alerts).toEqual([
        expect.objectContaining({
          title: "Zone 1 isn't being watered",
          severity: "warning",
          detail,
        }),
      ]);
    // A grow, 21 Nov 2026: a lateral off its clip took about 40 L a shot. Held for a leak (CS-709)
    // is a fault: Critical, in its own words.
    expect(
      held("leak suspected: two shots took far more from the reservoir than usual").alerts,
    ).toEqual([
      expect.objectContaining({
        title: "Zone 1 needs attention",
        severity: "critical",
        detail:
          "Leak suspected. Two shots in a row took far more from the reservoir than usual. Fix the leak, then switch watering off and back on to carry on. If nothing is leaking, Learn again on Feed → Reservoir ends the hold. Until then, only rescue shots run.",
      }),
    ]);
    // A fault, and any hold this dashboard doesn't know, stays Critical.
    for (const words of [
      "switch.room_b_valve offline (reads neither on nor off)",
      "Strategy hold: snapshot unavailable",
      "something new",
    ])
      expect(held(words).alerts).toEqual([
        expect.objectContaining({
          title: "Zone 1 needs attention",
          severity: "critical",
          detail: `Blocked: ${words}`,
        }),
      ]);
  });
  it("shows the last reported status, marked stale, when the controller is not reporting", () => {
    const states = fixture([integration(1, "Dry - Needs Water")]);
    delete states[HEARTBEAT];
    expect(view(states).zones[0]).toMatchObject({ status: "Dry - Needs Water", stale: true });
  });
});

describe("a reservoir that holds watering", () => {
  // A grow, 4 Nov 2026: at 4% with automatic refills off, watering waited for hours with nothing on
  // the dashboard but the room's line, "Holding", and the Reservoir card looking as it always does.
  const hold = {
    why: "the reservoir reads 4%, under its 5% minimum",
    cannot: "automatic refills are off",
  };
  const words =
    "The reservoir reads 4%, under its 5% minimum. It can't refill by itself (automatic refills are off). Watering waits until it's refilled, by hand or with a test refill (Settings → Rooms & hardware), and carries on by itself once it reads enough.";
  const batch = (held: unknown) =>
    entity("sensor.crop_steering_batch_status", "idle", {
      level_pct: 4,
      min_pct: 5,
      watering_held: held,
    });
  // What a shot that waits for it says, the controller's _reservoir_block.
  const waited = [1, 2].map(
    (zone) =>
      `Z${zone} P2 reservoir too low: the reservoir reads 4%, under its 5% minimum (automatic refills are off)`,
  );
  const room = (states: States) => discoverRooms(states)[0];
  it("says Not watering, why and what to do, with the way to the reservoir", () => {
    const states = fixture([batch(hold)]);
    expect(reservoirHold(states, room(states))).toEqual(hold);
    expect(view(states).reservoirHold).toEqual(hold); // its zones' days expect no shots: day-timeline
    expect(status(states)).toMatchObject({
      tone: "stopped",
      text: "Not watering",
      detail: words,
      action: { label: "Feed", route: "reservoir" },
    });
  });
  it("raises one warning for the room, not a notice on each zone it holds", () => {
    const states = fixture([
      batch(hold),
      entity(DECISION, waited[0], { fired: [], blocked: waited }),
    ]);
    expect(view(states).alerts.map((alert) => [alert.severity, alert.title, alert.detail])).toEqual(
      [["warning", "Watering held: the reservoir is too low (CS-704)", words]],
    );
  });
  it("reads an older controller's hold from its decision, once a shot waits", () => {
    const states = fixture([entity(DECISION, waited[0], { fired: [], blocked: waited })]);
    expect(reservoirHold(states, room(states))).toEqual(hold);
    expect(status(states)).toMatchObject({ tone: "stopped", detail: words });
    expect(view(states).alerts.map((alert) => alert.title)).toEqual([
      "Watering held: the reservoir is too low (CS-704)",
    ]);
  });
  it("is nothing while a refill can start by itself, or nothing holds watering", () => {
    for (const states of [fixture([batch(null)]), fixture()]) {
      expect(reservoirHold(states, room(states))).toBeNull();
      expect(status(states)).toMatchObject({ tone: "holding" });
      expect(view(states).alerts).toEqual([]);
    }
  });
});

describe("room status line", () => {
  it("says Watering with the shots this cycle fired", () => {
    const states = fixture([
      entity(DECISION, "Z1 P2 top-up", { fired: ["Z1 P2 top-up", "Z2 P2 top-up"], blocked: [] }),
    ]);
    expect(status(states)).toMatchObject({
      tone: "watering",
      text: "Watering",
      detail: "Z1 P2 top-up · Z2 P2 top-up",
      reportedAt: NOW - 30_000,
    });
  });
  it("says Holding with the reason", () => {
    expect(status(fixture())).toMatchObject({
      tone: "holding",
      text: "Holding",
      detail: "all zones in band",
    });
    const blocked = fixture([
      entity(DECISION, "Z2 P2 manual override", { fired: [], blocked: ["Z2 P2 manual override"] }),
    ]);
    expect(status(blocked)).toMatchObject({ tone: "holding", detail: "Z2 P2 manual override" });
    // An older controller's word for Watching only, in the moment after watering is switched on.
    const late = fixture([
      entity(DECISION, "Z2 P2 room off (kill switch)", {
        fired: [],
        blocked: ["Z2 P2 room off (kill switch)"],
      }),
    ]);
    expect(status(late)).toMatchObject({ detail: "Z2 P2 watering off (Watching only)" });
  });
  it("does not call a zone with no EC probe mapped short of a reading", () => {
    const ec = (attributes: Record<string, unknown>) =>
      fixture([entity("sensor.crop_steering_ec_zone_1", "unknown", attributes)]);
    const titles = (states: States) => view(states).alerts.map((notice) => notice.title);
    expect(titles(ec({ mapped: [] }))).not.toContain("Zone 1: sensor data unavailable");
    expect(titles(ec({ mapped: ["sensor.zone_1_pwec"] }))).toContain(
      "Zone 1: sensor data unavailable",
    );
    // An integration that doesn't list the probes: as before.
    expect(titles(ec({}))).toContain("Zone 1: sensor data unavailable");
  });
  it("reads the holding line with or without a dash, as older and newer controllers write it", () => {
    for (const state of ["Holding — all zones in band", "Holding, all zones in band"])
      expect(status(fixture([entity(DECISION, state, { fired: [], blocked: [] })]))).toMatchObject({
        text: "Holding",
        detail: "all zones in band",
      });
  });
  it("gives each hold of the room the cause its zones' lines say", () => {
    const cause = (extra: EntityState[]) => status(fixture(extra)).cause;
    const flag = { enable_flag: "input_boolean.f2_control_enabled" };
    expect(cause([])).toBeUndefined();
    expect(
      cause([entity(HEARTBEAT, "healthy", { ...flag, hardware_fault: "Valve 2 did not close" })]),
    ).toBe("a hardware fault is latched");
    expect(
      cause([entity(HEARTBEAT, "healthy", { ...flag, setup_pending: "Setup change waiting" })]),
    ).toBe("a setup change is waiting");
    expect(cause([entity("input_boolean.f2_control_enabled", "off")])).toBe(
      "the room is Watching only",
    );
    expect(cause([entity("input_boolean.f2_control_enabled", "unavailable")])).toBe(
      "the watering switch is unavailable",
    );
    expect(cause([entity(HEARTBEAT, "healthy", { ...flag, strategy_error: "stale" })])).toBe(
      PLAN_CAUSE,
    );
    expect(
      cause([entity("sensor.crop_steering_batch_status", "idle", { leak_hold: { took: 20 } })]),
    ).toBe(LEAK_CAUSE);
  });
  it("says Not watering while the recirculation is on, whatever else holds", () => {
    // A grow, 10 Nov 2026: left on, the recirculation took every shot back into the reservoir
    // (CS-707).
    const recirc = "recirculation on (a shot would only go back into the reservoir)";
    const blocked = [`Z1 P2 ${recirc}`, "Z2 P2 manual override", `Z3 P2 ${recirc}`];
    expect(status(fixture([entity(DECISION, blocked[0], { fired: [], blocked })]))).toMatchObject({
      tone: "stopped",
      text: "Not watering",
      detail:
        "Recirculation is on, so a shot would only go back into the reservoir. Switch it off, and watering carries on by itself.",
    });
  });
  it("says Not watering while held for a leak, between shots too, with the way out", () => {
    // A grow, 21 Nov 2026: a lateral off its clip took about 40 L a shot until the tank ran dry
    // (CS-709).
    const words =
      "Leak suspected. Two shots in a row took far more from the reservoir than usual. Fix the leak, then switch watering off and back on to carry on. If nothing is leaking, Learn again on Feed → Reservoir ends the hold. Until then, only rescue shots run.";
    const leak = "leak suspected: two shots took far more from the reservoir than usual";
    const blocked = [`Z1 P2 ${leak}`, "Z2 P2 manual override"];
    const expected = {
      tone: "stopped",
      text: "Not watering",
      detail: words,
      action: { label: "Switch watering off…", route: "overview", mode: "watching" },
    };
    expect(status(fixture([entity(DECISION, blocked[0], { fired: [], blocked })]))).toMatchObject(
      expected,
    );
    // No shot due: the batch status says it holds.
    const between = fixture([
      entity(DECISION, "Holding — all zones in band", { fired: [], blocked: [] }),
      entity("sensor.crop_steering_batch_status", "idle", {
        leak_hold: { at: "2026-11-21T11:00:30", litres: 7.2, took: 20, usual: 5.04 },
      }),
    ]);
    expect(status(between)).toMatchObject(expected);
    // A rescue shot through the hold is watering.
    const rescue = fixture([
      entity(DECISION, "Z1 P2 P3 emergency VWC 39<40", {
        fired: ["Z1 P2 P3 emergency VWC 39<40"],
        blocked: [],
      }),
      entity("sensor.crop_steering_batch_status", "idle", { leak_hold: { took: 20 } }),
    ]);
    expect(status(rescue)).toMatchObject({ text: "Watering" });
  });
  describe("between shots, and during one", () => {
    // A grow, 6 Dec 2026: one zone read 48.5%, 13 points under its dryback line, with a shot every
    // 30 minutes. Between them the room said "Holding: all zones in band", and so it did while the
    // pump ran: the controller reports once the shot is over.
    const VALVE = "switch.fertigation";
    const at = (minutes: number) =>
      new Date(NOW + minutes * 60_000).toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
      });
    const waiting = (zone: number, phase: string, conditions: Record<string, unknown>[]) =>
      entity(`sensor.crop_steering_zone_${zone}_waiting_for_app`, phase, {
        at: ago(0),
        conditions,
      });
    const vwc = (
      rule: string,
      value: number,
      now: number,
      extra: Record<string, unknown> = {},
    ) => ({
      rule,
      shot: true,
      to: null,
      metric: "vwc",
      op: "<",
      value,
      now,
      ...extra,
    });
    const night = (rescueNow: number, extra: Record<string, unknown> = {}) => [
      vwc("p3_emergency", 48, rescueNow, extra),
      vwc("p3_hold", 61.11, 48.5, {
        ...extra,
        dryback: 30,
        peak: 87.3,
        zone: 1,
        zone_name: "Bench 1",
      }),
      { rule: "lights_on", shot: false, to: "P0", in_min: 500 },
    ];
    const oneValve = (conditions = night(48.5, { in_min: 28 }), extra: EntityState[] = []) =>
      fixture([
        entity("sensor.crop_steering_engine_config", "ready", {
          prefix: "",
          slug: "",
          num_zones: 2,
          enable_flag: "input_boolean.f2_control_enabled",
          plumbing: "pump_one_valve",
          valves: { "1": VALVE, "2": VALVE },
          zone_names: { "1": "Bench 1", "2": "Bench 2" },
        }),
        entity(VALVE, "off"),
        waiting(1, "P3", conditions),
        waiting(2, "P3", conditions),
        ...extra,
      ]);
    it("says which zone waits under which level, and when the next shot comes", () => {
      expect(status(oneValve())).toMatchObject({
        tone: "holding",
        text: "Between shots",
        detail: `Bench 1 reads 48.5%, under 61.1%, the 30% dryback from its own 87.3% peak. The next shot is at ${at(28)}.`,
      });
    });
    it("says the next shot waits for the probe while it hasn't shown the last one", () => {
      // A grow, 9 Dec 2026: 11 hold shots before one zone's probe showed the first. Now the next
      // waits.
      const shot = new Date(NOW - 120 * 60_000);
      const waits = night(48.5, { in_min: 0 }).map((item) =>
        item.rule === "p3_hold"
          ? { ...item, unshown: true, unshown_at: shot.toISOString(), unshown_from: 56.7 }
          : item,
      );
      expect(status(oneValve(waits))).toMatchObject({
        tone: "holding",
        text: "Holding",
        detail: `Bench 1 reads 48.5%, under 61.1%, the 30% dryback from its own 87.3% peak. The next shot waits until its probe shows the ${shot.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} one.`,
      });
    });
    it("says when the wait for the probe ends, from a controller that ends it", () => {
      const shot = new Date(NOW - 30 * 60_000);
      const until = new Date(shot.getTime() + 120 * 60_000);
      const hhmm = (at: Date) => at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      const waits = night(48.5, { in_min: 0 }).map((item) =>
        item.rule === "p3_hold"
          ? {
              ...item,
              unshown: true,
              unshown_at: shot.toISOString(),
              unshown_from: 56.7,
              unshown_until: until.toISOString(),
            }
          : item,
      );
      expect(status(oneValve(waits))).toMatchObject({
        detail: `Bench 1 reads 48.5%, under 61.1%, the 30% dryback from its own 87.3% peak. The next shot waits until its probe shows the ${hhmm(shot)} one, or until ${hhmm(until)}.`,
      });
    });
    it("by day on one valve, says the zone under its own dryback line", () => {
      const day = [
        vwc("p2_topup", 55.2, 66, { in_min: 0 }),
        vwc("p2_hold", 67.97, 67.5, {
          in_min: 12,
          dryback: 30,
          peak: 97.1,
          zone: 1,
          zone_name: "Bench 1",
        }),
        { rule: "lights_off", shot: false, to: "P3", in_min: 300 },
      ];
      expect(status(oneValve(day))).toMatchObject({
        text: "Between shots",
        detail: `Bench 1 reads 67.5%, under 68%, the 30% dryback from its own 97.1% peak. The next shot is at ${at(12)}.`,
      });
    });
    it("says Watering while the valve is open, before the controller reports the shot", () => {
      const open = { ...entity(VALVE, "on", {}, ago(70_000)), last_changed: ago(70_000) };
      expect(status(oneValve(undefined, [open]))).toMatchObject({
        tone: "watering",
        text: "Watering",
        detail: "The valve for every zone is open.",
      });
    });
    it("puts a rescue first, as the controller does", () => {
      expect(status(oneValve(night(47.9, { in_min: 12 })))).toMatchObject({
        text: "Between shots",
        detail: `The room reads 47.9%, under the 48% rescue level. The next rescue shot is at ${at(12)}.`,
      });
    });
    it("promises no shot for a zone under its level with no wait left and none fired", () => {
      // Something the controller checks beyond these rules held it: the line says only the reading.
      expect(status(oneValve(night(47.9)))).toMatchObject({
        tone: "holding",
        text: "Holding",
        detail: "The room reads 47.9%, under the 48% rescue level.",
      });
    });
    it("names each zone on its own valve, the soonest first", () => {
      const states = fixture([
        waiting(1, "P2", [vwc("p2_topup", 58, 57.2, { in_min: 4 })]),
        waiting(2, "P1", [vwc("p1_ramp", 85.1, 76, { in_min: 3 })]),
      ]);
      expect(status(states).detail).toBe(
        `Zone 2 reads 76%, under the 85.1% peak target. The next ramp shot is at ${at(3)}. ` +
          `Zone 1 reads 57.2%, under the 58% maintenance trigger. The next shot is at ${at(4)}.`,
      );
    });
    it("says all zones in band only when none is under its level", () => {
      const above = night(52, { in_min: 28 }).map((item) =>
        item.rule === "p3_hold" ? { ...item, now: 62 } : item,
      );
      expect(status(oneValve(above))).toMatchObject({
        tone: "holding",
        text: "Holding",
        detail: "all zones in band",
      });
      // Nor from a controller that stopped saying what it waits for, five minutes on.
      const old = oneValve(undefined, [
        entity("sensor.crop_steering_zone_1_waiting_for_app", "P3", {
          at: ago(6 * 60_000),
          conditions: night(48.5, { in_min: 28 }),
        }),
      ]);
      expect(status(old)).toMatchObject({ text: "Holding", detail: "all zones in band" });
    });
    it("says which zones are in band when one's own probe is out of the room's reading", () => {
      // A grow, 17 Dec 2026: its first zone's probe stuck at 100% for hours left the room watered
      // on the other zone's reading, and its line said "all zones in band" beside the first zone's
      // "sensor data unavailable".
      const own = (vwc: number | null) => [
        entity("sensor.crop_steering_zone_1_safety_status", "safe", { vwc }),
        entity("sensor.crop_steering_zone_2_safety_status", "safe", { vwc: 85.1 }),
      ];
      const band = [vwc("p2_topup", 84, 85.1)];
      const words = "Bench 1 has no moisture reading, so the room is watered on Bench 2's reading.";
      expect(status(oneValve(band, own(null)))).toMatchObject({
        tone: "holding",
        text: "Holding",
        detail: `Bench 2 in band. ${words}`,
      });
      // With both zones' own readings in, both are in band.
      expect(status(oneValve(band, own(84.6))).detail).toBe("all zones in band");
      // Between shots, the line says whose reading the room reads.
      expect(status(oneValve([vwc("p2_topup", 84, 83.9, { in_min: 3 })], own(null)))).toMatchObject(
        {
          text: "Between shots",
          detail: `The room reads 83.9%, under the 84% maintenance trigger. The next shot is at ${at(3)}. ${words}`,
        },
      );
    });
  });
  it("says a zone without a moisture reading, and whose shots it takes", () => {
    const blind = ["Z2 P2 no moisture reading: watered with Z1's shots"];
    expect(
      status(fixture([entity(DECISION, blind[0], { fired: [], blocked: [], blind })])),
    ).toMatchObject({
      tone: "warning",
      text: "No moisture reading",
      detail:
        "Zone 2 has no moisture reading, so it's watered with Zone 1's shots. Check its probe, and in Settings → Rooms & hardware which sensor it reads.",
    });
    // What a hold says comes first, and a shot before that.
    const held = fixture([
      entity(DECISION, "Z1 P2 manual override", {
        fired: [],
        blocked: ["Z1 P2 manual override"],
        blind,
      }),
    ]);
    expect(status(held)).toMatchObject({ tone: "holding", detail: "Z1 P2 manual override" });
  });
  it.each([
    [
      "watering is switched off",
      [entity("input_boolean.f2_control_enabled", "off")],
      /^The room is Watching only\. The controller reads the probes and follows the phases, but opens no valve\./,
    ],
    [
      "the engine switch is unavailable",
      [entity("input_boolean.f2_control_enabled", "unavailable")],
      /^This room's engine switch, input_boolean\.f2_control_enabled, is missing or unavailable in Home Assistant\. The controller treats that as off/,
    ],
    [
      "setup is waiting to be adopted",
      [
        entity(HEARTBEAT, "healthy", {
          setup_pending:
            "Setup changed; disarm current and requested engine flags and verify hardware OFF",
        }),
      ],
      /^A setup change is waiting for the controller, which takes it on only while watering is off\. Switch watering off\. Within a minute it takes the change on, and watering can go back on\.$/,
    ],
    [
      "the setup is invalid",
      [entity(HEARTBEAT, "healthy", { setup_pending: "Invalid setup descriptor: bad valve" })],
      /^Invalid setup descriptor: bad valve\. Correct the room in Settings → Rooms & hardware\.$/,
    ],
    [
      "hardware is stuck",
      [entity(HEARTBEAT, "healthy", { hardware_fault: "Valve 2 did not close" })],
      // The controller clears it only once watering is off in every room that shares the hardware.
      /^Hardware fault \(CS-301\): Valve 2 did not close\. Switch watering off here and in every room that shares this hardware/,
    ],
    [
      "a fail-closed gate holds",
      [
        entity("sensor.crop_steering_app_status", "error"),
        entity(
          DECISION,
          "Z1 P2 switch.p offline (reads neither on nor off) — holding (fail-closed)",
          {
            fired: [],
            blocked: ["Z1 P2 switch.p offline (reads neither on nor off) — holding (fail-closed)"],
          },
        ),
      ],
      /fail-closed/,
    ],
  ])("says Not watering and what to do when %s", (_, extra, detail) => {
    const line = status(fixture(extra));
    expect(line).toMatchObject({ tone: "stopped", text: "Not watering" });
    expect(line.detail).toMatch(detail);
  });
  it("says a held irrigation strategy still lets the rescues run", () => {
    // A held, stale or missing plan holds the routine steering only. The controller's P3 rescue and
    // lights-on watchdog still fire (PLAN_HOLD_EXEMPT), so the room is not "Not watering".
    const line = status(
      fixture([entity(HEARTBEAT, "healthy", { strategy_error: "Strategy snapshot is stale" })]),
    );
    expect(line).toMatchObject({ tone: "stopped", text: "Rescue shots only" });
    expect(line.detail).toMatch(
      /^Irrigation strategy hold: Strategy snapshot is stale\. Routine shots wait, and only rescue and watchdog shots run\./,
    );
  });
  it("starts steering when watering is off, and an old retired switch changes nothing", () => {
    const off = status(fixture([entity("input_boolean.f2_control_enabled", "off")]));
    expect(off.action).toEqual({ label: "Start steering…", route: "overview", mode: "steering" });
    // System Enabled and Auto Irrigation Enabled are gone; one an older integration left behind,
    // off, no longer stops watering, so the line never names it.
    const retired = [
      entity("switch.crop_steering_system_enabled", "off"),
      entity("switch.crop_steering_auto_irrigation_enabled", "off"),
    ];
    expect(status(fixture(retired))).toMatchObject({
      tone: "holding",
      detail: "all zones in band",
    });
    const both = status(fixture([entity("input_boolean.f2_control_enabled", "off"), ...retired]));
    expect(both.detail).toMatch(/^The room is Watching only\./);
  });
  it("says a setup change waits for watering off in plain words, with the way to it", () => {
    // A grow, 2026-10-19: "Setup changed; disarm current and requested engine flags and verify
    // hardware OFF", while the pill said Steering and nothing offered to switch watering off.
    for (const words of [
      "Setup changed; disarm current and requested engine flags and verify hardware OFF",
      "Setup change waiting (taken on while watering is off)",
    ]) {
      const on = status(fixture([entity(HEARTBEAT, "healthy", { setup_pending: words })]));
      expect(on).toMatchObject({ tone: "stopped", text: "Not watering" });
      expect(on.action).toEqual({
        label: "Switch watering off…",
        route: "overview",
        mode: "watching",
      });
      const off = status(
        fixture([
          entity(HEARTBEAT, "healthy", { setup_pending: words }),
          entity("input_boolean.f2_control_enabled", "off"),
        ]),
      );
      expect(off.detail).toMatch(
        /^A setup change is waiting for the controller\. Watering is off, so it takes the change on within a minute/,
      );
      expect(off.action).toBeUndefined();
    }
    // Held only by hardware still running: watering is off, or the change switches nothing.
    const running = status(
      fixture([
        entity(HEARTBEAT, "healthy", {
          setup_pending: "Setup change waiting (taken on once every pump and valve reads off)",
        }),
      ]),
    );
    expect(running.detail).toMatch(
      /^A setup change is waiting for every pump and valve in the room to read off/,
    );
    expect(running.action).toBeUndefined();
  });
  it("waits for the controller to take on a saved setup change before Steering", () => {
    // A grow, 2026-10-19: switched back on before the controller took the change on, the room was
    // held until watering was cycled off again.
    const room = (states: States) => discoverRooms(states)[0];
    const behind = (have: unknown, want: unknown, extra: EntityState[] = []) =>
      fixture([
        entity("sensor.crop_steering_engine_config", "ready", {
          prefix: "",
          slug: "",
          num_zones: 2,
          enable_flag: "input_boolean.f2_control_enabled",
          setup_revision: want,
        }),
        entity(HEARTBEAT, "healthy", { setup_revision: have }),
        ...extra,
      ]);
    expect(setupWait(behind(2, 3), room(behind(2, 3)), NOW)).toBe("within a minute");
    expect(setupWait(behind(3, 3), room(behind(3, 3)), NOW)).toBeNull();
    // An older controller (or none reporting a revision) is not waited on.
    expect(setupWait(behind(undefined, 3), room(behind(undefined, 3)), NOW)).toBeNull();
    const off = behind(2, 3, [entity("input_boolean.f2_control_enabled", "off")]);
    expect(status(off).detail).toMatch(
      /^The room is Watching only while the controller takes on a saved setup change/,
    );
    expect(roomMode(off, room(off))).toMatchObject({
      mode: "watching",
      waitingSetup: "within a minute",
    });
    // Held for a pump still running, it takes the change on once that reads off: no minute promised.
    const pumping = behind(2, 3);
    pumping[HEARTBEAT].attributes.setup_pending =
      "Setup change waiting (taken on once every pump and valve reads off)";
    expect(setupWait(pumping, room(pumping), NOW)).toBe(
      "once every pump and valve in the room reads off",
    );
    // A controller that stopped reporting is not waited on: nothing could water then anyway.
    const silent = behind(2, 3);
    silent[HEARTBEAT] = { ...silent[HEARTBEAT], last_updated: ago(3_600_000) };
    expect(setupWait(silent, room(silent), NOW)).toBeNull();
  });
  it("has the demo's controller take on a saved change as the controller does", () => {
    const base = createDemo(NOW);
    const desc = "sensor.crop_steering_engine_config";
    const flag = "input_boolean.f2_control_enabled";
    const saved = (switches: boolean, watering: string, looksAt = NOW): States => ({
      ...base,
      [desc]: {
        ...base[desc],
        attributes: {
          ...base[desc].attributes,
          setup_revision: 2,
          demo_switches: switches,
          demo_looks_at: looksAt,
        },
      },
      [flag]: { ...base[flag], state: watering },
    });
    const beat = (states: States) =>
      demoBeat(states, NOW)["sensor.crop_steering_controller_heartbeat"].attributes;
    // Saved a moment ago: its next pass has not come yet, however often the dashboard refreshes.
    expect(beat(saved(true, "off", NOW + 1_000))).toMatchObject({ setup_revision: 1 });
    expect(beat(saved(true, "off", NOW + 1_000)).setup_pending).toBeUndefined();
    expect(beat(saved(false, "on")).setup_revision).toBe(2); // a name, a sensor: at once
    expect(beat(saved(true, "on"))).toMatchObject({
      setup_revision: 1,
      setup_pending: "Setup change waiting (taken on while watering is off)",
    });
    expect(beat(saved(true, "off")).setup_revision).toBe(2);
    expect(beat(saved(true, "off")).setup_pending).toBeUndefined();
  });
  it("says Steering is on hold when the switches say Steering and nothing is watered", () => {
    // A grow, 2026-10-19: the pill said Steering over a room held for a setup change.
    const held = (states: States) =>
      onHold(roomMode(states, discoverRooms(states)[0]).mode, status(states).tone);
    expect(held(fixture())).toBe(false); // holding in band: steering as it should
    const waiting = fixture([
      entity(HEARTBEAT, "healthy", {
        enable_flag: "input_boolean.f2_control_enabled",
        setup_pending: "Setup change waiting (taken on while watering is off)",
      }),
    ]);
    expect(held(waiting)).toBe(true);
    const silent = fixture();
    silent[HEARTBEAT] = { ...silent[HEARTBEAT], last_updated: ago(15 * 60_000) };
    expect(status(silent).tone).toBe("stale");
    expect(held(silent)).toBe(true);
    // Watching only and Room off say what they are already.
    waiting["input_boolean.f2_control_enabled"] = entity("input_boolean.f2_control_enabled", "off");
    expect(held(waiting)).toBe(false);
    expect(onHold("off", "off")).toBe(false);
  });
  it("calls a zone held for a waiting setup change so, with no notice of its own", () => {
    for (const words of [
      "Setup changed; disarm current and requested engine flags and verify hardware OFF",
      "Setup change waiting (taken on while watering is off)",
    ]) {
      const room = view(
        fixture([
          entity(HEARTBEAT, "healthy", { setup_pending: words }),
          entity("sensor.crop_steering_zone_1_status", `Blocked: ${words}`.slice(0, 80), {
            reason: "P2",
          }),
        ]),
      );
      expect(room.zones[0].status).toBe("Setup change waiting");
      expect(room.alerts.filter((alert) => alert.zoneId === 1)).toEqual([]);
    }
  });
  it("says there is no word from the controller when its heartbeat is missing", () => {
    const states = fixture();
    delete states[HEARTBEAT];
    expect(status(states)).toMatchObject({
      tone: "stopped",
      text: "Not watering",
      detail:
        "No word from the controller. Just after Home Assistant or the controller app starts, or while the app updates, that lasts a few minutes. If it lasts longer, start the controller app and check its log.",
      reportedAt: null,
    });
  });
  it("says the controller app isn't installed on a system without it, and offers it", () => {
    const supervisor = entity("update.home_assistant_supervisor_update", "off", {
      title: "Home Assistant Supervisor",
    });
    const states = fixture([supervisor]);
    delete states[HEARTBEAT];
    expect(status(states)).toMatchObject({
      tone: "stopped",
      text: "Not watering",
      detail:
        "The controller app isn't installed yet. It reads the probes and runs the pump and valves.",
      action: { label: "Install the controller app", route: "overview", app: true },
      reportedAt: null,
    });
    // Once is enough: no notice that the controller isn't running on top of it.
    expect(view(states).alerts).toEqual([]);
    // Installed and not heard from yet, it is a controller that has only just started.
    const app = entity("update.phase_controller_update", "off", { title: "PHASE Controller" });
    states[app.entity_id] = app;
    expect(status(states).detail).toMatch(/^No word from the controller\. Just after/);
    expect(status(states).action).toBeUndefined();
    expect(view(states).alerts[0]).toMatchObject({ title: "Controller not running" });
    // Heard from, it is there, whatever Home Assistant lists.
    expect(status(fixture([supervisor])).action?.app).toBeUndefined();
  });
  it("says how old the data is once the controller stops reporting", () => {
    const states = fixture([entity(HEARTBEAT, "healthy", {}, ago(14 * 60_000))]);
    expect(status(states)).toMatchObject({
      tone: "stale",
      text: "Data 14 min old",
      reportedAt: NOW - 14 * 60_000,
    });
  });
  it("says Room off for a room with nothing growing", () => {
    const states = fixture([entity("switch.crop_steering_room_active", "off")]);
    expect(status(states)).toMatchObject({ tone: "off", text: "Room off" });
  });
  it("shows the demo controller running in both rooms, and keeps it running", () => {
    const later = NOW + 30 * 60_000;
    const states = demoBeat(createDemo(NOW), later);
    const [first, second] = discoverRooms(states).map((room) => roomStatus(states, room, later));
    expect([first.text, second.text]).toEqual(["Watering", "Holding"]);
    vi.spyOn(Date, "now").mockReturnValue(later);
    for (const room of discoverRooms(states))
      expect(buildRoom(states, room).alerts.map((alert) => alert.title)).not.toContain(
        "Controller not running",
      );
  });
});

describe("holds the clock draws in red", () => {
  it("marks a hold someone set, or a fault: what Needs you warns about", () => {
    for (const hold of [
      "zone disabled",
      "manual override",
      "Zone 2 paused (one valve waters every zone)",
      "external hold (switch.flood_sensor)",
      "reservoir too low (12% with 5% minimum; next shots need 9%)",
      "recirculation on (a shot would only go back into the reservoir)",
      "leak suspected: two shots took far more from the reservoir than usual",
      "BLOCK high EC 8.7 — slab saturated (self-clears)",
      "daily-cap 4.0 L of 4.0 L",
      "watering switch unavailable",
    ])
      expect(holdNeedsSomeone(hold), hold).toBe(true);
  });
  it("leaves out Watching only, a setup change on its way, and holds that end by themselves", () => {
    for (const hold of [
      "watering off (Watching only)",
      // The words of a controller before 1.3.1 for Watching only.
      "room off (kill switch)",
      "Setup change waiting for the controller (revision 4)",
      "refilling its reservoir (dosing)",
      "waiting for Flower 2's reservoir refill (mixing)",
      "waiting for its settings to load",
      "waiting for a reservoir refill: 18% now, under the 20% the next shots need",
    ])
      expect(holdNeedsSomeone(hold), hold).toBe(false);
  });
});

describe("integration and controller versions", () => {
  /** The healthy room, its integration and controller reporting these versions. */
  const paired = (integration?: string, controller?: string, beat = entity(HEARTBEAT, "healthy")) =>
    fixture([
      entity("sensor.crop_steering_engine_config", "ready", {
        prefix: "",
        slug: "",
        num_zones: 2,
        enable_flag: "input_boolean.f2_control_enabled",
        ...(integration ? { integration_version: integration } : {}),
      }),
      {
        ...beat,
        attributes: {
          enable_flag: "input_boolean.f2_control_enabled",
          ...beat.attributes,
          ...(controller ? { controller_version: controller } : {}),
        },
      },
    ]);
  const notice = (states: States) =>
    view(states).alerts.find((alert) => alert.id === "room:-versions");

  it("says nothing while the two match, or while either reports none", () => {
    expect(view(paired("1.9.1", "1.9.1")).alerts).toEqual([]);
    expect(notice(paired("1.9.1"))).toBeUndefined();
    expect(notice(paired(undefined, "1.9.1"))).toBeUndefined();
  });
  it("names the integration when it is behind, as in a grow on 22 Nov 2026", () => {
    expect(notice(paired("1.9.0", "1.9.1"))).toEqual({
      id: "room:-versions",
      severity: "warning",
      title: "Integration out of date (CS-406)",
      detail:
        "The integration is 1.9.0 and the controller app is 1.9.1. They're released as a pair, and until they match, a newer setting may do nothing and this page may describe the controller wrongly. It doesn't stop watering. Update PHASE Control in Settings → Updates and restart Home Assistant. A downloaded update only runs once Home Assistant restarts.",
    });
  });
  it("names the controller app when it is behind", () => {
    expect(notice(paired("1.9.1", "1.9.0"))).toMatchObject({
      severity: "warning",
      title: "Controller app out of date (CS-406)",
    });
    expect(notice(paired("1.9.1", "1.9.0"))!.detail).toMatch(
      /^The integration is 1\.9\.1 and the controller app is 1\.9\.0\. .* Update the PHASE Controller app in Settings → Updates\. Restarting the app alone keeps the old version\.$/,
    );
  });
  it("puts the numbers in order part by part, and a version the other can't be ordered with is only different", () => {
    expect(notice(paired("1.10.0", "1.9.1"))!.title).toBe("Controller app out of date (CS-406)");
    expect(notice(paired("1.9", "1.10.0"))!.title).toBe("Integration out of date (CS-406)");
    expect(notice(paired("1.9", "1.9.0"))).toBeUndefined();
    expect(notice(paired("1.9.1", "1.9.1-dev"))).toMatchObject({
      title: "Integration and controller app don't match (CS-406)",
    });
    expect(notice(paired("1.9.1", "1.9.1-dev"))!.detail).toMatch(
      /Update both to the same version in Settings → Updates, and restart Home Assistant after updating the integration\.$/,
    );
  });
  it("waits for a running controller: a stopped or silent one says the more urgent thing", () => {
    // An app update stops the old controller first, which still reports the version it ran.
    const stopped = entity(HEARTBEAT, "stopped", { stopped_at: ago(60_000) }, ago(60_000));
    expect(view(paired("1.9.1", "1.9.0", stopped)).alerts.map((alert) => alert.title)).toEqual([
      "Controller stopped",
    ]);
    const silent = entity(HEARTBEAT, "healthy", {}, ago(60 * 60_000));
    expect(view(paired("1.9.1", "1.9.0", silent)).alerts.map((alert) => alert.title)).toEqual([
      "Controller not running",
    ]);
  });
  it("comes after the criticals in Needs you, and an off room says nothing", () => {
    const states = paired("1.9.0", "1.9.1");
    states["sensor.crop_steering_vwc_zone_1"] = entity(
      "sensor.crop_steering_vwc_zone_1",
      "unavailable",
    );
    states[HEARTBEAT].attributes.hardware_fault = "hardware fault (CS-301): pump stuck on";
    expect(view(states).alerts.map((alert) => [alert.severity, alert.title])).toEqual([
      ["critical", "Watering stopped: a pump or valve didn’t switch off (CS-301)"],
      ["warning", "Zone 1: sensor data unavailable"],
      ["warning", "Integration out of date (CS-406)"],
    ]);
    const off = paired("1.9.0", "1.9.1");
    off["switch.crop_steering_room_active"] = entity("switch.crop_steering_room_active", "off");
    expect(notice(off)).toBeUndefined();
  });
});
