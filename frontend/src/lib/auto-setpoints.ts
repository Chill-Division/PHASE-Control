import { ageText } from "./controller-health";
import type { EntityState, States } from "./types";

const STATES = ["off", "learning", "tracking", "frozen"] as const;
// "short": the ramp ended at its maximum shots while still rising, target not reached.
const OUTCOMES = ["pending", "reached", "plateau", "suspect", "short"] as const;
export type AutoSetpointState = (typeof STATES)[number] | "unavailable";
/** Per-zone setpoint supervisor status: sensor.crop_steering_<prefix>zone_<N>_auto_setpoints. */
export interface AutoSetpointStatus {
  entityId: string;
  state: AutoSetpointState;
  learnedPeak: number | null;
  gain: number | null;
  dayRate: number | null;
  nightRate: number | null;
  p1Outcome: (typeof OUTCOMES)[number] | null;
  lastChange: string | null;
  /** number.* entities the supervisor rewrites; manual edits to them do not last. */
  managed: string[];
  updated: string | null;
  /** Days the learned peak is held before the supervisor probes one point higher; 0 = probing. */
  holdDays: number | null;
  /** Why the supervisor is frozen, e.g. an armed irrigation strategy owns the targets. */
  frozenReason: string | null;
  /** Today's plan cannot reach the P3 dryback target: what the zone gets instead, and until when
   * its maintenance shots run. */
  drybackNote: string | null;
  /** When today's plan stops maintenance shots for the dryback, local "HH:MM". */
  p2Stop: string | null;
  /** A Relearn peak press forgot the learned peak, and the zone's next ramp is finding the new one.
   * While Auto setpoints writes, that ramp's Peak target and Full saturation are at 100%. */
  relearning: boolean;
  /** Where the zone settles once a shot's water has drained, VWC %, when maintenance shots that kept
   * nothing near its peak have shown it is under the peak. While Auto setpoints sets the maintenance
   * trigger, the trigger stays one maintenance shot under it. Null until then, and after Relearn peak. */
  settles: number | null;
}
const finite = (value: unknown): number | null => {
  const parsed =
    typeof value === "number" ? value : typeof value === "string" && value.trim() ? +value : NaN;
  return Number.isFinite(parsed) ? parsed : null;
};
const oneOf = <T extends string>(options: readonly T[], value: unknown): T | null =>
  options.find((option) => option === value) ?? null;
const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value : null;

/** The backend is built in parallel, so every attribute is optional and untrusted. */
export function parseAutoSetpoints(entity: EntityState | undefined): AutoSetpointStatus | null {
  if (!entity) return null;
  const attributes = entity.attributes;
  return {
    entityId: entity.entity_id,
    state: oneOf(STATES, entity.state) ?? "unavailable",
    learnedPeak: finite(attributes.learned_peak),
    gain: finite(attributes.gain),
    dayRate: finite(attributes.day_rate),
    nightRate: finite(attributes.night_rate),
    p1Outcome: oneOf(OUTCOMES, attributes.p1_outcome),
    lastChange: text(attributes.last_change),
    managed: Array.isArray(attributes.managed)
      ? attributes.managed.filter(
          (id): id is string => typeof id === "string" && /^number\.[a-z0-9_]+$/.test(id),
        )
      : [],
    updated:
      typeof attributes.updated === "string" && Number.isFinite(Date.parse(attributes.updated))
        ? attributes.updated
        : null,
    holdDays: ((days) => (days !== null && Number.isInteger(days) && days >= 0 ? days : null))(
      finite(attributes.hold_days),
    ),
    frozenReason: text(attributes.frozen_reason),
    drybackNote: text(attributes.dryback_note),
    p2Stop:
      typeof attributes.p2_stop === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(attributes.p2_stop)
        ? attributes.p2_stop
        : null,
    relearning: attributes.relearning === true,
    settles: finite(attributes.settles),
  };
}
export const autoStateLabel = (state: AutoSetpointState) => state[0].toUpperCase() + state.slice(1);
/** When a zone's Relearn Peak button was last pressed, epoch ms, or null when it never was: the
 * button's state, which Home Assistant keeps across restarts. It is the press, whoever made it, not
 * what Auto setpoints changed since (its last change says that). Owner, 26 Nov 2026: "So I know when
 * I last booped the button per-zone". */
export function relearnedAt(states: States, prefix: string, zoneId: number): number | null {
  const at = Date.parse(
    states[`button.crop_steering_${prefix}zone_${zoneId}_relearn_peak`]?.state ?? "",
  );
  return Number.isFinite(at) ? at : null;
}
/** A zone's Last reset: when, and how long ago, as "24/11/26, 9:12 am (2 d ago)", or "never". */
export const lastResetText = (at: number | null, now: number): string =>
  at === null
    ? "never"
    : `${new Date(at).toLocaleString([], { dateStyle: "short", timeStyle: "short" })} (${ageText(now - at)} ago)`;
/** Hold time beside a known learned peak: "held 3 days", or "probing higher" at 0. */
export const autoHoldText = (status: AutoSetpointStatus): string | null =>
  status.learnedPeak === null || status.holdDays === null
    ? null
    : status.holdDays === 0
      ? // Only a tracking supervisor probes; a frozen or learning one at 0 is simply not holding.
        status.state === "tracking"
        ? "probing higher"
        : null
      : `held ${status.holdDays} ${status.holdDays === 1 ? "day" : "days"}`;
/** A reason left over from an earlier freeze is not shown once the supervisor runs again. */
export const autoFrozenReason = (status: AutoSetpointStatus): string | null =>
  status.state === "frozen" ? status.frozenReason : null;
/** The learned peak as the zone's Auto line gives it: "35.9%", or why there is none. */
export const learnedPeakText = (status: AutoSetpointStatus): string =>
  status.learnedPeak !== null
    ? `${status.learnedPeak.toFixed(1)}%`
    : status.relearning
      ? "relearning, from the next ramp"
      : "not yet known";
export function autoStatusText(status: AutoSetpointStatus): string {
  const hold = autoHoldText(status),
    reason = autoFrozenReason(status);
  return [
    autoStateLabel(status.state) + (reason ? `: ${reason}` : ""),
    `learned peak ${learnedPeakText(status)}${hold ? `, ${hold}` : ""}`,
    status.lastChange ? `last change: ${status.lastChange}` : "no changes yet",
  ].join(" · ");
}
/** A setpoint is "Auto" only while a supervisor that owns it is running. */
export function managedBy(
  statuses: readonly (AutoSetpointStatus | null)[],
  entityId: string,
): boolean {
  return statuses.some(
    (status) =>
      !!status &&
      ["learning", "tracking", "frozen"].includes(status.state) &&
      status.managed.includes(entityId),
  );
}
/** Beside a setting Auto setpoints sets, which Today's targets can't change while it runs: a value
 * typed in went back within minutes (a grow, 13 Dec 2026: a maintenance trigger raised from 56.9%
 * to 79% was back at 56.9% two minutes later). */
export const AUTO_OWNED_WORDS =
  "Auto setpoints sets this while it is on, so a value typed here would not last. To set it yourself, turn Auto setpoints off for the room.";
/** The keys of `fields` (the planning chart's, a setting each) whose setting Auto setpoints sets now. */
export function autoOwnedKeys(
  statuses: readonly (AutoSetpointStatus | null)[],
  fields: Readonly<Record<string, { entityId: string } | undefined>>,
): string[] {
  return Object.entries(fields)
    .filter(([, setting]) => !!setting && managedBy(statuses, setting.entityId))
    .map(([key]) => key);
}
