import { type ReactNode } from "react";
import { number, time as clock } from "@/components/dashboard";
import {
  amount,
  blockText,
  changeText,
  shotText,
  STOPPED,
  TARGETS,
  type Lane,
  type Layers,
} from "@/components/day-timeline";
import { ChartBox, DayFrame, frameOf, TipRow, type Frame } from "@/components/chart-box";
import { columnPath, HALO, linePath, niceTicks, nowWords, px } from "@/lib/chart";
import {
  atHour,
  phaseAt,
  readingsPath,
  type GrowDay,
  type Reading,
  type TargetStep,
  type TypicalPoint,
} from "@/lib/day-timeline";
import { PHASE_LONG } from "@/lib/phases";
import { zoneDay } from "@/lib/zone-day";
import "./zone-rows.css";

const HOUR = 3_600_000;
/** The value of a line at a moment, between its points; null outside them or in a gap. */
function valueOf(points: readonly Reading[], time: number): number | null {
  const after = points.findIndex((point) => point.time >= time);
  if (after < 0 || !points.length || time < points[0].time) return null;
  const a = points[Math.max(0, after - 1)],
    b = points[after];
  return b.time === a.time
    ? b.value
    : a.value + ((b.value - a.value) * (time - a.time)) / (b.time - a.time);
}
/** The reading nearest a moment, if one was taken within a quarter of an hour of it. */
const readAt = (points: readonly Reading[], time: number) => {
  const best = points.reduce<Reading | null>(
    (near, point) =>
      !near || Math.abs(point.time - time) < Math.abs(near.time - time) ? point : near,
    null,
  );
  return best && Math.abs(best.time - time) <= 15 * 60_000 ? best : null;
};

/** The targets as one stepped line, joined where one step starts as the last ends. */
function steps(targets: TargetStep[], { x, y }: Frame) {
  return targets
    .map((step, index) => {
      const joined = index > 0 && targets[index - 1].end === step.start;
      return `${joined ? "L" : "M"}${px(x(step.start))} ${px(y(step.value))}H${px(x(step.end))}`;
    })
    .join("");
}
/** A label at the start of each target step, where it fits without touching the one before. */
function targetLabels(targets: TargetStep[], { x, w, right }: Frame) {
  const labels: { x: number; value: number; text: string; under: boolean }[] = [];
  let free = 0;
  for (const step of targets) {
    const text = step.stopped ? STOPPED : `${TARGETS[step.phase]} ${number(step.value)}%`;
    const width = text.length * 6.7 + 12;
    const left = Math.max(x(step.start) + 5, free);
    // A label may run on past a short step, but P0's lower dryback level only where it fits.
    const room = step.phase === "P0" ? width : 24;
    if (
      x(step.end) - x(step.start) < room ||
      left > x(step.end) - 12 ||
      left + width > w - right + 4
    )
      continue;
    // The same target carried on, from what was recorded into the forecast, is named once.
    if (labels.at(-1)?.text === text) continue;
    // The readings are over the trigger by day, and over the night's level until late in it.
    labels.push({ x: left, value: step.value, text, under: step.phase === "P2" });
    free = left + width + 8;
  }
  return labels;
}
/** The typical day's middle half as an area and its median as a line, broken where too few days
 * were recorded. */
function typicalPaths(typical: TypicalPoint[], x: (hour: number) => number, y: Frame["y"]) {
  const runs: TypicalPoint[][] = [];
  typical.forEach((point, index) => {
    if (index && point.hour - typical[index - 1].hour < 0.2) runs.at(-1)!.push(point);
    else runs.push([point]);
  });
  const line = (run: TypicalPoint[], key: "low" | "median" | "high") =>
    run.map((point) => `${px(x(point.hour))} ${px(y(point[key]))}`);
  return {
    area: runs
      .map((run) => `M${[...line(run, "high"), ...line([...run].reverse(), "low")].join("L")}Z`)
      .join(""),
    median: runs.map((run) => `M${line(run, "median").join("L")}`).join(""),
  };
}
const diamond = (cx: number, cy: number) =>
  `M${px(cx)} ${px(cy - 5)}L${px(cx + 5)} ${px(cy)}L${px(cx)} ${px(cy + 5)}L${px(cx - 5)} ${px(cy)}Z`;

interface ChartProps {
  lane: Lane;
  lanes: Lane[];
  day: GrowDay;
  now: number;
  shared: boolean;
  phone: boolean;
}
/** The phases over the big charts: as recorded, then as expected. */
const framePhases = ({ lane, lanes, day, now, shared }: ChartProps) =>
  zoneDay(lane, lanes, day, now, shared).phases.map((phase) => ({
    ...phase,
    now: phase.state === "now",
  }));

/** A zone's moisture over its grow-day: what the probe read, the rest as forecast, what the
 * controller aims at in each phase, and the day it is compared with. Setting changes are marked where
 * they were made. */
export function MoistureChart({ layers, ...props }: ChartProps & { layers: Layers }) {
  const { lane, day, now, phone } = props;
  const hourOf = (time: number) => (time - day.start) / HOUR;
  const { points, gaps } = lane;
  const last = points.at(-1);
  const ahead = layers.projected
    ? (lane.projection?.points ?? []).filter((point) => point.time >= now)
    : [];
  const forecast = last && ahead.length ? [last, ...ahead] : ahead;
  const targets = layers.targets ? lane.targets : [];
  const yesterday = layers.compared && layers.compare === "yesterday" ? lane.yesterday : null;
  const before = (yesterday?.points ?? [])
    .filter((point) => point.hour <= hourOf(day.end))
    .map((point) => ({ time: day.start + point.hour * HOUR, value: point.value }));
  // Earlier days sit on today's hours by how long since their own lights-on.
  const beforeGaps = (yesterday?.gaps ?? []).map((gap) => ({
    start: day.start + gap.start - yesterday!.day.start,
    end: day.start + gap.end - yesterday!.day.start,
  }));
  const typical =
    layers.compared && layers.compare === "typical"
      ? lane.typical.filter((point) => point.hour <= hourOf(day.end))
      : [];
  const drawn = [
    ...points.map((point) => point.value),
    ...before.map((point) => point.value),
    ...typical.flatMap((point) => [point.low, point.high]),
    ...ahead.map((point) => point.value),
  ];
  // A target within one span of what is drawn widens the chart. One further off is at its edge, with
  // an arrow.
  const lowest = drawn.length ? Math.min(...drawn) : 40,
    highest = drawn.length ? Math.max(...drawn) : 70,
    spread = Math.max(1, highest - lowest);
  const close = targets
    .map((step) => step.value)
    .filter((value) => value >= lowest - spread && value <= highest + spread);
  let low = Math.min(lowest, ...close),
    high = Math.max(highest, ...close);
  if (high - low < 8) [low, high] = [(low + high) / 2 - 4, (low + high) / 2 + 4];
  const pad = (high - low) * 0.06;
  const range: [number, number] = [low - pad, high + pad];
  const edge = (value: number) => Math.min(range[1], Math.max(range[0], value));
  const top = 40;
  const tip = (time: number): ReactNode => {
    const read = time <= now ? readAt(points, time) : null;
    const next = time > now ? valueOf(forecast, time) : null;
    const then = yesterday ? atHour(yesterday.points, hourOf(time), yesterday.gaps) : null;
    const usual = typical.find((point) => Math.abs(point.hour - hourOf(time)) <= 1 / 12);
    const target = targets.find((step) => step.start <= time && time < step.end);
    const phase = phaseAt(lane.bands, time);
    const change = lane.changes.find((item) => Math.abs(item.time - time) <= 6 * 60_000);
    const held = lane.blocks.find((block) => block.start <= time && time <= block.end);
    return (
      <>
        <b>
          {clock(read?.time ?? time)}
          {phase ? `, ${phase}` : ""}
        </b>
        {read && (
          <TipRow line="actual" value={`${number(read.value)}%`}>
            read
          </TipRow>
        )}
        {next !== null && (
          <TipRow line="plan" value={`${number(next)}%`}>
            forecast
          </TipRow>
        )}
        {then !== null && (
          <TipRow line="context" value={`${number(then)}%`}>
            yesterday
          </TipRow>
        )}
        {usual && (
          <TipRow line="context" value={`${number(usual.median)}%`}>
            on a typical day
          </TipRow>
        )}
        {target && (
          <TipRow line="level" value={`${number(target.value)}%`}>
            {target.stopped ? "a top-up only below this" : TARGETS[target.phase].toLowerCase()}
          </TipRow>
        )}
        {change && <p>{changeText(change)}</p>}
        {held && <p>{blockText(held, lane)}</p>}
        {!read && next === null && <p>{time > now ? "No forecast" : "Nothing recorded"}</p>}
      </>
    );
  };
  return (
    <ChartBox
      height={phone ? 264 : 340}
      frame={(w, h) => frameOf(w, h, day, range, { top })}
      tip={tip}
      label={`${lane.zone.name}'s moisture today${last ? `, ${number(last.value)}% at ${clock(last.time)}` : ", nothing recorded yet"}${ahead.length ? ", with the rest of the day as forecast" : ""}.`}
    >
      {(frame) => {
        const { x, y, base, left, w, right } = frame;
        // Watering, or on its way up the ramp: the forecast climbs away to the right of now.
        const soon = valueOf(forecast, now + 40 * 60_000);
        const climbing = !!last && soon !== null && soon > last.value + 0.8;
        const labels = targetLabels(targets, frame);
        const usual = typicalPaths(typical, (hour) => x(day.start + hour * HOUR), y);
        const wide = w >= 560;
        return (
          <>
            <DayFrame
              frame={frame}
              day={day}
              ticks={niceTicks(range[0], range[1], phone ? 4 : 6)}
              unit={(value) => `${number(value)}%`}
              phases={framePhases(props)}
              names
            />
            {typical.length > 0 && (
              <>
                <path d={usual.area} className="typical-area" />
                <path d={usual.median} className="line-context" />
              </>
            )}
            {before.length > 1 && (
              <path d={readingsPath(before, x, y, beforeGaps)} className="line-context" />
            )}
            {targets.length > 0 && (
              <path
                d={steps(
                  targets.map((step) => ({ ...step, value: edge(step.value) })),
                  frame,
                )}
                className="level-line"
              />
            )}
            {forecast.length > 1 && (
              <path d={linePath(forecast, (point) => x(point.time), y)} className="line-plan" />
            )}
            {points.length > 1 && (
              <path d={readingsPath(points, x, y, gaps)} className="line-actual" />
            )}
            {wide &&
              labels.map((label, index) => (
                <text
                  key={index}
                  x={px(label.x)}
                  y={px(
                    y(edge(label.value)) +
                      (label.value > range[1] || (label.under && y(edge(label.value)) + 18 < base)
                        ? 16
                        : -6),
                  )}
                  style={HALO}
                >
                  {label.text}
                  {label.value < range[0] ? " ↓" : label.value > range[1] ? " ↑" : ""}
                </text>
              ))}
            {lane.changes.map((change, index) => (
              <path key={index} d={diamond(x(change.time), base)} className="change-mark" />
            ))}
            <path d={`M${px(x(now))} ${top - 6}V${base}`} className="now-line" />
            {last && (
              <>
                <circle cx={px(x(last.time))} cy={px(y(last.value))} r={6} className="now-dot" />
                <text
                  {...nowWords(
                    { x: x(last.time), y: y(last.value) },
                    { left, right: w - right, top, base },
                    climbing,
                  )}
                  className="ink"
                  style={HALO}
                >
                  {number(last.value)}% now
                </text>
              </>
            )}
          </>
        );
      }}
    </ChartBox>
  );
}

/** A zone's root-zone EC under its moisture, on the same hours and on its own scale: what the probe
 * read against each phase's target. */
export function EcChart({
  readings,
  before,
  targets,
  ...props
}: ChartProps & {
  readings: Reading[];
  /** Yesterday's, moved onto today's hours. */
  before: Reading[];
  /** The EC target of each phase that has one. */
  targets: Record<string, number | undefined>;
}) {
  const { lane, day, now, phone } = props;
  const phases = framePhases(props);
  const aims = phases.flatMap((phase) => {
    const value = targets[phase.phase];
    return value === undefined ? [] : [{ ...phase, value }];
  });
  const last = readings.at(-1);
  const values = [
    ...readings.map((point) => point.value),
    ...before.map((point) => point.value),
    ...aims.map((aim) => aim.value),
  ];
  let low = values.length ? Math.min(...values) : 2,
    high = values.length ? Math.max(...values) : 4;
  if (high - low < 1) [low, high] = [(low + high) / 2 - 0.5, (low + high) / 2 + 0.5];
  const pad = (high - low) * 0.08;
  const range: [number, number] = [Math.max(0, low - pad), high + pad];
  const lastAim = aims.at(-1);
  return (
    <ChartBox
      height={phone ? 150 : 180}
      frame={(w, h) => frameOf(w, h, day, range)}
      label={`${lane.zone.name}'s root-zone EC today against its targets${last ? `, ${number(last.value)} mS/cm now` : ""}.`}
      tip={(time) => {
        const read = time <= now ? readAt(readings, time) : null;
        const then = valueOf(before, time);
        const aim = aims.find((item) => item.start <= time && time < item.end);
        return (
          <>
            <b>{clock(read?.time ?? time)}</b>
            {read && (
              <TipRow line="actual" value={`${number(read.value, 2)} mS/cm`}>
                read
              </TipRow>
            )}
            {then !== null && (
              <TipRow line="context" value={`${number(then, 2)} mS/cm`}>
                yesterday
              </TipRow>
            )}
            {aim && (
              <TipRow line="plan" value={`${number(aim.value, 2)} mS/cm`}>
                target in {aim.phase}
              </TipRow>
            )}
            {!read && then === null && !aim && <p>Nothing recorded</p>}
          </>
        );
      }}
    >
      {(frame) => {
        const { x, y, top, base, left, w, right } = frame;
        return (
          <>
            <DayFrame
              frame={frame}
              day={day}
              ticks={niceTicks(range[0], range[1], 3)}
              unit={(value) => number(value, 2)}
              phases={phases}
            />
            {before.length > 1 && (
              <path d={linePath(before, (point) => x(point.time), y)} className="line-context" />
            )}
            {aims.length > 0 && (
              <path
                d={aims
                  .map(
                    (aim, index) =>
                      `${index && aims[index - 1].end === aim.start ? "L" : "M"}${px(x(aim.start))} ${px(y(aim.value))}H${px(x(aim.end))}`,
                  )
                  .join("")}
                className="line-plan"
              />
            )}
            {readings.length > 1 && (
              <path d={linePath(readings, (point) => x(point.time), y)} className="line-actual" />
            )}
            <path d={`M${px(x(now))} ${top - 6}V${base}`} className="now-line" />
            {lastAim && w >= 560 && x(lastAim.end) < w - 110 && (
              <text x={px(x(lastAim.end) + 9)} y={px(y(lastAim.value) + 4.3)}>
                Target {number(lastAim.value, 2)}
              </text>
            )}
            {last && (
              <>
                <circle cx={px(x(last.time))} cy={px(y(last.value))} r={6} className="now-dot" />
                <text
                  {...nowWords(
                    { x: x(last.time), y: y(last.value) },
                    { left, right: w - right, top, base },
                  )}
                  className="ink"
                  style={HALO}
                >
                  {number(last.value)} now
                </text>
              </>
            )}
          </>
        );
      }}
    </ChartBox>
  );
}

/** Every shot of the day as a column, by the water it gives: the ones still to come paler. What held
 * the zone back is along the foot. */
export function ShotsChart(props: ChartProps) {
  const { lane, lanes, day, now, shared, phone } = props;
  const { ahead } = zoneDay(lane, lanes, day, now, shared);
  const measured = lane.shots.some((shot) => lane.water((shot.end - shot.start) / 1000) !== null);
  const shots = [
    ...lane.shots.map((shot) => ({
      time: shot.start,
      value: measured
        ? (lane.water((shot.end - shot.start) / 1000) ?? 0)
        : (shot.end - shot.start) / 60_000,
      text: shotText(shot, lane),
      ahead: false,
    })),
    ...(measured || !lane.shots.length
      ? ahead.map((shot) => ({
          time: shot.time,
          value: lane.sized(shot.size) ?? 0,
          text: `${PHASE_LONG[shot.phase] ?? shot.phase} shot, forecast`,
          ahead: true,
        }))
      : []),
  ];
  const most = Math.max(...shots.map((shot) => shot.value), 0) || 1;
  const biggest = shots.reduce<(typeof shots)[number] | null>(
    (best, shot) => (!shot.ahead && (!best || shot.value > best.value) ? shot : best),
    null,
  );
  const lastShot = shots.filter((shot) => !shot.ahead).at(-1);
  const unit = !measured && lane.shots.length ? "min" : lane.view === "plant" ? "mL" : "L";
  return (
    <ChartBox
      height={phone ? 140 : 158}
      frame={(w, h) => frameOf(w, h, day, [0, most * 1.02], { top: 24 })}
      label={`${lane.zone.name}'s ${lane.shots.length} shots today${ahead.length ? ` and the ${ahead.length} more expected` : ""}, by the water each gives.`}
      tip={(time) => {
        const nearest = shots.reduce<(typeof shots)[number] | null>(
          (best, shot) =>
            !best || Math.abs(shot.time - time) < Math.abs(best.time - time) ? shot : best,
          null,
        );
        const held = lane.blocks.find((block) => block.start <= time && time <= block.end);
        const close = nearest && Math.abs(nearest.time - time) <= 12 * 60_000 ? nearest : null;
        if (!close && !held) return null;
        return (
          <>
            <b>{clock(close?.time ?? time)}</b>
            {close && (
              <TipRow
                line="water"
                value={
                  unit === "min"
                    ? `${number(close.value)} min`
                    : amount(lane, close.value).replace(" per plant", " a plant")
                }
              >
                {close.ahead ? "forecast" : "given"}
              </TipRow>
            )}
            {close && <p>{close.text}</p>}
            {held && <p>{blockText(held, lane)}</p>}
          </>
        );
      }}
    >
      {(frame) => {
        const { x, y, base, top, left, w, right } = frame;
        const bar = w < 560 ? 4 : 8;
        return (
          <>
            <DayFrame
              frame={frame}
              day={day}
              ticks={niceTicks(0, most, 2)}
              unit={(value) => `${number(value)} ${unit}`}
            />
            {lane.blocks.map((block, index) => (
              <rect
                key={index}
                x={px(x(block.start))}
                y={base - 5}
                width={px(Math.max(3, x(block.end) - x(block.start)))}
                height={5}
                className="hold-area"
                data-kind={block.kind}
              />
            ))}
            {shots.map((shot, index) => (
              <path
                key={index}
                d={columnPath(x(shot.time) - bar / 2, bar, y(shot.value), base)}
                className={shot.ahead ? "shot-mark ahead" : "shot-mark"}
              />
            ))}
            {w >= 560 &&
              [biggest, lastShot === biggest ? null : lastShot].map(
                (shot) =>
                  shot && (
                    <text
                      key={shot.time}
                      x={px(x(shot.time))}
                      y={px(y(shot.value) - 7)}
                      textAnchor="middle"
                      className="ink"
                      style={HALO}
                    >
                      {number(shot.value)}
                    </text>
                  ),
              )}
            <path d={`M${left} ${base}H${w - right}`} className="baseline" />
            <path d={`M${px(x(now))} ${top - 6}V${base}`} className="now-line" />
          </>
        );
      }}
    </ChartBox>
  );
}
