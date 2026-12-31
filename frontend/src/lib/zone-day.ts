import type { Lane } from "@/components/day-timeline";
import { holdNeedsSomeone } from "./controller-health";
import { roomLane } from "./coming-up";
import type { GrowDay, Span } from "./day-timeline";

/** A phase of a zone's grow-day: over, the one it is in (to when it is expected to end), or ahead. */
export interface DayPhase extends Span {
  phase: string;
  state: "done" | "now" | "ahead";
}
/** A zone's grow-day as its row on the Overview draws it: what was recorded, then what is expected. */
export interface ZoneDay {
  phases: DayPhase[];
  /** The shots its projection expects: none for a zone that is stopped or held, as Coming up says. */
  ahead: { time: number; phase: string; size: number | null; emergency: boolean }[];
  /** When it was held from a due shot by something that needs someone. The routine holds (a refill,
   * Watching only) are not marked. */
  held: (Span & { open: boolean })[];
}

/** In a one-valve room (`shared`) every zone's day ahead is the room's: one shot waters them all, so
 * each row draws the lane the room is told by. */
export function zoneDay(
  lane: Lane,
  lanes: Lane[],
  day: GrowDay,
  now: number,
  shared: boolean,
): ZoneDay {
  const told = shared ? roomLane(lanes) : lane;
  const phases: DayPhase[] = lane.bands.map((band) => ({
    phase: band.phase,
    start: band.start,
    end: band.end,
    state: "done",
  }));
  const last = phases.at(-1);
  if (last && last.end >= now) last.state = "now";
  // What comes: the projection's phases, or without one what is always true, the overnight dryback
  // from lights off.
  const points = (told.projection?.points ?? []).filter((point) => point.time >= now);
  const add = (phase: string, start: number) => {
    const before = phases.at(-1);
    if (before) before.end = Math.max(before.end, start);
    if (before?.phase !== phase) phases.push({ phase, start, end: start, state: "ahead" });
  };
  if (points.length) for (const point of points) add(point.phase, Math.max(now, point.time));
  else if (last?.state === "now" && last.phase !== "P3") add("P3", Math.max(now, day.lightsOff));
  if (phases.length && (points.length || phases.at(-1)!.state !== "done"))
    phases.at(-1)!.end = day.end;
  return {
    phases: phases.filter((phase) => phase.end > phase.start),
    ahead:
      told.stopped || told.next.basis === "held"
        ? []
        : (told.projection?.shots ?? []).filter((shot) => shot.time > now),
    held: lane.blocks
      .filter((block) => holdNeedsSomeone(block.text))
      .map(({ start, end, open }) => ({ start, end, open })),
  };
}
