import { readEcSizing, type EcSizing } from "./ec-sizing";
import type { EntityState } from "./types";

/** One condition that would move a zone next, as the controller publishes it on
 * sensor.crop_steering_<prefix>zone_N_waiting_for_app (crop_steering_engine.waiting_for): decide()'s
 * own threshold and the reading it compares, or how long a wait has left. */
export interface WaitingCondition {
  rule: string;
  shot: boolean;
  to: string | null;
  metric?: "vwc" | "ec";
  op?: "<" | "<=" | ">" | ">=";
  value?: number;
  now?: number | null;
  in_min?: number;
  shots_left?: number;
  ec_max?: number | null;
  ec_now?: number | null;
  /** p3_hold, and p2_hold on one valve: the P3 dryback target its level is worked out from, % of the
   * day's peak. */
  dryback?: number;
  /** p3_hold: that peak, the day's highest reading. */
  peak?: number;
  /** p0_dryback and p3_hold in a room whose zones share one valve: the zone furthest into its own
   * dryback, whose reading and own peak they go by (each zone dries back from its own), and its name. */
  zone?: number;
  zone_name?: string;
  /** p2_hold and p3_hold: the last hold shot hasn't shown on the probe it went by, and the next waits for it,
   * when that shot went in, what the probe read then, and when the wait ends, shown or not (the
   * controller's HOLD_WAIT_MAX_MIN after it). A controller from before that limit gives no end. */
  unshown?: boolean;
  unshown_at?: string;
  unshown_from?: number;
  unshown_until?: string;
  /** blind_timer: a zone without a moisture reading, watered on a timer: how often its shots come. */
  every_min?: number;
  /** P1's additional runoff, % of the substrate (p1_runoff, and p1_done with it on): the setting,
   * how much has gone through since the peak and how much is left. */
  runoff?: number;
  runoff_done?: number;
  runoff_left?: number;
  /** p1_done with additional runoff on: whether this P1 has reached its peak yet. */
  peak_reached?: boolean;
}
export interface Waiting {
  /** When the controller worked it out: a wait ends `in_min` after this. */
  at: number;
  conditions: WaitingCondition[];
  /** How pore EC sizes the zone's shots now, published beside them; null without an EC reading. */
  ecSizing: EcSizing | null;
  /** The zone's own highest reading of the day, its P3 dryback's peak; null from an older controller. */
  peak: number | null;
}

/** A controller that stopped publishing has moved on without saying so: show nothing, not a stale
 * condition, once it is this old. */
const FRESH_MS = 5 * 60_000;

const isCondition = (item: unknown): item is WaitingCondition =>
  !!item && typeof item === "object" && typeof (item as { rule?: unknown }).rule === "string";

/** The controller's conditions for `phase`, the phase shown beside them (its sensor's state is the
 * phase they were worked out for): null when they are for another one, or not fresh. */
export function readWaiting(
  entity: EntityState | undefined,
  now = Date.now(),
  phase?: string,
): Waiting | null {
  if (!entity || (phase !== undefined && entity.state !== phase)) return null;
  const at = Date.parse(String(entity.attributes.at ?? ""));
  if (!Number.isFinite(at) || at > now + 60_000 || now - at > FRESH_MS) return null;
  const conditions = entity.attributes.conditions;
  if (!Array.isArray(conditions)) return null;
  const valid = conditions.filter(isCondition);
  const peak = Number(entity.attributes.peak);
  return valid.length
    ? {
        at,
        conditions: valid,
        ecSizing: readEcSizing(entity.attributes.ec_sizing),
        peak: entity.attributes.peak !== null && Number.isFinite(peak) && peak > 0 ? peak : null,
      }
    : null;
}

export interface WaitingFormat {
  number: (value: number) => string;
  clock: (time: number) => string;
  /** The dashboard's own estimate of the next maintenance shot, from the dry-down rate. */
  shotEstimate?: number | null;
  /** The level that estimate dries down to, the maintenance trigger as set. The controller's own can
   * sit a point either side of it (EC stacking), and the estimate then says which level it is for. */
  shotLevel?: number | null;
}

const SIGN: Record<string, string> = { "<": "<", "<=": "≤", ">": ">", ">=": "≥" };
const plural = (count: number, word: string) => `${count} more ${word}${count === 1 ? "" : "s"}`;

/** What the zone is waiting for, in one line: the controller's thresholds and the reading now. */
export function waitingText(waiting: Waiting, format: WaitingFormat): string {
  const { number: n, clock } = format;
  const find = (rule: string) => waiting.conditions.find((item) => item.rule === rule);
  const when = (item: WaitingCondition) =>
    item.in_min ? clock(waiting.at + item.in_min * 60_000) : null;
  const test = (item: WaitingCondition, unit: string, label: string) =>
    `${label} ${SIGN[item.op ?? ""] ?? item.op} ${n(item.value ?? NaN)}${unit}`;
  const now = (item: WaitingCondition, unit: string) =>
    item.now === null || item.now === undefined ? "" : `now ${n(item.now)}${unit}`;
  // A one-valve room's dryback goes by the zone furthest into its own: that zone's reading.
  const whose = (item: WaitingCondition) => (item.zone_name ? `${item.zone_name}'s VWC` : "VWC");
  // A dryback hold's next shot (`shot`: what to call it): its level, which dryback from which peak,
  // and what it waits for, the time between shots or the probe showing the last one, until its wait ends.
  const holdWords = (hold: WaitingCondition | undefined, shot: string): string | null => {
    if (!hold) return null;
    // Which dryback, from which peak: never a dryback from the reading beside it.
    const dryback =
      `the ${n(hold.dryback ?? NaN)}% dryback` +
      (hold.peak ? ` from ${hold.zone_name ? "its own" : "the"} ${n(hold.peak)}% peak` : "");
    const under = hold.now !== null && hold.now !== undefined && hold.now < (hold.value ?? 0);
    const level = `(${whose(hold)} ${n(hold.now ?? NaN)}% under ${n(hold.value ?? NaN)}%, ${dryback})`;
    if (hold.unshown) {
      const since = Date.parse(hold.unshown_at ?? "");
      const until = Date.parse(hold.unshown_until ?? "");
      const shown = `once ${hold.zone_name ? `${hold.zone_name}'s` : "its"} probe shows the ${
        Number.isFinite(since) ? clock(since) : "last"
      } one${Number.isFinite(until) ? ` or at ${clock(until)}` : ""}`;
      return under
        ? `${shot} ${shown} ${level}`
        : `${shot} when ${test(hold, "%", whose(hold))} (${now(hold, "%")}), ${shown}, ${dryback}`;
    }
    const wait = when(hold); // under its level, it may still wait out the time between shots
    return under && wait !== null
      ? `${shot} at ${wait} ${level}`
      : `${shot} when ${test(hold, "%", whose(hold))} (${now(hold, "%")}), ${dryback}`;
  };

  // No moisture reading: watered on a timer (the controller's next_text says the same).
  const timer = find("blind_timer");
  if (timer) {
    const at = when(timer);
    return `timer shot ${at ? `at ${at}` : "due"}, then one every ${n(timer.every_min ?? NaN)} min`;
  }

  const timeout = find("p0_timeout");
  if (timeout) {
    // Whichever moisture level drying reaches first: the trigger, or the P3 dryback's level.
    const levels = [find("p0_bypass"), find("p0_dryback")].filter(
      (item): item is WaitingCondition => item?.value !== undefined,
    );
    // The nearest under its reading, which may be the room's (the trigger) or one zone's (its
    // dryback). On one reading, the higher level.
    const margin = (item: WaitingCondition) =>
      item.now === null || item.now === undefined
        ? -(item.value ?? 0)
        : item.now - (item.value ?? 0);
    const first = levels.sort((a, b) => margin(a) - margin(b))[0];
    const at = when(timeout);
    return `P1 ${at ? `by ${at}` : "now"}${first ? `, or sooner at ${test(first, "%", whose(first))} (${now(first, "%")})` : ""}`;
  }

  const done = find("p1_done");
  if (done) {
    const ramp = find("p1_ramp");
    const runoff = find("p1_runoff");
    const parts: string[] = [];
    if (runoff) {
      // Past the peak: P1's additional runoff, a shot each time between P1 shots.
      const at = when(runoff);
      parts.push(
        `runoff shot ${at ? `at ${at}` : "due"} (${n(runoff.runoff_done ?? NaN)}% of ${n(runoff.runoff ?? NaN)}% through)`,
      );
    } else if (ramp) {
      const below = ramp.now !== null && ramp.now !== undefined && ramp.now < (ramp.value ?? 0);
      const at = when(ramp);
      parts.push(
        below
          ? `ramp shot ${at ? `at ${at}` : "due"} (VWC ${n(ramp.now ?? NaN)}% under ${n(ramp.value ?? NaN)}%)`
          : `ramp shot when ${test(ramp, "%", "VWC")} (${now(ramp, "%")})`,
      );
    }
    const shots = done.shots_left ? ` after ${plural(done.shots_left, "shot")}` : "";
    const ec =
      done.ec_max === null || done.ec_max === undefined
        ? ""
        : ` with pwEC ≤ ${n(done.ec_max)}${done.ec_now === null || done.ec_now === undefined ? "" : ` (now ${n(done.ec_now)})`}`;
    const most = find("p1_max_shots")?.shots_left;
    // With additional runoff on, P2 waits for it too: still to come after the peak, what is left of
    // it past the peak, or nothing more once it is through.
    const left = done.runoff_left;
    const off = left === undefined || left === null;
    const first = off
      ? `P2 at ${test(done, "%", "VWC")}`
      : !done.peak_reached
        ? `P2 once ${test(done, "%", "VWC")} and then ${n(left)}% has run off`
        : left
          ? `P2 after ${n(left)}% more runoff`
          : "P2";
    // Maximum P1 shots counts every P1 shot, the runoff's too.
    const shot = off ? "ramp shot" : "P1 shot";
    parts.push(`${first}${shots}${ec}${most ? `, or after ${plural(most, shot)}` : ""}`);
    return parts.join(" · ");
  }

  const topup = find("p2_topup");
  const off = find("lights_off");
  if (topup || off) {
    // A held plan leaves the routine shots out: then only lights-off is left.
    const level = format.shotLevel;
    const estimate =
      format.shotEstimate === null || format.shotEstimate === undefined
        ? ""
        : `, ≈ ${clock(format.shotEstimate)} at this dry-down${
            level !== null && level !== undefined && topup && level !== topup.value
              ? ` to ${n(level)}%, the trigger as set`
              : ""
          }`;
    const dilute = find("p2_dilute");
    // Under the trigger, a maintenance shot may still wait out the time between P2 shots.
    const wait = topup ? when(topup) : null;
    const below =
      wait !== null &&
      topup?.now !== null &&
      topup?.now !== undefined &&
      topup.now < (topup.value ?? 0);
    return [
      topup
        ? below
          ? `shot at ${wait} (VWC ${n(topup.now ?? NaN)}% under ${n(topup.value ?? NaN)}%)`
          : `shot when ${test(topup, "%", "VWC")} (${now(topup, "%")}${estimate})`
        : null,
      // On one valve, each zone's own dryback line by day too.
      holdWords(find("p2_hold"), "dryback hold shot"),
      dilute ? `dilution if ${test(dilute, "", "pwEC")} (${now(dilute, "")})` : null,
      // By, not at: in its last three hours P2 moves early when the night is too short to dry back.
      off ? `P3 by ${when(off) ?? "lights-off"}` : null,
    ]
      .filter(Boolean)
      .join(" · ");
  }

  const rescue = find("p3_emergency");
  let hold = find("p3_hold");
  // A rescue level at or over the dryback's end fires first, every time: then it is the only shot.
  if (rescue && hold && (hold.value ?? 0) <= (rescue.value ?? 0)) hold = undefined;
  if (rescue || hold) {
    const on = find("lights_on");
    // Under its level, a rescue may still wait out the time between P3 shots, as a hold may.
    const due = rescue ? when(rescue) : null;
    const rescuing =
      due !== null &&
      rescue?.now !== null &&
      rescue?.now !== undefined &&
      rescue.now < (rescue.value ?? 0);
    return [
      holdWords(hold, "shot"),
      // The reading is said once: with the hold, beside it.
      rescue
        ? rescuing
          ? `rescue shot at ${due} (VWC ${n(rescue.now ?? NaN)}% under ${n(rescue.value ?? NaN)}%)`
          : `rescue shot if ${test(rescue, "%", "VWC")}${hold ? "" : ` (${now(rescue, "%")})`}`
        : null,
      on ? `P0 at ${when(on) ?? "lights-on"}` : null,
    ]
      .filter(Boolean)
      .join(" · ");
  }
  return "";
}
