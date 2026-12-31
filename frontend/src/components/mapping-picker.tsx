import { useId, useState } from "react";
import { Check, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import type { SetupCandidate } from "@/lib/operator-types";
import { stateText } from "@/lib/units";
import "./mapping-picker.css";

/** Which entity in Home Assistant a part of the room is: what is chosen, opening the list to choose
 * from, each with its reading now. */
export function MappingPicker({
  label,
  name = label,
  values,
  candidates,
  multiple = false,
  onChange,
  disabled = false,
  hint,
  choosing,
}: {
  /** What it maps, in full: "Zone 1 valve". */
  label: string;
  /** What it is called where it stands, among the zone's own: "Valve". */
  name?: string;
  values: string[];
  candidates: SetupCandidate[];
  multiple?: boolean;
  onChange: (values: string[]) => void;
  disabled?: boolean;
  /** Which kind of reading to map, where that matters, in a line under it. */
  hint?: string;
  /** The same in full, where the entity is chosen. */
  choosing?: string;
}) {
  const [open, setOpen] = useState(false),
    [search, setSearch] = useState("");
  const id = useId();
  const filtered = candidates.filter((c) =>
    (c.name + " " + c.entity_id + " " + c.unit).toLowerCase().includes(search.toLowerCase()),
  );
  const selected = values.filter(Boolean);
  // A mapped entity Home Assistant reports no state for is mapped, but not usable.
  const silent = selected.filter((entity) =>
    ["unavailable", "unknown"].includes(
      candidates.find((c) => c.entity_id === entity)?.state.toLowerCase() ?? "",
    ),
  ).length;
  const names = selected.map((entity) => {
    const found = candidates.find((c) => c.entity_id === entity)?.name;
    return found && found !== entity ? found : entity;
  });
  return (
    <div className="field mapping-picker">
      <span className="setting-name">
        <span className="mapping-label">{name}</span>
        {silent > 0 && (
          <span className="pill" data-tone="warn">
            {selected.length === 1 ? "Unavailable" : `${silent} of ${selected.length} unavailable`}
          </span>
        )}
      </span>
      <button
        type="button"
        className="mapping-button"
        aria-label={"Map " + label}
        aria-describedby={`${id}-hint`}
        data-empty={!selected.length || undefined}
        disabled={disabled}
        onClick={() => {
          setSearch("");
          setOpen(true);
        }}
      >
        <span>{names.length ? names.join(", ") : multiple ? "Choose probes" : "Choose one"}</span>
        <Search aria-hidden="true" />
      </button>
      <small id={`${id}-hint`}>
        {names.some((shown, index) => shown !== selected[index]) && (
          <code>{selected.join(", ")}</code>
        )}
        {hint}
      </small>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="mapping-dialog">
          <DialogHeader>
            <DialogTitle>Map {label}</DialogTitle>
            <DialogDescription>
              {choosing && `${choosing} `}
              {multiple
                ? "Pick one probe or more. Their readings are combined."
                : "Pick it from what’s already in Home Assistant."}
            </DialogDescription>
          </DialogHeader>
          <Input
            autoFocus
            placeholder="Search by name or entity ID"
            aria-label={"Search " + label + " entities"}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <div className="mapping-results" role="group" aria-label={label + " candidates"}>
            {filtered.slice(0, 200).map((c) => (
              <button
                type="button"
                key={c.entity_id}
                className="mapping-result"
                aria-pressed={selected.includes(c.entity_id)}
                onClick={() => {
                  const next = multiple
                    ? selected.includes(c.entity_id)
                      ? selected.filter((entity) => entity !== c.entity_id)
                      : [...selected, c.entity_id]
                    : [c.entity_id];
                  onChange(next);
                  if (!multiple) setOpen(false);
                }}
              >
                <span className="mapping-check" aria-hidden="true">
                  {selected.includes(c.entity_id) && <Check />}
                </span>
                <span>
                  <strong>{c.name}</strong>
                  <code>{c.entity_id}</code>
                </span>
                <span className="mapping-reading">
                  {stateText(c.state)}
                  <small>{c.unit || c.domain}</small>
                </span>
              </button>
            ))}
            {!filtered.length && (
              <p className="mapping-none">
                Nothing matches. Try fewer letters, or check the device in Home Assistant.
              </p>
            )}
          </div>
          {filtered.length > 200 && (
            <p className="source">Showing the first 200. Search to narrow them down.</p>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => onChange([])}>
              Clear it
            </Button>
            <Button onClick={() => setOpen(false)}>Done</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
