import { dayTop, type DayTrace, type GrowDay, type Reading, type Shot } from "./day-timeline";

/** One grow-day of a zone's week, lights-on to lights-on, as Insights › Zone draws and reads it. */
export interface WeekDay {
  day: GrowDay;
  today: boolean;
  /** VWC by hours since that day's lights-on. */
  points: { hour: number; value: number }[];
  shots: number;
  /** The peak while the lights were on, and when it first got there (dayTop). */
  peak: { value: number; hour: number } | null;
  /** How far it dried from that peak by the next lights-on, as a percentage of the peak: what the P3
   * dryback target reads. Null for today, and for a day whose end was not recorded. */
  dryback: number | null;
}

const hourOf = (day: GrowDay, time: number) => (time - day.start) / 3_600_000;

/** VWC at `hour`, read between the readings either side; past the last (or before the first), the
 * nearest one within `near` hours. */
function valueAt(points: { hour: number; value: number }[], hour: number, near: number) {
  let before: (typeof points)[number] | undefined, after: (typeof points)[number] | undefined;
  for (const point of points) {
    if (point.hour <= hour) before = point;
    else {
      after = point;
      break;
    }
  }
  if (before && after)
    return (
      before.value +
      ((after.value - before.value) * (hour - before.hour)) / (after.hour - before.hour)
    );
  const nearest = [before, after].find((point) => point && Math.abs(point.hour - hour) <= near);
  return nearest ? nearest.value : null;
}

function readDay(
  day: GrowDay,
  points: { hour: number; value: number }[],
  shots: number,
  today: boolean,
): WeekDay {
  const photoperiod = hourOf(day, day.lightsOff);
  const top = dayTop(points.filter((point) => point.hour <= photoperiod));
  const peak = top && { value: top.value, hour: top.hour };
  // The reading at the next lights-on: the last within half an hour of the day's end.
  const end = today ? null : valueAt(points, hourOf(day, day.end), 0.5);
  const dryback =
    peak && end !== null && peak.value > 0 ? ((peak.value - end) / peak.value) * 100 : null;
  return { day, today, points, shots, peak, dryback };
}

/** The zone's week, oldest first: each earlier grow-day recorded (null ones left out), then today so
 * far. */
export function weekDays(
  today: { day: GrowDay; points: Reading[]; shots: Shot[] } | null,
  traces: readonly (DayTrace | null)[],
): WeekDay[] {
  const earlier = traces
    .filter((trace): trace is DayTrace => trace !== null)
    .map((trace) =>
      readDay(
        trace.day,
        trace.points.map((point) => ({ hour: point.hour, value: point.value })),
        trace.shots.length,
        false,
      ),
    )
    .reverse();
  if (!today) return earlier;
  return [
    ...earlier,
    readDay(
      today.day,
      today.points.map((point) => ({ hour: hourOf(today.day, point.time), value: point.value })),
      today.shots.length,
      true,
    ),
  ];
}

export interface Finding {
  tone: "good" | "warn" | "info";
  /** What it comes to. */
  lead: string;
  /** The figures behind it. */
  text: string;
}
const clockAt = (day: GrowDay, hour: number) =>
  new Date(day.start + hour * 3_600_000).toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
  });
/** A grow-day by the date its lights came on: "Mon 14". */
export const dayName = (start: number) =>
  new Date(start).toLocaleDateString([], { weekday: "short", day: "numeric" });
const round = (value: number) => Math.round(value);
const mean = (values: readonly number[]) =>
  values.reduce((sum, value) => sum + value, 0) / values.length;

/** "45 minutes", and from two hours on "2.5 hours". */
const lasting = (minutes: number) =>
  minutes < 120 ? `${minutes} minutes` : `${round(minutes / 6) / 10} hours`;

/** What a zone's week says, in a few plain sentences: its overnight dryback against its target, when
 * the peak came, and how many shots a day it took. Only what the readings show; nothing is said
 * about a day that was not recorded. */
export function weekFindings(days: WeekDay[], drybackTarget: number | null): Finding[] {
  const findings: Finding[] = [];
  const complete = days.filter((day) => !day.today);
  const drybacks = complete.flatMap((day) => (day.dryback === null ? [] : [day.dryback]));
  if (drybacks.length) {
    const average = mean(drybacks);
    const said = `Dryback averaged ${round(average)}% over the last ${
      drybacks.length === 1 ? "grow-day" : `${drybacks.length} grow-days`
    }`;
    if (drybackTarget === null)
      findings.push({
        tone: "info",
        lead: `It dries back about ${round(average)}% a night.`,
        text: `${said}.`,
      });
    else {
      // Every day is held to the target in force now. One changed during the week is not known here.
      const off = average - drybackTarget,
        target = `today’s ${round(drybackTarget)}% target`;
      findings.push(
        Math.abs(off) <= 3
          ? {
              tone: "good",
              lead: "The nights are doing their job.",
              text: `${said}, ${Math.abs(off) <= 1 ? "on" : off < 0 ? "just under" : "just over"} ${target}.`,
            }
          : {
              tone: "warn",
              lead: `The nights dry back too ${off < 0 ? "little" : "far"}.`,
              text: `${said}, ${round(Math.abs(off))} points ${off < 0 ? "short of" : "past"} ${target}.`,
            },
      );
    }
  }
  const peaks = complete.filter((day) => day.peak);
  if (peaks.length >= 2) {
    const first = peaks[0],
      last = peaks.at(-1)!;
    const minutes = round((last.peak!.hour - first.peak!.hour) * 60);
    const from = `${clockAt(first.day, first.peak!.hour)} on ${dayName(first.day.start)}`,
      to = `${clockAt(last.day, last.peak!.hour)} on ${dayName(last.day.start)}`;
    findings.push(
      Math.abs(minutes) < 30
        ? {
            tone: "good",
            lead: "It peaks at much the same time each day.",
            text: `At ${from} and ${to}.`,
          }
        : {
            tone: minutes > 0 ? "warn" : "info",
            lead: `The peak is coming ${minutes > 0 ? "later" : "sooner"}.`,
            text: `${lasting(Math.abs(minutes))} ${minutes > 0 ? "later" : "sooner"} by the end of the week, from ${from} to ${to}.${
              minutes > 0 ? " The ramp-up is taking longer to bring the substrate up." : ""
            }`,
          },
    );
  }
  const shots = complete.map((day) => day.shots);
  if (shots.length) {
    const low = Math.min(...shots),
      high = Math.max(...shots);
    findings.push({
      tone: "info",
      lead:
        low === high
          ? `It takes ${low} ${low === 1 ? "shot" : "shots"} a day.`
          : `It takes ${low} to ${high} shots a day.`,
      text:
        low === high
          ? shots.length === 1
            ? "On the one full day recorded."
            : "The same every day this week."
          : `${round(mean(shots))} on average.`,
    });
  }
  return findings;
}

/** What the last week's water says, over its chart. Days oldest first, without today. */
export function drinkTitle(days: readonly { start: number; litres: number | null }[]): string {
  const known = days.filter((day): day is { start: number; litres: number } => day.litres !== null);
  if (known.length < 2) return "What it drinks each day";
  const first = known[0],
    last = known.at(-1)!;
  const change = first.litres > 0 ? last.litres / first.litres - 1 : 0;
  if (Math.abs(change) < 0.08) {
    const average = mean(known.map((day) => day.litres));
    return `It drinks about ${average < 20 ? round(average * 10) / 10 : round(average)} L a day`;
  }
  const gap = round((last.start - first.start) / 86_400_000);
  const amount =
    change > 0.95 && change < 1.05
      ? "twice as much as"
      : `${round(Math.abs(change) * 100)}% ${change > 0 ? "more" : "less"} than`;
  return `It drinks ${amount} ${gap >= 6 && gap <= 8 ? "a week ago" : `on ${dayName(first.start)}`}`;
}
/** What the last week's nights say, over their chart. */
export function drybackTitle(drybacks: readonly number[], target: number | null): string {
  if (!drybacks.length) return "How far each night dries back";
  const average = mean(drybacks);
  if (target === null) return `It dries back about ${round(average)}% a night`;
  const most = Math.max(...drybacks.map((value) => Math.abs(value - target)));
  if (most <= 3) {
    const points = Math.max(1, Math.ceil(most - 0.05));
    return `Every night lands within ${points === 1 ? "a point" : `${points} points`} of its target`;
  }
  const off = average - target;
  if (Math.abs(off) > 3)
    return `The nights dry back ${round(Math.abs(off))} points ${off < 0 ? "short of" : "past"} their target`;
  return `The nights swing from ${round(Math.min(...drybacks))}% to ${round(Math.max(...drybacks))}%`;
}
/** What the week's shape says, over its small charts. */
export function weekTitle(days: readonly WeekDay[]): string {
  const shots = days.filter((day) => !day.today).map((day) => day.shots);
  if (shots.length < 2) return "The week, day by day";
  const first = shots[0],
    last = shots.at(-1)!;
  if (Math.min(...shots) === Math.max(...shots)) return `The same ${first} shots every day`;
  return Math.abs(last - first) >= 2
    ? `From ${first} shots a day to ${last}`
    : `Much the same every day, on ${Math.min(...shots)} to ${Math.max(...shots)} shots`;
}
