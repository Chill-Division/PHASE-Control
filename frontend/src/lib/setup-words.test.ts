import { describe, expect, it } from "vitest";
import type { SetupZone } from "./operator-types";
import {
  jugWords,
  mappingWords,
  plumbingTitle,
  reservoirWords,
  zoneGap,
  zoneWords,
} from "./setup-words";

const zone = (change: Partial<SetupZone> = {}): SetupZone => ({
  id: 1,
  name: "Bench 1",
  active: true,
  valve: "switch.valve",
  vwc_sensors: ["sensor.vwc"],
  ec_sensors: ["sensor.ec"],
  plant_count: 36,
  substrate_volume: 6,
  drippers_per_plant: 1,
  dripper_flow_rate: 4,
  ...change,
});

describe("how a room is set up, in words", () => {
  it("says how the water goes", () => {
    expect(plumbingTitle("pump_mainline_valves")).toBe(
      "Pump, then the main line, then one zone at a time",
    );
    expect(plumbingTitle("")).toBe("How is this room plumbed?");
  });
  it("says what isn't mapped, then whether the controller has it", () => {
    const state = { confirmed: true, fresh: false, published: true };
    expect(mappingWords(["The pump"], state)).toBe("The pump isn’t mapped yet.");
    expect(mappingWords(["The pump", "Bench 1’s valve"], state)).toBe("2 parts aren’t mapped yet.");
    expect(mappingWords([], state)).toBe("Every part is mapped and the controller has it.");
    expect(mappingWords([], { ...state, confirmed: false })).toBe(
      "Every part is mapped. The controller hasn’t picked it up yet.",
    );
    expect(mappingWords([], { ...state, published: false })).toMatch(/hasn’t published/);
  });
  it("sizes a zone in a line, and says what it lacks", () => {
    expect(zoneWords(zone())).toBe("36 plants in 6 L pots, 1 dripper each at 4 L/h");
    expect(zoneWords(zone({ plant_count: 1, drippers_per_plant: 2 }))).toBe(
      "1 plant in a 6 L pot, 2 drippers each at 4 L/h",
    );
    expect(zoneWords(zone({ plant_count: NaN, drippers_per_plant: NaN }))).toBe(
      "No plant count, no drippers set",
    );
    expect(zoneGap(zone(), false)).toBeNull();
    expect(zoneGap(zone({ valve: "" }), false)).toEqual({ text: "No valve", fault: true });
    expect(zoneGap(zone({ valve: "", ec_sensors: [] }), true)?.text).toBe("No EC probe");
  });
  it("lists what of a reservoir is mapped", () => {
    expect(
      reservoirWords({
        reservoir_distance_sensor: "sensor.a",
        fresh_water_switch: "switch.a",
        recirc_switch: "switch.b",
        doser_1_switch: "switch.c",
        doser_2_switch: "switch.d",
        doser_3_switch: "",
      }),
    ).toBe("A level sensor, both valves and 2 dosers");
    expect(reservoirWords({ reservoir_distance_sensor: "sensor.a" })).toBe("A level sensor");
    expect(reservoirWords({})).toBe("Nothing mapped, so the controller mixes no feed here");
  });
  it("says what a minute through one dripper comes to", () => {
    expect(jugWords([4, 4])).toBe("At 4 L an hour the jug should hold about 67 mL.");
    expect(jugWords([2, 4])).toBe(
      "The jug should hold about 33 to 67 mL, by that zone’s dripper flow.",
    );
    expect(jugWords([NaN])).toBeNull();
  });
});
