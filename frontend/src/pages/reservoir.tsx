import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { LoaderCircle, Plus, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Empty, number, type Page } from "@/components/dashboard";
import { ClearLeakWarning } from "@/components/clear-leak-warning";
import { DraftBand } from "@/components/draft-band";
import { RecipeCard } from "@/components/feed-recipe";
import { FeedSchedule } from "@/components/feed-schedule";
import { FeedSetup } from "@/components/feed-setup";
import { LevelChart } from "@/components/level-chart";
import { NextBatch, useNow } from "@/components/next-batch";
import { PageHead } from "@/components/page-head";
import { refillNow, reservoirStopped, useRefillBy } from "@/components/refill-estimate";
import { StockTanks } from "@/components/stock-tanks";
import { fullDate } from "@/lib/dates";
import {
  canRefill,
  documentOf,
  doserOrder,
  draftErrors,
  draftOf,
  heldUntil,
  inUse,
  localDay,
  mappedNumbers,
  newRecipe,
  NUTRIENT_LINES,
  planOf,
  RESERVOIR_KEYS,
  scheduleWeek,
  STAGE_NAMES,
  type FeedDocument,
  type FeedDraft,
  type FeedRecipe,
} from "@/lib/feed";
import { levelMm, readBatchStatus, timeLeft } from "@/lib/feed-status";
import { reservoirText, reservoirTitle } from "@/lib/feed-words";
import {
  importRecipe,
  placeRecipe,
  placedNote,
  TEMPLATE_GROUPS,
  TEMPLATES,
  type PortableRecipe,
} from "@/lib/feed-library";
import { descriptor } from "@/lib/model";
import { tankTelemetry } from "@/lib/tank-telemetry";
import type { Controller } from "@/lib/types";
import { errorText } from "@/lib/utils";
import "./reservoir.css";

/** Feed › Reservoir: how full it is and where that is heading, the next batch, the concentrates' tanks
 * and how it is set up. Feed › Recipes: what is fed when, and each stage's recipe. The two share one
 * draft and one save. */
export function Reservoir({
  controller,
  navigate,
  onDirtyChange,
  view = "reservoir",
}: {
  controller: Controller;
  navigate: (page: Page) => void;
  onDirtyChange: (dirty: boolean) => void;
  view?: "reservoir" | "recipes";
}) {
  const [doc, setDoc] = useState<FeedDocument | null>(null);
  const [draft, setDraft] = useState<FeedDraft | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const listId = useId();
  // What a new feed recipe starts from (a template's id, or "" for a blank one), and what the last one
  // added, or a recipe file that could not be, said.
  const [template, setTemplate] = useState("");
  const [added, setAdded] = useState<{ text: string; error: boolean } | null>(null);
  const file = useRef<HTMLInputElement>(null);
  useEffect(() => {
    let current = true;
    setDoc(null);
    setDraft(null);
    setError("");
    controller
      .operator<FeedDocument>("feed_get")
      .then((result) => {
        if (!current) return;
        setDoc(result);
        setDraft(draftOf(result));
      })
      .catch((err) => current && setError(errorText(err)));
    return () => {
      current = false;
    };
  }, [controller.roomId, controller.connection]);
  const saved = doc ? draftOf(doc) : null;
  const dirty = !!saved && !!draft && JSON.stringify(draft) !== JSON.stringify(saved);
  useLayoutEffect(() => {
    onDirtyChange(dirty);
    return () => onDirtyChange(false);
  }, [dirty, onDirtyChange]);

  const { room } = controller.room;
  const attributes = descriptor(controller.states, room)?.attributes ?? {};
  const reservoir = RESERVOIR_KEYS.some((key) => attributes[key]);
  const refillable = canRefill(attributes);
  // A reminder to refill it by hand can come only while automatic refills don't keep it up.
  const reminds = !(refillable && controller.room.autoBatches.enabled === true);
  const status = readBatchStatus(controller.states, room.prefix);
  const tank = tankTelemetry(controller.states, room);
  const sensor = attributes.reservoir_distance_sensor;
  const hasSensor = typeof sensor === "string" && !!sensor;
  // Once the controller reports, its reading is the one: none there (the sensor reads nothing to it)
  // is none here, whatever the sensor shows now.
  const level = status ? status.levelMm : hasSensor ? levelMm(controller.states[sensor]) : null;
  const mapped = doc ? mappedNumbers(doc.mapped) : [];
  const errors = draft && doc ? draftErrors(draft, doc.max_recipes) : [];
  const today = localDay();
  const preview = draft ? planOf(draft, mapped, today) : null;
  // The recipe in use today: the feed schedule's this week, or the one picked by hand.
  const using = draft ? inUse(draft, today) : null;
  const stage = draft?.recipes.find((recipe) => recipe.id === using);
  const full = !doc || !draft || draft.recipes.length >= doc.max_recipes;
  const running = !!status?.step && status.step !== "idle";
  const now = useNow(running);
  const pct = tank.level.value;
  const by = useRefillBy(controller, tank.source, pct);
  const levelSet = !!doc && doc.plan.full_mm > 0 && doc.plan.full_mm < doc.plan.empty_mm;
  const words = {
    pct,
    levelSet,
    sensor: hasSensor,
    minimum: doc?.plan.min_pct ?? 0,
    remind: tank.source?.remindPct ?? null,
    selfRefilling: refillable && controller.room.autoBatches.enabled === true,
    stopped: reservoirStopped(controller),
    status,
    left: running ? timeLeft(status!.until, now) : null,
    estimate: by?.estimate ?? null,
    due: by ? refillNow(by) : status?.due === true,
    now: Date.now(),
  };

  /** A new feed recipe: blank (named for the next stage), or a template's or a recipe file's, each
   * nutrient on the doser that carries it, saying where any went that no recipe here names. */
  function add(source: PortableRecipe | null) {
    if (!draft || full) return;
    if (!source) {
      const name =
        STAGE_NAMES.find(
          (stageName) =>
            !draft.recipes.some((r) => r.name.trim().toLowerCase() === stageName.toLowerCase()),
        ) ?? "";
      setDraft({ ...draft, recipes: [...draft.recipes, newRecipe(draft, mapped, name)] });
      setAdded(null);
      return;
    }
    const { recipe, placed, unplaced } = placeRecipe(source, draft, mapped);
    setDraft({ ...draft, recipes: [...draft.recipes, recipe] });
    setAdded({ text: placedNote(recipe.name, placed, unplaced), error: false });
  }
  async function importFile(chosen: File | undefined) {
    if (!chosen) return;
    try {
      add(importRecipe(await chosen.text()));
    } catch (err) {
      setAdded({ text: errorText(err), error: true });
    } finally {
      if (file.current) file.current.value = "";
    }
  }
  async function save() {
    if (!doc || !draft) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await controller.operator<FeedDocument>("feed_save", {
        expected_revision: doc.revision,
        document: documentOf(draft),
      });
      setDoc(result);
      setDraft(draftOf(result));
      setNotice(
        "Saved. The controller app takes it up within a minute, for the next batch. A refill running now keeps what it started with.",
      );
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }
  const rows = (recipe: FeedRecipe) => {
    const used = Object.entries(recipe.doses)
      .filter(([n, dose]) => !mapped.includes(Number(n)) && (dose.parts > 0 || dose.label))
      .map(([n]) => Number(n));
    return [...doserOrder(recipe.order ?? draft!.order, mapped), ...used.sort((a, b) => a - b)];
  };
  const last = status?.last ?? null;
  const facts: [string, string][] = [
    ["To the water", level === null ? "No reading" : `${number(level, 0)} mm`],
    ["Minimum", (doc?.plan.min_pct ?? 0) > 0 ? `${number(doc!.plan.min_pct, 0)}%` : "None"],
    ...(tank.source?.remindPct
      ? ([["Reminder", `At ${number(tank.source.remindPct, 0)}%`]] as [string, string][])
      : []),
    ...(refillable || status?.litresPerPct
      ? ([
          [
            "1% holds",
            status?.litresPerPct ? `About ${number(status.litresPerPct, 2)} L` : "Not known yet",
          ],
        ] as [string, string][])
      : []),
    ...(tank.pump.entityId
      ? ([["Pump", tank.pump.on === null ? "Unavailable" : tank.pump.on ? "On" : "Off"]] as [
          string,
          string,
        ][])
      : []),
    ...(last?.at
      ? ([
          [
            "Last refill",
            `${new Date(last.at).toLocaleString([], {
              weekday: "short",
              hour: "numeric",
              minute: "2-digit",
            })}${last.result === "done" ? "" : ", stopped"}`,
          ],
        ] as [string, string][])
      : []),
  ];
  const week = draft ? scheduleWeek(draft, today) : null;
  const holding = draft ? heldUntil(draft, today) : null;
  const mappedAny = reservoir || !!mapped.length;
  const messages = (
    <>
      {[error, doc?.error].filter(Boolean).map((text) => (
        <p className="callout" data-tone="critical" role="alert" key={text}>
          {text}
        </p>
      ))}
      {notice && !dirty && (
        <p className="callout" role="status">
          {notice}
        </p>
      )}
    </>
  );
  const band = dirty && saved && (
    <DraftBand
      title={
        errors.length
          ? errors.length === 1
            ? "One thing to sort out before it can be saved"
            : `${errors.length} things to sort out before it can be saved`
          : "Not saved yet"
      }
      actions={
        <>
          <Button variant="on-band" disabled={busy} onClick={() => setDraft(saved)}>
            Discard
          </Button>
          <Button
            variant="light"
            disabled={busy || !!errors.length || !!doc?.error}
            onClick={() => void save()}
          >
            {busy && <LoaderCircle className="spin" aria-hidden="true" />} Save
          </Button>
        </>
      }
    >
      {errors.length
        ? errors.join(" ")
        : "The next batch runs with it. A refill running now keeps what it started with."}
    </DraftBand>
  );

  if (view === "recipes")
    return (
      <div className="page feed-page">
        <div className="feed-top">
          <PageHead
            title={stage ? `${stage.name || "A recipe"} goes in the next batch` : "Recipes"}
          >
            {!doc
              ? "A recipe for each stage of the grow, and when each is fed."
              : week && holding
                ? `Held by hand over the feed schedule’s Week ${week.week}.`
                : week
                  ? `From the feed schedule, Week ${week.week}.`
                  : stage
                    ? "Picked by hand. Add weeks to the feed schedule and it changes by itself."
                    : "No recipe is in use, so no batch can start."}
          </PageHead>
          {messages}
          {!doc && !error && (
            <p className="card muted" role="status">
              Loading the recipes…
            </p>
          )}
          {doc && !mappedAny && <NoReservoir navigate={navigate} />}
          {doc && draft && preview && mappedAny && (
            <FeedSchedule
              draft={draft}
              preview={preview}
              today={today}
              reminds={reminds}
              onChange={setDraft}
            />
          )}
        </div>
        {doc && draft && mappedAny && (
          <section className="sec" aria-labelledby={`${listId}-recipes`}>
            <div className="sec-head">
              <h2 id={`${listId}-recipes`}>A recipe for each stage</h2>
              <p>
                Parts are the ratio on the nutrient chart, so Athena Flower is 3 Core, 5 Bloom, 1
                Balance and 0.5 Cleanse. They go in from the top down. Drag a row, or use its
                arrows, to change that.
              </p>
            </div>
            <datalist id={`${listId}-stages`}>
              {STAGE_NAMES.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
            <datalist id={`${listId}-nutrients`}>
              {[...new Set(Object.values(NUTRIENT_LINES).flat())].map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
            <div className="feed-recipes">
              {draft.recipes.map((recipe, index) => (
                <RecipeCard
                  key={recipe.id || index}
                  draft={draft}
                  recipe={recipe}
                  index={index}
                  rows={rows(recipe)}
                  mapped={mapped}
                  inUse={using === recipe.id}
                  listId={listId}
                  onChange={(next) =>
                    setDraft({
                      ...draft,
                      recipes: draft.recipes.map((r, i) => (i === index ? next : r)),
                    })
                  }
                  onRemove={() =>
                    setDraft({
                      ...draft,
                      recipes: draft.recipes.filter((_, i) => i !== index),
                      stage: draft.stage === recipe.id ? null : draft.stage,
                    })
                  }
                />
              ))}
            </div>
            <div className="card feed-add">
              <div>
                <h3>{draft.recipes.length ? "Add another" : "Add the first one"}</h3>
                <p>Start blank, from a nutrient maker’s chart, or from a recipe file.</p>
              </div>
              <div className="btn-row">
                <select
                  aria-label="Start from"
                  value={template}
                  onChange={(event) => setTemplate(event.target.value)}
                >
                  <option value="">Blank recipe</option>
                  {TEMPLATE_GROUPS.map(({ group, templates }) => (
                    <optgroup key={group} label={group}>
                      {templates.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.label}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
                <Button
                  variant="outline"
                  disabled={full}
                  onClick={() => add(TEMPLATES.find((item) => item.id === template) ?? null)}
                >
                  <Plus aria-hidden="true" /> Add recipe
                </Button>
                <Button variant="outline" disabled={full} onClick={() => file.current?.click()}>
                  <Upload aria-hidden="true" /> Import a file
                </Button>
                <input
                  ref={file}
                  className="sr-only"
                  type="file"
                  accept="application/json,.json"
                  aria-label="Import a feed recipe file"
                  tabIndex={-1}
                  onChange={(event) => void importFile(event.target.files?.[0])}
                />
              </div>
              {added && (
                <p
                  className="callout"
                  data-tone={added.error ? "critical" : undefined}
                  role={added.error ? "alert" : "status"}
                  data-recipe-added
                >
                  {added.text}
                </p>
              )}
            </div>
          </section>
        )}
        {band}
      </div>
    );

  return (
    <div className="page feed-page">
      <div className="feed-top">
        <PageHead title={reservoir ? reservoirTitle(words) : "Reservoir"}>
          {reservoir
            ? reservoirText(words)
            : "The controller can mix each batch, dose it and keep the reservoir above its minimum."}
        </PageHead>
        {messages}
        {status?.leakHold && (
          <div className="callout" data-tone="critical" role="alert" data-leak-held>
            <h3>Watering is held for a leak</h3>
            <p>
              Two shots in a row took far more from the reservoir than usual. Fix the leak, then
              switch the room’s watering off, wait a minute and switch it back on. If nothing is
              leaking, press Learn again under Leak check below, and the hold ends too.
            </p>
          </div>
        )}
        {draft && (
          <ClearLeakWarning
            controller={controller}
            warning={status?.leakWarning ?? null}
            holds={draft.leak_hold}
          />
        )}
        {!doc && !error && (
          <p className="card muted" role="status">
            Loading the reservoir…
          </p>
        )}
        {doc && !mappedAny && <NoReservoir navigate={navigate} />}
        {doc && mappedAny && (tank.source || tank.pump.entityId || hasSensor) && (
          <section className="card flush" aria-label="Reservoir level" data-reservoir>
            {tank.source && (
              <div className="feed-level">
                <LevelChart
                  controller={controller}
                  source={tank.source}
                  current={pct}
                  by={by}
                  caption={`Source: ${room.name}’s reservoir sensor, ${fullDate(Date.now())}, ${new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.${controller.demo ? " Demo data." : ""}`}
                />
              </div>
            )}
            <dl className="feed-facts">
              {facts.map(([name, value]) => (
                <div key={name}>
                  <dt>{name}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
          </section>
        )}
      </div>
      {doc && refillable && (
        <NextBatch
          controller={controller}
          doc={doc}
          status={status}
          levelSet={levelSet}
          pct={pct}
        />
      )}
      <StockTanks controller={controller} navigate={navigate} />
      {doc && draft && saved && mappedAny && (
        <FeedSetup
          controller={controller}
          draft={draft}
          saved={saved}
          plan={doc.plan}
          status={status}
          level={level}
          reminds={reminds}
          sensor={hasSensor}
          mapped={mapped}
          entities={doc.mapped}
          stage={stage}
          errors={errors}
          listId={listId}
          onChange={setDraft}
          navigate={navigate}
        />
      )}
      {band}
    </div>
  );
}

/** Where nothing of a reservoir is mapped: what mapping it gives, and the way there. */
function NoReservoir({ navigate }: { navigate: (page: Page) => void }) {
  return (
    <section className="card">
      <Empty
        title="No reservoir is mapped"
        detail="Map its level sensor, its fresh-water and recirculation valves and up to six dosers. The controller app then refills it, doses it and mixes each batch by itself."
        action={<Button onClick={() => navigate("setup")}>Map them in Rooms & hardware</Button>}
      />
    </section>
  );
}
