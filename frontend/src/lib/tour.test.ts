import { describe, expect, it } from "vitest";
import { createDemo } from "./demo";
import { OperatorDemo } from "./operator-demo";
import { textPieces, tourSteps } from "./tour";
import { readWhatsNew } from "./whats-new";

describe("the first-run tour", () => {
  it("walks Overview, Strategy, Feed and Settings, and ends on switching the room on", () => {
    const steps = tourSteps(true);
    expect(steps.map((step) => step.page)).toEqual([
      null,
      "overview",
      "strategy",
      "reservoir",
      "setup",
      "overview",
    ]);
    expect(steps.at(-1)!.target[0]).toBe("[data-change-mode]");
    expect(steps[0].target).toEqual([]); // the welcome points at nothing
  });
  it("says how many stops it has, as its counter does (1 of 6)", () => {
    const words = ["one", "two", "three", "four", "five", "six", "seven", "eight"];
    for (const reservoir of [true, false]) {
      const steps = tourSteps(reservoir);
      expect(steps[0].text).toContain(`in ${words[steps.length - 1]} stops`);
    }
  });
  it("says what Feed is for in a room without a reservoir", () => {
    const [with_, without] = [true, false].map((reservoir) =>
      tourSteps(reservoir).find((step) => step.id === "feed")!,
    );
    expect(without.page).toBe("reservoir");
    expect(without.text).toMatch(/^For a tank the controller fills and doses by itself\./);
    expect(without.text).not.toBe(with_.text);
  });
  it("says nothing the writing rules keep out", () => {
    for (const step of [...tourSteps(true), ...tourSteps(false)])
      expect(`${step.title} ${step.text}`, step.id).not.toMatch(/[;—–']/);
  });
  it("marks every name it bolds at both ends", () => {
    for (const step of [...tourSteps(true), ...tourSteps(false)])
      expect(textPieces(step.text).length % 2, step.id).toBe(1);
    expect(textPieces("Open **Help** now")).toEqual(["Open ", "Help", " now"]);
  });
  it("starts by itself once in the demo of a new installation, and never in the plain demo", async () => {
    const states = createDemo();
    const fresh = new OperatorDemo(
      () => states,
      () => {},
      null,
      true,
    );
    expect(readWhatsNew(await fresh.call("whats_new_get", {}))?.tour).toBe(true);
    expect(await fresh.call("whats_new_tour_seen", {})).toEqual({ tour: false });
    expect(readWhatsNew(await fresh.call("whats_new_get", {}))?.tour).toBe(false);
    const plain = new OperatorDemo(
      () => states,
      () => {},
    );
    expect(readWhatsNew(await plain.call("whats_new_get", {}))?.tour).toBe(false);
  });
});
