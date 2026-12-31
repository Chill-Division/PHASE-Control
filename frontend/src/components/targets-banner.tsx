import { Button } from "@/components/ui/button";
import { resolve } from "@/lib/model";
import { todayMeaning, type ScheduleStatus } from "@/lib/schedule-words";
import type { Controller } from "@/lib/types";
import "./targets-banner.css";

/** The days of its schedule a room's zones are on today, as the integration publishes them: "day
 * 23", "days 21-23", or "" when it says none. */
export function scheduleDays(controller: Controller): string {
  const zones = resolve(controller.states, controller.room.room, "sensor", "strategy_plan")
    ?.attributes.zones;
  const days = [
    ...new Set(
      (Array.isArray(zones) ? zones : [])
        .map((zone) => zone as { day?: unknown; status?: unknown })
        .filter((zone) => zone.status === "active" && typeof zone.day === "number")
        .map((zone) => zone.day as number),
    ),
  ].sort((a, b) => a - b);
  return !days.length
    ? ""
    : days.length === 1
      ? `day ${days[0]}`
      : `days ${days[0]}-${days.at(-1)}`;
}

/** On Today, what an armed, running or held schedule means for the targets set there, with the way to
 * it. Nothing while no schedule has a say. */
export function ScheduleCallout({
  controller,
  status,
}: {
  controller: Controller;
  status: ScheduleStatus;
}) {
  const note = todayMeaning(status);
  if (!note) return null;
  const day = scheduleDays(controller);
  const held = status === "error";
  return (
    <div
      className="callout schedule-callout"
      data-tone={held ? "critical" : "info"}
      data-schedule-status={status}
      role="status"
    >
      <div>
        <h3>
          {held
            ? "The schedule is holding its zones"
            : status === "armed"
              ? "A schedule is armed"
              : `The schedule is in charge${day ? `, ${day}` : ""}`}
        </h3>
        <p>{note}</p>
      </div>
      <Button asChild variant="outline" size="sm">
        <a href="#/grow-plan">Open the schedule</a>
      </Button>
    </div>
  );
}
