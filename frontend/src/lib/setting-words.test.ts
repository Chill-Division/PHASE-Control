import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildRoom, discoverRooms, ROOM_PARAMETERS, ZONE_PARAMETERS } from "./model";
import { createDemo } from "./demo";
import { parameterHelp, parameterLabels } from "./grow-plan";
import {
  CONTROLLER_RANGE,
  DETAIL_HEADINGS,
  ENGINE_NAME,
  GROUP_HELP,
  PHASE_GROUPS,
  SCALE_WORDS,
  limitsText,
  scaleTitle,
  settingWords,
} from "./setting-words";

/** Every parameter the Irrigation plan can show (model.ts `setting()` accepts exactly these). */
const shown = [
  ...new Set([...ZONE_PARAMETERS, ...ROOM_PARAMETERS]),
  ...["veg", "gen"].flatMap((mode) => [0, 1, 2].map((phase) => `ec_target_${mode}_p${phase}`)),
];

describe("setting words", () => {
  it("marks every percentage setting absolute or relative, and nothing else", () => {
    // The integration's own list: every number entity whose unit is a percentage.
    const source = readFileSync(
      new URL("../../../custom_components/crop_steering/number.py", import.meta.url),
      "utf8",
    );
    const percent = [
      ...source.matchAll(/key="(\w+)",[^)]*?native_unit_of_measurement=PERCENTAGE/g),
    ].map((m) => m[1]);
    expect(percent).toHaveLength(12);
    const relativeTo: Record<string, string> = {
      vegetative_dryback_target: "the day’s peak",
      generative_dryback_target: "the day’s peak",
      p0_dryback_drop_percent: "its highest reading since lights-on",
      p1_initial_shot_size: "each plant’s substrate",
      p1_shot_size_increment: "each plant’s substrate",
      p1_additional_runoff: "each plant’s substrate",
      p2_shot_size: "each plant’s substrate",
      p3_emergency_shot_size: "each plant’s substrate",
    };
    for (const param of percent) {
      const words = settingWords(param);
      if (relativeTo[param])
        expect(words, param).toMatchObject({ scale: "relative", scaleOf: relativeTo[param] });
      // A moisture level: what the probe reads.
      else expect(words?.scale, param).toBe("absolute");
    }
    // The Schedule's one dryback target, both modes in one.
    expect(settingWords("dryback_target")).toMatchObject({ scale: "relative" });
    for (const param of shown.filter((key) => !percent.includes(key)))
      expect(settingWords(param)?.scale, param).toBeUndefined();
  });
  it("names every setting the Irrigation plan can show, with a one-line help", () => {
    for (const param of shown) {
      const words = settingWords(param);
      expect(words, param).toBeDefined();
      expect(words!.label, param).not.toBe("");
      expect(words!.short, param).not.toBe("");
      expect(words!.help, param).toMatch(/^[A-Z0-9].*\.$/);
    }
  });
  it("never gives two settings one name; the legacy shot cap is the same setting", () => {
    const names = new Map<string, string>();
    for (const param of shown) {
      const label = settingWords(param)!.label;
      const owner = param === "maximum_shot_duration" ? "max_shot_duration" : param;
      expect(names.get(label) ?? owner, `${label}: ${names.get(label)} and ${param}`).toBe(owner);
      names.set(label, owner);
    }
  });
  it("names the steering modes' targets apart and the Schedule's resolved ones plainly", () => {
    expect(settingWords("vegetative_dryback_target")!.label).toBe("P3 dryback target (vegetative)");
    expect(settingWords("generative_dryback_target")!.label).toBe("P3 dryback target (generative)");
    expect(settingWords("dryback_target")!.label).toBe("P3 dryback target");
    expect(settingWords("ec_target_gen_p2")!.label).toBe("Substrate EC target, P2 (generative)");
    // The short name too, which a setting change in Today's events is said with.
    expect(settingWords("ec_target_veg_p1")!.short).toBe("P1 EC target (Veg)");
    expect(settingWords("generative_dryback_target")!.short).toBe("P3 dryback target (Gen)");
    expect(settingWords("ec_target_p1")!.short).toBe("P1 EC target");
    expect(settingWords("ec_target_p1")!.label).toBe("Substrate EC target, P1");
    expect(settingWords("no_such_setting")).toBeUndefined();
  });
  it("gives the Schedule the Irrigation plan's words", () => {
    for (const [key, label] of Object.entries(parameterLabels))
      expect(label, key).toBe(settingWords(key)!.label);
    for (const [key, help] of Object.entries(parameterHelp))
      expect(help, key).toBe(settingWords(key)!.help);
  });
  it("explains every irrigation setting: what it is and when it acts", () => {
    const irrigation = shown.filter((param) =>
      /^(p[0-3]_|ec_target_|vegetative_|generative_)|^field_capacity$/.test(param),
    );
    expect(irrigation.length).toBeGreaterThan(15);
    for (const param of irrigation) {
      const detail = settingWords(param)!.detail;
      expect(detail?.what, param).toMatch(/\.$/);
      expect(detail?.when, param).toMatch(/\.$/);
    }
    // The schedule's resolved keys explain the same way.
    expect(settingWords("dryback_target")!.detail).toBe(
      settingWords("vegetative_dryback_target")!.detail,
    );
    // The daily water limit and the watchdog say what they count and when they act too.
    for (const param of ["max_daily_volume", "watchdog_hours"]) {
      expect(settingWords(param)!.detail?.what, param).toMatch(/\.$/);
      expect(settingWords(param)!.detail?.when, param).toMatch(/\.$/);
    }
    expect(settingWords("max_daily_volume")!.help).toMatch(
      /all of its plants together, not per plant/,
    );
  });
  it("cites the handbook's printed page for every Athena line, and shows every part", () => {
    const shownParts = new Set(DETAIL_HEADINGS.map(([key]) => key));
    for (const param of [...shown, "dryback_target", "ec_target_p1"]) {
      const detail = settingWords(param)!.detail;
      if (!detail) continue;
      for (const key of Object.keys(detail)) expect(shownParts.has(key as never), key).toBe(true);
      if (detail.athena) expect(detail.athena, param).toMatch(/\(p\. (3[3-9]|4[01])\)/);
    }
  });
  it("files the dryback targets under P3 and full saturation under Substrate", () => {
    const states = createDemo(Date.UTC(2026, 8, 25, 12));
    const room = buildRoom(states, discoverRooms(states)[0]);
    const group = (suffix: string) =>
      room.settings.find((s) => s.entityId.endsWith(`zone_1_${suffix}`))?.group;
    expect(group("vegetative_dryback_target")).toBe(PHASE_GROUPS[3]);
    expect(group("p3_emergency_vwc_threshold")).toBe(PHASE_GROUPS[3]);
    expect(group("p0_maximum_wait_time")).toBe(PHASE_GROUPS[0]);
    expect(group("field_capacity")).toBe("Substrate");
    expect(room.settings.find((s) => s.entityId.endsWith("zone_1_p2_vwc_threshold"))).toMatchObject(
      {
        label: "Maintenance shot when below",
        description: settingWords("p2_vwc_threshold")!.help,
      },
    );
    for (const name of [...PHASE_GROUPS, "Substrate", "Safety", "Pump and valves"])
      expect(GROUP_HELP[name]).toBeTruthy();
  });
  it("keeps the pump's prime and the main line's lead together, room-wide", () => {
    const states = createDemo(Date.UTC(2026, 8, 25, 12));
    const room = buildRoom(states, discoverRooms(states)[0]);
    for (const key of ["pump_prime_time", "main_line_lead_time"]) {
      const setting = room.settings.find((s) => s.entityId === `number.crop_steering_${key}`);
      expect(setting, key).toMatchObject({ group: "Pump and valves", unit: "s" });
    }
  });
  it("keeps the controller's ranges equal to the engine's own", () => {
    const core = readFileSync(
      new URL("../../../crop-steering-engine/src/crop_steering_engine/core.py", import.meta.url),
      "utf8",
    );
    const block = core.match(/_PARAM_BOUNDS = \{([\s\S]*?)\n\}/)![1];
    const bounds = Object.fromEntries(
      [...block.matchAll(/"(\w+)": \(([\d.]+), ([\d.]+)\)/g)].map((m) => [m[1], [+m[2], +m[3]]]),
    );
    expect(Object.keys(bounds).length).toBeGreaterThan(20);
    expect(CONTROLLER_RANGE).toEqual(bounds);
    for (const [param, name] of Object.entries(ENGINE_NAME))
      expect(CONTROLLER_RANGE[name], param).toBeDefined();
  });
  it("says where the controller uses less than the box takes", () => {
    const field = (min: number, max: number, step: number, unit: string) => ({
      min,
      max,
      step,
      unit,
    });
    expect(limitsText("p0_maximum_wait_time", field(1, 900, 15, "min"))).toBe(
      "1-900 min · step 15. The controller uses 5-600 min.",
    );
    expect(limitsText("max_daily_volume", field(0, 5000, 0.5, "L"))).toBe(
      "0-5000 L · step 0.5. The controller uses at most 2000 L.",
    );
    expect(limitsText("maximum_ec", field(1, 20, 0.1, "mS/cm"))).toBe(
      "1-20 mS/cm · step 0.1. The controller uses at least 3 mS/cm.",
    );
    expect(limitsText("ec_target_gen_p1", field(0.5, 25, 0.1, "mS/cm"))).toMatch(
      /uses at most 20 mS\/cm\.$/,
    );
    expect(limitsText("vegetative_dryback_target", field(5, 90, 1, "% below peak"))).toMatch(
      /uses at most 80 % below peak\.$/,
    );
    // The same range, or a setting the engine does not bound: what the box takes, alone.
    expect(limitsText("p1_target_vwc", field(20, 100, 1, "%"))).toBe("20-100 % · step 1");
    expect(limitsText("lights_on_hour", field(0, 23, 1, "hour"))).toBe("0-23 hour · step 1");
  });
  it("writes every setting's words without semicolons, dashes or wins", () => {
    const texts: string[] = [
      ...Object.values(GROUP_HELP),
      ...Object.values(SCALE_WORDS).flatMap((words) => [words.name, words.legend]),
      scaleTitle("absolute"),
      scaleTitle("relative", "each plant’s substrate"),
    ];
    for (const param of [...shown, "dryback_target", "ec_target_p1"]) {
      const words = settingWords(param)!;
      texts.push(words.label, words.short, words.help, ...Object.values(words.detail ?? {}));
    }
    for (const text of texts) expect(text).not.toMatch(/[;—–]|\bwins?\b/);
  });
});
