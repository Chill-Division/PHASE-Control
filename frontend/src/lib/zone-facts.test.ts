import { describe, expect, it } from "vitest";
import type { Lane } from "../components/day-timeline";
import type { GrowDay } from "./day-timeline";
import type { Zone } from "./types";
import { ecTitle, moistureTitle, rateWords, shotsTitle, zoneTitle } from "./zone-facts";

const H = 3_600_000;
const START = new Date(2026, 8, 23, 10).getTime();
const DAY: GrowDay = { start: START, lightsOff: START + 12 * H, end: START + 24 * H };
const clock = (hour: number) =>
  new Date(START + hour * H).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const zone = (extra: Record<string, unknown> = {}) =>
  ({
    name: "Bench 1",
    enabled: true,
    override: false,
    phase: "P2",
    vwc: { value: 57 },
    ec: { value: 2.8 },
    ecTarget: { value: 3 },
    ...extra,
  }) as unknown as Zone;
const lane = (extra: Partial<Record<keyof Lane, unknown>> = {}) =>
  ({
    zone: zone(),
    phase: "P2",
    shots: [],
    points: [],
    triggerTarget: 55.5,
    ...extra,
  }) as unknown as Lane;
const shot = (open = false) => ({ start: START, end: START + 60_000, open, phase: "P2" });

describe("a zone's own page", () => {
  it("is headed with what the zone is doing now", () => {
    expect(zoneTitle(zone(), lane({ shots: [shot(true)] }))).toBe("Bench 1 is being watered");
    expect(zoneTitle(zone(), lane({ shots: [shot(true)] }), true)).toBe("Bench 1’s valve is open");
    expect(zoneTitle(zone(), lane({ shots: [shot()] }))).toBe("Bench 1 is holding at 57%");
    expect(zoneTitle(zone({ vwc: { value: 55 } }), lane())).toBe(
      "Bench 1 is at 55%, under its trigger",
    );
    expect(zoneTitle(zone(), lane({ phase: "P1" }))).toBe("Bench 1 is ramping up, at 57%");
    expect(zoneTitle(zone({ vwc: { value: null } }), lane())).toBe(
      "Bench 1 has no moisture reading",
    );
  });
  it("says a pause before anything else", () => {
    const watered = lane({ shots: [shot(true)] });
    expect(zoneTitle(zone({ enabled: false }), watered)).toBe("Bench 1 is paused");
    expect(zoneTitle(zone({ override: true }), watered)).toBe("Bench 1 is paused by hand");
  });
  it("says how fast it dries, in points an hour", () => {
    const words = (rate: number | null) => rateWords({ rate } as Parameters<typeof rateWords>[0]);
    expect(words(2.14)).toBe("It’s drying 2.1 points an hour.");
    expect(words(1)).toBe("It’s drying 1 point an hour.");
    expect(words(-0.4)).toBe("It’s rising 0.4 points an hour.");
    expect(words(0.02)).toBe("It’s holding steady.");
    expect(words(null)).toBe("");
  });

  const points = (...read: [number, number][]) =>
    read.map(([hour, value]) => ({ time: START + hour * H, hour, value }));
  const today = points([0, 49], [3.5, 58], [4.7, 55.5], [4.8, 58.2], [6, 57]);
  it("says where it peaked, and when against yesterday", () => {
    expect(moistureTitle(lane({ points: today }), DAY)).toBe(`It peaked at 58% at ${clock(3.5)}`);
    const against = (hour: number) =>
      moistureTitle(
        lane({ points: today, yesterday: { points: points([0, 49], [hour, 58], [9, 56]) } }),
        DAY,
      );
    expect(against(3.5)).toBe(`It peaked at 58% at ${clock(3.5)}, the same time as yesterday`);
    expect(against(3)).toBe(`It peaked at 58% at ${clock(3.5)}, 30 minutes later than yesterday`);
    expect(against(4.75)).toBe(
      `It peaked at 58% at ${clock(3.5)}, 1 h 15 min earlier than yesterday`,
    );
    // Hours apart, yesterday's high was not its ramp's.
    expect(against(8)).toBe(`It peaked at 58% at ${clock(3.5)}`);
  });
  it("says only how far the ramp has got while it is on it", () => {
    expect(moistureTitle(lane({ phase: "P1", points: today.slice(0, 2) }), DAY)).toBe(
      "The ramp has taken it to 58% so far",
    );
    expect(moistureTitle(lane({ phase: "P0", points: today.slice(0, 1) }), DAY)).toBe(
      "It’s been as high as 49% since lights on",
    );
    expect(moistureTitle(lane(), DAY)).toBe("Nothing recorded yet today");
  });
  it("puts EC against its target", () => {
    const title = (ec: number | null, target: number | null = 3) =>
      ecTitle(zone({ ec: { value: ec }, ecTarget: { value: target } }));
    expect(title(2.8)).toBe("EC is 2.8, under its 3 target");
    expect(title(3.1)).toBe("EC is 3.1, right on its 3 target");
    expect(title(4)).toBe("EC is 4, over its 3 target");
    expect(title(2.8, null)).toBe("Root-zone EC is 2.8");
    expect(title(null)).toBe("No EC reading");
  });
  it("counts the shots that have finished, as the controller does", () => {
    const shots = (count: number, open = false) =>
      shotsTitle(
        lane({
          shots: [...Array.from({ length: count }, () => shot()), ...(open ? [shot(true)] : [])],
        }),
        "37.4 L",
        "80 L",
      );
    expect(shots(8, true)).toBe("Eight shots so far, 37.4 L of its 80 L limit");
    expect(shots(1)).toBe("One shot so far, 37.4 L of its 80 L limit");
    expect(shots(0, true)).toBe("The first shot is going in");
    expect(shots(0)).toBe("No shots yet today");
    expect(shotsTitle(lane({ shots: [shot()] }), null, null)).toBe("One shot so far");
  });
});
