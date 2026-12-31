import { useEffect, useId, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { Clock, TriangleAlert } from "lucide-react";
import { DayFrame, frameOf, TipRow } from "@/components/chart-box";
import { time as clock } from "@/components/dashboard";
import {
  buildPlanningCurve,
  dryRates,
  foldRecorded,
  p2Advice,
  projectDay,
  planningAxis,
  changePlanningValue,
  type PlanningBounds,
  type PlanningModel,
  type PlanningPhaseId,
  type PlanningProjection,
  type RecordedReading,
} from "@/lib/planning-curve";
import { HALO, niceTicks, nowWords, px } from "@/lib/chart";
import type { GrowDay } from "@/lib/day-timeline";
import { DRYBACK_UNIT, settingWords } from "@/lib/setting-words";
import { typeset } from "@/lib/utils";
import "./planning-curve.css";

export interface PlanningCurveProps {
  parameters: Record<string, number>;
  lightsOn: number;
  lightsOff: number;
  onChange?: (key: string, value: number) => void;
  bounds?: PlanningBounds;
  baseline?: { parameters: Record<string, number>; lightsOn: number; lightsOff: number };
  /** The phase whose name is picked out: the zone's now. */
  selectedPhase?: PlanningPhaseId;
  /** Whose day it is, for the heading: "Zone 1". */
  name?: string;
  description?: string;
  /** Recorded probe readings for this zone, drawn under the targets on the same axes. */
  recorded?: { vwc: readonly RecordedReading[]; ec: readonly RecordedReading[]; now: number };
  /** Learned VWC points retained per 1% shot, when the zone's supervisor knows it. */
  retention?: number | null;
  /** Targets drawn but not dragged: Auto setpoints sets them (auto-setpoints.ts autoOwnedKeys). */
  locked?: readonly string[];
  /** Beside the heading, before the key: the page's own controls for the chart. */
  side?: ReactNode;
}
const HOUR = 3_600_000;
const trim = (value: number | null | undefined, digits = 1) =>
  typeof value === "number" && Number.isFinite(value) ? String(Number(value.toFixed(digits))) : "-";
const editors = [
  { key: "p1_target_vwc", unit: "% VWC", max: 100, step: 1 },
  { key: "p2_vwc_threshold", unit: "% VWC", max: 100, step: 1 },
  { key: "dryback_target", unit: DRYBACK_UNIT, max: 100, step: 1 },
  {
    key: "p0_dryback_drop_percent",
    unit: "% below its highest since lights-on",
    max: 100,
    step: 0.5,
  },
  { key: "ec_target_p0", unit: "mS/cm", max: 20, step: 0.1 },
  { key: "ec_target_p1", unit: "mS/cm", max: 20, step: 0.1 },
  { key: "ec_target_p2", unit: "mS/cm", max: 20, step: 0.1 },
  { key: "p1_initial_shot_size", unit: "% substrate volume", max: 100, step: 1 },
  { key: "p2_shot_size", unit: "% substrate volume", max: 100, step: 1 },
  { key: "p3_emergency_vwc_threshold", unit: "% VWC", max: 100, step: 1 },
  { key: "p3_emergency_shot_size", unit: "% substrate volume", max: 100, step: 1 },
].map((editor) => ({ ...editor, label: settingWords(editor.key)?.label ?? editor.key }));
/** A zone's day as its targets make it: moisture, then root-zone EC under it on its own scale. The plan
 * is orange, what the probe read is black, and while something has changed the plan as saved is grey
 * beside it. A ring is a target to drag (or to move with the arrow keys); a dot is one Auto setpoints
 * looks after. */
export function PlanningCurve({
  parameters,
  lightsOn,
  lightsOff,
  onChange,
  bounds,
  baseline,
  selectedPhase,
  name = "The zone",
  description,
  recorded,
  retention,
  locked = [],
  side,
}: PlanningCurveProps) {
  const limits =
    bounds ??
    Object.fromEntries(
      editors.map((editor) => [editor.key, { min: 0, max: editor.max, step: editor.step }]),
    );
  const id = useId();
  const container = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(800);
  const [pointed, setPointed] = useState<{ hour: number; x: number } | null>(null);
  const dragging = useRef<string | null>(null);
  // The axis follows what is plotted; it must not move under the pointer mid-drag.
  const [heldAxis, setHeldAxis] = useState<{ min: number; max: number } | null>(null);
  // Nor may anything else move it there. Words changing length around the chart slid it under a still
  // pointer: the value under the pointer moved, the words changed again, and the target ran away. So a
  // drag follows the pointer's own travel from where it took hold, in the chart's units, and the words
  // over the chart keep what they said then, until it lets go.
  const grab = useRef<{ clientY: number; localY: number; scale: number } | null>(null);
  // Where the chart was when the pointer took hold. Other parts of the page change height mid-drag
  // too (the field being dragged turns into a draft, the band appears): each frame until it lets go,
  // the page scrolls back by however far the chart slid, before that frame is painted.
  const svgRef = useRef<SVGSVGElement>(null);
  const heldTop = useRef<number | null>(null);
  const [heldTitle, setHeldTitle] = useState<string | null>(null);
  useEffect(() => {
    if (!heldAxis) return;
    let frame = 0;
    const keep = () => {
      const top = svgRef.current?.getBoundingClientRect().top;
      if (top !== undefined && heldTop.current !== null && Math.abs(top - heldTop.current) >= 0.5)
        window.scrollBy(0, top - heldTop.current);
      frame = requestAnimationFrame(keep);
    };
    frame = requestAnimationFrame(keep);
    return () => cancelAnimationFrame(frame);
  }, [heldAxis]);
  useEffect(() => {
    if (!container.current) return;
    const observer = new ResizeObserver((entries) =>
      setWidth(Math.max(270, Math.floor(entries[0].contentRect.width))),
    );
    observer.observe(container.current);
    return () => observer.disconnect();
  }, []);
  const plan = buildPlanningCurve(parameters, lightsOn, lightsOff);
  const saved = baseline
    ? buildPlanningCurve(baseline.parameters, baseline.lightsOn, baseline.lightsOff)
    : null;
  const vwcRecorded = foldRecorded(recorded?.vwc ?? [], lightsOn, recorded?.now ?? NaN);
  const ecRecorded = foldRecorded(recorded?.ec ?? [], lightsOn, recorded?.now ?? NaN);
  const hasRecorded = vwcRecorded.today.length + vwcRecorded.previous.length > 0;
  // The day drawn the way the engine runs it, timed by this zone's own measured dry-down.
  const rates = dryRates([vwcRecorded.today, ...vwcRecorded.previous], plan.photoperiod);
  const projection = projectDay(plan, parameters, { rates, retention });
  const savedProjection =
    saved && baseline ? projectDay(saved, baseline.parameters, { rates, retention }) : null;
  // The plan as saved is worth a line only while it differs from the one being made.
  const changed = baseline
    ? Object.keys({ ...parameters, ...baseline.parameters }).some(
        (key) => parameters[key] !== baseline.parameters[key],
      ) ||
      baseline.lightsOn !== lightsOn ||
      baseline.lightsOff !== lightsOff
    : false;
  const advice = projection ? p2Advice(plan, parameters, projection) : null;
  const drybackVwc = projection ? projection.drybackVwc : plan.morningDrybackVwc;
  const drybackPeak = projection ? projection.peak : plan.drybackReference;
  const previousDay = changed ? [] : (vwcRecorded.previous[0] ?? []);
  const plotted = (model: PlanningModel | null, projected: PlanningProjection | null) =>
    model
      ? [
          ...(projected?.points ?? model.vwc).map((point) => point.value),
          ...(model.p2Envelope ?? []),
          model.emergencyFloor ?? NaN,
        ]
      : [];
  const axis =
    heldAxis ??
    planningAxis([
      ...plotted(plan, projection),
      ...plotted(saved, savedProjection),
      drybackVwc ?? NaN,
      ...vwcRecorded.today.map((point) => point.value),
      ...(vwcRecorded.previous[0] ?? []).map((point) => point.value),
    ]);
  const wide = width >= 560;
  // The hours are the plan's own, from any lights-on: this day only gives them their names.
  const start = new Date(
    2000,
    0,
    1,
    0,
    Math.round((Number.isFinite(lightsOn) ? lightsOn : 0) * 60),
  );
  const day: GrowDay = {
    start: start.getTime(),
    lightsOff: start.getTime() + (plan.photoperiod > 0 ? plan.photoperiod : 24) * HOUR,
    end: start.getTime() + 24 * HOUR,
  };
  const at = (hour: number) => clock(day.start + hour * HOUR);
  const height = wide ? 372 : 300,
    ecHeight = wide ? 170 : 150;
  const frame = frameOf(width, height, day, [axis.min, axis.max], { top: 40, foot: 44 });
  const { top, base, y } = frame;
  const x = (hour: number) => frame.x(day.start + Math.min(24, Math.max(0, hour)) * HOUR);
  const span = axis.max - axis.min;
  const ecValues = [
    ...[0, 1, 2].map((phase) => parameters[`ec_target_p${phase}`]),
    ...[0, 1, 2].map((phase) => (changed ? baseline!.parameters[`ec_target_p${phase}`] : NaN)),
    ...ecRecorded.today.map((point) => point.value),
  ].filter((value) => Number.isFinite(value));
  const [heldEc, setHeldEc] = useState<[number, number] | null>(null);
  const ecRange: [number, number] = heldEc ?? [
    Math.max(0, Math.floor((Math.min(...ecValues, Infinity) - 0.4) * 2) / 2 || 0),
    Math.ceil((Math.max(...ecValues, -Infinity) + 0.4) * 2) / 2 || 6,
  ];
  if (!ecValues.length) [ecRange[0], ecRange[1]] = [0, 6];
  const ecFrame = frameOf(width, ecHeight, day, ecRange, { top: 16 });
  const ey = ecFrame.y;
  const p1 = plan.phases[1],
    p2 = plan.phases[2],
    p3 = plan.phases[3];
  const early = projection?.lightsOnVwc ?? null;
  const add = parameters.p0_dryback_drop_percent;
  const handles = [
    { key: "p1_target_vwc", hour: p1.end, position: parameters.p1_target_vwc, axis: "vwc" },
    {
      key: "p2_vwc_threshold",
      hour: (p2.start + p2.end) / 2,
      position: parameters.p2_vwc_threshold,
      axis: "vwc",
    },
    { key: "dryback_target", hour: 23.3, position: drybackVwc, axis: "dryback" },
    {
      key: "p0_dryback_drop_percent",
      hour: plan.phases[0].end,
      position: early !== null && Number.isFinite(add) ? early * (1 - add / 100) : null,
      axis: "drop",
    },
    {
      key: "p3_emergency_vwc_threshold",
      hour: p3.start + (24 - p3.start) * 0.4,
      position: parameters.p3_emergency_vwc_threshold,
      axis: "vwc",
    },
    ...plan.phases.slice(0, 3).map((phase) => ({
      key: `ec_target_${phase.id.toLowerCase()}`,
      hour: (phase.start + phase.end) / 2,
      position: parameters[`ec_target_${phase.id.toLowerCase()}`],
      axis: "ec",
    })),
  ].filter(
    (handle) =>
      handle.position !== null &&
      Number.isFinite(handle.position) &&
      Number.isFinite(parameters[handle.key]),
  );
  const commit = (key: string, value: number) => changePlanningValue(key, value, limits, onChange);
  function takeHold(event: PointerEvent<SVGCircleElement>) {
    const svg = event.currentTarget.ownerSVGElement;
    const matrix = svg?.getScreenCTM();
    if (!svg || !matrix || !matrix.d) return false;
    const point = svg.createSVGPoint();
    point.x = event.clientX;
    point.y = event.clientY;
    const localY = point.matrixTransform(matrix.inverse()).y;
    grab.current = { clientY: event.clientY, localY, scale: matrix.d };
    return true;
  }
  function letGo() {
    dragging.current = null;
    grab.current = null;
    heldTop.current = null;
    setHeldAxis(null);
    setHeldEc(null);
    setHeldTitle(null);
  }
  function drag(event: PointerEvent<SVGCircleElement>, handle: (typeof handles)[number]) {
    if (!onChange || dragging.current !== handle.key || !grab.current) return;
    const { clientY, localY, scale } = grab.current;
    const row = localY + (event.clientY - clientY) / scale;
    if (handle.axis === "ec") {
      const share = (ecFrame.base - row) / (ecFrame.base - ecFrame.top);
      return commit(handle.key, ecRange[0] + share * (ecRange[1] - ecRange[0]));
    }
    const vwcAt = axis.min + ((base - row) / (base - top)) * span;
    const next =
      handle.axis === "dryback" && drybackPeak
        ? (1 - vwcAt / drybackPeak) * 100
        : handle.axis === "drop" && early
          ? (1 - vwcAt / early) * 100
          : vwcAt;
    commit(handle.key, next);
  }
  // The reference line, with the straight P1 segment replaced by one riser per shot.
  const rampEnd = plan.vwc.findIndex((point) => point.phase === "P1");
  const drawn =
    plan.p1Steps.length && rampEnd > 0
      ? [
          ...plan.vwc.slice(0, rampEnd),
          ...plan.p1Steps.flatMap((step) => [
            { hour: step.hour, value: step.from },
            { hour: step.hour, value: step.to },
          ]),
          ...plan.vwc.slice(rampEnd),
        ]
      : plan.vwc;
  const line = (
    points: readonly { hour: number; value: number }[],
    scale: (value: number) => number = y,
  ) =>
    points
      .map((point, index) => `${index ? "L" : "M"}${px(x(point.hour))} ${px(scale(point.value))}`)
      .join("");
  const targetPath = line(projection?.points ?? drawn);
  // The axis follows the data, so pixel paths move when it rescales; this names a line by what it
  // plots, for checks that a saved line did not change while its draft did.
  const plottedValues = (points: readonly { hour: number; value: number }[]) =>
    points.map((point) => `${+point.hour.toFixed(3)}:${+point.value.toFixed(2)}`).join(" ");
  const shots =
    projection?.shots ??
    plan.p1Steps.map((step) => ({ ...step, phase: "P1" as PlanningPhaseId, emergency: false }));
  const shotCount = (phase: PlanningPhaseId) => shots.filter((shot) => shot.phase === phase).length;
  // P3's shots: those holding the dryback at its target, and the rescues at the rescue level.
  const nightShots = (rescue: boolean) =>
    shots.filter((shot) => shot.phase === "P3" && !!shot.emergency === rescue).length;
  // The night's lowest projected VWC: where the dryback got to, before any shot that holds it.
  const nightLow = Math.min(
    ...(projection?.points ?? [])
      .filter((point) => point.phase === "P3")
      .map((point) => point.value),
  );
  // These two describe the straight schematic, which the projected day replaces.
  const warnings = projection
    ? plan.warnings.filter(
        (warning) =>
          !/Overnight is shown flat|overnight reference reaches or crosses/.test(warning),
      )
    : plan.warnings;
  const now = vwcRecorded.today.at(-1),
    nowEc = ecRecorded.today.at(-1);
  const short = drybackVwc !== null && nightLow > drybackVwc + 0.5;
  const fills = trim(projection?.peak ?? parameters.p1_target_vwc);
  const title =
    fills === "-"
      ? `${name}’s day`
      : Number.isFinite(nightLow)
        ? `${name} fills to ${fills}%, then dries back to ${trim(nightLow)}% overnight`
        : `${name} fills to ${fills}%`;
  /** What one shot is: its number in the phase, when, how big and how far it lifts the zone. */
  const shotWords = (shot: (typeof shots)[number]) => {
    const inPhase = shots.filter((other) => other.phase === shot.phase);
    return `${shot.emergency ? "Rescue shot" : shot.phase === "P3" ? "Dryback hold shot" : `${shot.phase} shot`} ${
      inPhase.indexOf(shot) + 1
    } of ${inPhase.length}${shot.size === null ? "" : `, ${trim(shot.size, 2)}% of substrate`}, ${trim(shot.from)}% to ${trim(shot.to)}% VWC`;
  };
  /** The value of a drawn line at an hour. */
  const valueAt = (points: readonly { hour: number; value: number }[], hour: number) => {
    const after = points.findIndex((point) => point.hour >= hour);
    if (after < 0 || !points.length || hour < points[0].hour) return null;
    const a = points[Math.max(0, after - 1)],
      b = points[after];
    return b.hour === a.hour
      ? b.value
      : a.value + ((b.value - a.value) * (hour - a.hour)) / (b.hour - a.hour);
  };
  const point = (event: PointerEvent<SVGSVGElement>) => {
    if (dragging.current) return setPointed(null);
    const from = event.clientX - event.currentTarget.getBoundingClientRect().left;
    const time = frame.at(from);
    setPointed(time === null ? null : { hour: (time - day.start) / HOUR, x: from });
  };
  const tip = pointed && (
    <div
      className="chart-tip"
      style={{
        transform: `translate(${pointed.x > width - 220 ? pointed.x - 14 : pointed.x + 14}px, ${top}px)`,
      }}
      data-side={pointed.x > width - 220 ? "left" : undefined}
    >
      <b>{at(pointed.hour)}</b>
      {(() => {
        const read =
          now && pointed.hour <= now.hour ? valueAt(vwcRecorded.today, pointed.hour) : null;
        const planned = valueAt(projection?.points ?? drawn, pointed.hour);
        const before = changed
          ? valueAt(savedProjection?.points ?? saved!.vwc, pointed.hour)
          : null;
        const then = valueAt(previousDay, pointed.hour);
        const shot = shots.reduce<(typeof shots)[number] | null>(
          (best, item) =>
            Math.abs(item.hour - pointed.hour) <= 0.2 &&
            (!best || Math.abs(item.hour - pointed.hour) < Math.abs(best.hour - pointed.hour))
              ? item
              : best,
          null,
        );
        return (
          <>
            {read !== null && (
              <TipRow line="actual" value={`${trim(read)}%`}>
                read
              </TipRow>
            )}
            {planned !== null && (
              <TipRow line="plan" value={`${trim(planned)}%`}>
                {changed ? "with your change" : "planned"}
              </TipRow>
            )}
            {before !== null && (
              <TipRow line="context" value={`${trim(before)}%`}>
                as saved
              </TipRow>
            )}
            {then !== null && (
              <TipRow line="context" value={`${trim(then)}%`}>
                yesterday
              </TipRow>
            )}
            {shot && <p>{shotWords(shot)}</p>}
          </>
        );
      })()}
    </div>
  );
  const framePhases = plan.phases
    .filter((phase) => phase.end > phase.start)
    .map((phase) => ({
      phase: phase.id,
      start: day.start + phase.start * HOUR,
      end: day.start + phase.end * HOUR,
      now: phase.id === selectedPhase,
    }));
  const ecSteps = (values: Record<string, number>) =>
    plan.phases
      .slice(0, 3)
      .filter((phase) => Number.isFinite(values[`ec_target_${phase.id.toLowerCase()}`]))
      .map((phase, index, all) => {
        const level = ey(values[`ec_target_${phase.id.toLowerCase()}`]);
        const joined = index > 0 && all[index - 1].end === phase.start;
        return `${joined ? "L" : "M"}${px(x(phase.start))} ${px(level)}H${px(x(phase.end))}`;
      })
      .join("");
  /** The words beside a ring, where there is room for them. */
  const ringWords: Record<
    string,
    { text: string; dx: number; dy: number; anchor: "start" | "middle" | "end" }
  > = {
    p0_dryback_drop_percent: { text: `${trim(add)}% dryback`, dx: 12, dy: 21, anchor: "start" },
    p1_target_vwc: {
      text: `Peak ${trim(parameters.p1_target_vwc)}%`,
      dx: 12,
      dy: -9,
      anchor: "start",
    },
    p2_vwc_threshold: {
      text: `Trigger ${trim(parameters.p2_vwc_threshold)}%`,
      dx: 0,
      dy: 23,
      anchor: "middle",
    },
    dryback_target: {
      text: `Dryback ${trim(parameters.dryback_target)}%, down to ${trim(drybackVwc)}%`,
      dx: -14,
      dy: 21,
      anchor: "end",
    },
    p3_emergency_vwc_threshold: {
      text: `Rescue ${trim(parameters.p3_emergency_vwc_threshold)}%`,
      dx: 13,
      dy: -9,
      anchor: "start",
    },
  };
  const ring = (handle: (typeof handles)[number]) => {
    const editor = editors.find((item) => item.key === handle.key)!;
    const position = handle.position as number;
    const limit = limits[handle.key];
    const auto = locked.includes(handle.key);
    const editable = !!onChange && !!limit && !auto;
    const cx = x(handle.hour),
      cy = handle.axis === "ec" ? ey(position) : y(position);
    const words = ringWords[handle.key];
    return (
      <g key={handle.key}>
        {words && wide && (
          <text
            x={px(cx + words.dx)}
            y={px(cy + words.dy)}
            textAnchor={words.anchor}
            className="ink"
            style={HALO}
          >
            {words.text}
          </text>
        )}
        <circle
          cx={px(cx)}
          cy={px(cy)}
          r={editable ? 7.5 : 5}
          className={editable ? "plan-ring" : "plan-dot"}
        />
        {/* What is taken hold of: bigger than the ring, for a finger. */}
        <circle
          cx={px(cx)}
          cy={px(cy)}
          r={editable ? 18 : 7}
          fill="transparent"
          className={editable ? "planning-handle" : undefined}
          data-auto={auto ? handle.key : undefined}
          role={editable ? "slider" : undefined}
          tabIndex={editable ? 0 : undefined}
          aria-label={editable ? editor.label : undefined}
          aria-valuemin={editable ? limit.min : undefined}
          aria-valuemax={editable ? limit.max : undefined}
          aria-valuenow={editable ? parameters[handle.key] : undefined}
          aria-valuetext={editable ? `${parameters[handle.key]} ${editor.unit}` : undefined}
          aria-orientation={editable ? "vertical" : undefined}
          onPointerDown={(event) => {
            if (!editable || !takeHold(event)) return;
            heldTop.current = svgRef.current?.getBoundingClientRect().top ?? null;
            dragging.current = handle.key;
            setPointed(null);
            setHeldAxis(axis);
            setHeldEc(ecRange);
            setHeldTitle(title);
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={(event) => drag(event, handle)}
          onPointerUp={(event) => {
            letGo();
            if (event.currentTarget.hasPointerCapture(event.pointerId))
              event.currentTarget.releasePointerCapture(event.pointerId);
          }}
          onPointerCancel={letGo}
          onKeyDown={(event) => {
            const increase = ["ArrowUp", "ArrowRight"].includes(event.key);
            const decrease = ["ArrowDown", "ArrowLeft"].includes(event.key);
            if (!editable || (!increase && !decrease && !["Home", "End"].includes(event.key)))
              return;
            event.preventDefault();
            commit(
              handle.key,
              event.key === "Home"
                ? limit.min
                : event.key === "End"
                  ? limit.max
                  : parameters[handle.key] + (increase ? limit.step : -limit.step),
            );
          }}
        >
          <title>{`${editor.label}: ${parameters[handle.key]} ${editor.unit}${auto ? ". Auto setpoints sets it" : ""}`}</title>
        </circle>
      </g>
    );
  };
  const ecChart = ecValues.length > 0;
  return (
    <section className="planning-curve" aria-labelledby={`${id}-title`}>
      <div className="chart-block">
        <div className="chart-head">
          <div>
            <h2 id={`${id}-title`}>{heldTitle ?? title}</h2>
            <p>
              {description ??
                (onChange
                  ? "Drag a ring, or type a number under the chart. Nothing changes until you save it."
                  : "The targets for the selected day and zone.")}
            </p>
          </div>
          <div className="planning-side">
            {side}
            <ul className="legend" aria-label="Key">
              <li>
                <i data-key="plan" aria-hidden="true" />
                {changed ? "With your change" : "The plan"}
              </li>
              {changed && (
                <li>
                  <i data-key="context" aria-hidden="true" />
                  As saved
                </li>
              )}
              {hasRecorded && (
                <li>
                  <i aria-hidden="true" />
                  What the probe read
                </li>
              )}
              {previousDay.length > 1 && (
                <li>
                  <i data-key="context" aria-hidden="true" />
                  Yesterday
                </li>
              )}
            </ul>
          </div>
        </div>
        <div ref={container} className="chart-box planning-svg-wrap">
          <svg
            ref={svgRef}
            viewBox={`0 0 ${width} ${height}`}
            width={width}
            height={height}
            className="chart-svg"
            role="group"
            aria-label="Twenty-four-hour phase and setpoint planning curve"
            onPointerMove={(event) => event.pointerType === "mouse" && point(event)}
            onPointerLeave={() => setPointed(null)}
          >
            <title>
              {hasRecorded
                ? "Moisture from lights-on to the next lights-on. Orange is the plan its targets make, and black is what this zone’s probe read today."
                : "Moisture from lights-on to the next lights-on, as its targets make it. This is not recorded or forecast sensor data."}
            </title>
            <DayFrame
              frame={frame}
              day={day}
              ticks={niceTicks(axis.min, axis.max, wide ? 6 : 4)}
              unit={(value) => `${trim(value)}%`}
              phases={framePhases}
              names
            />
            {previousDay.length > 1 && (
              <path
                data-planning-line="recorded-vwc-previous"
                d={line(previousDay)}
                className="line-context"
              >
                <title>Recorded VWC, previous grow-day</title>
              </path>
            )}
            {changed && saved && saved.photoperiod > 0 && saved.vwc.length > 0 && (
              <path
                data-planning-line="baseline-vwc"
                data-planning-values={plottedValues(savedProjection?.points ?? saved.vwc)}
                d={line(savedProjection?.points ?? saved.vwc)}
                className="line-context"
              >
                <title>As saved</title>
              </path>
            )}
            {changed && saved && saved.photoperiod > 0 && saved.emergencyFloor !== null && (
              <line
                data-planning-line="baseline-p3-floor"
                x1={px(x(saved.phases[3].start))}
                x2={px(x(24))}
                y1={px(y(saved.emergencyFloor))}
                y2={px(y(saved.emergencyFloor))}
                className="line-context"
              >
                <title>{`Saved rescue level: ${saved.emergencyFloor}% VWC`}</title>
              </line>
            )}
            {plan.photoperiod > 0 && (
              <>
                {plan.emergencyFloor !== null && (
                  <line
                    data-planning-line="p3-floor"
                    data-planning-emergency={
                      plan.emergencyReferenceActive ? "reference-crosses-floor" : undefined
                    }
                    x1={px(x(p3.start))}
                    x2={px(x(24))}
                    y1={px(y(plan.emergencyFloor))}
                    y2={px(y(plan.emergencyFloor))}
                    className="level-line"
                  >
                    <title>{`Rescue shot when below ${plan.emergencyFloor}% VWC`}</title>
                  </line>
                )}
                {projection &&
                  Number.isFinite(parameters.p2_vwc_threshold) &&
                  p2.end > p2.start && (
                    <line
                      data-planning-line="p2-threshold"
                      x1={px(x(p2.start))}
                      x2={px(x(p2.end))}
                      y1={px(y(parameters.p2_vwc_threshold))}
                      y2={px(y(parameters.p2_vwc_threshold))}
                      className="level-line"
                    >
                      <title>{`Maintenance shot when below ${trim(parameters.p2_vwc_threshold)}% VWC. One fires whenever the zone reads below here.`}</title>
                    </line>
                  )}
                {drybackVwc !== null && (
                  <line
                    data-planning-line="dryback-target"
                    x1={px(x(p3.start))}
                    x2={px(x(24))}
                    y1={px(y(drybackVwc))}
                    y2={px(y(drybackVwc))}
                    className="level-line"
                  >
                    <title>
                      {`P3 dryback target, ${trim(drybackVwc)}% VWC (${parameters.dryback_target}% below the peak). P3 holds the zone here overnight. P0 does not end at this level. It ends once moisture has dropped by the additional dryback from its highest reading since lights-on, at the latest first shot, or at once under the rescue level.`}
                    </title>
                  </line>
                )}
                {targetPath && (
                  <path
                    data-planning-line="vwc"
                    data-planning-values={plottedValues(projection?.points ?? drawn)}
                    d={targetPath}
                    className="line-plan"
                  />
                )}
                {vwcRecorded.today.length > 1 && (
                  <path
                    data-planning-line="recorded-vwc"
                    d={line(vwcRecorded.today)}
                    className="line-actual"
                  >
                    <title>Recorded VWC, this grow-day (lights-on to lights-on)</title>
                  </path>
                )}
                {/* Each shot, along the foot. */}
                <g
                  data-planning-cadence={
                    shots.some((shot) => shot.phase !== "P1") ? "projected" : "p1"
                  }
                >
                  {shots.map((shot) => (
                    <path
                      key={`${shot.phase}-${shot.hour}`}
                      data-planning-shot={shot.phase}
                      d={`M${px(x(shot.hour))} ${base + 28}V${base + 40}`}
                      className={shot.emergency ? "plan-shot rescue" : "plan-shot"}
                    >
                      <title>{`${at(shot.hour)}: ${shotWords(shot)}`}</title>
                    </path>
                  ))}
                </g>
                {now && (
                  <g data-planning-now="vwc">
                    <path d={`M${px(x(now.hour))} ${top - 6}V${base}`} className="now-line" />
                    <circle cx={px(x(now.hour))} cy={px(y(now.value))} r={6} className="now-dot" />
                  </g>
                )}
                {handles.filter((handle) => handle.axis !== "ec").map(ring)}
                {now && (
                  <text
                    {...nowWords(
                      { x: x(now.hour), y: y(now.value) },
                      { left: frame.left, right: width - frame.right, top, base },
                      // Up the ramp, the plan climbs away to the right of now.
                      now.hour < plan.phases[1].end,
                    )}
                    className="ink"
                    style={HALO}
                  >
                    {trim(now.value)}% now
                  </text>
                )}
              </>
            )}
            {pointed && <path d={`M${px(pointed.x)} ${top - 6}V${base}`} className="point-line" />}
          </svg>
          {tip}
        </div>
        {/* Under the chart, so the chart stays put while a ring is dragged. */}
        {projection && (
          <p className="planning-says" data-planning-says>
            <Clock aria-hidden="true" />
            <span>
              {short
                ? `At the rate it dries, it’s still at ${trim(projection.lightsOnVwc)}% at lights-on, ${trim(projection.lightsOnVwc - drybackVwc!)} points short of the ${trim(drybackVwc)}% dryback target.`
                : `${shotCount("P2") || "No"} maintenance ${shotCount("P2") === 1 ? "shot" : "shots"}, then it dries to ${trim(nightLow)}% overnight${nightShots(false) ? `, where ${nightShots(false)} ${nightShots(false) === 1 ? "shot holds" : "shots hold"} it` : ""}${nightShots(true) ? `, with ${nightShots(true)} rescue ${nightShots(true) === 1 ? "shot" : "shots"}` : ""}. A forecast, not a timetable. The controller waters by the probe.`}
            </span>
          </p>
        )}
        {advice && projection && (
          <div
            className="callout planning-advice"
            data-tone="warning"
            data-planning-advice="p2-text"
          >
            <p>
              <strong>
                {advice.shots
                  ? `The first maintenance shot isn’t until ${at(advice.firstShotHour ?? 0)}.`
                  : "These targets give no maintenance shots."}
              </strong>{" "}
              One goes in only once moisture is under the maintenance trigger. That’s{" "}
              {trim(advice.pointsToThreshold)} points down from the start of P2, about{" "}
              {trim(advice.hoursToThreshold)} hours at {projection.rates.day} points an hour. For
              shots from the start of P2, move the trigger up to about{" "}
              {trim(advice.suggestedThreshold)}%, just under the peak. They’d then come about every{" "}
              {trim(advice.repeatHours)} hours.
            </p>
          </div>
        )}
      </div>
      {ecChart && (
        <div className="chart-block">
          <div className="chart-head">
            <div>
              <h3>Root-zone EC against each phase’s target</h3>
              <p>mS/cm, on its own scale. There’s no target overnight.</p>
            </div>
          </div>
          <div className="chart-box planning-svg-wrap">
            <svg
              viewBox={`0 0 ${width} ${ecHeight}`}
              width={width}
              height={ecHeight}
              className="chart-svg"
              role="group"
              aria-label="Root-zone EC targets by phase"
            >
              <DayFrame
                frame={ecFrame}
                day={day}
                ticks={niceTicks(ecRange[0], ecRange[1], 3)}
                unit={(value) => trim(value, 2)}
                phases={framePhases}
              />
              {changed && ecSteps(baseline!.parameters) && (
                <path
                  data-planning-line="baseline-ec"
                  d={ecSteps(baseline!.parameters)}
                  className="line-context"
                />
              )}
              {plan.photoperiod > 0 && ecSteps(parameters) && (
                <path data-planning-line="ec" d={ecSteps(parameters)} className="line-plan">
                  <title>Each phase’s EC target. It predicts no salt response.</title>
                </path>
              )}
              {ecRecorded.today.length > 1 && (
                <path
                  data-planning-line="recorded-ec"
                  d={line(ecRecorded.today, ey)}
                  className="line-actual"
                >
                  <title>Recorded pore EC, this grow-day</title>
                </path>
              )}
              {nowEc && (
                <>
                  <path
                    d={`M${px(x(nowEc.hour))} ${ecFrame.top - 6}V${ecFrame.base}`}
                    className="now-line"
                  />
                  <circle
                    cx={px(x(nowEc.hour))}
                    cy={px(ey(nowEc.value))}
                    r={6}
                    className="now-dot"
                  />
                </>
              )}
              {handles.filter((handle) => handle.axis === "ec").map(ring)}
              {nowEc && (
                <text
                  {...nowWords(
                    { x: x(nowEc.hour), y: ey(nowEc.value) },
                    {
                      left: ecFrame.left,
                      right: width - ecFrame.right,
                      top: ecFrame.top,
                      base: ecFrame.base,
                    },
                  )}
                  className="ink"
                  style={HALO}
                >
                  {trim(nowEc.value)} now
                </text>
              )}
            </svg>
          </div>
        </div>
      )}
      {warnings.length > 0 && (
        <div className="callout planning-warnings" data-tone="warning" role="status">
          <TriangleAlert size={18} aria-hidden="true" />
          <div>
            {warnings.map((warning) => (
              <p key={warning}>{warning}</p>
            ))}
          </div>
        </div>
      )}
      {plan.missing.length > 0 && (
        <p className="planning-missing muted small">
          Not supplied: {plan.missing.join(", ")}. Missing targets are not plotted.
        </p>
      )}
      <details className="planning-assumptions">
        <summary>How this is worked out</summary>
        {projection ? (
          <>
            <p>
              <strong>Projected day.</strong> P0 dries on from {trim(projection.lightsOnVwc)}% at
              lights-on.{" "}
              {Number.isFinite(parameters.p0_maximum_wait_time)
                ? "It is drawn to the latest first shot."
                : "It is drawn for an hour, as the latest first shot is not set."}{" "}
              The controller starts the ramp sooner once moisture has dropped by the additional
              dryback, and at once under the rescue level.{" "}
              {shotCount("P1")
                ? `P1 is drawn with all ${shotCount("P1")} shots it can fire, ${parameters.p1_time_between_shots} minutes apart, up to ${trim(parameters.p1_target_vwc)}%. It can end sooner, once moisture reaches the peak with the minimum P1 shots in.`
                : `P1 climbs to ${trim(parameters.p1_target_vwc)}% (no steps are drawn without Maximum P1 shots and Time between P1 shots).`}{" "}
              {parameters.p1_additional_runoff > 0
                ? `With additional runoff set, the ramp then keeps firing past the peak until another ${trim(parameters.p1_additional_runoff)}% of the substrate has gone through. Those shots are not drawn. Maximum P1 shots and the daily water limit still cap them. `
                : ""}
              P2 fires a {trim(parameters.p2_shot_size)}% shot each time VWC falls below{" "}
              {trim(parameters.p2_vwc_threshold)}% ({shotCount("P2") || "none"} projected).{" "}
              {nightShots(false) && drybackVwc !== null
                ? `P3 dries down to the ${trim(drybackVwc)}% dryback target and ${nightShots(false)} shot(s) hold it there, ${trim(projection.lightsOnVwc)}% at lights-on`
                : `P3 dries down overnight to ${trim(projection.lightsOnVwc)}%`}
              {nightShots(true)
                ? `, with ${nightShots(true)} rescue shot(s) at the rescue level`
                : ""}
              .
            </p>
            <p>
              It dries {projection.rates.day} points/h with the lights on (
              {projection.measured.day
                ? "measured from this zone"
                : "a typical flowering-room rate, until this zone has history"}
              ) and {projection.rates.night} points/h with them off (
              {projection.measured.night ? "measured" : "nominal"}). Each shot is drawn retaining{" "}
              {retention && retention > 0
                ? `${trim(projection.retention, 2)} points per 1% (this zone’s learned gain)`
                : "all of its water, which is the most it can do"}
              . Shot timing is a projection from those rates, not a schedule. The controller fires
              on the probe reading.
            </p>
          </>
        ) : (
          plan.p1Windows.length > 0 && (
            <p>
              P1 shows all {plan.p1Windows.length} shots it can fire as steps,{" "}
              {parameters.p1_time_between_shots} minutes apart. It can end sooner, once moisture
              reaches the peak.
            </p>
          )
        )}
        <p>
          VWC is absolute water content (%). Dryback is a relative drop from the reference peak, not
          percentage points.
          {drybackPeak !== null && drybackVwc !== null
            ? ` A ${parameters.dryback_target}% P3 dryback target from the ${Number(drybackPeak.toFixed(2))}% VWC ${projection ? "projected peak" : "reference"} ends at ${Number(drybackVwc.toFixed(2))}% VWC.`
            : ""}{" "}
          The rescue level is separate from the dryback. Routine watering stops when P3 starts.
          Overnight, shots the size of a rescue shot hold the zone at its P3 dryback target, and a
          rescue shot fires under the rescue level.
          {Number.isFinite(parameters.p3_emergency_shot_size)
            ? ` The ${parameters.p3_emergency_shot_size}% rescue shot fires only when the controller’s safety checks allow it.`
            : ""}
        </p>
        <ul>
          {plan.notes.map((note) => (
            <li key={note}>{typeset(note)}</li>
          ))}
        </ul>
      </details>
    </section>
  );
}
