/** The set-up steps ticked off for a room, kept on this device: they are a person's own notes on a job
 * done beside the room, not something the controller goes by. */
const key = (roomId: string) => `phase-room-checks:${roomId}`;

export function readTicks(roomId: string): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key(roomId)) ?? "[]");
    return Array.isArray(saved) ? saved.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return []; // a private window, blocked storage or something else's value
  }
}
export function saveTicks(roomId: string, ids: readonly string[]) {
  try {
    if (ids.length) localStorage.setItem(key(roomId), JSON.stringify(ids));
    else localStorage.removeItem(key(roomId));
  } catch {
    /* They stay ticked until the page reloads. */
  }
}
