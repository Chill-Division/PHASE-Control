import { describe, expect, it } from "vitest";
import { batchSteps } from "../components/next-batch";
import type { FeedPlan } from "./feed";
import type { BatchStatus } from "./feed-status";

const dose = (doser: number, label: string, seconds: number, ml = seconds * 10) => ({
  doser,
  label,
  ml,
  seconds,
});
const plan = (extra: Partial<FeedPlan> = {}) =>
  ({
    fill_s: 600,
    pause_s: 10,
    mix_s: 60,
    doses: [dose(1, "Core", 45), dose(2, "Bloom", 75)],
    ...extra,
  }) as unknown as FeedPlan;
const running = (step: string, doser: number | null = null, dosed: (number | null)[] = []) =>
  ({
    step,
    doser,
    doses: plan().doses.map((item, index) => ({ ...item, dosed: dosed[index] ?? null })),
  }) as unknown as BatchStatus;
const states = (status: BatchStatus | null) => batchSteps(plan(), status).map((step) => step.state);

describe("a refill's steps", () => {
  it("are half the fill, each dose, and the rest of the fill, with how long each takes", () => {
    expect(batchSteps(plan(), null)).toEqual([
      { key: "fill", label: "Fill half", detail: "5 min", state: "next" },
      { key: "dose-1", label: "Core", detail: "450 mL, 45 s", state: "next" },
      { key: "dose-2", label: "Bloom", detail: "750 mL, 1 min 15 s", state: "next" },
      { key: "rest", label: "Fill the rest", detail: "2 min 40 s, mixing", state: "next" },
    ]);
  });
  it("end with the mixing instead where the doses outlast the water", () => {
    const long = plan({ fill_s: 240, mix_s: 90 });
    expect(batchSteps(long, null).at(-1)).toEqual({
      key: "mix",
      label: "Mix",
      detail: "1 min 30 s after the last dose",
      state: "next",
    });
  });
  it("say how far a running one has got", () => {
    expect(states(running("filling"))).toEqual(["now", "next", "next", "next"]);
    expect(states(running("dosing", 1))).toEqual(["done", "now", "next", "next"]);
    expect(states(running("dosing", 2, [450]))).toEqual(["done", "done", "now", "next"]);
    expect(states(running("mixing", null, [450, 750]))).toEqual(["done", "done", "done", "now"]);
  });
  it("say the next dose is what a pause waits for, an older controller's settling too", () => {
    expect(states(running("filling_mixing", null, [450]))).toEqual(["done", "done", "now", "next"]);
    expect(states(running("settling"))).toEqual(["done", "now", "next", "next"]);
  });
  it("are all still to come while nothing runs", () => {
    expect(states(running("idle"))).toEqual(["next", "next", "next", "next"]);
  });
});
