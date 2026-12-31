import { describe, expect, it } from "vitest";
import {
  bandTitle,
  countWord,
  everyZone,
  heldText,
  heldZones,
  justWatered,
  listOf,
  nextWords,
  noLevelWords,
  nothingToSay,
  opening,
  runningShot,
  zonesHeading,
  type HeadingZone,
} from "./overview-words";

const NAMES = ["Bench 1", "Bench 2", "Bench 3"];

describe("words for a room's zones", () => {
  it("counts in words up to nine, and lists names as a sentence does", () => {
    expect([1, 3, 9, 10].map(countWord)).toEqual(["One", "Three", "Nine", "10"]);
    expect([[], ["A"], ["A", "B"], ["A", "B", "C"]].map((names) => listOf(names))).toEqual([
      "",
      "A",
      "A and B",
      "A, B and C",
    ]);
    expect([1, 2, 3].map((count) => everyZone(NAMES.slice(0, count)))).toEqual([
      "Bench 1 is",
      "Both zones are",
      "All three zones are",
    ]);
  });
});

describe("what comes next", () => {
  const clock = (time: number) => `${time}:00`;
  const words = (items: Parameters<typeof nextWords>[0]) =>
    nextWords(items, NAMES, clock, (value) => String(value));
  const shot = (zones: string[], extra = {}) => ({
    who: zones.length === NAMES.length ? "All zones" : zones.join(", "),
    zones,
    time: 5,
    shot: true,
    estimate: true,
    ...extra,
  });
  it("names the zone, when, and the level it is waiting to dry to", () => {
    expect(words([shot(["Bench 2"], { level: 56.5 })])).toBe(
      "Next is Bench 2 at about 5:00, when it dries to 56.5%.",
    );
    expect(words([shot(["Bench 2"], { estimate: false })])).toBe("Next is Bench 2 at 5:00.");
  });
  it("says zones that come together as a sentence would", () => {
    expect(words([shot(["Bench 1", "Bench 3"])])).toBe(
      "Next are Bench 1 and Bench 3, at about 5:00.",
    );
    expect(words([shot(NAMES)])).toBe("The next shot, for every zone, is at about 5:00.");
  });
  it("says who is due one now, first", () => {
    const later = shot(["Bench 1"]);
    expect(words([shot(["Bench 2"], { due: true }), later])).toBe("Bench 2 is due a shot now.");
    expect(words([shot(["Bench 2"], { due: true }), shot(["Bench 3"], { due: true }), later])).toBe(
      "Bench 2 and Bench 3 are due a shot now.",
    );
    expect(words(NAMES.map((name) => shot([name], { due: true })))).toBe(
      "All three zones are due a shot now.",
    );
  });
  it("says nothing of a phase change or the lights", () => {
    expect(words([{ who: "Room", zones: [], time: 9 }])).toBe("");
  });
});

describe("the band's headline", () => {
  const title = (
    tone: Parameters<typeof bandTitle>[1]["tone"],
    options: {
      text?: string;
      mode?: Parameters<typeof bandTitle>[2];
      watering?: string[];
      phases?: (string | null)[];
      just?: string[];
      wait?: string;
    } = {},
  ) =>
    bandTitle(
      "Room A",
      { tone, text: options.text ?? "Holding" },
      options.mode ?? "steering",
      options.watering ?? [],
      options.phases ?? ["P2", "P2", "P2"],
      3,
      options.just,
      options.wait,
    );
  it("says which zones a shot is going into, or has just gone into", () => {
    expect(title("watering", { watering: ["Bench 1"] })).toBe("Room A is watering Bench 1");
    expect(title("watering", { watering: NAMES })).toBe("Room A is watering every zone");
    expect(title("watering", { just: ["Bench 3"] })).toBe("Room A has just watered Bench 3");
    expect(title("watering")).toBe("Room A is watering");
  });
  it("says what a room between shots is doing, where every zone is in the same phase", () => {
    const phases = (all: string) => ({ phases: [all, all, all] });
    expect(title("holding", phases("P0"))).toBe("Room A is in its morning dryback");
    expect(title("holding", phases("P1"))).toBe("Room A is ramping up");
    expect(title("holding", phases("P3"))).toBe("Room A is drying back overnight");
    expect(title("holding", { phases: ["P1", "P2", null] })).toBe("Room A is between shots");
  });
  it("tells a hold from a room that isn't being watered on purpose", () => {
    expect(title("stopped", { text: "Holding for a fault" })).toBe("Room A is on hold");
    expect(title("stopped", { mode: "watching" })).toBe("Room A isn’t being watered");
    expect(title("stale")).toBe("Room A isn’t reporting");
    expect(title("off", { mode: "off" })).toBe("Room A is switched off");
  });
  it("says a refill the whole room waits for", () => {
    const wait = (why: string) => title("holding", { wait: why });
    expect(wait("refilling its reservoir (dosing)")).toBe("Room A is refilling its reservoir");
    expect(wait("waiting for Room B's reservoir refill (mixing)")).toBe(
      "Room A is waiting for a refill",
    );
    expect(wait("waiting for its settings to load")).toBe("Room A is waiting");
  });
  it("leaves out only the line that says all is well", () => {
    expect(nothingToSay("All zones in band.")).toBe(true);
    expect(nothingToSay("Z2 P2 BLOCK high EC 8.7")).toBe(false);
  });
});

it("reads the zones the last pass watered from the controller's own line", () => {
  const name = (id: number) => NAMES[id - 1];
  expect(justWatered("Z1 P2 top-up 2.5% · Z3 P2 top-up 2.5% · Z1 P2 again", name)).toEqual([
    "Bench 1",
    "Bench 3",
  ]);
  expect(justWatered("Holding, all zones in band", name)).toEqual([]);
});

describe("zones the controller holds", () => {
  const held = (detail: string) => heldZones(detail, (id) => NAMES[id - 1]);
  const text = (detail: string, zones = 3) => heldText(held(detail), zones);
  it("are said once for each reason", () => {
    const refill = "refilling its reservoir (dosing)";
    expect(held(`Z1 P2 ${refill} · Z2 P2 ${refill} · Z3 P1 ${refill}`)).toEqual([
      { names: NAMES, why: refill },
    ]);
    expect(text(`Z1 P2 ${refill} · Z2 P2 ${refill} · Z3 P1 ${refill}`)).toBe(
      "Dosing. Watering carries on by itself once it’s mixed.",
    );
    expect(text("Z2 P1 BLOCK high EC 8.7, slab saturated")).toBe(
      "Bench 2 is on hold, high EC 8.7, slab saturated.",
    );
    expect(text("Z1 P2 hardware fault (CS-301) · Z2 P2 hardware fault (CS-301)", 2)).toBe(
      "Hardware fault (CS-301).",
    );
  });
  it("are none where the controller's line says something else", () => {
    expect(held("Holding, all zones in band")).toEqual([]);
    expect(held("Z9 P2 zone disabled")).toEqual([]);
  });
});

it("opens a longer message with a sentence or two of it", () => {
  const leak =
    "Leak suspected. Two shots in a row took far more from the reservoir than usual. Fix the leak, then switch watering off and back on.";
  expect(opening(leak)).toBe(
    "Leak suspected. Two shots in a row took far more from the reservoir than usual.",
  );
  expect(opening("Nothing growing, so no irrigation and no alerts")).toBe(
    "Nothing growing, so no irrigation and no alerts",
  );
});

describe("the shot running now", () => {
  const settings = {
    substrate_volume: 6,
    plant_count: 36,
    drippers_per_plant: 1,
    dripper_flow_rate: 4,
    max_shot_duration: 240,
    p1_initial_shot_size: 1.5,
    p1_shot_size_increment: 0.25,
    p2_shot_size: 2.5,
    p3_emergency_shot_size: 1.5,
  } as Parameters<typeof runningShot>[2];
  it("is its phase's size, the ramp's growing with each shot, for as long as it takes to give", () => {
    expect(runningShot("P2", 0, settings, null)).toEqual({ percent: 2.5, seconds: 135 });
    expect(runningShot("P1", 3, settings, null)).toEqual({ percent: 2, seconds: 108 });
    expect(runningShot("P3", 0, settings, null).percent).toBe(1.5);
  });
  it("is no longer than the longest shot, and unknown without its size", () => {
    expect(runningShot("P2", 0, { ...settings, max_shot_duration: 60 }, null).seconds).toBe(60);
    expect(runningShot("P0", 0, settings, null)).toEqual({ percent: null, seconds: null });
  });
});

describe("the heading over the zones", () => {
  const zones = (...each: Partial<HeadingZone>[]) =>
    each.map((zone, index) => ({
      name: NAMES[index],
      phase: "P2",
      vwc: 57,
      peak: 58,
      trigger: 55.5,
      ...zone,
    }));
  const heading = (...each: Partial<HeadingZone>[]) => zonesHeading(zones(...each), false, String);
  it("says the levels they hold between, once where they are all the same", () => {
    expect(heading({}, {})).toBe("Both zones are holding between 55.5% and 58%");
    expect(heading({}, { peak: 60, trigger: 57 })).toBe(
      "Both zones are holding between their trigger and peak",
    );
  });
  it("names a zone under its trigger, or without a reading, first", () => {
    expect(heading({}, { vwc: 55 }, {})).toBe("Bench 2 is under its trigger");
    expect(heading({ vwc: 54 }, { vwc: 55 })).toBe("Both zones are under their trigger");
    expect(heading({}, { vwc: null }, { vwc: 50 })).toBe("Bench 2 has no moisture reading");
  });
  it("says the phase they are all in", () => {
    expect(heading({ phase: "P1" }, { phase: "P1" })).toBe("Both zones are ramping up to 58%");
    expect(heading({ phase: "P3" })).toBe("Bench 1 is drying back overnight");
    expect(heading({ phase: "P1" }, {})).toBe("Each zone’s day");
  });
  it("only names the probes in a room that is watered by hand", () => {
    expect(zonesHeading(zones({}), true, String)).toBe("What the probes read");
    expect(zonesHeading([], false, String)).toBe("Zones");
  });
});

describe("the reservoir's number without a level", () => {
  // A room with a pump and nothing else showed a dash and "Not mapped.", without a word of what.
  it("says what is missing", () => {
    expect(noLevelWords("Not mapped")).toBe("the reservoir’s level isn’t mapped");
    expect(noLevelWords("Not set up")).toBe("the reservoir’s level isn’t set up");
    expect(noLevelWords("Unavailable")).toBe("the reservoir’s level isn’t reading");
    expect(noLevelWords(null)).toBe("the reservoir’s level isn’t reading");
  });
});
