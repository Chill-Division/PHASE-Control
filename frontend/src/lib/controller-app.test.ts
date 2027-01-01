import { describe, expect, it } from "vitest";
import { controllerAppMissing } from "./controller-app";
import type { EntityState, States } from "./types";

const update = (id: string, attributes: Record<string, unknown>, state = "off"): EntityState => ({
  entity_id: `update.${id}`,
  state,
  attributes,
});
const states = (...entities: EntityState[]): States =>
  Object.fromEntries(entities.map((entity) => [entity.entity_id, entity]));
// As Home Assistant 2026.12 has them
const supervisor = update("home_assistant_supervisor_update", {
  title: "Home Assistant Supervisor",
  entity_picture: "/api/brands/integration/hassio/icon.png?placeholder=no",
});
const app = {
  title: "PHASE Controller",
  entity_picture: "/api/hassio/addons/4cddaccb_f2_control/icon",
};

describe("whether the controller app is installed", () => {
  it("is missing on a system with the Supervisor and no such app", () => {
    expect(controllerAppMissing(states(supervisor))).toBe(true);
    const other = update("esphome_update", {
      title: "ESPHome Device Builder",
      entity_picture: "/api/hassio/addons/5c53de3b_esphome/icon",
    });
    expect(controllerAppMissing(states(supervisor, other))).toBe(true);
  });
  it("is there once Home Assistant lists it, whatever its entity was renamed to", () => {
    expect(controllerAppMissing(states(supervisor, update("phase_controller_update", app)))).toBe(
      false,
    );
    expect(controllerAppMissing(states(supervisor, update("watering_brain", app)))).toBe(false);
  });
  it("is there from any repository, under any name it has had", () => {
    const old = update("crop_steering_controller_update", {
      title: "Crop Steering Controller",
      entity_picture: "/api/hassio/addons/f50c47e4_f2_control/icon",
    });
    expect(controllerAppMissing(states(supervisor, old))).toBe(false);
  });
  it("is there while Home Assistant is starting, with only its entity's id to go by", () => {
    const restored = update("phase_controller_update", { restored: true }, "unavailable");
    expect(controllerAppMissing(states(supervisor, restored))).toBe(false);
  });
  it("is there once any room has heard from it, before Home Assistant lists it", () => {
    const beat = { entity_id: "sensor.crop_steering_f1_controller_heartbeat", state: "healthy" };
    expect(controllerAppMissing(states(supervisor, { ...beat, attributes: {} }))).toBe(false);
  });
  it("says nothing of a system without the Supervisor, which can't run apps", () => {
    expect(controllerAppMissing(states())).toBe(false);
    expect(controllerAppMissing(states(update("some_integration", { title: "Other" })))).toBe(
      false,
    );
  });
});
