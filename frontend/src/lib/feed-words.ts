import { duration, type FeedDraft, type FeedPlan } from "./feed";
import { STEP_LABELS, type BatchStatus } from "./feed-status";
import { inAbout, refillByWords, type RefillEstimate } from "./refill-estimate";

/** What the Reservoir page says over itself. */
export interface ReservoirState {
  /** How full it reads, %; null without a reading. */
  pct: number | null;
  /** Its distances when full and when empty are set, so a reading can be a percentage. */
  levelSet: boolean;
  /** It has a level sensor at all. */
  sensor: boolean;
  /** Its minimum, %; 0 is none. */
  minimum: number;
  /** The level a reminder to refill it by hand comes at; null where none does. */
  remind: number | null;
  /** The controller refills it by itself. */
  selfRefilling: boolean;
  /** Nothing is watered in its room, which is switched off or Watching only: no shots draw on it, and
   * the controller refills nothing there. */
  stopped: "off" | "watching" | null;
  status: BatchStatus | null;
  /** "3 min 20 s left" of the step running now. */
  left: string | null;
  estimate: RefillEstimate | null;
  /** Its refill is needed now. */
  due: boolean;
  now: number;
}

const whole = (pct: number) => `${pct < 1 && pct > 0 ? pct.toFixed(1) : Math.round(pct)}%`;
const running = (status: BatchStatus | null) => !!status?.step && status.step !== "idle";

export function reservoirTitle({ pct, levelSet, sensor, status }: ReservoirState): string {
  if (running(status)) return pct === null ? "Refilling now" : `Refilling now, at ${whole(pct)}`;
  if (pct !== null)
    return status?.wateringHeld
      ? `The reservoir is down to ${whole(pct)}`
      : `The reservoir is at ${whole(pct)}`;
  if (!sensor) return "Reservoir";
  return levelSet ? "The reservoir’s level isn’t reading" : "The reservoir’s level isn’t set up";
}

/** What it is doing, or when it next needs a refill, and who does that. */
export function reservoirText(state: ReservoirState): string {
  const {
    pct,
    levelSet,
    sensor,
    minimum,
    remind,
    selfRefilling,
    stopped,
    status,
    left,
    estimate,
    due,
    now,
  } = state;
  if (running(status)) {
    const what =
      status!.step === "dosing" && status!.nutrient
        ? `Dosing ${status!.nutrient}`
        : STEP_LABELS[status!.step!];
    return `${what}${left ? `, ${left}` : ""}. Watering in this room waits until it’s mixed.`;
  }
  if (status?.wateringHeld)
    return `Watering waits until it’s refilled, and nothing refills it by itself, because ${status.wateringHeld.cannot.replace(/\.$/, "")}.`;
  if (pct === null)
    return !sensor
      ? "Map a level sensor in Settings → Rooms & hardware, and this says how full it is and when it needs refilling."
      : levelSet
        ? "Nothing keeps it above its minimum until the sensor reads again."
        : "Set the sensor’s distances when it’s full and when it’s empty, below.";
  if (stopped)
    return `The room is ${stopped === "off" ? "switched off" : "Watching only"}, so nothing draws on it${selfRefilling ? " and it won’t refill itself" : ""}.`;
  const floor = minimum > 0 ? `its ${whole(minimum)} minimum` : "empty";
  if (due)
    return selfRefilling
      ? `The next shots would take it under ${floor}, so it’s about to refill itself.`
      : `It needs refilling by hand now. ${pct > minimum ? (minimum > 0 ? `The next shots would take it under ${floor}.` : "The next shots would empty it.") : `It’s at ${floor}.`}`;
  if (!estimate || estimate.at === null)
    return estimate?.reason
      ? `When it next needs refilling isn’t known yet. ${estimate.reason}`
      : selfRefilling
        ? `It refills itself before its shots take it under ${floor}.`
        : "Refills are by hand.";
  const when = refillByWords(estimate.at, now);
  if (estimate.at === Infinity) return `At this rate it lasts ${when.replace(" away", "")}.`;
  return selfRefilling
    ? `It’ll refill itself ${when}, before its shots take it under ${floor}.`
    : `At this rate it needs refilling by hand ${when}, ${inAbout(estimate.at - now)}.${
        remind !== null && pct > remind ? ` A reminder comes at ${whole(remind)}.` : ""
      }`;
}

/** What the level's last day says, over its chart. */
export function levelTitle(perDay: number | null, refills: number): string {
  if (perDay === null || perDay < 0.5) return "Its level over the last day";
  const used = `It used ${whole(perDay)} of a tank in the last day`;
  return refills > 1 ? `${used}, over ${refills} refills` : used;
}

/** How a refill goes, in the words of its settings: "11 min 30 s adds 150 L". */
export const fillWords = (draft: Pick<FeedDraft, "fill_s" | "batch_l">) =>
  `${duration(draft.fill_s)} adds ${Number(draft.batch_l.toFixed(1))} L`;
export const levelWords = (draft: Pick<FeedDraft, "full_mm" | "empty_mm" | "min_pct">) =>
  draft.empty_mm > 0 && draft.full_mm > 0 && draft.full_mm < draft.empty_mm
    ? `${Number(draft.full_mm)} mm when full, ${Number(draft.empty_mm)} mm when empty, ${
        draft.min_pct > 0 ? `${whole(draft.min_pct)} minimum` : "no minimum"
      }`
    : "Not set up yet";
export function leakWords(draft: Pick<FeedDraft, "leak_factor" | "leak_hold">): string {
  if (draft.leak_factor === 0) return "Off";
  return draft.leak_hold ? "On, and holds watering at the second leaky shot" : "On, and only warns";
}
export function doserWords(flows: readonly number[]): string {
  if (!flows.length) return "None mapped";
  const known = flows.filter(Number.isFinite);
  const same = new Set(known).size === 1 && known.length === flows.length;
  return same
    ? `${flows.length} ${flows.length === 1 ? "doser" : "dosers"}, ${flows.length === 1 ? "" : "each "}${known[0]} mL a minute`
    : `${flows.length} dosers, ${Math.min(...known)} to ${Math.max(...known)} mL a minute`;
}

/** The next batch in a line: "Next batch, 150 L of Flower feed". */
export const batchTitle = (plan: Pick<FeedPlan, "stage" | "batch_l">) =>
  plan.stage
    ? `Next batch, ${Number(plan.batch_l.toFixed(1))} L of ${plan.stage} feed`
    : "No feed stage is chosen";
