import { useMemo, type ReactNode } from "react";
import { Empty } from "@/components/dashboard";
import { ChartBox, frameOf, TipRow } from "@/components/chart-box";
import { px, niceTicks } from "@/lib/chart";
import { addDays, ageAt, dateInZone, daysBetween, mergeDaily } from "@/lib/comparison";
import type { ComparisonTarget } from "@/lib/comparison-target";
import type {
  DailyReading,
  HistoryPoint,
  HistoryWindow,
  RunRecord,
  RunZone,
} from "@/lib/comparison-types";
import { dayTicks, runTitle } from "@/lib/comparison-words";
import { longDate } from "@/lib/dates";

export type Loaded = {
  current: HistoryWindow;
  previous: HistoryWindow | null;
  start: number;
  end: number;
  loadedAt: number;
  currentRun: RunRecord | null;
  previousRun: RunRecord | null;
  zone: RunZone;
  previousZone: RunZone | null;
  timeZone: string;
  warning: string | null;
};
type MetricName = "vwc" | "ec";
interface AgePoint {
  age: number;
  value: number | null;
}
export const format = (value: number | null | undefined) =>
  value === null || value === undefined ? "-" : String(Number(value.toFixed(1)));
const UNIT = { vwc: "%", ec: " mS/cm" } as const;
const reading = (value: number, metric: MetricName) =>
  `${metric === "vwc" ? format(value) : String(Number(value.toFixed(2)))}${UNIT[metric]}`;

/** The nearest reading to an age, within an hour of it: past a gap there is nothing to say. */
function nearest(points: readonly AgePoint[], age: number, within = 1 / 24): number | null {
  let best: AgePoint | null = null;
  for (const point of points)
    if (
      point.value !== null &&
      Math.abs(point.age - age) <= within &&
      (!best || Math.abs(point.age - age) < Math.abs(best.age - age))
    )
      best = point;
  return best?.value ?? null;
}

/** One measure of both runs, on the days of the grow: this run in ink, the previous one grey, and the
 * targets it is held against in the plan's colour. */
function RunChart({
  metric,
  current,
  previous,
  target,
  floor,
  flat,
  first,
  last,
  title,
}: {
  metric: MetricName;
  current: AgePoint[];
  previous: AgePoint[] | null;
  target: AgePoint[];
  floor: AgePoint[];
  /** One level right across, for the phase the zone is in now. */
  flat: number | null;
  first: number;
  last: number;
  title: string;
}) {
  const values = [...current, ...(previous ?? []), ...target, ...floor]
    .filter((point) => point.age >= first && point.age <= last)
    .flatMap((point) => point.value ?? [])
    .concat(flat ?? []);
  const low = Math.min(...values),
    high = Math.max(...values);
  const pad = Math.max(metric === "vwc" ? 2 : 0.2, (high - low) * 0.12);
  const range: [number, number] = [Math.max(0, low - pad), high + pad];
  const height = metric === "vwc" ? 300 : 210;
  return (
    <ChartBox
      height={height}
      label={`${title}. ${metric === "vwc" ? "Moisture" : "EC"} by day of the grow, from day ${Math.floor(first) + 1} to day ${Math.floor(last) + 1}.`}
      frame={(w, h) => frameOf(w, h, { start: first, end: last }, range, { top: 12 })}
      tip={(age) => {
        const now = nearest(current, age),
          then = previous ? nearest(previous, age) : null,
          aim = flat ?? nearest(target, age);
        return (
          <>
            <b>Day {Math.floor(age) + 1}</b>
            {now !== null && (
              <TipRow line="actual" value={reading(now, metric)}>
                this run
              </TipRow>
            )}
            {then !== null && (
              <TipRow line="context" value={reading(then, metric)}>
                previous run
              </TipRow>
            )}
            {aim !== null && (
              <TipRow line="plan" value={reading(aim, metric)}>
                target
              </TipRow>
            )}
            {now === null && then === null && <p>No reading here</p>}
          </>
        );
      }}
    >
      {(frame) => {
        const { x, y, left, right, w, base, top } = frame;
        const path = (points: readonly AgePoint[]) => {
          let open = false;
          return points
            .map((point) => {
              if (point.value === null || point.age < first || point.age > last) {
                open = false;
                return "";
              }
              const command = open ? "L" : "M";
              open = true;
              return `${command}${px(x(point.age))} ${px(y(point.value))}`;
            })
            .join("");
        };
        // A reading with a gap on both sides has no line to belong to: a dot.
        const lone = (points: readonly AgePoint[]) =>
          points
            .filter(
              (point, index) =>
                point.value !== null &&
                point.age >= first &&
                point.age <= last &&
                (points[index - 1]?.value ?? null) === null &&
                (points[index + 1]?.value ?? null) === null,
            )
            .slice(0, 1600);
        const ticks = dayTicks(first, last, w - left - right);
        return (
          <>
            {niceTicks(range[0], range[1], metric === "vwc" ? 5 : 4).map((value) => (
              <g key={value}>
                <path d={`M${left} ${px(y(value))}H${w - right}`} className="grid" />
                <text x={left - 9} y={px(y(value) + 4.3)} textAnchor="end">
                  {format(value)}
                  {metric === "vwc" ? "%" : ""}
                </text>
              </g>
            ))}
            {ticks.map((age) => (
              <g key={age}>
                <path d={`M${px(x(age))} ${top}V${base}`} className="grid" />
                <text x={px(x(age))} y={base + 21} textAnchor="middle">
                  Day {age + 1}
                </text>
              </g>
            ))}
            {!ticks.length && (
              <text x={left} y={base + 21}>
                Day {Math.floor(first) + 1}
              </text>
            )}
            {previous && (
              <path
                data-comparison-series={`previous-${metric}`}
                d={path(previous)}
                className="line-context"
              />
            )}
            {previous &&
              lone(previous).map((point) => (
                <circle
                  key={`then-${point.age}`}
                  cx={px(x(point.age))}
                  cy={px(y(point.value!))}
                  r={2.2}
                  className="run-dot"
                  data-previous
                />
              ))}
            {floor.length > 0 && (
              <path data-comparison-series="target-floor" d={path(floor)} className="level-line" />
            )}
            {flat !== null ? (
              <path
                data-comparison-series={`target-${metric}`}
                d={`M${left} ${px(y(flat))}H${w - right}`}
                className="line-plan"
              />
            ) : (
              target.length > 0 && (
                <path
                  data-comparison-series={`target-${metric}`}
                  d={path(target)}
                  className="line-plan"
                />
              )
            )}
            <path
              data-comparison-series={`current-${metric}`}
              d={path(current)}
              className="line-actual"
            />
            {lone(current).map((point) => (
              <circle
                key={`now-${point.age}`}
                cx={px(x(point.age))}
                cy={px(y(point.value!))}
                r={2.4}
                className="run-dot"
              />
            ))}
          </>
        );
      }}
    </ChartBox>
  );
}

/** Both runs' moisture, then their EC on its own scale, by the day of each run's own grow. */
export function RunCharts({
  loaded,
  targets,
  dailyTarget,
  side,
  children,
}: {
  loaded: Loaded;
  /** The phase in force now, as one level each; null where the targets are drawn by the day. */
  targets: { vwc: number | null; ec: number | null };
  dailyTarget?: ComparisonTarget;
  /** Which targets are drawn: the choice of them. */
  side: ReactNode;
  children: ReactNode;
}) {
  const runStart = loaded.currentRun?.start_date || dateInZone(loaded.start, loaded.timeZone);
  const first = ageAt(loaded.start, runStart, loaded.timeZone),
    last = ageAt(loaded.end, runStart, loaded.timeZone);
  const series = useMemo(() => {
    const aged = (points: HistoryPoint[], start: string, zone: string) =>
      points.map((point) => ({ age: ageAt(point.time, start, zone), value: point.value }));
    const read = (metric: MetricName) => {
      const current =
        loaded.current.series.find((item) => item.entityId === loaded.zone[`${metric}_sensor`])
          ?.points ?? [];
      const previous =
        loaded.previous && loaded.previousRun && loaded.previousZone
          ? (loaded.previous.series.find(
              (item) => item.entityId === loaded.previousZone![`${metric}_sensor`],
            )?.points ?? [])
          : null;
      return {
        title: runTitle(metric, current, previous),
        current: aged(current, runStart, loaded.timeZone),
        previous:
          previous && aged(previous, loaded.previousRun!.start_date, loaded.previousRun!.time_zone),
      };
    };
    return { vwc: read("vwc"), ec: read("ec") };
  }, [loaded, runStart]);
  const read = (metric: MetricName) =>
    [...series[metric].current, ...(series[metric].previous ?? [])].some(
      (point) => point.value !== null,
    );
  const aims = !!dailyTarget?.vwc.length || !!dailyTarget?.ec.length || targets.vwc !== null;
  if (!read("vwc") && !read("ec") && !aims)
    return (
      <section className="card">
        <Empty
          title="Nothing recorded in this range"
          detail="Home Assistant holds no readings for these days. Check how long it keeps history, and the dates chosen."
        />
      </section>
    );
  return (
    <section className="card run-charts" aria-label="Both runs, day by day">
      {(["vwc", "ec"] as const).map((metric) => (
        <div className="chart-block" key={metric}>
          <div className="chart-head">
            <div>
              <h2>{series[metric].title}</h2>
              <p>
                {metric === "vwc"
                  ? "Moisture, %, by the day of each run’s own grow."
                  : "Substrate EC, mS/cm, on its own scale."}
              </p>
            </div>
            {metric === "vwc" && side}
          </div>
          {metric === "vwc" && (
            <ul className="legend" aria-label="Key">
              <li>
                <i aria-hidden="true" /> This run
              </li>
              {loaded.previous && (
                <li>
                  <i data-key="context" aria-hidden="true" /> Previous run
                </li>
              )}
              {aims && (
                <li>
                  <i data-key="plan" aria-hidden="true" /> Targets
                </li>
              )}
              {!!dailyTarget?.floor.length && (
                <li>
                  <i data-key="level" aria-hidden="true" /> Rescue level
                </li>
              )}
            </ul>
          )}
          <RunChart
            metric={metric}
            title={series[metric].title}
            current={series[metric].current}
            previous={series[metric].previous}
            target={dailyTarget?.[metric] ?? []}
            floor={metric === "vwc" ? (dailyTarget?.floor ?? []) : []}
            flat={targets[metric]}
            first={first}
            last={last}
          />
        </div>
      ))}
      {children}
    </section>
  );
}

/** A day's range as a bar on the scale its column shares. */
function Range({
  row,
  metric,
  low,
  high,
  previous = false,
}: {
  row: DailyReading | undefined;
  metric: MetricName;
  low: number;
  high: number;
  previous?: boolean;
}) {
  if (!row) return <span className="muted">Not recorded</span>;
  const share = (value: number) => ((value - low) / (high - low || 1)) * 100;
  const text = `${format(row.min)}-${format(row.max)}${UNIT[metric]}`;
  return (
    <span className="run-range" title={`${row.records} readings`}>
      <span>{text}</span>
      <span
        className="range-bar"
        role="img"
        aria-label={`${previous ? "Previous run " : ""}${metric === "vwc" ? "moisture" : "EC"} from ${format(row.min)} to ${format(row.max)}`}
      >
        <i
          data-previous={previous || undefined}
          style={{
            left: `${share(row.min)}%`,
            width: `max(4px, ${share(row.max) - share(row.min)}%)`,
          }}
        />
      </span>
    </span>
  );
}

/** Each day's lowest and highest readings, or each month's, for both runs. */
export function RunTable({
  loaded,
  monthly,
  onMonthly,
}: {
  loaded: Loaded;
  monthly: boolean;
  onMonthly: (monthly: boolean) => void;
}) {
  const dates = new Set<string>();
  const values = (
    history: HistoryWindow | null,
    zone: RunZone | null,
    metric: MetricName,
    previous = false,
  ) => {
    const rows =
      history?.series.find((item) => item.entityId === zone?.[`${metric}_sensor`])?.daily || [];
    const aligned =
      previous && loaded.currentRun && loaded.previousRun
        ? rows.map((row) => ({
            ...row,
            date: addDays(
              loaded.currentRun!.start_date,
              daysBetween(loaded.previousRun!.start_date, row.date),
            ),
          }))
        : rows;
    const merged = mergeDaily(aligned, monthly);
    merged.forEach((row) => dates.add(row.date));
    return new Map(merged.map((row) => [row.date, row]));
  };
  const now = {
      vwc: values(loaded.current, loaded.zone, "vwc"),
      ec: values(loaded.current, loaded.zone, "ec"),
    },
    then = {
      vwc: values(loaded.previous, loaded.previousZone, "vwc", true),
      ec: values(loaded.previous, loaded.previousZone, "ec", true),
    };
  // Every range of a measure on one scale, so a bar means the same in both runs' columns.
  const scale = (metric: MetricName) => {
    const rows = [...now[metric].values(), ...then[metric].values()];
    const low = Math.min(...rows.map((row) => row.min)),
      high = Math.max(...rows.map((row) => row.max));
    const pad = (high - low) * 0.08;
    return { low: low - pad, high: high + pad };
  };
  const vwc = scale("vwc"),
    ec = scale("ec");
  const start = loaded.currentRun?.start_date;
  const name = (date: string) =>
    monthly
      ? new Date(`${date}-15T12:00:00`).toLocaleDateString([], { month: "long", year: "numeric" })
      : longDate(date);
  return (
    <section className="sec" aria-labelledby="run-ranges-title">
      <div className="sec-head">
        <h2 id="run-ranges-title">
          Lowest to highest, {monthly ? "month by month" : "day by day"}
        </h2>
        <div className="segmented sm" role="group" aria-label="Group the ranges by">
          {[false, true].map((months) => (
            <button
              key={String(months)}
              type="button"
              aria-pressed={monthly === months}
              onClick={() => onMonthly(months)}
            >
              {months ? "Months" : "Days"}
            </button>
          ))}
        </div>
      </div>
      {dates.size ? (
        <div
          className="card flush table-scroll run-table"
          tabIndex={0}
          role="region"
          aria-label="Recorded ranges"
        >
          <table className="data-table stack-table">
            <thead>
              <tr>
                <th scope="col">{monthly ? "Month" : "Day"}</th>
                <th scope="col">Moisture</th>
                {loaded.previous && <th scope="col">Previous run</th>}
                <th scope="col">EC</th>
                {loaded.previous && <th scope="col">Previous run</th>}
              </tr>
            </thead>
            <tbody>
              {[...dates].sort().map((date) => (
                <tr key={date}>
                  <th scope="row">
                    {name(date)}
                    {!monthly && start && <small>Day {daysBetween(start, date) + 1}</small>}
                  </th>
                  <td data-label="Moisture">
                    <Range row={now.vwc.get(date)} metric="vwc" {...vwc} />
                  </td>
                  {loaded.previous && (
                    <td data-label="Previous run">
                      <Range row={then.vwc.get(date)} metric="vwc" {...vwc} previous />
                    </td>
                  )}
                  <td data-label="EC">
                    <Range row={now.ec.get(date)} metric="ec" {...ec} />
                  </td>
                  {loaded.previous && (
                    <td data-label="Previous run">
                      <Range row={then.ec.get(date)} metric="ec" {...ec} previous />
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="muted">No readings to sum up in this range.</p>
      )}
    </section>
  );
}
