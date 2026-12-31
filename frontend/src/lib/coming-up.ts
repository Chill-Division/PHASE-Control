import type { Lane } from "@/components/day-timeline";
import { number } from "@/components/dashboard";
import type { GrowDay } from "@/lib/day-timeline";
import type { WaitingCondition } from "@/lib/waiting-for";

/** What comes next in a room's grow-day, in the controller's own words where it has said, and by each
 * zone's projection where it has not: the list, the band's sentence and the first number agree
 * because they all read it from here. */

const INTO: Record<string, string> = {
  P0: "Into P0, the morning dryback",
  P1: "Into P1, the ramp-up",
  P2: "Into P2, maintenance",
  P3: "Into P3, the overnight dryback",
};
/** "in 7 min", "in 2 h 55 min", "now". */
export function inTime(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes <= 0) return "now";
  if (minutes < 60) return `in ${minutes} min`;
  const h = Math.floor(minutes / 60),
    m = minutes % 60;
  return `in ${h} h${m ? ` ${m} min` : ""}`;
}
/** The lane a one-valve room's day is told by, as its one shot waters every zone: the first zone's,
 * whose pass decides for them all, unless its own probe is out of the room's reading. The room is
 * then watered on the others' readings, so it is the first zone with one. A grow, 17 Dec 2026: the
 * first zone's probe stuck at 100% left Coming up with only Lights off and nothing ahead on the
 * clock, while the other zone's card drew the afternoon's shots. */
export function roomLane(lanes: Lane[]): Lane {
  return lanes.find((lane) => lane.zone.vwc.value !== null) ?? lanes[0];
}
export interface Upcoming {
  time: number;
  /** Whom it is for, as the list says it: a zone, "Zone 1, Zone 2", "All zones" or "Room". */
  who: string;
  /** The names of the zones it is for. None: the room's lights. */
  zones: string[];
  text: string;
  /** Now, rather than a time: a shot that is due. */
  due?: boolean;
  /** A shot, not a phase change or the lights. */
  shot?: boolean;
  /** Its time is estimated (the projection's, or the dry-down's), not one the controller said. */
  estimate?: boolean;
  /** The zone the shot is for (the first, when they are watered together), and its size, % of the
   * substrate, where the projection gives one. */
  zoneId?: number;
  size?: number | null;
  /** The level it is timed to dry to, %, when that is what it waits for. */
  level?: number;
}
/** Shots the projection draws closer together than this, outside the ramp-up, are one top-up. */
const TOP_UP_MS = 10 * 60_000;
/** What a shot the projection expects is, by its phase. */
function predictedShot(
  shot: { phase: string; emergency: boolean; runoff?: boolean },
  ramp: number,
): string {
  const what = shot.runoff
    ? "Runoff shot"
    : shot.phase === "P1"
      ? `Ramp-up shot ${ramp}`
      : shot.phase === "P2"
        ? "Maintenance shot"
        : shot.emergency
          ? "Rescue shot"
          : "Dryback hold shot";
  return `${what} (predicted)`;
}
/** When a dryback hold waiting for its probe to show the last hold shot may go in anyway (the
 * controller's `unshown_until`), or null when there is no wait or the controller gives no end to it. */
function holdUntil(hold: WaitingCondition | undefined): number | null {
  if (!hold?.unshown) return null;
  const until = Date.parse(hold.unshown_until ?? "");
  return Number.isFinite(until) ? until : null;
}
/** P2's next shot as decide() fires them: the maintenance trigger first, then, on one valve, the first
 * zone at its own dryback line, unless it waits for its probe to show the last hold shot with no end
 * to the wait given. */
function p2Rule(
  topup: WaitingCondition | undefined,
  hold: WaitingCondition | undefined,
): WaitingCondition | undefined {
  const under = (item: WaitingCondition | undefined) =>
    !!item &&
    typeof item.now === "number" &&
    typeof item.value === "number" &&
    item.now < item.value;
  return !under(topup) && (!hold?.unshown || holdUntil(hold) !== null) && under(hold)
    ? hold
    : topup;
}
/** P3's next shot as decide() fires them: the rescue first, under its level or whenever the rescue
 * level is at or over where the dryback ends, else the shot holding the dryback. A hold shot whose
 * last one hasn't shown on its probe yet waits for it, until the wait ends. With no end given there is
 * no time to give it, and the rescue, which never waits, is the one to say. */
function p3Rule(
  hold: WaitingCondition | undefined,
  rescue: WaitingCondition | undefined,
): WaitingCondition | undefined {
  if (hold?.unshown && holdUntil(hold) === null) return rescue;
  if (!hold || !rescue) return hold ?? rescue;
  const under =
    typeof rescue.now === "number" && typeof rescue.value === "number" && rescue.now < rescue.value;
  return under || (hold.value ?? 0) <= (rescue.value ?? 0) ? rescue : hold;
}
/** The zone's next shot as the controller has said it, in its waiting-for conditions: the trigger
 * it compares with (which can differ from the setting: it moves P2's for EC), and the wait between
 * shots it still has to serve. `time` is null while the reading is above that trigger. */
export function controllerShot(
  lane: Lane,
  now: number,
): { time: number | null; text: string; trigger: number } | null {
  const waiting = lane.zone.waiting;
  if (!waiting || lane.zone.phase !== lane.phase) return null;
  // What it said before the zone's last shot began was about that shot.
  const last = lane.shots.at(-1);
  if (last && waiting.at < last.start) return null;
  const find = (rule: string) => waiting.conditions.find((item) => item.rule === rule);
  // No moisture reading: watered on a timer, whatever the phase (no reading to compare, no trigger).
  const timer = find("blind_timer");
  if (timer)
    return {
      time: Math.max(now, waiting.at + (timer.in_min ?? 0) * 60_000),
      text: `Timer shot (no moisture reading), then one every ${number(timer.every_min ?? NaN)} minutes`,
      trigger: NaN,
    };
  // Past the peak with additional runoff to go through: a runoff shot, the time between P1 shots after
  // the last, with no reading to wait for.
  const runoff = lane.phase === "P1" ? find("p1_runoff") : undefined;
  if (runoff)
    return {
      time: Math.max(now, waiting.at + (runoff.in_min ?? 0) * 60_000),
      text: `Runoff shot, ${number(runoff.runoff_done ?? NaN)}% of ${number(runoff.runoff ?? NaN)}% through`,
      trigger: NaN,
    };
  const rule =
    lane.phase === "P1"
      ? find("p1_ramp")
      : lane.phase === "P2"
        ? p2Rule(find("p2_topup"), find("p2_hold"))
        : lane.phase === "P3"
          ? p3Rule(find("p3_hold"), find("p3_emergency"))
          : undefined;
  if (!rule || typeof rule.value !== "number") return null;
  const reading = typeof rule.now === "number" ? rule.now : null;
  const under = reading !== null && reading < rule.value;
  // A hold waiting for its probe comes no sooner than its wait ends.
  const time = under
    ? Math.max(now, waiting.at + (rule.in_min ?? 0) * 60_000, holdUntil(rule) ?? 0)
    : null;
  const level = number(rule.value);
  const text = !under
    ? ""
    : lane.phase === "P1"
      ? `Ramp-up shot ${lane.p1Shots + 1}`
      : rule.rule === "p2_topup"
        ? `A shot${time !== null && time <= now ? " now" : ""} (VWC ${number(reading)}% is under its ${level}% trigger)`
        : rule.rule === "p3_emergency"
          ? `Rescue shot (VWC ${number(reading)}% is under its ${level}% rescue level)`
          : `Dryback hold shot (VWC ${number(reading)}% is under the dryback's ${level}%)`;
  return { time, text, trigger: rule.value };
}
/** The rest of the grow-day, in order: each zone's next shot, the shots and phase changes its
 * projection expects after it (as its chart draws them), and the lights. What the zones do
 * together, at about the same time, is one line. */
export function comingUp(lanes: Lane[], day: GrowDay, now: number, shared = false): Upcoming[] {
  // One valve for every zone (`shared`): the room's lane (roomLane) is every zone's, its shots and
  // phase changes theirs.
  const room = shared && lanes.length > 1 ? roomLane(lanes) : null;
  const rows = room ? [{ ...room, zone: { ...room.zone, name: "All zones" } }] : lanes;
  const items: Upcoming[] = [];
  const merged = new Map<
    string,
    {
      time: number;
      names: string[];
      text: string;
      shot: boolean;
      zoneId?: number;
      size?: number | null;
    }
  >();
  const together = (
    key: string,
    time: number,
    who: string,
    text: string,
    shot?: { zoneId: number; size: number | null },
  ) => {
    const found = merged.get(key);
    if (found) found.names.push(who);
    else merged.set(key, { time, names: [who], text, shot: !!shot, ...shot });
  };
  rows.forEach((lane) => {
    const who = lane.zone.name;
    const { next } = lane;
    // The projection's first shot is the one said here: its size goes with it.
    const first = (lane.projection?.shots ?? []).find((shot) => shot.time > now);
    const size = { zoneId: lane.zone.id, size: first?.size ?? null };
    let live: number | null = null;
    // What the controller has said comes first, so the list agrees with the zone's card; the
    // dashboard's own estimate fills in only what it hasn't, against the trigger it uses. A held
    // zone has none: the controller says what it waits for even while a hold keeps it from acting.
    const said = lane.stopped || next.basis === "held" ? null : controllerShot(lane, now);
    if (said?.time !== null && said?.time !== undefined) {
      live = said.time;
      items.push({
        time: live,
        who,
        zones: [who],
        text: said.text,
        due: live <= now,
        shot: true,
        ...size,
      });
    } else if (!lane.stopped && next.at !== null) {
      const trigger = said?.trigger ?? lane.target;
      const at =
        next.basis === "dry-down" && said && next.fit
          ? next.fit.from.time +
            (Math.max(0, next.fit.from.value - said.trigger) / next.fit.rate) * 3_600_000
          : next.at;
      const text =
        next.basis === "due"
          ? said
            ? null
            : `A shot now (at or under its ${number(lane.target)}% trigger)`
          : next.basis === "p0-wait"
            ? // A zone still at its peak when P1 starts gets no ramp shot (decide()).
              "First ramp-up shot, at the latest, unless moisture is still at the peak target"
            : next.basis === "p1-interval"
              ? said
                ? null
                : `Ramp-up shot ${lane.p1Shots + 1}`
              : next.basis === "dry-down" && trigger !== null && at < day.lightsOff
                ? `A shot once it dries to ${number(trigger)}% (estimate)`
                : null;
      if (text) {
        live = Math.max(at, now);
        items.push({
          time: live,
          who,
          zones: [who],
          text,
          due: next.basis === "due",
          shot: true,
          estimate: next.basis === "dry-down",
          ...(next.basis === "dry-down" && trigger !== null ? { level: trigger } : {}),
          ...size,
        });
      }
    }
    // The shots the projection expects, as the zone's chart draws them: none while the zone is
    // stopped or held. A next shot timed from today's readings stands for the projection's first,
    // and a top-up it draws as shots minutes apart (the controller waits between them) is one.
    if (!lane.stopped && next.basis !== "held") {
      // The projection holds the dryback as if each hold shot showed at once. While the controller
      // says the last one hasn't, the next waits for it, so no hold shot is predicted before the wait
      // ends, or at all from a controller that gives no end to it.
      const waits = lane.zone.waiting?.conditions.find(
        (item) => item.rule === "p3_hold" && item.unshown,
      );
      const until = waits ? (holdUntil(waits) ?? Infinity) : -Infinity;
      const ahead = (lane.projection?.shots ?? []).filter(
        (shot) =>
          shot.time > now &&
          shot.time < day.end &&
          !(shot.phase === "P3" && !shot.emergency && shot.time < until),
      );
      let ramp = lane.p1Shots,
        previous: number | null = live;
      ahead.forEach((shot, order) => {
        const topUp = shot.phase !== "P1" && previous !== null && shot.time - previous < TOP_UP_MS;
        if (shot.phase === "P1" && !shot.runoff) ramp += 1;
        if (!topUp) previous = shot.time;
        if (topUp || (live !== null && (order === 0 || shot.time <= live))) return;
        const text = predictedShot(shot, ramp);
        together(`${text}@${Math.round(shot.time / 600_000)}`, shot.time, who, text, {
          zoneId: lane.zone.id,
          size: shot.size,
        });
      });
    }
    let phase = lane.phase;
    for (const point of lane.projection?.points ?? []) {
      if (point.time <= now || point.time >= day.end) {
        phase = point.phase;
        continue;
      }
      if (phase && point.phase !== phase)
        together(
          `${point.phase}@${Math.round(point.time / 600_000)}`,
          point.time,
          who,
          `${INTO[point.phase] ?? `Into ${point.phase}`} (predicted)`,
        );
      phase = point.phase;
    }
  });
  for (const change of merged.values())
    items.push({
      time: change.time,
      who:
        change.names.length === rows.length && rows.length > 1
          ? "All zones"
          : change.names.join(", "),
      zones: change.names,
      text: change.text,
      ...(change.shot
        ? { shot: true, estimate: true, zoneId: change.zoneId, size: change.size }
        : {}),
    });
  if (day.lightsOff > now)
    items.push({
      time: day.lightsOff,
      who: "Room",
      zones: [],
      text: "Lights off",
    });
  return items.sort((a, b) => a.time - b.time);
}
