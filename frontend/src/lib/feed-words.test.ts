import { describe, expect, it } from "vitest";
import {
  batchTitle,
  doserWords,
  fillWords,
  leakWords,
  levelTitle,
  levelWords,
  reservoirText,
  reservoirTitle,
  type ReservoirState,
} from "./feed-words";
import type { BatchStatus } from "./feed-status";

const now = new Date(2026, 11, 31, 17, 12).getTime();
const idle = { step: "idle", wateringHeld: null, nutrient: null } as unknown as BatchStatus;
const state = (change: Partial<ReservoirState> = {}): ReservoirState => ({
  pct: 29,
  levelSet: true,
  sensor: true,
  minimum: 5,
  remind: null,
  selfRefilling: true,
  stopped: null,
  status: idle,
  left: null,
  estimate: { at: now + 4 * 3_600_000, perDay: 76, reason: null },
  due: false,
  now,
  ...change,
});

describe("what the reservoir says over its page", () => {
  it("says how full it is, and when it refills itself", () => {
    expect(reservoirTitle(state())).toBe("The reservoir is at 29%");
    expect(reservoirText(state())).toMatch(
      /^It’ll refill itself today, around 9:00.*, before its shots take it under its 5% minimum\.$/i,
    );
    expect(reservoirText(state({ due: true }))).toBe(
      "The next shots would take it under its 5% minimum, so it’s about to refill itself.",
    );
  });
  it("asks for a refill by hand where nothing does it by itself", () => {
    const by = state({ selfRefilling: false, remind: 20 });
    expect(reservoirText(by)).toMatch(
      /^At this rate it needs refilling by hand today, around .*, in about 4 hours\. A reminder comes at 20%\.$/,
    );
    expect(reservoirText({ ...by, pct: 4, due: true })).toBe(
      "It needs refilling by hand now. It’s at its 5% minimum.",
    );
    expect(reservoirText({ ...by, minimum: 0, pct: 3, due: true })).toBe(
      "It needs refilling by hand now. The next shots would empty it.",
    );
  });
  it("expects no refill in a room nothing is watered in", () => {
    expect(reservoirText(state({ stopped: "off" }))).toBe(
      "The room is switched off, so nothing draws on it and it won’t refill itself.",
    );
    expect(reservoirText(state({ stopped: "watching", selfRefilling: false, due: true }))).toBe(
      "The room is Watching only, so nothing draws on it.",
    );
  });
  it("says a refill under way, and that watering waits for it", () => {
    const filling = state({
      status: { ...idle, step: "dosing", nutrient: "Bloom" } as BatchStatus,
      left: "40 s left",
    });
    expect(reservoirTitle(filling)).toBe("Refilling now, at 29%");
    expect(reservoirText(filling)).toBe(
      "Dosing Bloom, 40 s left. Watering in this room waits until it’s mixed.",
    );
  });
  it("says watering waits for it, and why nothing refills it", () => {
    const held = state({
      pct: 4,
      selfRefilling: false,
      status: {
        ...idle,
        wateringHeld: { why: "w", cannot: "automatic refills are off." },
      } as BatchStatus,
    });
    expect(reservoirTitle(held)).toBe("The reservoir is down to 4%");
    expect(reservoirText(held)).toBe(
      "Watering waits until it’s refilled, and nothing refills it by itself, because automatic refills are off.",
    );
  });
  it("says what is missing where there is no level", () => {
    expect(reservoirTitle(state({ pct: null, sensor: false, levelSet: false }))).toBe("Reservoir");
    expect(reservoirTitle(state({ pct: null, levelSet: false }))).toBe(
      "The reservoir’s level isn’t set up",
    );
    expect(reservoirTitle(state({ pct: null }))).toBe("The reservoir’s level isn’t reading");
    expect(
      reservoirText(state({ estimate: { at: null, perDay: null, reason: "It needs a day." } })),
    ).toBe("When it next needs refilling isn’t known yet. It needs a day.");
    expect(reservoirText(state({ estimate: { at: Infinity, perDay: 0.6, reason: null } }))).toBe(
      "At this rate it lasts more than 30 days.",
    );
  });
});

describe("its settings in a line each", () => {
  it("says what each one comes to", () => {
    expect(fillWords({ fill_s: 690, batch_l: 150 })).toBe("11 min 30 s adds 150 L");
    expect(levelWords({ full_mm: 125, empty_mm: 850, min_pct: 5 })).toBe(
      "125 mm when full, 850 mm when empty, 5% minimum",
    );
    expect(levelWords({ full_mm: 0, empty_mm: 0, min_pct: 5 })).toBe("Not set up yet");
    expect(leakWords({ leak_factor: 3, leak_hold: true })).toBe(
      "On, and holds watering at the second leaky shot",
    );
    expect(leakWords({ leak_factor: 0, leak_hold: true })).toBe("Off");
    expect(doserWords([600, 600, 600])).toBe("3 dosers, each 600 mL a minute");
    expect(doserWords([600, 450])).toBe("2 dosers, 450 to 600 mL a minute");
    expect(doserWords([])).toBe("None mapped");
  });
  it("names the next batch, and the last day's use", () => {
    expect(batchTitle({ stage: "Flower", batch_l: 150 })).toBe("Next batch, 150 L of Flower feed");
    expect(batchTitle({ stage: null, batch_l: 150 })).toBe("No feed stage is chosen");
    expect(levelTitle(76, 1)).toBe("It used 76% of a tank in the last day");
    expect(levelTitle(176, 2)).toBe("It used 176% of a tank in the last day, over 2 refills");
    expect(levelTitle(null, 0)).toBe("Its level over the last day");
  });
});
