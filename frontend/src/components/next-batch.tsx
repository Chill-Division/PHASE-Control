import { useEffect, useState } from "react";
import { Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { number } from "@/components/dashboard";
import { RoomSwitch } from "@/components/room-controls";
import { duration, type FeedDocument, type FeedPlan } from "@/lib/feed";
import { lastBatchWords, STEP_LABELS, type BatchStatus } from "@/lib/feed-status";
import { batchTitle } from "@/lib/feed-words";
import type { Controller } from "@/lib/types";
import "./next-batch.css";

const when = (at: number | null) =>
  at === null
    ? "never"
    : new Date(at).toLocaleString([], {
        weekday: "short",
        day: "numeric",
        month: "short",
        hour: "numeric",
        minute: "2-digit",
      });

/** Seconds that tick while a step counts down. */
export function useNow(active: boolean) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

interface Step {
  key: string;
  label: string;
  detail: string;
  state: "done" | "now" | "next";
}
/** A refill's steps, in a line: half the fill, each dose going in while the rest of it runs, then the
 * rest, or the mixing after it where the doses outlast the water. Running, each is done, now or next.
 * An older controller's "settling" is the pause before the first dose. */
export function batchSteps(plan: FeedPlan, status: BatchStatus | null): Step[] {
  const running = status?.step && status.step !== "idle" ? status : null;
  const step = running?.step === "settling" ? "filling_mixing" : running?.step;
  const doses = running?.doses.length
    ? running.doses
    : plan.doses.map((dose) => ({ ...dose, dosed: null }));
  const given = doses.filter((dose) => dose.seconds > 0);
  const half = plan.fill_s / 2;
  const dosing =
    given.reduce((sum, dose) => sum + dose.seconds, 0) + given.length * (plan.pause_s || 0);
  const fits = dosing + (plan.mix_s || 0) <= half;
  // Between doses the next one is what it waits for.
  const upcoming = doses.find((dose) => dose.dosed === null && dose.doser !== running?.doser);
  return [
    {
      key: "fill",
      label: "Fill half",
      detail: duration(half),
      state: !running ? "next" : step === "filling" ? "now" : "done",
    },
    ...doses.map((dose): Step => ({
      key: `dose-${dose.doser}`,
      label: dose.label,
      detail: `${number(dose.ml, 0)} mL, ${duration(dose.seconds)}`,
      state:
        !running || step === "filling"
          ? "next"
          : step === "mixing"
            ? "done"
            : step === "dosing" && running.doser === dose.doser
              ? "now"
              : dose.dosed !== null
                ? "done"
                : step !== "dosing" && upcoming?.doser === dose.doser
                  ? "now"
                  : "next",
    })),
    fits
      ? {
          key: "rest",
          label: "Fill the rest",
          detail: `${duration(Math.max(0, half - dosing))}, mixing`,
          state: step === "mixing" ? "now" : "next",
        }
      : {
          key: "mix",
          label: "Mix",
          detail: `${duration(plan.mix_s)} after the last dose`,
          state: step === "mixing" ? "now" : "next",
        },
  ];
}

/** The next batch, or the one running: its steps, how the last one went, and whether the controller
 * starts them by itself. Only in a room that has what a refill needs. */
export function NextBatch({
  controller,
  doc,
  status,
  levelSet,
  pct,
}: {
  controller: Controller;
  doc: FeedDocument;
  status: BatchStatus | null;
  /** Its level's distances are set, so an automatic refill has something to go by. */
  levelSet: boolean;
  pct: number | null;
}) {
  const plan = doc.plan;
  const running = !!status?.step && status.step !== "idle";
  const minimum = plan.min_pct ?? 0;
  const { entityId, enabled } = controller.room.autoBatches;
  const steps = batchSteps(plan, status);
  // Neither the leak check nor a refill has shown how far a litre of shots takes the level down
  // (controller.py _draw_rate). Until one has, the minimum acts only once the level reads under it.
  const learning = !!status && !status.usualDraw && !status.litresPerPct;
  const under = `under its ${number(minimum, 0)}% minimum`;
  const starts = learning
    ? `once the reservoir reads ${under}`
    : `when the room’s next shots would take the reservoir ${under}`;
  const last = status?.last ?? null;
  return (
    <section
      className="sec next-batch"
      aria-labelledby="next-batch-title"
      data-batch-status={status?.step ?? "none"}
    >
      <div className="sec-head">
        <h2 id="next-batch-title">
          {running
            ? `Mixing ${status!.stage ? `a ${status!.stage} batch` : "a batch"}`
            : batchTitle(plan)}
        </h2>
        {/* A refill by hand is a test, out of the way: Settings → Rooms & hardware. */}
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            window.location.hash = "#/setup?tests";
          }}
        >
          Refill by hand…
        </Button>
        <p>
          {running && status?.step
            ? `${STEP_LABELS[status.step]} now. Watering in this room waits until it’s mixed.`
            : plan.stage
              ? "The doses go in while it fills, one at a time. Watering waits until it’s mixed."
              : "Pick a recipe on Recipes and a refill can start."}
          {!running && status?.blocked
            ? ` It can’t start now, because ${status.blocked.replace(/^No /, "no ").replace(/\.$/, "")}.`
            : ""}
        </p>
      </div>
      <div className="card flush">
        <ol
          className="batch-steps"
          aria-label={running ? "This batch’s steps" : "What a batch does"}
        >
          {steps.map((step, index) => (
            <li key={step.key} data-state={running ? step.state : undefined}>
              <span className="batch-step-dot" aria-hidden="true">
                {step.state === "done" ? <Check /> : index + 1}
              </span>
              <strong>
                {step.label}
                {running && step.state !== "next" && (
                  <span className="sr-only"> ({step.state})</span>
                )}
              </strong>
              <small>{step.detail}</small>
            </li>
          ))}
        </ol>
        <ul className="rows room-switches">
          <RoomSwitch
            controller={controller}
            entityId={entityId}
            enabled={enabled}
            name="Automatic refills"
            note={[
              `The controller app then refills, mixes and doses the reservoir by itself ${learning ? "once it reads under its minimum" : "whenever the room’s next shots would take it under its minimum"}. Check the fill time, the fill litres, both distances and the feed stage first.`,
              `Refills then start only by hand, and watering waits ${learning ? "once the reservoir reads under its minimum" : "whenever a shot would take the reservoir under its minimum"}.`,
            ]}
          >
            {enabled === null
              ? "Unavailable. Update the PHASE Control integration."
              : enabled
                ? !levelSet
                  ? "On, but the reservoir’s level isn’t set up, so none starts by itself."
                  : minimum <= 0
                    ? "On, but its minimum is 0%, so none starts by itself."
                    : pct === null
                      ? "On, but the level reads nothing, so none starts by itself."
                      : `A refill starts by itself ${starts}.${
                          status && !running && !status.armed
                            ? " The last one didn’t raise it enough, so none starts until the level reads enough again. Refill it by hand or run a test refill."
                            : ""
                        }`
                : `Refills start only by hand.${
                    minimum > 0 && levelSet && pct !== null
                      ? ` Watering waits ${learning ? starts : `whenever a shot would take the reservoir ${under}`}.`
                      : ""
                  }`}
          </RoomSwitch>
        </ul>
        <p className="card-foot source batch-last" data-last-batch={last ? last.result : "none"}>
          {last
            ? `Last batch: ${last.stage ?? "no stage"}, ${when(last.at)}. ${
                last.result === "done"
                  ? ""
                  : `It stopped, as ${last.result.replace(/^stopped: /, "").replace(/\.$/, "")}. `
              }${lastBatchWords(last, doc.recipes).replaceAll(" · ", ", ")}.`
            : status
              ? "No batch yet."
              : "The controller app hasn’t reported on this reservoir yet. It does once it’s running and has picked up what’s mapped here."}
        </p>
      </div>
    </section>
  );
}
