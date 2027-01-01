import type { EntityState, States } from "./types";

/** A controller that has not reported for this long is not running: the integration's own limit
 * (the engine-offline repair and a zone's "Controller not reporting"). A shot holds the
 * controller's loop, and a batch of them held it 8.2 minutes at the 25 Sep 2026 lights-on while it
 * watered. */
export const HEARTBEAT_STALE_MS = 10 * 60_000;
/** Data age turns amber, then red. */
export const AGE_AMBER_MS = 2 * 60_000;
export const AGE_RED_MS = 10 * 60_000;

/** What a room's heartbeat is called, after its prefix, and what it was up to 2.1.0, when it said AI
 * where there is none. The two halves are updated one after the other, and either can be put back, so
 * the old name still counts where it is the one heard from last. */
export const HEARTBEAT = "controller_heartbeat";
export const HEARTBEATS = [HEARTBEAT, "ai_heartbeat"];
export const isHeartbeat = (id: string) =>
  /^sensor\.crop_steering_.*(?:controller|ai)_heartbeat$/.test(id);
/** A room's heartbeat, under whichever name was heard from last. The small copy a newer controller keeps
 * under the old name, for cards copied onto people's own dashboards, says `renamed_to` and carries
 * nothing but the time. */
export function heartbeatOf(states: States, prefix: string): EntityState | undefined {
  const [now, old] = HEARTBEATS.map((name) => states[`sensor.crop_steering_${prefix}${name}`]);
  if (!old || "renamed_to" in old.attributes) return now;
  if (!now) return old;
  return Date.parse(old.last_updated ?? "") > Date.parse(now.last_updated ?? "") ? old : now;
}

export interface Heartbeat {
  /** "missing": no heartbeat entity. The controller posts it over REST, so after a Home Assistant
   * restart with the controller stopped it simply does not exist. "unreadable": no usable time.
   * "stopped": the controller said it was stopping: the app was updated, restarted or stopped. */
  health: "fresh" | "stale" | "missing" | "unreadable" | "stopped";
  /** When the controller last reported, or said it was stopping (epoch ms); null when unknown. */
  at: number | null;
  attributes: Record<string, unknown>;
}

const CONTROLLER_TIME =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d+)?(Z|[+-]\d{2}:\d{2})?$/;
/** The controller stamps `last_beat` with Python's naive local `datetime.now().isoformat()`. */
export function parseControllerTime(value: unknown): number | null {
  const parts = typeof value === "string" ? value.match(CONTROLLER_TIME) : null;
  if (!parts) return null;
  const [, year, month, day, hour, minute, second, fraction, zone] = parts;
  const ms = fraction ? Math.floor(Number(fraction) * 1000) : 0;
  const at = zone
    ? Date.parse(`${year}-${month}-${day}T${hour}:${minute}:${second}${zone}`) + ms
    : new Date(+year, +month - 1, +day, +hour, +minute, +second, ms).getTime();
  return Number.isFinite(at) ? at : null;
}

export function readHeartbeat(entity: EntityState | undefined, now: number): Heartbeat {
  if (!entity) return { health: "missing", at: null, attributes: {} };
  const attributes = entity.attributes ?? {};
  // Every beat changes last_beat, so Home Assistant restamps last_updated (UTC) on each post: the
  // clock the integration's own health check uses. The naive local last_beat is the fallback.
  const updated = entity.last_updated ? Date.parse(entity.last_updated) : NaN;
  if (entity.state === "stopped")
    return {
      health: "stopped",
      at: parseControllerTime(attributes.stopped_at) ?? (Number.isFinite(updated) ? updated : null),
      attributes,
    };
  const at = Number.isFinite(updated) ? updated : parseControllerTime(attributes.last_beat);
  if (at === null || ["unknown", "unavailable"].includes(entity.state))
    return { health: "unreadable", at: null, attributes };
  return { health: now - at > HEARTBEAT_STALE_MS ? "stale" : "fresh", at, attributes };
}

export function ageText(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  if (minutes < 1) return "<1 min";
  if (minutes < 120) return `${minutes} min`;
  return minutes < 2880 ? `${Math.floor(minutes / 60)} h` : `${Math.floor(minutes / 1440)} d`;
}
export function ageTone(ms: number | null): "fresh" | "amber" | "red" {
  return ms === null || ms > AGE_RED_MS ? "red" : ms > AGE_AMBER_MS ? "amber" : "fresh";
}

const FIRING: Record<string, string> = {
  P0: "Flushing",
  P1: "Refilling",
  P2: "Topping up",
  P3: "Emergency",
};
export const RESTING: Record<string, string> = {
  P0: "Drying back",
  P1: "Ramping",
  P2: "Optimal",
  P3: "Overnight dryback",
};
/** Why the controller holds a zone while its room's watering switch is off: Watching only. */
export const WATCHING_HOLD = "watering off (Watching only)";
/** A hold in the dashboard's words: controllers before 1.3.1 said "room off (kill switch)" for
 * Watching only, which read like Room off. */
export const holdWords = (text: string) => text.replace(/room off \(kill switch\)/g, WATCHING_HOLD);
/** A zone's status while the controller holds it for the room's watering switch. */
export const WATCHING_LABEL = "Watching only";
/** A zone's status while the room's saved setup change waits for the controller. */
export const SETUP_LABEL = "Setup change waiting";
/** A shot waiting for the automatic refill the next passes start (controller `_reservoir_block`):
 * one that can't start holds watering as "reservoir too low" instead (CS-704). */
const REFILL_WAIT = "waiting for a reservoir refill";
/** Holds that end by themselves: the room's nutrient batch (its pump is busy), another room's that
 * shares the water, and the settings still loading at a start. The zone waits; nothing is wrong. A
 * batch that goes wrong raises its own CS-701 to CS-705, and a zone left dry by any hold CS-207. */
const ROUTINE_HOLD =
  /^(refilling its reservoir \(|waiting for .+'s reservoir refill \(|waiting for its settings to load)/;
/** A shot held while the room's recirculation solenoid reads on with no refill running (the
 * controller's RECIRC_HOLD). A grow, 10 Nov 2026: left on, it took 14 shots back into the
 * reservoir. */
const RECIRC_HOLD = /^recirculation on \(/;
/** Whether a hold, or a decision's "Z<zone> <phase> <hold>" entry, is the recirculation's. */
export const recircHeld = (entry: string) => RECIRC_HOLD.test(entry.replace(/^Z\d+ \S+ /, ""));
export const RECIRC_WORDS =
  "Recirculation is on, so a shot would only go back into the reservoir. Switch it off, and watering carries on by itself.";
/** A shot held because two shots in a row took far more from the reservoir than this room's shots
 * usually do (the controller's LEAK_HOLD, CS-709). A grow, 21 Nov 2026: a lateral off its clip took
 * about 40 L a shot until the reservoir ran dry. */
const LEAK_HOLD = /^leak suspected: /;
/** Whether a hold, or a decision's "Z<zone> <phase> <hold>" entry, is the leak check's. */
export const leakHeld = (entry: string) => LEAK_HOLD.test(entry.replace(/^Z\d+ \S+ /, ""));
export const LEAK_WORDS =
  "Leak suspected. Two shots in a row took far more from the reservoir than usual. Fix the leak, then switch watering off and back on to carry on. If nothing is leaking, Learn again on Feed → Reservoir ends the hold. Until then, only rescue shots run.";
/** What a hold someone set on purpose means, in the dashboard's words: it stays until it is undone.
 * Null for any other hold. */
export function setHoldWords(hold: string): string | null {
  if (hold === "zone disabled") return "Paused. No shots until it's switched back on.";
  if (hold === "manual override")
    return "On manual override. No shots from the controller until the override is off.";
  if (/ paused \(one valve waters every zone\)$/.test(hold))
    return `${hold}. No shots until it's switched back on.`;
  if (/ on manual override \(one valve waters every zone\)$/.test(hold))
    return `${hold}. No shots from the controller until the override is off.`;
  if (/^external hold \(/.test(hold)) return `E${hold.slice(1)}. No shots while it's on.`;
  if (recircHeld(hold)) return RECIRC_WORDS;
  return null;
}
/** Whether a hold is one Needs you warns about, a hold someone set or a fault, which marks the zone's
 * day in red: not Watching only, a saved setup change on its way to the controller, or a
 * hold that ends by itself (a refill, the settings loading, an automatic refill about to start). */
export function holdNeedsSomeone(hold: string): boolean {
  const words = holdWords(hold);
  return !(
    words === WATCHING_HOLD ||
    /^Setup change/.test(words) ||
    ROUTINE_HOLD.test(words) ||
    /^waiting for a reservoir refill: /.test(words)
  );
}
/** A zone's status label in the dashboard's words. The controller labels a held zone "Blocked:"
 * and its hold; held for the room's watering switch, that is the room's Watching only (its status
 * line says so, with the way back to Steering), not a fault of the zone's. */
export function zoneLabelWords(label: string): string {
  const held = label.match(/^Blocked: (.*)$/)?.[1];
  if (held === undefined) return label;
  const words = holdWords(held);
  if (words === WATCHING_HOLD) return WATCHING_LABEL;
  if (words === "watering switch unavailable") return "Watering switch unavailable";
  // A saved setup change the controller has not taken on: the room's line says so, and how on.
  if (/^Setup change/.test(words)) return SETUP_LABEL;
  // Owner, 2026-10-25: a grow's batch mixing at the start of P1 raised a Critical "needs
  // attention", with automatic refills set up. A hold that ends by itself is the zone waiting, not
  // stopped.
  if (ROUTINE_HOLD.test(words)) return `Waiting: ${words}`;
  // A shot waiting for the automatic refill the next passes start ends by itself too. Owner, 5 Nov
  // 2026: it was a Critical for the minutes before the refill began. Its why, the level against the
  // minimum, runs past the label's 80 characters and was cut mid-word; the Reservoir card shows it.
  if (/^waiting for a reservoir refill: /.test(words)) return `Waiting: ${REFILL_WAIT}`;
  return label;
}
/** A zone with no moisture reading, as the controller labels it (`_status_label` in controller.py):
 * how it is watered meanwhile, read from its reason, which an older controller words the same.
 * `names`: the room's zone names, for the zone whose shots it takes. Null for a zone with a reading. */
export function noReadingLabel(reason: string, names?: Record<string, unknown>): string | null {
  const copy = reason.match(/COPY Z(\d+) \(VWC probe dead\)/);
  if (copy) {
    const name = names?.[copy[1]];
    return `No moisture reading, watered with ${typeof name === "string" && name ? name : `Zone ${copy[1]}`}'s shots`;
  }
  if (/blind irrigation budget/.test(reason))
    return "No moisture reading, daily water limit reached";
  if (/no live probe/.test(reason)) return "No moisture reading, watered on a timer";
  const wait = reason.match(/probe unreadable \S+ min: waiting (\d+) min/);
  if (wait) return `No moisture reading, waiting ${wait[1]} minutes`;
  return /probe dead/i.test(reason) ? "No moisture reading" : null;
}
/** The controller's own zone label (`zone_status_label` in crop_steering_engine/core.py), rebuilt
 * from what it publishes beside the zone status sensor: the zone phase with its reason, and this
 * cycle's decision. The status sensor itself has a second writer, the integration's
 * fixed-threshold sensor, so on its own it flips between the two vocabularies. */
export function controllerZoneLabel(
  zoneId: number,
  phase: EntityState | undefined,
  decision: EntityState | undefined,
  names?: Record<string, unknown>,
): string | null {
  if (!phase || !/^P[0-3]$/.test(phase.state)) return null;
  const reason = typeof phase.attributes.reason === "string" ? phase.attributes.reason : "";
  // Decision entries read "Z<zone> <phase> <reason or block>".
  const entry = (key: "fired" | "blocked") => {
    const list = decision?.attributes[key];
    const hit = Array.isArray(list)
      ? list.find(
          (item): item is string => typeof item === "string" && item.startsWith(`Z${zoneId} `),
        )
      : undefined;
    return hit === undefined ? null : holdWords(hit.replace(/^Z\d+ \S+ /, ""));
  };
  // A zone without a live probe takes another zone's shots, runs on a timer, or still waits.
  const blind = noReadingLabel(reason, names);
  if (blind) return blind;
  const held = entry("blocked");
  if (held !== null && held !== reason) return `Blocked: ${held}`.slice(0, 80);
  // decide()'s own blocks say which.
  if (reason.includes("BLOCK"))
    return /daily-cap/.test(reason)
      ? "Blocked by the daily water limit"
      : /high EC/.test(reason)
        ? "Blocked by high EC"
        : "Blocked";
  const fired = entry("fired");
  if (fired === null) return RESTING[phase.state];
  // A shot that holds the overnight dryback at its target is not an emergency, and nor is a test.
  if (fired.startsWith("TEST shot")) return "Test shot";
  return fired.includes("P3 hold") ? "Holding dryback" : FIRING[phase.state];
}
