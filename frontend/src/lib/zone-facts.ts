/** The words a zone's own page is headed with, each worked out from its day. */
import { number, time as clock } from "@/components/dashboard";
import type { Lane } from "@/components/day-timeline";
import { dayTop, type GrowDay } from "@/lib/day-timeline";
import type { DrybackTrend } from "@/lib/dryback";
import { countWord } from "@/lib/overview-words";
import type { Zone } from "@/lib/types";

/** What the zone is doing now, in one line. `stopped`: its room is (roomStopped), so a valve that is
 * open is not a shot. */
export function zoneTitle(zone: Zone, lane: Lane | undefined, stopped = false): string {
  const vwc = zone.vwc.value;
  if (zone.enabled === false) return `${zone.name} is paused`;
  if (zone.override === true) return `${zone.name} is paused by hand`;
  if (lane?.shots.at(-1)?.open)
    return stopped ? `${zone.name}’s valve is open` : `${zone.name} is being watered`;
  if (vwc === null) return `${zone.name} has no moisture reading`;
  const at = `${number(vwc)}%`;
  const phase = lane?.phase ?? zone.phase;
  if (phase === "P0") return `${zone.name} is drying back, at ${at}`;
  if (phase === "P1") return `${zone.name} is ramping up, at ${at}`;
  if (phase === "P3") return `${zone.name} is drying back overnight, at ${at}`;
  const trigger = lane?.triggerTarget ?? null;
  return trigger !== null && vwc < trigger
    ? `${zone.name} is at ${at}, under its trigger`
    : `${zone.name} is holding at ${at}`;
}

/** How fast it dries: "It's drying 2.1 points an hour." */
export function rateWords(trend: DrybackTrend | undefined): string {
  const rate = trend?.rate ?? null;
  if (rate === null) return "";
  if (Math.abs(rate) < 0.05) return "It’s holding steady.";
  const points = number(Math.abs(rate), Math.abs(rate) < 1 ? 2 : 1);
  return `It’s ${rate > 0 ? "drying" : "rising"} ${points} ${points === "1" ? "point" : "points"} an hour.`;
}

/** The point of the moisture chart: where it peaked and when, against yesterday. */
export function moistureTitle(lane: Lane, day: GrowDay): string {
  const peak = dayTop(lane.points.filter((point) => point.time >= day.start));
  if (!peak) return "Nothing recorded yet today";
  if (lane.phase === "P0") return `It’s been as high as ${number(peak.value)}% since lights on`;
  if (lane.phase === "P1") return `The ramp has taken it to ${number(peak.value)}% so far`;
  const said = `It peaked at ${number(peak.value)}% at ${clock(peak.time)}`;
  const then = dayTop(lane.yesterday?.points ?? []);
  if (!then) return said;
  const gap = Math.round((peak.time - day.start) / 60_000 - then.hour * 60);
  if (Math.abs(gap) < 3) return `${said}, the same time as yesterday`;
  // Hours apart, yesterday's high was not its ramp's peak: nothing to compare.
  if (Math.abs(gap) > 180) return said;
  const minutes = Math.abs(gap);
  const long =
    minutes < 60
      ? `${minutes} minutes`
      : `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ""}`;
  return `${said}, ${long} ${gap < 0 ? "earlier" : "later"} than yesterday`;
}

export function ecTitle(zone: Zone): string {
  const ec = zone.ec.value,
    target = zone.ecTarget.value;
  if (ec === null) return "No EC reading";
  if (target === null) return `Root-zone EC is ${number(ec)}`;
  const off = ec - target;
  // Within a tenth of its target either way is on it.
  const where =
    Math.abs(off) <= Math.max(0.1, target * 0.05) ? "right on" : off > 0 ? "over" : "under";
  return `EC is ${number(ec)}, ${where} its ${number(target, 2)} target`;
}

/** The point of the shots chart: how many, and how much of the day's limit. */
export function shotsTitle(lane: Lane, given: string | null, limit: string | null): string {
  // The controller counts a shot once it has finished, and the litres beside the count are its own.
  const count = lane.shots.filter((shot) => !shot.open).length;
  if (!count) return lane.shots.length ? "The first shot is going in" : "No shots yet today";
  const shots = `${countWord(count)} ${count === 1 ? "shot" : "shots"} so far`;
  if (!given) return shots;
  return `${shots}, ${given}${limit ? ` of its ${limit} limit` : ""}`;
}
