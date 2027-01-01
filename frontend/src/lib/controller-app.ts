import { isHeartbeat } from "./controller-health";
import type { States } from "./types";

/** The controller app's own page, in Settings → Apps. Home Assistant offers to add the app's repository
 * there first, when this system hasn't got it, so nobody has to type its address. */
export const CONTROLLER_APP =
  "/_my_redirect/supervisor_app/?app=4cddaccb_f2_control&repository_url=" +
  encodeURIComponent("https://github.com/Chill-Division/PHASE-Control");

/** Whether this system could run the controller app and hasn't got it. Home Assistant has an update
 * entity for the Supervisor and for each app installed, so the two are told apart from a controller
 * that has only just started, whose heartbeat is missing too. The app is looked for by its name, by
 * its icon's address, which carries its slug whichever repository it came from, and by its entity's
 * id, which is all there is of it while Home Assistant is starting. Home Assistant lists an app up to
 * five minutes after it is installed, so a controller that any room has heard from is there. */
export function controllerAppMissing(states: States): boolean {
  const entities = Object.values(states);
  if (entities.some(({ entity_id }) => isHeartbeat(entity_id))) return false;
  const updates = entities.filter(({ entity_id }) => entity_id.startsWith("update."));
  return (
    updates.some((entity) => entity.attributes.title === "Home Assistant Supervisor") &&
    !updates.some(
      ({ entity_id, attributes }) =>
        attributes.title === "PHASE Controller" ||
        /_f2_control\/icon$/.test(String(attributes.entity_picture ?? "")) ||
        entity_id.includes("phase_controller"),
    )
  );
}
