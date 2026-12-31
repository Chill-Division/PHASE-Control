/** Whether the Overview opens to the zones on this device: the zones first, with what the room is
 * doing in one slim line over them. Chosen in Settings → General, kept in this browser. */
export const OPEN_TO_ZONES_KEY = "phase-open-to-zones";

export function openToZones(): boolean {
  try {
    return localStorage.getItem(OPEN_TO_ZONES_KEY) === "1";
  } catch {
    return false; // a private window or blocked storage: the Overview as it always opens
  }
}
export function setOpenToZones(on: boolean) {
  try {
    if (on) localStorage.setItem(OPEN_TO_ZONES_KEY, "1");
    else localStorage.removeItem(OPEN_TO_ZONES_KEY);
  } catch {
    /* The choice still applies until the page reloads. */
  }
}
