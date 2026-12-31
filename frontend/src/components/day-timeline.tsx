import { useEffect, useRef, useState, type ReactNode } from "react";
import { number, time as clock } from "@/components/dashboard";
import { readHeartbeat } from "@/lib/controller-health";
import {
  alignBands,
  appendLive,
  changedBy,
  changeSentence,
  compareDays,
  duration,
  earlierDays,
  earlierEntities,
  earlierTraces,
  growDay,
  joinRows,
  dayDryback,
  morningDryback,
  nextShot,
  laneStop,
  openSeconds,
  peopleByUser,
  phaseAt,
  phaseBands,
  phaseTargets,
  reachedHour,
  readings,
  recordedGaps,
  riseSince,
  setpointChanges,
  setpointSteps,
  stoppedTargets,
  timelineEntities,
  typicalDay,
  stoppedText,
  unprojected,
  valveShots,
  zoneBlocks,
  type Block,
  type Comparison,
  type DayTrace,
  type GrowDay,
  type LogbookEntry,
  type NextShot,
  type PhaseBand,
  type Reading,
  type SetpointChange,
  type Shot,
  type Span,
  type TargetStep,
  type TimelineRow,
  type TimelineRows,
  type TypicalPoint,
} from "@/lib/day-timeline";
import { descriptor, numeric, oneValveRoom, roomStatus } from "@/lib/model";
import { runningShot } from "@/lib/overview-words";
import {
  buildPlanningCurve,
  dryRates,
  projectFrom,
  smoothRecorded,
  type PlanningPhaseId,
} from "@/lib/planning-curve";
import { buildSetpointPreview } from "@/lib/setpoint-preview";
import { settingWords } from "@/lib/setting-words";
import { waitingText } from "@/lib/waiting-for";
import type { Controller, Setting, Zone } from "@/lib/types";
import { errorText } from "@/lib/utils";
import {
  estimatePercent,
  estimateRuntime,
  flowInputs,
  waterParameters,
} from "@/lib/water-delivery";
import { plantText, useWaterView, type WaterView } from "@/lib/water-view";

const HELD: Record<Block["kind"], string> = {
  cap: "daily water limit reached",
  block: "blocked",
  hold: "held",
};
/** Each phase's target, named as its setting is (setting-words). */
export const TARGETS: Record<string, string> = {
  P0: "Dries back to", // a level worked out from the dryback target, not the setting itself
  P1: settingWords("p1_target_vwc")!.short,
  P2: settingWords("p2_vwc_threshold")!.short,
  P3: "Held at", // the same, for the night: the zone dries to it and is held there
};
// A P2 level after Auto setpoints' planned stop (stoppedTargets): a floor, not a trigger.
export const STOPPED = "Maintenance stopped";
const NO_ESTIMATE: Partial<Record<NextShot["basis"], string>> = {
  firing: "a shot is running",
  late: "no P2 shot expected before lights-off at the current dry-down",
  settling: "VWC is still settling after the last shot",
  "no-dry-down": "VWC is not falling measurably",
  "no-reading": "no live VWC reading",
  "ramp-done": "the ramp is at its peak target, P2 is next",
};
export type Compare = "yesterday" | "typical" | "none";
/** What the chart draws besides today, remembered in this browser. `compared` is the comparison's
 * layer: yesterday's line, or the typical band. */
export interface Layers {
  projected: boolean;
  compared: boolean;
  targets: boolean;
  compare: Compare;
}
const LAYERS_KEY = "crop-steering-timeline-layers";
function storedLayers(): Layers {
  let saved: Partial<Layers> | null = null;
  try {
    saved = JSON.parse(localStorage.getItem(LAYERS_KEY) ?? "null");
  } catch {
    /* no storage: the defaults */
  }
  return {
    projected: saved?.projected !== false,
    compared: saved?.compared !== false,
    targets: saved?.targets !== false,
    compare:
      saved?.compare === "typical" || saved?.compare === "none" ? saved.compare : "yesterday",
  };
}
export interface Change extends SetpointChange {
  /** The setting's short name, "Maintenance trigger". */
  name: string;
  unit: string;
  zoneId?: number;
  /** The zone's name, or the room's for a room-wide setting. */
  place: string;
  /** Who made the change (changedBy); null when that is not known. */
  by: string | null;
}
interface Projection {
  points: (Reading & { phase: string })[];
  shots: {
    time: number;
    phase: string;
    size: number | null;
    emergency: boolean;
    /** A shot of P1's additional runoff, past the peak. */
    runoff?: boolean;
  }[];
}
export interface Lane {
  zone: Zone;
  bands: PhaseBand[];
  shots: Shot[];
  blocks: Block[];
  points: Reading[];
  /** Where today's VWC has no line (`recordedGaps`). */
  gaps: Span[];
  changes: Change[];
  phase: string | null;
  since: number | null;
  /** In P2, the threshold the estimate dries down to. */
  target: number | null;
  next: NextShot;
  /** Why this zone is not being watered at all, if it is not. */
  stopped: string | null;
  p1Shots: number;
  /** The water `seconds` of the valve gives at the configured flow, as Water today reads
   * (Settings): the zone's litres, or each plant's mL. Null without the flow. */
  water: (seconds: number) => number | null;
  /** The same for a shot of `percent` of the substrate, one still to come. */
  sized: (percent: number | null) => number | null;
  view: WaterView;
  /** What the controller aims at, phase by phase: as recorded, then along the projection. */
  targets: TargetStep[];
  projection: Projection | null;
  /** The grow-day before today, and every earlier one there is to compare (latest first). */
  yesterday: DayTrace | null;
  past: DayTrace[];
  typical: TypicalPoint[];
  comparison: Comparison | null;
  /** The P1 target, and when today first reached it (hours since lights-on). */
  level: number | null;
  reached: number | null;
  /** Valve-open seconds today, until now. */
  seconds: number;
  dryback: number | null;
  /** Overnight, how far the zone has dried since today's peak: what the P3 dryback target reads. */
  overnight: { dryback: number; peak: number } | null;
  drybackTarget: number | null;
  /** P0's additional dryback, the target of the P0 figure. */
  p0Target: number | null;
  /** The peak VWC target and the maintenance trigger, as the controller reads them now. */
  peakTarget: number | null;
  triggerTarget: number | null;
  /** Rooms & hardware was saved after the day compared with began. */
  setupNote: string | null;
  /** What the lane line ends with: why the zone is not watered, or held, or how old the last report
   * is. */
  status: string | null;
}
/** Earlier grow-days as loaded: per zone, each day's trace, yesterday first (null where there is
 * nothing to compare), and the room's setup revision as each day began. */
export interface Earlier {
  key: string;
  traces: Map<number, (DayTrace | null)[]>;
  setup: (number | null)[];
  error: string;
}
/** Past grow-days do not change, so a room's week is loaded once per grow-day and kept while the
 * page is open. */
const earlierLoads = new Map<string, Promise<TimelineRows>>();
/** Runs `tasks` two at a time; no more start once one has failed. */
async function inPairs<T>(tasks: (() => Promise<T>)[]): Promise<T[]> {
  const results: T[] = [];
  let next = 0;
  const worker = async () => {
    while (next < tasks.length) {
      const index = next++;
      try {
        results[index] = await tasks[index]();
      } catch (error) {
        next = tasks.length;
        throw error;
      }
    }
  };
  await Promise.all([worker(), worker()]);
  return results;
}
/** The seven grow-days before today: one request per day, over the transport and within the room
 * that today's use, cut where each day's lights actually came on. Null while loading. */
function useEarlierDays(controller: Controller, day: GrowDay | null, ready: boolean) {
  const { room, states } = controller;
  const ids = earlierEntities(room, states);
  const hours = {
    on: numeric(states[`number.crop_steering_${room.room.prefix}lights_on_hour`]),
    off: numeric(states[`number.crop_steering_${room.room.prefix}lights_off_hour`]),
  };
  const key =
    day && ids.entityIds.length
      ? [controller.demo, room.room.id, day.start, hours.on, hours.off, ...ids.entityIds, "|"]
          .concat(ids.attributeIds)
          .join(" ")
      : "";
  const [earlier, setEarlier] = useState<Earlier | null>(null);
  const [attempt, setAttempt] = useState(0);
  const latest = useRef({ room, ids, day, hours });
  latest.current = { room, ids, day, hours };
  const load = controller.timeline;
  useEffect(() => {
    const { room, ids, day, hours } = latest.current;
    if (!key || !ready || !day) return;
    let current = true,
      retry: number | undefined;
    let pending = earlierLoads.get(key);
    if (!pending) {
      const windows = earlierDays(day, 7, () => hours);
      pending = inPairs(
        windows.map((window) => () => load({ ...ids, start: window.start, end: window.end })),
      ).then(joinRows);
      // A page left open for days keeps only its latest few weeks.
      if (earlierLoads.size >= 4) earlierLoads.delete(earlierLoads.keys().next().value!);
      earlierLoads.set(key, pending);
      pending.catch(() => earlierLoads.delete(key));
    }
    pending.then(
      (rows) => {
        if (current)
          setEarlier({
            key,
            ...earlierTraces(rows, room, day, hours, ids.attributeIds[0]),
            error: "",
          });
      },
      (reason) => {
        if (!current) return;
        setEarlier({ key, traces: new Map(), setup: [], error: errorText(reason) });
        // A failed load is not kept: try again in a minute.
        retry = window.setTimeout(() => setAttempt((value) => value + 1), 60_000);
      },
    );
    return () => {
      current = false;
      window.clearTimeout(retry);
    };
  }, [key, ready, load, attempt]);
  return earlier?.key === key ? earlier : null;
}

/** Who made a day's setting changes, from Home Assistant's logbook: read once the changes are
 * known and again whenever another appears. Null until read; after a failed read, none, so the
 * changes show without who made them. A day still going (`end` null) is read up to now. */
function useChangeAuthors(
  controller: Controller,
  day: { start: number; end: number | null },
  changes: SetpointChange[],
): LogbookEntry[] | null {
  const ids = [...new Set(changes.map((change) => change.entityId))].sort();
  const key = changes.length
    ? [controller.roomId, day.start, changes.length, changes.at(-1)!.time, ...ids].join(" ")
    : "";
  const [read, setRead] = useState<{ key: string; entries: LogbookEntry[] } | null>(null);
  const latest = useRef({ ids, day });
  latest.current = { ids, day };
  const load = controller.logbook;
  useEffect(() => {
    if (!key) return;
    const { ids, day } = latest.current;
    let current = true;
    load({ entityIds: ids, start: day.start, end: (day.end ?? Date.now()) + 60_000 }).then(
      (entries) => current && setRead({ key, entries }),
      () => current && setRead({ key, entries: [] }),
    );
    return () => {
      current = false;
    };
  }, [key, load]);
  return read?.key === key ? read.entries : null;
}

/** The selected room's grow-day on one time axis: lights, each zone's phases, every shot, what held
 * a zone back and every setpoint change, as recorded; then the rest of the day as projected, the
 * target for each phase, and yesterday's day (or a typical one) to compare with. Today is downloaded
 * once when the page opens and live updates extend it; the earlier days are downloaded once. */
/** The selected room's grow-day as recorded so far: today downloaded once, live updates extending
 * it, the seven days before it, and the layers the chart draws, remembered in this browser. */
export function useDayData(controller: Controller) {
  const [, tick] = useState(0);
  useEffect(() => {
    // The clock moves between live updates, and a quiet controller sends none.
    const timer = window.setInterval(() => tick((value) => value + 1), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  const [layers, setLayers] = useState(storedLayers);
  const change = (next: Partial<Layers>) => {
    const merged = { ...layers, ...next };
    setLayers(merged);
    try {
      localStorage.setItem(LAYERS_KEY, JSON.stringify(merged));
    } catch {
      /* The choice still applies on this page. */
    }
  };
  const { room, states } = controller;
  const now = Date.now();
  const prefix = room.room.prefix;
  const day = growDay(
    numeric(states[`number.crop_steering_${prefix}lights_on_hour`]),
    numeric(states[`number.crop_steering_${prefix}lights_off_hour`]),
    now,
  );
  const entities = timelineEntities(room, states);
  const key = day
    ? [room.room.id, day.start, ...entities.entityIds, "|", ...entities.attributeIds].join(" ")
    : "";
  const ready = controller.connection === "live" || controller.connection === "demo";
  const demo = controller.demo;
  const [data, setData] = useState<{ key: string; rows: TimelineRows } | null>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const latest = useRef({ states, entities, day });
  latest.current = { states, entities, day };
  // The demo's day is drawn whole from its states, so a change made to them draws it again.
  const drawn = demo ? states : null;
  const load = controller.timeline;
  const earlier = useEarlierDays(controller, day, ready);
  useEffect(() => {
    const { entities: ids, day: today } = latest.current;
    if (!key || !ready || !today || !ids.entityIds.length) return;
    let current = true;
    setError("");
    const request = { ...ids, start: today.start, end: Date.now() };
    load(request).then(
      (rows) => {
        if (current)
          setData({ key, rows: demo ? rows : appendLive(rows, latest.current.states, request) });
      },
      (reason) => {
        if (current) setError(errorText(reason));
      },
    );
    return () => {
      current = false;
    };
  }, [key, ready, retry, load, demo, drawn]);
  useEffect(() => {
    if (demo) return;
    setData((held) => {
      if (!held || held.key !== key) return held;
      const rows = appendLive(held.rows, states, latest.current.entities);
      return rows === held.rows ? held : { key, rows };
    });
  }, [states, key, demo]);
  const rows = data?.key === key ? data.rows : null;
  const newest = rows
    ? Math.max(...Object.values(rows).map((list) => list.at(-1)?.time ?? -Infinity))
    : -Infinity;
  const age = Number.isFinite(newest) ? now - newest : null;
  return {
    day,
    entities,
    ready,
    rows,
    error,
    retry: () => setRetry((value) => value + 1),
    earlier,
    now,
    age,
    layers,
    change,
  };
}

export type DayData = ReturnType<typeof useDayData>;
export type Lanes = ReturnType<typeof useLanes>;
/** Today's lanes once the day's history is in, else null: the hook runs only when it can. */
export function WithLanes({
  controller,
  data,
  children,
}: {
  controller: Controller;
  data: DayData;
  children: (lanes: Lanes | null) => ReactNode;
}) {
  return data.day && data.rows ? (
    <LanesOf controller={controller} data={data}>
      {children}
    </LanesOf>
  ) : (
    children(null)
  );
}
function LanesOf({
  controller,
  data,
  children,
}: {
  controller: Controller;
  data: DayData;
  children: (lanes: Lanes) => ReactNode;
}) {
  const { day, rows, entities, now, earlier, layers } = data;
  return children(useLanes(controller, day!, rows!, entities, now, earlier, layers));
}

/** Each zone's grow-day, as the chart and the Overview draw it: its phases, shots, holds and
 * readings so far, the rest of the day as projected, its targets, and the day to compare with;
 * with the day's events in order and each zone's line of how it tracks. */
export function useLanes(
  controller: Controller,
  day: GrowDay,
  rows: TimelineRows,
  entities: ReturnType<typeof timelineEntities>,
  now: number,
  earlier: Earlier | null,
  layers: Layers,
) {
  const { room, states } = controller;
  const shared = oneValveRoom(states, room.room);
  const { view } = useWaterView();
  const decisions = rows[entities.attributeIds[0]] ?? [];
  const found = setpointChanges(rows, settingIds(controller), day.start, now);
  const authors = useChangeAuthors(controller, { start: day.start, end: null }, found);
  const changes = namedChanges(controller, found, authors);
  const settingId = (zone: Zone, key: string) => {
    // Like the controller: the zone's own setpoint when it has one, else the room's.
    const own = `number.crop_steering_${room.room.prefix}zone_${zone.id}_${key}`;
    return states[own] ? own : `number.crop_steering_${room.room.prefix}${key}`;
  };
  const read = (zone: Zone, key: string) => numeric(states[settingId(zone, key)]);
  const hourOf = (time: number) => (time - day.start) / 3_600_000;
  const length = hourOf(day.end),
    photoperiod = hourOf(day.lightsOff);
  const beat = readHeartbeat(states[`sensor.crop_steering_${room.room.prefix}ai_heartbeat`], now);
  // The room's line: every hold the controller has on the room, which each zone's line follows.
  const status = roomStatus(states, room.room, now);
  const revision = descriptor(states, room.room)?.attributes.setup_revision;
  const lanes = room.zones.map((zone): Lane => {
    // Whose settings the zone is watered by. On one valve that is the first zone's, for every zone,
    // as the controller does it (_valve_group): the others' own peak target and trigger are never
    // used. A grow, 13 Dec 2026: one zone's card drew its own Peak 94 and Trigger 79 while the room
    // ran on the first zone's 84.1% and 56.9%.
    const owner = shared ? (room.zones[0] ?? zone) : zone;
    const ids = entities.zones.find((item) => item.id === zone.id);
    const { shots, bands, blocks } = zoneRecord(rows, decisions, ids, zone.id, day.start, now);
    const points = ids?.vwc ? readings(rows[ids.vwc], day.start, now) : [];
    const gaps = ids?.vwc ? recordedGaps(rows[ids.vwc], day.start, now) : [];
    const water = waterParameters(controller, zone.id);
    const timing = owner === zone ? water : waterParameters(controller, owner.id);
    // The phase now is the band that reaches now: none while the sensor is unreadable.
    const last = bands.at(-1);
    const phase = last && last.end >= now ? last.phase : null;
    const since = phase ? last!.start : null;
    const planned = room.strategy.engaged;
    // The zone's target (model.ts) is what the controller compares with in its phase, the plan's
    // while one runs; a plan's timing is its own, so P0 and P1 are not estimated under one.
    const phaseTarget = (key: string) =>
      owner.phase === phase ? owner.target.value : read(owner, key);
    const target = phase === "P2" ? phaseTarget("p2_vwc_threshold") : null;
    // What stops the zone's routine shots: the room's holds (its status line's), then its own.
    const stopped = laneStop(room, zone, status, shared);
    const ramp = phase === "P1" ? phaseTarget("p1_target_vwc") : null;
    const ceiling =
      ramp === null ? null : Math.min(ramp, read(owner, "field_capacity") ?? Infinity);
    // P1's additional runoff, as the controller says it: a runoff shot still to come past the peak, and
    // how much of it is left (none, or nothing said, without it).
    const said = phase === "P1" && zone.waiting?.conditions ? zone.waiting.conditions : [];
    const runoffShot = said.find((item) => item.rule === "p1_runoff");
    const runoffLeft = runoffShot?.runoff_left ?? null;
    const held = blocks.at(-1)?.open ? blocks.at(-1)! : null;
    const p1Shots = shots.filter(
      (shot) => (shot.phase ?? phaseAt(bands, shot.start)) === "P1",
    ).length;
    const next: NextShot = stopped
      ? { at: null, basis: "unknown" }
      : nextShot(
          {
            phase,
            since,
            held,
            lastShot: shots.at(-1) ?? null,
            points,
            vwc: zone.vwc.value,
            threshold: target,
            ceiling,
            runoff: runoffShot !== undefined,
            interval: planned ? null : timing.p1_time_between_shots,
            maxWait: planned ? null : read(owner, "p0_maximum_wait_time"),
          },
          day,
          now,
        );
    // Targets resolve as the controller's do: the zone's setpoint, else the room's, else the plan's
    // snapshot while one is armed. The dryback target is the steering mode's.
    const preview = buildSetpointPreview(room, states, owner.id, {}).saved;
    const parameters: Record<string, number> = {
      ...preview.parameters,
      // P0's additional dryback is the controller's 3% when the setting is missing.
      p0_dryback_drop_percent: Number.isFinite(preview.parameters.p0_dryback_drop_percent)
        ? preview.parameters.p0_dryback_drop_percent
        : 3,
    };
    const setpoint = setpointSteps(
      rows,
      parameters,
      (key) =>
        key !== "dryback_target"
          ? settingId(owner, key)
          : preview.mode && settingId(owner, `${preview.mode.toLowerCase()}_dryback_target`),
      planned,
    );
    const traces = earlier?.traces.get(zone.id) ?? [];
    const yesterday = traces[0] ?? null;
    const past = traces.filter((trace): trace is DayTrace => trace !== null);
    const today = smoothRecorded(points).map((point) => ({ ...point, hour: hourOf(point.time) }));
    // The rest of the day from the latest reading, on the zone's own dry-down (today and the three
    // grow-days before), by the rules the plan graph's projected day runs. Nothing is claimed for
    // a zone the controller is not watering.
    const newest = points.at(-1);
    const open = shots.at(-1)?.open ? shots.at(-1)! : null;
    const p0 = bands.find((band) => band.phase === "P0");
    const peak = p0 && points.filter((point) => point.time >= p0.start).map((point) => point.value);
    // P3 holds its dryback from the day's peak, as the controller measures it.
    const dayPeak = dayDryback(points, day.start, zone.vwc.value)?.peak ?? null;
    const projected =
      stopped || !phase || !newest || zone.vwc.value === null
        ? null
        : projectFrom(
            buildPlanningCurve(parameters, 0, photoperiod),
            parameters,
            {
              // A shot that is running lifts it from now, not from the last reading.
              hour: hourOf(open ? now : newest.time),
              phase: phase as PlanningPhaseId,
              since: hourOf(since!),
              value: newest.value,
              p1Shots,
              lastShot: shots.length ? hourOf(shots.at(-1)!.end) : null,
              peak: phase === "P0" && peak?.length ? Math.max(...peak) : null,
              dayPeak,
              runoffLeft,
              running: open && {
                size: runningShot(
                  open.phase ?? phase,
                  p1Shots,
                  planned ? waterParameters(controller, owner.id, parameters) : timing,
                  zone.waiting?.ecSizing,
                ).percent,
                shown: riseSince(points, open.start),
              },
            },
            {
              rates: dryRates(
                [today, ...past.slice(0, 3).map((trace) => trace.points)],
                photoperiod,
              ),
              retention: zone.auto?.gain ?? null,
              end: length,
            },
          );
    const time = (hour: number) => Math.round(day.start + hour * 3_600_000);
    const projection = projected && {
      points: projected.points.map((point) => ({ ...point, time: time(point.hour) })),
      shots: projected.shots.map((shot) => ({
        time: time(shot.hour),
        phase: shot.phase,
        size: shot.size,
        emergency: !!shot.emergency,
        runoff: !!shot.runoff,
      })),
    };
    // Past targets follow the recorded phases, later ones the projected.
    const ahead: PhaseBand[] = [];
    for (const point of projection?.points ?? []) {
      const at = Math.max(point.time, now),
        band = ahead.at(-1);
      if (band?.phase === point.phase) band.end = at;
      else {
        if (band) band.end = at;
        ahead.push({ phase: point.phase, start: at, end: at });
      }
    }
    const compared =
      layers.compare === "typical"
        ? past.length >= 3
          ? past
          : []
        : layers.compare === "yesterday" && yesterday
          ? [yesterday]
          : [];
    const level = Number.isFinite(parameters.p1_target_vwc) ? parameters.p1_target_vwc : null;
    const hour = hourOf(now);
    const moved = earlier?.setup.filter(
      (value, index) =>
        typeof revision === "number" &&
        value !== null &&
        value !== revision &&
        traces[index] &&
        compared.includes(traces[index]!),
    ).length;
    return {
      zone,
      bands,
      shots,
      blocks,
      points,
      gaps,
      changes: changes.filter((change) => change.zoneId === zone.id),
      phase,
      since,
      target,
      stopped,
      next,
      p1Shots,
      water: waterOf(water, view),
      sized: (percent) => {
        const given = estimatePercent(water, percent).effective;
        return (view === "plant" ? given?.mlPerPlant : given?.zoneL) ?? null;
      },
      view,
      targets: stoppedTargets(
        phaseTargets([...bands, ...ahead.filter((band) => band.end > band.start)], setpoint, [
          ...points,
          ...(projection?.points ?? []),
        ]),
        owner.auto?.state === "tracking" ? owner.auto.p2Stop : null,
        day,
      ),
      projection,
      yesterday,
      past,
      typical: layers.compare === "typical" && past.length >= 3 ? typicalDay(past) : [],
      comparison: compareDays(compared, hour, zone.vwc.value, level),
      level,
      reached: level === null ? null : reachedHour(today, level),
      seconds: openSeconds(shots, day.start, hour),
      dryback: p0 ? morningDryback(points, p0) : null,
      overnight: phase === "P3" ? dayDryback(points, day.start, zone.vwc.value) : null,
      drybackTarget: Number.isFinite(parameters.dryback_target) ? parameters.dryback_target : null,
      p0Target: parameters.p0_dryback_drop_percent,
      peakTarget: Number.isFinite(parameters.p1_target_vwc) ? parameters.p1_target_vwc : null,
      triggerTarget: Number.isFinite(parameters.p2_vwc_threshold)
        ? parameters.p2_vwc_threshold
        : null,
      setupNote: !moved
        ? null
        : layers.compare === "yesterday"
          ? "Rooms & hardware saved since yesterday, so its probe may have differed"
          : `${moved} of ${compared.length} days before the last Rooms & hardware save`,
      status:
        unprojected(stopped, beat.at, now) ??
        (next.basis === "held" && held
          ? `${HELD[held.kind]} (${held.text})`
          : waitingLine(zone, phase, next.basis === "dry-down" ? next.at : null, target) ||
            (next.basis === "night" ? overnightText(day) : null)),
    };
  });
  const roomChanges = changes.filter((change) => change.zoneId === undefined);
  const events = dayEvents(lanes, roomChanges, day);
  const lines = lanes.map((lane) => ({
    lane,
    ...tracking(lane, day, now, layers.compare, earlier),
  }));
  return { lanes, roomChanges, events, lines };
}

/** A past grow-day's record does not change: each is loaded once while the page is open. */
const pastLoads = new Map<string, Promise<TimelineRows>>();
/** The grow-day before today, from its lights-on to today's, with the events Earlier today lists
 * for today: phase changes, shots, holds and setting changes with who made them, oldest first.
 * Loaded the first time it is `wanted`. `events` is null while it is not, while it loads, and
 * after a failed load (`error`). */
export function useYesterday(controller: Controller, data: DayData, wanted: boolean) {
  const { room, states } = controller;
  const { view } = useWaterView();
  const prefix = room.room.prefix;
  const hours = {
    on: numeric(states[`number.crop_steering_${prefix}lights_on_hour`]),
    off: numeric(states[`number.crop_steering_${prefix}lights_off_hour`]),
  };
  const day = (data.day && earlierDays(data.day, 1, () => hours)[0]) || null;
  const { entities, ready } = data;
  const key =
    day && entities.entityIds.length
      ? [controller.demo, room.room.id, day.start, day.end, ...entities.entityIds, "|"]
          .concat(entities.attributeIds)
          .join(" ")
      : "";
  const [loaded, setLoaded] = useState<{ key: string; rows: TimelineRows | null; error: string }>();
  const [attempt, setAttempt] = useState(0);
  const latest = useRef({ entities, day });
  latest.current = { entities, day };
  const load = controller.timeline;
  useEffect(() => {
    const { entities: ids, day } = latest.current;
    if (!key || !wanted || !ready || !day) return;
    let current = true;
    let pending = pastLoads.get(key);
    if (!pending) {
      pending = load({ ...ids, start: day.start, end: day.end });
      // A page left open for days keeps only its latest few.
      if (pastLoads.size >= 4) pastLoads.delete(pastLoads.keys().next().value!);
      pastLoads.set(key, pending);
      pending.catch(() => pastLoads.delete(key));
    }
    pending.then(
      (rows) => current && setLoaded({ key, rows, error: "" }),
      (reason) => current && setLoaded({ key, rows: null, error: errorText(reason) }),
    );
    return () => {
      current = false;
    };
  }, [key, wanted, ready, load, attempt]);
  const read = loaded?.key === key ? loaded : null;
  // Worked out only while it is shown: the page redraws with every live update.
  const rows = (wanted && read?.rows) || null;
  const found =
    rows && day ? setpointChanges(rows, settingIds(controller), day.start, day.end) : [];
  const authors = useChangeAuthors(
    controller,
    { start: day?.start ?? 0, end: day?.end ?? 0 },
    found,
  );
  const changes = namedChanges(controller, found, authors);
  const decisions = rows?.[entities.attributeIds[0]] ?? [];
  const lanes =
    rows && day
      ? room.zones.map((zone) => {
          const ids = entities.zones.find((item) => item.id === zone.id);
          const record = zoneRecord(rows, decisions, ids, zone.id, day.start, day.end);
          return {
            zone,
            bands: record.bands,
            // The day ended at today's lights-on: a shot or a hold still going then ended there.
            shots: record.shots.map((shot) => ({ ...shot, open: false })),
            blocks: record.blocks.map((block) => ({ ...block, open: false })),
            changes: changes.filter((change) => change.zoneId === zone.id),
            water: waterOf(waterParameters(controller, zone.id), view),
            view,
          };
        })
      : [];
  return {
    day,
    events:
      rows && day
        ? dayEvents(
            lanes,
            changes.filter((change) => change.zoneId === undefined),
            day,
          )
        : null,
    error: wanted ? (read?.error ?? "") : "",
    retry: () => setAttempt((value) => value + 1),
  };
}

/** Every setting the day timeline follows: the room's, and each zone's own. */
const settingIds = (controller: Controller) =>
  controller.room.settings.map((setting) => setting.entityId);
/** Setting changes as the events list them: the setting's short name and unit, the zone or room it
 * belongs to, and who made it, once the logbook has said (`authors`). */
function namedChanges(
  controller: Controller,
  found: SetpointChange[],
  authors: LogbookEntry[] | null,
): Change[] {
  const { room, states } = controller;
  const settings = new Map(room.settings.map((setting) => [setting.entityId, setting]));
  const people = peopleByUser(states, controller.viewer);
  return found.map((change): Change => {
    const setting = settings.get(change.entityId) as Setting;
    const zone = room.zones.find((item) => item.id === setting.zoneId);
    return {
      ...change,
      name: setting.short ?? setting.label,
      unit: setting.unit,
      zoneId: setting.zoneId,
      place:
        setting.zoneId === undefined ? room.room.name : (zone?.name ?? `Zone ${setting.zoneId}`),
      by: authors && changedBy(change, authors, people),
    };
  });
}
/** A zone's record over a window: its valve's shots, named by the controller's decisions, its
 * phases (aligned to those shots) and what held it back. */
function zoneRecord(
  rows: TimelineRows,
  decisions: TimelineRow[],
  ids: { phase: string; valve: string | null } | undefined,
  zoneId: number,
  from: number,
  to: number,
) {
  const shots = valveShots(ids?.valve ? rows[ids.valve] : [], decisions, zoneId, from, to);
  return {
    shots,
    bands: alignBands(phaseBands(ids && rows[ids.phase], from, to), shots),
    blocks: zoneBlocks(decisions, zoneId, from, to),
  };
}
/** The water `seconds` of a zone's valve gives at its configured flow, as Water today reads it:
 * the zone's litres, or each plant's mL. Null without the flow. */
function waterOf(water: ReturnType<typeof waterParameters>, view: WaterView) {
  return (seconds: number) => {
    const given = estimateRuntime(flowInputs(water), seconds).requested;
    return (view === "plant" ? given?.mlPerPlant : given?.zoneL) ?? null;
  };
}

/** What the controller waits for, by its own thresholds against the readings now, with this chart's
 * estimate of the next maintenance shot beside them, and the level that estimate is timed to. Only
 * for the phase this lane is in. */
function waitingLine(
  zone: Zone,
  phase: string | null,
  shotEstimate: number | null,
  shotLevel: number | null = null,
): string {
  const text =
    zone.waiting && zone.phase === phase
      ? waitingText(zone.waiting, {
          number: (value) => number(value),
          clock,
          shotEstimate,
          shotLevel,
        })
      : "";
  return text && `next: ${text}`;
}
/** P3's shots, as Coming up lists them: those holding the dryback at its target, and the rescues. */
const overnightText = (day: GrowDay) =>
  `only dryback hold and rescue shots overnight, until ${clock(day.end)}`;
export function nextText(lane: Lane, day: GrowDay): string {
  const { next } = lane;
  if (lane.stopped) return stoppedText(lane.stopped);
  const held = lane.blocks.at(-1);
  if (next.basis === "held" && held) return `${HELD[held.kind]} (${held.text})`;
  const waiting = waitingLine(lane.zone, lane.phase, null);
  if (waiting) return waiting;
  if (next.basis === "night") return overnightText(day);
  if (next.at !== null)
    switch (next.basis) {
      case "dry-down":
        return `next shot ≈ ${clock(next.at)} (estimate)`;
      case "due":
        return `next shot due now (VWC at or under ${number(lane.target)}%)`;
      case "p1-interval":
        return `next shot ≈ ${clock(next.at)} (P1 interval)`;
      case "p0-wait":
        // A zone still at its peak when P1 starts gets no ramp shot (decide()).
        return `P1 starts by ${clock(next.at)} at the latest, with a ramp shot unless moisture is still at the peak target`;
    }
  return `no estimate: ${NO_ESTIMATE[next.basis] ?? "not enough to go on"}`;
}
const signed = (value: number, digits = 1) => {
  const shown = number(Math.abs(value), digits);
  return Number(shown) === 0 ? "±0" : `${value > 0 ? "+" : "−"}${shown}`;
};
/** The lane's line: how today is tracking, in numbers, against yesterday or the typical day. */
export function tracking(
  lane: Lane,
  day: GrowDay,
  now: number,
  compare: Compare,
  earlier: Earlier | null,
): { now: string; rest: string } {
  const who = compare === "typical" ? "typical" : "yesterday";
  const at = (hour: number) => clock(day.start + hour * 3_600_000);
  const vwc = lane.zone.vwc.value;
  const parts = [
    lane.phase ?? "phase unavailable",
    vwc === null ? "VWC now unavailable" : `${number(vwc)}% now`,
  ];
  const then = compare === "none" ? null : lane.comparison;
  if (compare !== "none")
    parts.push(
      !earlier
        ? "loading earlier days…"
        : earlier.error
          ? "earlier days did not load"
          : !then
            ? compare === "typical"
              ? "too few recorded days for a typical one"
              : "no recorded day to compare"
            : then.vwc === null
              ? `${who} at ${clock(now)} not recorded`
              : `${signed(then.vwc)} pts vs ${who} at ${clock(now)}`,
    );
  // Against today's P1 target on both days: a supervisor can move it overnight.
  if (lane.level !== null) {
    const target = `${TARGETS.P1} ${number(lane.level)}%`;
    const missed =
      who === "yesterday" ? " (yesterday did not reach it)" : " (not reached on a typical day)";
    if (lane.reached !== null) {
      const gap = then?.reached == null ? null : Math.round((lane.reached - then.reached) * 60);
      parts.push(
        `${target} reached ${at(lane.reached)}${
          !then
            ? ""
            : gap === null
              ? missed
              : gap === 0
                ? ` (same time as ${who})`
                : ` (${Math.abs(gap)} min ${gap > 0 ? "later" : "earlier"}${who === "typical" ? " than typical" : ""})`
        }`,
      );
    } else
      parts.push(
        `${target} ${lane.phase === "P0" || lane.phase === "P1" ? "not reached yet" : "not reached today"}${!then ? "" : then.reached !== null ? ` (${who} ${at(then.reached)})` : missed}`,
      );
  }
  const water = (seconds: number) => (seconds > 0 ? lane.water(seconds) : 0);
  const used = water(lane.seconds),
    before = then && water(then.seconds);
  parts.push(
    used !== null
      ? `≈${amount(lane, used)} so far${before != null ? ` (${signedAmount(lane, used - before)})` : ""}`
      : `${duration(lane.seconds * 1000)} of watering so far${then ? ` (${signed((lane.seconds - then.seconds) / 60, 0)} min)` : ""}`,
  );
  // Overnight, the dryback the P3 target is about: from today's peak. The morning's P0 figure is
  // measured from the lights-on reading instead, against P0's own additional dryback.
  if (lane.overnight && lane.drybackTarget !== null)
    parts.push(
      `P3 dryback ${number(lane.overnight.dryback)}% of ${number(lane.drybackTarget)}% from today’s ${number(lane.overnight.peak)}% peak`,
    );
  else if (lane.dryback !== null && lane.p0Target !== null)
    parts.push(`P0 dryback ${number(lane.dryback)}% of ${number(lane.p0Target)}%`);
  const [phase, vwcNow, ...more] = [...parts, lane.setupNote, lane.status].filter(Boolean);
  return { now: `${phase} · ${vwcNow}`, rest: more.join(" · ") };
}
export function changeText(change: Change): string {
  return `${clock(change.time)} · ${change.place} · ${changeSentence(change.name, change.unit, change.from, change.to, change.by)}`;
}
/** Water as the lane gives it: "1.6 L" for the zone, or "400 mL per plant". */
export function amount(lane: Pick<Lane, "view">, value: number): string {
  return lane.view === "plant" ? `${plantText(value)} per plant` : `${number(value)} L`;
}
/** A difference in it, against yesterday or the typical day: "+0.4 L", "−120 mL". */
function signedAmount(lane: Lane, value: number): string {
  if (lane.view !== "plant") return `${signed(value)} L`;
  return Math.round(Math.abs(value)) === 0
    ? "±0 mL"
    : `${value > 0 ? "+" : "−"}${plantText(Math.abs(value))}`;
}
/** What a shot gave at the configured flow, when the flow is known. */
function flowText(lane: EventLane, shot: { start: number; end: number }): string[] {
  const given = lane.water((shot.end - shot.start) / 1000);
  return given === null ? [] : [`≈${amount(lane, given)} at the configured flow`];
}
export function shotText(shot: Shot, lane: EventLane): string {
  return [
    `${clock(shot.start)} to ${shot.open ? "now" : clock(shot.end)}`,
    lane.zone.name,
    `${shot.phase ? `${shot.phase} shot` : "shot"} ${duration(shot.end - shot.start)}${shot.open ? " so far" : ""}`,
    ...flowText(lane, shot),
    ...(shot.reason ? [shot.reason] : []),
  ].join(" · ");
}
export function blockText(block: Block, lane: EventLane): string {
  return `${clock(block.start)} to ${block.open ? "now" : clock(block.end)} · ${lane.zone.name} · ${HELD[block.kind]} for ${duration(block.end - block.start)} (${block.text})`;
}
/** What a zone's events are told from: its lane today, or its record of a past day. */
type EventLane = Pick<Lane, "zone" | "bands" | "shots" | "blocks" | "changes" | "water" | "view">;
/** One thing that happened in a grow-day. */
export interface DayEvent {
  time: number;
  /** All of it in one line, for a screen reader's list and a hover: "07:12 to 07:14 · Zone 1 · …". */
  text: string;
  kind: "shot" | "phase" | "hold" | "setting";
  /** The zone's name, or the room's. */
  place: string;
  /** In a few words: "Maintenance shot", "Peak target from 67 to 68%". */
  what: string;
  /** What more there is to it: how long, why, who. */
  note?: string;
  /** The water a shot gave, at the configured flow. */
  amount?: string;
}
const SHOTS: Record<string, string> = {
  P1: "Ramp-up shot",
  P2: "Maintenance shot",
  P3: "Overnight shot",
};
const INTO: Record<string, string> = {
  P0: "Into P0, the morning dryback",
  P1: "Into P1, the ramp-up",
  P2: "Into P2, maintenance",
  P3: "Into P3, the overnight dryback",
};
const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
function changeEvent(change: Change): DayEvent {
  return {
    time: change.time,
    text: changeText(change),
    kind: "setting",
    place: change.place,
    what: sentence(changeSentence(change.name, change.unit, change.from, change.to, null)),
    ...(change.by ? { note: `by ${change.by}` } : {}),
  };
}
export function laneEvents(lane: EventLane, day: GrowDay): DayEvent[] {
  const name = lane.zone.name;
  return [
    ...lane.bands.flatMap((band, index): DayEvent[] =>
      band.start > day.start
        ? [
            {
              time: band.start,
              text: `${clock(band.start)} · ${name} · ${lane.bands[index - 1]?.phase ?? "no phase"} → ${band.phase}`,
              kind: "phase",
              place: name,
              what: INTO[band.phase] ?? `Into ${band.phase}`,
            },
          ]
        : [],
    ),
    ...lane.shots.map((shot): DayEvent => {
      const given = lane.water((shot.end - shot.start) / 1000);
      const length = duration(shot.end - shot.start);
      return {
        time: shot.start,
        text: shotText(shot, lane),
        kind: "shot",
        place: name,
        what: `${(shot.phase && SHOTS[shot.phase]) ?? "Shot"}, ${length}${shot.open ? " so far" : ""}`,
        ...(shot.reason ? { note: shot.reason } : {}),
        ...(given === null ? {} : { amount: amount(lane, given) }),
      };
    }),
    ...lane.blocks.map((block): DayEvent => ({
      time: block.start,
      text: blockText(block, lane),
      kind: "hold",
      place: name,
      what: `${sentence(HELD[block.kind])} for ${duration(block.end - block.start)}${block.open ? " so far" : ""}`,
      note: block.text,
    })),
    ...lane.changes.map(changeEvent),
  ];
}
/** A grow-day's events in time order: each zone's, then the room's own setting changes. */
function dayEvents(lanes: EventLane[], roomChanges: Change[], day: GrowDay): DayEvent[] {
  return [...lanes.flatMap((lane) => laneEvents(lane, day)), ...roomChanges.map(changeEvent)].sort(
    (a, b) => a.time - b.time,
  );
}
