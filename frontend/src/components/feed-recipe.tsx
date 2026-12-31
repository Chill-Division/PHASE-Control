import { useId, useRef, useState, type PointerEvent } from "react";
import { ArrowDown, ArrowUp, Download, GripVertical, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { number } from "@/components/dashboard";
import { HelpTip } from "@/components/help-tip";
import {
  doseOf,
  duration,
  FEED_EC,
  moveTo,
  partMl,
  perLitre,
  type FeedDraft,
  type FeedRecipe,
} from "@/lib/feed";
import { exportName, exportRecipe } from "@/lib/feed-library";
import "./feed-recipe.css";

/** `text` downloaded as the file `name`. */
function download(text: string, name: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** A number box that shows `value` rounded to `digits` while it is not being typed in, and what is
 * typed while it is. */
function RoundedInput({
  value,
  digits,
  onValue,
  ...props
}: Omit<React.ComponentProps<typeof Input>, "value" | "onChange"> & {
  value: number;
  digits: number;
  onValue: (value: number) => void;
}) {
  const [text, setText] = useState<string | null>(null);
  const shown = Number.isFinite(value) ? String(Number(value.toFixed(digits))) : "";
  return (
    <Input
      {...props}
      type="number"
      inputMode="decimal"
      value={text ?? shown}
      onFocus={() => setText(shown)}
      onBlur={() => setText(null)}
      onChange={(event) => {
        setText(event.target.value);
        onValue(event.target.value === "" ? NaN : Number(event.target.value));
      }}
    />
  );
}

/** One feed recipe: how strong a part is, and each doser's nutrient and parts in the order they go in. */
export function RecipeCard({
  draft,
  recipe,
  index,
  rows,
  mapped,
  inUse,
  onChange,
  onRemove,
  listId,
}: {
  draft: FeedDraft;
  recipe: FeedRecipe;
  index: number;
  /** Its dosers in its order, then any other it names. */
  rows: number[];
  mapped: number[];
  /** The next batch mixes it. */
  inUse: boolean;
  onChange: (recipe: FeedRecipe) => void;
  onRemove: () => void;
  listId: string;
}) {
  const id = useId();
  const body = useRef<HTMLUListElement>(null);
  const label = recipe.name || `feed recipe ${index + 1}`;
  const [dragging, setDragging] = useState<number | null>(null);
  const [said, setSaid] = useState("");
  const total = perLitre(recipe);
  const batch = rows.reduce((sum, n) => sum + doseOf(draft, recipe, n).ml, 0);
  const part = partMl(draft, recipe);
  const fill = draft.batch_l;
  const dose = (n: number) => recipe.doses[String(n)] ?? { label: "", parts: 0 };
  const setDose = (n: number, change: Partial<{ label: string; parts: number }>) =>
    onChange({ ...recipe, doses: { ...recipe.doses, [String(n)]: { ...dose(n), ...change } } });
  // The dosers that dose, in the order they do: each row's turn.
  const turns = rows.filter((n) => dose(n).parts > 0);
  // The help's example: the biggest dose, as parts × 1 part.
  const example = turns
    .filter((n) => dose(n).parts !== 1 && dose(n).label.trim())
    .sort((a, b) => dose(b).parts - dose(a).parts)[0];
  const place = (next: number[], moved: number) => {
    onChange({ ...recipe, order: next });
    setSaid(`Doser ${moved} moved to position ${next.indexOf(moved) + 1} of ${next.length}.`);
  };
  const move = (event: PointerEvent) => {
    if (dragging === null || !body.current) return;
    const items = [...body.current.querySelectorAll<HTMLElement>("[data-dose]")];
    const to = items.filter((row) => {
      if (Number(row.dataset.dose) === dragging) return false;
      const box = row.getBoundingClientRect();
      return event.clientY > box.top + box.height / 2;
    }).length;
    const next = moveTo(rows, rows.indexOf(dragging), to);
    if (next.join() !== rows.join()) place(next, dragging);
  };
  const drop = () => setDragging(null);
  return (
    <fieldset
      className="card flush feed-recipe"
      data-recipe={recipe.name || `recipe-${index + 1}`}
      data-in-use={inUse || undefined}
    >
      <legend className="sr-only">{recipe.name || `Feed recipe ${index + 1}`}</legend>
      <div className="feed-recipe-head">
        <div className="field">
          <span className="setting-name">
            <Label htmlFor={`${id}-name`}>Stage</Label>
            {inUse && <span className="badge">In use</span>}
          </span>
          <Input
            id={`${id}-name`}
            list={`${listId}-stages`}
            value={recipe.name}
            maxLength={40}
            placeholder="Vege, Flower, Fade…"
            onChange={(event) => onChange({ ...recipe, name: event.target.value })}
          />
        </div>
        <div className="field">
          <span className="setting-name">
            <Label htmlFor={`${id}-part`}>1 part</Label>
            <HelpTip about="a part">
              <p id={`${id}-part-help`}>
                {Number.isFinite(part) && fill > 0
                  ? `1 part is ${number(part, 0)} mL of nutrient in each ${number(fill, 1)} L fill, so a nutrient gets its parts × ${number(part, 0)} mL.${
                      example
                        ? ` ${dose(example).label.trim()} is ${number(dose(example).parts, 2)} × ${number(part, 0)} = ${number(doseOf(draft, recipe, example).ml, 0)} mL.`
                        : ""
                    }`
                  : "Set the fill litres on Reservoir to see what 1 part is."}
              </p>
              <p>Set it here, or as mL in each litre. Each sets the other.</p>
            </HelpTip>
          </span>
          <div className="unit-input">
            <RoundedInput
              id={`${id}-part`}
              min={0}
              step={1}
              value={part}
              digits={1}
              disabled={!(fill > 0)}
              onValue={(ml) => onChange({ ...recipe, strength: ml / fill })}
            />
            <span>mL</span>
          </div>
        </div>
        <div className="field">
          <Label htmlFor={`${id}-strength`}>In each litre</Label>
          <div className="unit-input">
            <RoundedInput
              id={`${id}-strength`}
              min={0}
              max={20}
              step={0.001}
              value={recipe.strength}
              digits={4}
              onValue={(strength) => onChange({ ...recipe, strength })}
            />
            <span>mL a part</span>
          </div>
        </div>
        <div className="field">
          <span className="setting-name">
            <Label htmlFor={`${id}-ec`}>Feed EC</Label>
            <HelpTip about="feed EC">
              <p>What it mixes to, measured once it’s mixed.</p>
              <p>
                The controller flushes or dilutes only a substrate saltier than its feed. Without
                this it counts the feed as 3.0 mS/cm.
              </p>
            </HelpTip>
          </span>
          <div className="unit-input">
            <RoundedInput
              id={`${id}-ec`}
              min={FEED_EC[0]}
              max={FEED_EC[1]}
              step={0.1}
              value={recipe.ec ?? NaN}
              digits={2}
              placeholder="-"
              onValue={(ec) => onChange({ ...recipe, ec: Number.isNaN(ec) ? null : ec })}
            />
            <span>mS/cm</span>
          </div>
        </div>
      </div>
      {/* The list, not the handle, holds the pointer while a row is dragged: reordering moves the
          dragged row in the page, which would let go of a pointer its handle held. */}
      <ul
        className="rows feed-doses"
        ref={body}
        aria-label={`${recipe.name || "Recipe"} doses, in the order they go in`}
        onPointerMove={move}
        onPointerUp={drop}
        onPointerCancel={drop}
        onLostPointerCapture={drop}
      >
        {rows.map((n, at) => {
          const amount = doseOf(draft, recipe, n);
          const turn = turns.indexOf(n);
          return (
            <li key={n} data-dose={n} data-dragging={dragging === n ? "" : undefined}>
              <span className="feed-dose-order">
                <span
                  className="feed-grip"
                  aria-hidden="true"
                  title="Drag to reorder"
                  onPointerDown={(event) => {
                    if (event.button !== 0 || !body.current) return;
                    event.preventDefault();
                    body.current.setPointerCapture(event.pointerId);
                    setDragging(n);
                  }}
                >
                  <GripVertical size={18} />
                </span>
                <span
                  className="feed-turn"
                  data-unused={turn < 0 || undefined}
                  title={turn < 0 ? "Doses nothing" : "Its turn in this recipe"}
                >
                  {turn < 0 ? "-" : turn + 1}
                </span>
                <span>
                  Doser {n}
                  {!mapped.includes(n) && (
                    <span className="pill" data-tone="warn">
                      No switch
                    </span>
                  )}
                </span>
              </span>
              <Input
                aria-label={`Doser ${n} nutrient`}
                list={`${listId}-nutrients`}
                value={dose(n).label}
                maxLength={40}
                placeholder="Nothing"
                onChange={(event) => setDose(n, { label: event.target.value })}
              />
              <div className="unit-input">
                <Input
                  aria-label={`Doser ${n} parts`}
                  type="number"
                  inputMode="decimal"
                  min={0}
                  max={100}
                  step={0.1}
                  value={Number.isFinite(dose(n).parts) ? String(dose(n).parts) : ""}
                  onChange={(event) =>
                    setDose(n, {
                      parts: event.target.value === "" ? NaN : Number(event.target.value),
                    })
                  }
                />
                <span>parts</span>
              </div>
              <span className="feed-amount">
                {amount.ml > 0 ? (
                  <>
                    <strong>{number(amount.ml, 0)} mL</strong>
                    <small>{duration(amount.seconds)}</small>
                  </>
                ) : (
                  "-"
                )}
              </span>
              <span className="feed-move">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Move doser ${n} earlier`}
                  disabled={at === 0}
                  onClick={() => place(moveTo(rows, at, at - 1), n)}
                >
                  <ArrowUp aria-hidden="true" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Move doser ${n} later`}
                  disabled={at === rows.length - 1}
                  onClick={() => place(moveTo(rows, at, at + 1), n)}
                >
                  <ArrowDown aria-hidden="true" />
                </Button>
              </span>
            </li>
          );
        })}
      </ul>
      <div className="card-foot feed-recipe-foot">
        <p data-recipe-total>
          {Number.isFinite(total) ? number(total, 2) : "-"} mL in each litre, {number(batch, 0)} mL
          in a {number(fill, 1)} L batch.
        </p>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={`Export ${label}`}
          onClick={() => download(exportRecipe(recipe), exportName(recipe))}
        >
          <Download aria-hidden="true" /> Export
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={`Remove ${label}`}
          onClick={onRemove}
        >
          <Trash2 aria-hidden="true" /> Remove
        </Button>
      </div>
      <p className="sr-only" aria-live="polite">
        {said}
      </p>
    </fieldset>
  );
}
