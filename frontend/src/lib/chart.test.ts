import { describe, expect, it } from "vitest";
import { lightsLabels } from "./chart";

// A day 700 px wide with the lights on for its first half, and the pill at now 100 px wide.
describe("the lights over a day's hours", () => {
  const at = (x: number) => {
    const left = Math.max(0, Math.min(600, x - 50));
    return lightsLabels(350, 700, { left, right: left + 100, at: x });
  };
  it("are at the start of the day and of the night", () => {
    expect(at(200)).toEqual({ on: 0, off: 360 });
    expect(at(600)).toEqual({ on: 0, off: 360 });
  });
  it("are clear of the time, or left out", () => {
    expect(at(5).on).toBeNull(); // just after lights-on, under the pill
    expect(at(110).on).toBeNull(); // its last letters
    expect(at(120).on).toBe(0);
    // Toward lights-off it stands after the pill. Once they are off the shade says it, until the time
    // has moved past.
    expect(at(320).off).toBe(378);
    expect(at(349).off).toBe(407);
    expect(at(351).off).toBeNull();
    expect(at(470).off).toBeNull();
    expect(at(480).off).toBe(360);
  });
  it("need room: a night too short for the words has none", () => {
    expect(lightsLabels(670, 700, { left: 100, right: 200, at: 150 }).off).toBeNull();
  });
});
