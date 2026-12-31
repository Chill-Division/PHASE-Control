import { RelearnPeak } from "@/components/relearn-peak";
import { useState, type ReactNode } from "react";
import { Power } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ReviewDialog, Status } from "@/components/dashboard";
import { allZones, allZonesChanges } from "@/lib/all-zones";
import {
  autoFrozenReason,
  autoHoldText,
  autoStateLabel,
  autoStatusText,
  learnedPeakText,
  type AutoSetpointStatus,
} from "@/lib/auto-setpoints";
import { setupWait } from "@/lib/model";
import type { Controller, Zone } from "@/lib/types";
import { typeset } from "@/lib/utils";
import "./room-controls.css";

const writable = (controller: Controller, entityId: string | null) =>
  !!entityId &&
  ["on", "off"].includes(controller.states[entityId]?.state ?? "") &&
  ["live", "demo"].includes(controller.connection);

/** Room On/Off. Hidden when the controller has no room switch (the room is then on).
 * Writes go through the shared review dialog: turn_on/turn_off, then readback. */
export function RoomPower({
  controller,
  showStatus = true,
}: {
  controller: Controller;
  showStatus?: boolean;
}) {
  const [review, setReview] = useState(false);
  const { room } = controller;
  if (!room.roomActiveEntity) return null;
  const on = room.roomActive;
  const name = room.room.name;
  return (
    <>
      <div className="room-power" role="group" aria-label={`${name} on or off`}>
        {showStatus && <Status enabled={on ? true : null} label={on ? "Room on" : "Room off"} />}
        <Button
          variant="outline"
          size="sm"
          disabled={!writable(controller, room.roomActiveEntity)}
          onClick={() => setReview(true)}
        >
          <Power size={15} />
          {on ? "Switch room off…" : "Switch room on…"}
        </Button>
      </div>
      <ReviewDialog
        open={review}
        onOpenChange={setReview}
        controller={controller}
        title={on ? `Switch ${name} off?` : `Switch ${name} on?`}
        action={on ? "Switch it off" : "Switch it on"}
        items={[
          {
            change: { entityId: room.roomActiveEntity, value: !on },
            label: `${name} room status`,
            before: on ? "On" : "Off",
            after: on ? "Off" : "On",
          },
        ]}
        note={
          on
            ? `Nothing growing in ${name}? Watering, refills and alerts stop until you switch it back on. Only a hardware hold (CS-301) still shows.`
            : "Back on within a day, it carries on where it was. After longer, it starts a fresh run, and its daily counters and learned phase state reset."
        }
      />
    </>
  );
}

/** The button for the room's watering switch, its engine switch. Off, the controller opens no valve in
 * the room but keeps reading the probes and following the phases. Hidden without an engine switch. */
export function WateringSwitch({
  controller,
  variant = "outline",
}: {
  controller: Controller;
  variant?: "outline" | "light" | "on-band";
}) {
  const [review, setReview] = useState(false);
  const { engine, room } = controller.room;
  if (!engine.entityId) return null;
  const on = engine.enabled;
  // Back on only once the controller has taken on a saved setup change: switched on before, it
  // holds the room until watering is cycled off again.
  const wait = on ? null : setupWait(controller.states, room);
  return (
    <>
      <Button
        variant={variant}
        disabled={!writable(controller, engine.entityId) || !!wait}
        title={wait ? `Waits for the controller to take on the saved change: ${wait}.` : undefined}
        onClick={() => setReview(true)}
      >
        {on ? "Switch watering off…" : "Switch watering on…"}
      </Button>
      <ReviewDialog
        open={review}
        onOpenChange={setReview}
        controller={controller}
        title={on ? `Switch ${room.name}’s watering off?` : `Switch ${room.name}’s watering on?`}
        action={on ? "Switch it off" : "Switch it on"}
        items={[
          {
            change: { entityId: engine.entityId, value: !on },
            label: `${room.name} watering`,
            before: on ? "On" : "Off",
            after: on ? "Off" : "On",
          },
        ]}
        note={
          on
            ? "Off, the controller opens no valve in this room and stops a running shot within a few seconds. A refill under way stops too, and none starts. It keeps reading the probes and following the phases. It is not an emergency stop. Use the installation’s physical shut-off for that."
            : "On, the controller waters this room by its targets again."
        }
      />
    </>
  );
}

/** Every zone of the room at once, in the zones' heading, as Home Assistant's entities card has
 * its header toggle: on while any zone is on. Switching it reviews switching every zone the same
 * way, a zone paused on purpose included; each zone keeps its own switch in its details. */
export function AllZonesSwitch({ controller }: { controller: Controller }) {
  const { zones } = controller.room;
  const state = allZones(zones);
  const enable = state.checked === false;
  const items = allZonesChanges(zones, enable);
  const connected = ["live", "demo"].includes(controller.connection);
  // The review keeps what it was opened with: its own writes move the zones under it.
  const [review, setReview] = useState(false);
  const [opened, setOpened] = useState({ enable, items });
  return (
    <span className="all-zones" data-all-zones={state.checked ?? "unknown"}>
      <span className="all-zones-count">
        {state.checked === null ? "Zones unavailable" : `${state.on} of ${state.known} zones on`}
      </span>
      <button
        type="button"
        role="switch"
        className="switch"
        aria-checked={state.checked === true}
        aria-label={`Every zone in ${controller.room.room.name}`}
        disabled={!connected || !items.length}
        onClick={() => {
          setOpened({ enable, items });
          setReview(true);
        }}
      >
        <span className="switch-thumb" aria-hidden="true" />
      </button>
      <ReviewDialog
        open={review}
        onOpenChange={setReview}
        controller={controller}
        title={opened.enable ? "Switch every zone on?" : "Pause every zone?"}
        action={opened.enable ? "Switch them on" : "Pause them"}
        items={opened.items}
        note={
          opened.enable
            ? "Every zone is switched on, including any you had paused. The controller waters them from its next check."
            : "Paused, a zone gets no water, not even a rescue shot. Switch them back on here, or one at a time from each zone."
        }
      />
    </span>
  );
}

/** Calm, page-independent reminder that the selected room is off, with its switch unless the
 * page has one of its own (the Overview's heading). */
export function RoomOffBanner({ controller }: { controller: Controller }) {
  if (!controller.roomId || controller.room.roomActive) return null;
  return (
    <div className="room-off-banner" role="status">
      <Power size={18} aria-hidden="true" />
      <div>
        <strong>Room off. No irrigation, no alerts.</strong>
        <p>
          Nothing is growing in {controller.room.room.name}. Readings are still shown, but the
          controller won’t water this room or refill its reservoir. Only a hardware hold (CS-301)
          still shows.
        </p>
      </div>
      <RoomPower controller={controller} />
    </div>
  );
}

/** One thing the controller works out for the room, on or off: what it does, and its switch, which
 * reviews the change before it applies. Hidden when the controller has no such switch. */
export function RoomSwitch({
  controller,
  entityId,
  enabled,
  name,
  children,
  note,
  after,
}: {
  controller: Controller;
  entityId: string | null;
  enabled: boolean | null;
  /** "Auto setpoints". */
  name: string;
  children: ReactNode;
  /** What switching it does, for the review: [off to on, on to off]. */
  note: [string, string];
  /** Under it, while it is on: what it has worked out. */
  after?: ReactNode;
}) {
  const [review, setReview] = useState(false);
  // The review keeps what it was opened with: its own write moves the switch under it.
  const [on, setOn] = useState(false);
  if (!entityId) return null;
  const room = controller.room.room.name;
  // "EC stacking" keeps its capitals; "Auto setpoints" loses its one in a sentence.
  const lower = name.charAt(0) === "A" ? name.charAt(0).toLowerCase() + name.slice(1) : name;
  return (
    <li className="room-switch" data-room-switch={name}>
      <div>
        <h3>{name}</h3>
        <p>{children}</p>
      </div>
      <button
        type="button"
        role="switch"
        className="switch"
        aria-checked={enabled === true}
        aria-label={`${name} in ${room}`}
        title={enabled === null ? "Unavailable in Home Assistant now" : undefined}
        disabled={!writable(controller, entityId)}
        onClick={() => {
          setOn(enabled === true);
          setReview(true);
        }}
      >
        <span className="switch-thumb" aria-hidden="true" />
      </button>
      {after}
      <ReviewDialog
        open={review}
        onOpenChange={setReview}
        controller={controller}
        title={on ? `Turn ${lower} off?` : `Turn ${lower} on?`}
        action={on ? "Turn it off" : "Turn it on"}
        items={[
          {
            change: { entityId, value: !on },
            label: `${room} ${lower}`,
            before: on ? "On" : "Off",
            after: on ? "Off" : "On",
          },
        ]}
        note={note[on ? 1 : 0]}
      />
    </li>
  );
}

/** What the controller works out for itself in the room, each with its switch: Auto setpoints, with
 * what it has learned about each zone on show, EC stacking and EC shot sizing. On 2 Nov 2026 a grow's
 * probes read bulk EC, about 0.6 against a target of 5, and every shot set to 5% went in at 2.5%, so
 * sizing by EC can be turned off. */
export function RoomSwitches({
  controller,
  zones,
}: {
  controller: Controller;
  /** The zones whose learning is shown: the one on show, or all of them. */
  zones: Zone[];
}) {
  const { autoSetpoints, ecStacking, ecShotSizing } = controller.room;
  const learned = zones.filter((zone) => zone.auto);
  if (!autoSetpoints.entityId && !ecStacking.entityId && !ecShotSizing.entityId && !learned.length)
    return null;
  return (
    <section className="sec" aria-labelledby="room-switches-title">
      <div className="sec-head">
        <h2 id="room-switches-title">What the controller works out for itself</h2>
      </div>
      <div className="card flush">
        <ul className="rows room-switches">
          <RoomSwitch
            controller={controller}
            {...autoSetpoints}
            name="Auto setpoints"
            note={[
              "The engine still fires every shot. Each zone’s peak target, Full saturation and maintenance trigger (marked Auto) follow what its probe shows, and can’t be changed by hand until it is turned off again. It can also raise a zone’s P1 EC target, up to its P2 EC target, so a ramp that has stopped taking water can hand over to P2. It pauses while a schedule runs.",
              "The engine still fires every shot. The targets Auto setpoints manages keep their current values until you change them.",
            ]}
            after={
              learned.length > 0 && (
                <div className="auto-zones">
                  {learned.map((zone) => (
                    <AutoZoneChip
                      key={zone.id}
                      status={zone.auto!}
                      name={zones.length > 1 ? zone.name : undefined}
                      relearn={{ controller, zoneId: zone.id, zoneName: zone.name }}
                    />
                  ))}
                </div>
              )
            }
          >
            Learns how full each zone really gets, and keeps its peak and trigger within reach. Turn
            it off to set those two yourself.
          </RoomSwitch>
          <RoomSwitch
            controller={controller}
            {...ecStacking}
            name="EC stacking"
            note={[
              "In P2 the controller sets each zone’s maintenance trigger 1 point lower while its settled substrate EC is under 90% of its P2 EC target, so less water lets EC build, and 1 point higher while it is over 110%, so more water dilutes it. From 90% to 110% the trigger is as set. It moves 1 point at a time, at most every 30 minutes, and each grow-day starts from the trigger as set.",
              "No new moves. A move already made today stays until lights-on, when each zone’s maintenance trigger is back where it is set.",
            ]}
          >
            Moves the maintenance trigger a point at a time during P2, to bring root-zone EC to its
            target.
          </RoomSwitch>
          <RoomSwitch
            controller={controller}
            {...ecShotSizing}
            name="EC shot sizing"
            note={[
              "The controller sizes ramp and maintenance shots by the root-zone EC against the phase’s EC target: halved under half of it, 70% under 0.8 times it, 1.2 times over it, 1.5 times over 1.2 times it, and doubled over 1.5 times it, to dilute. Each shot size on Today says what it goes in at. A ramp relearning its peak (Relearn peak) goes in at full size, as set, either way.",
              "Ramp and maintenance shots go in at the size they are set to, whatever the root-zone EC reads. For probes whose EC reads far from the substrate’s, such as bulk EC against pore-water targets. The EC flushes, dilution shots and the ramp’s EC check carry on.",
            ]}
          >
            Makes shots smaller while EC reads well under its target, and bigger while it reads
            over.
          </RoomSwitch>
        </ul>
      </div>
    </section>
  );
}

const STATE_CLASS: Record<AutoSetpointStatus["state"], string> = {
  tracking: "status-good",
  learning: "status-good",
  frozen: "status-paused",
  off: "status-neutral",
  unavailable: "status-neutral",
};
/** Per-zone supervisor status: state (and why it is frozen), learned peak with its Relearn peak, last
 * change. */
export function AutoZoneChip({
  status,
  name,
  relearn,
}: {
  status: AutoSetpointStatus;
  name?: string;
  /** Where Relearn peak asks for this zone; none, no button. */
  relearn?: { controller: Controller; zoneId: number; zoneName: string };
}) {
  const hold = autoHoldText(status),
    reason = autoFrozenReason(status);
  return (
    <div className="auto-chip" data-auto-state={status.state} title={autoStatusText(status)}>
      <Badge className={STATE_CLASS[status.state]}>
        <span className="status-dot" />
        {name ? `${name}: ` : ""}
        {autoStateLabel(status.state)}
      </Badge>
      {reason && (
        <span>
          Frozen because <b>{reason}</b>
        </span>
      )}
      <span>
        Learned peak <b>{learnedPeakText(status)}</b>
        {hold ? ` (${hold})` : ""}
      </span>
      {relearn && <RelearnPeak {...relearn} status={status} />}
      <span>
        Last change <b>{status.lastChange ?? "none yet"}</b>
      </span>
      {status.state === "tracking" && status.drybackNote && (
        <span>
          Tonight <b>{typeset(status.drybackNote)}</b>
        </span>
      )}
    </div>
  );
}
export function AutoBadge() {
  return (
    <span className="badge" title="Managed by Auto setpoints">
      Auto
    </span>
  );
}
