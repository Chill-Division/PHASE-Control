import { afterEach, describe, expect, it, vi } from "vitest";
import { OPEN_TO_ZONES_KEY, openToZones, setOpenToZones } from "./open-to-zones";
import { readTicks, saveTicks } from "./room-ticks";

/** What this device keeps for itself: Open to zones, and the set-up steps ticked off for a room. */
function storage(initial: Record<string, string> = {}) {
  const kept = new Map(Object.entries(initial));
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  });
  return kept;
}
const blocked = () => {
  const refuse = () => {
    throw new Error("SecurityError");
  };
  vi.stubGlobal("localStorage", { getItem: refuse, setItem: refuse, removeItem: refuse });
};
afterEach(() => vi.unstubAllGlobals());

describe("Open to zones", () => {
  it("is off until it is chosen, and keeps nothing once it is off again", () => {
    const kept = storage();
    expect(openToZones()).toBe(false);
    setOpenToZones(true);
    expect(openToZones()).toBe(true);
    setOpenToZones(false);
    expect(openToZones()).toBe(false);
    expect(kept.has(OPEN_TO_ZONES_KEY)).toBe(false);
  });
  it("is off where the browser keeps nothing", () => {
    blocked();
    expect(() => setOpenToZones(true)).not.toThrow();
    expect(openToZones()).toBe(false);
  });
});

describe("the set-up steps ticked off for a room", () => {
  it("are each room's own", () => {
    storage();
    saveTicks("room:", ["prime", "zone-1"]);
    expect(readTicks("room:")).toEqual(["prime", "zone-1"]);
    expect(readTicks("room:b_")).toEqual([]);
    saveTicks("room:", []);
    expect(readTicks("room:")).toEqual([]);
  });
  it("are none where something else is kept, or nothing can be", () => {
    storage({ "phase-room-checks:room:": "{not json", "phase-room-checks:room:b_": '["a", 3]' });
    expect(readTicks("room:")).toEqual([]);
    expect(readTicks("room:b_")).toEqual(["a"]);
    blocked();
    expect(() => saveTicks("room:", ["prime"])).not.toThrow();
    expect(readTicks("room:")).toEqual([]);
  });
});
