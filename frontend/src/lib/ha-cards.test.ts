import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CARD_KINDS, CARD_LOOKS, cardSensors, cardYaml, type CardRoom } from "./ha-cards";

/** The rooms of tests_ha/test_cards.py, which renders these cards in a real Home Assistant. */
const ROOMS: CardRoom[] = [
  { name: "Room A", prefix: "" },
  { name: "Room B", prefix: "roomb_" },
];
const fixture = (name: string) =>
  new URL(`../../../tests_ha/fixtures/cards/${name}.yaml`, import.meta.url);

describe("cards for Home Assistant", () => {
  // Home Assistant renders what the Cards page hands out: tests_ha/test_cards.py renders these files,
  // and this keeps them what the page makes. UPDATE_CARD_FIXTURES=1 writes them again.
  for (const kind of CARD_KINDS)
    for (const look of CARD_LOOKS)
      it(`hands out the ${kind.id} card in the ${look.id} look that Home Assistant renders`, () => {
        const yaml = cardYaml(kind.id, look.id, ROOMS, true);
        const file = fixture(`${kind.id}-${look.id}`);
        if (process.env.UPDATE_CARD_FIXTURES) writeFileSync(file, yaml);
        expect(existsSync(file)).toBe(true);
        expect(yaml).toBe(readFileSync(file, "utf8"));
      });

  it("tells the time on the clock this browser uses", () => {
    const yaml = cardYaml("next", "plain", ROOMS, false);
    if (process.env.UPDATE_CARD_FIXTURES) writeFileSync(fixture("next-plain-24h"), yaml);
    expect(yaml).toContain("t.strftime('%H:%M')");
    expect(yaml).not.toContain("%p");
    expect(yaml).toBe(readFileSync(fixture("next-plain-24h"), "utf8"));
  });

  it("is a Markdown card that needs nothing installed", () => {
    for (const kind of CARD_KINDS) {
      const yaml = cardYaml(kind.id, "dark", ROOMS, true);
      expect(yaml.startsWith("type: markdown\n")).toBe(true);
      expect(yaml).not.toMatch(/custom:/);
      // every line of the template is indented under content, so the YAML holds it as written
      const content = yaml.split("content: |-\n")[1];
      expect(content.split("\n").every((line) => line === "" || line.startsWith("  "))).toBe(true);
    }
  });

  it("keeps a room's name from breaking the template", () => {
    const yaml = cardYaml("next", "plain", [{ name: 'Room "B" {{ 1 }}', prefix: "b_" }], true);
    expect(yaml).toContain('{"name": "Room \\"B\\"  1 ", "px": "b_"}');
  });

  it("names the sensors it reads", () => {
    expect(cardSensors("refill", ROOMS)).toEqual([
      "sensor.crop_steering_refill_needed_by",
      "sensor.crop_steering_roomb_refill_needed_by",
    ]);
  });

  it("opens PHASE Control where Home Assistant has it", () => {
    expect(cardYaml("needs", "plain", ROOMS, true)).toContain(
      "[Open PHASE Control](/phase-control)",
    );
    expect(cardYaml("needs", "plain", ROOMS, true, "/crop-steering")).toContain(
      "[Open PHASE Control](/crop-steering)",
    );
  });

  it("says nothing the writing rules keep out", () => {
    for (const kind of CARD_KINDS) {
      expect(kind.about).not.toMatch(/[;—–]/);
      for (const look of CARD_LOOKS)
        expect(cardYaml(kind.id, look.id, ROOMS, true)).not.toMatch(/[;—–]/);
    }
  });
});
