import { heartbeatOf } from "./controller-health";
import { descriptor, resolve, roomActiveId, roomIsActive, setupWait } from "./model";
import type { Change, Room, RoomStatus, States } from "./types";

/** How a room runs, in one choice instead of two switches: Steering (the room on and its watering
 * on), Watching only (on, but its engine switch off: the probes are read and the phases followed,
 * no valve opens) or Room off (nothing growing). Null: its switches can't be read. */
export type RoomMode = "steering" | "watching" | "off";

export const MODE_WORDS: Record<RoomMode, { label: string; text: string }> = {
  steering: { label: "Steering", text: "Waters each zone by its targets. The normal way to run." },
  // Watching only and Room off both stop a refill under way and start none (the controller's
  // _batch_interrupted and _batch_refusal).
  watching: {
    label: "Watching only",
    text: "Reads the probes and follows the phases, but opens no valve. A refill under way stops, and none starts. For maintenance, or a flush by hand. Not an emergency stop.",
  },
  off: {
    label: "Room off",
    text: "Nothing growing. No watering, no refills and no alerts, except a hardware hold (CS-301). Back on within a day, it carries on where it was. After longer, a fresh run starts.",
  },
};

/** Steering by its switches, yet watering nothing: held (a fault, a setup change waiting, a strategy
 * hold) or its controller silent. The mode then says "Steering · on hold", not a plain Steering over
 * a room that is not watering (a grow, 2026-10-19). */
export function onHold(mode: RoomMode | null, tone: RoomStatus["tone"]): boolean {
  return mode === "steering" && (tone === "stopped" || tone === "stale");
}

/** The room's engine switch, as the controller reports it, else as setup recorded it. */
export function engineFlag(states: States, room: Room): string | null {
  const beat = heartbeatOf(states, room.prefix);
  const flag = beat?.attributes.enable_flag ?? descriptor(states, room)?.attributes.enable_flag;
  return typeof flag === "string" && /^(switch|input_boolean)\./.test(flag) ? flag : null;
}

export interface ModeState {
  mode: RoomMode | null;
  /** The room's on/off switch; null on a room without one (it is then always on). */
  roomActiveEntity: string | null;
  engineEntity: string | null;
  engineOn: boolean | null;
  /** When the controller takes on a saved setup change it has not yet: Steering waits for it. */
  waitingSetup: string | null;
}

export function roomMode(states: States, room: Room): ModeState {
  const activeId = roomActiveId(room);
  const roomActiveEntity = states[activeId] ? activeId : null;
  const engineEntity = engineFlag(states, room);
  const engine = engineEntity ? states[engineEntity]?.state : undefined;
  const engineOn = engine === "on" ? true : engine === "off" ? false : null;
  const mode: RoomMode | null = !roomIsActive(states, room)
    ? "off"
    : engineOn === true
      ? "steering"
      : engineOn === false
        ? "watching"
        : null;
  return {
    mode,
    roomActiveEntity,
    engineEntity,
    engineOn,
    waitingSetup: setupWait(states, room),
  };
}

/** The writes that take a room from how it runs now to `target`, with their before and after. */
export function modeChanges(
  state: ModeState,
  target: RoomMode,
  name: string,
): { change: Change; label: string; before: string; after: string }[] {
  const items: { change: Change; label: string; before: string; after: string }[] = [];
  const roomOn = state.mode !== "off";
  if (target === "off") {
    if (roomOn && state.roomActiveEntity)
      items.push({
        change: { entityId: state.roomActiveEntity, value: false },
        label: `${name} room`,
        before: "On",
        after: "Off",
      });
    return items;
  }
  if (!roomOn && state.roomActiveEntity)
    items.push({
      change: { entityId: state.roomActiveEntity, value: true },
      label: `${name} room`,
      before: "Off",
      after: "On",
    });
  const wantOn = target === "steering";
  if (state.engineEntity && state.engineOn !== wantOn)
    items.push({
      change: { entityId: state.engineEntity, value: wantOn },
      label: `${name} watering`,
      before: state.engineOn ? "On" : state.engineOn === false ? "Off" : "Unknown",
      after: wantOn ? "On" : "Off",
    });
  return items;
}
