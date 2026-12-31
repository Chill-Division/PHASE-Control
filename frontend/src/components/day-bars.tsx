import { useRef, useState, type PointerEvent } from "react";
import { useWidth } from "@/components/use-layout";
import { columnPath, HALO, niceTicks, px } from "@/lib/chart";
import "./chart-box.css";
import "./day-bars.css";

export interface DayBar {
  /** Under the bar: "Thu 24", or a shorter one where there is no room for it. */
  name: string;
  short?: string;
  /** Null where nothing was recorded: a gap, never a bar of nothing. */
  value: number | null;
  /** Still counting: drawn paler. */
  partial?: boolean;
  /** One more line for whoever points at it. */
  note?: string;
}

/** One value a day (or a week) as bars: grey, the last whole one in green, with a target ruled across
 * them where there is one. Every bar says its number while there is room for it, and says it again to
 * whoever points at it. */
export function DayBars({
  bars,
  unit,
  target = null,
  max,
  height = 236,
  label,
}: {
  bars: DayBar[];
  /** A value as the scale and the bars say it. */
  unit: (value: number) => string;
  target?: number | null;
  /** The top of the scale, where several charts share one. */
  max?: number;
  height?: number;
  /** The chart in a sentence, for a screen reader. */
  label: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const w = useWidth(box);
  const [at, setAt] = useState<number | null>(null);
  const known = bars.flatMap((bar) => bar.value ?? []);
  const top = 24,
    base = height - 30;
  const high = (max ?? Math.max(...known, target ?? 0, 0)) * 1.06 || 1;
  const ticks = niceTicks(0, high, 4);
  const left = Math.max(...ticks.map((tick) => unit(tick).length)) * 7.4 + 12,
    right = 4;
  const slot = Math.max(1, (w - left - right) / Math.max(1, bars.length));
  const width = Math.min(24, slot * 0.56);
  const y = (value: number) => base - (value / high) * (base - top);
  const x = (index: number) => left + slot * (index + 0.5);
  const key = bars.map((bar) => bar.value !== null && !bar.partial).lastIndexOf(true);
  // Names fit every bar, or every second, third...
  const step = Math.ceil(34 / slot);
  const point = (event: PointerEvent<HTMLDivElement>) => {
    const from = event.clientX - event.currentTarget.getBoundingClientRect().left;
    const index = Math.floor((from - left) / slot);
    setAt(from >= left && index < bars.length ? index : null);
  };
  const said = at === null ? null : bars[at];
  return (
    <div
      className="chart-box day-bars"
      ref={box}
      style={{ height }}
      onPointerMove={(event) => event.pointerType === "mouse" && point(event)}
      onPointerDown={point}
      onPointerLeave={() => setAt(null)}
    >
      {w > 0 && (
        <svg
          className="chart-svg"
          width={w}
          height={height}
          viewBox={`0 0 ${w} ${height}`}
          role="img"
          aria-label={label}
        >
          {ticks.map((tick) => (
            <g key={tick}>
              {tick > 0 && <path d={`M${px(left)} ${px(y(tick))}H${w - right}`} className="grid" />}
              {(target === null || Math.abs(y(tick) - y(target)) > 13) && (
                <text x={px(left - 9)} y={px(y(tick) + 4.3)} textAnchor="end">
                  {unit(tick)}
                </text>
              )}
            </g>
          ))}
          {bars.map(
            (bar, index) =>
              bar.value !== null && (
                <path
                  key={index}
                  data-bar={index === key ? "key" : bar.partial ? "partial" : "rest"}
                  data-pointed={at === index || undefined}
                  d={columnPath(x(index) - width / 2, width, y(bar.value), base)}
                />
              ),
          )}
          {target !== null && (
            <>
              <path d={`M${px(left)} ${px(y(target))}H${w - right}`} className="bar-target" />
              <text x={px(left - 9)} y={px(y(target) + 4.3)} textAnchor="end" className="ink">
                {unit(target)}
              </text>
            </>
          )}
          {bars.map((bar, index) => (
            <g key={index}>
              {bar.value !== null && slot >= 30 && (
                <text
                  x={px(x(index))}
                  y={px(y(target === null ? bar.value : Math.max(bar.value, target)) - 9)}
                  textAnchor="middle"
                  className={index === key ? "ink" : undefined}
                  style={HALO}
                >
                  {unit(bar.value).replace(/ ?[A-Za-z%]+$/, "")}
                </text>
              )}
              {(bars.length - 1 - index) % step === 0 && (
                <text
                  x={px(x(index))}
                  y={base + 21}
                  textAnchor="middle"
                  className={index === key ? "ink" : undefined}
                >
                  {slot * step < 54 ? (bar.short ?? bar.name) : bar.name}
                </text>
              )}
            </g>
          ))}
          <path d={`M${px(left)} ${base}H${w - right}`} className="baseline" />
        </svg>
      )}
      {said && (
        <div
          className="chart-tip"
          style={{
            transform: `translate(${x(at!) > w - 180 ? x(at!) - 14 : x(at!) + 14}px, ${top}px)`,
          }}
          data-side={x(at!) > w - 180 ? "left" : undefined}
        >
          <b>{said.name}</b>
          <div>
            {said.value === null ? "Not recorded" : unit(said.value)}
            {said.partial && said.value !== null ? " so far" : ""}
          </div>
          {said.note && <p>{said.note}</p>}
        </div>
      )}
    </div>
  );
}
