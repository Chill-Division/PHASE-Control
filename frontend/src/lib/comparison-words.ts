import type { HistoryPoint } from "./comparison-types";

const known = (points: readonly HistoryPoint[]) =>
  points.flatMap((point) => (point.value === null ? [] : [point.value]));
const mean = (values: readonly number[]) =>
  values.reduce((sum, value) => sum + value, 0) / values.length;
const trim = (value: number) => String(Number(value.toFixed(1)));

/** What two runs' readings say beside each other, over their chart: how far apart they have run on
 * average, or, with one run on its own, how far it has ranged. */
export function runTitle(
  metric: "vwc" | "ec",
  current: readonly HistoryPoint[],
  previous: readonly HistoryPoint[] | null,
): string {
  const name = metric === "vwc" ? "Moisture" : "EC";
  const now = known(current),
    then = known(previous ?? []);
  if (!now.length) return `No ${metric === "vwc" ? "moisture" : "EC"} readings for this run`;
  if (!then.length)
    return metric === "vwc"
      ? `Moisture ran between ${trim(Math.min(...now))}% and ${trim(Math.max(...now))}%`
      : `EC ran between ${trim(Math.min(...now))} and ${trim(Math.max(...now))} mS/cm`;
  const off = mean(now) - mean(then);
  if (Math.abs(off) < (metric === "vwc" ? 1 : 0.1)) return `${name} is tracking the previous run`;
  const amount =
    metric === "vwc"
      ? `${Math.round(Math.abs(off))} ${Math.round(Math.abs(off)) === 1 ? "point" : "points"}`
      : `${trim(Math.abs(off))} mS/cm`;
  const way = metric === "vwc" ? (off > 0 ? "wetter" : "drier") : off > 0 ? "higher" : "lower";
  return `${name} has run about ${amount} ${way} than the previous run`;
}

/** The days of a grow a chart `width` px wide names: whole days, as many as there is room for. */
export function dayTicks(first: number, last: number, width: number): number[] {
  const most = Math.max(2, Math.floor(width / 78));
  const step = [1, 2, 3, 5, 7, 14, 28, 56].find((days) => (last - first) / days <= most) ?? 56;
  const ticks: number[] = [];
  for (let age = Math.ceil(first); age <= last; age++) if (age % step === 0) ticks.push(age);
  return ticks;
}
