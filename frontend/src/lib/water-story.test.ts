import { describe, expect, it } from "vitest";
import type { WeekTotal } from "./water-use";
import { waterTitle } from "./water-story";

const TODAY = "2026-12-31";
/** Weeks of the given litres from 17 December; the last one runs to today. */
const weeks = (...litres: (number | null)[]): WeekTotal[] =>
  litres.map((value, index) => {
    const from = 17 + index * 7;
    const running = index === 2;
    return {
      week: index + 1,
      first: `2026-12-${from}`,
      last: running ? TODAY : `2026-12-${from + 6}`,
      litres: value ?? 0,
      days: running ? 1 : 7,
      missing: value === null ? (running ? 1 : 7) : 0,
    };
  });

describe("what the weeks of water say", () => {
  it("compares the last full week with the one before, never the week still running", () => {
    expect(waterTitle([weeks(100, 140, 5), weeks(100, 130, 5)], TODAY)).toBe(
      "The room drank 35% more in week 2",
    );
    expect(waterTitle([weeks(200, 150, 5)], TODAY)).toBe("The room drank 25% less in week 2");
    expect(waterTitle([weeks(200, 203, 5)], TODAY)).toBe(
      "Week 2 took about the same water as week 1",
    );
  });
  it("leaves a zone out of the comparison when one of its weeks was not recorded", () => {
    expect(waterTitle([weeks(100, 120, 5), weeks(null, 500, 5)], TODAY)).toBe(
      "The room drank 20% more in week 2",
    );
  });
  it("says a first week on its own", () => {
    expect(waterTitle([weeks(null, 1200, 5)], TODAY)).toMatch(/^Week 2 took 1.?200 L$/);
    expect(waterTitle([[]], TODAY)).toBe("The first grow week so far");
  });
});
