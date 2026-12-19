import {
  useEffect,
  useId,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { CircleHelp, LoaderCircle, TrendingUp } from "lucide-react";
import { Popover } from "radix-ui";
import { Button } from "@/components/ui/button";
import { Empty, number, time as clock } from "@/components/dashboard";
import { ageText, ageTone, readHeartbeat } from "@/lib/controller-health";
import {
  alignBands,
  appendLive,
  atHour,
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
  readingsPath,
  recordedGaps,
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
import { estimateRuntime, flowInputs, waterParameters } from "@/lib/water-delivery";
import { plantText, useWaterView, type WaterView } from "@/lib/water-view";
import "./day-timeline.css";

const PHASES: Record<string, string> = {
  P0: "P0 dryback",
  P1: "P1 ramp",
  P2: "P2 maintenance",
  P3: "P3 overnight",
};
const HELD: Record<Block["kind"], string> = {
  cap: "daily water limit reached",
  block: "blocked",
  hold: "held",
};
// Each phase's target line, named as its setting is (setting-words).
const TARGETS: Record<string, string> = {
  P0: "Dries back to", // a level worked out from the dryback target, not the setting itself
  P1: settingWords("p1_target_vwc")!.short,
  P2: settingWords("p2_vwc_threshold")!.short,
  P3: "Held at", // the same, for the night: the zone dries to it and is held there
};
// A P2 level after Auto setpoints' planned stop (stoppedTargets): a floor, not a trigger.
const STOPPED = "Maintenance stopped";
const MARKS = [
  ["key-shot", "Shot (valve open)"],
  ["key-expected", "Expected shot"],
  ["key-cap", "Blocked, or daily water limit reached"],
  ["key-hold", "Held by a gate"],
  ["key-change", "Setpoint change"],
  ["key-night", "Lights off"],
];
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
interface Change extends SetpointChange {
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
interface Mark {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  /** Lower ranks win: thin marks (shots, setpoint changes) first, with a wider touch target. */
  rank: number;
  text: (time: number) => string;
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
  }, [key, ready, retry, load, demo]);
  useEffect(() => {
    // The demo's states are one fixed moment, not a clock: its day is generated whole.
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

export function DayTimeline({ controller }: { controller: Controller }) {
  return <DayChart controller={controller} data={useDayData(controller)} />;
}
/** The grow-day chart over data a page has loaded: every zone, or one (`zoneId`) in its details. */
export function DayChart({
  controller,
  data,
  zoneId,
  title = "Today’s grow day",
}: {
  controller: Controller;
  data: DayData;
  zoneId?: number;
  title?: string;
}) {
  const { day, entities, ready, rows, error, retry, earlier, now, age, layers, change } = data;
  const { room } = controller;
  const titleId = useId();
  return (
    <section className="panel day-timeline" data-day-timeline aria-labelledby={titleId}>
      <div className="panel-heading">
        <div className="timeline-title">
          <h2 id={titleId}>{title}</h2>
        </div>
        {rows && (
          <div className="timeline-heading-side">
            <label htmlFor={`${titleId}-compare`} className="timeline-compare">
              Compare with
            </label>
            <select
              id={`${titleId}-compare`}
              value={layers.compare}
              onChange={(event) => change({ compare: event.target.value as Compare })}
            >
              <option value="yesterday">Yesterday</option>
              <option value="typical">Typical (median of 7 days)</option>
              <option value="none">None</option>
            </select>
            <span className="timeline-age" data-age={ageTone(age)}>
              {controller.demo ? "Demo data · " : ""}
              {age === null ? "Nothing recorded yet" : `Newest reading ${ageText(age)} old`}
            </span>
          </div>
        )}
      </div>
      {!ready && !rows ? (
        <div className="chart-placeholder" role="status">
          <LoaderCircle className="spin" />
          Waiting for Home Assistant…
        </div>
      ) : !day ? (
        <Empty
          title="No lights schedule"
          detail="Set this room’s lights-on and lights-off hours to draw its grow day."
        />
      ) : !room.zones.length ? (
        <Empty
          title="No zones discovered"
          detail="The grow day appears once the room’s zones are configured."
        />
      ) : error ? (
        <Empty
          title="The grow day could not load"
          detail={error}
          action={
            <Button variant="outline" onClick={retry}>
              Retry
            </Button>
          }
        />
      ) : !rows ? (
        <div className="chart-placeholder" role="status">
          <LoaderCircle className="spin" />
          Loading today’s recorded history…
        </div>
      ) : (
        <Timeline
          controller={controller}
          entities={entities}
          day={day}
          rows={rows}
          now={now}
          earlier={earlier}
          layers={layers}
          change={change}
          only={zoneId}
        />
      )}
    </section>
  );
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
              hour: hourOf(newest.time),
              phase: phase as PlanningPhaseId,
              since: hourOf(since!),
              value: newest.value,
              p1Shots,
              lastShot: shots.length ? hourOf(shots.at(-1)!.end) : null,
              peak: phase === "P0" && peak?.length ? Math.max(...peak) : null,
              dayPeak,
              runoffLeft,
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
    const time = (hour: number) => day.start + hour * 3_600_000;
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

function Timeline({
  controller,
  entities,
  day,
  rows,
  now,
  earlier,
  layers,
  change,
  only,
}: {
  controller: Controller;
  entities: ReturnType<typeof timelineEntities>;
  day: GrowDay;
  rows: TimelineRows;
  now: number;
  earlier: Earlier | null;
  layers: Layers;
  change: (next: Partial<Layers>) => void;
  /** One zone's lane alone, with its own events. */
  only?: number;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const [hover, setHover] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const all = useLanes(controller, day, rows, entities, now, earlier, layers);
  const { roomChanges } = all;
  const lines =
    only === undefined ? all.lines : all.lines.filter((line) => line.lane.zone.id === only);
  const lanes = lines.map((line) => line.lane);
  const events = only === undefined ? all.events : dayEvents(lanes, roomChanges, day);
  const plot = Math.max(160, width - 48);
  const x = (time: number) =>
    Math.max(0, Math.min(plot, ((time - day.start) / (day.end - day.start)) * plot));
  const timeAt = (px: number) => day.start + (px / plot) * (day.end - day.start);
  const strip = (marks: Mark[]) => pointer(marks, setHover, setPicked, timeAt);
  const typicalDays = Math.max(0, ...lanes.map((lane) => lane.past.length));
  const toggle = (key: "projected" | "compared" | "targets", icon: string, name: string) => (
    <li>
      <button
        type="button"
        className="timeline-toggle"
        aria-pressed={layers[key]}
        onClick={() => change({ [key]: !layers[key] })}
      >
        <i className={icon} aria-hidden="true" />
        {name}
      </button>
    </li>
  );
  return (
    <div className="timeline-body" ref={box}>
      {width > 0 && (
        <>
          <Axis day={day} now={now} plot={plot} x={x} changes={roomChanges} strip={strip} />
          {lines.map(({ lane, now: state, rest }) => {
            return (
              <div className="timeline-zone" key={lane.zone.id} data-zone={lane.zone.id}>
                {/* Its phase and VWC now; how it tracks and what comes next are in Predictions. */}
                <p
                  className="timeline-zone-line"
                  title={`${lane.zone.name} ${[state, rest].filter(Boolean).join(" · ")}`}
                >
                  <strong>{lane.zone.name}</strong> <span>{state}</span>
                </p>
                <LaneChart
                  lane={lane}
                  day={day}
                  now={now}
                  plot={plot}
                  x={x}
                  strip={strip}
                  layers={layers}
                />
              </div>
            );
          })}
        </>
      )}
      {/* Always in the page, so a screen reader hears what is picked; shown only while it says something. */}
      <p className={`timeline-detail${(hover ?? picked) ? "" : " empty"}`} aria-live="polite">
        {hover ?? picked ?? ""}
      </p>
      <div className="timeline-foot">
        <details className="timeline-events">
          <summary>Today’s events ({events.length})</summary>
          {events.length ? (
            <ol>
              {events.map((event, index) => (
                <li key={index}>{event.text}</li>
              ))}
            </ol>
          ) : (
            <p>Nothing recorded yet today.</p>
          )}
        </details>
        <div className="timeline-foot-actions">
          <Popover.Root>
            <Popover.Trigger asChild>
              <button type="button" className="timeline-predictions-trigger">
                <TrendingUp size={14} aria-hidden="true" />
                Predictions
              </button>
            </Popover.Trigger>
            <Popover.Portal>
              {/* day-timeline: the grow day's own colours and key reach the popover too. */}
              <Popover.Content
                className="setting-help day-timeline timeline-popover"
                side="top"
                align="end"
                sideOffset={6}
                collisionPadding={12}
                aria-label="Each zone today, and what comes next"
                data-predictions
              >
                {lines.map(({ lane, now: state, rest }) => (
                  <p key={lane.zone.id} data-zone={lane.zone.id}>
                    <strong>{lane.zone.name}</strong> {[state, rest].filter(Boolean).join(" · ")}
                  </p>
                ))}
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
          <Popover.Root>
            <Popover.Trigger asChild>
              <button type="button" className="setting-help-trigger" aria-label="Chart key">
                <CircleHelp size={15} aria-hidden="true" />
              </button>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content
                className="setting-help day-timeline timeline-popover"
                side="top"
                align="end"
                sideOffset={6}
                collisionPadding={12}
                aria-label="Chart key"
              >
                <p>
                  Point at or tap the chart for details. A projection is an estimate. The
                  controller waters by the probe.
                </p>
                <TimelineKey toggle={toggle} compare={layers.compare} typicalDays={typicalDays} />
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
        </div>
      </div>
    </div>
  );
}

/** The grow day's key: what each colour and mark is, the layers it can hide among them. */
function TimelineKey({
  toggle,
  compare,
  typicalDays,
}: {
  toggle: (key: "projected" | "compared" | "targets", icon: string, name: string) => ReactNode;
  compare: Compare;
  typicalDays: number;
}) {
  return (
    <ul className="timeline-legend" aria-label="Timeline key">
      {Object.entries(PHASES).map(([phase, name]) => (
        <li key={phase}>
          <i className={`key-phase phase-${phase}`} aria-hidden="true" />
          {name}
        </li>
      ))}
      <li>
        <i className="key-today" aria-hidden="true" />
        Today
      </li>
      {toggle("projected", "key-projected", "Projected (estimate)")}
      {compare === "yesterday" && toggle("compared", "key-yesterday", "Yesterday")}
      {compare === "typical" &&
        toggle(
          "compared",
          "key-typical",
          typicalDays >= 3 ? `Typical (${typicalDays} days)` : "Typical (too few days)",
        )}
      {toggle("targets", "key-target", "Target for the phase")}
      {MARKS.map(([key, name]) => (
        <li key={key}>
          <i className={key} aria-hidden="true" />
          {name}
        </li>
      ))}
    </ul>
  );
}

/** Pointer handlers for one strip: pointing shows a mark's details, tapping or clicking keeps them,
 * so nothing is available on hover alone. */
function pointer(
  marks: Mark[],
  onHover: (text: string | null) => void,
  onPick: (text: string | null) => void,
  timeAt: (px: number) => number,
) {
  const find = (event: PointerEvent<SVGSVGElement> | MouseEvent<SVGSVGElement>) => {
    const frame = event.currentTarget.getBoundingClientRect();
    const px = event.clientX - frame.left,
      py = event.clientY - frame.top;
    const hit = marks
      .filter((mark) => {
        const pad = mark.rank === 0 ? Math.max(0, 7 - (mark.x1 - mark.x0) / 2) : 0;
        return px >= mark.x0 - pad && px <= mark.x1 + pad && py >= mark.y0 && py <= mark.y1;
      })
      .sort((a, b) => a.rank - b.rank || a.x1 - a.x0 - (b.x1 - b.x0))[0];
    return hit ? hit.text(timeAt(px)) : null;
  };
  return {
    onPointerMove: (event: PointerEvent<SVGSVGElement>) => {
      if (event.pointerType === "mouse") onHover(find(event));
    },
    onPointerLeave: () => onHover(null),
    onClick: (event: MouseEvent<SVGSVGElement>) => onPick(find(event)),
  };
}
type Strip = (marks: Mark[]) => ReturnType<typeof pointer>;
/** A pointer target over [from, to] and the rows y0 to y1 of a strip. */
const markAt =
  (x: (time: number) => number) =>
  (from: number, to: number, y0: number, y1: number, rank: number, text: Mark["text"]): Mark => ({
    x0: x(from),
    x1: x(to),
    y0,
    y1,
    rank,
    text,
  });
/** A phase as a coloured band, labelled where the label fits; an expected one is dashed, and
 * one whose end nobody knows is not coloured as any phase. */
function Band(props: {
  x0: number;
  x1: number;
  phase: string;
  label: string;
  expected?: "known" | "open";
}) {
  const { x0, x1, label, expected } = props;
  const kind = !expected ? "" : expected === "open" ? " projected open" : " projected";
  return (
    <g>
      <rect
        x={x0}
        y={2}
        width={Math.max(1, x1 - x0)}
        height={16}
        className={`phase phase-${props.phase}${kind}`}
      />
      {x1 - x0 >= label.length * 8 + 8 && (
        <text x={(x0 + x1) / 2} y={14} className={`phase-label${kind}`}>
          {label}
        </text>
      )}
    </g>
  );
}

function Axis({
  day,
  now,
  plot,
  x,
  changes,
  strip,
}: {
  day: GrowDay;
  now: number;
  plot: number;
  x: (time: number) => number;
  changes: Change[];
  strip: Strip;
}) {
  // Steps wide enough that the clock labels never touch.
  const label = clock(day.start).length * 7 + 14;
  const step = [1, 2, 3, 4, 6, 8, 12].find((hours) => (plot * hours) / 24 >= label) ?? 12;
  const ticks: number[] = [];
  for (let time = day.start; time <= day.end; time += step * 3_600_000) ticks.push(time);
  const off = x(day.lightsOff);
  const height = changes.length ? 52 : 36;
  const mark = markAt(x);
  const marks = [
    mark(
      day.start,
      day.lightsOff,
      16,
      34,
      2,
      () => `${clock(day.start)} to ${clock(day.lightsOff)} · lights on`,
    ),
    mark(
      day.lightsOff,
      day.end,
      16,
      34,
      2,
      () => `${clock(day.lightsOff)} to ${clock(day.end)} · lights off`,
    ),
    ...changes.map((change) => mark(change.time, change.time, 36, 52, 0, () => changeText(change))),
  ];
  return (
    <svg
      className="timeline-axis"
      width={plot + 48}
      height={height}
      aria-hidden="true"
      {...strip(marks)}
    >
      <defs>
        <pattern
          id="day-timeline-hatch"
          width="6"
          height="6"
          patternUnits="userSpaceOnUse"
          patternTransform="rotate(45)"
        >
          <rect width="6" height="6" className="hatch-ground" />
          <line x1="0" y1="0" x2="0" y2="6" className="hatch-line" />
        </pattern>
      </defs>
      {ticks.map((time, index) => (
        <text
          key={time}
          x={x(time)}
          y={12}
          className="timeline-tick"
          textAnchor={index === 0 ? "start" : time + step * 3_600_000 > day.end ? "end" : "middle"}
        >
          {clock(time)}
        </text>
      ))}
      <rect x={0} y={18} width={off} height={14} className="lights-on" />
      <rect x={off} y={18} width={plot - off} height={14} className="lights-off" />
      {off > 76 && (
        <text x={4} y={29} className="lights-label">
          Lights on
        </text>
      )}
      {plot - off > 76 && (
        <text x={off + 4} y={29} className="lights-label off">
          Lights off
        </text>
      )}
      <text x={plot + 6} y={29} className="timeline-gutter">
        Lights
      </text>
      {changes.map((change, index) => (
        <path key={index} d={diamond(x(change.time), 44)} className="setpoint-mark" />
      ))}
      {!!changes.length && (
        <text x={plot + 6} y={48} className="timeline-gutter">
          Room
        </text>
      )}
      <line x1={x(now)} x2={x(now)} y1={16} y2={height} className="now-line" />
    </svg>
  );
}

function LaneChart({
  lane,
  day,
  now,
  plot,
  x,
  strip,
  layers,
}: {
  lane: Lane;
  day: GrowDay;
  now: number;
  plot: number;
  x: (time: number) => number;
  strip: Strip;
  layers: Layers;
}) {
  const { zone, next, points, gaps, target } = lane;
  const name = zone.name;
  const hourOf = (time: number) => (time - day.start) / 3_600_000;
  // Earlier days sit on today's axis by hours since their own lights-on.
  const aligned = (trace: DayTrace, time: number) => day.start + time - trace.day.start;
  const yesterday = layers.compared && layers.compare === "yesterday" ? lane.yesterday : null;
  const typical =
    layers.compared && layers.compare === "typical"
      ? lane.typical.filter((point) => point.hour <= hourOf(day.end))
      : [];
  const projection = layers.projected ? lane.projection : null;
  const targets = layers.targets ? lane.targets : [];
  const before = (yesterday?.points ?? [])
    .filter((point) => point.hour <= hourOf(day.end))
    .map((point) => ({ time: day.start + point.hour * 3_600_000, value: point.value }));
  const beforeGaps = (yesterday?.gaps ?? []).map((gap) => ({
    start: aligned(yesterday!, gap.start),
    end: aligned(yesterday!, gap.end),
  }));
  const earlierShots = yesterday
    ? yesterday.shots.filter((shot) => aligned(yesterday, shot.start) < day.end)
    : [];
  // VWC is drawn over the range of what is plotted, never 0-100 %. A target within one span of it
  // widens the range; one further off is drawn at the edge it is beyond, and says so.
  const values = points.length
    ? [
        ...points.map((point) => point.value),
        ...before.map((point) => point.value),
        ...typical.flatMap((point) => [point.low, point.high]),
        ...(projection?.points.map((point) => point.value) ?? []),
        ...(next.basis === "dry-down" && target !== null ? [target] : []),
      ]
    : [];
  const lowest = Math.min(...values),
    highest = Math.max(...values),
    spread = Math.max(1, highest - lowest);
  const near = targets
    .map((step) => step.value)
    .filter((value) => value >= lowest - spread && value <= highest + spread);
  const low = Math.min(lowest, ...near),
    high = Math.max(highest, ...near);
  const pad = Math.max(0.3, (high - low) * 0.12);
  const min = low - pad,
    max = high + pad;
  // The moisture plot, then the rows under it: shots, then yesterday's shots.
  const top = 24,
    area = 80,
    below = top + area;
  const y = (value: number) =>
    top + area - ((Math.min(max, Math.max(min, value)) - min) / (max - min)) * area;
  const start = Math.max(now, day.start);
  // What is known of the rest of the day: P2 lasts until lights-off and P3 from there. P0 and P1
  // end when their own conditions are met, at a time nobody knows, so they are drawn as open.
  const projected: (PhaseBand & { label: string; text: string; open?: boolean })[] = [];
  if (now < day.lightsOff && lane.phase && lane.phase !== "P3")
    projected.push(
      lane.phase === "P2"
        ? {
            phase: "P2",
            start,
            end: day.lightsOff,
            label: "P2",
            text: "P2 maintenance until lights-off",
          }
        : {
            phase: lane.phase,
            start,
            end: day.lightsOff,
            label: `${lane.phase}→P2`,
            open: true,
            text:
              lane.phase === "P1"
                ? "the P1 ramp until it completes, then P2 maintenance until lights-off"
                : `P0 dryback until it ends${next.basis === "p0-wait" && next.at !== null ? ` (by ${clock(next.at)} at the latest)` : ""}, then the P1 ramp and P2 maintenance until lights-off`,
          },
    );
  projected.push({
    phase: "P3",
    start: Math.max(start, day.lightsOff),
    end: day.end,
    label: "P3",
    text: "P3 overnight from lights-off to the next lights-on",
  });
  const nearest = (time: number) =>
    points.reduce<Reading | null>(
      (best, point) =>
        !best || Math.abs(point.time - time) < Math.abs(best.time - time) ? point : best,
      null,
    );
  const projectedAt = (time: number) => {
    const list = projection?.points ?? [];
    const after = list.findIndex((point) => point.time >= time);
    if (after < 0) return null;
    const a = list[Math.max(0, after - 1)],
      b = list[after];
    return b.time === a.time
      ? b.value
      : a.value + ((b.value - a.value) * (time - a.time)) / (b.time - a.time);
  };
  const targetAt = (time: number) =>
    targets.find((step) => step.start <= time && time < step.end) ?? null;
  // What the other layers say at a moment: the text alternative for each of them.
  const beside = (time: number) => {
    const hour = hourOf(time);
    const parts: string[] = [];
    if (yesterday) {
      const value = atHour(yesterday.points, hour, yesterday.gaps);
      parts.push(
        `yesterday at ${clock(time)}: ${value === null ? "not recorded" : `${number(value)} %`}`,
      );
    }
    if (layers.compared && layers.compare === "typical") {
      const point = typical.find((item) => Math.abs(item.hour - hour) <= 1 / 12);
      parts.push(
        point
          ? `typical at ${clock(time)}: ${number(point.median)} % (middle half ${number(point.low)} to ${number(point.high)} %, ${lane.past.length} days)`
          : `typical at ${clock(time)}: not enough recorded days`,
      );
    }
    const step = targetAt(time);
    if (step)
      parts.push(
        step.stopped
          ? `maintenance stopped for the dryback, a top-up only below ${number(step.value)} %`
          : `${TARGETS[step.phase]} ${number(step.value)} %, what the controller aims at`,
      );
    return parts.map((part) => ` · ${part}`).join("");
  };
  const vwcAt = (time: number) => {
    if (time > now) {
      const value = projectedAt(time);
      // Why there is none, as its own sentence, unless the zone's status already says so.
      const why = lane.status ?? NO_ESTIMATE[next.basis] ?? "not enough to go on";
      return value !== null
        ? `≈${clock(time)} · ${name} · projected VWC ≈${number(value)} %, an estimate (the controller waters by the probe)${beside(time)}`
        : `${name} · ${/^no projection/.test(why) ? why : `no projection. ${why.charAt(0).toUpperCase()}${why.slice(1)}`}${beside(time)}`;
    }
    const point = nearest(time);
    const phase = point && phaseAt(lane.bands, point.time);
    return point
      ? `${clock(point.time)} · ${name} · VWC ${number(point.value, 2)} %${phase ? ` in ${phase}` : ""}${beside(point.time)}`
      : `${name} · no VWC readings recorded today`;
  };
  const mark = markAt(x);
  // Yesterday's own lights-off, and the end of a grow-day shorter than today's (a clock change or
  // a moved schedule), where they fall on today's axis.
  const edges: { time: number; text: string }[] = [];
  if (yesterday) {
    const { start: began, lightsOff, end } = yesterday.day;
    if (Math.abs(lightsOff - began - (day.lightsOff - day.start)) >= 60_000)
      edges.push({
        time: aligned(yesterday, lightsOff),
        text: `Yesterday’s lights went off here, ${duration(lightsOff - began)} after its lights-on`,
      });
    if (end - began < day.end - day.start - 60_000)
      edges.push({
        time: aligned(yesterday, end),
        text: `Yesterday’s grow-day ended here, ${duration(end - began)} after its lights-on`,
      });
  }
  const labels = targetLabels(targets, x, plot);
  const marks = [
    ...lane.bands.map((band) =>
      mark(
        band.start,
        band.end,
        0,
        20,
        2,
        () =>
          `${clock(band.start)} to ${band.end >= now ? "now" : clock(band.end)} · ${name} · ${PHASES[band.phase]} (${duration(band.end - band.start)})`,
      ),
    ),
    ...projected.map((band) =>
      mark(
        band.start,
        band.end,
        0,
        20,
        3,
        () => `${clock(band.start)} to ${clock(band.end)} · ${name} · expected ${band.text}`,
      ),
    ),
    mark(day.start, day.end, 20, below + 2, 4, vwcAt),
    ...edges.map((edge) => mark(edge.time, edge.time, top, top + area, 0, () => edge.text)),
    ...lane.changes.map((change) =>
      mark(change.time, change.time, 18, 32, 0, () => changeText(change)),
    ),
    ...lane.shots.map((shot) =>
      mark(shot.start, shot.end, below, below + 24, 0, () => shotText(shot, lane)),
    ),
    ...lane.blocks.map((block) =>
      mark(block.start, block.end, below, below + 24, 1, () => blockText(block, lane)),
    ),
    ...(projection?.shots ?? []).map((shot) =>
      mark(
        shot.time,
        shot.time,
        below,
        below + 24,
        0,
        () =>
          `≈${clock(shot.time)} · ${name} · expected ${shot.emergency ? "rescue" : shot.runoff ? "P1 runoff" : shot.phase === "P3" ? "dryback hold" : shot.phase} shot${shot.size === null ? "" : ` of ${number(shot.size, 2)} % of the substrate`}, an estimate`,
      ),
    ),
    ...earlierShots.map((shot) =>
      mark(
        aligned(yesterday!, shot.start),
        aligned(yesterday!, shot.end),
        below + 24,
        below + 32,
        0,
        () =>
          [
            `Yesterday ${clock(shot.start)} to ${clock(shot.end)}`,
            name,
            `shot ${duration(shot.end - shot.start)}`,
            ...flowText(lane, shot),
          ].join(" · "),
      ),
    ),
    ...(next.at === null
      ? []
      : [
          mark(
            next.at,
            next.at,
            20,
            below + 24,
            0,
            () => `≈${clock(next.at!)} · ${name} · ${nextText(lane, day)}`,
          ),
        ]),
  ];
  const at = next.at;
  const off = x(day.lightsOff);
  const band = typicalBand(typical, (hour) => x(day.start + hour * 3_600_000), y);
  return (
    <svg
      className="timeline-lane"
      width={plot + 48}
      height={below + 32}
      aria-hidden="true"
      {...strip(marks)}
    >
      <rect x={off} y={0} width={plot - off} height={below + 32} className="night" />
      {lane.bands.map((band, index) => (
        <Band
          key={index}
          x0={x(band.start)}
          x1={x(band.end)}
          phase={band.phase}
          label={band.phase}
        />
      ))}
      {projected.map((band, index) => (
        <Band
          key={`p${index}`}
          x0={x(band.start)}
          x1={x(band.end)}
          phase={band.phase}
          label={band.label}
          expected={band.open ? "open" : "known"}
        />
      ))}
      {values.length ? (
        <>
          {!!typical.length && (
            <g data-layer="typical">
              <path d={band.area} className="typical-band" />
              <path d={band.median} className="typical-line" />
            </g>
          )}
          {!!before.length && (
            <g data-layer="yesterday">
              <path d={readingsPath(before, x, y, beforeGaps)} className="yesterday-line" />
              {edges.map((edge, index) => (
                <line
                  key={index}
                  x1={x(edge.time)}
                  x2={x(edge.time)}
                  y1={top}
                  y2={top + area}
                  className="yesterday-edge"
                />
              ))}
            </g>
          )}
          {!!targets.length && (
            <g data-layer="targets">
              <path d={steps(targets, x, y)} className="target-step" />
              {labels.map((label, index) => (
                <text
                  key={index}
                  x={label.x}
                  y={y(label.value) - 4 < top + 8 ? y(label.value) + 13 : y(label.value) - 4}
                  className="target-label"
                >
                  {label.value < min
                    ? `${label.text} ↓`
                    : label.value > max
                      ? `${label.text} ↑`
                      : label.text}
                </text>
              ))}
            </g>
          )}
          <path d={readingsPath(points, x, y, gaps)} className="vwc-line" />
          {projection && (
            <path
              data-layer="projected"
              d={projection.points
                .map(
                  (point, index) =>
                    `${index ? "L" : "M"}${x(point.time).toFixed(1)} ${y(point.value).toFixed(1)}`,
                )
                .join("")}
              className="projection"
            />
          )}
          {next.basis === "dry-down" && at !== null && target !== null && (
            <>
              <circle cx={x(at)} cy={y(target)} r={3.5} className="estimate-point" />
              <text
                x={x(at)}
                y={top + 11}
                className="estimate-label"
                textAnchor={x(at) > plot - 40 ? "end" : "middle"}
              >
                ≈{clock(at)}
              </text>
            </>
          )}
          <text x={plot + 6} y={top + 10} className="timeline-gutter">
            {number(max)}%
          </text>
          <text x={plot + 6} y={top + area} className="timeline-gutter">
            {number(min)}%
          </text>
        </>
      ) : (
        <text x={4} y={top + 24} className="timeline-gutter">
          No VWC readings today
        </text>
      )}
      {lane.changes.map((change, index) => (
        <path key={index} d={diamond(x(change.time), 25)} className="setpoint-mark" />
      ))}
      {lane.blocks.map((block, index) => (
        <rect
          key={index}
          x={x(block.start)}
          y={below + 6.5}
          width={Math.max(2, x(block.end) - x(block.start))}
          height={13}
          className={block.kind === "hold" ? "hold" : "cap"}
        />
      ))}
      {lane.shots.map((shot, index) => (
        <rect
          key={index}
          x={x(shot.start)}
          y={below + 4}
          width={Math.max(2, x(shot.end) - x(shot.start))}
          height={18}
          className="shot"
        />
      ))}
      {projection && (
        <g data-layer="expected">
          {projection.shots.map((shot, index) => (
            <line
              key={index}
              x1={x(shot.time)}
              x2={x(shot.time)}
              y1={below + 4}
              y2={below + 22}
              className={shot.emergency ? "expected-shot emergency" : "expected-shot"}
            />
          ))}
        </g>
      )}
      {yesterday && (
        <g data-layer="yesterday-shots">
          {earlierShots.map((shot, index) => (
            <rect
              key={index}
              x={x(aligned(yesterday, shot.start))}
              y={below + 25}
              width={Math.max(
                2,
                x(aligned(yesterday, shot.end)) - x(aligned(yesterday, shot.start)),
              )}
              height={6}
              className="yesterday-shot"
            />
          ))}
        </g>
      )}
      {at !== null && next.basis !== "dry-down" && at <= day.end && (
        <>
          <line x1={x(at)} x2={x(at)} y1={below + 2} y2={below + 24} className="estimate" />
          <text
            x={x(at) + (x(at) > plot - 48 ? -4 : 4)}
            y={below + 18}
            className="estimate-label"
            textAnchor={x(at) > plot - 48 ? "end" : "start"}
          >
            ≈{clock(at)}
          </text>
        </>
      )}
      <line x1={x(now)} x2={x(now)} y1={0} y2={below + 32} className="now-line" />
    </svg>
  );
}

const diamond = (cx: number, cy: number) =>
  `M${cx} ${cy - 5}L${cx + 5} ${cy}L${cx} ${cy + 5}L${cx - 5} ${cy}Z`;
/** The targets as one stepped line, joined where one step starts as the last ends. */
function steps(targets: TargetStep[], x: (time: number) => number, y: (value: number) => number) {
  return targets
    .map((step, index) => {
      const joined = index > 0 && targets[index - 1].end === step.start;
      return `${joined ? "L" : "M"}${x(step.start).toFixed(1)} ${y(step.value).toFixed(1)}H${x(step.end).toFixed(1)}`;
    })
    .join("");
}
/** A label at the start of each target step, where it fits without touching the one before. */
function targetLabels(targets: TargetStep[], x: (time: number) => number, plot: number) {
  const labels: { x: number; value: number; text: string }[] = [];
  let free = 0;
  for (const step of targets) {
    const text = step.stopped ? STOPPED : `${TARGETS[step.phase]} ${number(step.value)}%`;
    const width = text.length * 6.6 + 12;
    const left = Math.max(x(step.start) + 3, free);
    // A label may run on past a short step, but P0's lower dryback level only where it fits.
    const room = step.phase === "P0" ? width : 24;
    if (x(step.end) - x(step.start) < room || left > x(step.end) - 12 || left + width > plot)
      continue;
    labels.push({ x: left, value: step.value, text });
    free = left + width + 8;
  }
  return labels;
}
/** The typical day's middle half as a band and its median as a line, broken where too few days
 * were recorded. */
function typicalBand(
  typical: TypicalPoint[],
  x: (hour: number) => number,
  y: (value: number) => number,
) {
  const runs: TypicalPoint[][] = [];
  typical.forEach((point, index) => {
    if (index && point.hour - typical[index - 1].hour < 0.2) runs.at(-1)!.push(point);
    else runs.push([point]);
  });
  const line = (run: TypicalPoint[], key: "low" | "median" | "high") =>
    run.map((point) => `${x(point.hour).toFixed(1)} ${y(point[key]).toFixed(1)}`);
  return {
    area: runs
      .map((run) => `M${[...line(run, "high"), ...line([...run].reverse(), "low")].join("L")}Z`)
      .join(""),
    median: runs.map((run) => `M${line(run, "median").join("L")}`).join(""),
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
        return `next shot due now (VWC at or under ${number(lane.target)} %)`;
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
      `P3 dryback ${number(lane.overnight.dryback)}% of ${number(lane.drybackTarget)}% from today's ${number(lane.overnight.peak)}% peak`,
    );
  else if (lane.dryback !== null && lane.p0Target !== null)
    parts.push(`P0 dryback ${number(lane.dryback)}% of ${number(lane.p0Target)}%`);
  const [phase, vwcNow, ...more] = [...parts, lane.setupNote, lane.status].filter(Boolean);
  return { now: `${phase} · ${vwcNow}`, rest: more.join(" · ") };
}
function changeText(change: Change): string {
  return `${clock(change.time)} · ${change.place} · ${changeSentence(change.name, change.unit, change.from, change.to, change.by)}`;
}
/** Water as the lane gives it: "1.6 L" for the zone, or "400 mL per plant". */
function amount(lane: EventLane, value: number): string {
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
function shotText(shot: Shot, lane: EventLane): string {
  return [
    `${clock(shot.start)} to ${shot.open ? "now" : clock(shot.end)}`,
    lane.zone.name,
    `${shot.phase ? `${shot.phase} shot` : "shot"} ${duration(shot.end - shot.start)}${shot.open ? " so far" : ""}`,
    ...flowText(lane, shot),
    ...(shot.reason ? [shot.reason] : []),
  ].join(" · ");
}
function blockText(block: Block, lane: EventLane): string {
  return `${clock(block.start)} to ${block.open ? "now" : clock(block.end)} · ${lane.zone.name} · ${HELD[block.kind]} for ${duration(block.end - block.start)} (${block.text})`;
}
/** What a zone's events are told from: its lane today, or its record of a past day. */
type EventLane = Pick<Lane, "zone" | "bands" | "shots" | "blocks" | "changes" | "water" | "view">;
export function laneEvents(lane: EventLane, day: GrowDay) {
  const name = lane.zone.name;
  return [
    ...lane.bands.flatMap((band, index) =>
      band.start > day.start
        ? [
            {
              time: band.start,
              text: `${clock(band.start)} · ${name} · ${lane.bands[index - 1]?.phase ?? "no phase"} → ${band.phase}`,
            },
          ]
        : [],
    ),
    ...lane.shots.map((shot) => ({ time: shot.start, text: shotText(shot, lane) })),
    ...lane.blocks.map((block) => ({ time: block.start, text: blockText(block, lane) })),
    ...lane.changes.map((change) => ({ time: change.time, text: changeText(change) })),
  ];
}
/** A grow-day's events in time order: each zone's, then the room's own setting changes. */
function dayEvents(lanes: EventLane[], roomChanges: Change[], day: GrowDay) {
  return [
    ...lanes.flatMap((lane) => laneEvents(lane, day)),
    ...roomChanges.map((change) => ({ time: change.time, text: changeText(change) })),
  ].sort((a, b) => a.time - b.time);
}
