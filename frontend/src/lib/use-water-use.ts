import { useEffect, useMemo, useState } from "react";
import { numeric } from "@/lib/model";
import type { StrategyDocument } from "@/lib/operator-types";
import type { Controller, Zone } from "@/lib/types";
import { errorText } from "@/lib/utils";
import {
  growDayOf,
  growDayTotals,
  inferStart,
  mergeDays,
  resolveStart,
  zoneWaterUse,
  type GrowStart,
  type WaterRecord,
  type ZoneWaterUse,
} from "@/lib/water-use";

const DAY = 86_400_000;
/** How far back to look for the start of a grow that no schedule dates. */
const LOOKBACK_DAYS = 120;

/** A zone's water-today counters: the one the dashboard shows first, then the controller's sensor
 * and the integration's mirror of it, which can hold grow-days the first one lacks. */
function counterIds(controller: Controller, zone: Zone): string[] {
  const root = `sensor.crop_steering_${controller.room.room.prefix}zone_${zone.id}_daily_water_`;
  return [...new Set([zone.water.entityId, root + "app", root + "usage"])].filter(
    (id): id is string => !!id && !!controller.states[id],
  );
}

export interface WaterRow {
  zone: Zone;
  /** Litres by grow-day, named by the date its lights came on. */
  days: Map<string, number>;
  start: GrowStart | null;
  use: ZoneWaterUse;
}
export type WaterUse =
  /** No zone counts its water, the room says no lights-on hour, or Home Assistant isn't connected. */
  | { state: "no-counters" | "no-lights" | "offline" | "loading" }
  | { state: "error"; error: string; retry: () => void }
  | {
      state: "ready";
      rows: WaterRow[];
      today: string;
      lightsOn: number;
      source: WaterRecord["source"];
    };

/** What each of a room's zones has been given, by grow-day. `recent`: only that many days back, for a
 * page that asks about this week; without it, from the start of the grow. */
export function useWaterUse(controller: Controller, recent?: number): WaterUse {
  const room = controller.room;
  const lightsOn =
    room.settings.find((field) => field.entityId.endsWith("_lights_on_hour"))?.value ?? null;
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const today = lightsOn === null ? null : growDayOf(Date.now(), lightsOn, timeZone);
  const series = room.zones.map((zone) => ({ zone, ids: counterIds(controller, zone) }));
  const key = series.flatMap((item) => item.ids).join("|");
  const connected = ["live", "demo"].includes(controller.connection);
  const [loaded, setLoaded] = useState<{ plan: StrategyDocument | null; record: WaterRecord }>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!connected || !key || !today) return;
    let current = true;
    setError("");
    (async () => {
      const end = Date.now();
      let plan: StrategyDocument | null = null,
        start = end - (recent ?? 0) * DAY;
      if (!recent) {
        // An older integration has no schedules; the start is then inferred from the record.
        plan = await controller.operator<StrategyDocument>("strategy_get").catch(() => null);
        const starts = room.zones.map((zone) => resolveStart(plan, zone.id, today, null)?.date);
        const earliest = starts.every(Boolean) ? (starts as string[]).sort()[0] : null;
        // A day before the earliest start (the counter's level going into it), and at least the
        // eight grow-days the week and the average need; without a dated start, far enough back to
        // find where the grow began.
        start = Math.max(
          end - 400 * DAY,
          Math.min(
            end - 9 * DAY,
            earliest ? Date.parse(earliest) - 2 * DAY : end - LOOKBACK_DAYS * DAY,
          ),
        );
      }
      const record = await controller.waterRecord({ entityIds: key.split("|"), start, end });
      if (current) setLoaded({ plan, record });
    })().catch((reason) => {
      if (current) setError(errorText(reason));
    });
    return () => {
      current = false;
    };
  }, [controller.roomId, connected, key, today, recent, attempt]);
  // Today's value is the live counter; the record supplies every grow-day before it.
  const live = series.flatMap((item) => item.ids.map((id) => controller.states[id]?.state));
  const rows = useMemo(() => {
    if (!loaded || !today || lightsOn === null) return null;
    const now = Date.now();
    const zoneDays = series.map(({ zone, ids }) => ({
      zone,
      days: mergeDays(
        ...ids.map((id) => {
          const value = numeric(controller.states[id]);
          const samples = loaded.record.samples[id] ?? [];
          return growDayTotals(
            value === null ? samples : [...samples, { time: now, value }],
            lightsOn,
            timeZone,
          );
        }),
      ),
    }));
    const inferred = inferStart(
      zoneDays.map((item) => item.days),
      today,
    );
    return zoneDays.map(({ zone, days }) => {
      const start = resolveStart(loaded.plan, zone.id, today, inferred);
      return { zone, days, start, use: zoneWaterUse(days, today, start) };
    });
  }, [loaded, today, lightsOn, timeZone, key, live.join("|")]);
  if (!key) return { state: "no-counters" };
  if (!today || lightsOn === null) return { state: "no-lights" };
  if (error) return { state: "error", error, retry: () => setAttempt((count) => count + 1) };
  if (!rows) return { state: connected ? "loading" : "offline" };
  return { state: "ready", rows, today, lightsOn, source: loaded!.record.source };
}
