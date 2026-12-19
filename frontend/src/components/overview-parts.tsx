import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import {
  CalendarRange,
  ChevronDown,
  ChevronUp,
  CircleAlert,
  CircleCheck,
  CircleDot,
  CirclePause,
  Clock,
  Pause,
  Play,
  SlidersHorizontal,
  TriangleAlert,
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { DayDial, phaseColor, type DialBand, type DialZone } from "@/components/day-dial";
import {
  number,
  ReviewDialog,
  time as clock,
  ZoneActions,
  type Page,
} from "@/components/dashboard";
import { nextText, useYesterday, type DayData, type Lane } from "@/components/day-timeline";
import { ageText, holdNeedsSomeone } from "@/lib/controller-health";
import type { DrybackTrend } from "@/lib/dryback";
import { dayDryback, type GrowDay } from "@/lib/day-timeline";
import { oneValveRoom, roomStatus } from "@/lib/model";
import { scheduleDays } from "@/components/targets-banner";
import {
  MODE_WORDS,
  modeChanges,
  onHold,
  roomMode,
  zoneColor,
  type RoomMode,
} from "@/lib/room-mode";
import type { Controller, Notice, Zone } from "@/lib/types";
import type { WaitingCondition } from "@/lib/waiting-for";
import { dailyWater } from "@/lib/water-delivery";
import { mlPerPlant, plantText, roomPerPlant, useWaterView } from "@/lib/water-view";
import "./overview-parts.css";

export const PHASE_LONG: Record<string, string> = {
  P0: "Morning dryback",
  P1: "Ramp-up",
  P2: "Maintenance",
  P3: "Overnight",
};
const INTO: Record<string, string> = {
  P0: "Into P0, the morning dryback",
  P1: "Into P1, the ramp-up",
  P2: "Into P2, maintenance",
  P3: "Into P3, the overnight dryback",
};
const live = (controller: Controller) => ["live", "demo"].includes(controller.connection);
const hoursOf = (day: GrowDay, time: number) => (time - day.start) / 3_600_000;
/** "in 7 min", "in 2 h 55 min", "now". */
export function inTime(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes <= 0) return "now";
  if (minutes < 60) return `in ${minutes} min`;
  const h = Math.floor(minutes / 60),
    m = minutes % 60;
  return `in ${h} h${m ? ` ${m} min` : ""}`;
}
/** Whether a media query matches now, following it as the window changes. */
export function useMedia(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia?.(query).matches ?? false);
  useEffect(() => {
    const list = window.matchMedia?.(query);
    if (!list) return;
    const change = () => setMatches(list.matches);
    change();
    list.addEventListener("change", change);
    return () => list.removeEventListener("change", change);
  }, [query]);
  return matches;
}
/** An element's width as it changes; 0 until it is laid out. */
export function useWidth(ref: RefObject<HTMLElement | null>) {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

// ------------------------------------------------------------------ how the room runs
/** What a change of how the room runs does, in the words its two switches always used. */
function modeNote(from: RoomMode | null, to: RoomMode, name: string): string {
  if (to === "off")
    return `Nothing growing in ${name}? Watering, refills and alerts stop until you switch it back on. Only a hardware hold (CS-301) still shows.`;
  const waking =
    from === "off"
      ? "Back on within a day, it carries on where it was. After longer, it starts a fresh run, with daily counters and learned phase state reset. "
      : "";
  return to === "steering"
    ? `${waking}The controller waters this room by its targets again.`
    : `${waking}The controller opens no valve in this room and stops a running shot within a few seconds. A refill under way stops too, and none starts. It keeps reading the probes and following the phases. It is not an emergency stop. Use the installation's physical shut-off for that.`;
}
/** Steering, Watching only or Room off: one choice in a pill, picked in a sheet and reviewed. */
export function ModeControl({ controller }: { controller: Controller }) {
  const room = controller.room.room;
  const state = roomMode(controller.states, room);
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<RoomMode | null>(null);
  // The review keeps what it was opened with: its own writes move the room under it.
  const [opened, setOpened] = useState<{
    from: RoomMode | null;
    items: ReturnType<typeof modeChanges>;
  }>({ from: null, items: [] });
  if (!state.engineEntity && !state.roomActiveEntity) return null;
  const words = state.mode ? MODE_WORDS[state.mode].label : "Unknown";
  const held = onHold(state.mode, roomStatus(controller.states, room).tone);
  const choices = (["steering", "watching", "off"] as const).filter(
    (mode) => mode !== "off" || state.roomActiveEntity,
  );
  return (
    <>
      <button
        type="button"
        className="mode-pill"
        data-mode={state.mode ?? "unknown"}
        data-held={held || undefined}
        aria-haspopup="dialog"
        aria-label={`How ${room.name} runs: ${words}${held ? ", on hold" : ""}. Change`}
        disabled={!live(controller)}
        onClick={() => setOpen(true)}
      >
        <i aria-hidden="true" />
        {held ? `${words} · on hold` : words}
        <ChevronDown size={17} aria-hidden="true" />
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="mode-dialog">
          <DialogHeader>
            <DialogTitle>How {room.name} runs</DialogTitle>
            <DialogDescription>
              One choice for the room’s two switches. You review it before anything changes.
            </DialogDescription>
          </DialogHeader>
          <div className="mode-options" role="radiogroup" aria-label={`How ${room.name} runs`}>
            {choices.map((mode) => {
              const items = modeChanges(state, mode, room.name);
              // Steering waits while the controller takes on a saved setup change.
              const waits = mode === "steering" && !!state.waitingSetup && state.mode !== mode;
              return (
                <button
                  key={mode}
                  type="button"
                  role="radio"
                  aria-checked={state.mode === mode}
                  className="mode-option"
                  data-mode={mode}
                  disabled={state.mode === mode || !items.length || waits}
                  onClick={() => {
                    setOpen(false);
                    setOpened({ from: state.mode, items });
                    setTarget(mode);
                  }}
                >
                  <span className="mode-option-head">
                    <i aria-hidden="true" />
                    <strong>{MODE_WORDS[mode].label}</strong>
                    {state.mode === mode && <span className="mode-now">Now</span>}
                  </span>
                  <span>
                    {waits
                      ? `Waits for the controller to take on the saved setup change, which it does ${state.waitingSetup}.`
                      : MODE_WORDS[mode].text}
                  </span>
                </button>
              );
            })}
          </div>
        </DialogContent>
      </Dialog>
      <ReviewDialog
        open={target !== null}
        onOpenChange={(next) => !next && setTarget(null)}
        controller={controller}
        title={target ? `${MODE_WORDS[target].label}: ${room.name}` : ""}
        items={opened.items}
        note={target ? modeNote(opened.from, target, room.name) : undefined}
      />
    </>
  );
}

/** How the room runs, set from where the room says it is not watering: Steering for a room
 * Watching only, Watching only for a setup change that waits for watering off. The mode pill's
 * review, without having to find the pill. `compact`: as a status line's action. */
export function ModeButton({
  controller,
  mode,
  compact = false,
}: {
  controller: Controller;
  mode: "steering" | "watching";
  compact?: boolean;
}) {
  const room = controller.room.room;
  const state = roomMode(controller.states, room);
  // The review keeps what it was opened with: its own write moves the room under it.
  const [opened, setOpened] = useState<{
    from: RoomMode | null;
    items: ReturnType<typeof modeChanges>;
  } | null>(null);
  const from = mode === "steering" ? "watching" : "steering";
  const items = state.mode === from ? modeChanges(state, mode, room.name) : [];
  if (!items.length && !opened) return null;
  // Steering waits while the controller takes on a saved setup change, and comes back by itself.
  const waits = mode === "steering" && !!state.waitingSetup;
  const label = waits
    ? "Waiting for the controller…"
    : mode === "steering"
      ? "Start steering…"
      : "Switch watering off…";
  const Icon = waits ? Clock : mode === "steering" ? Play : Pause;
  const start = () => setOpened({ from: state.mode, items });
  return (
    <>
      {items.length > 0 &&
        (compact ? (
          <button
            type="button"
            className="status-line-action"
            disabled={!live(controller) || waits}
            onClick={start}
          >
            {label}
          </button>
        ) : (
          <Button
            size="sm"
            className="start-steering"
            data-mode={mode}
            data-waits={waits || undefined}
            disabled={!live(controller) || waits}
            onClick={start}
          >
            <Icon aria-hidden="true" />
            {label}
          </Button>
        ))}
      <ReviewDialog
        open={opened !== null}
        onOpenChange={(next) => !next && setOpened(null)}
        controller={controller}
        title={`${MODE_WORDS[mode].label}: ${room.name}`}
        items={opened?.items ?? []}
        note={opened ? modeNote(opened.from, mode, room.name) : undefined}
      />
    </>
  );
}

/** Which targets the room runs on: its armed Schedule, on its day, or Today's. Told apart at a
 * glance: the Schedule in indigo with a calendar, Today's in blue with sliders. */
export function TargetsSource({
  controller,
  navigate,
}: {
  controller: Controller;
  navigate: (page: Page) => void;
}) {
  const { engaged } = controller.room.strategy;
  if (!engaged)
    return (
      <button
        type="button"
        className="source-chip"
        data-source="today"
        title="No schedule is armed, so the room runs on the targets set in Irrigation strategy → Today."
        onClick={() => navigate("strategy")}
      >
        <SlidersHorizontal size={15} aria-hidden="true" />
        Today’s targets
      </button>
    );
  const day = scheduleDays(controller);
  return (
    <button
      type="button"
      className="source-chip"
      data-source="schedule"
      title="An armed schedule sets this room's targets at each lights-on, in Irrigation strategy → Schedule."
      onClick={() => navigate("grow-plan")}
    >
      <CalendarRange size={15} aria-hidden="true" />
      Schedule in charge{day ? ` · ${day}` : ""}
    </button>
  );
}

// ------------------------------------------------------------------ the room's line
const TONE_ICON = {
  watering: CircleCheck,
  holding: CircleDot,
  warning: TriangleAlert,
  stopped: CircleAlert,
  stale: TriangleAlert,
  off: CirclePause,
} as const;
/** How the room is doing now, in one line, and today's water and shots so far. */
export function StatusRow({
  controller,
  plants,
  navigate,
}: {
  controller: Controller;
  plants: Record<number, number | null>;
  navigate: (page: Page) => void;
}) {
  const room = controller.room;
  const status = roomStatus(controller.states, room.room);
  const Icon = TONE_ICON[status.tone];
  const water = room.metrics.find((metric) => metric.key === "water")?.value ?? null;
  const shots = room.metrics.find((metric) => metric.key === "shots")?.value ?? null;
  const perPlant = roomPerPlant(room.zones, plants);
  // A link to another page; how the room runs has its fix right here.
  const action = status.action?.route === "overview" ? undefined : status.action;
  return (
    <div className="status-row" data-tone={status.tone} data-room-status={room.room.id}>
      <p className="status-row-text">
        <Icon size={20} aria-hidden="true" />
        <span>
          <strong>{status.text}</strong>
          {status.tone === "watering" || status.tone === "holding" ? " · " : ". "}
          {status.detail}
          {action && (
            <>
              {" "}
              <button
                type="button"
                className="link-button"
                onClick={() => navigate(action.route as Page)}
              >
                {action.label}
              </button>
            </>
          )}
          {status.action?.mode && (
            <span className="status-row-fix">
              <ModeButton controller={controller} mode={status.action.mode} />
            </span>
          )}
        </span>
      </p>
      {(water !== null || shots !== null) && (
        <p className="status-row-totals">
          Today so far: {water !== null && <strong>{number(water)} L</strong>}
          {perPlant && <>, {plantText(perPlant.ml)} a plant</>}
          {shots !== null && (
            <>
              {" "}
              · <strong>{number(shots, 0)} shots</strong>
            </>
          )}
        </p>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ needs you
const SEVERITY = { critical: "Critical", warning: "Warning", info: "Info" } as const;
/** The room's notices, the most urgent first: what each means and where to go about it. */
export function NeedsYou({
  alerts,
  shown,
  more,
  openZone,
}: {
  alerts: Notice[];
  shown: Notice[];
  more: () => void;
  openZone: (id: number) => void;
}) {
  if (!alerts.length) return null;
  return (
    <section className="card needs-you" aria-labelledby="needs-you-title" data-needs-you>
      <div className="card-head">
        <h2 id="needs-you-title">Needs you</h2>
        <span>
          {alerts.length}
          {alerts.length > 1 ? " · the most urgent first" : ""}
        </span>
      </div>
      {shown.map((notice) => {
        const code = /CS-\d{3}/.exec(`${notice.title} ${notice.detail}`)?.[0];
        return (
          <article
            key={notice.id}
            className="needs-row"
            data-severity={notice.severity}
            data-notice={notice.id}
          >
            <span className="needs-icon" aria-hidden="true">
              {notice.severity === "info" ? <CircleDot size={18} /> : <TriangleAlert size={18} />}
            </span>
            <span className="needs-text">
              <span className="needs-title">
                <span className="tone-badge" data-tone={notice.severity}>
                  {SEVERITY[notice.severity]}
                </span>
                <strong>{notice.title}</strong>
              </span>
              <span>{notice.detail}</span>
            </span>
            {(notice.zoneId !== undefined || code) && (
              <span className="needs-actions">
                {notice.zoneId !== undefined && (
                  <button
                    type="button"
                    className="button-quiet"
                    onClick={() => openZone(notice.zoneId!)}
                  >
                    View zone
                  </button>
                )}
                {code && (
                  <a className="link-button" href={`#/help?code=${code}`}>
                    What {code} means
                  </a>
                )}
              </span>
            )}
          </article>
        );
      })}
      {alerts.length > shown.length && (
        <button type="button" className="link-button needs-more" onClick={more}>
          Show {alerts.length - shown.length} more{" "}
          {alerts.length - shown.length === 1 ? "notice" : "notices"}
        </button>
      )}
    </section>
  );
}

// ------------------------------------------------------------------ the clock
/** The lane a one-valve room's day is told by, as its one shot waters every zone: the first zone's,
 * whose pass decides for them all, unless its own probe is out of the room's reading. The room is
 * then watered on the others' readings, so it is the first zone with one. A grow, 17 Dec 2026: the
 * first zone's probe stuck at 100% left Coming up with only Lights off and nothing ahead on the
 * clock, while the other zone's card drew the afternoon's shots. */
export function roomLane(lanes: Lane[]): Lane {
  return lanes.find((lane) => lane.zone.vwc.value !== null) ?? lanes[0];
}
/** Each zone's grow-day for the clock: its phases so far, the rest as projected, its shots, and when
 * it was held for something that needs someone. In a one-valve room (`shared`) the room's projection
 * (roomLane) is every zone's: one shot waters them all. */
export function dialZones(lanes: Lane[], day: GrowDay, now: number, shared = false): DialZone[] {
  const told = shared ? roomLane(lanes) : null;
  return lanes.map((lane, index) => {
    const ahead: DialBand[] = [];
    const room = told ?? lane;
    for (const point of room.projection?.points ?? []) {
      if (point.time < now) continue;
      const hour = hoursOf(day, point.time),
        last = ahead.at(-1);
      if (last && last.phase === point.phase) last.end = hour;
      else {
        if (last) last.end = hour;
        ahead.push({ phase: point.phase, start: hour, end: hour, ahead: true });
      }
    }
    if (ahead.length) ahead.at(-1)!.end = hoursOf(day, day.end);
    return {
      id: lane.zone.id,
      name: lane.zone.name,
      color: zoneColor(index),
      phase: lane.phase ?? undefined,
      bands: [
        ...lane.bands.map((band) => ({
          phase: band.phase,
          start: hoursOf(day, band.start),
          end: hoursOf(day, band.end),
        })),
        ...ahead,
      ],
      shots: lane.shots.map((shot) => hoursOf(day, shot.start)),
      // Shots it was due and held from, by a hold Needs you warns about; the routine ones (a
      // refill, Watching only) leave the ring as it is.
      held: lane.blocks
        .filter((block) => holdNeedsSomeone(block.text))
        .map((block) => ({
          start: hoursOf(day, block.start),
          end: hoursOf(day, block.end),
          open: block.open,
        })),
      // As Coming up lists them: none for a zone that is stopped or held.
      planned:
        room.stopped || room.next.basis === "held"
          ? []
          : (room.projection?.shots ?? [])
              .filter((shot) => shot.time > now)
              .map((shot) => ({ hour: hoursOf(day, shot.time), phase: shot.phase })),
    };
  });
}
/** What the clock card's heading says: the phase every zone is in and since when, or the phases. */
function phaseSummary(lanes: Lane[]): string {
  const phases = [...new Set(lanes.map((lane) => lane.phase).filter(Boolean))] as string[];
  if (!phases.length) return "Phase unavailable";
  if (phases.length > 1) return `In ${phases.sort().join(" and ")}`;
  const since = Math.min(...lanes.map((lane) => lane.since ?? Infinity));
  return Number.isFinite(since) ? `${phases[0]} since ${clock(since)}` : phases[0];
}
/** Today on the clock: lights-on at the top, one ring a zone, its phases and shots, the hand at
 * now. Before history loads, each zone's phase now from its sensor. */
export function TodayCard({
  controller,
  day,
  lanes,
  now,
  held,
}: {
  controller: Controller;
  day: GrowDay | null;
  lanes: Lane[] | null;
  now: number;
  /** The room's own line when it is not watering, in its place in the heading. */
  held: string | null;
}) {
  const box = useRef<HTMLDivElement>(null);
  const width = useWidth(box);
  const size = Math.max(200, Math.min(320, width || 300));
  const fallback = controller.room.zones.map((zone, index) => ({
    id: zone.id,
    name: zone.name,
    color: zoneColor(index),
    phase: /^P[0-3]$/.test(zone.phase) ? zone.phase : undefined,
    bands: [],
    shots: [],
  }));
  const shared = oneValveRoom(controller.states, controller.room.room);
  const zones: DialZone[] = day && lanes ? dialZones(lanes, day, now, shared) : fallback;
  // What the red on a zone's ring says, for a screen reader: when it was held.
  const heldWords = (zone: DialZone) =>
    day && zone.held?.length
      ? ` (watering held ${zone.held
          .map(
            (span) =>
              `${clock(day.start + span.start * 3_600_000)} to ${
                span.open ? "now" : clock(day.start + span.end * 3_600_000)
              }`,
          )
          .join(", ")})`
      : "";
  const before = day ? now < day.lightsOff : false;
  const until = day ? (before ? day.lightsOff : day.end) - now : 0;
  // The middle says what comes next, Coming up's first shot, not the time (the hand and the
  // heading show that); with none left, when the lights next change.
  const upcoming = day && lanes ? comingUp(lanes, day, now, shared) : [];
  const shot = upcoming.find((item) => item.shot);
  // Every zone whose shot comes then: all that are due, or all at that time.
  const names = shot
    ? [
        ...new Set(
          upcoming
            .filter((item) => item.shot && (shot.due ? item.due : item.time === shot.time))
            .flatMap((item) =>
              item.who === "All zones" ? (lanes ?? []).map((lane) => lane.zone.name) : [item.who],
            ),
        ),
      ]
    : [];
  const who =
    names.length > 1 && names.length === (lanes ?? []).length
      ? "All zones"
      : names.length > 2
        ? `${names.length} zones`
        : names.join(", ");
  const lights = `Lights ${before ? "off" : "on"} ${inTime(until)}`;
  const center = !day
    ? undefined
    : shot
      ? {
          label: "Next shot",
          value: shot.due ? "Now" : `${shot.estimate ? "≈ " : ""}${clock(shot.time)}`,
          note: `${shot.due ? "due" : inTime(shot.time - now)} · ${who}`,
          foot: lights,
        }
      : {
          label: `Lights ${before ? "off" : "on"}`,
          value: clock(before ? day.lightsOff : day.end),
          note: inTime(until),
        };
  return (
    <section className="card today-card" aria-labelledby="today-title" data-today>
      <div className="card-head">
        <h2 id="today-title">Today</h2>
        {held ? (
          <span className="today-held">{held}</span>
        ) : (
          <span>{lanes ? phaseSummary(lanes) : day ? "Loading today…" : ""}</span>
        )}
      </div>
      <div className="today-dial" ref={box}>
        {day ? (
          <DayDial
            size={size}
            photoperiod={hoursOf(day, day.lightsOff)}
            now={hoursOf(day, now)}
            lightsOn={new Date(day.start).getHours() + new Date(day.start).getMinutes() / 60}
            zones={zones}
            label={`${controller.room.room.name}'s grow-day. ${zones
              .map((zone) => `${zone.name} ${zone.phase ?? "phase unknown"}${heldWords(zone)}`)
              .join(", ")}. ${
              shot
                ? `Next shot ${shot.due ? "now" : `${shot.estimate ? "about " : ""}${clock(shot.time)}`}, ${who}. `
                : ""
            }Lights ${before ? "off" : "on"} ${inTime(until)}`}
            center={center}
          />
        ) : (
          <p className="muted today-none">
            No lights hours. Set the room’s lights-on and lights-off hours in Irrigation strategy →
            Today to draw its grow-day.
          </p>
        )}
      </div>
      {day && (
        <div className="dial-legend">
          {zones.length > 1 && (
            <span className="dial-legend-row">
              <span className="muted">Rings, outside in:</span>
              {zones.map((zone) => (
                <span key={zone.id}>
                  <i style={{ background: zone.color }} aria-hidden="true" />
                  {zone.name}
                </span>
              ))}
            </span>
          )}
          <span className="dial-legend-row">
            {["P0", "P1", "P2", "P3"].map((phase) => (
              <span key={phase}>
                <b style={{ background: phaseColor(phase) }} aria-hidden="true" />
                {phase}
              </span>
            ))}
            <span>
              <em aria-hidden="true" />a shot
            </span>
            <span className="muted">· faded is still to come</span>
            {zones.some((zone) => zone.held?.length) && (
              <span>
                <u aria-hidden="true" />
                watering held
              </span>
            )}
          </span>
        </div>
      )}
    </section>
  );
}

// ------------------------------------------------------------------ coming up
export interface Upcoming {
  time: number;
  who: string;
  color: string;
  text: string;
  /** Now, rather than a time: a shot that is due. */
  due?: boolean;
  /** A shot, not a phase change or the lights. */
  shot?: boolean;
  /** Its time is estimated (the projection's, or the dry-down's), not one the controller said. */
  estimate?: boolean;
}
/** Shots the projection draws closer together than this, outside the ramp-up, are one top-up. */
const TOP_UP_MS = 10 * 60_000;
/** What a shot the projection expects is, by its phase. */
function predictedShot(
  shot: { phase: string; emergency: boolean; runoff?: boolean },
  ramp: number,
): string {
  const what = shot.runoff
    ? "Runoff shot"
    : shot.phase === "P1"
      ? `Ramp-up shot ${ramp}`
      : shot.phase === "P2"
        ? "Maintenance shot"
        : shot.emergency
          ? "Rescue shot"
          : "Dryback hold shot";
  return `${what} (predicted)`;
}
/** When a dryback hold waiting for its probe to show the last hold shot may go in anyway (the
 * controller's `unshown_until`), or null when there is no wait or the controller gives no end to it. */
function holdUntil(hold: WaitingCondition | undefined): number | null {
  if (!hold?.unshown) return null;
  const until = Date.parse(hold.unshown_until ?? "");
  return Number.isFinite(until) ? until : null;
}
/** P2's next shot as decide() fires them: the maintenance trigger first, then, on one valve, the first
 * zone at its own dryback line, unless it waits for its probe to show the last hold shot with no end
 * to the wait given. */
function p2Rule(
  topup: WaitingCondition | undefined,
  hold: WaitingCondition | undefined,
): WaitingCondition | undefined {
  const under = (item: WaitingCondition | undefined) =>
    !!item &&
    typeof item.now === "number" &&
    typeof item.value === "number" &&
    item.now < item.value;
  return !under(topup) && (!hold?.unshown || holdUntil(hold) !== null) && under(hold)
    ? hold
    : topup;
}
/** P3's next shot as decide() fires them: the rescue first, under its level or whenever the rescue
 * level is at or over where the dryback ends, else the shot holding the dryback. A hold shot whose
 * last one hasn't shown on its probe yet waits for it, until the wait ends. With no end given there is
 * no time to give it, and the rescue, which never waits, is the one to say. */
function p3Rule(
  hold: WaitingCondition | undefined,
  rescue: WaitingCondition | undefined,
): WaitingCondition | undefined {
  if (hold?.unshown && holdUntil(hold) === null) return rescue;
  if (!hold || !rescue) return hold ?? rescue;
  const under =
    typeof rescue.now === "number" && typeof rescue.value === "number" && rescue.now < rescue.value;
  return under || (hold.value ?? 0) <= (rescue.value ?? 0) ? rescue : hold;
}
/** The zone's next shot as the controller has said it, in its waiting-for conditions: the trigger
 * it compares with (which can differ from the setting: it moves P2's for EC), and the wait between
 * shots it still has to serve. `time` is null while the reading is above that trigger. */
export function controllerShot(
  lane: Lane,
  now: number,
): { time: number | null; text: string; trigger: number } | null {
  const waiting = lane.zone.waiting;
  if (!waiting || lane.zone.phase !== lane.phase) return null;
  const find = (rule: string) => waiting.conditions.find((item) => item.rule === rule);
  // No moisture reading: watered on a timer, whatever the phase (no reading to compare, no trigger).
  const timer = find("blind_timer");
  if (timer)
    return {
      time: Math.max(now, waiting.at + (timer.in_min ?? 0) * 60_000),
      text: `Timer shot (no moisture reading), then one every ${number(timer.every_min ?? NaN)} minutes`,
      trigger: NaN,
    };
  // Past the peak with additional runoff to go through: a runoff shot, the time between P1 shots after
  // the last, with no reading to wait for.
  const runoff = lane.phase === "P1" ? find("p1_runoff") : undefined;
  if (runoff)
    return {
      time: Math.max(now, waiting.at + (runoff.in_min ?? 0) * 60_000),
      text: `Runoff shot, ${number(runoff.runoff_done ?? NaN)}% of ${number(runoff.runoff ?? NaN)}% through`,
      trigger: NaN,
    };
  const rule =
    lane.phase === "P1"
      ? find("p1_ramp")
      : lane.phase === "P2"
        ? p2Rule(find("p2_topup"), find("p2_hold"))
        : lane.phase === "P3"
          ? p3Rule(find("p3_hold"), find("p3_emergency"))
          : undefined;
  if (!rule || typeof rule.value !== "number") return null;
  const reading = typeof rule.now === "number" ? rule.now : null;
  const under = reading !== null && reading < rule.value;
  // A hold waiting for its probe comes no sooner than its wait ends.
  const time = under
    ? Math.max(now, waiting.at + (rule.in_min ?? 0) * 60_000, holdUntil(rule) ?? 0)
    : null;
  const level = number(rule.value);
  const text = !under
    ? ""
    : lane.phase === "P1"
      ? `Ramp-up shot ${lane.p1Shots + 1}`
      : rule.rule === "p2_topup"
        ? `A shot${time !== null && time <= now ? " now" : ""} (VWC ${number(reading)}% is under its ${level}% trigger)`
        : rule.rule === "p3_emergency"
          ? `Rescue shot (VWC ${number(reading)}% is under its ${level}% rescue level)`
          : `Dryback hold shot (VWC ${number(reading)}% is under the dryback's ${level}%)`;
  return { time, text, trigger: rule.value };
}
/** The rest of the grow-day, in order: each zone's next shot, the shots and phase changes its
 * projection expects after it (as its chart draws them), and the lights. What the zones do
 * together, at about the same time, is one line. */
export function comingUp(lanes: Lane[], day: GrowDay, now: number, shared = false): Upcoming[] {
  // One valve for every zone (`shared`): the room's lane (roomLane) is every zone's, its shots and
  // phase changes theirs.
  const room = shared && lanes.length > 1 ? roomLane(lanes) : null;
  const rows = room ? [{ ...room, zone: { ...room.zone, name: "All zones" } }] : lanes;
  const items: Upcoming[] = [];
  const merged = new Map<
    string,
    { time: number; names: string[]; color: string; text: string; shot: boolean }
  >();
  const together = (
    key: string,
    time: number,
    who: string,
    color: string,
    text: string,
    shot = false,
  ) => {
    const found = merged.get(key);
    if (found) found.names.push(who);
    else merged.set(key, { time, names: [who], color, text, shot });
  };
  rows.forEach((lane, index) => {
    const color = zoneColor(index),
      who = lane.zone.name;
    const { next } = lane;
    let live: number | null = null;
    // What the controller has said comes first, so the list agrees with the zone's card; the
    // dashboard's own estimate fills in only what it hasn't, against the trigger it uses. A held
    // zone has none: the controller says what it waits for even while a hold keeps it from acting.
    const said = lane.stopped || next.basis === "held" ? null : controllerShot(lane, now);
    if (said?.time !== null && said?.time !== undefined) {
      live = said.time;
      items.push({ time: live, who, color, text: said.text, due: live <= now, shot: true });
    } else if (!lane.stopped && next.at !== null) {
      const trigger = said?.trigger ?? lane.target;
      const at =
        next.basis === "dry-down" && said && next.fit
          ? next.fit.from.time +
            (Math.max(0, next.fit.from.value - said.trigger) / next.fit.rate) * 3_600_000
          : next.at;
      const text =
        next.basis === "due"
          ? said
            ? null
            : `A shot now (at or under its ${number(lane.target)}% trigger)`
          : next.basis === "p0-wait"
            ? // A zone still at its peak when P1 starts gets no ramp shot (decide()).
              "First ramp-up shot, at the latest, unless moisture is still at the peak target"
            : next.basis === "p1-interval"
              ? said
                ? null
                : `Ramp-up shot ${lane.p1Shots + 1}`
              : next.basis === "dry-down" && trigger !== null && at < day.lightsOff
                ? `A shot once it dries to ${number(trigger)}% (estimate)`
                : null;
      if (text) {
        live = Math.max(at, now);
        items.push({
          time: live,
          who,
          color,
          text,
          due: next.basis === "due",
          shot: true,
          estimate: next.basis === "dry-down",
        });
      }
    }
    // The shots the projection expects, as the zone's chart draws them: none while the zone is
    // stopped or held. A next shot timed from today's readings stands for the projection's first,
    // and a top-up it draws as shots minutes apart (the controller waits between them) is one.
    if (!lane.stopped && next.basis !== "held") {
      // The projection holds the dryback as if each hold shot showed at once. While the controller
      // says the last one hasn't, the next waits for it, so no hold shot is predicted before the wait
      // ends, or at all from a controller that gives no end to it.
      const waits = lane.zone.waiting?.conditions.find(
        (item) => item.rule === "p3_hold" && item.unshown,
      );
      const until = waits ? (holdUntil(waits) ?? Infinity) : -Infinity;
      const ahead = (lane.projection?.shots ?? []).filter(
        (shot) =>
          shot.time > now &&
          shot.time < day.end &&
          !(shot.phase === "P3" && !shot.emergency && shot.time < until),
      );
      let ramp = lane.p1Shots,
        previous: number | null = live;
      ahead.forEach((shot, order) => {
        const topUp = shot.phase !== "P1" && previous !== null && shot.time - previous < TOP_UP_MS;
        if (shot.phase === "P1" && !shot.runoff) ramp += 1;
        if (!topUp) previous = shot.time;
        if (topUp || (live !== null && (order === 0 || shot.time <= live))) return;
        const text = predictedShot(shot, ramp);
        together(`${text}@${Math.round(shot.time / 600_000)}`, shot.time, who, color, text, true);
      });
    }
    let phase = lane.phase;
    for (const point of lane.projection?.points ?? []) {
      if (point.time <= now || point.time >= day.end) {
        phase = point.phase;
        continue;
      }
      if (phase && point.phase !== phase)
        together(
          `${point.phase}@${Math.round(point.time / 600_000)}`,
          point.time,
          who,
          color,
          `${INTO[point.phase] ?? `Into ${point.phase}`} (predicted)`,
        );
      phase = point.phase;
    }
  });
  for (const change of merged.values())
    items.push({
      time: change.time,
      who:
        change.names.length === rows.length && rows.length > 1
          ? "All zones"
          : change.names.join(", "),
      color: change.names.length > 1 ? "var(--muted-foreground)" : change.color,
      text: change.text,
      ...(change.shot ? { shot: true, estimate: true } : {}),
    });
  if (day.lightsOff > now)
    items.push({
      time: day.lightsOff,
      who: "Room",
      color: "var(--foreground)",
      text: "Lights off",
    });
  return items.sort((a, b) => a.time - b.time);
}
export function ComingUp({
  items,
  day,
  now,
  limit,
  loading,
}: {
  items: Upcoming[];
  day: GrowDay | null;
  now: number;
  limit: number;
  loading: boolean;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? items : items.slice(0, limit);
  // Beside the clock (a tablet or wider), the clock card sets the pair's height and the rows that
  // don't fit beside it wait under "more"; a row cut short is hidden whole, never half shown.
  const list = useRef<HTMLOListElement>(null);
  const [fits, setFits] = useState(shown.length);
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    const measure = () => {
      const rows = Array.from(el.children) as HTMLElement[];
      const room = el.clientHeight + 1;
      setFits(
        el.scrollHeight <= room
          ? rows.length
          : rows.filter((row) => row.offsetTop + row.offsetHeight <= room).length,
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [shown.length, all]);
  const visible = Math.min(fits, shown.length);
  const tomorrow = day && new Date(day.end).toDateString() !== new Date(now).toDateString();
  return (
    <section
      className="card coming-up"
      aria-labelledby="coming-up-title"
      data-coming-up
      data-all={all || undefined}
    >
      <div className="card-head">
        <h2 id="coming-up-title">Coming up</h2>
        <span>The rest of the grow-day, in order</span>
      </div>
      {loading ? (
        <p className="muted">Working out the rest of the day from today’s readings…</p>
      ) : shown.length ? (
        <ol className="upcoming-list" id="coming-up-list" ref={list}>
          {shown.map((item, index) => (
            <li
              key={index}
              data-first={index === 0 || undefined}
              data-clipped={index >= visible || undefined}
              aria-hidden={index >= visible || undefined}
            >
              <span className="upcoming-when">
                <strong>{item.due ? "Now" : clock(item.time)}</strong>
                <small>{item.due ? "due" : inTime(item.time - now)}</small>
              </span>
              <span className="upcoming-who">
                <i style={{ background: item.color }} aria-hidden="true" />
                {item.who}
              </span>
              <span className="upcoming-text">{item.text}</span>
            </li>
          ))}
        </ol>
      ) : (
        <p className="muted">Nothing more is expected before lights-on.</p>
      )}
      {/* Where the rows stop, the way to the rest of the day, and back. */}
      {(all || items.length > visible) && (
        <button
          type="button"
          className="upcoming-more"
          aria-expanded={all}
          aria-controls="coming-up-list"
          onClick={() => setAll(!all)}
        >
          {all ? "Show fewer" : `Show ${items.length - visible} more`}
          {all ? (
            <ChevronUp size={16} aria-hidden="true" />
          ) : (
            <ChevronDown size={16} aria-hidden="true" />
          )}
        </button>
      )}
      {day && (
        <p className="upcoming-foot">
          {tomorrow ? "Tomorrow " : ""}
          {clock(day.end)}: lights on, a new grow-day
        </p>
      )}
    </section>
  );
}

// ------------------------------------------------------------------ a zone's card
type FootTone = "next" | "paused" | "warning" | "critical";
const FOOT_ICON = {
  next: Clock,
  paused: CirclePause,
  warning: TriangleAlert,
  critical: TriangleAlert,
} as const;
/** What a zone's card ends with: what is wrong, in its tone, or what comes next. */
function zoneFoot(
  zone: Zone,
  lane: Lane | undefined,
  day: GrowDay | null,
  notice: Notice | undefined,
): { tone: FootTone; text: string } {
  if (zone.override === true)
    return {
      tone: "paused",
      text: `Paused by hand${zone.overrideUntil ? ` until ${clock(zone.overrideUntil)}` : ""} (no shots, its probes still read)`,
    };
  if (zone.enabled === false)
    return { tone: "paused", text: "Scheduling paused (no water at all, not even a rescue shot)" };
  if (notice?.severity === "critical") return { tone: "critical", text: notice.title };
  if (zone.stale)
    return { tone: "warning", text: "The controller is not reporting, so this is its last word" };
  if (notice?.severity === "warning") return { tone: "warning", text: notice.title };
  const next = lane && day ? nextText(lane, day) : "";
  const text =
    next || (zone.status === "Unavailable" ? "Controller status unavailable" : zone.status);
  return { tone: "next", text: text.charAt(0).toUpperCase() + text.slice(1) };
}
/** A zone's day in its own numbers: the peak (and when), how far it has dried back from it, the
 * last shot and what it gave at the configured flow. */
function zoneToday(lane: Lane, day: GrowDay, vwc: number | null, now: number) {
  const dried = dayDryback(lane.points, day.start, vwc);
  const top = dried
    ? lane.points.find((point) => point.time >= day.start && point.value === dried.peak)
    : undefined;
  const last = lane.shots.at(-1) ?? null;
  const given = last ? lane.water((last.end - last.start) / 1000) : null;
  return {
    peak: dried?.peak ?? null,
    // The reading now, when nothing earlier today was higher.
    peakAt: dried ? (top?.time ?? now) : null,
    dryback: dried?.dryback ?? null,
    last: last?.start ?? null,
    given:
      given === null
        ? null
        : lane.view === "plant"
          ? `${plantText(given)} a plant`
          : `${number(given)} L`,
  };
}
/** A zone at a glance: its phase, moisture and how it moves, EC, water against its limit with
 * its shots, and its own day as a small chart, shaded with its band from trigger to peak. */
export function ZoneCard({
  controller,
  zone,
  index,
  lane,
  day,
  now,
  limit,
  plants,
  trend,
  notice,
  open,
  navigate,
}: {
  controller: Controller;
  zone: Zone;
  index: number;
  lane?: Lane;
  day: GrowDay | null;
  now: number;
  limit: number | null;
  plants: number | null;
  trend?: DrybackTrend;
  /** The zone's most urgent notice, if it has one. */
  notice?: Notice;
  open: () => void;
  navigate: (page: Page, zoneId?: number) => void;
}) {
  const { view } = useWaterView();
  const color = zoneColor(index);
  const water = dailyWater(zone, plants);
  const each = view === "plant" ? water.mlPerPlant : null;
  const eachLimit = each === null ? null : mlPerPlant(limit, plants);
  const share = water.zoneL !== null && limit !== null && limit > 0 ? water.zoneL / limit : null;
  const foot = zoneFoot(zone, lane, day, notice);
  const FootIcon = FOOT_ICON[foot.tone];
  const rate = trend?.rate ?? null;
  const shots = zone.shots.value;
  const phase = /^P[0-3]$/.test(zone.phase) ? zone.phase : null;
  // Shown where the card has the room: one or two zones across the page.
  const today = lane && day ? zoneToday(lane, day, zone.vwc.value, now) : null;
  return (
    <article className="zone-card" data-zone-card={zone.id} data-foot={foot.tone}>
      <div className="zone-card-head">
        <i style={{ background: color }} aria-hidden="true" />
        <h3>
          <button type="button" className="zone-card-name" onClick={open}>
            {zone.name}
          </button>
        </h3>
        {phase ? (
          <span className="phase-chip" style={{ background: phaseColor(phase) }}>
            {phase} · {PHASE_LONG[phase]}
          </span>
        ) : (
          <span className="phase-chip" data-unknown="">
            Phase unavailable
          </span>
        )}
        <ZoneActions controller={controller} zone={zone} onOpen={open} navigate={navigate} />
      </div>
      <div className="zone-card-stats">
        <span className="zone-vwc">
          <span>
            <strong data-stale={zone.stale || undefined}>
              {zone.vwc.value === null ? "-" : number(zone.vwc.value)}
            </strong>
            <small>%</small>
          </span>
          <small>
            VWC
            {zone.vwc.value === null
              ? " · no reading"
              : rate === null
                ? ""
                : Math.abs(rate) < 0.05
                  ? " · steady"
                  : ` · ${rate > 0 ? "drying" : "wetting"} ${number(Math.abs(rate), Math.abs(rate) < 1 ? 2 : 1)} pts/h`}
          </small>
        </span>
        {today && (
          <>
            <span className="zone-stat" data-wide="peak">
              <small>Peak today{today.peakAt === null ? "" : ` · ${clock(today.peakAt)}`}</small>
              <strong>{today.peak === null ? "-" : `${number(today.peak)}%`}</strong>
            </span>
            <span className="zone-stat" data-wide="dryback">
              <small>Dryback from it</small>
              <strong>{today.dryback === null ? "-" : `${number(today.dryback)}%`}</strong>
            </span>
            <span className="zone-stat" data-wide="last-shot">
              <small>Last shot{today.last === null ? "" : ` · ${clock(today.last)}`}</small>
              <strong>{today.last === null ? "None yet" : (today.given ?? "-")}</strong>
            </span>
          </>
        )}
        <span className="zone-stat">
          <small>EC</small>
          <strong>{zone.ec.value === null ? "-" : number(zone.ec.value)}</strong>
        </span>
        <span
          className="zone-stat"
          data-water-share={share === null ? "" : Math.round(share * 100)}
        >
          <small>
            Water{shots !== null ? ` · ${number(shots, 0)} ${shots === 1 ? "shot" : "shots"}` : ""}
          </small>
          <strong
            data-share={
              share === null ? undefined : share >= 1 ? "full" : share >= 0.8 ? "high" : undefined
            }
          >
            {each !== null
              ? plantText(each)
              : water.zoneL === null
                ? "-"
                : `${number(water.zoneL)}${limit === null ? " L" : ""}`}
            {(eachLimit !== null || (each === null && limit !== null)) && (
              <small> / {eachLimit !== null ? plantText(eachLimit) : `${number(limit)} L`}</small>
            )}
          </strong>
        </span>
      </div>
      {lane && day ? (
        <ZoneMiniChart lane={lane} day={day} now={now} color={color} open={open} />
      ) : (
        <div className="zone-mini-empty">
          {day ? "Today’s readings load here…" : "No lights hours to draw the day on."}
        </div>
      )}
      <p className="zone-card-foot" data-tone={foot.tone} data-zone-status={zone.id}>
        <FootIcon size={16} aria-hidden="true" />
        <span>{foot.text}</span>
      </p>
    </article>
  );
}

/** A zone's day in a card: moisture so far, the rest as projected, the band from its trigger to
 * its peak target, and the night shaded. */
export function ZoneMiniChart({
  lane,
  day,
  now,
  color,
  open,
}: {
  lane: Lane;
  day: GrowDay;
  now: number;
  color: string;
  open?: () => void;
}) {
  const W = 300,
    H = 96;
  const span = day.end - day.start;
  const x = (time: number) => Math.max(0, Math.min(W, ((time - day.start) / span) * W));
  const past = lane.points;
  const ahead = (lane.projection?.points ?? []).filter((point) => point.time >= now);
  const band =
    lane.peakTarget !== null && lane.triggerTarget !== null && lane.peakTarget > lane.triggerTarget
      ? { peak: lane.peakTarget, trigger: lane.triggerTarget }
      : null;
  const values = [
    ...past.map((point) => point.value),
    ...ahead.map((point) => point.value),
    ...(band ? [band.peak, band.trigger] : []),
  ];
  const low = values.length ? Math.min(...values) : 40,
    high = values.length ? Math.max(...values) : 70;
  const pad = Math.max(1, (high - low) * 0.12);
  const y = (value: number) =>
    H - 6 - ((value - (low - pad)) / (high - low + 2 * pad || 1)) * (H - 12);
  const path = (list: { time: number; value: number }[]) =>
    list
      .map((point, i) => `${i ? "L" : "M"}${x(point.time).toFixed(1)} ${y(point.value).toFixed(1)}`)
      .join("");
  const last = past.at(-1);
  const label = `${lane.zone.name} today: moisture${
    band
      ? ` against its band from the maintenance trigger, ${number(band.trigger)}%, to the peak target, ${number(band.peak)}%`
      : ""
  }${last ? `, measured until ${clock(last.time)}` : ", nothing recorded yet"}${ahead.length ? " and projected after" : ""}`;
  const chart = (
    <>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
        <rect
          x={x(day.lightsOff)}
          y={0}
          width={Math.max(0, W - x(day.lightsOff))}
          height={H}
          className="mini-night"
        />
        {band && (
          <rect
            x={0}
            y={y(band.peak)}
            width={W}
            height={Math.max(0, y(band.trigger) - y(band.peak))}
            className="mini-band"
          />
        )}
        {ahead.length > 0 && (
          <path
            d={path(last ? [last, ...ahead] : ahead)}
            className="mini-ahead"
            style={{ stroke: color }}
          />
        )}
        {past.length > 1 && <path d={path(past)} className="mini-past" style={{ stroke: color }} />}
        <path d={`M${x(now).toFixed(1)} 0V${H}`} className="mini-now" />
      </svg>
      {last && (
        <span
          className="mini-dot"
          style={{ left: `${(x(last.time) / W) * 100}%`, top: y(last.value), background: color }}
        />
      )}
      {band && (
        <>
          <span className="mini-label" style={{ top: y(band.peak) }}>
            Peak {number(band.peak)}
          </span>
          <span className="mini-label mini-label-low" style={{ top: y(band.trigger) }}>
            Trigger {number(band.trigger)}
          </span>
        </>
      )}
    </>
  );
  return (
    <div className="zone-mini">
      {open ? (
        <button
          type="button"
          className="zone-mini-chart"
          aria-label={`${label}. Open its details`}
          onClick={open}
        >
          {chart}
        </button>
      ) : (
        <div className="zone-mini-chart" role="img" aria-label={label}>
          {chart}
        </div>
      )}
      <div className="zone-mini-axis" aria-hidden="true">
        <span>{clock(day.start)} lights on</span>
        <span>{clock(day.lightsOff)} off</span>
        <span>{clock(day.end)}</span>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ earlier today
const weekday = (at: number) => new Date(at).toLocaleDateString([], { weekday: "short" });
/** The day so far, newest first: phase changes, shots, holds and setting changes, each with its
 * zone or room first. Yesterday lists the grow-day before in the same way, from its lights-on to
 * today's, the night included, read from Home Assistant's history the first time it is asked for. */
export function EarlierToday({
  controller,
  data,
  events,
  loading,
}: {
  controller: Controller;
  data: DayData;
  events: { time: number; text: string }[];
  loading: boolean;
}) {
  const [past, setPast] = useState(false);
  const [all, setAll] = useState(false);
  const yesterday = useYesterday(controller, data, past);
  const listed = past ? (yesterday.events ?? []) : events;
  const newest = [...listed].reverse();
  const shown = all ? newest : newest.slice(0, 3);
  const span = past ? yesterday.day : null;
  const show = (value: boolean) => {
    setPast(value);
    setAll(false);
  };
  return (
    <section className="card earlier-today" aria-labelledby="earlier-title" data-earlier-today>
      <div className="card-head">
        <h2 id="earlier-title">{past ? "Yesterday" : "Earlier today"}</h2>
        <div className="earlier-days" role="group" aria-label="Which grow-day">
          <button type="button" aria-pressed={!past} onClick={() => show(false)}>
            Today
          </button>
          <button type="button" aria-pressed={past} onClick={() => show(true)}>
            Yesterday
          </button>
        </div>
        {listed.length > 3 && (
          <button type="button" className="link-button" onClick={() => setAll(!all)}>
            {all ? "Fewer" : `All ${listed.length}`}
          </button>
        )}
      </div>
      {span && (
        <p className="earlier-span">
          Lights-on {weekday(span.start)} {clock(span.start)} to lights-on {weekday(span.end)}{" "}
          {clock(span.end)}
        </p>
      )}
      {past && yesterday.error ? (
        <p className="muted">
          Yesterday’s history could not be loaded. {yesterday.error}{" "}
          <button type="button" className="link-button" onClick={yesterday.retry}>
            Try again
          </button>
        </p>
      ) : (past ? !yesterday.events && !!yesterday.day : loading) ? (
        <p className="muted">Loading {past ? "yesterday’s" : "today’s"} recorded history…</p>
      ) : shown.length ? (
        <ol className="earlier-list">
          {shown.map((event, index) => {
            // "07:12 to 07:14 · Zone 1 · P1 shot 1 min 48 s": the time goes in its own column.
            const [, place, ...rest] = event.text.split(" · ");
            return (
              <li key={index}>
                <time>{clock(event.time)}</time>
                <span>
                  {rest.length ? (
                    <>
                      <strong>{place}</strong> · {rest.join(" · ")}
                    </>
                  ) : (
                    event.text
                  )}
                </span>
              </li>
            );
          })}
        </ol>
      ) : (
        <p className="muted">
          {past ? "Nothing recorded yesterday." : "Nothing recorded yet today."}
        </p>
      )}
    </section>
  );
}
