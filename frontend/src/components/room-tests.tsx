import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { number } from "@/components/dashboard";
import { canRefill, duration, levelPct, type FeedDocument } from "@/lib/feed";
import { fillRefusal, levelMm, readBatchStatus } from "@/lib/feed-status";
import { descriptor } from "@/lib/model";
import { jugWords } from "@/lib/setup-words";
import { readTicks, saveTicks } from "@/lib/room-ticks";
import type { Controller } from "@/lib/types";
import { errorText } from "@/lib/utils";
import "./room-tests.css";

/** How long a zone's Test Shot waters it (controller.py TEST_SHOT_S). */
export const TEST_SHOT_S = 10;

export interface TestZone {
  id: number;
  name: string;
  plants: number;
  drippers: number;
  /** Each dripper's flow, L/h. */
  flowLph: number;
}

/** What a zone's test shot delivers, L: its drippers' flow for TEST_SHOT_S. null when unsized. */
export function testShotLitres(zone: TestZone): number | null {
  const litres = (TEST_SHOT_S * zone.plants * zone.drippers * zone.flowLph) / 3600;
  return Number.isFinite(litres) && litres > 0 ? litres : null;
}

const clock = (iso: string | null | undefined) => {
  const at = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(at)
    ? ` at ${new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`
    : "";
};

/** Settings › Rooms & hardware: the steps that show a room's hardware works, to tick off for a new
 * room or after changing a part of it. The ticks are kept on this device. Two steps ask the
 * controller app, as a button in Home Assistant does: a zone's Test Shot (test_shot), and a refill of
 * the reservoir (feed_mix). The controller refuses a refill asked for by hand that could overflow
 * the reservoir; a person who has checked that the fill fits may run it anyway. */
export function RoomTests({
  controller,
  zones,
  shared = false,
  why,
}: {
  controller: Controller;
  /** The room's active zones, as saved. */
  zones: TestZone[];
  /** One valve waters every zone (as saved): a test shot waters them all, asked for on the first. */
  shared?: boolean;
  /** Why no test can run now, or null. */
  why: string | null;
}) {
  const [zoneId, setZoneId] = useState(zones[0]?.id ?? 0);
  const [ask, setAsk] = useState<"shot" | "refill" | null>(null);
  const [doc, setDoc] = useState<FeedDocument | null>(null);
  const [anyway, setAnyway] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [ticks, setTicks] = useState(() => readTicks(controller.roomId));
  const zone = (shared ? undefined : zones.find((z) => z.id === zoneId)) ?? zones[0];
  // One valve for every zone: the shot waters them all, each its own drippers' worth.
  const watered = shared ? zones : zone ? [zone] : [];
  const each = watered.map(testShotLitres);
  const litres =
    each.length && each.every((l) => l !== null) ? each.reduce((a, b) => a! + b!, 0) : null;
  const plants = watered.reduce((sum, z) => sum + z.plants, 0);
  const named = shared ? "every zone" : zone?.name;
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    // Feed → Reservoir's "Refill by hand" opens this page at its tests.
    if (/\?tests$/.test(window.location.hash)) ref.current?.scrollIntoView({ block: "start" });
  }, []);

  const room = controller.room.room;
  const attributes = descriptor(controller.states, room)?.attributes ?? {};
  // Only a room with what a refill needs is offered one.
  const refillable = canRefill(attributes);
  const status = readBatchStatus(controller.states, room.prefix);
  const running = !!status?.step && status.step !== "idle";
  const refillWhy = running
    ? "A refill is running. Feed → Reservoir shows its steps."
    : status?.blocked
      ? `A refill cannot start now, because ${status.blocked.replace(/^No /, "no ")}.`
      : null;
  // A refill holds this room's watering until it ends, and every other room's while its fresh water
  // or a doser runs (controller.py _batch_hold).
  const waits = `This room’s watering waits until it finishes.${controller.rooms.length > 1 ? " Other rooms wait while its fresh water or a doser runs." : ""}`;
  // What the controller checks before a refill asked for by hand (controller.py _fill_overflow).
  const sensor = attributes.reservoir_distance_sensor;
  // The controller's reading once it reports, as on the Reservoir page.
  const level = status
    ? status.levelMm
    : typeof sensor === "string" && sensor
      ? levelMm(controller.states[sensor])
      : null;
  const plan = doc?.plan;
  // An integration from before the reservoir's distances sends none.
  const levelSetUp =
    typeof sensor === "string" &&
    !!sensor &&
    !!plan &&
    (plan.full_mm ?? 0) > 0 &&
    plan.full_mm < plan.empty_mm;
  const pct = !plan
    ? null
    : status
      ? status.levelPct
      : levelPct(level, plan.full_mm ?? 0, plan.empty_mm);
  const refusal = plan
    ? fillRefusal(pct, levelSetUp, plan.batch_l, plan.min_pct ?? 0, status?.litresPerPct ?? null)
    : null;
  // Only whether the fill fits is a person's to judge: a level that reads nothing stops a refill
  // half-way (it cannot show that the reservoir fills), so that one is never run anyway.
  const forceable = !!refusal && pct !== null;

  function close() {
    if (busy) return;
    setAsk(null);
    setError("");
  }
  async function openRefill() {
    setNotice("");
    setError("");
    setAnyway(false);
    setDoc(null);
    setAsk("refill");
    try {
      setDoc(await controller.operator<FeedDocument>("feed_get"));
    } catch (err) {
      setError(errorText(err));
    }
  }
  async function run() {
    setBusy(true);
    setError("");
    try {
      if (ask === "shot" && zone) {
        const result = await controller.operator<{ requested?: string | null }>("test_shot", {
          zone: zone.id,
        });
        setNotice(
          `Test shot for ${named} asked for${clock(result.requested)}. The controller app runs it at its next pass, within a minute. Insights → Activity says how it went.`,
        );
      } else if (ask === "refill") {
        const force = forceable && anyway;
        const result = await controller.operator<FeedDocument>("feed_mix", force ? { force } : {});
        setNotice(
          `Test refill asked for${clock(result.requested)}${force ? ", to run anyway" : ""}. The controller app starts it at its next pass, within a minute, or says why it cannot. Feed → Reservoir shows its steps.`,
        );
      }
      setAsk(null);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  const jug = jugWords(zones.map((item) => item.flowLph));
  const steps: { id: string; flag?: "Check" | "Stop"; text: ReactNode; control?: ReactNode }[] = [
    {
      id: "jug",
      text: "Put a jug under one dripper in each zone.",
    },
    {
      id: "shot",
      flag: "Check",
      text: shared
        ? `Run a ${TEST_SHOT_S} second test shot. Water should come out in every zone.`
        : `Run a ${TEST_SHOT_S} second test shot in each zone. Water should come out in that zone and nowhere else.`,
      control: (
        <span className="room-test">
          {!shared && zones.length > 1 && (
            <select
              id="room-test-zone"
              aria-label="Zone to test"
              value={zone?.id ?? ""}
              disabled={!!why || busy}
              onChange={(event) => setZoneId(Number(event.target.value))}
            >
              {zones.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          )}
          <Button
            variant="outline"
            size="sm"
            disabled={!!why || busy || !zone}
            onClick={() => {
              setNotice("");
              setError("");
              setAsk("shot");
            }}
          >
            Run a test shot
          </Button>
        </span>
      ),
    },
    {
      id: "minute",
      flag: "Check",
      text: `Open ${shared ? "the valve" : "each zone’s valve"} by hand for 60 seconds. ${jug ?? "Set each zone’s dripper flow below to know what the jug should hold."}`,
    },
    {
      id: "out",
      flag: "Stop",
      text: "if a jug is more than 10% out. Clear the dripper, or change its flow under Zones, then do it again.",
    },
    {
      id: "probe",
      flag: "Check",
      text: "Lift each probe out of its pot. That zone’s moisture should drop within a few minutes.",
    },
    { id: "back", text: "Put the probes back where the drippers wet the pot." },
    ...(refillable
      ? [
          {
            id: "refill",
            flag: "Check" as const,
            text: (
              <>
                Run a test refill. It fills, doses and mixes as an automatic one does. {waits}
                {!why && refillWhy && <small>{refillWhy}</small>}
              </>
            ),
            control: (
              <Button
                variant="outline"
                size="sm"
                disabled={!!why || busy || !!refillWhy}
                onClick={() => void openRefill()}
              >
                Run a test refill
              </Button>
            ),
          },
        ]
      : []),
  ];
  const done = steps.filter((step) => ticks.includes(step.id)).length;
  const tick = (ids: string[]) => {
    setTicks(ids);
    saveTicks(controller.roomId, ids);
  };
  return (
    <section className="sec" data-room-tests ref={ref} aria-labelledby="room-tests-title">
      <div className="sec-head">
        <h2 id="room-tests-title">Check it before it waters</h2>
        <span className="muted">
          {done} of {steps.length} ticked
          {done > 0 && (
            <>
              {" "}
              <button type="button" className="text-link" onClick={() => tick([])}>
                Start again
              </button>
            </>
          )}
        </span>
        <p>
          {why ?? "Do this for a new room, and again after you change a valve, a pump or a probe."}
        </p>
      </div>
      {notice && (
        <p className="callout" role="status">
          {notice}
        </p>
      )}
      <div className="card flush">
        <ol className="rows tick-steps">
          {steps.map((step, index) => {
            const ticked = ticks.includes(step.id);
            return (
              <li key={step.id} data-done={ticked || undefined} data-step={step.id}>
                <button
                  type="button"
                  className="tick"
                  aria-pressed={ticked}
                  aria-label={`Step ${index + 1} done`}
                  onClick={() =>
                    tick(ticked ? ticks.filter((id) => id !== step.id) : [...ticks, step.id])
                  }
                >
                  <Check aria-hidden="true" />
                </button>
                <p>
                  <b>{index + 1}</b>
                  {step.flag && (
                    <span className="badge" data-flag={step.flag}>
                      {step.flag}
                    </span>
                  )}{" "}
                  {step.text}
                </p>
                {step.control}
              </li>
            );
          })}
        </ol>
      </div>
      {ask === "shot" && zone && (
        <Dialog open onOpenChange={(open) => !open && close()}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>
                Water {named} for {TEST_SHOT_S} seconds now?
              </DialogTitle>
              <DialogDescription>
                The controller app runs it at its next pass, within a minute. It doesn’t run while
                the room is Watching only or Room off, the zone is off, a refill is running, a
                hardware fault is latched, the recirculation solenoid is on, the reservoir is down
                to its minimum or the zone’s daily water limit is spent. Insights → Activity says
                which. It isn’t kept for later, so ask again once that’s sorted.
              </DialogDescription>
            </DialogHeader>
            <p>
              {litres === null
                ? "This zone’s plants, drippers and dripper flow are not all set, so the controller cannot size it."
                : `About ${number(litres, 2)} L across ${plants} plants, ${number((litres * 1000) / plants, 0)} mL each.`}{" "}
              Its water counts toward the zone’s day, but it is not one of the day’s shots, and Auto
              setpoints learns nothing from it.
            </p>
            {error && (
              <p className="field-error" role="alert">
                {error}
              </p>
            )}
            <DialogFooter>
              <Button variant="outline" disabled={busy} onClick={close}>
                Cancel
              </Button>
              <Button disabled={busy} onClick={() => void run()}>
                {busy && <LoaderCircle className="spin" aria-hidden="true" />} Run the test shot
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
      {ask === "refill" && (
        <Dialog open onOpenChange={(open) => !open && close()}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>
                {plan ? `Refill and mix a ${plan.stage ?? ""} batch now?` : "Test refill"}
              </DialogTitle>
              <DialogDescription>
                {plan
                  ? `The fresh water runs for ${duration(plan.fill_s)}, with the pump and recirculation from half-way${levelSetUp ? ", once the level reads at least 5 points higher (if it doesn’t, the refill stops there)" : ""}. The dosers run one after another, and it recirculates for ${duration(plan.mix_s)}. ${waits}`
                  : "Reading the room’s feed recipe…"}
              </DialogDescription>
            </DialogHeader>
            {plan && (
              <>
                {!!plan.doses.length && (
                  <table className="data-table room-test-doses" aria-label="This batch’s doses">
                    <tbody>
                      {plan.doses.map((dose) => (
                        <tr key={dose.doser}>
                          <td>
                            <strong>{dose.label}</strong>, doser {dose.doser}
                          </td>
                          <td className="numeric">{number(dose.ml, 0)} mL</td>
                          <td className="numeric">{duration(dose.seconds)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                {plan.problem && (
                  <p className="field-error" role="alert">
                    {plan.problem} The controller app will not start it.
                  </p>
                )}
                {!plan.problem && refusal && !forceable && (
                  <p className="field-error" role="alert">
                    {refusal} The controller app will not start it until the level reads again.
                  </p>
                )}
                {!plan.problem && forceable && (
                  <div className="callout room-test-refusal" data-tone="warning">
                    <p>{refusal} The controller app will not start it on its own.</p>
                    <label>
                      <input
                        type="checkbox"
                        checked={anyway}
                        disabled={busy}
                        onChange={(event) => setAnyway(event.target.checked)}
                      />
                      Run anyway: I have checked that the reservoir has room for{" "}
                      {number(plan.batch_l, 1)}&nbsp;L.
                    </label>
                  </div>
                )}
                {!plan.problem && !levelSetUp && (
                  <p className="callout" data-tone="warning">
                    {sensor
                      ? "The reservoir’s distances when full and when empty are not set"
                      : "No level sensor is mapped"}
                    , so nothing checks the level first. Make sure the fill fits, or it may overflow
                    the reservoir.
                  </p>
                )}
              </>
            )}
            {error && (
              <p className="field-error" role="alert">
                {error}
              </p>
            )}
            <DialogFooter>
              <Button variant="outline" disabled={busy} onClick={close}>
                Cancel
              </Button>
              <Button
                disabled={busy || !plan || !!plan.problem || (!!refusal && !(forceable && anyway))}
                onClick={() => void run()}
              >
                {busy && <LoaderCircle className="spin" aria-hidden="true" />}
                {forceable && anyway ? "Refill and mix anyway" : "Refill and mix"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </section>
  );
}
