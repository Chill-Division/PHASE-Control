import type {
  GrowPlan,
  ParameterLimit,
  ScheduleBlock,
  SteeringProfile,
  ZonePlan,
} from "./operator-types";
import { longDate } from "./dates";
import { DRYBACK_UNIT, settingWords } from "./setting-words";

// The Schedule names and explains each target in the same words as Today.
const planKeys = [
  "dryback_target",
  "ec_target_p0",
  "ec_target_p1",
  "ec_target_p2",
  "p1_target_vwc",
  "p2_vwc_threshold",
  "p1_initial_shot_size",
  "p2_shot_size",
  "p3_emergency_vwc_threshold",
  "p3_emergency_shot_size",
  "p0_maximum_wait_time",
  "p1_time_between_shots",
  "p1_maximum_shots",
  "p1_shot_size_increment",
  "max_daily_volume",
  "maximum_ec",
  "field_capacity",
  "watchdog_hours",
];
export const parameterLabels: Record<string, string> = Object.fromEntries(
  planKeys.map((key) => [key, settingWords(key)?.label ?? key]),
);
export function localDate(date = new Date()): string {
  return (
    String(date.getFullYear()) +
    "-" +
    String(date.getMonth() + 1).padStart(2, "0") +
    "-" +
    String(date.getDate()).padStart(2, "0")
  );
}
export function validDate(value: string): boolean {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value + "T00:00:00Z").toISOString().slice(0, 10) === value
  );
}
export function growDay(start: string, date: string): number {
  return (
    Math.floor((Date.parse(date + "T00:00:00Z") - Date.parse(start + "T00:00:00Z")) / 86400000) + 1
  );
}
export function dateForDay(start: string, day: number): string {
  if (!validDate(start) || !Number.isInteger(day)) return "";
  return new Date(Date.parse(start + "T00:00:00Z") + (day - 1) * 86400000)
    .toISOString()
    .slice(0, 10);
}
export function blockForDay(zone: ZonePlan | undefined, day: number): ScheduleBlock | undefined {
  return zone?.schedule.find((block) => day >= block.start_day && day <= block.end_day);
}
export function replaceRange(schedule: ScheduleBlock[], block: ScheduleBlock): ScheduleBlock[] {
  const remaining = schedule.flatMap((old) => {
    if (old.end_day < block.start_day || old.start_day > block.end_day) return [old];
    return [
      ...(old.start_day < block.start_day ? [{ ...old, end_day: block.start_day - 1 }] : []),
      ...(old.end_day > block.end_day ? [{ ...old, start_day: block.end_day + 1 }] : []),
    ];
  });
  const sorted = [...remaining, block].sort((a, b) => a.start_day - b.start_day);
  // Rejoin a neighbour the new range now matches, so re-entering a balance never fragments a block.
  const i = sorted.indexOf(block),
    joins = (a?: ScheduleBlock, b?: ScheduleBlock) =>
      !!a &&
      !!b &&
      a.end_day + 1 === b.start_day &&
      a.profile_id === b.profile_id &&
      a.bias === b.bias;
  const from = joins(sorted[i - 1], block) ? i - 1 : i,
    to = joins(block, sorted[i + 1]) ? i + 1 : i;
  return [
    ...sorted.slice(0, from),
    { ...block, start_day: sorted[from].start_day, end_day: sorted[to].end_day },
    ...sorted.slice(to + 1),
  ];
}
/** Grow days covered by one column of the whole-grow grid. */
export function columnRange(granularity: "week" | "day", column: number) {
  const start = granularity === "week" ? column * 7 + 1 : column + 1;
  return { start, end: granularity === "week" ? Math.min(start + 6, 366) : start };
}
/** What a grid cell shows for days start–end: the block on its first day, and whether another
 * block starts inside the range (a "Mixed" week). */
export function rangeBlock(zone: ZonePlan, start: number, end: number) {
  return {
    block: blockForDay(zone, start),
    mixed: zone.schedule.some((s) => s.start_day > start && s.start_day <= end),
  };
}
/** Where a room's schedule stands today, in a line: how generative it runs, and when that changes
 * next. Zones can differ, so either figure may be a range. */
export function growStory(room: string, plan: GrowPlan, date = localDate()): string {
  const rows = plan.zones
    .filter((zone) => validDate(zone.start_date) && zone.schedule.length)
    .map((zone) => ({ zone, day: growDay(zone.start_date, date) }));
  if (!rows.length) return `${room} has nothing scheduled yet`;
  const range = (values: number[]) => {
    const low = Math.min(...values),
      high = Math.max(...values);
    return low === high ? `${low}%` : `${low}-${high}%`;
  };
  if (rows.every(({ day }) => day < 1)) {
    const first = rows.reduce((a, b) => (b.day > a.day ? b : a)).zone;
    return `${room} starts on ${longDate(first.start_date)}, at ${range(
      rows.flatMap(({ zone }) => blockForDay(zone, 1)?.bias ?? []),
    )} generative`;
  }
  const running = rows.flatMap(({ zone, day }) => {
    const block = blockForDay(zone, day);
    const next =
      block &&
      zone.schedule
        .filter((other) => other.start_day > day && other.bias !== block.bias)
        .sort((a, b) => a.start_day - b.start_day)[0];
    return block
      ? [{ day, block, next, last: Math.max(...zone.schedule.map((b) => b.end_day)) }]
      : [];
  });
  if (!running.length)
    return rows.every(({ zone, day }) => zone.schedule.every((block) => block.end_day < day))
      ? `${room}’s schedule has run its course`
      : `${room} has no balance set for today`;
  const now = range(running.map(({ block }) => block.bias));
  const week = (day: number) => Math.ceil(day / 7);
  const soonest = Math.min(
    ...running.map(({ next, day }) => (next ? next.start_day - day : Infinity)),
  );
  if (soonest === Infinity)
    return `${room} is ${now} generative from here to the end of week ${week(running[0].last)}`;
  const changing = running.filter(({ next, day }) => next && next.start_day - day === soonest);
  const start = changing[0].next!.start_day;
  return `${room} is ${now} generative ${
    week(start) === week(changing[0].day) ? "today" : "this week"
  }, then ${range(changing.map(({ next }) => next!.bias))} from ${
    start % 7 === 1 ? `week ${week(start)}` : `day ${start}`
  }`;
}
/** A steering balance typed into the grid: a whole number of percent generative, 0–100. */
export function parseBalance(text: string): { value: number } | { error: string } {
  const match = /^\s*(-?\d+(?:\.\d*)?)\s*%?\s*$/.exec(text);
  if (!match) return { error: "Enter a whole number from 0 to 100." };
  const value = Number(match[1]);
  if (!Number.isInteger(value)) return { error: "Use a whole number from 0 to 100, no decimals." };
  if (value < 0 || value > 100) return { error: `${value} is outside 0-100.` };
  return { value };
}
const vwcKeys = [
  "p1_target_vwc",
  "p2_vwc_threshold",
  "p3_emergency_vwc_threshold",
  "field_capacity",
];
const shotKeys = [
  "p1_initial_shot_size",
  "p2_shot_size",
  "p3_emergency_shot_size",
  "p1_shot_size_increment",
];
/** VWC is absolute water content; dryback is a relative drop from the detected peak. */
function setpointUnit(key: string, unit = ""): string {
  if (key === "dryback_target") return DRYBACK_UNIT;
  if (vwcKeys.includes(key)) return "% VWC";
  if (shotKeys.includes(key)) return "% of substrate";
  return key === "p1_maximum_shots" ? "shots" : unit;
}
export interface SetpointRow {
  key: string;
  label: string;
  unit: string;
  vegetative: number;
  generative: number;
  /** Interpolated at the balance being shown; absent when there is none. */
  value?: number;
  /** Interpolated at the saved balance, when a different one is being typed. */
  now?: number;
}
/** Every setpoint a profile blends, in catalog order, beside both endpoints. */
export function setpointRows(
  profile: SteeringProfile | undefined,
  bias: number | null,
  catalog: Record<string, ParameterLimit> = {},
  now: number | null = null,
): SetpointRow[] {
  if (!profile) return [];
  const at = bias === null ? {} : interpolate(profile, bias, catalog),
    before = now === null ? {} : interpolate(profile, now, catalog);
  return [...new Set([...Object.keys(catalog), ...Object.keys(profile.vegetative)])].flatMap(
    (key) => {
      const vegetative = profile.vegetative[key],
        generative = profile.generative[key];
      if (!Number.isFinite(vegetative) || !Number.isFinite(generative)) return [];
      return [
        {
          key,
          label: parameterLabels[key] || key.replaceAll("_", " "),
          unit: setpointUnit(key, catalog[key]?.unit),
          vegetative,
          generative,
          value: at[key],
          now: before[key],
        },
      ];
    },
  );
}
export function interpolate(
  profile: SteeringProfile | undefined,
  bias: number,
  catalog: Record<string, ParameterLimit> = {},
): Record<string, number> {
  if (!profile || !Number.isFinite(bias) || bias < 0 || bias > 100) return {};
  return Object.fromEntries(
    Object.entries(profile.vegetative).flatMap(([key, vegetative]) => {
      const generative = profile.generative[key];
      if (!Number.isFinite(vegetative) || !Number.isFinite(generative)) return [];
      const limit = catalog[key];
      let value = vegetative + ((generative - vegetative) * bias) / 100;
      if (limit?.step > 0)
        value = limit.min + Math.round((value - limit.min) / limit.step) * limit.step;
      return [[key, Math.round(value * 1e6) / 1e6]];
    }),
  );
}
export function planErrors(
  plan: GrowPlan,
  catalog: Record<string, Record<string, ParameterLimit>>,
): string[] {
  const errors: string[] = [];
  if (plan.schema_version !== 1 || !Array.isArray(plan.profiles) || !Array.isArray(plan.zones))
    return ["Unsupported strategy format."];
  if (!plan.profiles.length) errors.push("Add at least one endpoint profile.");
  const expectedZones = Object.keys(catalog)
    .map(Number)
    .sort((a, b) => a - b);
  const plannedZones = plan.zones.map((zone) => zone.zone_id).sort((a, b) => a - b);
  if (JSON.stringify(expectedZones) !== JSON.stringify(plannedZones))
    errors.push("Update zone assignments to include every active setup zone exactly once.");
  const profiles = new Map(plan.profiles.map((p) => [p.id, p]));
  if (profiles.size !== plan.profiles.length) errors.push("Profile IDs must be unique.");
  const zoneIds = new Set<number>();
  for (const zone of plan.zones) {
    if (zoneIds.has(zone.zone_id)) errors.push("A zone can have only one strategy.");
    zoneIds.add(zone.zone_id);
    if (!validDate(zone.start_date))
      errors.push("Zone " + zone.zone_id + ": choose a valid grow start date.");
    let last = 0;
    for (const block of [...zone.schedule].sort((a, b) => a.start_day - b.start_day)) {
      if (
        ![block.start_day, block.end_day].every(Number.isInteger) ||
        block.start_day < 1 ||
        block.end_day < block.start_day ||
        block.end_day > 366
      )
        errors.push("Zone " + zone.zone_id + ": ranges must use grow days 1-366.");
      if (block.start_day <= last) errors.push("Zone " + zone.zone_id + ": date ranges overlap.");
      if (block.start_day > last + 1)
        errors.push(
          "Zone " + zone.zone_id + ": fill the unscheduled gap before day " + block.start_day + ".",
        );
      last = block.end_day;
      if (!Number.isFinite(block.bias) || block.bias < 0 || block.bias > 100)
        errors.push("Steering must be between 0 and 100.");
      const profile = profiles.get(block.profile_id);
      if (!profile) {
        errors.push("A schedule references a missing profile.");
        continue;
      }
      const a = Object.keys(profile.vegetative).sort().join(),
        b = Object.keys(profile.generative).sort().join();
      if (!a || a !== b) errors.push(profile.name + ": both endpoints need matching parameters.");
      const limits = catalog[String(zone.zone_id)] || {};
      for (const side of ["vegetative", "generative"] as const)
        for (const [key, value] of Object.entries(profile[side])) {
          const limit = limits[key];
          if (!limit || !Number.isFinite(value) || value < limit.min || value > limit.max)
            errors.push(
              profile.name +
                ": " +
                (parameterLabels[key] || key) +
                " must fit Zone " +
                zone.zone_id +
                " limits.",
            );
        }
    }
    if (!zone.schedule.length) errors.push("Zone " + zone.zone_id + ": add a schedule.");
  }
  return [...new Set(errors)];
}
export function parsePlanImport(text: string): GrowPlan {
  if (text.length > 500000) throw new Error("Strategy file is too large.");
  const parsed = JSON.parse(text);
  const plan = parsed.plan || parsed;
  if (
    plan.schema_version !== 1 ||
    !Array.isArray(plan.profiles) ||
    !Array.isArray(plan.zones) ||
    plan.profiles.length > 100 ||
    plan.zones.length > 24
  )
    throw new Error("Choose a version 1 PHASE Control strategy file.");
  for (const p of plan.profiles)
    if (
      !p ||
      typeof p.id !== "string" ||
      typeof p.name !== "string" ||
      !p.vegetative ||
      !p.generative ||
      typeof p.vegetative !== "object" ||
      typeof p.generative !== "object"
    )
      throw new Error("Invalid endpoint profile.");
  for (const z of plan.zones)
    if (
      !z ||
      !Number.isInteger(z.zone_id) ||
      typeof z.start_date !== "string" ||
      !Array.isArray(z.schedule) ||
      z.schedule.length > 366 ||
      z.schedule.some(
        (b: ScheduleBlock) =>
          !b ||
          typeof b.profile_id !== "string" ||
          ![b.start_day, b.end_day, b.bias].every(Number.isFinite),
      )
    )
      throw new Error("Invalid zone schedule.");
  return structuredClone(plan);
}
