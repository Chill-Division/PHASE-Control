import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Download, LibraryBig, Trash2, Upload, RefreshCw } from "lucide-react";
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
import { fullDate } from "@/lib/dates";
import type { GrowPlan } from "@/lib/operator-types";
import { errorText } from "@/lib/utils";
import {
  exportRecipe,
  importRecipePlan,
  initializeDemoLibrary,
  libraryKey,
  MAX_PLAN_BYTES,
  MAX_RECIPES,
  planFileName,
  prepareRecipeDraft,
  readLibrary,
  removeRecipe,
  saveRecipe,
  type LibrarySnapshot,
  type Recipe,
  type RecipeCatalog,
} from "@/lib/recipe-library";
import "./recipe-library.css";

/** The library is one dialog: the list, then what is being saved, looked at or removed. */
type LibraryDialog =
  | { kind: "list" }
  | { kind: "save"; plan: GrowPlan; imported: boolean }
  | { kind: "preview" | "remove"; recipe: Recipe };
export interface RecipeLibraryProps {
  roomId: string;
  roomName: string;
  demo: boolean;
  plan: GrowPlan;
  catalog: RecipeCatalog;
  activeZoneIds: number[];
  canLoad: boolean;
  dirty: boolean;
  onLoad: (plan: GrowPlan) => void;
  onDirtyChange?: (dirty: boolean) => void;
}
function download(text: string, name: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function RecipeLibrary({
  roomId,
  roomName,
  demo,
  plan,
  catalog,
  activeZoneIds,
  canLoad,
  dirty,
  onLoad,
  onDirtyChange,
}: RecipeLibraryProps) {
  const scope = { roomId, demo };
  const key = libraryKey(scope);
  const [library, setLibrary] = useState<LibrarySnapshot | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [dialog, setDialog] = useState<LibraryDialog | null>(null);
  const [name, setName] = useState("");
  const [notes, setNotes] = useState("");
  const [source, setSource] = useState("");
  const [replace, setReplace] = useState(false);
  const [reading, setReading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const scopeRef = useRef(key);
  scopeRef.current = key;
  const readGeneration = useRef(0);
  useLayoutEffect(() => {
    onDirtyChange?.(dialog?.kind === "save");
    return () => onDirtyChange?.(false);
  }, [dialog?.kind, onDirtyChange]);
  function reload() {
    try {
      setLibrary(
        demo
          ? initializeDemoLibrary(window.localStorage, scope, plan)
          : readLibrary(window.localStorage, scope),
      );
      setError("");
    } catch (e) {
      setError(`Strategy library storage is unavailable. ${errorText(e)}`);
      setLibrary(null);
    }
  }
  useEffect(() => {
    setDialog(null);
    setLibrary(null);
    setNotice("");
    setReading(false);
    reload();
    const changed = (event: StorageEvent) => {
      if (event.key === key || event.key === null)
        setError(
          "The strategy library changed in another tab. Reload it before saving or removing strategies.",
        );
    };
    window.addEventListener("storage", changed);
    return () => {
      readGeneration.current++;
      window.removeEventListener("storage", changed);
    };
  }, [key]);
  const available = library?.key === key ? library : null;
  const storageError = available?.error;
  const blocked = !available || !!storageError;
  function openSave(candidate: GrowPlan, imported = false) {
    setName("");
    setNotes("");
    setSource("");
    setError("");
    setNotice("");
    setDialog({ kind: "save", plan: structuredClone(candidate), imported });
  }
  async function importFile(file?: File) {
    if (!file) return;
    const generation = ++readGeneration.current,
      startedKey = key;
    setError("");
    setReading(true);
    try {
      if (file.size > MAX_PLAN_BYTES)
        throw new Error("Strategy file is too large (maximum 500 KB).");
      const candidate = importRecipePlan(await file.text());
      if (generation !== readGeneration.current || scopeRef.current !== startedKey) return;
      openSave(candidate, true);
    } catch (e) {
      if (generation === readGeneration.current && scopeRef.current === startedKey)
        setError(errorText(e));
    } finally {
      if (generation === readGeneration.current && scopeRef.current === startedKey)
        setReading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }
  let candidate: GrowPlan | null = null,
    validation = "";
  if (dialog?.kind === "preview" || dialog?.kind === "save") {
    try {
      candidate = prepareRecipeDraft(
        dialog.kind === "save" ? dialog.plan : dialog.recipe.plan,
        plan,
        catalog,
        activeZoneIds,
      );
    } catch (e) {
      validation = errorText(e);
    }
  }
  function persistRecipe() {
    if (!available || dialog?.kind !== "save" || !candidate || validation) return;
    try {
      // Keep original recipe dates as metadata. Only load adapts dates to the current grow.
      setLibrary(
        saveRecipe(window.localStorage, available, {
          name,
          notes,
          sourceUrl: source,
          plan: dialog.plan,
        }),
      );
      setDialog({ kind: "list" });
      setError("");
      setNotice("Saved in this browser. Nothing in Home Assistant changed.");
    } catch (e) {
      setError(errorText(e));
    }
  }
  function loadRecipe() {
    if (dialog?.kind !== "preview" || !canLoad || !candidate || validation || (dirty && !replace))
      return;
    try {
      const prepared = prepareRecipeDraft(dialog.recipe.plan, plan, catalog, activeZoneIds);
      onLoad(prepared);
      setDialog(null);
      setError("");
      setNotice("");
    } catch (e) {
      setError(errorText(e));
    }
  }
  function deleteRecipe() {
    if (!available || dialog?.kind !== "remove") return;
    try {
      setLibrary(removeRecipe(window.localStorage, available, dialog.recipe.id));
      setDialog({ kind: "list" });
      setError("");
      setNotice(`Removed “${dialog.recipe.name}”.`);
    } catch (e) {
      setError(errorText(e));
    }
  }
  const message = error || storageError;
  const count = available?.recipes.length ?? 0;
  const zonesIn = (saved: GrowPlan) =>
    `${saved.zones.length} ${saved.zones.length === 1 ? "zone" : "zones"}`;
  const facts = (saved: GrowPlan) =>
    `${zonesIn(saved)}, ${saved.profiles.length} endpoint ${
      saved.profiles.length === 1 ? "profile" : "profiles"
    }`;
  const kind = dialog?.kind;
  const back = () => {
    setDialog({ kind: "list" });
    setError("");
  };
  return (
    <>
      <Button
        variant="outline"
        size="sm"
        onClick={() => {
          setNotice("");
          setDialog({ kind: "list" });
        }}
      >
        <LibraryBig aria-hidden="true" /> Library
      </Button>
      <input
        className="sr-only"
        type="file"
        accept="application/json,.json"
        aria-label="Import strategy file"
        tabIndex={-1}
        ref={fileRef}
        onChange={(event) => void importFile(event.target.files?.[0])}
      />
      <Dialog
        open={!!dialog}
        onOpenChange={(open) => {
          if (!open) {
            setDialog(null);
            setError("");
          }
        }}
      >
        <DialogContent className="recipe-dialog" data-recipe-library={kind}>
          <DialogHeader>
            <DialogTitle>
              {kind === "save"
                ? "Save strategy"
                : kind === "remove"
                  ? "Remove this strategy?"
                  : dialog?.kind === "preview"
                    ? dialog.recipe.name
                    : "Strategy library"}
            </DialogTitle>
            <DialogDescription>
              {kind === "remove"
                ? "Only the copy in this browser goes. The schedule on show and Home Assistant stay as they are."
                : kind === "save"
                  ? "Name it, and it’s kept in this browser for this room."
                  : kind === "preview"
                    ? "Loading it changes your draft here, and nothing in the room. Each zone keeps its own start date."
                    : `Strategies you’ve saved for ${roomName}, kept in this browser only. Export the ones you’d miss.${
                        demo ? " The demo’s two are examples, not growing advice." : ""
                      }`}
            </DialogDescription>
          </DialogHeader>
          {kind === "list" && (
            <>
              <div className="btn-row">
                <Button size="sm" onClick={() => openSave(plan)} disabled={blocked || reading}>
                  Save this schedule
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => fileRef.current?.click()}
                  disabled={blocked || reading}
                >
                  <Upload aria-hidden="true" />
                  {reading ? "Reading file…" : "Import a file"}
                </Button>
                {(message || blocked) && (
                  <Button variant="outline" size="sm" onClick={reload}>
                    <RefreshCw aria-hidden="true" /> Reload library
                  </Button>
                )}
                {available?.raw && storageError && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => download(available.raw!, "recipe-library-recovery.json")}
                  >
                    Download stored data
                  </Button>
                )}
              </div>
              {!blocked && !count && (
                <p className="recipe-empty">
                  Nothing saved yet. Save the schedule you have, or import a file.
                </p>
              )}
              {count > 0 && (
                <ul className="recipe-list">
                  {available!.recipes.map((recipe) => (
                    <li key={recipe.id}>
                      <div>
                        <strong>{recipe.name}</strong>
                        <span>
                          {zonesIn(recipe.plan)}, saved {fullDate(recipe.createdAt)}
                        </span>
                      </div>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setDialog({ kind: "preview", recipe });
                          setReplace(false);
                          setError("");
                        }}
                      >
                        Open<span className="sr-only"> {recipe.name}</span>
                      </Button>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        onClick={() =>
                          download(exportRecipe(recipe, roomName), planFileName(recipe.name))
                        }
                        aria-label={`Export strategy ${recipe.name}`}
                      >
                        <Download aria-hidden="true" />
                      </Button>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        disabled={blocked}
                        onClick={() => {
                          setDialog({ kind: "remove", recipe });
                          setError("");
                        }}
                        aria-label={`Remove strategy ${recipe.name}`}
                      >
                        <Trash2 aria-hidden="true" />
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
              <p className="source">Up to {MAX_RECIPES} for each room.</p>
            </>
          )}
          {dialog?.kind === "save" && (
            <div className="recipe-form">
              <div>
                <Label htmlFor="recipe-name">Strategy name</Label>
                <Input
                  id="recipe-name"
                  value={name}
                  maxLength={80}
                  onChange={(event) => setName(event.target.value)}
                  autoFocus
                />
              </div>
              <div>
                <Label htmlFor="recipe-notes">Notes (optional)</Label>
                <textarea
                  id="recipe-notes"
                  value={notes}
                  maxLength={1000}
                  onChange={(event) => setNotes(event.target.value)}
                  rows={3}
                />
              </div>
              <div>
                <Label htmlFor="recipe-source">Web address (optional)</Label>
                <Input
                  id="recipe-source"
                  type="url"
                  value={source}
                  maxLength={500}
                  onChange={(event) => setSource(event.target.value)}
                  placeholder="https://…"
                />
              </div>
              <p className="source">
                {facts(dialog.plan)}, {dialog.imported ? "from the file" : "as they stand here"}.
              </p>
            </div>
          )}
          {dialog?.kind === "preview" && (
            <div className="recipe-inspection">
              {dialog.recipe.notes && <p className="recipe-notes">{dialog.recipe.notes}</p>}
              {dialog.recipe.sourceUrl && (
                <a
                  className="link-button"
                  href={dialog.recipe.sourceUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Where it came from
                </a>
              )}
              <ul className="rows recipe-zones" aria-label="Strategy zone schedules">
                {dialog.recipe.plan.zones.map((zone) => {
                  const kept = plan.zones.find((current) => current.zone_id === zone.zone_id);
                  return (
                    <li key={zone.zone_id}>
                      <strong>Zone {zone.zone_id}</strong>
                      <span>
                        {zone.schedule
                          .map((item) => `days ${item.start_day}-${item.end_day} at ${item.bias}%`)
                          .join(", ")
                          .replace(/^d/, "D") || "Nothing scheduled"}
                        <small>
                          {kept
                            ? `Starts ${kept.start_date ? fullDate(`${kept.start_date}T12:00:00`) : "with no date yet"}`
                            : "Not in this room"}
                        </small>
                      </span>
                    </li>
                  );
                })}
              </ul>
              <details>
                <summary>Every value in it</summary>
                <pre tabIndex={0} role="region" aria-label="Saved strategy JSON">
                  {JSON.stringify(dialog.recipe.plan, null, 2)}
                </pre>
              </details>
              {!canLoad && (
                <p className="callout" data-tone="info">
                  Disarm the schedule before loading this one. It can still be exported.
                </p>
              )}
              {dirty && (
                <label className="recipe-replace">
                  <input
                    type="checkbox"
                    checked={replace}
                    onChange={(event) => setReplace(event.target.checked)}
                  />
                  Replace my unsaved changes
                </label>
              )}
            </div>
          )}
          {dialog?.kind === "remove" && (
            <p>
              <strong>{dialog.recipe.name}</strong> will be gone. Export it first if you want a
              copy.
            </p>
          )}
          {notice && kind === "list" && (
            <p className="success-text" role="status">
              {notice}
            </p>
          )}
          {validation && kind !== "remove" && (
            <p className="callout" data-tone="critical" role="alert">
              {validation}
            </p>
          )}
          {message && (
            <p className="callout" data-tone="critical" role="alert">
              {message}
            </p>
          )}
          {kind !== "list" && (
            <DialogFooter>
              <Button variant="outline" onClick={back}>
                {kind === "preview" ? "Back" : "Cancel"}
              </Button>
              {kind === "save" && (
                <Button onClick={persistRecipe} disabled={blocked || !name.trim() || !!validation}>
                  Save to library
                </Button>
              )}
              {kind === "preview" && (
                <Button
                  onClick={loadRecipe}
                  disabled={!canLoad || !candidate || !!validation || (dirty && !replace)}
                >
                  Load into the schedule
                </Button>
              )}
              {kind === "remove" && (
                <Button variant="destructive" onClick={deleteRecipe} disabled={blocked}>
                  Remove strategy
                </Button>
              )}
            </DialogFooter>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
