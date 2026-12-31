import { describe, expect, it, vi } from "vitest";
import {
  buildExport,
  collectExport,
  exportName,
  logLines,
  phaseNotifications,
  readingRows,
  readLog,
  stamp,
  STATUS_EVERY_MIN,
  type ExportData,
} from "./ai-export";
import { ControllerStore } from "./use-controller";
import type { HaNotification, Series } from "./types";

const NZ = "Pacific/Auckland";
// 13 Dec 2026 09:00 in Auckland (NZDT, UTC+13).
const T0 = Date.parse("2026-12-12T20:00:00Z");
const MIN = 60_000;
const at = (minutes: number) => new Date(T0 + minutes * MIN).toISOString();
const series = (entityId: string, points: [number, number][]): Series => ({
  entityId,
  label: entityId,
  points: points.map(([minutes, value]) => ({ time: at(minutes), value })),
});

describe("the readings tables", () => {
  it("writes times in Home Assistant's time zone, as the controller's log does", () => {
    expect(stamp(T0, NZ)).toBe("2026-12-13 09:00");
    expect(stamp(T0 + 7_000, NZ, true)).toBe("2026-12-13 09:00:07");
  });

  it("gives a row for each minute a reading changed, each cell the reading at the end of it", () => {
    const rows = readingRows(
      [
        series("sensor.a", [
          [-30, 60.04],
          [1.5, 61.2],
          [3, 61.2],
        ]),
        series("sensor.b", [[2.2, 70]]),
      ],
      T0,
      T0 + 5 * MIN,
      1,
      1,
      NZ,
    );
    expect(rows).toEqual([
      "2026-12-13 09:00,60,", // b has no reading yet
      "2026-12-13 09:02,61.2,",
      "2026-12-13 09:03,61.2,70",
    ]);
  });

  it("leaves a cell blank while its probe has no reading, rather than holding the last one", () => {
    const rows = readingRows(
      [
        series("sensor.a", [
          [0, 84.1],
          [2, NaN],
          [4, 83.9],
        ]),
      ],
      T0,
      T0 + 5 * MIN,
      1,
      1,
      NZ,
    );
    expect(rows).toEqual(["2026-12-13 09:00,84.1", "2026-12-13 09:02,", "2026-12-13 09:04,83.9"]);
  });
});

const status = (time: string, where: string, phase: string, vwc: number) =>
  `2026-12-13 ${time} ${where} · ${phase} · VWC ${vwc}% · EC 1.6 · 2.0 L today · holding · next: shot when VWC < 80%`;

describe("the controller's log", () => {
  const log = [
    "2026-12-13 08:58:30 Room A · Bench 1 (Z1) · P1 ramp shot 4.5% for 120 s (~0.6 L): VWC 82% under the 84% peak target",
    status("09:00:10", "Room A · Bench 1 (Z1)", "P1", 82.6),
    status("09:01:10", "Room A · Bench 1 (Z1)", "P1", 82.7),
    status("09:01:11", "Room A · Bench 2 (Z2)", "P1", 85.1),
    '172.30.32.2 - - [13/Dec/2026:09:01:20 +1300] "GET /index.html HTTP/1.1" 200 1024',
    "2026-12-13 09:05:00 Room B · Bench 1 (Z1) · P1 ramp shot 6% for 160 s (~0.8 L)",
    "2026-12-13 09:06:00 auto setpoints error Room A 1 boom",
    "Traceback (most recent call last):",
    '  File "controller.py", line 1, in <module>',
    "2026-12-13 09:07:49 Room A · Bench 1 (Z1) · P1 → P2: VWC 84% reached the 84% peak target",
    status("09:08:10", "Room A · Bench 1 (Z1)", "P2", 84.1),
    status("09:14:10", "Room A · Bench 1 (Z1)", "P2", 84.0),
    status("09:15:10", "Room A · Bench 1 (Z1)", "P2", 83.9),
  ].join("\n");

  it(`keeps every event, and each zone's line of the minute every ${STATUS_EVERY_MIN} minutes and at a new phase`, () => {
    const got = logLines(log, "2026-12-13 08:55", ["Room B"]);
    expect(got.lines).toEqual([
      log.split("\n")[0],
      status("09:00:10", "Room A · Bench 1 (Z1)", "P1", 82.6),
      status("09:01:11", "Room A · Bench 2 (Z2)", "P1", 85.1), // another zone keeps its own
      "2026-12-13 09:06:00 auto setpoints error Room A 1 boom",
      "Traceback (most recent call last):", // a line without a time goes with the one before it
      '  File "controller.py", line 1, in <module>',
      "2026-12-13 09:07:49 Room A · Bench 1 (Z1) · P1 → P2: VWC 84% reached the 84% peak target",
      status("09:08:10", "Room A · Bench 1 (Z1)", "P2", 84.1), // P2 now: kept in the same 15 minutes
      status("09:15:10", "Room A · Bench 1 (Z1)", "P2", 83.9),
    ]);
    expect(got).toMatchObject({ from: "2026-12-13 08:58", complete: false });
  });

  it("starts at the span's first minute, and says when the log reaches back that far", () => {
    const got = logLines(log, "2026-12-13 09:07", ["Room B"]);
    expect(got.lines[0]).toContain("P1 → P2");
    expect(got.complete).toBe(true);
  });

  it("leaves out another room's alerts, as it does that room's other lines", () => {
    const alert = (time: string, where: string, what: string) =>
      `2026-12-13 ${time} ALERT ${where}: ${what} - What it says.`;
    const got = logLines(
      [
        alert("09:01:00", "Room A · Bench 1 (Z1)", "moisture not rising after shots (CS-105)"),
        alert("09:02:00", "Room B", "reservoir down to 15%, refill it (CS-706)"),
        alert("09:03:00", "Room B · Bench 1 (Z1)", "moisture not rising after shots (CS-105)"),
        alert("09:04:00", "Room A", "watering held, reservoir too low (CS-704)"),
      ].join("\n"),
      "2026-12-13 09:00",
      ["Room B"],
    );
    expect(got.lines.map((line) => line.slice(11, 19))).toEqual(["09:01:00", "09:04:00"]);
  });

  it("keeps the zone lines of a controller with one unnamed room", () => {
    const got = logLines(
      [status("09:00:10", "Zone 1", "P3", 61), "2026-12-13 09:00:12 P3 · VWC 61% · EC 1.2"].join(
        "\n",
      ),
      "2026-12-13 09:00",
      [],
    );
    expect(got.lines).toHaveLength(2);
  });

  it("asks for more of the log until it reaches back to the span's start, or there is no more", async () => {
    const lines = Array.from({ length: 90_000 }, (_, i) => {
      const minute = 90_000 - i; // the oldest first
      const time = new Date(Date.UTC(2026, 11, 13, 9, 0) - minute * MIN).toISOString();
      return `${time.slice(0, 10)} ${time.slice(11, 19)} Room A · Bench 1 (Z1) · event ${minute}`;
    });
    const read = vi.fn(async (count: number) => lines.slice(-count).join("\n"));
    const got = await readLog(read, "2026-12-12 09:00", []);
    expect(read.mock.calls.map(([count]) => count)).toEqual([20_000]); // 20,000 minutes is enough
    expect(got.complete).toBe(true);
    read.mockClear();
    const longer = await readLog(read, "2026-11-01 00:00", []);
    expect(read.mock.calls.map(([count]) => count)).toEqual([20_000, 40_000, 80_000]);
    expect(longer.complete).toBe(true);
    read.mockClear();
    const all = await readLog(read, "2026-09-01 00:00", []); // older than the log's first line
    expect(read.mock.calls.map(([count]) => count)).toEqual([20_000, 40_000, 80_000, 160_000]);
    expect(all).toMatchObject({ complete: false, from: lines[0].slice(0, 16) });
  });
});

describe("the export", () => {
  it("names the file for the room, the time and the span", () => {
    expect(exportName("Room C / Bench 2", T0, 72, NZ)).toBe(
      "phase-room-c-bench-2-2026-12-13-0900-72h.md",
    );
  });

  it("holds the brief, each zone, the readings and the log, from the demo room", async () => {
    const store = new ControllerStore(true);
    const { text, name } = await collectExport(store.getSnapshot(), 24);
    expect(name).toMatch(/^phase-.+-24h\.md$/);
    for (const heading of [
      "## How to read this",
      "## Zones",
      "## Room settings",
      "## Notifications now",
      "### Moisture (VWC %)",
      "### Root-zone EC (mS/cm)",
      "### Reservoir level",
      "## Controller log",
    ])
      expect(text).toContain(heading);
    // the zone's two probes, then what it reads from them
    expect(text).toMatch(/\| c1 \| .+ \| Door End moisture \| sensor\.demo_door_end_vwc \|/);
    expect(text).toMatch(/\| c3 \| .+ \| .+'s moisture, average of its probes \|/);
    expect(text).toMatch(/```csv\ntime,c1,c2,c3[,\n]/);
    expect(text).toMatch(
      /\| Zone 1 steering mode \| Vegetative \| - \| select\.crop_steering_zone_1_steering_mode \|/,
    );
    expect(text).toContain(
      "The controller's log could not be read. The demo has no controller log.",
    );
  });

  it("says how far back a log that is shorter than the span goes", () => {
    const store = new ControllerStore(true);
    const snapshot = store.getSnapshot();
    const empty = { columns: [], series: [] };
    const data: ExportData = {
      room: snapshot.room,
      states: snapshot.states,
      timeZone: NZ,
      start: T0,
      end: T0 + 72 * 3_600_000,
      hours: 72,
      moisture: empty,
      ec: empty,
      reservoir: empty,
      log: { lines: ["2026-12-14 06:00:00 a line"], from: "2026-12-14 06:00", complete: false },
      notifications: { list: [] },
    };
    const text = buildExport(data);
    expect(text).toContain(
      "The log reaches back only to 2026-12-14 06:00. Here is all of it, 1 line.",
    );
    expect(text).not.toContain("### Moisture");
  });

  it("gives where a zone settles once drained, once Auto setpoints has found it", () => {
    const store = new ControllerStore(true);
    const snapshot = store.getSnapshot();
    const empty = { columns: [], series: [] };
    const data: ExportData = {
      room: snapshot.room,
      states: snapshot.states,
      timeZone: NZ,
      start: T0,
      end: T0 + 72 * 3_600_000,
      hours: 72,
      moisture: empty,
      ec: empty,
      reservoir: empty,
      log: { lines: [], from: null, complete: true },
      notifications: { list: [] },
    };
    expect(buildExport(data)).toContain("| Settles once drained | - |");
    const zones = snapshot.room.zones.map((zone, index) =>
      index === 0 && zone.auto ? { ...zone, auto: { ...zone.auto, settles: 85.6 } } : zone,
    );
    expect(buildExport({ ...data, room: { ...snapshot.room, zones } })).toContain(
      "| Settles once drained | 85.6% |",
    );
  });
});

// A grow at 19:35 on 18 Dec, in Auckland. Its export said "None." under Notifications now while
// CS-401 had been up since 11:59, because the list held only the dashboard's own notices.
const RANGE: HaNotification = {
  id: "f2_cfg_room_d_z1_max_ec",
  title: "Room D · Bench 1 (Z1): setting outside the engine's range (CS-401)",
  message:
    "A setting is outside what the engine accepts, so the engine uses the nearest allowed value instead.\n\nDetail: max_ec=20 out of [3,15] -> clamped to 15\n\nCode CS-401. What it means and what to do: PHASE Control → Help → Error codes.",
  raised: Date.parse("2026-12-18T06:35:00Z"),
};
const VERSIONS: HaNotification = {
  id: "f2_versions",
  title: "Integration and controller app versions don't match (CS-406)",
  message: "The integration is 1.13.1 and the controller app 1.12.3.",
  raised: Date.parse("2026-12-18T01:00:00Z"),
};
const SHOWING: HaNotification[] = [
  VERSIONS,
  {
    id: "f2_res_low_room_c",
    title: "Room C: reservoir down to 15%, refill it (CS-706)",
    message: "The reservoir is down to 15%.",
    raised: Date.parse("2026-12-18T07:00:00Z"),
  },
  { id: "f2_vitals", title: "PHASE Control vitals", message: "Room D Z1 84%", raised: null },
  { id: "config_entry_discovery", title: "New devices discovered", message: "", raised: null },
  RANGE,
];

describe("the notifications", () => {
  it("are the controller's in Home Assistant, for this room and the whole controller, newest first", () => {
    expect(phaseNotifications(SHOWING, ["Room C"])).toEqual([RANGE, VERSIONS]);
  });

  it("are listed with when each was last raised and what it says, on one line", () => {
    const store = new ControllerStore(true);
    const snapshot = store.getSnapshot();
    const empty = { columns: [], series: [] };
    const data: ExportData = {
      room: snapshot.room,
      states: snapshot.states,
      timeZone: NZ,
      start: T0,
      end: T0 + 72 * 3_600_000,
      hours: 72,
      moisture: empty,
      ec: empty,
      reservoir: empty,
      log: { error: "None here." },
      notifications: { list: [RANGE, { ...VERSIONS, raised: null }] },
    };
    const text = buildExport(data);
    expect(text).toContain(
      "- **Room D · Bench 1 (Z1): setting outside the engine's range (CS-401).** Last raised 2026-12-18 19:35. A setting is outside what the engine accepts, so the engine uses the nearest allowed value instead. Detail: max_ec=20 out of [3,15] -> clamped to 15\n- **Integration and controller app versions don't match (CS-406).** The integration is 1.13.1 and the controller app 1.12.3.",
    );
    expect(text).not.toContain("Help → Error codes");
    expect(text.indexOf("### In Home Assistant")).toBeLessThan(
      text.indexOf("### Needs you, on the Overview"),
    );
    expect(buildExport({ ...data, notifications: { list: [] } })).toMatch(
      /### In Home Assistant\n\nNone\./,
    );
    expect(buildExport({ ...data, notifications: { error: "No websocket." } })).toContain(
      "Home Assistant's notifications could not be read. No websocket.",
    );
  });

  it("are read through the controller, and the demo says it has none", async () => {
    const store = new ControllerStore(true);
    const snapshot = store.getSnapshot();
    const read = vi.fn(async () => SHOWING);
    const { text } = await collectExport({ ...snapshot, notifications: read }, 24);
    expect(read).toHaveBeenCalledTimes(1);
    expect(text).toContain("setting outside the engine's range (CS-401).** Last raised");
    expect(text).not.toContain("PHASE Control vitals");
    const demo = await collectExport(snapshot, 24);
    expect(demo.text).toContain(
      "Home Assistant's notifications could not be read. The demo has none.",
    );
  });
});
