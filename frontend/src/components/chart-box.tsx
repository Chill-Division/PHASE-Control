import { useRef, useState, type PointerEvent, type ReactNode } from "react";
import { useWidth } from "@/components/use-layout";
import { hourLabel, hourTicks, px } from "@/lib/chart";
import type { GrowDay, Span } from "@/lib/day-timeline";
import { PHASE_LONG } from "@/lib/phases";
import "./chart-box.css";

/** Where a chart draws: its edges, and a value's and a time's place in them. */
export interface Frame {
  w: number;
  h: number;
  left: number;
  right: number;
  top: number;
  base: number;
  x: (time: number) => number;
  y: (value: number) => number;
  /** The time under a point `px` from the chart's left edge, or null outside the plot. */
  at: (x: number) => number | null;
}
export function frameOf(
  w: number,
  h: number,
  span: Span,
  [low, high]: [number, number],
  { top = 14, foot = 30, left = w < 560 ? 38 : 46, right = w < 560 ? 8 : 20 } = {},
): Frame {
  const base = h - foot,
    width = w - left - right;
  return {
    w,
    h,
    left,
    right,
    top,
    base,
    x: (time) =>
      left + Math.max(0, Math.min(1, (time - span.start) / (span.end - span.start))) * width,
    y: (value) => base - ((value - low) / (high - low || 1)) * (base - top),
    at: (x) =>
      x < left || x > w - right
        ? null
        : span.start + ((x - left) / width) * (span.end - span.start),
  };
}

/** A chart at the width it is shown, with the numbers at the moment pointed at. `tip` says them. A
 * finger taps for them; the text under the chart and the lists beside it say the same without. */
export function ChartBox({
  height,
  label,
  frame,
  children,
  tip,
}: {
  height: number;
  /** The chart in a sentence, for a screen reader. */
  label: string;
  frame: (w: number, h: number) => Frame;
  children: (frame: Frame) => ReactNode;
  tip?: (time: number) => ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const w = useWidth(box);
  const [at, setAt] = useState<number | null>(null);
  const drawn = w > 0 ? frame(w, height) : null;
  const point = (event: PointerEvent<HTMLDivElement>) => {
    if (!drawn || !tip) return;
    setAt(drawn.at(event.clientX - event.currentTarget.getBoundingClientRect().left));
  };
  const said = at !== null && drawn && tip ? tip(at) : null;
  const x = drawn && at !== null ? drawn.x(at) : 0;
  return (
    <div
      className="chart-box"
      ref={box}
      style={{ height }}
      onPointerMove={(event) => event.pointerType === "mouse" && point(event)}
      onPointerDown={point}
      onPointerLeave={() => setAt(null)}
    >
      {drawn && (
        <svg
          className="chart-svg"
          width={w}
          height={height}
          viewBox={`0 0 ${w} ${height}`}
          role="img"
          aria-label={label}
        >
          {children(drawn)}
          {said && <path d={`M${px(x)} ${drawn.top - 6}V${drawn.base}`} className="point-line" />}
        </svg>
      )}
      {said && (
        <div
          className="chart-tip"
          style={{ transform: `translate(${x > w - 220 ? x - 14 : x + 14}px, ${drawn!.top}px)` }}
          data-side={x > w - 220 ? "left" : undefined}
        >
          {said}
        </div>
      )}
    </div>
  );
}

/** One thing a tip says: its line's colour, its value, and what it is. */
export function TipRow({
  line,
  value,
  children,
}: {
  line?: "actual" | "plan" | "context" | "level" | "water";
  value: ReactNode;
  children: ReactNode;
}) {
  return (
    <div>
      <i data-key={line} aria-hidden="true" />
      <b>{value}</b> {children}
    </div>
  );
}

export interface FramePhase extends Span {
  phase: string;
  now?: boolean;
}
/** What the day charts share: the night, the ruled levels, the hours and the phases over them. */
export function DayFrame({
  frame,
  day,
  ticks,
  unit,
  phases = [],
  names = false,
}: {
  frame: Frame;
  day: GrowDay;
  ticks: number[];
  unit: (value: number) => string;
  phases?: FramePhase[];
  /** With the phases' names over the plot. */
  names?: boolean;
}) {
  const { w, right, left, top, base, x, y } = frame;
  const night = x(day.lightsOff);
  return (
    <>
      <rect
        x={px(night)}
        y={top - 6}
        width={px(Math.max(0, w - right - night))}
        height={px(base - top + 6)}
        className="night"
      />
      {ticks.map((value) => (
        <g key={value}>
          <path d={`M${left} ${px(y(value))}H${w - right}`} className="grid" />
          <text x={left - 9} y={px(y(value) + 4.3)} textAnchor="end">
            {unit(value)}
          </text>
        </g>
      ))}
      {hourTicks(day.start, day.end, w).map((time) => (
        <text
          key={time}
          x={px(x(time))}
          y={base + 21}
          textAnchor={time >= day.end - 60_000 && w < 560 ? "end" : "middle"}
        >
          {hourLabel(time)}
        </text>
      ))}
      {phases.map((phase, index) => {
        const a = x(phase.start),
          width = x(phase.end) - a;
        const full = `${phase.phase} ${PHASE_LONG[phase.phase] ?? ""}`;
        const long = width > full.length * 7 + 14;
        return (
          <g key={index}>
            {phase.start > day.start && (
              <path d={`M${px(a)} ${names ? top - 26 : top - 6}V${base}`} className="edge" />
            )}
            {names && width > 21 && (
              <text
                x={px(long ? a + 9 : a + width / 2)}
                y={top - 13}
                textAnchor={long ? "start" : "middle"}
                className="phase-name"
                data-now={phase.now || undefined}
              >
                {long ? full : phase.phase}
              </text>
            )}
          </g>
        );
      })}
    </>
  );
}
