import { HelpTip } from "@/components/help-tip";
import { SetupGroup } from "@/components/setup-group";
import { RelearnLeakCheck } from "@/components/relearn-leak-check";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { number, type Page } from "@/components/dashboard";
import {
  duration,
  flowOf,
  LEAK_SETTINGS,
  MAX_DOSE_S,
  SETTINGS,
  type FeedDraft,
  type FeedPlan,
  type FeedRecipe,
  type FeedSettings,
} from "@/lib/feed";
import type { BatchStatus } from "@/lib/feed-status";
import { doserWords, fillWords, leakWords, levelWords } from "@/lib/feed-words";
import type { Controller } from "@/lib/types";
import "./feed-setup.css";

/** What each setting is, and what more there is to know about it. */
const HINTS: Record<keyof FeedSettings, [string, string?]> = {
  fill_s: [
    "How long the fresh water runs for a refill.",
    "Half-way through, the pump and recirculation start, and the doses go in while it fills. If the level is set up, it must read at least 5 points higher by then, or the refill stops there. So a fill that adds under about 10% of the reservoir always stops.",
  ],
  batch_l: [
    "The litres that fill adds. The doses are worked out for these.",
    "What’s left in the reservoir is already mixed, so only the new water is dosed.",
  ],
  full_mm: [
    "From the sensor to the water when it’s full.",
    "With the distance when empty, it makes the level a percentage.",
  ],
  empty_mm: [
    "From the sensor to the water when it’s empty.",
    "0 means no level, so no automatic refills and no minimum.",
  ],
  min_pct: [
    "A shot that would take it under this waits for a refill. 0 turns it off.",
    "With automatic refills on, that refill comes by itself. Until the leak check or a refill has learned how far this room’s shots lower the level, a shot waits only once the level reads under this, so one shot can take it lower.",
  ],
  remind_pct: [
    "A notification to refill it by hand at this level, and again each day it stays there. 0 turns it off.",
    "It comes only while automatic refills are off, or in a room that can’t refill itself.",
  ],
  pause_s: ["The gap before the first doser and between each, so one mixes in before the next."],
  mix_s: [
    "The least it mixes for after the last dose.",
    "Normally the fill is still going then, and the pump and recirculation run until it ends.",
  ],
  leak_factor: [
    "A shot is leaky when it takes this many times more from the reservoir than usual. 0 turns the check off.",
    "Off, no shot teaches how far this room’s shots lower the level, and the reservoir’s minimum learns it only from a refill.",
  ],
  leak_min_l: [
    "And at least this many litres more than usual.",
    "Also 2% of the reservoir, so a small shot on a level that wobbles is never a leak. A shot that took almost nothing must fall this far short of the usual before it says so (CS-710).",
  ],
};

/** How far this room's shots usually take its reservoir down, as the leak check has learned it: in
 * litres for each litre of shots once a refill has shown what 1% holds, else in points of the level. */
function usualDrawWords(draft: FeedDraft, status: BatchStatus | null, plan: FeedPlan): string {
  if (draft.leak_factor === 0) return "Off. No shot is judged.";
  if (!(plan.full_mm > 0 && plan.full_mm < plan.empty_mm))
    return "It needs the reservoir’s level. Set its distances when full and when empty first.";
  const usual = status?.usualDraw ?? null;
  if (usual === null)
    return "Learning. It judges shots once it has seen three of this room’s go out with the level reading.";
  const perPct = status?.litresPerPct ?? null;
  return perPct
    ? `Learned. This room’s shots usually take about ${number(usual * perPct, 2)} L from the reservoir for each litre they give.`
    : `Learned. This room’s shots usually take its level down about ${number(usual, 2)}% for each litre they give.`;
}

/** What stays as it is for months: how a refill fills, where the level reads full and empty, how fast
 * each doser pumps, and the leak check. */
export function FeedSetup({
  controller,
  draft,
  saved,
  plan,
  status,
  level,
  reminds,
  sensor,
  mapped,
  entities,
  stage,
  errors,
  listId,
  onChange,
  navigate,
}: {
  controller: Controller;
  draft: FeedDraft;
  /** The settings as Home Assistant has them. */
  saved: FeedDraft;
  plan: FeedPlan;
  status: BatchStatus | null;
  /** The level sensor's reading now, mm. */
  level: number | null;
  /** A reminder to refill it by hand can come: automatic refills don't keep it up. */
  reminds: boolean;
  /** The room has a level sensor, which the leak check needs. */
  sensor: boolean;
  mapped: number[];
  /** The dosers' switches, by number. */
  entities: Record<string, string>;
  /** The recipe in use, for what each doser pumps. */
  stage: FeedRecipe | undefined;
  errors: string[];
  listId: string;
  onChange: (next: FeedDraft) => void;
  navigate: (page: Page) => void;
}) {
  const changed = (keys: readonly (keyof FeedDraft)[]) =>
    keys.some((key) => JSON.stringify(draft[key]) !== JSON.stringify(saved[key]));
  const wrong = (keys: readonly (keyof FeedSettings)[]) =>
    keys.some((key) => errors.some((error) => error.startsWith(SETTINGS[key][0])));
  const field = (key: keyof FeedSettings) => {
    const [label, unit, low, high, wholeNumber] = SETTINGS[key];
    const value = draft[key];
    const [says, more] = HINTS[key];
    return (
      <div key={key} className="field">
        <span className="setting-name">
          <Label htmlFor={`${listId}-${key}`}>{label}</Label>
          {more && (
            <HelpTip about={label}>
              <p>{says}</p>
              <p>{more}</p>
              <p className="setting-help-limits">
                {low} to {high}
                {unit === "×" ? " times" : ` ${unit}`}
              </p>
            </HelpTip>
          )}
        </span>
        <div className="unit-input">
          <Input
            id={`${listId}-${key}`}
            type="number"
            inputMode="decimal"
            min={low}
            max={high}
            step={wholeNumber ? 1 : 0.1}
            value={Number.isFinite(value) ? String(value) : ""}
            onChange={(event) =>
              onChange({
                ...draft,
                [key]: event.target.value === "" ? NaN : Number(event.target.value),
              })
            }
          />
          <span>{unit}</span>
        </div>
        <small>
          {unit === "s" && Number.isFinite(value) && value >= 60 ? `${duration(value)}. ` : ""}
          {says}
        </small>
        {key === "remind_pct" && value > 0 && value <= draft.min_pct && (
          <small className="field-warning" data-remind-note>
            At or under the {number(draft.min_pct, 0)}% minimum, where watering waits for a refill.
            Set it higher to be reminded first.
          </small>
        )}
        {(key === "empty_mm" || key === "full_mm") && level !== null && (
          <button
            type="button"
            className="text-link"
            onClick={() => onChange({ ...draft, [key]: Math.round(level) })}
          >
            Use the reading now, {number(level, 0)} mm
          </button>
        )}
      </div>
    );
  };
  const FILL = ["fill_s", "batch_l", "pause_s", "mix_s"] as const,
    LEVEL = ["full_mm", "empty_mm", "min_pct", "remind_pct"] as const;
  const levelSet = draft.full_mm > 0 && draft.full_mm < draft.empty_mm;
  const flows = mapped.map((doser) => flowOf(draft, doser));
  return (
    <section className="sec" aria-labelledby={`${listId}-setup`} data-feed-setup>
      <div className="sec-head">
        <h2 id={`${listId}-setup`}>How it’s set up</h2>
        <p>Set once, then left alone. Open one to change it.</p>
      </div>
      <div className="card flush">
        <SetupGroup
          id="Fill"
          name="Fill"
          says={fillWords(draft)}
          open={changed(FILL) || wrong(FILL)}
          pill={changed(FILL) && <span className="pill">Changed</span>}
        >
          <div className="fields">{FILL.map(field)}</div>
        </SetupGroup>
        {sensor && (
          <SetupGroup
            id="Level"
            name="Level"
            says={levelWords(draft)}
            open={changed(LEVEL) || wrong(LEVEL) || !levelSet}
            pill={changed(LEVEL) && <span className="pill">Changed</span>}
          >
            <div className="fields">
              {LEVEL.filter((key) => key !== "remind_pct" || reminds).map(field)}
            </div>
          </SetupGroup>
        )}
        <SetupGroup
          id="Dosers"
          name="Dosers"
          says={doserWords(flows)}
          open={changed(["dosers"]) || errors.some((error) => /^Doser \d+’?'?s flow/.test(error))}
          pill={changed(["dosers"]) && <span className="pill">Changed</span>}
        >
          {mapped.length ? (
            <>
              <p className="setup-lead">
                How many mL each pumps in a minute, as calibrated on the doser itself. The
                controller works out how long to run it for each dose, {MAX_DOSE_S / 60} minutes at
                most. Their order is each recipe’s own.
              </p>
              <div className="fields">
                {mapped.map((doser) => {
                  const label = stage?.doses[String(doser)]?.label;
                  const flow = flowOf(draft, doser);
                  return (
                    <div key={doser} className="field" data-doser={doser}>
                      <Label htmlFor={`${listId}-flow-${doser}`}>
                        Doser {doser}
                        {label ? `, ${label}` : ""}
                      </Label>
                      <div className="unit-input">
                        <Input
                          id={`${listId}-flow-${doser}`}
                          type="number"
                          inputMode="decimal"
                          min={1}
                          max={10000}
                          step={1}
                          title={entities[String(doser)]}
                          value={Number.isFinite(flow) ? String(flow) : ""}
                          onChange={(event) =>
                            onChange({
                              ...draft,
                              dosers: {
                                ...draft.dosers,
                                [String(doser)]: {
                                  flow_ml_min:
                                    event.target.value === "" ? NaN : Number(event.target.value),
                                },
                              },
                            })
                          }
                        />
                        <span>mL/min</span>
                      </div>
                      {!label && (
                        <small>{stage ? `Not in ${stage.name}` : "No recipe in use"}</small>
                      )}
                    </div>
                  );
                })}
              </div>
            </>
          ) : (
            <p>
              No doser is mapped.{" "}
              <button type="button" className="text-link" onClick={() => navigate("setup")}>
                Map them in Rooms & hardware
              </button>
            </p>
          )}
        </SetupGroup>
        {sensor && (
          <SetupGroup
            id="Leak check"
            name="Leak check"
            says={leakWords(draft)}
            open={
              changed([...LEAK_SETTINGS, "leak_hold"]) ||
              wrong(LEAK_SETTINGS) ||
              errors.some((error) => error.startsWith("The leak factor"))
            }
            pill={changed([...LEAK_SETTINGS, "leak_hold"]) && <span className="pill">Changed</span>}
          >
            <p className="setup-lead">
              After each shot, the controller compares how far it took the reservoir down with how
              far this room’s shots usually do. One that takes far more says so, as water may be
              escaping. One that takes almost nothing says so too, as its water most likely didn’t
              reach the plants.{" "}
              <HelpTip about="the leak check">
                <p>
                  Water escapes from a burst line, a loose fitting or a lateral off its clip. A shot
                  that takes almost nothing teaches the check nothing.
                </p>
                <p>
                  It learns from and judges only shots that give 2 L or more together, once the
                  level has settled, and never a reservoir whose level sensor another room also
                  reads.
                </p>
              </HelpTip>
            </p>
            <div className="fields">{LEAK_SETTINGS.map(field)}</div>
            <label className="setup-check">
              <input
                type="checkbox"
                checked={draft.leak_hold}
                onChange={(event) => onChange({ ...draft, leak_hold: event.target.checked })}
              />
              <span>
                Hold watering at the second leaky shot in a row
                <small>
                  Rescue and watchdog shots still run. Switching the room’s watering off for a
                  minute ends the hold. Unticked, the check only warns.
                </small>
              </span>
            </label>
            <p className="setup-learned" data-usual-draw>
              {usualDrawWords(draft, status, plan)}
            </p>
            {draft.leak_factor !== 0 && (
              <RelearnLeakCheck
                controller={controller}
                usualDraw={status?.usualDraw ?? null}
                litresPerPct={status?.litresPerPct ?? null}
                held={!!status?.leakHold}
              />
            )}
          </SetupGroup>
        )}
      </div>
    </section>
  );
}
