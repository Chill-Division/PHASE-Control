import { describe, expect, it } from "vitest";
import { createDemo, demoReact } from "./demo";

const open = (states: ReturnType<typeof createDemo>) =>
  Object.values(states)
    .filter(
      ({ entity_id, state }) => /^switch\.demo_(pump|valve_\d)$/.test(entity_id) && state === "on",
    )
    .map(({ entity_id }) => entity_id);

// The controller ends a running shot within seconds of a room going to Watching only or Room off. The
// demo's band went on counting a shot down in a room it said was switched off.
describe("the demo room's running shot", () => {
  const demo = createDemo();
  const flag = String(demo["sensor.crop_steering_engine_config"].attributes.enable_flag);
  it("is there to start with", () => {
    expect(open(demo)).toEqual(["switch.demo_pump", "switch.demo_valve_1"]);
  });
  it.each([
    ["Room off", "switch.crop_steering_room_active"],
    ["Watching only", flag],
  ])("ends with %s", (_, entityId) => {
    expect(open(demoReact(demo, entityId, false))).toEqual([]);
    expect(open(demoReact(demo, entityId, true))).toEqual(open(demo));
  });
  it("carries on when the other room is switched off", () => {
    expect(open(demoReact(demo, "switch.crop_steering_f1_room_active", false))).toEqual(open(demo));
  });
});
