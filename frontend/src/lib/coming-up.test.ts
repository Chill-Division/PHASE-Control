import { describe, expect, it } from "vitest";
import { comingUp } from "./coming-up";
import { zoneDay } from "./zone-day";
import type { Lane } from "../components/day-timeline";
import type { GrowDay } from "./day-timeline";

const H = 3_600_000;
const START = Date.parse("2026-10-19T07:00:00");
const at = (hour: number) => START + hour * H;
/** 07:00 lights on, 01:00 lights off, the next lights-on at 07:00. */
const DAY: GrowDay = { start: START, end: at(24), lightsOff: at(18) };
const NOW = at(10.87); // 17:52

/** A zone's lane, as much of it as Coming up reads. */
function lane(name: string, extra: Partial<Record<keyof Lane, unknown>> = {}): Lane {
  return {
    zone: { name, vwc: { value: 78.3 } },
    stopped: null,
    target: 78.2,
    p1Shots: 6,
    shots: [],
    phase: "P2",
    next: { at: null, basis: "settling" },
    projection: {
      points: [
        { time: NOW, value: 78.3, phase: "P2" },
        { time: at(18), value: 77.9, phase: "P3" },
      ],
      shots: [12.6, 14.3, 16.05, 17.8].map((hour) => ({
        time: at(hour),
        phase: "P2",
        size: 4,
        emergency: false,
      })),
    },
    ...extra,
  } as unknown as Lane;
}
const rows = (lanes: Lane[]) =>
  comingUp(lanes, DAY, NOW).map((item) => [
    new Date(item.time).toTimeString().slice(0, 5),
    item.who,
    item.text,
  ]);

describe("Coming up", () => {
  it("lists the shots the zone's projection expects, as its chart draws them", () => {
    // A grow, 2026-10-19 17:52: two minutes after a shot its next one could not be timed from the
    // readings yet, and the list said only Into P3 and Lights off.
    expect(rows([lane("Bench A")])).toEqual([
      ["19:36", "Bench A", "Maintenance shot (predicted)"],
      ["21:18", "Bench A", "Maintenance shot (predicted)"],
      ["23:03", "Bench A", "Maintenance shot (predicted)"],
      ["00:48", "Bench A", "Maintenance shot (predicted)"],
      ["01:00", "Bench A", "Into P3, the overnight dryback (predicted)"],
      ["01:00", "Room", "Lights off"],
    ]);
  });
  it("doesn't count the shot that is running as the next one", () => {
    // The controller said the zone was under its trigger, then opened its valve. Until its next pass
    // that is still what it says, and the zone read as due another shot while it was being watered.
    const watering = (start: number) =>
      lane("Bench A", {
        shots: [{ start, end: NOW, open: true, phase: "P2", reason: null }],
        next: { at: null, basis: "firing" },
        zone: {
          name: "Bench A",
          phase: "P2",
          waiting: {
            at: NOW - 60_000,
            conditions: [{ rule: "p2_topup", shot: true, value: 78.4, now: 78.3, in_min: 0 }],
          },
        },
      });
    expect(rows([watering(NOW - 58_000)])[0]).toEqual([
      "19:36",
      "Bench A",
      "Maintenance shot (predicted)",
    ]);
    // What it says after the shot began is about the next one.
    expect(rows([watering(NOW - 62_000)])[0][0]).toBe("17:52");
  });
  it("lists the next runoff shot of a zone past its peak, as the controller says it", () => {
    const runoff = lane("Bench A", {
      phase: "P1",
      zone: {
        name: "Bench A",
        phase: "P1",
        waiting: {
          at: NOW - 5 * 60_000,
          conditions: [
            {
              rule: "p1_runoff",
              shot: true,
              to: null,
              in_min: 15,
              runoff: 5,
              runoff_done: 1.5,
              runoff_left: 3.5,
            },
            {
              rule: "p1_done",
              shot: false,
              to: "P2",
              metric: "vwc",
              op: ">=",
              value: 80,
              now: 79.6,
            },
          ],
          ecSizing: null,
          peak: null,
        },
      },
      next: { at: NOW + 10 * 60_000, basis: "p1-interval" },
      projection: { points: [], shots: [] },
    });
    expect(rows([runoff])).toEqual([
      ["18:02", "Bench A", "Runoff shot, 1.5% of 5% through"],
      ["01:00", "Room", "Lights off"],
    ]);
  });
  it("names the next P3 shot as the controller fires it, the rescue first", () => {
    // decide() checks the rescue level before the dryback's hold, so under both it is a rescue shot.
    const p3 = (reading: number, hold: number, rescue: number) =>
      lane("Bench A", {
        phase: "P3",
        zone: {
          name: "Bench A",
          phase: "P3",
          waiting: {
            at: NOW - 5 * 60_000,
            conditions: [
              {
                rule: "p3_hold",
                shot: true,
                to: null,
                metric: "vwc",
                op: "<",
                value: hold,
                now: reading,
                in_min: 10,
              },
              {
                rule: "p3_emergency",
                shot: true,
                to: null,
                metric: "vwc",
                op: "<",
                value: rescue,
                now: reading,
                in_min: 10,
              },
            ],
            ecSizing: null,
            peak: null,
          },
        },
        next: { at: null, basis: "night" },
        projection: { points: [], shots: [] },
      });
    const first = (item: Lane) => rows([item])[0];
    expect(first(p3(38, 55, 40))).toEqual([
      "17:57",
      "Bench A",
      "Rescue shot (VWC 38% is under its 40% rescue level)",
    ]);
    expect(first(p3(50, 55, 40))).toEqual([
      "17:57",
      "Bench A",
      "Dryback hold shot (VWC 50% is under the dryback's 55%)",
    ]);
    // A rescue level at or over where the dryback ends comes first every time.
    expect(first(p3(39, 38, 40))).toEqual([
      "17:57",
      "Bench A",
      "Rescue shot (VWC 39% is under its 40% rescue level)",
    ]);
  });
  it("names a predicted runoff shot as one, and counts only ramp shots as ramp-up shots", () => {
    const shots = [
      { time: at(11.3), phase: "P1", size: 2, emergency: false },
      { time: at(11.6), phase: "P1", size: 2.5, emergency: false, runoff: true },
      { time: at(11.9), phase: "P1", size: 0.5, emergency: false, runoff: true },
    ];
    const ramping = lane("Bench A", {
      phase: "P1",
      p1Shots: 4,
      next: { at: null, basis: "unknown" },
      projection: { points: [{ time: NOW, value: 60, phase: "P1" }], shots },
    });
    expect(rows([ramping]).filter((row) => row[1] === "Bench A")).toEqual([
      ["18:18", "Bench A", "Ramp-up shot 5 (predicted)"],
      ["18:36", "Bench A", "Runoff shot (predicted)"],
      ["18:54", "Bench A", "Runoff shot (predicted)"],
    ]);
  });
  it("lists the next timer shot of a zone without a moisture reading", () => {
    // A grow, 4 Nov 2026: with no reading the room is watered on a timer, and Coming up said
    // nothing more was expected before lights-on.
    const blind = lane("Bench A", {
      zone: {
        name: "Bench A",
        phase: "P2",
        waiting: {
          at: NOW,
          conditions: [{ rule: "blind_timer", shot: true, to: null, in_min: 102, every_min: 90 }],
          ecSizing: null,
        },
      },
      projection: null,
    });
    expect(rows([blind])[0]).toEqual([
      "19:34",
      "Bench A",
      "Timer shot (no moisture reading), then one every 90 minutes",
    ]);
  });
  it("lets a next shot timed from the readings stand for the projection's first", () => {
    const timed = lane("Bench A", { next: { at: at(12.2), basis: "dry-down" } });
    expect(rows([timed]).slice(0, 3)).toEqual([
      ["19:12", "Bench A", "A shot once it dries to 78.2% (estimate)"],
      ["21:18", "Bench A", "Maintenance shot (predicted)"],
      ["23:03", "Bench A", "Maintenance shot (predicted)"],
    ]);
  });
  it("says a top-up drawn as shots minutes apart once, and none beside a shot due now", () => {
    const burst = (hour: number) => [hour, hour + 0.03, hour + 0.06];
    const projection = {
      points: [{ time: NOW, value: 75, phase: "P2" }],
      shots: [...burst(10.88), ...burst(12.1)].map((hour) => ({
        time: at(hour),
        phase: "P2",
        size: 4,
        emergency: false,
      })),
    };
    expect(rows([lane("Bench A", { projection })]).slice(0, 2)).toEqual([
      ["17:52", "Bench A", "Maintenance shot (predicted)"],
      ["19:06", "Bench A", "Maintenance shot (predicted)"],
    ]);
    const due = lane("Bench A", { projection, next: { at: NOW, basis: "due" } });
    expect(rows([due]).slice(0, 2)).toEqual([
      ["17:52", "Bench A", "A shot now (at or under its 78.2% trigger)"],
      ["19:06", "Bench A", "Maintenance shot (predicted)"],
    ]);
  });
  it("agrees with the controller: its own trigger, and the wait it has left", () => {
    // A grow, 2026-10-19 17:55: Coming up said "A shot now: at or under its 70% trigger" (the
    // setting) while the zone's card said "Next: shot at 17:56 (VWC 68.1% under 69%)": the
    // controller had moved the trigger for EC and was waiting out the time between shots.
    const waiting = (now: number, inMin = 0) => ({
      at: NOW,
      conditions: [
        { rule: "p2_topup", shot: true, to: null, op: "<", value: 69, now, in_min: inMin },
      ],
    });
    const benchD = (now: number, next: unknown, inMin = 0) =>
      lane("Bench D", {
        target: 70,
        zone: { name: "Bench D", phase: "P2", waiting: waiting(now, inMin) },
        next,
        projection: { points: [], shots: [] },
      });
    expect(rows([benchD(68.1, { at: NOW, basis: "due" }, 1)])[0]).toEqual([
      "17:53",
      "Bench D",
      "A shot (VWC 68.1% is under its 69% trigger)",
    ]);
    // Above the controller's trigger, the dashboard's estimate is timed to it, not the setting.
    const fit = { rate: 2, from: { time: NOW, value: 72 }, at: NOW };
    expect(rows([benchD(72, { at: at(11.5), basis: "dry-down", fit })])[0]).toEqual([
      "19:22",
      "Bench D",
      "A shot once it dries to 69% (estimate)",
    ]);
    // Under the setting but not under the controller's trigger: no shot now.
    expect(rows([benchD(69.5, { at: NOW, basis: "due" })]).map((row) => row[2])).toEqual([
      "Lights off",
    ]);
  });
  it("says a one-valve room's shots once, for all its zones", () => {
    // One valve waters every zone at once, so the first zone's lane is the room's.
    const other = lane("Bench B", {
      projection: {
        points: [],
        shots: [13.1, 15.2].map((hour) => ({
          time: at(hour),
          phase: "P2",
          size: 4,
          emergency: false,
        })),
      },
    });
    const zones = (shared: boolean) =>
      comingUp([lane("Bench A"), other], DAY, NOW, shared).filter((item) => item.who !== "Room");
    expect(zones(false).some((item) => item.who === "Bench B")).toBe(true); // each zone its own
    expect(zones(true).map((item) => [item.time, item.who, item.text])).toEqual(
      comingUp([lane("Bench A")], DAY, NOW)
        .filter((item) => item.who !== "Room")
        .map((item) => [item.time, "All zones", item.text]),
    );
  });
  it("takes a one-valve room's shots from a zone whose probe is in its reading", () => {
    // A grow, 17 Dec 2026: its first zone's probe stuck at 100% left the room watered on the other
    // zone's reading, and Coming up, which took the first zone's lane for the room's, said only
    // Lights off.
    const day = { bands: [], shots: [], blocks: [] };
    const out = lane("Bench 1", {
      ...day,
      zone: { name: "Bench 1", vwc: { value: null } },
      next: { at: null, basis: "no-reading" },
      projection: null,
    });
    const lanes = [out, lane("Bench 2", day)];
    expect(comingUp(lanes, DAY, NOW, true).map((item) => [item.time, item.who, item.text])).toEqual(
      comingUp([lane("Bench 2")], DAY, NOW).map((item) => [
        item.time,
        item.who === "Room" ? "Room" : "All zones",
        item.text,
      ]),
    );
    // Every zone's row draws the shots ahead, as one shot waters them all.
    const ahead = (rows: Lane[]) =>
      rows.map((row) => zoneDay(row, rows, DAY, NOW, true).ahead.length);
    expect(ahead(lanes)).toEqual([4, 4]);
    // With its probe in the room's reading, the first zone's lane is still the room's.
    const first = lane("Bench 1", { ...day, projection: { points: [], shots: [] } });
    expect(ahead([first, lane("Bench 2", day)])).toEqual([0, 0]);
  });
  it("expects no shot from a zone that is stopped or held", () => {
    // Held, the controller still says what it waits for (here a P2 top-up under its trigger).
    const waiting = {
      at: NOW,
      conditions: [{ rule: "p2_topup", shot: true, to: null, op: "<", value: 69, now: 68 }],
    };
    for (const quiet of [
      lane("Bench A", { stopped: "the room is Watching only" }),
      lane("Bench A", { next: { at: null, basis: "held" } }),
      lane("Bench D", {
        zone: { name: "Bench D", phase: "P2", waiting },
        next: { at: null, basis: "held" },
      }),
    ])
      expect(rows([quiet]).map((row) => row[2])).toEqual([
        "Into P3, the overnight dryback (predicted)",
        "Lights off",
      ]);
  });
  it("says once what the zones do together, and numbers the ramp-up", () => {
    const ramp = {
      phase: "P1",
      p1Shots: 2,
      next: { at: at(10.9), basis: "p1-interval" },
      projection: {
        points: [{ time: NOW, value: 60, phase: "P1" }],
        shots: [10.9, 11.15, 11.4].map((hour) => ({
          time: at(hour),
          phase: "P1",
          size: 2,
          emergency: false,
        })),
      },
    };
    expect(rows([lane("Zone 1", ramp), lane("Zone 2", ramp)]).slice(0, 4)).toEqual([
      ["17:54", "Zone 1", "Ramp-up shot 3"],
      ["17:54", "Zone 2", "Ramp-up shot 3"],
      ["18:09", "All zones", "Ramp-up shot 4 (predicted)"],
      ["18:24", "All zones", "Ramp-up shot 5 (predicted)"],
    ]);
  });
  it("names every zone of a shot they take together, so each zone's own next one is found", () => {
    const later = lane("Zone 3", { projection: { points: [], shots: [] } });
    const joined = comingUp([lane("Zone 1"), lane("Zone 2"), later], DAY, NOW);
    expect(joined[0]).toMatchObject({ who: "Zone 1, Zone 2", zones: ["Zone 1", "Zone 2"] });
    expect(joined.at(-1)).toMatchObject({ who: "Room", zones: [] });
  });
  it("promises P0's first ramp-up shot only for a zone under its peak", () => {
    // decide() fires no ramp shot in a P1 that starts at its peak (P0 timed out on a wet zone).
    const p0 = lane("Bench A", {
      phase: "P0",
      next: { at: at(11.5), basis: "p0-wait" },
      projection: { points: [], shots: [] },
    });
    expect(rows([p0])[0]).toEqual([
      "18:30",
      "Bench A",
      "First ramp-up shot, at the latest, unless moisture is still at the peak target",
    ]);
  });
  it("names an overnight shot as the hold or a rescue", () => {
    const night = lane("Bench A", {
      phase: "P3",
      next: { at: null, basis: "night" },
      projection: {
        points: [{ time: NOW, value: 70, phase: "P3" }],
        shots: [
          { time: at(20), phase: "P3", size: 3, emergency: false },
          { time: at(22), phase: "P3", size: 3, emergency: true },
        ],
      },
    });
    expect(rows([night]).map((row) => row[2])).toEqual([
      "Lights off",
      "Dryback hold shot (predicted)",
      "Rescue shot (predicted)",
    ]);
  });
  it("names a dryback hold shot by day on one valve, after the trigger", () => {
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
      in_min: 5,
      ...extra,
    });
    const day = (topupNow: number, extra: Record<string, unknown> = {}) =>
      lane("Bench A", {
        zone: {
          name: "Bench A",
          phase: "P2",
          waiting: {
            at: NOW,
            conditions: [
              vwc("p2_topup", 55.2, topupNow),
              vwc("p2_hold", 68, 67.5, { zone: 1, zone_name: "Bench 1", ...extra }),
            ],
            ecSizing: null,
            peak: null,
          },
        },
      });
    expect(rows([day(66)])[0]).toEqual([
      "17:57",
      "Bench A",
      "Dryback hold shot (VWC 67.5% is under the dryback's 68%)",
    ]);
    // Under the trigger, the maintenance shot comes first, as decide() takes it.
    expect(rows([day(55)])[0][2]).toBe("A shot (VWC 55% is under its 55.2% trigger)");
    // Waiting for its probe, the hold has no time to give.
    expect(rows([day(66, { unshown: true })])[0][2]).not.toContain("Dryback hold shot (VWC");
  });
  it("promises no hold shot while the controller says the last one hasn't shown", () => {
    // A grow, 9 Dec 2026: the next hold shot waits for one zone's probe to show the last, however
    // long that takes, so neither the controller's hold nor the projection's can be given a time.
    // A rescue can.
    const vwc = (rule: string, value: number, extra: Record<string, unknown> = {}) => ({
      rule,
      shot: true,
      to: null,
      metric: "vwc",
      op: "<",
      value,
      now: 50,
      in_min: 0,
      ...extra,
    });
    const night = (rescue: number) =>
      lane("Bench A", {
        phase: "P3",
        zone: {
          name: "Bench A",
          phase: "P3",
          waiting: {
            at: NOW,
            conditions: [
              vwc("p3_emergency", rescue),
              vwc("p3_hold", 55, { unshown: true, unshown_at: "2026-10-19T15:00:00" }),
            ],
            ecSizing: null,
            peak: null,
          },
        },
        next: { at: null, basis: "night" },
        projection: {
          points: [{ time: NOW, value: 50, phase: "P3" }],
          shots: [
            { time: at(20), phase: "P3", size: 3, emergency: false },
            { time: at(22), phase: "P3", size: 3, emergency: true },
          ],
        },
      });
    expect(rows([night(40)]).map((row) => row[2])).toEqual([
      "Lights off",
      "Rescue shot (predicted)",
    ]);
    // Under the rescue level, the rescue never waits for it.
    expect(rows([night(52)])[0]).toEqual([
      "17:52",
      "Bench A",
      "Rescue shot (VWC 50% is under its 52% rescue level)",
    ]);
  });
  it("gives a hold shot waiting for its probe the time its wait ends, from a controller that ends it", () => {
    // Since 1.12.1 the wait lasts 2 hours at most, and the controller says when it ends.
    const night = lane("Bench A", {
      phase: "P3",
      zone: {
        name: "Bench A",
        phase: "P3",
        waiting: {
          at: NOW,
          conditions: [
            {
              rule: "p3_emergency",
              shot: true,
              to: null,
              metric: "vwc",
              op: "<",
              value: 40,
              now: 50,
              in_min: 0,
            },
            {
              rule: "p3_hold",
              shot: true,
              to: null,
              metric: "vwc",
              op: "<",
              value: 55,
              now: 50,
              in_min: 0,
              unshown: true,
              unshown_at: new Date(NOW - 60 * 60_000).toISOString(),
              unshown_until: new Date(at(11.5)).toISOString(),
            },
          ],
          ecSizing: null,
          peak: null,
        },
      },
      next: { at: null, basis: "night" },
      projection: {
        points: [{ time: NOW, value: 50, phase: "P3" }],
        shots: [
          { time: at(11.2), phase: "P3", size: 3, emergency: false },
          { time: at(12), phase: "P3", size: 3, emergency: false },
          { time: at(13), phase: "P3", size: 3, emergency: false },
        ],
      },
    });
    // The controller's hold at 18:30, when the wait ends. The projection's 18:12 is before it and goes,
    // its 19:00 is the one the controller's stands for, and its 20:00 stays.
    expect(rows([night]).slice(0, 2)).toEqual([
      ["18:30", "Bench A", "Dryback hold shot (VWC 50% is under the dryback's 55%)"],
      ["20:00", "Bench A", "Dryback hold shot (predicted)"],
    ]);
  });
});
