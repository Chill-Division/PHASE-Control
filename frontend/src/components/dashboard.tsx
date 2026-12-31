import { useEffect, useState, type ReactNode } from "react";
import {
  Activity,
  Droplets,
  Ellipsis,
  Info,
  LoaderCircle,
  PanelRight,
  Pause,
  Play,
  SlidersHorizontal,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import "./zone-actions.css";
import type { Change, Controller, LogEvent, Zone } from "@/lib/types";
import type { ProbeChoice } from "@/lib/probes";
import { errorText, typeset } from "@/lib/utils";
import { oneValveRoom } from "@/lib/model";
import { PHASE_LONG } from "@/lib/phases";
import { plantAmount } from "@/lib/water-view";
import { Pill, type PillTone } from "./mini-visuals";
import "./zone-state.css";

export type Page =
  | "overview"
  | "zone"
  | "strategy"
  | "grow-plan"
  | "compare"
  | "insights"
  | "water"
  | "setup"
  | "activity"
  | "settings"
  | "cards"
  | "reservoir"
  | "recipes"
  | "help"
  | "more";
export const number = (value: number | null, digits = 1) =>
  value === null || !Number.isFinite(value)
    ? "Unavailable"
    : value.toLocaleString(undefined, { maximumFractionDigits: digits });
export const time = (value?: string | number | null) =>
  typeof value === "string" && /^\d{1,2}:\d{2}(:\d{2})?$/.test(value)
    ? value
    : !value || !Number.isFinite(new Date(value).getTime())
      ? "Not reported"
      : new Date(value).toLocaleTimeString([], {
          hour: "numeric",
          minute: "2-digit",
        });
export function Empty({
  title,
  detail,
  action,
}: {
  title: string;
  detail: string;
  action?: ReactNode;
}) {
  return (
    <div className="empty-state">
      <Info size={24} />
      <h3>{title}</h3>
      <p>{detail}</p>
      {action}
    </div>
  );
}
/** On is a green pill, paused an amber one, anything else grey. */
export function Status({ enabled, label }: { enabled?: boolean | null; label?: string }) {
  return (
    <Pill dot tone={enabled === true ? "on" : enabled === false ? "warn" : "unknown"}>
      {label || (enabled === true ? "Enabled" : enabled === false ? "Paused" : "Unavailable")}
    </Pill>
  );
}
/** Each kind of controller record, as the words and colour of its pill. */
const EVENT_TYPES: Record<LogEvent["type"], { label: string; tone: PillTone }> = {
  water: { label: "Water", tone: "water" },
  phase: { label: "Phase", tone: "phase" },
  warning: { label: "Warning", tone: "warn" },
  info: { label: "Info", tone: "neutral" },
};
export function EventType({ type }: { type: LogEvent["type"] }) {
  return (
    <Pill tone={EVENT_TYPES[type].tone} data-event-type={type}>
      {EVENT_TYPES[type].label}
    </Pill>
  );
}
/** Water for one plant: mL below a litre, litres from one up. */
export function PlantAmount({ ml }: { ml: number }) {
  const { value, unit } = plantAmount(ml);
  return (
    <>
      {value}
      <span className="unit"> {unit}</span>
    </>
  );
}

export interface ReviewItem {
  change: Change;
  label: string;
  before: string;
  after: string;
}
/** What a change will do, before it is made: each value now and after, what comes of it, and the button
 * that makes it, in its own words where it is one thing ("Pause it"). */
export function ReviewDialog({
  open,
  onOpenChange,
  controller,
  items,
  onApplied,
  title,
  action = "Save",
  note,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  controller: Controller;
  items: ReviewItem[];
  onApplied?: (applied: string[]) => void;
  title?: string;
  action?: string;
  note?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  // How many it tried to save: what was saved leaves `items` as the page takes it in.
  const [tried, setTried] = useState(0);
  useEffect(() => {
    if (open) setErrors([]);
  }, [open]);
  async function apply() {
    setBusy(true);
    setErrors([]);
    setTried(items.length);
    try {
      const result = await controller.write(items.map((item) => item.change));
      onApplied?.(result.applied);
      if (result.failed.length)
        setErrors(
          result.failed.map(
            (f) =>
              `${items.find((i) => i.change.entityId === f.entityId)?.label || f.entityId}: ${f.reason}`,
          ),
        );
      else onOpenChange(false);
    } catch (error) {
      setErrors([errorText(error)]);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!busy) onOpenChange(v);
      }}
    >
      <DialogContent className="review-dialog">
        <DialogHeader>
          <DialogTitle>
            {title ??
              `Save ${items.length === 1 ? "this change" : `these ${items.length} changes`}?`}
          </DialogTitle>
          <DialogDescription>
            {controller.demo ? "In the demo, for " : "For "}
            {controller.room.room.name} only.
          </DialogDescription>
        </DialogHeader>
        <div className="review-list">
          {items.map((item) => (
            <div className="review-row" key={item.change.entityId}>
              <strong>{item.label}</strong>
              <span>
                {item.before} <span aria-hidden="true">→</span> <b>{item.after}</b>
              </span>
            </div>
          ))}
        </div>
        {note && <p>{typeset(note)}</p>}
        {errors.length > 0 && (
          <div role="alert" className="callout" data-tone="critical">
            <strong>{errors.length < tried ? "Some weren’t saved." : "Not saved."}</strong>
            {errors.map((error) => (
              <p key={error}>{error}</p>
            ))}
            {errors.length < tried && <p>The rest were. Try these again.</p>}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            disabled={
              busy ||
              !items.length ||
              controller.connection === "offline" ||
              controller.connection === "connecting"
            }
            onClick={apply}
          >
            {busy && <LoaderCircle className="spin" aria-hidden="true" />}
            {busy ? "Saving and checking…" : action}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The zone's readings that its probes are combined into: metric, words, unit. */
export const PROBE_READINGS = [
  ["vwc", "Moisture", "%"],
  ["ec", "EC", " mS/cm"],
] as const;

/** "Lowest of 2 probes" under a reading combined from several probes. */
export function ProbeNote({ choice }: { choice: ProbeChoice | null }) {
  if (!choice || choice.readings.length < 2) return null;
  return (
    <small className="probe-note">
      {choice.method} of {choice.readings.length} probes:{" "}
      {choice.readings.map((reading) => number(reading.value, 2)).join(" · ")}
    </small>
  );
}

/** Review a new choice of how the zone's probes are read, with the reading before and after. */
export function ProbeReview({
  controller,
  zone,
  metric,
  option,
  onClose,
}: {
  controller: Controller;
  zone: Zone;
  metric: "vwc" | "ec";
  option: string;
  onClose: () => void;
}) {
  const [, label, unit] = PROBE_READINGS.find(([m]) => m === metric)!;
  // One valve for every zone: their readings are made one the way the first zone reads its probes,
  // so every zone reads them the same way.
  const shared = oneValveRoom(controller.states, controller.room.room);
  const value = (each: Zone, method: string) => {
    const reading = each.probes[metric]!.combined[method];
    return reading === null || reading === undefined
      ? method
      : `${method} (${number(reading, 2)}${unit})`;
  };
  return (
    <ReviewDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      controller={controller}
      title={`Read ${zone.name}\u2019s ${label.toLowerCase()} as ${option.toLowerCase()}?`}
      items={(shared ? controller.room.zones : [zone])
        .filter(
          (each) =>
            each.probes[metric]?.entityId &&
            (each === zone || each.probes[metric]!.method !== option),
        )
        .map((each) => ({
          change: { entityId: each.probes[metric]!.entityId!, value: option },
          label: `${each.name} ${label.toLowerCase()} from probes`,
          before: value(each, each.probes[metric]!.method),
          after: value(each, option),
        }))}
      note={
        (shared
          ? "One valve waters every zone, so every zone reads its probes this way, and the room’s reading is made one the same way. "
          : "") +
        (metric === "vwc"
          ? "The zone’s moisture changes at once, and the controller steers on it from its next check. A lower reading can bring the next shot sooner, a higher one later."
          : "The zone’s EC changes at once, and the controller steers on it from its next check.")
      }
    />
  );
}

/** Pausing or enabling a zone's scheduling, reviewed before it applies: from the zone's details
 * and from its actions menu. */
export function ZoneSchedulingReview({
  controller,
  zone,
  open,
  onOpenChange,
}: {
  controller: Controller;
  zone: Zone;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  // One valve for every zone: they pause and resume together.
  const shared = oneValveRoom(controller.states, controller.room.room);
  const target = !zone.enabled;
  return (
    <ReviewDialog
      open={open}
      onOpenChange={onOpenChange}
      controller={controller}
      title={
        shared
          ? target
            ? "Start every zone again?"
            : "Pause every zone?"
          : target
            ? `Start ${zone.name} again?`
            : `Pause ${zone.name}?`
      }
      action={`${target ? "Start" : "Pause"} ${shared ? "them" : "it"}`}
      items={(shared ? controller.room.zones : [zone])
        .filter((each) => each.enabledEntity && (each === zone || each.enabled !== target))
        .map((each) => ({
          change: { entityId: each.enabledEntity!, value: target },
          label: `${each.name} scheduling`,
          before: each.enabled ? "Enabled" : "Paused",
          after: target ? "Enabled" : "Paused",
        }))}
      note={
        (shared ? "One valve waters every zone, so they pause and resume together. " : "") +
        (zone.enabled
          ? "Paused, the zone gets no water, not even a rescue shot, and a shot already running in it stops within a few seconds."
          : "The controller waters the zone again from its next check.")
      }
    />
  );
}

/** Ending a zone's manual override, reviewed before it applies: from the zone's details. */
export function ZoneOverrideReview({
  controller,
  zone,
  open,
  onOpenChange,
}: {
  controller: Controller;
  zone: Zone;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  // One valve for every zone: a zone paused by hand holds them all, so all of them resume.
  const shared = oneValveRoom(controller.states, controller.room.room);
  return (
    <ReviewDialog
      open={open}
      onOpenChange={onOpenChange}
      controller={controller}
      title={shared ? "Resume every zone?" : `Resume ${zone.name}?`}
      action={shared ? "Resume them" : "Resume it"}
      items={(shared ? controller.room.zones : [zone])
        .filter((each) => each.overrideEntity && (each === zone || each.override === true))
        .map((each) => ({
          change: { entityId: each.overrideEntity!, value: false },
          label: `${each.name} paused by hand`,
          before: each.overrideUntil ? `Until ${time(each.overrideUntil)}` : "Until switched off",
          after: "Resumed",
        }))}
      note="Its manual override ends now, and the controller waters the zone by its targets again from its next check."
    />
  );
}

/** Moving a zone to another phase, reviewed before it applies: from the zone's details and from
 * its actions menu. Nothing for a zone without a phase setting. */
export function ZonePhaseReview({
  controller,
  zone,
  phase,
  onClose,
}: {
  controller: Controller;
  zone: Zone;
  phase: string | null;
  onClose: () => void;
}) {
  if (!zone.setPhaseEntity) return null;
  // One valve for every zone: a phase picked on any of them is the room's (the controller's own).
  const shared = oneValveRoom(controller.states, controller.room.room);
  return (
    <ReviewDialog
      open={phase !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      controller={controller}
      title={shared ? `Move every zone to ${phase}?` : `Move ${zone.name} to ${phase}?`}
      action={shared ? "Move them" : "Move it"}
      items={
        phase
          ? [
              {
                change: { entityId: zone.setPhaseEntity, value: phase },
                label: shared ? "Every zone’s phase" : `${zone.name} phase`,
                before: zone.phase,
                after: phase,
              },
            ]
          : []
      }
      note={
        (shared ? "One valve waters every zone, so they share one phase and move together. " : "") +
        `The controller moves ${shared ? "them" : "the zone"} at its next check, within a minute. ` +
        // The controller's move (_apply_phase_request) resets the day's shot count and the ramp for
        // P1, and the dryback's starting point and wait for P0. Today's water always stays.
        (phase === "P1"
          ? "Today’s water stays. Shots today starts again from 0, and the ramp from its first shot."
          : phase === "P0"
            ? "Today’s water and shots stay. P0 starts again, measuring its additional dryback from its highest reading since the move and its latest first shot from the move. Shots today starts again from 0 when the ramp begins."
            : "Today’s water and shots stay.")
      }
    />
  );
}

/** Every action for one zone, from the ⋯ at the end of its row on the Overview: move it to
 * another phase, pause or enable its scheduling, edit its strategy, or open its details. Each
 * change is reviewed before it applies, as in the details. */
export function ZoneActions({
  controller,
  zone,
  onOpen,
  navigate,
}: {
  controller: Controller;
  zone: Zone;
  onOpen: (zone: Zone) => void;
  navigate: (page: Page, zoneId?: number) => void;
}) {
  const [phaseChoice, setPhaseChoice] = useState<string | null>(null);
  const [scheduling, setScheduling] = useState(false);
  const connected = ["live", "demo"].includes(controller.connection);
  return (
    <>
      {/* Not modal: the page stays readable around it, and a click elsewhere closes it. */}
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            className="zone-actions-trigger"
            aria-label={`Actions for ${zone.name}`}
          >
            <Ellipsis size={18} />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="zone-actions-menu">
          {zone.setPhaseEntity && (
            <DropdownMenuGroup>
              <DropdownMenuLabel>
                Phase{zone.phase ? ` · now ${zone.phase} · ${PHASE_LONG[zone.phase] ?? ""}` : ""}
              </DropdownMenuLabel>
              {Object.entries(PHASE_LONG)
                .filter(([phase]) => phase !== zone.phase)
                .map(([phase, name]) => (
                  <DropdownMenuItem
                    key={phase}
                    disabled={!connected}
                    onSelect={() => setPhaseChoice(phase)}
                  >
                    Move to {phase} {name}
                  </DropdownMenuItem>
                ))}
              <DropdownMenuSeparator />
            </DropdownMenuGroup>
          )}
          <DropdownMenuItem
            disabled={!zone.enabledEntity || zone.enabled === null || !connected}
            onSelect={() => setScheduling(true)}
          >
            {zone.enabled ? <Pause /> : <Play />}
            {zone.enabled ? `Pause ${zone.name}…` : `Start ${zone.name} again…`}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => navigate("strategy", zone.id)}>
            <SlidersHorizontal />
            Edit its targets
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => onOpen(zone)}>
            <PanelRight />
            Open {zone.name}’s page
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ZonePhaseReview
        controller={controller}
        zone={zone}
        phase={phaseChoice}
        onClose={() => setPhaseChoice(null)}
      />
      <ZoneSchedulingReview
        controller={controller}
        zone={zone}
        open={scheduling}
        onOpenChange={setScheduling}
      />
    </>
  );
}

export function EventList({ events }: { events: Controller["room"]["events"] }) {
  return events.length ? (
    <div className="event-list">
      {events.map((event) => (
        <div className="event-row" key={event.id}>
          <span className={`event-icon event-${event.type}`}>
            {event.type === "water" ? <Droplets size={16} /> : <Activity size={16} />}
          </span>
          <div>
            <p>{event.message}</p>
            <span className="event-meta">
              <EventType type={event.type} />
              {event.zoneId !== undefined ? `Zone ${event.zoneId}` : "Room"}
            </span>
          </div>
          <time dateTime={event.timestamp}>{time(event.timestamp)}</time>
        </div>
      ))}
    </div>
  ) : (
    <Empty
      title="No recorded activity"
      detail="Controller events will appear here when they are available. An empty log does not mean no irrigation occurred."
    />
  );
}
