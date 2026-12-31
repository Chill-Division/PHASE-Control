import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PlanningCurve } from "../components/planning-curve";
import { describe, expect, it } from "vitest";
import {
  buildPlanningCurve,
  dryRates,
  foldRecorded,
  planningAxis,
  p2Advice,
  projectDay,
  projectFrom,
  smoothRecorded,
} from "./planning-curve";
const parameters = {
  field_capacity: 70,
  dryback_target: 20,
  p1_target_vwc: 68,
  p2_vwc_threshold: 58,
  p2_shot_size: 4,
  p1_initial_shot_size: 6,
  p3_emergency_vwc_threshold: 40,
  ec_target_p0: 3,
  ec_target_p1: 2.8,
  ec_target_p2: 3.5,
  p0_maximum_wait_time: 60,
  p1_time_between_shots: 15,
  p1_maximum_shots: 4,
};
describe("setpoint planning curve", () => {
  it("derives relative dryback target and phase windows from supplied settings", () => {
    const plan = buildPlanningCurve(parameters, 6, 18);
    expect(plan.morningDrybackVwc).toBe(56);
    expect(plan.phases.map((p) => [p.id, p.start, p.end])).toEqual([
      ["P0", 0, 1],
      ["P1", 1, 2],
      ["P2", 2, 12],
      ["P3", 12, 24],
    ]);
    expect(plan.p2Envelope).toEqual([58, 62]);
    expect(plan.vwc.filter((point) => point.phase === "P0").map((point) => point.value)).toEqual([
      56, 56,
    ]);
    expect(plan.vwc.filter((point) => point.phase === "P3").map((point) => point.value)).toEqual([
      58, 56,
    ]);
    expect(plan.notes.join(" ")).toMatch(/Neither timing nor measured moisture is forecast/);
  });
  it("changes supplied VWC, EC and shot targets reactively", () => {
    const plan = buildPlanningCurve(
      { ...parameters, p1_target_vwc: 72, ec_target_p2: 4, p2_shot_size: 7 },
      6,
      18,
    );
    expect(plan.vwc.some((point) => point.value === 72)).toBe(true);
    expect(plan.ec.some((point) => point.phase === "P2" && point.value === 4)).toBe(true);
    expect(plan.p2Envelope).toEqual([58, 65]);
  });
  it("does not invent absent EC targets or water-content measurements", () => {
    const plan = buildPlanningCurve({}, 6, 18);
    expect(plan.vwc).toEqual([]);
    expect(plan.ec).toEqual([]);
    expect(plan.missing).toContain("Peak VWC target");
  });
  it("handles a lights-on window crossing midnight", () => {
    const plan = buildPlanningCurve(parameters, 20, 8);
    expect(plan.photoperiod).toBe(12);
  });
  it("exposes reference assumptions and incompatible daytime targets", () => {
    const { field_capacity, ...rest } = parameters;
    const plan = buildPlanningCurve({ ...rest, p2_vwc_threshold: 75 }, 6, 18);
    expect(plan.morningDrybackVwc).toBeCloseTo(54.4);
    expect(plan.notes.join(" ")).toMatch(/peak VWC target.*reference/);
    expect(plan.warnings.join(" ")).toMatch(/trigger.*above.*target/i);
  });
  it("draws only supplied eligible ramp-up windows before the P3 cutoff", () => {
    const plan = buildPlanningCurve(parameters, 6, 18);
    expect(plan.p1Windows).toEqual([1, 1.25, 1.5, 1.75]);
    expect(
      buildPlanningCurve({ ...parameters, p1_time_between_shots: 30 }, 6, 18).p1Windows,
    ).toEqual([1, 1.5, 2, 2.5]);
    expect(
      buildPlanningCurve({ ...parameters, p0_maximum_wait_time: 660, p1_maximum_shots: 8 }, 6, 18)
        .p1Windows,
    ).toEqual([11, 11.25, 11.5, 11.75]);
    expect(
      buildPlanningCurve({ ...parameters, p1_time_between_shots: 0 }, 6, 18).p1Windows,
    ).toEqual([]);
    expect(buildPlanningCurve({}, 6, 18).p1Windows).toEqual([]);
  });
  it("joins both references at phase boundaries and across the complete day/night cycle", () => {
    const plan = buildPlanningCurve(parameters, 6, 18);
    for (const points of [plan.vwc, plan.ec]) {
      expect(points[0].hour).toBe(0);
      expect(points.at(-1)!.hour).toBe(24);
      expect(points.at(-1)!.value).toBe(points[0].value);
      for (let index = 1; index < points.length; index++) {
        expect(points[index].hour).toBeGreaterThanOrEqual(points[index - 1].hour);
        if (points[index].hour === points[index - 1].hour)
          expect(points[index].value).toBeCloseTo(points[index - 1].value);
      }
      expect(
        points
          .filter((point) => point.hour === 12)
          .every((point) => point.value === (points === plan.vwc ? 58 : 3.5)),
      ).toBe(true);
    }
    expect(plan.ec.at(-1)!.value).toBe(parameters.ec_target_p0);
    expect(plan.notes.join(" ")).toMatch(/no P3 EC setpoint/);
  });
  it("keeps the P3 floor independent and marks a crossed emergency reference", () => {
    const baseline = buildPlanningCurve(parameters, 6, 18);
    const draft = buildPlanningCurve({ ...parameters, p3_emergency_vwc_threshold: 57 }, 6, 18);
    expect(draft.vwc).toEqual(baseline.vwc);
    expect(draft.ec).toEqual(baseline.ec);
    expect(draft.emergencyReferenceActive).toBe(true);
    expect(baseline.emergencyReferenceActive).toBe(false);
    expect(draft.warnings.join(" ")).toMatch(/rescue level.*does not predict or schedule one/);
  });
  it("does not invent a night rise when the relative endpoint exceeds the daytime reference", () => {
    const plan = buildPlanningCurve({ ...parameters, dryback_target: 5 }, 6, 18);
    expect(plan.morningDrybackVwc).toBe(66.5);
    expect(plan.overnightEndVwc).toBe(58);
    expect(
      plan.vwc.filter((point) => point.phase === "P3").every((point) => point.value === 58),
    ).toBe(true);
    expect(plan.warnings.join(" ")).toMatch(/No rehydration is invented/);
  });
  it("keeps lights-off inside an earlier P3 window continuous and handles collapsed phases", () => {
    for (const extra of [
      { p3_last_irrigation: 120 },
      { p0_maximum_wait_time: 720 },
      { p0_maximum_wait_time: 600, p1_maximum_shots: 20 },
    ] as Record<string, number>[]) {
      const plan = buildPlanningCurve({ ...parameters, ...extra }, 20, 8);
      for (const points of [plan.vwc, plan.ec]) {
        expect(points.at(-1)!.hour).toBe(24);
        expect(points.at(-1)!.value).toBe(points[0].value);
        expect(
          points.every(
            (point) => Number.isFinite(point.value) && point.hour >= 0 && point.hour <= 24,
          ),
        ).toBe(true);
        for (let index = 1; index < points.length; index++) {
          expect(points[index].hour).toBeGreaterThanOrEqual(points[index - 1].hour);
          if (points[index].hour === points[index - 1].hour)
            expect(points[index].value).toBeCloseTo(points[index - 1].value);
        }
      }
    }
  });
  it("preserves missing EC gaps instead of connecting across an absent phase target", () => {
    const { ec_target_p1, ...partial } = parameters;
    const plan = buildPlanningCurve(partial, 6, 18);
    expect(plan.ec.some((point) => point.phase === "P1")).toBe(false);
    expect(plan.ec.find((point) => point.phase === "P2")?.breakBefore).toBe(true);
  });
  it("rejects ambiguous equal lights-on and lights-off times", () => {
    expect(buildPlanningCurve(parameters, 6, 6).warnings.join(" ")).toMatch(/must differ/);
  });
});

describe("HA-bounded curve editing", () => {
  it("quantizes against the actual minimum and step and never exceeds max", async () => {
    const { changePlanningValue } = await import("./planning-curve");
    const calls: [string, number][] = [];
    const onChange = (key: string, value: number) => calls.push([key, value]);
    const bounds = { floor: { min: 10.25, max: 60.4, step: 0.5 } };
    changePlanningValue("floor", 38.4, bounds, onChange);
    changePlanningValue("floor", -100, bounds, onChange);
    changePlanningValue("floor", 100, bounds, onChange);
    expect(calls).toEqual([
      ["floor", 38.25],
      ["floor", 10.25],
      ["floor", 60.25],
    ]);
  });
  it("does not emit changes for unmapped fields, invalid bounds or non-finite input", async () => {
    const { changePlanningValue } = await import("./planning-curve");
    let calls = 0;
    const cb = () => {
      calls++;
    };
    changePlanningValue("missing", 40, {}, cb);
    changePlanningValue("floor", NaN, { floor: { min: 10, max: 60, step: 0.5 } }, cb);
    changePlanningValue("floor", 40, { floor: { min: 10, max: 60, step: 0 } }, cb);
    expect(calls).toBe(0);
  });
});

describe("rendered planning curve", () => {
  it("draws one connected VWC line through the night, and each phase's EC target on its own scale", () => {
    const html = renderToStaticMarkup(
      createElement(PlanningCurve, { parameters, lightsOn: 6, lightsOff: 18 }),
    );
    const path = (key: string) =>
      html.match(new RegExp(`<path data-planning-line="${key}"[^>]* d="([^"]+)"`))?.[1] ?? "";
    const vwc = [...path("vwc").matchAll(/[ML]([\d.]+) ([\d.]+)/g)];
    expect(path("vwc").match(/M/g)).toHaveLength(1);
    expect(vwc.at(-1)![2]).toBe(vwc[0][2]);
    expect(Number(vwc.at(-1)![1])).toBeGreaterThan(Number(vwc[0][1]));
    // P0, P1 and P2 each hold their own target, in steps that end at lights-off. P3 has none.
    expect(path("ec").match(/M/g)).toHaveLength(1);
    expect(path("ec").match(/H/g)).toHaveLength(3);
    expect(html).toContain("relative drop from the reference peak");
    // Two measures, two charts: never a second scale on one.
    expect(html.match(/class="chart-svg"/g)).toHaveLength(2);
  });
  const saved = {
    parameters: {
      p1_target_vwc: 65,
      p2_vwc_threshold: 55,
      field_capacity: 70,
      dryback_target: 20,
      ec_target_p2: 4,
      p3_emergency_vwc_threshold: 38,
    },
    lightsOn: 10,
    lightsOff: 22,
  };
  const line = (html: string, key: string) =>
    html.match(new RegExp(`<line data-planning-line="${key}"[^>]*`))?.[0];
  it("says the additional runoff in the projected day, and nothing without it", () => {
    const render = (runoff: number) =>
      renderToStaticMarkup(
        createElement(PlanningCurve, {
          parameters: { ...parameters, p1_additional_runoff: runoff },
          lightsOn: 6,
          lightsOff: 18,
        }),
      );
    const set = render(5);
    expect(set).toContain("Projected day.");
    expect(set).toContain(
      "With additional runoff set, the ramp then keeps firing past the peak until another 5% of the substrate has gone through.",
    );
    expect(render(0)).not.toContain("additional runoff");
  });
  it("says the ramp can end before its last drawn shot, and that P0 does not end at the P3 line", () => {
    const html = renderToStaticMarkup(
      createElement(PlanningCurve, { parameters, lightsOn: 6, lightsOff: 18 }),
    );
    // Every ramp shot is drawn, but decide() ends P1 at the peak, often sooner.
    expect(html).toContain("P1 is drawn with all 4 shots it can fire, 15 minutes apart");
    expect(html).toContain("It can end sooner, once moisture reaches the peak");
    expect(html).not.toContain("P1 fires");
    // P0 ends on its additional dryback, the latest first shot or the rescue level, never the
    // P3 dryback target its line is drawn at.
    expect(html).toContain("P0 does not end at this level.");
    expect(html).not.toContain("P0 hands over to P1 once the zone has dried to here");
  });
  it("moves the rendered P3 draft floor immediately and keeps the saved line beside it", () => {
    const render = (floor: number) =>
      renderToStaticMarkup(
        createElement(PlanningCurve, {
          ...saved,
          parameters: { ...saved.parameters, p3_emergency_vwc_threshold: floor },
          baseline: saved,
        }),
      );
    const before = render(38),
      after = render(42.5);
    // The VWC axis scales to what is plotted, so pixel positions may shift with the draft; what
    // each line stands for must not.
    expect(before).toContain("Rescue shot when below 38% VWC");
    expect(after).toContain("Rescue shot when below 42.5% VWC");
    // As saved, there is nothing to compare with: the ghost comes with the first change.
    expect(line(before, "baseline-p3-floor")).toBeUndefined();
    expect(line(after, "baseline-p3-floor")).toBeDefined();
    expect(after).toContain("Saved rescue level: 38% VWC");
    expect(after).toContain('data-planning-line="baseline-vwc"');
    expect(after).toContain('data-planning-line="ec"');
  });
  it("exposes actual slider bounds and keeps unmapped handles read-only", () => {
    const html = renderToStaticMarkup(
      createElement(PlanningCurve, {
        ...saved,
        bounds: { p3_emergency_vwc_threshold: { min: 10, max: 60, step: 0.5 } },
        onChange: () => {},
      }),
    );
    expect(html).toContain(
      'aria-label="Rescue shot when below" aria-valuemin="10" aria-valuemax="60"',
    );
    expect(html.match(/role="slider"/g)).toHaveLength(1);
  });
  it("omits invalid draft geometry and all draft phase targets if light timing is unavailable", () => {
    const html = renderToStaticMarkup(
      createElement(PlanningCurve, { ...saved, parameters: {}, lightsOn: NaN, baseline: saved }),
    );
    expect(line(html, "p3-floor")).toBeUndefined();
    expect(line(html, "baseline-p3-floor")).toBeDefined();
    expect(html).not.toContain('data-planning-line="vwc"');
    expect(html).not.toContain("NaN:NaN");
  });
});

describe("P1 ramp drawn shot by shot", () => {
  it("gives every eligible shot its own step, from the morning endpoint to the P1 target", () => {
    const plan = buildPlanningCurve({ ...parameters, p1_shot_size_increment: 1 }, 6, 18);
    expect(plan.p1Steps.map((step) => step.hour)).toEqual(plan.p1Windows);
    expect(plan.p1Steps.map((step) => step.size)).toEqual([6, 7, 8, 9]);
    expect(plan.p1Steps[0].from).toBe(56);
    expect(plan.p1Steps.at(-1)!.to).toBeCloseTo(68);
    // each step's share of the 12-point climb follows its share of the water
    expect(plan.p1Steps.map((step) => +(step.to - step.from).toFixed(2))).toEqual([
      2.4, 2.8, 3.2, 3.6,
    ]);
    plan.p1Steps.slice(1).forEach((step, index) => expect(step.from).toBe(plan.p1Steps[index].to));
  });
  it("splits the climb evenly when shot sizes are not supplied", () => {
    const { p1_initial_shot_size, ...rest } = parameters;
    const plan = buildPlanningCurve(rest, 6, 18);
    expect(plan.p1Steps.map((step) => [step.size, step.to - step.from])).toEqual([
      [null, 3],
      [null, 3],
      [null, 3],
      [null, 3],
    ]);
  });
  it("draws no steps without a climb or without shot windows", () => {
    expect(buildPlanningCurve({ ...parameters, p1_target_vwc: 50 }, 6, 18).p1Steps).toEqual([]);
    expect(buildPlanningCurve({ ...parameters, p1_time_between_shots: 0 }, 6, 18).p1Steps).toEqual(
      [],
    );
    expect(buildPlanningCurve({}, 6, 18).p1Steps).toEqual([]);
  });
  it("renders one riser per shot in the graph", () => {
    const html = renderToStaticMarkup(
      createElement(PlanningCurve, { parameters, lightsOn: 6, lightsOff: 18 }),
    );
    expect(html.match(/data-planning-shot="P1"/g)).toHaveLength(4);
  });
});

describe("recorded readings on the plan graph", () => {
  const at = (day: number, hour: number, minute = 0) =>
    new Date(2026, 8, day, hour, minute).getTime();
  it("folds readings onto the lights-on axis and separates today from earlier days", () => {
    const readings = [
      { time: at(19, 9, 30), value: 30 }, // before lights-on on the 19th: the grow-day of the 18th
      { time: at(19, 10, 0), value: 31 },
      { time: at(19, 16, 0), value: 38 },
      { time: at(20, 4, 0), value: 33 }, // still the grow-day that began on the 19th
      { time: at(20, 10, 30), value: 32 },
      { time: at(20, 12, 0), value: 36 },
    ];
    const folded = foldRecorded(readings, 10, at(20, 12, 5));
    expect(folded.today).toEqual([
      { hour: 0.5, value: 32, time: at(20, 10, 30) },
      { hour: 2, value: 36, time: at(20, 12, 0) },
    ]);
    expect(folded.previous.map((day) => day.map((point) => point.hour))).toEqual([[0, 6, 18]]);
    expect(folded.earlier).toBe(1); // the 18th's single reading is counted, not drawn as a line
  });
  it("returns nothing for bad input and never draws the future", () => {
    expect(foldRecorded([], 10, at(20, 12))).toEqual({ today: [], previous: [], earlier: 0 });
    expect(foldRecorded([{ time: at(20, 13), value: 40 }], 10, at(20, 12)).today).toEqual([]);
    expect(foldRecorded([{ time: at(20, 11), value: 40 }], Number.NaN, at(20, 12)).today).toEqual(
      [],
    );
  });
  it("scales the VWC axis to what is plotted instead of a fixed 0-100", () => {
    // the span is always 20/40/60/80/100, so the four grid intervals are whole multiples of 5
    expect(planningAxis([34, 40, 22, 31.2, 23.4])).toEqual({ min: 10, max: 50 });
    expect(planningAxis([56, 58])).toEqual({ min: 45, max: 65 });
    expect(planningAxis([2, 99])).toEqual({ min: 0, max: 100 });
    expect(planningAxis([])).toEqual({ min: 0, max: 100 });
  });
  it("plots recorded VWC on the same graph as the draggable targets", () => {
    const now = at(20, 12, 5);
    const html = renderToStaticMarkup(
      createElement(PlanningCurve, {
        parameters,
        lightsOn: 10,
        lightsOff: 22,
        recorded: {
          now,
          vwc: [
            { time: at(19, 11), value: 57 },
            { time: at(19, 15), value: 66 },
            { time: at(20, 11), value: 58 },
            { time: at(20, 12), value: 61 },
          ],
          ec: [{ time: at(20, 12), value: 3.1 }],
        },
      }),
    );
    expect(html).toContain('data-planning-line="recorded-vwc"');
    expect(html).toContain('data-planning-line="recorded-vwc-previous"');
    expect(html).toContain("61% now");
    expect(html).not.toContain("not recorded or forecast sensor data");
  });
});

describe("the projected day: every phase drawn the way the engine runs it", () => {
  // a live zone, 2026-09-20
  const live = {
    field_capacity: 55,
    dryback_target: 10,
    p1_target_vwc: 40,
    p2_vwc_threshold: 34,
    p2_shot_size: 3,
    p1_initial_shot_size: 2,
    p1_shot_size_increment: 0.5,
    p1_maximum_shots: 10,
    p1_time_between_shots: 20,
    p0_maximum_wait_time: 60,
    p3_emergency_vwc_threshold: 22,
    p3_emergency_shot_size: 2,
  };
  const project = (parameters: Record<string, number>, options = {}) =>
    projectDay(buildPlanningCurve(parameters, 10, 22), parameters, {
      rates: { day: 0.72, night: 0.37 },
      ...options,
    })!;
  const valueAt = (day: ReturnType<typeof project>, hour: number) =>
    day.points.filter((point) => point.hour <= hour).at(-1)!.value;
  it("P0 keeps drying after lights-on until the first shot", () => {
    const day = project(live);
    const wait = day.points.filter((point) => point.phase === "P0");
    expect(wait[0]).toMatchObject({ hour: 0, value: day.lightsOnVwc });
    expect(wait.at(-1)!.hour).toBe(1);
    expect(wait.at(-1)!.value - day.lightsOnVwc).toBeCloseTo(-0.72, 2);
  });
  it("P1 shows all ten shots, drying between them, and lands on the target", () => {
    const day = project(live);
    const ramp = day.shots.filter((shot) => shot.phase === "P1");
    expect(ramp).toHaveLength(10);
    expect(ramp.map((shot) => shot.size)).toEqual([2, 2.5, 3, 3.5, 4, 4.5, 5, 5.5, 6, 6.5]);
    expect(ramp.at(-1)!.to).toBe(40);
    expect(ramp[1].from).toBeCloseTo(ramp[0].to - 0.72 / 3, 2); // 20 minutes of dry-down
    ramp.forEach((shot) => expect(shot.to).toBeGreaterThan(shot.from));
  });
  it("P2 fires a shot every time VWC falls to the threshold and none after the last-irrigation cutoff", () => {
    const tight = { ...live, p2_vwc_threshold: 39, p2_shot_size: 1, p3_last_irrigation: 120 };
    const maintenance = project(tight).shots.filter((shot) => shot.phase === "P2");
    expect(maintenance).toHaveLength(4); // 1 point at 0.72 points/h: one shot every ~83 minutes
    for (const shot of maintenance) {
      expect(shot.from).toBeLessThanOrEqual(39);
      expect(shot.from).toBeGreaterThan(38.9);
      expect(shot.to - shot.from).toBeCloseTo(1); // full retention unless a gain is known
      expect(shot.hour).toBeLessThan(10); // P3 starts two hours before lights-off
    }
    const halved = project(tight, { retention: 0.5 }).shots.filter((shot) => shot.phase === "P2");
    expect(halved[0].to - halved[0].from).toBeCloseTo(0.5);
    expect(halved.length).toBeGreaterThan(maintenance.length);
    // the live setpoints: 40 down to 34 at 0.72 points/h takes over eight hours, so P2 barely fires
    expect(project(live).shots.filter((shot) => shot.phase === "P2")).toHaveLength(0);
  });
  it("P3 dries down through the night at the slower rate and the next day starts where it ends", () => {
    // A 30% dryback from the 40% peak ends at 28%, under where this night ends: nothing holds it.
    const day = project({ ...live, dryback_target: 30 });
    expect(valueAt(day, 24)).toBe(day.lightsOnVwc);
    expect(day.points.at(-1)!.hour).toBe(24);
    expect(valueAt(day, 12) - valueAt(day, 24)).toBeCloseTo(0.37 * 12, 1);
    expect(day.lightsOnVwc).toBeLessThan(34);
    for (let index = 1; index < day.points.length; index++)
      expect(day.points[index].hour).toBeGreaterThanOrEqual(day.points[index - 1].hour);
  });
  it("measures the dryback target from the projected peak, as the engine does from the measured one", () => {
    const day = project(live);
    expect(day.peak).toBe(40);
    expect(day.drybackVwc).toBeCloseTo(36);
  });
  it("fires the emergency shot if the night would cross the P3 floor", () => {
    // The rescue level, 31%, sits over where a 30% dryback ends (28%): the rescue comes first.
    const day = project({ ...live, dryback_target: 30, p3_emergency_vwc_threshold: 31 });
    const emergency = day.shots.filter((shot) => shot.emergency);
    expect(emergency.length).toBeGreaterThan(0);
    expect(emergency[0].phase).toBe("P3");
    expect(emergency[0].to - emergency[0].from).toBeCloseTo(2);
    expect(day.shots.filter((shot) => shot.phase === "P3" && !shot.emergency)).toHaveLength(0);
  });
  it("holds P3 at the dryback target with shots the size of a rescue", () => {
    // A 20% dryback from the 40% peak ends at 32%; the night would dry to under 31% without it.
    const day = project({ ...live, dryback_target: 20 });
    const night = day.points.filter((point) => point.phase === "P3");
    const holds = day.shots.filter((shot) => shot.phase === "P3");
    expect(holds.length).toBeGreaterThan(0);
    for (const shot of holds) {
      expect(shot.emergency).toBeFalsy();
      expect(shot.from).toBeLessThanOrEqual(32);
      expect(shot.from).toBeGreaterThan(31.9);
      expect(shot.to - shot.from).toBeCloseTo(2);
    }
    expect(Math.min(...night.map((point) => point.value))).toBeGreaterThan(31.9);
    // Without a shot size there is nothing to lift the zone: the line holds at the target.
    const unsized = project({ ...live, dryback_target: 20, p3_emergency_shot_size: NaN });
    const flat = unsized.points.filter((point) => point.phase === "P3");
    expect(Math.min(...flat.map((point) => point.value))).toBeCloseTo(32, 5);
  });
  it("says a held night reached its dryback target, not that it fell short of it", () => {
    // At the nominal 1 point an hour overnight the night reaches 32%, a 20% dryback from 40%.
    const html = renderToStaticMarkup(
      createElement(PlanningCurve, {
        parameters: { ...live, dryback_target: 20 },
        lightsOn: 10,
        lightsOff: 22,
      }),
    );
    expect(html).toMatch(/P3 dries down to the 32% dryback target and \d+ shot\(s\) hold it there/);
    expect(html).not.toContain("short of the");
  });
  it("starts the day at P0 for a zone still in last night's P3 after lights-on", () => {
    const plan = buildPlanningCurve(live, 10, 22);
    const from = (hour: number, since: number) =>
      projectFrom(
        plan,
        live,
        { hour, phase: "P3", since, value: 36, p1Shots: 0, lastShot: null, peak: null },
        { rates: { day: 0.72, night: 0.37 } },
      )!;
    // 7 minutes after lights-on, in the P3 that began last night, above the 34% trigger: P0, the
    // ramp and the day follow.
    const morning = new Set(from(0.12, 0).points.map((point) => point.phase));
    expect([...morning]).toEqual(["P0", "P1", "P2", "P3"]);
    // P2's early move to P3 in the evening stays P3 until lights-on.
    const evening = new Set(from(10.5, 10).points.map((point) => point.phase));
    expect([...evening]).toEqual(["P3"]);
  });
  // A zone at its trigger with its top-up going in: the reading has yet to show it. The Overview said
  // the next shot was 4 minutes away, which was the same shot over again.
  it("carries on from where the shot that is running leaves the zone", () => {
    const parameters = {
      ...live,
      p2_vwc_threshold: 34,
      p2_shot_size: 3,
      field_capacity: 60,
      dryback_target: 20,
    };
    const next = (running: { size: number | null; shown: number } | null, change = {}) => {
      const now = {
        hour: 5,
        phase: "P2",
        since: 2,
        value: 34.02,
        p1Shots: 6,
        lastShot: 5,
      } as const;
      return projectFrom(
        buildPlanningCurve({ ...parameters, ...change }, 10, 22),
        { ...parameters, ...change },
        { ...now, peak: null, running },
        { rates: { day: 2, night: 1 }, retention: 1 },
      )!;
    };
    expect(next(null).shots[0].hour).toBeCloseTo(5, 1); // its last point's worth of drying
    expect(next({ size: 3, shown: 0 }).shots[0].hour).toBeCloseTo(6.5, 1); // 3 points at 2 an hour
    // Part of it already shows, or all of it.
    expect(next({ size: 3, shown: 2 }).shots[0].hour).toBeCloseTo(5.5, 1);
    expect(next({ size: 3, shown: 5 }).shots[0].hour).toBeCloseTo(5, 1);
    // Its size isn't known, so nothing is added. It fills no further than full saturation.
    expect(next({ size: null, shown: 0 }).shots[0].hour).toBeCloseTo(5, 1);
    expect(next({ size: 3, shown: 0 }, { field_capacity: 35 }).points[0].value).toBe(35);
  });
  it("holds a projection from now at the dryback measured from the day's own peak", () => {
    const parameters = { ...live, dryback_target: 20 };
    const from = projectFrom(
      buildPlanningCurve(parameters, 10, 22),
      parameters,
      {
        hour: 13,
        phase: "P3",
        since: 12,
        value: 34,
        p1Shots: 0,
        lastShot: null,
        peak: null,
        dayPeak: 44,
      },
      { rates: { day: 0.72, night: 0.37 } },
    )!;
    // 20% below the day's 44% peak is 35.2%, and the zone already reads 34%: held from the start.
    expect(from.shots[0].phase).toBe("P3");
    expect(from.shots[0].from).toBeCloseTo(34, 1);
    expect(Math.min(...from.points.map((point) => point.value))).toBeGreaterThan(33.9);
  });
  it("stays sane when shot count, spacing or sizes are not supplied", () => {
    const sparse = { p1_target_vwc: 65, p2_vwc_threshold: 55, dryback_target: 20 };
    const day = projectDay(buildPlanningCurve(sparse, 10, 22), sparse)!;
    expect(day.peak).toBe(65);
    expect(day.shots).toEqual([]); // nothing to draw a riser from
    expect(Math.min(...day.points.map((point) => point.value))).toBeGreaterThan(35); // held at the threshold, then one night's dry-down
  });
  it("falls back to nominal rates without history and draws nothing without targets", () => {
    const plan = buildPlanningCurve(live, 10, 22);
    const day = projectDay(plan, live)!;
    expect(day.measured).toEqual({ day: false, night: false });
    expect(day.rates).toEqual({ day: 2, night: 1 });
    expect(projectDay(buildPlanningCurve({}, 10, 22), {})).toBeNull();
  });
  it("measures a zone's own dry-down from its recorded hours, ignoring the hours a shot landed", () => {
    const day = Array.from({ length: 24 * 6 }, (_, index) => {
      const hour = index / 6;
      const shot = hour >= 4 && hour < 5 ? 4 : 0; // one wet hour mid-photoperiod
      const value = hour < 12 ? 40 - 0.6 * hour + shot : 32.8 - 0.3 * (hour - 12);
      return { hour, value, time: index };
    });
    expect(dryRates([day, day], 12)).toEqual({ day: 0.6, night: 0.3 });
    expect(dryRates([day.slice(0, 8)], 12)).toEqual({ day: null, night: null });
  });
  it("is not flattened by frequent P2 top-ups", () => {
    // teeth every 75 minutes losing 2.7 points each: 2.16 points/h. Hour-to-hour averages read 0.18.
    const sawtooth = Array.from({ length: 24 * 6 }, (_, index) => {
      const hour = index / 6;
      const value =
        hour < 10 ? 64 - 2.7 * ((hour / 1.25) % 1) : 64 - 8.5 * ((hour - 10) / 14) ** 0.75;
      return { hour, value, time: index };
    });
    expect(dryRates([sawtooth, sawtooth], 12).day).toBeCloseTo(2.16, 2);
  });
});

describe("the rest of today, projected from now on the same rules", () => {
  // a live zone, 2026-09-20, lights 10:00-22:00, so hours count from lights-on
  const live = {
    dryback_target: 10,
    p1_target_vwc: 40,
    p2_vwc_threshold: 34,
    p2_shot_size: 1,
    p1_initial_shot_size: 2,
    p1_shot_size_increment: 0.5,
    p1_maximum_shots: 10,
    p1_time_between_shots: 20,
    p0_maximum_wait_time: 60,
    p3_emergency_vwc_threshold: 22,
    p3_emergency_shot_size: 2,
  };
  const rates = { day: 0.72, night: 0.37 };
  const from = (
    now: Partial<Parameters<typeof projectFrom>[2]>,
    parameters: Record<string, number> = live,
    end?: number,
  ) =>
    projectFrom(
      buildPlanningCurve(parameters, 0, 12),
      parameters,
      { hour: 0, phase: "P0", since: 0, value: 30, p1Shots: 0, lastShot: null, peak: null, ...now },
      { rates, end },
    )!;
  const at = (hour: number) => (point: { hour: number }) => Math.abs(point.hour - hour) < 1e-9;
  it("mid-ramp: the shots P1 has left, spaced from the last one, sized on from it, up to the target", () => {
    const day = from({ hour: 2, phase: "P1", since: 1, value: 33, p1Shots: 4, lastShot: 1.9 });
    expect(day.points[0]).toEqual({ hour: 2, value: 33, phase: "P1" });
    const ramp = day.shots.filter((shot) => shot.phase === "P1");
    expect(ramp.map((shot) => shot.size)).toEqual([4, 4.5, 5, 5.5, 6, 6.5]);
    expect(ramp[0].hour).toBeCloseTo(1.9 + 1 / 3, 9);
    expect(ramp[1].hour - ramp[0].hour).toBeCloseTo(1 / 3, 9);
    expect(ramp.at(-1)!.to).toBe(40);
    // P2 takes over an interval after the last ramp shot; the day ends at the next lights-on.
    expect(day.points.find((point) => point.phase === "P2")!.hour).toBeCloseTo(
      ramp.at(-1)!.hour + 1 / 3,
      9,
    );
    expect(day.points.at(-1)!.hour).toBe(24);
    // A ramp at its target, or out of shots, is over: P2 from now.
    expect(from({ hour: 2, phase: "P1", since: 1, value: 40.5 }).points[0].phase).toBe("P2");
    expect(from({ hour: 2, phase: "P1", since: 1, p1Shots: 10 }).shots[0]?.phase).not.toBe("P1");
  });
  it("past the peak with additional runoff: a runoff shot each interval at the peak, then P2", () => {
    // 5% to go from the fifth shot: the ramp's 4%, then the 1% left, 20 minutes apart from the last.
    const day = from({
      hour: 2,
      phase: "P1",
      since: 1,
      value: 40.5,
      p1Shots: 4,
      lastShot: 1.9,
      runoffLeft: 5,
    });
    expect(day.points[0]).toEqual({ hour: 2, value: 40.5, phase: "P1" });
    const runoff = day.shots.filter((shot) => shot.phase === "P1");
    expect(runoff.map((shot) => shot.size)).toEqual([4, 1]);
    expect(runoff[0].hour).toBeCloseTo(1.9 + 1 / 3, 9);
    expect(runoff[1].hour).toBeCloseTo(1.9 + 2 / 3, 9);
    // The zone is full: a runoff shot lifts it no higher than its peak; the water runs off.
    for (const shot of runoff) expect(shot.to).toBeLessThanOrEqual(Math.max(shot.from, 40));
    // The engine hands over at its next check after the last one.
    expect(day.points.find((point) => point.phase === "P2")!.hour).toBeCloseTo(
      runoff[1].hour + 1 / 60,
      9,
    );
    expect(runoff.every((shot) => shot.runoff)).toBe(true);
    // Drained back under the peak since: still runoff, as the controller says, each shot filling the
    // zone back to its peak and no more, never a ramp climbing again.
    const drained = from({
      hour: 2,
      phase: "P1",
      since: 1,
      value: 39.2,
      p1Shots: 5,
      lastShot: 1.9,
      runoffLeft: 3,
    });
    const after = drained.shots.filter((shot) => shot.phase === "P1");
    expect(after.map((shot) => [shot.size, shot.runoff, shot.to])).toEqual([[3, true, 40]]);
    // Never more shots than the ramp has left, and none without runoff to go: P2 from now.
    const capped = from({
      hour: 2,
      phase: "P1",
      since: 1,
      value: 40.5,
      p1Shots: 9,
      lastShot: 1.9,
      runoffLeft: 12,
    });
    expect(capped.shots.filter((shot) => shot.phase === "P1").map((shot) => shot.size)).toEqual([
      6.5,
    ]);
    expect(
      from({ hour: 2, phase: "P1", since: 1, value: 40.5, runoffLeft: null }).points[0].phase,
    ).toBe("P2");
    expect(
      from({ hour: 2, phase: "P1", since: 1, value: 40.5, runoffLeft: 0.2 }).points[0].phase,
    ).toBe("P2");
  });
  it("P2: a shot each time VWC dries to the threshold, none after lights-off", () => {
    const day = from({ hour: 5, phase: "P2", since: 4, value: 34.5 });
    const maintenance = day.shots.filter((shot) => shot.phase === "P2");
    // 0.5 points at 0.72 points/h, then 1 point (a whole shot) at a time: every 83 minutes
    expect(maintenance[0].hour).toBeCloseTo(5 + 0.5 / 0.72, 1);
    expect(maintenance).toHaveLength(5);
    for (const shot of maintenance) {
      expect(shot.from).toBeLessThanOrEqual(34);
      expect(shot.to - shot.from).toBeCloseTo(1);
      expect(shot.hour).toBeLessThan(12);
    }
    expect(day.points.find((point) => point.phase === "P3")!.hour).toBe(12);
    // Half of each shot retained: twice as many.
    const halved = projectFrom(
      buildPlanningCurve(live, 0, 12),
      live,
      { hour: 5, phase: "P2", since: 4, value: 34.5, p1Shots: 10, lastShot: 4, peak: null },
      { rates, retention: 0.5 },
    )!;
    expect(halved.shots.filter((shot) => shot.phase === "P2").length).toBeGreaterThan(8);
  });
  it("from the start of P3: dries at the night rate to the next lights-on, the floor its only shot", () => {
    const night = from({ hour: 12, phase: "P3", since: 12, value: 30 });
    expect(night.shots).toEqual([]);
    expect(night.lightsOnVwc).toBeCloseTo(30 - 0.37 * 12, 1);
    const floor = from(
      { hour: 12, phase: "P3", since: 12, value: 30 },
      {
        ...live,
        p3_emergency_vwc_threshold: 27,
      },
    );
    expect(floor.shots[0]).toMatchObject({ phase: "P3", emergency: true });
    expect(floor.shots[0].hour).toBeCloseTo(12 + 3 / 0.37, 1);
    // Past lights-off it is P3 whatever the recorded phase says.
    expect(from({ hour: 13, phase: "P2", since: 4, value: 35 }).points[0].phase).toBe("P3");
  });
  it("P0: at once under the rescue level, at its additional dryback, or at its maximum wait", () => {
    const bypass = from({ hour: 0.2, phase: "P0", since: 0, value: 21 });
    expect(bypass.shots[0]).toMatchObject({ phase: "P1", size: 2 });
    expect(bypass.shots[0].hour).toBeCloseTo(0.2, 9);
    // Under the 34% maintenance trigger but over the 22% rescue level, P0 waits its hour.
    const underTrigger = from({ hour: 0.2, phase: "P0", since: 0, value: 33 });
    expect(underTrigger.shots[0]).toMatchObject({ phase: "P1", size: 2 });
    expect(underTrigger.shots[0].hour).toBeCloseTo(1, 9);
    // 36 from a 36.5 peak dries to a 2 % additional dryback (35.77) in 0.32 h
    const drying = from(
      { hour: 0.2, phase: "P0", since: 0, value: 36, peak: 36.5 },
      { ...live, p0_dryback_drop_percent: 2 },
    );
    expect(drying.shots[0].hour).toBeCloseTo(0.2 + (36 - 36.5 * 0.98) / 0.72, 1);
    // Unset, the controller's 3 %: from a 38 peak, 36.86, 0.89 h from 37.5, so the 1 h wait comes first.
    const waiting = from({ hour: 0.2, phase: "P0", since: 0, value: 37.5, peak: 38 });
    expect(waiting.shots[0].hour).toBeCloseTo(1, 9);
    // The P3 dryback target no longer ends P0: 5 % below the peak is past 3 %, so the ramp is due.
    const past = from(
      { hour: 0.2, phase: "P0", since: 0, value: 36, peak: 38 },
      {
        ...live,
        dryback_target: 30,
      },
    );
    expect(past.shots[0].hour).toBeCloseTo(0.2, 9);
  });
  it("ends at a 23- or 25-hour next lights-on, and says nothing without targets or a start", () => {
    expect(
      from({ hour: 12, phase: "P3", since: 12, value: 30 }, live, 23).points.at(-1)!.hour,
    ).toBe(23);
    expect(
      from({ hour: 12, phase: "P3", since: 12, value: 30 }, live, 25).points.at(-1)!.hour,
    ).toBe(25);
    expect(from({ hour: 24, phase: "P3" })).toBeNull();
    expect(from({ value: Number.NaN })).toBeNull();
    expect(from({ hour: 5, phase: "P2" }, { p1_target_vwc: 40 })).toBeNull();
    expect(from({ hour: 5, phase: "P2" }).points.some(at(5))).toBe(true);
  });
});

describe("recorded lines are drawn smooth", () => {
  it("drops probe jitter, keeps a shot, and ends on the live reading", () => {
    const minute = 60_000;
    const readings = Array.from({ length: 180 }, (_, index) => ({
      time: index * minute,
      // flickers +/-0.4 every reading; a shot lifts it 5 points at the 90th minute
      value: (index < 90 ? 30 : 35) + (index % 2 ? 0.4 : -0.4),
    }));
    readings.push({ time: 180 * minute, value: 34.2 });
    const smooth = smoothRecorded(readings, 10);
    expect(smooth.length).toBeLessThanOrEqual(19);
    const steps = smooth
      .slice(1, -1)
      .map((point, index) => Math.abs(point.value - smooth[index].value));
    expect(steps.filter((step) => step > 1)).toHaveLength(1); // only the shot is a real move
    expect(smooth.at(-1)).toEqual({ time: 180 * minute, value: 34.2 });
    expect(smoothRecorded([])).toEqual([]);
  });
});

describe("when P2 shows no sawtooth, the graph says why and what would give one", () => {
  const plan = {
    dryback_target: 11,
    p1_target_vwc: 61,
    p2_vwc_threshold: 50,
    p2_shot_size: 3.5,
    p1_initial_shot_size: 2,
    p1_maximum_shots: 8,
    p1_time_between_shots: 15,
    p0_maximum_wait_time: 120,
    p3_emergency_vwc_threshold: 35,
  };
  const advise = (parameters: Record<string, number>, rates?: { day: number; night: number }) => {
    const model = buildPlanningCurve(parameters, 10, 22);
    const day = projectDay(model, parameters, { rates })!;
    return { day, advice: p2Advice(model, parameters, day) };
  };
  it("a threshold 11 points under the target spends P2 drying down: no shots, and it says so", () => {
    const { day, advice } = advise(plan, { day: 0.7, night: 0.35 });
    expect(day.shots.filter((shot) => shot.phase === "P2")).toHaveLength(0);
    expect(advice).toMatchObject({ shots: 0, firstShotHour: null, suggestedThreshold: 59.5 });
    expect(advice!.repeatHours).toBeCloseTo(5); // a 3.5-point shot lasts five hours at 0.7 points/h
    expect(advice!.pointsToThreshold).toBeCloseTo(10.8, 0);
    expect(advice!.hoursToThreshold).toBeCloseTo(15.4, 0);
  });
  it("the suggested threshold gives maintenance shots from the start of P2", () => {
    const { advice } = advise(plan, { day: 0.7, night: 0.35 });
    const fixed = advise(
      { ...plan, p2_vwc_threshold: advice!.suggestedThreshold },
      {
        day: 0.7,
        night: 0.35,
      },
    );
    expect(fixed.day.shots.filter((shot) => shot.phase === "P2").length).toBeGreaterThan(1);
    expect(fixed.advice).toBeNull();
  });
  it("without zone history the nominal flowering-room rates still draw that plan's late sawtooth", () => {
    const { day, advice } = advise(plan);
    const maintenance = day.shots.filter((shot) => shot.phase === "P2");
    expect(maintenance.length).toBeGreaterThan(0);
    expect(advice!.firstShotHour).toBe(maintenance[0].hour); // late in the window: still worth saying
  });
});
