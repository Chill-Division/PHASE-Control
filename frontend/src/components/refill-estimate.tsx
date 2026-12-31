import { useEffect, useState } from "react";
import type { Controller, Series } from "@/lib/types";
import { levelReadings, type LevelSource } from "@/lib/tank-telemetry";
import { refillEstimate, type RefillEstimate } from "@/lib/refill-estimate";
import { readBatchStatus } from "@/lib/feed-status";
import { roomMode } from "@/lib/room-mode";
import { whileVisible } from "@/lib/live";

/** How often the estimate reads the level's history again while it shows. */
const REFRESH_MS = 10 * 60_000;
/** A little over the day it goes by: the day's first quarter-hour needs a reading before it. */
const HOURS = 25;

export interface RefillBy {
  estimate: RefillEstimate;
  /** The level it is worked out to: the reservoir's minimum, 0 without one. */
  minimum: number;
  /** Refilled by hand: when the reminder to refill comes (at `remindPct`), where one does. */
  reminder: RefillEstimate | null;
  remindPct: number | null;
  /** The controller refills it by itself (LevelSource.selfRefilling). */
  selfRefilling: boolean;
  /** The level now, %, or null without a reading. */
  current: number | null;
  /** The controller says the room's next shots would take it under its minimum (the batch status's
   * `due`), so its refill is needed now. */
  due: boolean;
  now: number;
}

/** Why nothing draws on a room's reservoir, and nothing refills it: the room is switched off, or
 * Watching only. */
export function reservoirStopped({ states, room }: Controller): "off" | "watching" | null {
  const { mode } = roomMode(states, room.room);
  return mode === "off" || mode === "watching" ? mode : null;
}

/** The reservoir's estimated refill (lib/refill-estimate), from its recorded level; null while that
 * has not been read, with no level to read, or while nothing is watered in its room. */
export function useRefillBy(
  controller: Controller,
  source: LevelSource | null,
  current: number | null,
): RefillBy | null {
  const [loaded, setLoaded] = useState<{ entityId: string; points: Series["points"] } | null>(null);
  const [tick, setTick] = useState(0);
  const entityId = source?.entityId ?? "";
  useEffect(() => whileVisible(() => setTick((value) => value + 1), REFRESH_MS), []);
  useEffect(() => {
    if (!entityId) return;
    let live = true;
    const abort = new AbortController();
    controller
      .history([entityId], HOURS, abort.signal)
      .then(([series]) => {
        if (live) setLoaded({ entityId, points: series?.points ?? [] });
      })
      .catch(() => {
        if (live) setLoaded({ entityId, points: [] });
      });
    return () => {
      live = false;
      abort.abort();
    };
  }, [controller.roomId, controller.connection, entityId, tick]);
  if (!source || loaded?.entityId !== entityId || reservoirStopped(controller)) return null;
  const now = Date.now();
  const minimum = source.minPct ?? 0;
  const readings = levelReadings(loaded.points, source);
  const remindPct = source.remindPct;
  return {
    estimate: refillEstimate(readings, current, minimum, now),
    minimum,
    reminder:
      remindPct !== null && current !== null && current > remindPct
        ? refillEstimate(readings, current, remindPct, now)
        : null,
    remindPct,
    selfRefilling: source.selfRefilling,
    current,
    due: readBatchStatus(controller.states, controller.room.room.prefix)?.due === true,
    now,
  };
}

/** Its refill is needed now. The estimate says so, or the level reads at or under its minimum, or the
 * room's next shots would take it under. A room held there all day has hardly used any, and then the
 * estimate alone can't tell. */
export function refillNow({ estimate, minimum, current, due, now }: RefillBy): boolean {
  return (
    due || (current !== null && current <= minimum) || (estimate.at !== null && estimate.at <= now)
  );
}
