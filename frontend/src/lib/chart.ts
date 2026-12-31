/** Geometry and labels the charts share. Every chart is plain SVG at the width it is shown, on one
 * measure, with the guide's marks: thin bars with rounded ends, solid hairlines, a line at now. */

export const px = (value: number) => Math.round(value * 10) / 10;

/** A bar standing on `base`, its free end rounded. */
export function columnPath(x: number, width: number, top: number, base: number, radius = 4) {
  const height = Math.max(0, base - top);
  const r = Math.min(radius, width / 2, height);
  return (
    `M${px(x)} ${px(base)}V${px(top + r)}q0 ${px(-r)} ${px(r)} ${px(-r)}` +
    `h${px(width - 2 * r)}q${px(r)} 0 ${px(r)} ${px(r)}V${px(base)}z`
  );
}

export function linePath<T extends { value: number }>(
  points: readonly T[],
  x: (point: T) => number,
  y: (value: number) => number,
) {
  return points
    .map((point, index) => `${index ? "L" : "M"}${px(x(point))} ${px(y(point.value))}`)
    .join("");
}

/** Round values to rule a scale at: about `count` of them between `min` and `max`. */
export function niceTicks(min: number, max: number, count = 5): number[] {
  const span = max - min;
  if (!(span > 0)) return [min];
  const rough = span / Math.max(1, count);
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((n) => n * power).find((n) => n >= rough) ?? 10 * power;
  const ticks: number[] = [];
  for (let value = Math.ceil(min / step) * step; value <= max + step / 1e6; value += step)
    ticks.push(Number(value.toFixed(6)));
  return ticks;
}

let twelve: boolean | undefined;
/** An hour of the day as an axis says it: "10 am" where clocks have twelve hours, else "10:00". */
export function hourLabel(time: number): string {
  twelve ??= new Intl.DateTimeFormat([], { hour: "numeric" }).resolvedOptions().hour12;
  const date = new Date(time);
  return date.toLocaleTimeString(
    [],
    twelve && date.getMinutes() === 0
      ? { hour: "numeric" }
      : { hour: "numeric", minute: "2-digit" },
  );
}

/** The hours an axis `width` px wide names, from `start` to `end`: every three where there is room
 * for them, else every six. */
export function hourTicks(start: number, end: number, width: number): number[] {
  const step = (width < 560 ? 6 : 3) * 3_600_000;
  const ticks: number[] = [];
  for (let time = start; time <= end + 60_000; time += step) ticks.push(time);
  return ticks;
}

/** Text over a line keeps a halo of what is behind it. */
export const HALO = {
  paintOrder: "stroke",
  stroke: "var(--surface)",
  strokeWidth: 5,
  strokeLinejoin: "round",
} as const;

/** Where the words beside "now" go: over the reading, on the side its line isn't climbing into, and
 * under it where there's no room above. */
export function nowWords(
  at: { x: number; y: number },
  plot: { left: number; right: number; top: number; base: number },
  climbing = false,
) {
  const room = 85;
  const before = climbing ? at.x - plot.left > room : plot.right - at.x < room;
  const over = at.y - 11 >= plot.top + 6;
  return {
    x: px(at.x + (before ? -11 : 11)),
    y: px(over ? at.y - 11 : Math.min(plot.base - 8, at.y + 24)),
    textAnchor: before ? ("end" as const) : ("start" as const),
  };
}

/** Where "Lights on" and "Lights off" go over the hours, clear of the pill that says the time: `off` is
 * where the lights go off, `pill` where the pill reaches and the moment it marks. Through the last hours
 * of light "Lights off" moves along to stand after the pill. A label with no room is left out: half a
 * word showed beside the pill for two hours every evening. */
export function lightsLabels(
  off: number,
  width: number,
  pill: { left: number; right: number; at: number },
): { on: number | null; off: number | null } {
  const words = 60,
    gap = 6;
  const covered = (x: number) => pill.left < x + words + gap && pill.right > x - gap;
  const place = off + 10;
  const x = !covered(place) ? place : pill.at < off ? pill.right + gap + 2 : null;
  return { on: covered(0) ? null : 0, off: x !== null && x + words <= width ? x : null };
}
