import { useEffect, useId, useState } from "react";
import { FlaskConical, Pencil, Plus, Trash2, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Empty, number, type Page } from "@/components/dashboard";
import {
  batchesLeft,
  draftErrors,
  stockShare,
  stockTitle,
  stockTone,
  type StockDocument,
  type StockTank,
  type StockTankDraft,
} from "@/lib/stock";
import type { Controller } from "@/lib/types";
import { errorText } from "@/lib/utils";
import "./stock-tanks.css";

const when = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleString([], {
        day: "numeric",
        month: "short",
        hour: "numeric",
        minute: "2-digit",
      })
    : "never";
const blank = (): StockTankDraft => ({
  name: "",
  capacity_l: 20,
  level_l: 20,
  doser: null,
  low_l: 4,
});

/** A tank's row: what a batch takes, what is left with its low mark, how long that lasts, and saying it
 * has been topped up. */
function TankRow({
  tank,
  dose,
  busy,
  onRefill,
  onLevel,
}: {
  tank: StockTank;
  dose: number | undefined;
  busy: boolean;
  onRefill: () => void;
  onLevel: () => void;
}) {
  const tone = stockTone(tank);
  const left = batchesLeft(tank, dose);
  const share = stockShare(tank);
  const mark = tank.capacity_l > 0 ? Math.min(100, (tank.low_l / tank.capacity_l) * 100) : 0;
  return (
    <tr data-stock-tank={tank.id}>
      <th scope="row">
        {tank.name}
        <small>{tank.doser ? `Doser ${tank.doser}` : "On no doser"}</small>
      </th>
      <td data-label="Each batch">{dose ? `${number(dose, 0)} mL` : "-"}</td>
      <td data-label="Left in the tank">
        <span className="stock-left">
          <span
            className="stock-level"
            role="img"
            aria-label={`${number(share, 0)}% full, low mark at ${number(mark, 0)}%`}
            data-tone={tone}
          >
            <i style={{ width: `${share}%` }} />
            <b style={{ left: `${mark}%` }} title={`Low at ${number(tank.low_l, 2)} L`} />
          </span>
          <span>
            {number(tank.level_l, 1)} of {number(tank.capacity_l, 1)} L
          </span>
        </span>
      </td>
      <td data-label="Batches left" data-stock-status={tone}>
        {tone === "normal" ? (
          left === null ? (
            "-"
          ) : (
            `About ${left}`
          )
        ) : (
          <span className="pill" data-tone={tone === "over" ? "fault" : "warn"}>
            <TriangleAlert size={13} aria-hidden="true" />
            {left === null ? (tone === "over" ? "Low" : "Getting low") : `About ${left}`}
          </span>
        )}
      </td>
      <td>
        <span className="stock-actions">
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            title={`Last refilled ${when(tank.refilled_at)}`}
            onClick={onRefill}
          >
            Refilled<span className="sr-only">, {tank.name}</span>
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={onLevel}>
            Set level<span className="sr-only"> of {tank.name}</span>
          </Button>
        </span>
      </td>
    </tr>
  );
}

/** A level read off the tank, typed in. */
function LevelDialog({
  tank,
  busy,
  error,
  onSave,
  onClose,
}: {
  tank: StockTank;
  busy: boolean;
  error: string;
  onSave: (level: number) => void;
  onClose: () => void;
}) {
  const id = useId();
  const [level, setLevel] = useState(String(tank.level_l));
  const value = Number(level);
  const valid = level.trim() !== "" && value >= 0 && value <= tank.capacity_l;
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>How much {tank.name} is left?</DialogTitle>
          <DialogDescription>
            Read it off the tank. The batches from here on come off this.
          </DialogDescription>
        </DialogHeader>
        <form
          id={`${id}-form`}
          className="stock-level-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (valid) onSave(value);
          }}
        >
          <Label htmlFor={id}>Left in the tank</Label>
          <div className="unit-input">
            <Input
              id={id}
              type="number"
              inputMode="decimal"
              min={0}
              max={tank.capacity_l}
              step={0.1}
              value={level}
              onChange={(event) => setLevel(event.target.value)}
              aria-invalid={!valid}
              autoFocus
            />
            <span>of {number(tank.capacity_l, 1)} L</span>
          </div>
          {error && (
            <p className="field-error" role="alert">
              {error}
            </p>
          )}
        </form>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form={`${id}-form`} disabled={!valid || busy}>
            Save level
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Editor({
  initial,
  busy,
  max,
  dosers,
  error,
  onSave,
  onClose,
}: {
  initial: StockTankDraft[];
  busy: boolean;
  max: number;
  /** The room's Reservoir dosers (stock_get), each with its nutrient in the stage in use. */
  dosers: NonNullable<StockDocument["dosers"]>;
  error: string;
  onSave: (drafts: StockTankDraft[]) => void;
  onClose: () => void;
}) {
  const [drafts, setDrafts] = useState(initial);
  const errors = draftErrors(drafts, max);
  const listId = useId();
  const update = (index: number, change: Partial<StockTankDraft>) =>
    setDrafts(drafts.map((draft, i) => (i === index ? { ...draft, ...change } : draft)));
  const doserNumbers = Object.keys(dosers)
    .map(Number)
    .sort((a, b) => a - b);
  const numeric = (index: number, key: keyof StockTankDraft, label: string) => (
    <div>
      <Label htmlFor={`${listId}-${index}-${key}`}>{label}</Label>
      <div className="unit-input">
        <Input
          id={`${listId}-${index}-${key}`}
          type="number"
          inputMode="decimal"
          min={0}
          step={0.1}
          value={String(drafts[index][key] ?? "")}
          onChange={(event) =>
            update(index, { [key]: event.target.value === "" ? NaN : Number(event.target.value) })
          }
        />
        <span>L</span>
      </div>
    </div>
  );
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="stock-editor">
        <DialogHeader>
          <DialogTitle>Stock tanks</DialogTitle>
          <DialogDescription>
            {doserNumbers.length
              ? "Put each tank on the doser its bottle feeds, and each batch takes what that doser gave. With two tanks on one doser, a batch takes from the one named like the nutrient its recipe puts there."
              : "Map the room’s dosers in Settings → Rooms & hardware, then put each tank on the doser its bottle feeds. Each batch then takes what that doser gave."}
          </DialogDescription>
        </DialogHeader>
        <div className="stock-editor-rows">
          {drafts.map((draft, index) => (
            <fieldset key={draft.id ?? `new-${index}`}>
              <legend className="sr-only">{draft.name || `Tank ${index + 1}`}</legend>
              <div>
                <Label htmlFor={`${listId}-${index}-name`}>Name</Label>
                <Input
                  id={`${listId}-${index}-name`}
                  value={draft.name}
                  maxLength={40}
                  onChange={(event) => update(index, { name: event.target.value })}
                />
              </div>
              {!!doserNumbers.length && (
                <div>
                  <Label htmlFor={`${listId}-${index}-doser`}>Doser</Label>
                  <select
                    id={`${listId}-${index}-doser`}
                    value={draft.doser ? String(draft.doser) : ""}
                    onChange={(event) =>
                      update(index, {
                        doser: event.target.value ? Number(event.target.value) : null,
                      })
                    }
                  >
                    <option value="">None</option>
                    {doserNumbers.map((n) => (
                      <option key={n} value={String(n)}>
                        {n}
                        {dosers[String(n)]?.nutrient ? `, ${dosers[String(n)].nutrient}` : ""}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              {numeric(index, "capacity_l", "Holds")}
              {numeric(index, "level_l", "Has now")}
              {numeric(index, "low_l", "Low at")}
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={`Remove ${draft.name || `tank ${index + 1}`}`}
                onClick={() => setDrafts(drafts.filter((_, i) => i !== index))}
              >
                <Trash2 aria-hidden="true" />
              </Button>
            </fieldset>
          ))}
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="stock-editor-add"
          disabled={drafts.length >= max}
          onClick={() => setDrafts([...drafts, blank()])}
        >
          <Plus aria-hidden="true" /> Add a stock tank
        </Button>
        {(errors.length > 0 || error) && (
          <ul className="callout" data-tone="critical" role="alert">
            {[...errors, ...(error ? [error] : [])].map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={busy || !!errors.length} onClick={() => onSave(drafts)}>
            Save stock tanks
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The concentrates' tanks: how much of each is left and how many batches that makes, with the button
 * for topping one up. */
export function StockTanks({
  controller,
  navigate,
}: {
  controller: Controller;
  navigate: (page: Page) => void;
}) {
  const [doc, setDoc] = useState<StockDocument | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<StockTankDraft[] | null>(null);
  const [setting, setSetting] = useState<StockTank | null>(null);
  useEffect(() => {
    let current = true;
    setDoc(null);
    setError("");
    controller
      .operator<StockDocument>("stock_get")
      .then((result) => current && setDoc(result))
      .catch((err) => current && setError(errorText(err)));
    return () => {
      current = false;
    };
  }, [controller.roomId, controller.connection]);
  const act = async (action: "stock_save" | "stock_refill", data = {}) => {
    if (!doc) return false;
    setBusy(true);
    setError("");
    try {
      setDoc(
        await controller.operator<StockDocument>(action, {
          ...data,
          expected_revision: doc.revision,
        }),
      );
      return true;
    } catch (err) {
      setError(errorText(err));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const edit = () => {
    setError("");
    setEditing(
      doc?.tanks.length
        ? doc.tanks.map(({ refilled_at: _r, updated_at: _u, ...tank }) => tank)
        : [blank()],
    );
  };
  const dosers = Object.keys(doc?.dosers ?? {}).length > 0;
  const problem = doc?.error ?? (editing || setting ? "" : error);
  return (
    <section className="sec stock" aria-labelledby="stock-title">
      <div className="sec-head">
        <h2 id="stock-title">{doc ? stockTitle(doc.tanks, doc.doses) : "Stock tanks"}</h2>
        {!!doc?.tanks.length && (
          <Button
            variant="outline"
            size="sm"
            onClick={edit}
            disabled={busy || !!doc.error}
            aria-label="Edit stock tanks"
          >
            <Pencil aria-hidden="true" /> Edit tanks
          </Button>
        )}
        {!!doc?.tanks.length && (
          <p data-stock-source={dosers ? "dosers" : "none"}>
            {dosers ? (
              "Each batch takes what the recipe in use gives from the tank’s doser. Press Refilled once you’ve topped one up."
            ) : (
              <>
                No dosers are mapped, so no batch takes from these. Set each level by hand, or{" "}
                <button type="button" className="text-link" onClick={() => navigate("setup")}>
                  map the dosers
                </button>{" "}
                and put each tank on its own.
              </>
            )}
          </p>
        )}
      </div>
      {problem && (
        <p className="callout" data-tone="critical" role="alert">
          {problem}
        </p>
      )}
      {!doc && !error && (
        <div className="card">
          <p className="muted" role="status">
            Loading stock tanks…
          </p>
        </div>
      )}
      {doc && !doc.tanks.length && !doc.error && (
        <div className="card">
          <Empty
            title="Keep an eye on the concentrates too"
            detail="Add each bottle: what it holds, what’s in it, when to warn you and the doser it feeds. Each batch then takes its share off."
            action={
              <Button variant="outline" onClick={edit}>
                <FlaskConical aria-hidden="true" /> Add stock tanks
              </Button>
            }
          />
        </div>
      )}
      {doc && !!doc.tanks.length && (
        <div className="card flush">
          <div className="table-scroll">
            <table className="data-table stack-table stock-table">
              <thead>
                <tr>
                  <th scope="col">Nutrient</th>
                  <th scope="col">Each batch</th>
                  <th scope="col">Left in the tank</th>
                  <th scope="col">Batches left</th>
                  <th>
                    <span className="sr-only">Top it up</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {doc.tanks.map((tank) => (
                  <TankRow
                    key={tank.id}
                    tank={tank}
                    dose={doc.doses[tank.id]}
                    busy={busy}
                    onRefill={() => void act("stock_refill", { id: tank.id })}
                    onLevel={() => {
                      setError("");
                      setSetting(tank);
                    }}
                  />
                ))}
              </tbody>
            </table>
          </div>
          {!!doc.history.length && (
            <details className="card-foot stock-history">
              <summary>What the last batches took</summary>
              <div className="table-scroll" tabIndex={0} role="region" aria-label="Recent batches">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th scope="col">When</th>
                      <th scope="col">Counted from</th>
                      {doc.tanks.map((tank) => (
                        <th scope="col" key={tank.id}>
                          {tank.name}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {doc.history.slice(0, 10).map((batch) => (
                      <tr key={batch.at + batch.source}>
                        <td>{when(batch.at)}</td>
                        <td>
                          {batch.source === "fill"
                            ? "Tank fill"
                            : batch.source === "reservoir"
                              ? "Reservoir"
                              : "By hand"}
                        </td>
                        {doc.tanks.map((tank) => (
                          <td key={tank.id} className="numeric">
                            {batch.draw_ml[tank.id] === undefined
                              ? "-"
                              : `${number(batch.draw_ml[tank.id], 0)} mL`}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          )}
        </div>
      )}
      {setting && (
        <LevelDialog
          tank={setting}
          busy={busy}
          error={error}
          onClose={() => setSetting(null)}
          onSave={async (level) => {
            if (await act("stock_refill", { id: setting.id, level_l: level })) setSetting(null);
          }}
        />
      )}
      {editing && doc && (
        <Editor
          initial={editing}
          busy={busy}
          max={doc.max_tanks}
          dosers={doc.dosers ?? {}}
          error={error}
          onClose={() => setEditing(null)}
          onSave={async (drafts) => {
            if (await act("stock_save", { tanks: drafts })) setEditing(null);
          }}
        />
      )}
    </section>
  );
}
