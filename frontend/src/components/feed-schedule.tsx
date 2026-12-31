import { useId } from "react";
import { Minus, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { number } from "@/components/dashboard";
import {
  heldUntil,
  inUse,
  MAX_WEEKS,
  pickStage,
  removeSchedule,
  scheduleWeek,
  weekStarts,
  type FeedDraft,
  type FeedPlan,
} from "@/lib/feed";
import "./feed-schedule.css";

/** "Mon 5 Oct", for a day (YYYY-MM-DD). */
const dayLabel = (day: string) =>
  new Date(`${day}T12:00:00`).toLocaleDateString([], {
    weekday: "short",
    day: "numeric",
    month: "short",
  });

/** What the next batch mixes, and each week of the grow's recipe from the day Week 1 starts (feed.py).
 * Cultivars differ, so the weeks are as many as the grow needs; after the last, its recipe carries on.
 * A stage picked by hand while the schedule runs holds only until its next week. */
export function FeedSchedule({
  draft,
  preview,
  today,
  reminds,
  onChange,
}: {
  draft: FeedDraft;
  /** What the draft's next batch would dose, or why none could run. */
  preview: FeedPlan;
  today: string;
  /** A reminder to refill it by hand can come. */
  reminds: boolean;
  onChange: (next: FeedDraft) => void;
}) {
  const id = useId();
  const { start, weeks } = draft.schedule;
  const recipes = draft.recipes;
  const name = (recipe: string | null) => recipes.find((r) => r.id === recipe)?.name || "no recipe";
  const now = scheduleWeek(draft, today);
  const held = heldUntil(draft, today);
  const using = inUse(draft, today);
  const setSchedule = (change: Partial<FeedDraft["schedule"]>) =>
    onChange({ ...draft, schedule: { ...draft.schedule, ...change } });
  const count = (wanted: number) => {
    if (!Number.isFinite(wanted)) return;
    const target = Math.max(0, Math.min(MAX_WEEKS, Math.round(wanted)));
    // A week added doses what the last one did; the first, the stage in use.
    const fill = weeks[weeks.length - 1] ?? using ?? recipes[0]?.id;
    if (target > weeks.length && !fill) return;
    setSchedule({
      weeks:
        target > weeks.length
          ? [...weeks, ...Array<string>(target - weeks.length).fill(fill!)]
          : weeks.slice(0, target),
    });
  };
  const next = now ? weeks[Math.min(now.week, weeks.length - 1)] : null;
  const status = !weeks.length
    ? "No schedule, so the recipe picked above stays until you pick another."
    : !start
      ? "Set the day Week 1 starts on to run it."
      : !now
        ? `It starts on ${dayLabel(start)} with ${name(weeks[0])}. Until then, the recipe picked above runs.`
        : held
          ? `${name(draft.stage)} is held by hand until Week ${now.week + 1} starts on ${dayLabel(held)}. Then the schedule’s ${name(next)} takes over again. If you don’t want the scheduled recipe, remove the schedule.`
          : now.week < weeks.length
            ? `Week ${now.week} of ${weeks.length}, on ${name(now.recipe)}. Week ${now.week + 1}, ${name(weeks[now.week])}, starts on ${dayLabel(weekStarts(draft, now.week + 1))}.`
            : now.week === weeks.length
              ? `Week ${now.week} of ${weeks.length}, on ${name(now.recipe)}. After it, ${name(now.recipe)} carries on.`
              : `The schedule’s ${weeks.length} weeks are done. In Week ${now.week}, ${name(now.recipe)} carries on.`;
  // Any of these stops every refill, so watering waits at the minimum (controller.py _batch_refusal).
  // With automatic refills on, no reminder comes.
  const waits =
    draft.min_pct > 0 && draft.full_mm > 0 && draft.full_mm < draft.empty_mm
      ? ` Watering waits at the reservoir’s minimum${reminds ? "" : ", and no reminder to refill it comes"}.`
      : "";
  return (
    <section className="card feed-schedule" aria-label="What’s fed when" data-feed-schedule>
      <div className="feed-stage">
        <div className="field">
          <Label htmlFor={`${id}-stage`}>Recipe in use</Label>
          <select
            id={`${id}-stage`}
            value={using ?? ""}
            onChange={(event) => onChange(pickStage(draft, event.target.value || null, today))}
          >
            <option value="">None, so no batches</option>
            {recipes.map((recipe, index) => (
              <option key={recipe.id} value={recipe.id}>
                {recipe.name || `Recipe ${index + 1}`}
              </option>
            ))}
          </select>
        </div>
        {preview.problem ? (
          <p className="callout" data-tone="warning" data-feed-problem>
            {preview.problem} No refill can start, by itself or as a test.{waits}
          </p>
        ) : (
          <div className="feed-next">
            <p>
              Each {number(preview.batch_l, 1)} L batch gets{" "}
              {preview.doses.map((dose, index) => (
                <span key={dose.doser}>
                  {index === 0 ? "" : index === preview.doses.length - 1 ? " and " : ", "}
                  <strong>{number(dose.ml, 0)} mL</strong> of {dose.label}
                </span>
              ))}
              .
            </p>
            <small>Swap the bottles on the dosers when a stage uses other nutrients.</small>
          </div>
        )}
      </div>
      <div className="feed-plan">
        <div className="feed-plan-head">
          <h3>Feed schedule</h3>
          <p data-schedule-status>
            {recipes.length
              ? status
              : "Add a recipe below first. Each week of the grow then doses one."}
          </p>
        </div>
        {!!recipes.length && (
          <div className="feed-plan-controls">
            <div className="field">
              <Label htmlFor={`${id}-start`}>Week 1 starts on</Label>
              <Input
                id={`${id}-start`}
                type="date"
                value={start ?? ""}
                onChange={(event) => setSchedule({ start: event.target.value || null })}
              />
            </div>
            <div className="field">
              <Label htmlFor={`${id}-weeks`}>Weeks</Label>
              <div className="week-count">
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  aria-label="One week fewer"
                  disabled={!weeks.length}
                  onClick={() => count(weeks.length - 1)}
                >
                  <Minus aria-hidden="true" />
                </Button>
                <Input
                  id={`${id}-weeks`}
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={MAX_WEEKS}
                  step={1}
                  value={String(weeks.length)}
                  onChange={(event) => count(Number(event.target.value))}
                />
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  aria-label="One more week"
                  disabled={weeks.length >= MAX_WEEKS}
                  onClick={() => count(weeks.length + 1)}
                >
                  <Plus aria-hidden="true" />
                </Button>
              </div>
            </div>
            {!!weeks.length && (
              <Button variant="outline" onClick={() => onChange(removeSchedule(draft, today))}>
                Remove the schedule
              </Button>
            )}
          </div>
        )}
        {!!recipes.length && !!weeks.length && (
          <ol className="feed-weeks" aria-label="The feed schedule’s weeks">
            {weeks.map((recipe, index) => {
              const week = index + 1;
              const current =
                !!now && (now.week === week || (now.week > weeks.length && week === weeks.length));
              const done = !!now && now.week > week && !current;
              return (
                <li
                  key={index}
                  data-week={week}
                  data-when={current ? "now" : done ? "done" : "ahead"}
                  aria-current={current ? "step" : undefined}
                >
                  <Label htmlFor={`${id}-week-${week}`}>
                    Week {week}
                    {start && <small>{dayLabel(weekStarts(draft, week))}</small>}
                  </Label>
                  <select
                    id={`${id}-week-${week}`}
                    value={recipe}
                    onChange={(event) =>
                      setSchedule({
                        weeks: weeks.map((item, at) => (at === index ? event.target.value : item)),
                      })
                    }
                  >
                    {!recipes.some((r) => r.id === recipe) && (
                      <option value={recipe}>Removed recipe</option>
                    )}
                    {recipes.map((r, at) => (
                      <option key={r.id} value={r.id}>
                        {r.name || `Recipe ${at + 1}`}
                      </option>
                    ))}
                  </select>
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </section>
  );
}
