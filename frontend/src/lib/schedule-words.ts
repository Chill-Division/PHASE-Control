// How a schedule and Today share a room's targets, in the words both pages use. The rules are the
// integration's (strategy.py) and the controller's (strategy_runtime.py). An armed schedule takes
// over at the first lights-on after it is armed, once the controller is reporting and every zone has
// a current moisture and EC reading (_readiness). Until then it tries again each minute. While it
// runs, the targets it sets (strategy_runtime.ALLOWED) replace the same ones on Today for the zones
// it manages, the rest keep Today's values, and Today's numbers are never written. A held schedule
// gives its zones only rescue and watchdog shots, and runs again from the next lights-on after the
// cause is fixed, or at once if one has passed while it was held (_advance). Disarming hands back at
// the next lights-on, or at once when the schedule never started. A new schedule copies Today's
// targets once, when it is first made (_seed_plan), and nothing flows between them after that.

/** The strategy's status, as the integration reports it; "manual" where there is no strategy. */
export type ScheduleStatus = "draft" | "armed" | "active" | "disarming" | "error" | "manual";

export const STATUS_NAMES: Record<ScheduleStatus, string> = {
  draft: "Not armed",
  manual: "Not armed",
  armed: "Armed",
  active: "Running",
  disarming: "Disarming",
  error: "Held",
};

export function scheduleStatus(value: string | null | undefined): ScheduleStatus {
  return value && value in STATUS_NAMES ? (value as ScheduleStatus) : "manual";
}

/** When a pending arm or disarm takes effect, as the integration reports it: "at Sat 07:00", or
 * "at the next lights-on" where it says nothing (an older integration, the demo). */
export function lightsOnText(iso: string | null | undefined): string {
  const time = iso ? new Date(iso) : null;
  if (!time || Number.isNaN(time.getTime())) return "at the next lights-on";
  const when = time.toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" });
  return `at the next lights-on, ${when}`;
}

/** What taking over at a lights-on needs (strategy.py _readiness). Without it the schedule waits,
 * and tries again each minute. */
export const TAKES_OVER_ONCE =
  "once the controller is reporting and every zone has a current moisture and EC reading";

/** A held schedule: what its zones get (the controller's PLAN_HOLD_EXEMPT), and when it runs again.
 * The integration keeps the hold until it applies a grow-day it has not run yet (_advance). */
export const HELD_NOTE =
  "Its zones get only rescue and watchdog shots. Once the cause is fixed, it runs again from the next lights-on (at once, if one has passed while it was held).";

/** What no schedule sets (strategy_runtime.ALLOWED has none of it), said on Today and on Schedule. */
export const SCHEDULE_LEAVES =
  "Everything else keeps its value from Today, such as Additional dryback, Minimum P1 shots, Additional runoff, the time between P2 and P3 shots, the lights and the hardware.";

/** What the status means for the room, on Schedule. */
export function scheduleMeaning(status: ScheduleStatus, at?: string | null): string {
  switch (status) {
    case "armed":
      return `Takes over from Today’s targets ${lightsOnText(at)}, ${TAKES_OVER_ONCE}. Until then Today’s targets run the room.`;
    case "active":
      return "Running. Its targets for the day replace the same ones on Today. Today’s targets are kept, and run again from the first lights-on after it’s disarmed.";
    case "disarming":
      return `Hands back ${lightsOnText(at)}. From then the room runs on Today’s targets again.`;
    case "error":
      return `Held. ${HELD_NOTE} Or disarm it, and Today’s targets run the room from the next lights-on.`;
    default:
      return "Today’s targets run the room. Saving this schedule changes nothing until you arm it.";
  }
}

/** Today's description while no schedule is armed or running. */
export const TODAY_IDLE =
  "The targets the room runs on, and their daily curve. A schedule takes over only from the first lights-on after it’s armed.";

/** What an armed, running or held schedule means for Today's targets, or null when there is none. */
export function todayMeaning(status: ScheduleStatus): string | null {
  switch (status) {
    case "armed":
      return `A schedule is armed. It takes over from these targets at the next lights-on, ${TAKES_OVER_ONCE}. Until then, changes here apply as usual.`;
    case "active":
      return "A schedule is running, so the room follows its targets, shown below, in place of the same ones set here. Yours are kept, and run again from the first lights-on after you disarm it.";
    case "disarming":
      return "The schedule hands back at the next lights-on. From then the room runs on the targets set here.";
    case "error":
      return HELD_NOTE;
    default:
      return null;
  }
}

/** The four states in order, for the steps on Schedule. */
export const HOW_IT_WORKS: { status: ScheduleStatus[]; title: string; text: string }[] = [
  {
    status: ["draft", "manual"],
    title: "Not armed",
    text: "The room runs on Today’s targets. Saving the schedule changes nothing.",
  },
  {
    status: ["armed"],
    title: "Armed",
    text: `It takes over at the next lights-on, ${TAKES_OVER_ONCE}. Until then Today’s targets run.`,
  },
  {
    status: ["active", "error"],
    title: "Running",
    text: "From each lights-on, its targets for the day replace the same ones on Today. Today’s targets are read-only.",
  },
  {
    status: ["disarming"],
    title: "Disarming",
    text: "From the next lights-on the room runs on Today’s targets again, unchanged.",
  },
];

/** What takes priority, and what moves between them. */
export const PRIORITY_NOTES = [
  "While a schedule runs, it has priority. In every zone it manages, the targets it sets replace the same ones on Today, and its steering balance replaces the steering mode. Auto setpoints pauses.",
  "The schedule never changes Today’s targets. They stay as they are underneath, and run again from the first lights-on after it’s disarmed.",
  "Changes made on Today never reach the schedule. A new schedule copies Today’s targets once, when it’s first made.",
  "A schedule sets these for each zone: the peak target, maintenance trigger and rescue level, Full saturation, the P3 dryback target, the shot sizes, Latest first shot, Time between P1 shots, Maximum P1 shots, the EC targets, Maximum EC, Daily water limit and Watchdog interval.",
  `${SCHEDULE_LEAVES} Today’s targets can’t be changed while it runs.`,
];
