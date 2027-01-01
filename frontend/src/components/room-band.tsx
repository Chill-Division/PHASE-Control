import { useState, type ReactNode } from "react";
import { Clock, Download, Pause, Play, SlidersHorizontal, TriangleAlert } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { number, ReviewDialog, time as clock, type Page } from "@/components/dashboard";
import type { Lane } from "@/components/day-timeline";
import { refillNow, reservoirStopped, useRefillBy } from "@/components/refill-estimate";
import { useTick } from "@/components/shell";
import { scheduleDays } from "@/components/targets-banner";
import { inTime, type Upcoming } from "@/lib/coming-up";
import { CONTROLLER_APP } from "@/lib/controller-app";
import { duration, type GrowDay } from "@/lib/day-timeline";
import { oneValveRoom, reservoirHold, RESCUES_ONLY, roomStopped } from "@/lib/model";
import {
  bandTitle,
  heldText,
  heldZones,
  justWatered,
  listOf,
  nextWords,
  noLevelWords,
  nothingToSay,
  opening,
  runningShot,
  SHOT_WORDS,
  type RunningShot,
} from "@/lib/overview-words";
import { MODE_WORDS, modeChanges, onHold, roomMode, type RoomMode } from "@/lib/room-mode";
import { refillByWords } from "@/lib/refill-estimate";
import { tankTelemetry } from "@/lib/tank-telemetry";
import type { Controller, Notice, RoomStatus } from "@/lib/types";
import { waterParameters } from "@/lib/water-delivery";
import { plantText, roomPerPlant, useWaterView } from "@/lib/water-view";
import { buildSetpointPreview } from "@/lib/setpoint-preview";
import { typeset } from "@/lib/utils";
import "./room-band.css";

const live = (controller: Controller) => ["live", "demo"].includes(controller.connection);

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
    : `${waking}The controller opens no valve in this room and stops a running shot within a few seconds. A refill under way stops too, and none starts. It keeps reading the probes and following the phases. It is not an emergency stop. Use the installation’s physical shut-off for that.`;
}

/** Steering, Watching only or Room off: picked in a dialog, then reviewed. It changes a few times a
 * grow, so what opens it is small: a word in the band's small print, or an icon. */
export function ModeControl({
  controller,
  trigger,
}: {
  controller: Controller;
  trigger: (open: () => void, disabled: boolean) => ReactNode;
}) {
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
  const choices = (["steering", "watching", "off"] as const).filter(
    (mode) => mode !== "off" || state.roomActiveEntity,
  );
  return (
    <>
      {trigger(() => setOpen(true), !live(controller))}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="mode-dialog">
          <DialogHeader>
            <DialogTitle>How {room.name} runs</DialogTitle>
            <DialogDescription>You review it before anything changes.</DialogDescription>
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
                  <strong>
                    {MODE_WORDS[mode].label}
                    {state.mode === mode && <span className="badge">Now</span>}
                  </strong>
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
        title={target ? MODE_ASKS[target].title.replace("{room}", room.name) : ""}
        action={target ? MODE_ASKS[target].action : undefined}
        items={opened.items}
        note={target ? modeNote(opened.from, target, room.name) : undefined}
      />
    </>
  );
}

/** Each way a room can run, as the question before it changes and the button that answers it. */
const MODE_ASKS: Record<RoomMode, { title: string; action: string }> = {
  steering: { title: "Start steering {room}?", action: "Start steering" },
  watching: { title: "Only watch {room}?", action: "Watch only" },
  off: { title: "Switch {room} off?", action: "Switch it off" },
};

/** How the room runs, set from where the room says it is not watering: Steering for a room Watching
 * only, Watching only for a setup change that waits for watering off. The same review, one press.
 * `compact`: as a status line's action. */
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
            variant="light"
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
        title={MODE_ASKS[mode].title.replace("{room}", room.name)}
        action={MODE_ASKS[mode].action}
        items={opened?.items ?? []}
        note={opened ? modeNote(opened.from, mode, room.name) : undefined}
      />
    </>
  );
}

/** The band's small print: how the room runs and what it is steered by, with the way to change it. */
function RunsLine({
  controller,
  mode,
  held,
  rescues,
  navigate,
}: {
  controller: Controller;
  mode: RoomMode | null;
  held: boolean;
  rescues: boolean;
  navigate: (page: Page) => void;
}) {
  const { engaged } = controller.room.strategy;
  const day = engaged ? scheduleDays(controller) : "";
  return (
    <div className="band-runs" data-mode={mode ?? "unknown"} data-held={held || undefined}>
      {held ? (
        <span className="band-held">
          <TriangleAlert aria-hidden="true" />
          {rescues ? "On hold, so only rescue shots run" : "Steering, on hold"}
        </span>
      ) : mode === "steering" ? (
        <span>
          Steering on{" "}
          <button
            type="button"
            className="band-link"
            data-source={engaged ? "schedule" : "today"}
            onClick={() => navigate(engaged ? "grow-plan" : "strategy")}
          >
            {engaged ? `the schedule${day ? `, ${day}` : ""}` : "Today’s targets"}
          </button>
        </span>
      ) : (
        <span>{mode ? MODE_WORDS[mode].label : "Its switches can’t be read"}</span>
      )}
      <ModeControl
        controller={controller}
        trigger={(open, disabled) => (
          <button
            type="button"
            className="band-link"
            aria-haspopup="dialog"
            aria-label={`Change how ${controller.room.room.name} runs`}
            data-change-mode
            disabled={disabled}
            onClick={open}
          >
            Change
          </button>
        )}
      />
    </div>
  );
}

// ------------------------------------------------------------------ the band
/** The zones whose valve is open now, and how far through its shot the first of them is. */
function useRunning(controller: Controller, lanes: Lane[] | null, now: number) {
  const running = (lanes ?? []).filter((lane) => lane.shots.at(-1)?.open);
  // While a shot runs the band counts it down; otherwise nothing here needs a second hand.
  useTick(running.length ? 1000 : 60_000);
  const lane = running[0];
  if (!lane) return null;
  const { room, states } = controller;
  const plan = room.strategy.engaged
    ? buildSetpointPreview(room, states, lane.zone.id, {}).saved.parameters
    : undefined;
  const shot: RunningShot = runningShot(
    lane.phase,
    lane.p1Shots,
    waterParameters(controller, lane.zone.id, plan),
    lane.zone.waiting?.ecSizing,
  );
  const open = Math.max(0, (Math.max(now, Date.now()) - lane.shots.at(-1)!.start) / 1000);
  const left = shot.seconds === null ? null : shot.seconds - open;
  return {
    names: running.map((item) => item.zone.name),
    phase: lane.phase,
    percent: shot.percent,
    open,
    // Past what its size says, its length isn't known after all: say how long it has been open.
    left: left !== null && left > 0 ? left : null,
    done: shot.seconds && left !== null && left > 0 ? Math.min(1, open / shot.seconds) : null,
  };
}

/** What to press on the controller app's page, which asks about its repository the first time. */
const INSTALL_STEPS = "Press Add if Home Assistant asks, then Install, then Start.";

/** The band before Home Assistant has answered: nothing is known of any room yet, least of all that
 * it isn't being watered. */
export function OpeningBand() {
  return (
    <section className="band" aria-busy="true" data-opening>
      <h1>Reading your rooms</h1>
    </section>
  );
}

/** The one dark band on the Overview: what the room is doing, what comes next, and in small print how
 * it runs. In trouble it has the way out. `slim`: one line, with the zones right under it. */
export function RoomBand({
  controller,
  status,
  day,
  lanes,
  now,
  items,
  slim = false,
  code,
  navigate,
}: {
  controller: Controller;
  status: RoomStatus;
  day: GrowDay | null;
  lanes: Lane[] | null;
  now: number;
  /** Coming up. */
  items: Upcoming[];
  slim?: boolean;
  /** The error code of what holds the room, if it has one. */
  code: string | null;
  navigate: (page: Page) => void;
}) {
  const { room } = controller.room;
  const zones = controller.room.zones;
  const { mode } = roomMode(controller.states, room);
  const held = onHold(mode, status.tone);
  const open = useRunning(controller, lanes, now);
  const running = roomStopped(status) ? null : open;
  const shared = oneValveRoom(controller.states, room);
  const phases = lanes
    ? lanes.map((lane) => lane.phase)
    : zones.map((zone) => (/^P[0-3]$/.test(zone.phase) ? zone.phase : null));
  const nameOf = (id: number) => zones.find((zone) => zone.id === id)?.name;
  const waiting = status.tone === "holding" ? heldZones(status.detail, nameOf) : [];
  const title = bandTitle(
    room.name || "This room",
    status,
    mode,
    status.tone !== "watering"
      ? []
      : shared && running
        ? zones.map((zone) => zone.name)
        : (running?.names ?? []),
    phases,
    zones.length,
    justWatered(status.detail, nameOf),
    waiting.length === 1 && waiting[0].names.length === zones.length ? waiting[0].why : null,
  );
  const then = nextWords(
    items,
    zones.map((zone) => zone.name),
    (time) => clock(time),
    (value) => number(value),
  );
  const shot = running && (
    <>
      {running.percent === null ? "A " : `A ${number(running.percent)}% `}
      {SHOT_WORDS[running.phase ?? ""] ?? "shot"}
      {running.left !== null
        ? ` with about ${duration(running.left * 1000)} to go.`
        : `, open for ${duration(running.open * 1000)} so far.`}
    </>
  );
  // Home Assistant opens its Settings to administrators only.
  const install = status.action?.app && controller.viewer?.admin;
  const quiet = status.tone === "watering" || status.tone === "holding";
  // The controller's own line, unless it only says that nothing is wrong.
  const detail = quiet
    ? status.tone === "holding" && !nothingToSay(status.detail)
      ? heldText(waiting, zones.length) || status.detail
      : ""
    : status.action?.app
      ? `${status.detail} ${install ? INSTALL_STEPS : "An administrator of this Home Assistant can install it from here."}`
      : // Said in full under Needs you, it only opens here.
        controller.room.alerts.some((notice) => notice.detail === status.detail)
        ? opening(status.detail)
        : status.detail;
  const back = mode === "off" && (
    <ModeControl
      controller={controller}
      trigger={(open, disabled) => (
        <Button variant="light" disabled={disabled} onClick={open}>
          <Play aria-hidden="true" />
          Switch {room.name} on…
        </Button>
      )}
    />
  );
  const link = status.action && !status.action.mode && status.action.route !== "overview";
  const actions = (status.action?.mode || back || link || install || (code && !quiet)) && (
    <div className="btn-row">
      {install && (
        <Button variant="light" asChild>
          {/* Home Assistant's own page, so it opens in place of the one this is a part of. */}
          <a href={CONTROLLER_APP} target="_top">
            <Download aria-hidden="true" /> {status.action!.label}
          </a>
        </Button>
      )}
      {status.action?.mode && <ModeButton controller={controller} mode={status.action.mode} />}
      {back}
      {link && (
        <Button variant="light" onClick={() => navigate(status.action!.route as Page)}>
          Open {status.action!.label}
        </Button>
      )}
      {code && !quiet && (
        <Button variant="on-band" asChild>
          <a href={`#/help?code=${code}`}>What {code} means</a>
        </Button>
      )}
    </div>
  );
  const runs = (
    <RunsLine
      {...{ controller, mode, held, navigate }}
      rescues={status.text === RESCUES_ONLY || !!status.cause?.includes("leak")}
    />
  );
  const said = {
    "data-room-status": room.id,
    "data-tone": status.tone,
    "data-status": status.text,
  };
  if (slim)
    return (
      <section className="band band-slim" {...said}>
        <div className="band-line">
          <h1>{title}</h1>
          <p>
            {running
              ? `${running.left !== null ? `${duration(running.left * 1000)} to go. ` : ""}${then}`
              : quiet
                ? then || detail
                : detail}
          </p>
        </div>
        {actions || (
          <>
            {runs}
            <ModeControl
              controller={controller}
              trigger={(open, disabled) => (
                <Button
                  variant="on-band"
                  size="icon"
                  className="band-tune"
                  aria-label={`Change how ${room.name} runs`}
                  disabled={disabled}
                  onClick={open}
                >
                  <SlidersHorizontal aria-hidden="true" />
                </Button>
              )}
            />
          </>
        )}
      </section>
    );
  return (
    <section className="band" {...said}>
      <span className="eyebrow">
        {new Date(now).toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" })},{" "}
        {clock(now)}
      </span>
      {runs}
      <h1>{title}</h1>
      <p className="band-text">
        {shot} {quiet && then} {typeset(detail)}
        {quiet && !shot && !then && !detail && day && lanes && "No more shots are expected today."}
      </p>
      {running?.done !== null && running?.done !== undefined && (
        <div
          className="shot-bar"
          role="img"
          aria-label={`The shot is ${Math.round(running.done * 100)}% done`}
        >
          <i style={{ width: `${running.done * 100}%` }} />
        </div>
      )}
      {actions}
    </section>
  );
}

// ------------------------------------------------------------------ needs you
const SEVERITY = { critical: "Critical", warning: "Warning", info: "Info" } as const;
export const codeOf = (text: string) => /CS-\d{3}/.exec(text)?.[0] ?? null;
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
  /** Opens the zone a notice is about; not on the zone's own page. */
  openZone?: (id: number) => void;
}) {
  if (!alerts.length) return null;
  return (
    <section className="sec needs-you" aria-labelledby="needs-you-title" data-needs-you>
      <div className="sec-head">
        <h2 id="needs-you-title">Needs you</h2>
        {alerts.length > 1 && (
          <span className="muted small">{alerts.length}, the most urgent first</span>
        )}
      </div>
      {shown.map((notice) => {
        const code = codeOf(`${notice.title} ${notice.detail}`);
        return (
          <article
            key={notice.id}
            className="callout needs-row"
            data-tone={notice.severity}
            data-severity={notice.severity}
            data-notice={notice.id}
          >
            <div>
              <h3>
                {typeset(notice.title)}
                <span className="tone-badge" data-tone={notice.severity}>
                  {SEVERITY[notice.severity]}
                </span>
              </h3>
              <p>{typeset(notice.detail)}</p>
            </div>
            {((openZone && notice.zoneId !== undefined) || code) && (
              <span className="needs-actions">
                {openZone && notice.zoneId !== undefined && (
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

// ------------------------------------------------------------------ the room so far, in four numbers
/** "5:31 pm" with its am or pm small; a 24-hour clock has none. */
function BigTime({ at }: { at: number }) {
  const [, hours, half] = /^(.*?)\s*([ap]\.?m\.?)?$/i.exec(clock(at)) ?? [];
  return (
    <>
      {hours}
      {half && <small> {half}</small>}
    </>
  );
}
function BigDuration({ ms }: { ms: number }) {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  const h = Math.floor(minutes / 60),
    m = minutes % 60;
  return (
    <>
      {h > 0 && (
        <>
          {h} <small>h</small>{" "}
        </>
      )}
      {(m > 0 || !h) && (
        <>
          {m} <small>min</small>
        </>
      )}
    </>
  );
}
/** The next shot, the water so far, how long the lights stay as they are, and the reservoir. */
export function RoomStats({
  controller,
  status,
  day,
  loading,
  now,
  items,
  waiting,
  plants,
  navigate,
}: {
  controller: Controller;
  status: RoomStatus;
  day: GrowDay | null;
  loading: boolean;
  now: number;
  /** Coming up. */
  items: Upcoming[];
  /** Every zone is held, so nothing is coming up until that ends. */
  waiting: boolean;
  plants: Record<number, number | null>;
  navigate: (page: Page) => void;
}) {
  const { view } = useWaterView();
  const { room, states } = controller;
  const next = items.find((item) => item.shot);
  const due = [...new Set(items.filter((item) => item.shot && item.due).map((item) => item.who))];
  const { mode } = roomMode(states, room.room);
  const stopped = roomStopped(status);
  const metric = (key: string) => room.metrics.find((item) => item.key === key)?.value ?? null;
  const water = metric("water"),
    shots = metric("shots");
  const perPlant = roomPerPlant(room.zones, plants);
  const each = view === "plant" ? perPlant : null;
  const over = shots === null ? "" : ` over ${number(shots, 0)} ${shots === 1 ? "shot" : "shots"}`;
  const dark = day ? now >= day.lightsOff : false;
  const [plantValue, plantUnit] = each ? plantText(each.ml).split(" ") : [];
  return (
    <dl className="stats" data-room-stats>
      <div className="stat" data-stat="next">
        <dt>
          {stopped ? (
            mode === "steering" ? (
              "Held"
            ) : (
              "None"
            )
          ) : next ? (
            next.due ? (
              "Now"
            ) : (
              <BigTime at={next.time} />
            )
          ) : loading ? (
            "…"
          ) : waiting ? (
            // Through a long shot the controller says nothing until it ends.
            status.tone === "watering" ? (
              "Now"
            ) : (
              "Waiting"
            )
          ) : (
            "None"
          )}
        </dt>
        <dd>
          {stopped
            ? mode === "steering"
              ? "no routine shots until the hold ends"
              : mode === "off"
                ? "no shots while the room is off"
                : "no shots while it isn’t steering"
            : next
              ? next.due
                ? `a shot is due in ${due[0] === "All zones" || due.length === room.zones.length ? "every zone" : listOf(due)}`
                : `next shot, ${next.who === "All zones" ? "every zone" : listOf(next.zones)} ${next.estimate ? inTime(next.time - now).replace("in ", "in about ") : inTime(next.time - now)}`
              : loading
                ? "working out the next shot"
                : waiting
                  ? status.tone === "watering"
                    ? "a shot is running"
                    : "shots carry on once the hold ends"
                  : "no more shots expected before lights on"}
        </dd>
      </div>
      <div className="stat" data-stat="water">
        <dt>
          {each ? (
            <>
              {plantValue} <small>{plantUnit}</small>
            </>
          ) : water === null ? (
            "-"
          ) : (
            <>
              {number(water, water >= 100 ? 0 : 1)} <small>L</small>
            </>
          )}
        </dt>
        <dd>
          {each
            ? `a plant today, ${number(water)} L in all${over}`
            : `given today${perPlant ? `, ${plantText(perPlant.ml)} a plant` : ""}${over}`}
        </dd>
      </div>
      <div className="stat" data-stat="lights">
        <dt>{day ? <BigDuration ms={(dark ? day.end : day.lightsOff) - now} /> : "-"}</dt>
        <dd>
          {day ? (
            `until lights ${dark ? "on" : "off"} at ${clock(dark ? day.end : day.lightsOff)}`
          ) : (
            <button type="button" className="link-button" onClick={() => navigate("strategy")}>
              Set its lights hours
            </button>
          )}
        </dd>
      </div>
      <ReservoirStat controller={controller} navigate={navigate} />
    </dl>
  );
}

/** The reservoir as one of the room's numbers: how full, what it is doing, and when it needs its next
 * refill. It opens Feed, or the page that maps it where nothing is. */
function ReservoirStat({
  controller,
  navigate,
}: {
  controller: Controller;
  navigate: (page: Page) => void;
}) {
  const { states } = controller;
  const { room } = controller.room;
  const tank = tankTelemetry(states, room);
  const { refill, source } = tank;
  const level = tank.level.value;
  const refillBy = useRefillBy(controller, source, level);
  const connected = live(controller);
  // A grow, 4 Nov 2026: watering waited for it at 4% all evening, and nothing here said so.
  const held = reservoirHold(states, room) !== null;
  const remind = source?.remindPct ?? null;
  // The controller reminds in a Watching only room too, though not in one that is off.
  const soon =
    remind !== null && level !== null && level <= remind && reservoirStopped(controller) !== "off";
  // A pump on its own is no reservoir: most rooms have one.
  if (!tank.level.entityId && !refill)
    return (
      <div className="stat" data-stat="reservoir" data-tank-status>
        <dt>None</dt>
        <dd>
          no reservoir is mapped.{" "}
          <button type="button" className="stat-link" onClick={() => navigate("setup")}>
            Map its sensors
          </button>
        </dd>
      </div>
    );
  const estimate = refillBy?.estimate.at ?? null;
  const words = held
    ? "too low, so watering is held"
    : refill?.running
      ? (refill.now ?? "refilling now").toLowerCase()
      : refillBy && refillNow(refillBy)
        ? "refill due now"
        : soon
          ? "refill it soon"
          : estimate !== null && estimate !== Infinity
            ? `${refillBy!.selfRefilling ? "refill due" : "needs a refill"} ${refillByWords(estimate, refillBy!.now)}`
            : null;
  return (
    <div
      className="stat"
      data-stat="reservoir"
      data-tank-status
      data-tank-level={level ?? "unknown"}
      data-held={held || undefined}
      data-soon={soon || undefined}
    >
      <dt>
        {level === null ? (
          "-"
        ) : (
          <>
            {Math.round(level)}
            <small>%</small>
          </>
        )}
      </dt>
      <dd>
        {level === null ? noLevelWords(tank.level.issue) : "left in the reservoir"}
        {words && ", "}
        {words && <span className="stat-note">{words}</span>}
        {connected ? "" : " (last known)"}
        <button
          type="button"
          className="stat-cover"
          aria-label="Open Feed"
          onClick={() => navigate("reservoir")}
        />
      </dd>
    </div>
  );
}
