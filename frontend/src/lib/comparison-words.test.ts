import { describe, expect, it } from "vitest";
import { dayTicks, runTitle } from "./comparison-words";

const points = (...values: (number | null)[]) =>
  values.map((value, index) => ({ time: index * 60_000, value }));

describe("what two runs say beside each other", () => {
  it("says how far apart they have run, and which way", () => {
    expect(runTitle("vwc", points(60, null, 62), points(57, 57))).toBe(
      "Moisture has run about 4 points wetter than the previous run",
    );
    expect(runTitle("vwc", points(56), points(57))).toBe(
      "Moisture has run about 1 point drier than the previous run",
    );
    expect(runTitle("ec", points(3.4, 3.6), points(3.2))).toBe(
      "EC has run about 0.3 mS/cm higher than the previous run",
    );
  });
  it("calls a small gap tracking, not a difference", () => {
    expect(runTitle("vwc", points(60.4), points(60))).toBe("Moisture is tracking the previous run");
    expect(runTitle("ec", points(3.04), points(3))).toBe("EC is tracking the previous run");
  });
  it("gives one run's own range, and says when it has no readings", () => {
    expect(runTitle("vwc", points(50.3, 64.2), null)).toBe("Moisture ran between 50.3% and 64.2%");
    expect(runTitle("ec", points(2.7, 4.1), points(null))).toBe("EC ran between 2.7 and 4.1 mS/cm");
    expect(runTitle("ec", points(null), points(3))).toBe("No EC readings for this run");
  });
  it("names as many whole days as fit", () => {
    expect(dayTicks(29, 35.7, 1000)).toEqual([29, 30, 31, 32, 33, 34, 35]);
    expect(dayTicks(29, 35.7, 320)).toEqual([30, 32, 34]);
    expect(dayTicks(0, 83.5, 1000)).toEqual([0, 7, 14, 21, 28, 35, 42, 49, 56, 63, 70, 77]);
    expect(dayTicks(35.2, 35.7, 1000)).toEqual([]);
  });
});
