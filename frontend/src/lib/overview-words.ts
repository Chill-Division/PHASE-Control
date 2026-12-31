import type { RoomMode } from "./room-mode";
import type { RoomStatus } from "./types";
import { ecSized } from "./ec-sizing";
import { coreWaterValue, estimatePercent, type WaterParameters } from "./water-delivery";
import type { Waiting } from "./waiting-for";

/** What the Overview's band and its zones' heading say, worked out from the room's status and its
 * zones, so each sentence can be tested on its own. The controller's own words (`status.detail`) are
 * never left out: a hold, a fault or a reading under its level is said as the controller says it. */

const NUMBERS = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine"];
/** "Three", as a word up to nine, the way the brand guide counts in a sentence. */
export const countWord = (count: number) => NUMBERS[count] ?? String(count);

/** "Zone 1", "Zone 1 and Zone 2", "Zone 1, Zone 2 and Zone 3". */
export const listOf = (names: readonly string[]) =>
  names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/** Every zone of a room, as a sentence starts: "Zone 1 is", "Both zones are", "All three zones are". */
export function everyZone(names: readonly string[]): string {
  if (names.length === 1) return `${names[0]} is`;
  if (names.length === 2) return "Both zones are";
  return `All ${countWord(names.length).toLowerCase()} zones are`;
}

/** Who is due a shot now, or who comes next and when, as Coming up lists them. */
export function nextWords(
  items: readonly {
    who: string;
    zones: readonly string[];
    time: number;
    shot?: boolean;
    due?: boolean;
    estimate?: boolean;
    level?: number;
  }[],
  zones: readonly string[],
  clock: (time: number) => string,
  format: (value: number) => string,
): string {
  const shots = items.filter((item) => item.shot);
  const due = [...new Set(shots.filter((item) => item.due).map((item) => item.who))];
  if (due.length) {
    const all = due[0] === "All zones" || due.length === zones.length;
    const who = all ? everyZone(zones) : `${listOf(due)} ${due.length === 1 ? "is" : "are"}`;
    return `${who} due a shot now.`;
  }
  const next = shots[0];
  if (!next) return "";
  const when = `at ${next.estimate ? "about " : ""}${clock(next.time)}`;
  if (next.who === "All zones") return `The next shot, for every zone, is ${when}.`;
  if (next.zones.length > 1) return `Next are ${listOf(next.zones)}, ${when}.`;
  return `Next is ${next.who} ${when}${next.level === undefined ? "" : `, when it dries to ${format(next.level)}%`}.`;
}

/** The zones the controller's last pass fired, from its own line ("Z1 P2 top-up · Z3 P2 top-up"). It
 * reports a pass once the pass is over, so by then each has just been watered. */
export function justWatered(detail: string, nameOf: (id: number) => string | undefined): string[] {
  const names = [...detail.matchAll(/(?:^|· )Z(\d+) P\d/g)].flatMap(
    ([, id]) => nameOf(Number(id)) ?? [],
  );
  return [...new Set(names)];
}

/** Zones held by the controller's last pass, and why. */
export interface HeldZones {
  names: string[];
  why: string;
}
/** Who the controller's line holds, each reason once, however many zones it gives it for ("Z1 P2
 * refilling its reservoir (dosing) · Z2 P2 refilling its reservoir (dosing)"). None where the line
 * says anything else. */
export function heldZones(detail: string, nameOf: (id: number) => string | undefined): HeldZones[] {
  const held = new Map<string, string[]>();
  for (const part of detail.split(" · ")) {
    const [, id, why] = /^Z(\d+) P\d (?:BLOCK )?(.+?)\.?$/.exec(part.trim()) ?? [];
    const name = id && nameOf(Number(id));
    if (!name || !why) return [];
    held.set(why, [...(held.get(why) ?? []), name]);
  }
  return [...held].map(([why, names]) => ({ names, why }));
}
const REFILLING = /^refilling its reservoir \((.+)\)$/;
const REFILL_WAIT = /reservoir refill/;
const sentence = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
/** What holds them, as the band says it. */
export function heldText(held: readonly HeldZones[], zones: number): string {
  return held
    .map(({ names, why }) => {
      const step = REFILLING.exec(why)?.[1];
      const said = step
        ? `${sentence(step)} Watering carries on by itself once it’s mixed.`
        : REFILL_WAIT.test(why)
          ? `${sentence(why)} Watering carries on by itself after it.`
          : null;
      if (names.length === zones) return said ?? sentence(why);
      return `${listOf(names)} ${names.length === 1 ? "is" : "are"} on hold, ${why}.`;
    })
    .join(" ");
}
/** The opening of a longer message, a sentence or two of it, where the whole of it is close by. */
export function opening(text: string, least = 60): string {
  let said = "";
  for (const part of text.match(/[^.!?]+[.!?]+\s*/g) ?? [text]) {
    said += part;
    if (said.trim().length >= least) break;
  }
  return said.trim();
}

/** The reservoir's number where there is no level to show, by what is missing (its reading's issue). A
 * dash with "Not mapped" beside it never said what wasn't. */
export function noLevelWords(issue: string | null): string {
  const what =
    issue === "Not mapped"
      ? "isn’t mapped"
      : issue === "Not set up"
        ? "isn’t set up"
        : "isn’t reading";
  return `the reservoir’s level ${what}`;
}

/** What each shot of a phase is. */
export const SHOT_WORDS: Record<string, string> = {
  P1: "ramp-up shot",
  P2: "maintenance shot",
  P3: "overnight shot",
};
/** What a room whose zones are all in one phase is doing between shots. */
const BETWEEN: Record<string, string> = {
  P0: "is in its morning dryback",
  P1: "is ramping up",
  P2: "is between shots",
  P3: "is drying back overnight",
};

/** The band's headline: what the room is doing, in one short sentence. */
export function bandTitle(
  room: string,
  status: Pick<RoomStatus, "tone" | "text">,
  mode: RoomMode | null,
  /** The zones a running shot waters; every zone of the room, on one valve. */
  watering: readonly string[],
  /** Each zone's phase now, null while it is not known. */
  phases: readonly (string | null)[],
  zones: number,
  /** With no valve open: the zones its last pass watered. */
  just: readonly string[] = [],
  /** What holds every one of its zones, for now. */
  wait: string | null = null,
): string {
  switch (status.tone) {
    case "watering":
      if (!watering.length)
        return !just.length
          ? `${room} is watering`
          : `${room} has just watered ${zones > 1 && just.length === zones ? "every zone" : listOf(just)}`;
      return zones > 1 && watering.length === zones
        ? `${room} is watering every zone`
        : `${room} is watering ${listOf(watering)}`;
    case "warning":
      return `${room} is watering on a timer`;
    case "stale":
      return `${room} isn’t reporting`;
    case "off":
      return `${room} is switched off`;
    case "stopped":
      return mode === "steering" && status.text !== "Not watering"
        ? `${room} is on hold`
        : `${room} isn’t being watered`;
    default: {
      if (wait)
        return REFILLING.test(wait)
          ? `${room} is refilling its reservoir`
          : REFILL_WAIT.test(wait)
            ? `${room} is waiting for a refill`
            : `${room} is waiting`;
      const only = [...new Set(phases)];
      return `${room} ${(only.length === 1 && only[0] && BETWEEN[only[0]]) || "is between shots"}`;
    }
  }
}

/** The controller's holding line when nothing holds anything: not worth saying. */
export const nothingToSay = (detail: string) => /^all zones in band\.?$/i.test(detail.trim());

export interface RunningShot {
  /** % of each plant's substrate, as it goes in; null when a setting is missing. */
  percent: number | null;
  /** How long it stays open, in seconds; null when that can't be worked out. */
  seconds: number | null;
}
/** The size of the shot running now and how long its valve stays open, worked out as the controller
 * does: the phase's shot size (the ramp's grows by its step), sized by EC while that is on, at the
 * configured flow, and no longer than the longest shot. */
export function runningShot(
  phase: string | null,
  /** Ramp shots today, this one included. */
  ramp: number,
  parameters: WaterParameters,
  sizing: Waiting["ecSizing"] | undefined,
): RunningShot {
  const read = (key: Parameters<typeof coreWaterValue>[0]) =>
    coreWaterValue(key, parameters[key]).value;
  const first = read("p1_initial_shot_size"),
    step = read("p1_shot_size_increment");
  const set =
    phase === "P1"
      ? first === null
        ? null
        : first + (step ?? 0) * Math.max(0, ramp - 1)
      : phase === "P2"
        ? read("p2_shot_size")
        : phase === "P3"
          ? read("p3_emergency_shot_size")
          : null;
  if (set === null) return { percent: null, seconds: null };
  const sized = phase === "P1" || phase === "P2" ? ecSized(sizing, phase)?.scale : undefined;
  const percent = set * (sized ?? 1);
  return { percent, seconds: estimatePercent(parameters, percent).effective?.seconds ?? null };
}

/** One zone as the heading over the zones counts it. */
export interface HeadingZone {
  name: string;
  phase: string | null;
  vwc: number | null;
  peak: number | null;
  trigger: number | null;
}
const same = (values: readonly (number | null)[]) =>
  values.every((value) => value !== null && value === values[0]);

/** The heading over the zones: the point of what is under it, or just their name when no one
 * sentence is true of them all. `reading`: the room waters nothing, so only the probes speak. */
export function zonesHeading(
  zones: readonly HeadingZone[],
  reading: boolean,
  format: (value: number) => string,
): string {
  if (!zones.length) return "Zones";
  if (reading) return "What the probes read";
  const names = zones.map((zone) => zone.name);
  const every = everyZone(names);
  const phases = new Set(zones.map((zone) => zone.phase));
  const phase = phases.size === 1 ? zones[0].phase : null;
  const missing = zones.filter((zone) => zone.vwc === null);
  if (missing.length)
    return `${listOf(missing.map((zone) => zone.name))} ${missing.length === 1 ? "has" : "have"} no moisture reading`;
  if (phase === "P0") return `${every} drying back before the ramp`;
  if (phase === "P1")
    return same(zones.map((zone) => zone.peak))
      ? `${every} ramping up to ${format(zones[0].peak!)}%`
      : `${every} ramping up`;
  if (phase === "P3") return `${every} drying back overnight`;
  if (phase === "P2") {
    const under = zones.filter((zone) => zone.trigger !== null && zone.vwc! < zone.trigger);
    if (under.length)
      return under.length === zones.length
        ? `${every} under ${zones.length === 1 ? "its" : "their"} trigger`
        : `${listOf(under.map((zone) => zone.name))} ${under.length === 1 ? "is under its" : "are under their"} trigger`;
    return same(zones.map((zone) => zone.trigger)) && same(zones.map((zone) => zone.peak))
      ? `${every} holding between ${format(zones[0].trigger!)}% and ${format(zones[0].peak!)}%`
      : `${every} holding between ${zones.length === 1 ? "its" : "their"} trigger and peak`;
  }
  return "Each zone’s day";
}
