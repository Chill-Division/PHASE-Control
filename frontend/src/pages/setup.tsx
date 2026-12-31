import { useLayoutEffect, useEffect, useState } from "react";
import { Plus, RefreshCw, RotateCcw, Trash2 } from "lucide-react";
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
import { Empty } from "@/components/dashboard";
import { DraftBand } from "@/components/draft-band";
import { MappingPicker } from "@/components/mapping-picker";
import { PageHead } from "@/components/page-head";
import { PlumbingDiagram, SHARED_VALVE } from "@/components/plumbing-diagram";
import { WateringSwitch } from "@/components/room-controls";
import { RoomTests } from "@/components/room-tests";
import { SetupGroup } from "@/components/setup-group";
import { SizingField, SubstratePresetPicker } from "@/components/zone-sizing";
import type { Controller } from "@/lib/types";
import { reviewValue, sizingError } from "@/lib/units";
import {
  PLUMBING_HINTS,
  PLUMBING_LABELS,
  PLUMBING_LAYOUTS,
  hardwareForLayout,
  isPlumbingLayout,
  oneValve,
  plumbingErrors,
  plumbingUses,
  type PlumbingLayout,
} from "@/lib/plumbing";
import { errorText } from "@/lib/utils";
import { BATCH_SWITCH_KEYS, DOSER_KEYS } from "@/lib/feed";
import { changesSwitches, setupChanges } from "@/lib/setup-changes";
import { mappingWords, plumbingTitle, reservoirWords, zoneGap, zoneWords } from "@/lib/setup-words";
import { engineFlag } from "@/lib/room-mode";
import type { SetupCandidate, SetupDocument, SetupRoom, SetupZone } from "@/lib/operator-types";
import "./setup.css";

// A probe can give three EC readings, and they differ a lot. The EC targets are pore-water EC (the
// Athena Handbook's Substrate EC), and so is what the controller compares the feed with: a bulk EC
// reads lower, so it would shrink shots and never dilute.
const EC_HINT = "Pore-water EC (pwEC), not bulk EC.";
const EC_CHOOSING =
  "Pore-water EC (pwEC) is what the EC targets are written in, and an estimated pwEC is fine. " +
  "Bulk EC and a raw conductivity read lower, and lower still as the substrate dries. If that’s " +
  "all a probe gives, leave EC unmapped.";

function newZone(id: number): SetupZone {
  return {
    id,
    name: "Zone " + id,
    active: true,
    valve: "",
    vwc_sensors: [],
    ec_sensors: [],
    plant_count: 1,
    substrate_volume: 3.2,
    drippers_per_plant: 1,
    dripper_flow_rate: 4,
  };
}
const hardwareFields = [
  ["pump_switch", "Room pump", "switch"],
  ["main_line_switch", "Main-line valve", "switch"],
] as const;
/** The reservoir and dosers a room's nutrient batches use; the controller app switches these. */
const reservoirFields: [string, string, string][] = [
  ["reservoir_distance_sensor", "Reservoir level sensor", "distance"],
  ["fresh_water_switch", "Fresh-water solenoid", "switch"],
  ["recirc_switch", "Recirculation solenoid", "switch"],
  ...DOSER_KEYS.map((key, i): [string, string, string] => [key, `Doser ${i + 1}`, "switch"]),
];
const SIZES = [
  "plant_count",
  "substrate_volume",
  "drippers_per_plant",
  "dripper_flow_rate",
] as const;
export function Setup({
  controller,
  onDirtyChange,
}: {
  controller: Controller;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const [data, setData] = useState<SetupDocument | null>(null),
    [draft, setDraft] = useState<SetupRoom | null>(null);
  const [original, setOriginal] = useState<SetupRoom | null>(null),
    [isNew, setIsNew] = useState(false);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const [review, setReview] = useState<"save" | "remove" | null>(null),
    [confirmName, setConfirmName] = useState("");
  const dirty = !!draft && (isNew || JSON.stringify(draft) !== JSON.stringify(original));
  const connected = ["live", "demo"].includes(controller.connection);
  useLayoutEffect(() => {
    onDirtyChange(dirty);
    return () => onDirtyChange(false);
  }, [dirty, onDirtyChange]);
  function selectRoom(room: SetupRoom | undefined) {
    setIsNew(false);
    setOriginal(room ? structuredClone(room) : null);
    setDraft(room ? structuredClone(room) : null);
    setError("");
    setNotice("");
  }
  async function load(selectId?: string) {
    setBusy(true);
    setError("");
    try {
      const result = await controller.operator<SetupDocument>("setup_read");
      if (result.api_version !== 1 || !Array.isArray(result.rooms))
        throw new Error("Update the PHASE Control integration to set rooms up here.");
      setData(result);
      const room =
        result.rooms.find((r) => r.entry_id === (selectId || draft?.entry_id)) ||
        result.rooms.find((r) => r.prefix === controller.room.room.prefix && r.active) ||
        result.rooms.find((r) => r.active) ||
        result.rooms[0];
      selectRoom(room);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    if (!data && connected) void load();
  }, [controller.connection]);
  function addRoom() {
    const room: SetupRoom = {
      entry_id: "",
      revision: 0,
      room_name: "",
      prefix: "",
      slug: "",
      active: true,
      num_zones: 1,
      active_zone_ids: [1],
      zones: [newZone(1)],
      hardware: {},
      plumbing: "",
      safety: { ready: true, blockers: [] },
    };
    setIsNew(true);
    setOriginal(null);
    setDraft(room);
    setNotice("");
    setError("");
  }
  function editZone(id: number, patch: Partial<SetupZone>) {
    if (draft)
      setDraft({ ...draft, zones: draft.zones.map((z) => (z.id === id ? { ...z, ...patch } : z)) });
  }
  function candidates(kind: string) {
    return (data?.candidates || [])
      .filter((c) => (kind === "switch" ? c.domain === "switch" : c.domain === "sensor"))
      .sort((a, b) => {
        const preferred = (c: SetupCandidate) =>
          kind === "distance"
            ? (/^(mm|cm|m)$/i.test(c.unit) ? 2 : 0) +
              (/distance|ultrasonic|level/i.test(c.name) ? 1 : 0)
            : kind === "vwc"
              ? (c.unit === "%" ? 2 : 0) + (/vwc|moisture|water.content/i.test(c.name) ? 1 : 0)
              : kind === "ec"
                ? // Pore-water EC first, as the targets are written in it; a probe's bulk EC and
                  // raw conductivity after any other EC.
                  (/mS\/cm|dS\/m|µS\/cm|uS\/cm/i.test(c.unit) ? 2 : 0) +
                  (/pw\s*ec|pore/i.test(c.name) ? 2 : /\bec\b/i.test(c.name) ? 1 : 0) -
                  (/bulk|conductivity/i.test(c.name) ? 1 : 0)
                : 0;
        return preferred(b) - preferred(a) || a.name.localeCompare(b.name);
      });
  }
  const activeZones = draft?.zones.filter((z) => z.active) || [],
    archivedZones = draft?.zones.filter((z) => !z.active) || [];
  // An integration from before declared plumbing neither stores nor checks it: ask nothing.
  const asksPlumbing = !!data?.capabilities.plumbing;
  // What the room declared; else, for a room from before the question existed, what its SAVED
  // switches imply. Never the draft's switches: clearing the pump of a pumped room must raise
  // an error, not quietly turn the room into a tent. A new room has no answer until one is given.
  const plumbing = !asksPlumbing
    ? ""
    : draft?.plumbing || (isNew ? "" : original?.plumbing_inferred || "");
  const plumbingConfirmed = !asksPlumbing || isNew || !!draft?.plumbing;
  // One valve waters every zone: it is mapped once, on every zone.
  const shared = oneValve(plumbing);
  const zoneValves = new Set(activeZones.map((z) => z.valve));
  const sharedValve = shared && zoneValves.size === 1 ? [...zoneValves][0] : "";
  const errors: string[] = [];
  if (draft) {
    if (asksPlumbing && draft.active) {
      if (!plumbing) errors.push("Choose how this room is plumbed.");
      errors.push(...plumbingErrors(plumbing, draft.hardware));
    }
    if (!draft.room_name.trim()) errors.push("Name the room.");
    if (!draft.zones.length) errors.push("Add a zone.");
    if (shared) {
      if (activeZones.some((z) => !z.name.trim())) errors.push("Every active zone needs a name.");
      if (activeZones.length && !sharedValve) errors.push("Choose the valve for every zone.");
    } else {
      if (activeZones.some((z) => !z.name.trim() || !z.valve))
        errors.push("Every active zone needs a name and valve.");
      const valves = activeZones.map((z) => z.valve).filter(Boolean);
      if (new Set(valves).size !== valves.length)
        errors.push("Each active zone must use a distinct valve.");
    }
    // As the integration checks them (setup_api.py): every batch switch is its own.
    const batch = BATCH_SWITCH_KEYS.map((key) => draft.hardware[key]).filter(
      (id): id is string => typeof id === "string" && !!id,
    );
    if (new Set(batch).size !== batch.length)
      errors.push(
        "Each doser and the fresh-water and recirculation solenoids need a switch of their own.",
      );
    const watering = new Set([
      draft.hardware.pump_switch,
      draft.hardware.main_line_switch,
      ...draft.zones.map((z) => z.valve),
    ]);
    if (batch.some((id) => watering.has(id)))
      errors.push(
        "A doser or reservoir solenoid cannot also be the pump, mainline or a zone valve.",
      );
    if (
      activeZones.some(
        (z) =>
          !Number.isInteger(z.plant_count) ||
          z.plant_count < 1 ||
          !!sizingError(z.substrate_volume ?? NaN, "substrate_volume") ||
          !Number.isFinite(z.drippers_per_plant) ||
          Number(z.drippers_per_plant) < 1 ||
          !!sizingError(z.dripper_flow_rate ?? NaN, "dripper_flow_rate"),
      )
    )
      errors.push("Enter valid plant counts, pot volumes and dripper sizing.");
  }
  // What saving changes, as the integration will store it (names trimmed, the plumbing sent or
  // kept) and in the words its logbook records: the review lists these, not the whole room.
  const changes =
    draft && original && !isNew
      ? setupChanges(original, {
          ...draft,
          room_name: draft.room_name.trim(),
          zones: draft.zones.map((z) => ({ ...z, name: z.name.trim() })),
          plumbing: asksPlumbing && plumbing ? plumbing : original.plumbing,
        })
      : [];
  // Only a change that maps a switch differently needs watering off to save; a sensor, a name or a
  // size saves with watering on.
  const switching =
    !!draft &&
    !!original &&
    !isNew &&
    changesSwitches(original, {
      ...draft,
      plumbing: asksPlumbing && plumbing ? plumbing : original.plumbing,
    });
  // Home Assistant's check as it answered when the room was read, kept to what still reads on now
  // and in plain words, so switching watering off clears it here at once. What reads neither on nor
  // off keeps the integration's words, which say what to check.
  const blockers = (draft?.safety.blockers ?? []).flatMap((text) => {
    const entity = /^(\S+) must read OFF/.exec(text)?.[1];
    const state = entity ? controller.states[entity] : undefined;
    if (!entity || !state) return [text];
    if (state.state === "off") return [];
    if (state.state !== "on") return [text];
    const room = controller.rooms.find((item) => engineFlag(controller.states, item) === entity);
    const name = state.attributes.friendly_name;
    return [
      room
        ? room.prefix === draft?.prefix
          ? "Watering is on."
          : `Watering is on in ${room.name}, which shares this room’s hardware.`
        : `${typeof name === "string" && name ? `${name} (${entity})` : entity} is on.`,
    ];
  });
  // The room as it will be saved: what a new room's review shows, and an existing room's on request.
  const wholeRoom = (
    <ul className="rows setup-whole">
      {asksPlumbing && isPlumbingLayout(plumbing) && (
        <li>
          <strong>{PLUMBING_LABELS[plumbing]}</strong>
          <code>
            {[draft?.hardware.pump_switch, draft?.hardware.main_line_switch]
              .filter(Boolean)
              .join(", ") || "Each zone is its one switch"}
          </code>
        </li>
      )}
      {reservoirFields.some(([key]) => draft?.hardware[key]) && (
        <li>
          <strong>{reservoirWords(draft!.hardware)}</strong>
          <code>
            {reservoirFields
              .filter(([key]) => draft?.hardware[key])
              .map(([key]) => draft?.hardware[key])
              .join(", ")}
          </code>
        </li>
      )}
      {activeZones.map((z) => (
        <li key={z.id}>
          <strong>{z.name}</strong>
          <span>
            {z.plant_count} plants × {reviewValue(z.substrate_volume ?? NaN, "substrate_volume")},{" "}
            {z.drippers_per_plant} × {reviewValue(z.dripper_flow_rate ?? NaN, "dripper_flow_rate")}{" "}
            each
          </span>
          <code>{[z.valve, ...z.vwc_sensors, ...z.ec_sensors].filter(Boolean).join(", ")}</code>
        </li>
      ))}
    </ul>
  );
  async function save() {
    if (!draft || !review) return;
    setBusy(true);
    setError("");
    try {
      const result = await controller.operator<{ entry_id: string }>(
        review === "remove" ? "setup_remove" : isNew ? "setup_create" : "setup_save",
        review === "remove"
          ? {
              entry_id: draft.entry_id,
              expected_revision: draft.revision,
              confirm_name: confirmName,
            }
          : {
              entry_id: draft.entry_id,
              expected_revision: draft.revision,
              room_name: draft.room_name,
              active: draft.active,
              zones: draft.zones,
              hardware: draft.hardware,
              ...(asksPlumbing && plumbing ? { plumbing } : {}),
            },
      );
      setReview(null);
      await load(result.entry_id);
      await controller.refresh();
      setNotice(
        review === "remove"
          ? "Archived. Home Assistant keeps everything about it, so it can come back."
          : "Saved in Home Assistant. The controller picks it up within a minute. If you switched watering off to save it, check the room below before switching it back on.",
      );
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  const engineConfig = Object.values(controller.states).find(
    (e) => e.entity_id.endsWith("engine_config") && e.attributes.prefix === draft?.prefix,
  );
  const heartbeat = Object.values(controller.states).find(
    (e) => e.entity_id === "sensor.crop_steering_" + draft?.prefix + "ai_heartbeat",
  );
  const confirmedRevision = Number(heartbeat?.attributes.setup_revision);
  const mappingConfirmed =
    !isNew && draft && Number.isFinite(confirmedRevision) && confirmedRevision >= draft.revision;
  // Rooms the bar at the top doesn't list: archived, or not published by Home Assistant yet.
  const others = (data?.rooms ?? []).filter(
    (room) =>
      room.entry_id !== draft?.entry_id &&
      (!room.active || !controller.rooms.some((listed) => listed.prefix === room.prefix)),
  );
  const unmapped = [
    ...hardwareFields
      .filter(([key]) => plumbingUses(plumbing, key) && !draft?.hardware[key])
      .map(([key]) => (key === "pump_switch" ? "The pump" : "The main line")),
    ...(shared && !sharedValve ? ["The valve"] : []),
    ...(shared ? [] : activeZones.filter((z) => !z.valve).map((z) => `${z.name}’s valve`)),
  ];
  const zoneChanged = (zone: SetupZone) =>
    !isNew &&
    JSON.stringify(zone) !== JSON.stringify(original?.zones.find((z) => z.id === zone.id));
  const zoneWrong = (zone: SetupZone) =>
    !Number.isInteger(zone.plant_count) ||
    zone.plant_count < 1 ||
    !!sizingError(zone.substrate_volume ?? NaN, "substrate_volume") ||
    !(Number(zone.drippers_per_plant) >= 1) ||
    !!sizingError(zone.dripper_flow_rate ?? NaN, "dripper_flow_rate");
  const reservoirChanged = reservoirFields.some(
    ([key]) => (draft?.hardware[key] || "") !== (original?.hardware[key] || ""),
  );
  const changed = <span className="pill">Changed</span>;
  // Watering is what stands in the way, and this room's own: the button for that comes first.
  const wateringOn = switching && blockers.some((text) => text === "Watering is on.");
  return (
    <div className="page setup-page">
      <div className="setup-top">
        <PageHead title={isNew ? "A new room" : "Rooms & hardware"}>
          {isNew
            ? "Name it, say how it’s plumbed, then pick each part from what’s already in Home Assistant."
            : `What ${draft?.room_name || "each room"} is plumbed with, and which switch and probe is which.`}
        </PageHead>
        {error && (
          <p className="callout" data-tone="critical" role="alert">
            {error}
          </p>
        )}
        {notice && !dirty && (
          <p className="callout" role="status">
            {notice}
          </p>
        )}
        {!data ? (
          <section className="card">
            <Empty
              title={busy ? "Reading the set-up" : "Set-up isn’t available"}
              detail={
                busy
                  ? "It’s read from Home Assistant."
                  : "It needs a Home Assistant administrator and the current PHASE Control integration."
              }
              action={
                busy ? undefined : (
                  <Button disabled={!connected} onClick={() => void load()}>
                    <RefreshCw aria-hidden="true" /> Try again
                  </Button>
                )
              }
            />
          </section>
        ) : !draft ? (
          <section className="card">
            <Empty
              title="Set up your first room"
              detail="Say how it’s plumbed, then pick its pump, valves and probes from what’s already in Home Assistant."
              action={
                <Button disabled={!data.capabilities.create || !connected} onClick={addRoom}>
                  <Plus aria-hidden="true" /> Add a room
                </Button>
              }
            />
          </section>
        ) : (
          <>
            {!draft.active && (
              <div className="callout setup-archived" data-tone="info">
                <p>
                  <strong>{draft.room_name} is archived.</strong> Its entities and history are kept.
                </p>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => setDraft({ ...draft, active: true })}
                >
                  <RotateCcw aria-hidden="true" /> Restore room
                </Button>
              </div>
            )}
            <section className="card flush" aria-labelledby="setup-plumbing-title">
              <div className="setup-plumbing">
                <div className="chart-head">
                  <div>
                    <h2 id="setup-plumbing-title">{plumbingTitle(plumbing)}</h2>
                    <p data-mapping={mappingConfirmed ? "confirmed" : "pending"}>
                      {mappingWords(unmapped, {
                        confirmed: !!mappingConfirmed,
                        fresh: isNew,
                        published: !!engineConfig,
                      })}
                    </p>
                  </div>
                </div>
                <PlumbingDiagram draft={draft} plumbing={plumbing} />
              </div>
              {!plumbingConfirmed && isPlumbingLayout(plumbing) && (
                <div className="setup-confirm">
                  <p>
                    This room was set up before it could say how it’s plumbed. Its switches look
                    like <strong>{PLUMBING_LABELS[plumbing].toLowerCase()}</strong>, and the
                    controller goes by them until you confirm it.
                  </p>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => setDraft({ ...draft, plumbing })}
                  >
                    That’s right
                  </Button>
                </div>
              )}
              <div className="card-foot setup-shared">
                <div className="fields">
                  <div className="field">
                    <Label htmlFor="room-name">Room name</Label>
                    <Input
                      id="room-name"
                      value={draft.room_name}
                      disabled={busy}
                      onChange={(e) => setDraft({ ...draft, room_name: e.target.value })}
                      placeholder="Flower room"
                    />
                  </div>
                  {asksPlumbing && (
                    <div className="field setup-layout">
                      <Label htmlFor="room-plumbing">How is this room plumbed?</Label>
                      <select
                        id="room-plumbing"
                        disabled={busy}
                        value={isPlumbingLayout(plumbing) ? plumbing : ""}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            plumbing: e.target.value,
                            hardware: hardwareForLayout(e.target.value, draft.hardware),
                          })
                        }
                      >
                        {!isPlumbingLayout(plumbing) && <option value="">Choose…</option>}
                        {(Object.keys(PLUMBING_LAYOUTS) as PlumbingLayout[]).map((name) => (
                          <option key={name} value={name}>
                            {PLUMBING_LABELS[name]}
                          </option>
                        ))}
                      </select>
                      <small>
                        {isPlumbingLayout(plumbing)
                          ? PLUMBING_HINTS[plumbing]
                          : "If water only comes out while a pump is running, the room has a pump."}
                      </small>
                    </div>
                  )}
                  {hardwareFields
                    .filter(([key]) => plumbingUses(plumbing, key))
                    .map(([key, label, kind]) => (
                      <MappingPicker
                        key={key}
                        label={label}
                        values={
                          typeof draft.hardware[key] === "string"
                            ? [String(draft.hardware[key])]
                            : []
                        }
                        candidates={candidates(kind)}
                        disabled={busy}
                        onChange={(values) =>
                          setDraft({
                            ...draft,
                            hardware: { ...draft.hardware, [key]: values[0] || "" },
                          })
                        }
                      />
                    ))}
                  {shared && (
                    <MappingPicker
                      label={SHARED_VALVE}
                      values={sharedValve ? [sharedValve] : []}
                      candidates={candidates("switch")}
                      disabled={busy}
                      onChange={(values) =>
                        setDraft({
                          ...draft,
                          zones: draft.zones.map((z) =>
                            z.active ? { ...z, valve: values[0] || "" } : z,
                          ),
                        })
                      }
                    />
                  )}
                </div>
                {asksPlumbing && (
                  <p className="source">
                    A room whose switches stop matching how it’s plumbed is held, rather than
                    watered with a valve open and no pump.
                    {!isNew && ` Revision ${draft.revision}.`}
                  </p>
                )}
              </div>
            </section>
          </>
        )}
      </div>
      {data && draft && (
        <>
          {!isNew && draft.active && original && (
            <RoomTests
              key={draft.entry_id}
              controller={controller}
              shared={oneValve(original.plumbing || original.plumbing_inferred)}
              zones={original.zones
                .filter((z) => z.active)
                .map((z) => ({
                  id: z.id,
                  name: z.name,
                  plants: z.plant_count,
                  drippers: z.drippers_per_plant ?? NaN,
                  flowLph: z.dripper_flow_rate ?? NaN,
                }))}
              why={
                !connected
                  ? "Connect to Home Assistant to run a test."
                  : draft.prefix !== controller.room.room.prefix
                    ? `A test runs in the room on show. Pick ${draft.room_name} at the top to test it.`
                    : dirty
                      ? "Save or discard your changes first. A test runs on what’s saved."
                      : null
              }
            />
          )}
          <section className="sec" aria-labelledby="setup-zones-title">
            <div className="sec-head">
              <h2 id="setup-zones-title">Zones</h2>
              <Button
                size="sm"
                variant="outline"
                disabled={
                  busy ||
                  Math.max(0, ...draft.zones.map((z) => z.id)) >= (data.limits.max_zones || 24)
                }
                onClick={() => {
                  const id = Math.max(0, ...draft.zones.map((z) => z.id)) + 1;
                  const zone = { ...newZone(id), ...(shared ? { valve: sharedValve } : {}) };
                  setDraft({ ...draft, zones: [...draft.zones, zone] });
                }}
              >
                <Plus aria-hidden="true" /> Add zone
              </Button>
              <p>
                {shared
                  ? "One valve waters every zone at once. Each still has its own probes and sizing."
                  : "Each has its own valve, probes and sizing. Open one to change it."}
              </p>
            </div>
            <div className="card flush">
              {activeZones.map((zone) => {
                const gap = zoneGap(zone, shared);
                const altered = zoneChanged(zone);
                return (
                  <SetupGroup
                    key={zone.id}
                    id={`zone-${zone.id}`}
                    name={zone.name || `Zone ${zone.id}`}
                    says={zoneWords(zone)}
                    open={isNew || altered || zoneWrong(zone)}
                    pill={
                      gap ? (
                        <span className="pill" data-tone={gap.fault ? "fault" : "warn"}>
                          {gap.text}
                        </span>
                      ) : altered ? (
                        changed
                      ) : undefined
                    }
                  >
                    <div className="fields">
                      <div className="field">
                        <Label htmlFor={`zone-${zone.id}-name`}>Name</Label>
                        <Input
                          id={`zone-${zone.id}-name`}
                          aria-label={"Zone " + zone.id + " name"}
                          value={zone.name}
                          disabled={busy}
                          onChange={(e) => editZone(zone.id, { name: e.target.value })}
                        />
                      </div>
                      {!shared && (
                        <MappingPicker
                          label={zone.name + " valve"}
                          name="Valve"
                          values={[zone.valve]}
                          candidates={candidates("switch")}
                          disabled={busy}
                          onChange={(v) => editZone(zone.id, { valve: v[0] || "" })}
                        />
                      )}
                      <MappingPicker
                        label={zone.name + " VWC probes"}
                        name="Moisture probes"
                        values={zone.vwc_sensors}
                        multiple
                        candidates={candidates("vwc")}
                        disabled={busy}
                        onChange={(v) => editZone(zone.id, { vwc_sensors: v })}
                      />
                      <MappingPicker
                        label={zone.name + " EC probes"}
                        name="EC probes"
                        values={zone.ec_sensors}
                        multiple
                        hint={EC_HINT}
                        choosing={EC_CHOOSING}
                        candidates={candidates("ec")}
                        disabled={busy}
                        onChange={(v) => editZone(zone.id, { ec_sensors: v })}
                      />
                      <SubstratePresetPicker
                        key={draft.entry_id + ":" + zone.id}
                        id={"zone-" + zone.id + "-substrate-preset"}
                        volumeFieldId={"zone-" + zone.id + "-substrate_volume"}
                        litres={zone.substrate_volume ?? NaN}
                        disabled={busy}
                        onPick={(litres) => editZone(zone.id, { substrate_volume: litres })}
                      />
                      {SIZES.map((key) =>
                        key === "substrate_volume" || key === "dripper_flow_rate" ? (
                          <SizingField
                            key={key}
                            id={"zone-" + zone.id + "-" + key}
                            sizingKey={key}
                            value={zone[key] ?? NaN}
                            disabled={busy}
                            onChange={(metric) => editZone(zone.id, { [key]: metric })}
                          />
                        ) : (
                          <div key={key} className="field">
                            <Label htmlFor={"zone-" + zone.id + "-" + key}>
                              {key === "plant_count" ? "Plants" : "Drippers"}
                            </Label>
                            <div className="unit-input">
                              <Input
                                id={"zone-" + zone.id + "-" + key}
                                type="number"
                                inputMode="numeric"
                                min={1}
                                max={key === "plant_count" ? 1000 : 20}
                                step={1}
                                disabled={busy}
                                value={Number.isFinite(zone[key]) ? zone[key] : ""}
                                onChange={(e) =>
                                  editZone(zone.id, {
                                    [key]: e.target.value === "" ? NaN : Number(e.target.value),
                                  })
                                }
                              />
                              {key === "drippers_per_plant" && <span>a plant</span>}
                            </div>
                          </div>
                        ),
                      )}
                    </div>
                    <div className="setup-zone-foot">
                      <p className="source">
                        {!zone.vwc_sensors.length &&
                          "With no moisture probe, this zone is still watered while the room is Steering. It gets the shots of a zone whose probe works, or else one maintenance-sized shot every 90 minutes, day and night. "}
                        {!zone.ec_sensors.length &&
                          "With no EC probe, this zone is steered by moisture alone. "}
                        Zone {zone.id} in Home Assistant, whatever it’s called.
                      </p>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={busy}
                        aria-label={`Remove ${zone.name || `zone ${zone.id}`}`}
                        onClick={() => editZone(zone.id, { active: false })}
                      >
                        <Trash2 aria-hidden="true" /> Remove zone
                      </Button>
                    </div>
                  </SetupGroup>
                );
              })}
              {!activeZones.length && <p className="setup-none">No zones. Add one to water it.</p>}
              {archivedZones.length > 0 && (
                <SetupGroup
                  id="archived-zones"
                  name="Removed"
                  says={`${archivedZones.length} ${archivedZones.length === 1 ? "zone" : "zones"}, kept with ${archivedZones.length === 1 ? "its" : "their"} history`}
                >
                  <ul className="rows setup-removed">
                    {archivedZones.map((z) => (
                      <li key={z.id}>
                        <strong>{z.name}</strong>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={busy}
                          onClick={() =>
                            editZone(z.id, {
                              active: true,
                              ...(shared ? { valve: sharedValve } : {}),
                            })
                          }
                        >
                          <RotateCcw aria-hidden="true" /> Restore zone
                          <span className="sr-only"> {z.name}</span>
                        </Button>
                      </li>
                    ))}
                  </ul>
                </SetupGroup>
              )}
            </div>
          </section>
          <section className="sec" aria-labelledby="setup-reservoir-title" data-setup-reservoir>
            <div className="sec-head">
              <h2 id="setup-reservoir-title">Reservoir and dosers</h2>
              <p>
                For a tank the controller fills and doses by itself. Leave it empty if you mix this
                room’s feed another way.
              </p>
            </div>
            <div className="card flush">
              <SetupGroup
                id="reservoir"
                name="Mapped"
                says={reservoirWords(draft.hardware)}
                open={!isNew && reservoirChanged}
                pill={!isNew && reservoirChanged ? changed : undefined}
              >
                <p className="setup-lead">
                  The level sensor reads the distance down to the water, and each doser is the
                  switch that powers it. What they do is set on Feed.
                </p>
                <div className="fields">
                  {reservoirFields.map(([key, label, kind]) => (
                    <MappingPicker
                      key={key}
                      label={label}
                      values={
                        typeof draft.hardware[key] === "string" ? [String(draft.hardware[key])] : []
                      }
                      candidates={candidates(kind)}
                      disabled={busy}
                      onChange={(values) =>
                        setDraft({
                          ...draft,
                          hardware: { ...draft.hardware, [key]: values[0] || "" },
                        })
                      }
                    />
                  ))}
                </div>
              </SetupGroup>
            </div>
          </section>
          {!isNew && (
            <section className="sec" aria-labelledby="setup-rooms-title">
              <div className="sec-head">
                <h2 id="setup-rooms-title">Rooms</h2>
              </div>
              <div className="card flush">
                <ul className="rows setting-rows setup-rooms">
                  <li className="setting-row">
                    <div>
                      <strong>Add a room</strong>
                      <p>Its pump, valves and probes have to be in Home Assistant already.</p>
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={!data.capabilities.create || dirty || busy || !connected}
                      onClick={addRoom}
                    >
                      <Plus aria-hidden="true" /> Add a room
                    </Button>
                  </li>
                  {others.map((room) => (
                    <li className="setting-row" key={room.entry_id}>
                      <div>
                        <strong>{room.room_name}</strong>
                        <p>
                          {room.active
                            ? "Set up, and not published by Home Assistant yet."
                            : "Archived."}
                        </p>
                      </div>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={dirty || busy}
                        onClick={() => {
                          selectRoom(room);
                          window.scrollTo({ top: 0 });
                        }}
                      >
                        Open<span className="sr-only"> {room.room_name}</span>
                      </Button>
                    </li>
                  ))}
                  {draft.active && (
                    <li className="setting-row">
                      <div>
                        <strong>Archive {draft.room_name}</strong>
                        <p>
                          It stops being a room here, and Home Assistant keeps everything about it.
                          Its watering and hardware have to be off.
                        </p>
                      </div>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={busy || dirty}
                        onClick={() => {
                          setError("");
                          setConfirmName("");
                          setReview("remove");
                        }}
                      >
                        Archive room…
                      </Button>
                    </li>
                  )}
                </ul>
              </div>
            </section>
          )}
        </>
      )}
      {dirty && draft && (
        <DraftBand
          title={
            errors.length
              ? errors.length === 1
                ? "One thing to sort out before it can be saved"
                : `${errors.length} things to sort out before it can be saved`
              : switching && blockers.length
                ? "This moves a switch, so watering has to be off first"
                : isNew
                  ? "This room isn’t saved yet"
                  : "Not saved yet"
          }
          actions={
            <>
              <Button
                variant="on-band"
                disabled={busy}
                onClick={() => {
                  if (isNew)
                    selectRoom(
                      data?.rooms.find((r) => r.prefix === controller.room.room.prefix) ??
                        data?.rooms[0],
                    );
                  else selectRoom(original || undefined);
                }}
              >
                Discard
              </Button>
              {!errors.length && wateringOn ? (
                <WateringSwitch controller={controller} variant="light" />
              ) : (
                <Button
                  variant="light"
                  disabled={
                    !!errors.length || busy || !connected || (switching && !!blockers.length)
                  }
                  onClick={() => {
                    setError("");
                    setReview("save");
                  }}
                >
                  Save
                </Button>
              )}
            </>
          }
        >
          {errors.length ? (
            errors.join(" ")
          ) : switching && blockers.length ? (
            <span data-switching>
              {blockers.join(" ")} A probe, a name or a size can change with watering on.
            </span>
          ) : isNew ? (
            "Saving it switches nothing on."
          ) : (
            "The controller goes on with what it has until you save."
          )}
        </DraftBand>
      )}
      <Dialog
        open={!!review}
        onOpenChange={(open) => {
          if (!open && !busy) setReview(null);
        }}
      >
        <DialogContent className="setup-review">
          <DialogHeader>
            <DialogTitle>
              {review === "remove"
                ? `Archive ${draft?.room_name}?`
                : isNew
                  ? `Save ${draft?.room_name}?`
                  : `Save ${changes.length === 1 ? "this change" : `these ${changes.length} changes`} to ${draft?.room_name}?`}
            </DialogTitle>
            <DialogDescription>
              {review === "remove"
                ? "It leaves the dashboard and the controller stops looking after it. Its history and set-up are kept, so it can be restored."
                : isNew
                  ? "Watering isn’t switched on, and no valve opens."
                  : "Home Assistant reloads the room for a moment. Watering isn’t switched on, and no valve opens."}
            </DialogDescription>
          </DialogHeader>
          {review === "remove" ? (
            <div className="field">
              <Label htmlFor="confirm-room-name">Type the room’s name to confirm</Label>
              <Input
                id="confirm-room-name"
                value={confirmName}
                onChange={(e) => setConfirmName(e.target.value)}
              />
            </div>
          ) : isNew ? (
            wholeRoom
          ) : (
            <>
              <ul className="setup-changes">
                {changes.map((line) => (
                  <li key={line}>{line.charAt(0).toUpperCase() + line.slice(1)}</li>
                ))}
              </ul>
              <details className="setup-all">
                <summary>The whole room as it will be saved</summary>
                {wholeRoom}
              </details>
            </>
          )}
          {error && (
            <p className="field-error" role="alert">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => setReview(null)}>
              Cancel
            </Button>
            <Button
              variant={review === "remove" ? "destructive" : "default"}
              disabled={
                busy || !connected || (review === "remove" && confirmName !== draft?.room_name)
              }
              onClick={() => void save()}
            >
              {busy ? "Saving…" : review === "remove" ? "Archive room" : "Save"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
