import type {
  Change,
  Choice,
  EntityState,
  LogEvent,
  Metric,
  Notice,
  Room,
  RoomStatus,
  RoomView,
  Setting,
  States,
  Zone,
} from "./types";
import { parseAutoSetpoints } from "./auto-setpoints";
import { readWaiting, type WaitingCondition } from "./waiting-for";
import { DRYBACK_UNIT, PHASE_GROUPS, settingWords } from "./setting-words";
import {
  ageText,
  controllerZoneLabel,
  holdWords,
  readHeartbeat,
  LEAK_WORDS,
  RECIRC_WORDS,
  leakHeld,
  recircHeld,
  RESTING,
  WATCHING_LABEL,
  zoneLabelWords,
  setHoldWords,
} from "./controller-health";
import { controllerAppMissing } from "./controller-app";
import { BATCH_SWITCH_KEYS } from "./feed";
import { readBatchStatus } from "./feed-status";
import { oneValve } from "./plumbing";
import { readProbes, readingTile } from "./probes";

const ROOT = "crop_steering_";
export const ZONE_PARAMETERS = new Set([
  "p1_target_vwc",
  "p2_vwc_threshold",
  "p2_shot_size",
  "p2_time_between_shots",
  "p1_initial_shot_size",
  "p1_shot_size_increment",
  "p1_maximum_shots",
  "p1_minimum_shots",
  "p1_additional_runoff",
  "p1_time_between_shots",
  "vegetative_dryback_target",
  "generative_dryback_target",
  "p0_maximum_wait_time",
  "p0_dryback_drop_percent",
  "p3_emergency_vwc_threshold",
  "p3_emergency_shot_size",
  "p3_time_between_shots",
  "max_daily_volume",
  "field_capacity",
  "maximum_ec",
  "watchdog_hours",
  "substrate_volume",
  "plant_count",
  "drippers_per_plant",
  "dripper_flow_rate",
]);
export const ROOM_PARAMETERS = new Set([
  "dripper_flow_rate",
  "lights_on_hour",
  "lights_off_hour",
  "max_shot_duration",
  "maximum_shot_duration",
  "pump_prime_time",
  "main_line_lead_time",
]);
export const emptyRoom: Room = {
  id: "",
  name: "No room discovered",
  prefix: "",
};
/** Room-only controller cap: a present canonical entity always shadows its legacy alias. */
export function roomDurationCapEntityId(
  states: States,
  room: Room,
  settings: Setting[] = [],
): string | undefined {
  return ["max_shot_duration", "maximum_shot_duration"]
    .map((suffix) => `number.${ROOT}${room.prefix}${suffix}`)
    .find((id) => !!states[id] || settings.some((field) => field.entityId === id));
}
export function numeric(entity?: EntityState): number | null {
  if (!entity || !entity.state.trim() || ["unknown", "unavailable"].includes(entity.state))
    return null;
  const value = Number(entity.state);
  return Number.isFinite(value) ? value : null;
}
export function readable(entity?: EntityState): boolean {
  return !!entity && !!entity.state.trim() && !["unknown", "unavailable"].includes(entity.state);
}
/** When a zone's manual override on a timer ends: its switch's `manual_override_expires_at` (the
 * integration sets it for a timed pause), epoch ms. Null while it is off, or on with no end. */
function overrideUntil(entity?: EntityState): number | null {
  if (boolean(entity) !== true) return null;
  const raw = entity!.attributes.manual_override_expires_at;
  const at = typeof raw === "string" ? Date.parse(raw) : NaN;
  return Number.isFinite(at) ? at : null;
}
function boolean(entity?: EntityState): boolean | null {
  return entity?.state === "on" ? true : entity?.state === "off" ? false : null;
}
export const roomActiveId = (room: Room) => `switch.${ROOT}${room.prefix}room_active`;
/** Off means nothing is growing: the engine neither irrigates nor alerts. A missing or
 * unreadable switch is never treated as off, so an unknown state cannot hide warnings. */
export function roomIsActive(states: States, room: Room): boolean {
  return states[roomActiveId(room)]?.state !== "off";
}
function lastIrrigation(entity: EntityState | undefined, now: number): Zone["lastIrrigation"] {
  const result: Zone["lastIrrigation"] = {
    entityId: entity?.entity_id || null,
    timestamp: null,
    issue: "No irrigation timestamp reported",
  };
  if (!entity) return result;
  if (!readable(entity)) return { ...result, issue: "Irrigation timestamp unavailable" };
  // Only a dated, timezone-aware event state proves when irrigation happened.
  // last_updated/last_changed describe publication, not irrigation. Old retained
  // event timestamps remain valid, even when there are no recent sensor updates.
  const parts = entity.state.match(
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/,
  );
  const timestamp = Date.parse(entity.state);
  const calendar = parts && new Date(`${parts[1]}-${parts[2]}-${parts[3]}T00:00:00Z`);
  if (
    !parts ||
    !Number.isFinite(timestamp) ||
    calendar?.getUTCFullYear() !== Number(parts[1]) ||
    (calendar?.getUTCMonth() ?? -1) + 1 !== Number(parts[2]) ||
    calendar?.getUTCDate() !== Number(parts[3]) ||
    Number(parts[4]) > 23 ||
    Number(parts[5]) > 59 ||
    Number(parts[6]) > 59
  )
    return { ...result, issue: "Invalid irrigation timestamp" };
  if (timestamp > now) return { ...result, issue: "Irrigation timestamp is in the future" };
  return { ...result, timestamp: new Date(timestamp).toISOString(), issue: null };
}
function title(value: string) {
  return value
    .replaceAll("_", " ")
    .replace(/\b\w/g, (s) => s.toUpperCase())
    .replace(/\bVwc\b/g, "VWC")
    .replace(/\bEc\b/g, "EC");
}
export function descriptor(states: States, room: Room): EntityState | undefined {
  if (!room.id) return undefined;
  return Object.values(states).find(
    (e) =>
      /^sensor\.crop_steering_.*engine_config$/.test(e.entity_id) &&
      e.attributes.prefix === room.prefix,
  );
}
export function discoverRooms(states: States): Room[] {
  const rooms: Room[] = [];
  // Each room's place in the order chosen in Settings, which its descriptor publishes.
  const places = new Map<string, number>();
  for (const entity of Object.values(states)) {
    if (!/^sensor\.crop_steering_.*engine_config$/.test(entity.entity_id)) continue;
    if (entity.attributes.active === false) continue;
    const { prefix, slug, num_zones, room_name, friendly_name, room_position } = entity.attributes;
    if (
      typeof prefix !== "string" ||
      !/^(?:[a-z0-9_]+_)?$/.test(prefix) ||
      !Number.isInteger(Number(num_zones)) ||
      Number(num_zones) < 1 ||
      Number(num_zones) > 64
    )
      continue;
    if (rooms.some((r) => r.prefix === prefix)) continue;
    // ':' cannot occur in a validated prefix, including named "room_b"/"default".
    const id = `room:${prefix}`;
    if (typeof room_position === "number" && Number.isInteger(room_position) && room_position >= 0)
      places.set(id, room_position);
    // The sensor's HA friendly name can be generic or retained from an older setup.
    // The descriptor publishes the actual user-configured room name.
    const configuredName = typeof room_name === "string" ? room_name.trim() : "";
    const name =
      typeof friendly_name === "string"
        ? friendly_name.replace(/\s*(?:engine configuration|engine config)$/i, "").trim()
        : "";
    rooms.push({
      id,
      prefix,
      name:
        configuredName ||
        name ||
        (typeof slug === "string" && slug
          ? title(slug)
          : prefix
            ? title(prefix.slice(0, -1))
            : "Default room"),
    });
  }
  // The rooms the chosen order names first, in it (owner, 2026-10-22); then the rest, as before any
  // order was chosen: the first room set up, then the others by name.
  const place = (room: Room) => places.get(room.id) ?? Infinity;
  return rooms.sort(
    (a, b) =>
      place(a) - place(b) ||
      (a.prefix === "" ? -1 : b.prefix === "" ? 1 : a.name.localeCompare(b.name)),
  );
}

/** The integration keeps a room order (each room's descriptor says where it comes, or null): one
 * from before it publishes none, and Settings then has no order to change. */
export function roomOrderOffered(states: States): boolean {
  return Object.values(states).some(
    (entity) =>
      /^sensor\.crop_steering_.*engine_config$/.test(entity.entity_id) &&
      "room_position" in entity.attributes,
  );
}

export function resolveRequestedRoom(rooms: Room[], requested: string | null): Room | undefined {
  if (!requested) return undefined;
  return rooms.find((room) => room.id === requested);
}

// An old install's room with the f1_ prefix published its sensors under a system_ namespace, and
// Home Assistant keeps an entity's id across updates. These aliases apply to that room only, never
// to another.
const F1_ALIASES: Record<string, string> = {
  average_vwc_all_zones: "sensor.crop_steering_system_average_vwc_all_zones",
  average_ec_all_zones: "sensor.crop_steering_system_average_ec_all_zones",
  daily_water_usage: "sensor.crop_steering_system_daily_water_usage",
  zone_1_status: "sensor.crop_steering_system_zone_1_status",
  zone_2_status: "sensor.crop_steering_system_zone_2_status",
  zone_3_status: "sensor.crop_steering_system_zone_3_status",
  zone_1_daily_water_usage: "sensor.crop_steering_system_zone_1_daily_water_usage",
  zone_2_daily_water_usage: "sensor.crop_steering_system_zone_2_daily_water_usage",
  zone_3_daily_water_usage: "sensor.crop_steering_system_zone_3_daily_water_usage",
  zone_1_irrigations_today: "sensor.crop_steering_system_zone_1_irrigations_today",
  zone_2_irrigations_today: "sensor.crop_steering_system_zone_2_irrigations_today",
  zone_3_irrigations_today: "sensor.crop_steering_system_zone_3_irrigations_today",
};
export function resolve(
  states: States,
  room: Room,
  domain: string,
  ...suffixes: string[]
): EntityState | undefined {
  for (const suffix of suffixes) {
    const id = `${domain}.${ROOT}${room.prefix}${suffix}`;
    // Existing unavailable primary entities stay unavailable: never hide faults.
    if (states[id]) return states[id];
    if (
      room.prefix === "f1_" &&
      domain === "sensor" &&
      F1_ALIASES[suffix] &&
      states[F1_ALIASES[suffix]]
    )
      return states[F1_ALIASES[suffix]];
  }
}
/** Which integration and which controller are actually RUNNING for this room, as they report
 * themselves: the integration in its room descriptor, the controller in its heartbeat. Nothing
 * here is a number baked into the dashboard, so a release has no third place to bump. `null`
 * means that half is not reporting one (older than 2.19.1 / 0.16.1, or not running). */
export function runningVersions(
  states: States,
  room: Room,
): { integration: string | null; controller: string | null } {
  const text = (value: unknown) =>
    typeof value === "string" && value.trim() && value !== "unknown" ? value.trim() : null;
  return {
    integration: text(descriptor(states, room)?.attributes.integration_version),
    controller: text(
      resolve(states, room, "sensor", "ai_heartbeat")?.attributes.controller_version,
    ),
  };
}
type Versions = ReturnType<typeof runningVersions>;
/** Which half is behind when the two report different versions, part by part (1.10.0 is after
 * 1.9.1), or "unknown" when the two can't be put in order. `null` while they match, or while
 * either reports none. */
export function versionGap(versions: Versions): "integration" | "controller" | "unknown" | null {
  const { integration, controller } = versions;
  if (!integration || !controller) return null;
  const parts = (v: string) => (/^\d+(\.\d+)*$/.test(v) ? v.split(".").map(Number) : null);
  const ours = parts(integration),
    theirs = parts(controller);
  if (!ours || !theirs) return integration === controller ? null : "unknown";
  for (let i = 0; i < Math.max(ours.length, theirs.length); i++) {
    const step = (ours[i] ?? 0) - (theirs[i] ?? 0);
    if (step) return step < 0 ? "integration" : "controller";
  }
  return null;
}
const VERSION_FIX = {
  integration:
    "Update PHASE Control in Settings → Updates and restart Home Assistant. A downloaded update only runs once Home Assistant restarts.",
  controller:
    "Update the PHASE Controller app in Settings → Updates. Restarting the app alone keeps the old version.",
  unknown:
    "Update both to the same version in Settings → Updates, and restart Home Assistant after updating the integration.",
};
/** The integration and the controller are released as a pair, one version number for both. A
 * Warning, not a Critical: a mismatch doesn't stop watering (each half reads what the other added
 * later with a default), but a newer setting can do nothing, and this page can misjudge the
 * controller. 1.9.0's dashboard blanked an EC that the 1.9.1 controller still steered by. */
export function versionNotice(roomId: string, versions: Versions): Notice | null {
  const behind = versionGap(versions);
  if (!behind) return null;
  return {
    id: `${roomId}-versions`,
    severity: "warning",
    // CS-406 is the notification the controller raises once they have stayed apart for 30 minutes.
    title: `${
      behind === "integration"
        ? "Integration out of date"
        : behind === "controller"
          ? "Controller app out of date"
          : "Integration and controller app don't match"
    } (CS-406)`,
    detail: `The integration is ${versions.integration} and the controller app is ${versions.controller}. They're released as a pair, and until they match, a newer setting may do nothing and this page may describe the controller wrongly. It doesn't stop watering. ${VERSION_FIX[behind]}`,
  };
}
export function roomEntities(states: States, room: Room): EntityState[] {
  if (!room.id) return [];
  const prefixes = [
    ...new Set([
      "f1_",
      ...discoverRooms(states)
        .map((r) => r.prefix)
        .filter(Boolean),
    ]),
  ].sort((a, b) => b.length - a.length);
  const aliases = new Set(Object.values(F1_ALIASES));
  return Object.values(states).filter((e) => {
    if (aliases.has(e.entity_id)) return room.prefix === "f1_";
    const suffix = e.entity_id.split(".")[1];
    if (!suffix?.startsWith(ROOT)) return false;
    const key = suffix.slice(ROOT.length);
    const owner = prefixes.find((prefix) => key.startsWith(prefix)) || "";
    return owner === room.prefix;
  });
}
function metric(entity: EntityState | undefined, label: string, unit: string): Metric {
  return {
    entityId: entity?.entity_id || null,
    label,
    unit: String(entity?.attributes.unit_of_measurement || unit),
    value: numeric(entity),
  };
}
function telemetryIssue(
  entity: EntityState | undefined,
  maxAgeS: number,
  now: number,
): string | null {
  if (numeric(entity) === null) return "reading unavailable";
  // Like the controller's read path, use last_updated, never last_changed.
  // Missing/invalid timestamps cannot prove freshness. Allow 60s clock skew.
  const updated = entity?.last_updated ? Date.parse(entity.last_updated) : NaN;
  if (!Number.isFinite(updated)) return "freshness unknown (missing or invalid update time)";
  if (updated > now + 60_000) return "freshness unknown (update time is in the future)";
  if (now - updated > maxAgeS * 1000)
    return `stale (older than ${Number((maxAgeS / 60).toFixed(2))} minutes)`;
  return null;
}
function readingMetric(
  entity: EntityState | undefined,
  label: string,
  unit: string,
  maxAgeS: number,
  now: number,
): Metric {
  const result = metric(entity, label, unit);
  return telemetryIssue(entity, maxAgeS, now) ? { ...result, value: null } : result;
}
/** How long the controller keeps steering by a zone's moisture that has stopped changing: its
 * STILL_KEEP_MIN. */
const STILL_KEEP_S = 2 * 60 * 60;
function group(key: string) {
  if (/^p0_/.test(key)) return PHASE_GROUPS[0];
  if (/^p1_/.test(key)) return PHASE_GROUPS[1];
  if (/^p2_/.test(key)) return PHASE_GROUPS[2];
  // The dryback targets are where Athena puts them: what the substrate dries by overnight.
  if (/^p3_|dryback/.test(key)) return PHASE_GROUPS[3];
  if (/^ec_target/.test(key)) return "EC targets";
  if (key === "field_capacity") return "Substrate";
  if (/substrate|plant_count|dripper/.test(key)) return "Hardware sizing";
  if (/light.*hour/.test(key)) return "Schedule";
  if (key === "pump_prime_time" || key === "main_line_lead_time") return "Pump and valves";
  if (/max_|maximum_shot_duration|maximum_ec|watchdog|irrigation_(ec|ph)/.test(key))
    return "Safety";
  return "General";
}
function setting(entity: EntityState, room: Room): Setting | null {
  const key = entity.entity_id.replace(`number.${ROOT}${room.prefix}`, "");
  const match = key.match(/^zone_(\d+)_(.*)$/);
  const param = match?.[2] || key;
  if (
    !ZONE_PARAMETERS.has(param) &&
    !/^ec_target_(veg|gen)_p[012]$/.test(param) &&
    (match || !ROOM_PARAMETERS.has(param))
  )
    return null;
  const { min, max, step } = entity.attributes;
  if (
    ![min, max, step].every((v) => typeof v === "number" && Number.isFinite(v)) ||
    Number(min) > Number(max) ||
    Number(step) <= 0
  )
    return null;
  const words = settingWords(param);
  return {
    entityId: entity.entity_id,
    label: words?.label ?? title(param),
    short: words?.short ?? words?.label ?? title(param),
    description:
      words?.help ??
      (match
        ? `Zone ${match[1]} configuration.`
        : "Room default. A zone's own value takes precedence where it has one."),
    value: numeric(entity),
    min: Number(min),
    max: Number(max),
    step: Number(step),
    unit: /(^|_)dryback_target$/.test(param)
      ? DRYBACK_UNIT
      : String(entity.attributes.unit_of_measurement || ""),
    group: group(param),
    ...(match ? { zoneId: Number(match[1]) } : {}),
  };
}
export function eventsForRoom(states: States, room: Room): LogEvent[] {
  const log = resolve(states, room, "sensor", "activity_log");
  if (!log || !readable(log)) return [];
  if (Array.isArray(log.attributes.events))
    return log.attributes.events
      .filter(
        (e): e is LogEvent =>
          !!e &&
          typeof e === "object" &&
          typeof e.message === "string" &&
          typeof e.timestamp === "string" &&
          typeof e.id === "string",
      )
      .map((e) => ({
        ...e,
        type: ["water", "phase", "warning", "info"].includes(e.type) ? e.type : "info",
      }));
  if (typeof log.attributes.feed !== "string") return [];
  const named = discoverRooms(states)
    .filter((r) => r.prefix)
    .map((r) => String(descriptor(states, r)?.attributes.slug || r.prefix.slice(0, -1)));
  const slug = String(descriptor(states, room)?.attributes.slug || room.prefix.slice(0, -1));
  return log.attributes.feed.split("\n").flatMap((line, i): LogEvent[] => {
    const match = line.match(/^(\d{2}:\d{2})\s+(.+)$/);
    if (!match) return [];
    let message = match[2];
    if (room.prefix) {
      if (!message.startsWith(`${slug} `)) return [];
      message = message.slice(slug.length + 1);
    } else if (named.some((name) => message.startsWith(`${name} `)) || !/^Z\d+\s/.test(message))
      return [];
    const zone = message.match(/\bZ(?:one\s*)?(\d+)\b/i);
    return [
      {
        id: `${log.entity_id}:${i}:${line}`,
        timestamp: match[1],
        message,
        type: /block|fault|hold|unavailable/i.test(message)
          ? "warning"
          : /P[0-3].*(?:→|->)/.test(message)
            ? "phase"
            : /shot|watered|irrigat/i.test(message)
              ? "water"
              : "info",
        ...(zone ? { zoneId: Number(zone[1]) } : {}),
      },
    ];
  });
}

const SEVERITY_RANK: Record<Notice["severity"], number> = { critical: 0, warning: 1, info: 2 };
/** A short notice list: every critical notice, then the next ones up to `limit`. Expects
 * `buildRoom` order (most severe first). */
export function leadingNotices(alerts: Notice[], limit = 3): Notice[] {
  return alerts.filter((notice, index) => notice.severity === "critical" || index < limit);
}

/** The zone whose valve a running shot holds open, or null. A shot holds the controller's loop, so
 * a controller that does not report during one goes quiet until it ends. Only a valve that opened
 * no longer ago than the room's maximum shot length counts: a valve open longer is not a shot, and
 * a controller that stopped mid-shot must never read as watering. */
/** One valve waters every zone of the room at once (owner, 2026-10-22: a pump and a fertigation
 * valve for three zones): its zones share one phase, one set of targets and every shot. */
export function oneValveRoom(states: States, room: Room): boolean {
  return oneValve(descriptor(states, room)?.attributes.plumbing);
}

/** "Zone 2's valve is open", or in a one-valve room what that valve does. */
const valveOpen = (states: States, room: Room, zone: string) =>
  oneValveRoom(states, room) ? "The valve for every zone is open" : `Zone ${zone}'s valve is open`;

export function shotRunning(states: States, room: Room, now: number): string | null {
  const valves = descriptor(states, room)?.attributes.valves;
  const cap = Number(
    resolve(states, room, "number", "max_shot_duration", "maximum_shot_duration")?.state,
  );
  // The controller's own fallback when the room has no cap entity.
  const longest = (Number.isFinite(cap) && cap >= 5 ? cap : 900) * 1000;
  if (!valves || typeof valves !== "object" || Array.isArray(valves)) return null;
  for (const [zone, id] of Object.entries(valves as Record<string, unknown>)) {
    const valve = typeof id === "string" ? states[id] : undefined;
    if (valve?.state !== "on") continue;
    if (now - Date.parse(valve.last_changed ?? valve.last_updated ?? "") <= longest) return zone;
  }
  return null;
}

/** The room is stopped, off, or its controller has gone quiet. A valve that is open then is no shot of
 * its own, with so long to go: it may be stuck (CS-301). */
export const roomStopped = (status: Pick<RoomStatus, "tone">): boolean =>
  status.tone === "stopped" || status.tone === "stale" || status.tone === "off";

/** The controller's hardware fault (CS-301) in its own words, without the label the dashboard gives
 * it: "zone 1 shot end: Pump (switch.pump) still read ON 6 s after it was switched off". An older
 * controller said "hardware fault in default: …; turn OFF … then re-arm": its internal room name
 * and its own instructions go, the dashboard gives its own. A fault from another room that shares
 * this hardware keeps its "hardware fault in <room> (CS-301), which shares this hardware: …". */
export function hardwareFaultWords(fault: string): string {
  const words = fault
    .trim()
    .replace(/^hardware fault \(CS-301\): /i, "")
    .replace(/^hardware fault in \S+: /i, "")
    .replace(/; turn OFF .* then re-arm$/i, "")
    .trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function buildRoom(states: States, room: Room): RoomView {
  const config = descriptor(states, room);
  const entities = roomEntities(states, room);
  const settings = entities
    .filter((e) => e.entity_id.startsWith("number."))
    .filter(
      (e) =>
        e.entity_id !== `number.${ROOT}${room.prefix}maximum_shot_duration` ||
        e.entity_id === roomDurationCapEntityId(states, room),
    )
    .map((e) => setting(e, room))
    .filter((s): s is Setting => s !== null);
  // Each zone's steering mode. The room's own select is not here: the controller never reads it
  // (each zone waters on its own mode), so Today does not offer it.
  const choices: Choice[] = entities.flatMap((entity) => {
    const key = entity.entity_id.replace(`select.${ROOT}${room.prefix}`, "");
    const zone = key.match(/^zone_(\d+)_steering_mode$/);
    if (
      !entity.entity_id.startsWith("select.") ||
      !zone ||
      !Array.isArray(entity.attributes.options)
    )
      return [];
    const options = entity.attributes.options.filter((v): v is string => typeof v === "string");
    return [
      {
        entityId: entity.entity_id,
        label: `Zone ${zone[1]} steering mode`,
        value: readable(entity) ? entity.state : null,
        options,
        zoneId: Number(zone[1]),
      },
    ];
  });
  const heartbeat = resolve(states, room, "sensor", "ai_heartbeat");
  // A hardware fault (CS-301) holds every zone of the room: none waters until it is cleared.
  const roomFault =
    typeof heartbeat?.attributes.hardware_fault === "string" &&
    heartbeat.attributes.hardware_fault.trim() !== "";
  const maxAgeS =
    [heartbeat?.attributes.max_sensor_age_s, config?.attributes.max_sensor_age_s].find(
      (value): value is number => typeof value === "number" && Number.isFinite(value) && value > 0,
    ) ?? 20 * 60;
  const strategyEntity = resolve(states, room, "sensor", "strategy_plan");
  const strategyAttrs = strategyEntity?.attributes || {};
  const strategyEngaged =
    strategyAttrs.enabled === true || heartbeat?.attributes.strategy_required === true;
  const strategyUpdated =
    typeof strategyAttrs.updated_at === "string" ? Date.parse(strategyAttrs.updated_at) : NaN;
  const strategyValidUntil =
    typeof strategyAttrs.valid_until === "string" ? Date.parse(strategyAttrs.valid_until) : NaN;
  const strategyValid =
    strategyAttrs.snapshot_version === 1 &&
    strategyAttrs.room_id === room.id &&
    ["active", "disarming"].includes(strategyEntity?.state || "") &&
    Number.isFinite(strategyUpdated) &&
    Date.now() - strategyUpdated <= 180000 &&
    strategyUpdated - Date.now() <= 60000 &&
    Number.isFinite(strategyValidUntil) &&
    strategyValidUntil > Date.now();
  const now = Date.now();
  const beat = readHeartbeat(heartbeat, now);
  const live = beat.health === "fresh";
  // A zone's EC may stay the same for as long as the controller says (its EC_STILL_KEEP_MIN, 6
  // hours) and still count: a root-zone EC holds still for hours, and the THC-S reports it in
  // coarse steps (a grow, 20-22 Nov 2026: dropped for 40% of its P2 time at 20 minutes). A
  // controller from before it says nothing, and drops EC after the room's sensor age, as moisture.
  const ecHoldS = heartbeat?.attributes.max_ec_age_s;
  const ecAgeS =
    live && typeof ecHoldS === "number" && Number.isFinite(ecHoldS) && ecHoldS > 0
      ? Math.max(maxAgeS, ecHoldS)
      : maxAgeS;
  const decision = resolve(states, room, "sensor", "current_decision");
  const flag = heartbeat?.attributes.enable_flag ?? config?.attributes.enable_flag;
  const engineEntity =
    typeof flag === "string" && /^(switch|input_boolean)\./.test(flag) ? states[flag] : undefined;
  const configuredIds = Array.from(
    { length: config ? Number(config.attributes.num_zones) : 0 },
    (_, i) => i + 1,
  );
  const activeIds = Array.isArray(config?.attributes.active_zone_ids)
    ? configuredIds.filter((id) => (config!.attributes.active_zone_ids as unknown[]).includes(id))
    : configuredIds;
  const names = config?.attributes.zone_names as Record<string, unknown> | undefined;
  const valves = config?.attributes.valves;
  const activeSwitch = room.id ? states[roomActiveId(room)] : undefined;
  const roomActive = !room.id || roomIsActive(states, room);
  const autoSwitch = room.id ? resolve(states, room, "switch", "auto_setpoints") : undefined;
  const stackingSwitch = room.id
    ? resolve(states, room, "switch", "ec_stacking_enabled")
    : undefined;
  const sizingSwitch = room.id ? resolve(states, room, "switch", "ec_shot_sizing") : undefined;
  const batchSwitch = room.id ? resolve(states, room, "switch", "auto_batches") : undefined;
  const aloneSwitch = room.id ? resolve(states, room, "switch", "refill_one_at_a_time") : undefined;
  const vitalsSwitch = room.id ? resolve(states, room, "switch", "notify_vitals") : undefined;
  const predictSwitch = room.id ? resolve(states, room, "switch", "notify_predictions") : undefined;
  const waterSelect = room.id ? resolve(states, room, "select", "water_today_view") : undefined;
  const zones: Zone[] = activeIds.map((id) => {
    const z = `zone_${id}_`;
    const phase = resolve(states, room, "sensor", `${z}phase`);
    const setPhase = resolve(states, room, "select", `${z}set_phase`);
    const vwcSensor = resolve(states, room, "sensor", `vwc_zone_${id}`, `${z}vwc`);
    const ecSensor = resolve(states, room, "sensor", `ec_zone_${id}`, `${z}ec`);
    const enabled = resolve(states, room, "switch", `${z}enabled`);
    const override = resolve(states, room, "switch", `${z}manual_override`);
    const status = resolve(states, room, "sensor", `${z}status`, `${z}safety_status`);
    // The controller keeps steering by a zone's moisture that has stopped changing for up to two hours
    // (not one at 100% or under the rescue level, nor, with a valve of its own, one a shot didn't
    // move): while it reports, a reading it says it steered by is current.
    const steered = resolve(states, room, "sensor", `${z}safety_status`);
    const vwcAgeS =
      live && typeof steered?.attributes.vwc === "number"
        ? Math.max(maxAgeS, STILL_KEEP_S)
        : maxAgeS;
    const mappedValve =
      valves && typeof valves === "object" && !Array.isArray(valves)
        ? (valves as Record<string, unknown>)[String(id)]
        : undefined;
    const valveEntity =
      typeof mappedValve === "string" && /^switch\.[a-z0-9_]+$/.test(mappedValve)
        ? mappedValve
        : null;
    const plannedZone = Array.isArray(strategyAttrs.zones)
      ? (strategyAttrs.zones.find(
          (item: unknown) =>
            !!item && typeof item === "object" && (item as { zone_id?: number }).zone_id === id,
        ) as { parameters?: Record<string, number>; status?: string } | undefined)
      : undefined;
    const plannedMetric = (key: string | null, fallback: Metric): Metric => {
      if (!strategyEngaged) return fallback;
      const value =
        key && strategyValid && plannedZone?.status === "active"
          ? plannedZone.parameters?.[key]
          : undefined;
      return {
        ...fallback,
        entityId: strategyEntity?.entity_id || null,
        label: "Strategy · " + fallback.label,
        value: typeof value === "number" && Number.isFinite(value) ? value : null,
      };
    };
    const targetKey =
      phase?.state === "P1"
        ? "p1_target_vwc"
        : phase?.state === "P2"
          ? "p2_vwc_threshold"
          : phase?.state === "P3"
            ? "p3_emergency_vwc_threshold"
            : null;
    const target = targetKey
      ? resolve(states, room, "number", `${z}${targetKey}`, targetKey)
      : undefined;
    const mode = resolve(states, room, "select", `${z}steering_mode`, "steering_mode");
    const family = mode?.state.toLowerCase().startsWith("gen")
      ? "gen"
      : mode?.state.toLowerCase().startsWith("veg")
        ? "veg"
        : null;
    const p = /^P[012]$/.test(phase?.state || "") ? phase!.state.toLowerCase() : null;
    // The controller posts this status with a reason; the integration's fixed-threshold sensor
    // writes the same entity without one. While the controller is live, show the controller's.
    const label = zoneLabelWords(
      (live &&
        !(status && "reason" in status.attributes) &&
        controllerZoneLabel(id, phase, decision, names)) ||
        (readable(status) ? status!.state : "Unavailable"),
    );
    return {
      id,
      name: typeof names?.[id] === "string" ? String(names[id]) : "Zone " + id,
      enabledEntity: enabled?.entity_id || null,
      enabled: boolean(enabled),
      overrideEntity: override?.entity_id || null,
      override: boolean(override),
      overrideUntil: overrideUntil(override),
      setPhaseEntity: setPhase?.entity_id || null,
      valveEntity,
      valveOn: valveEntity ? boolean(states[valveEntity]) : null,
      lastIrrigation: lastIrrigation(
        resolve(states, room, "sensor", `${z}last_irrigation_app`, `${z}last_irrigation`),
        now,
      ),
      phase: readable(phase) ? phase!.state : "Unavailable",
      vwc: readingMetric(vwcSensor, "VWC", "%", vwcAgeS, now),
      ec: readingMetric(ecSensor, "EC", "mS/cm", ecAgeS, now),
      probes: {
        vwc: readProbes(states, vwcSensor, resolve(states, room, "select", `${z}vwc_method`)),
        ec: readProbes(states, ecSensor, resolve(states, room, "select", `${z}ec_method`)),
      },
      target: plannedMetric(
        targetKey,
        metric(
          target,
          phase?.state === "P2"
            ? "P2 base VWC threshold"
            : phase?.state === "P3"
              ? "Emergency VWC floor"
              : "VWC target",
          "%",
        ),
      ),
      ecTarget: plannedMetric(
        p ? "ec_target_" + p : null,
        metric(
          family && p
            ? resolve(
                states,
                room,
                "number",
                `${z}ec_target_${family}_${p}`,
                `ec_target_${family}_${p}`,
              )
            : undefined,
          "EC target",
          "mS/cm",
        ),
      ),
      water: metric(
        resolve(states, room, "sensor", `${z}daily_water_app`, `${z}daily_water_usage`),
        "Water today",
        "L",
      ),
      shots: metric(
        resolve(states, room, "sensor", `${z}irrigation_count_app`, `${z}irrigations_today`),
        "Shots today",
        "",
      ),
      // Overnight dryback is intended: the fixed threshold's "needs water" never applies in P3.
      status: !roomActive
        ? "Room off"
        : roomFault
          ? "Blocked: hardware fault (CS-301)"
          : phase?.state === "P3" && label === "Dry - Needs Water"
            ? RESTING.P3
            : // A controller before 1.3.1 says the same for a watering switch it cannot read.
              label === WATCHING_LABEL && boolean(engineEntity) === null
              ? "Watering switch unavailable"
              : label,
      stale: roomActive && !live,
      fields: settings.filter((s) => s.zoneId === id),
      sensors: entities.filter(
        (e) =>
          e.entity_id.startsWith("sensor.") &&
          (e.entity_id.includes(`_zone_${id}_`) || e.entity_id.endsWith(`_zone_${id}`)),
      ),
      auto: parseAutoSetpoints(resolve(states, room, "sensor", `${z}auto_setpoints`)),
      // What would move the zone next, for the phase shown: only while the controller waters it.
      waiting:
        roomActive && live && boolean(engineEntity) !== false && boolean(enabled) !== false
          ? readWaiting(resolve(states, room, "sensor", `${z}waiting_for_app`), now, phase?.state)
          : null,
    };
  });
  const aggregate = (
    key: "vwc" | "ec" | "water" | "shots",
    label: string,
    unit: string,
    average = false,
  ): Metric => {
    const values = zones.map((z) => z[key].value);
    return {
      entityId: null,
      label,
      unit,
      key,
      value:
        values.length && values.every((v) => v !== null)
          ? values.reduce<number>((a, b) => a + b!, 0) / (average ? values.length : 1)
          : null,
    };
  };
  const tile = (key: "vwc" | "ec", reading: "VWC" | "EC", unit: string) => {
    const choices = zones.map((zone) => zone.probes[key]);
    return aggregate(key, readingTile(reading, choices), unit, true);
  };
  // Zones with the identical problem share one notice instead of one each. A hardware fault is the
  // room's: its own notice below says it once, not again for each zone it blocks.
  const problems = new Map<
    string,
    { kind: "sensors" | "waiting" | "held" | "status"; detail: string; zones: Zone[] }
  >();
  const roomHold = room.id ? reservoirHold(states, room) : null;
  for (const zone of zones) {
    const waiting = /^Waiting: (.*)$/.exec(zone.status)?.[1];
    const held = /^Blocked: (.*)$/.exec(zone.status)?.[1];
    const set = held === undefined ? null : setHoldWords(held);
    // A zone with no EC probe mapped steers by moisture alone, so it has no EC reading to miss.
    const readings = noEcProbe(states, zone) ? [zone.vwc] : [zone.vwc, zone.ec];
    const problem = readings.some((reading) => reading.value === null)
      ? {
          kind: "sensors" as const,
          detail:
            readings
              .flatMap((reading) => {
                const issue = telemetryIssue(
                  reading.entityId ? states[reading.entityId] : undefined,
                  reading === zone.ec ? ecAgeS : maxAgeS,
                  now,
                );
                return issue ? [`${reading.label}: ${issue}.`] : [];
              })
              .join(" ") + " Check probes and update times before relying on automatic irrigation.",
        }
      : // A hold that ends by itself, or one someone set, is no fault of the zone's.
        waiting !== undefined
        ? {
            kind: "waiting" as const,
            detail: `${waiting.charAt(0).toUpperCase()}${waiting.slice(1)}. Watering carries on by itself once that's done.`,
          }
        : set
          ? { kind: "held" as const, detail: set }
          : // Held for a leak (CS-709): a fault, not a hold someone set, in its words.
            held !== undefined && leakHeld(held)
            ? { kind: "status" as const, detail: LEAK_WORDS }
            : /fault|blocked|unsafe|error/i.test(zone.status) &&
                !(roomFault && /hardware fault/i.test(zone.status))
              ? { kind: "status" as const, detail: zone.status }
              : null;
    if (!problem) continue;
    // The reservoir's hold is the room's, said once below.
    if (problem.kind === "status" && roomHold && /^Blocked: reservoir too low/.test(zone.status))
      continue;
    const key = `${problem.kind}\n${problem.detail}`;
    problems.set(key, { ...problem, zones: [...(problems.get(key)?.zones ?? []), zone] });
  }
  const alerts = [...problems.values()].map<Notice>(({ kind, detail, zones: group }) => {
    const one = group.length === 1 ? group[0] : null;
    const names = group.map((zone) => zone.name);
    const list = one ? one.name : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
    return {
      id: one
        ? `zone-${one.id}-${kind}`
        : `zones-${group.map((zone) => zone.id).join("-")}-${kind}`,
      title:
        kind === "sensors"
          ? `${list}: sensor data unavailable`
          : kind === "waiting"
            ? `${list} ${one ? "is" : "are"} waiting`
            : kind === "held"
              ? `${list} ${one ? "isn't" : "aren't"} being watered`
              : `${list} ${one ? "needs" : "need"} attention`,
      detail,
      severity:
        kind === "waiting"
          ? "info"
          : kind === "sensors" || kind === "held"
            ? "warning"
            : "critical",
      ...(one ? { zoneId: one.id } : {}),
    };
  });
  if (
    typeof heartbeat?.attributes.hardware_fault === "string" &&
    heartbeat.attributes.hardware_fault
  )
    alerts.unshift({
      id: `${room.id}-hardware-fault`,
      severity: "critical",
      title: "Watering stopped: a pump or valve didn’t switch off (CS-301)",
      detail: `${hardwareFaultWords(heartbeat.attributes.hardware_fault)}. Switch watering off here and in every room that shares this hardware, then check the switch at the device and in Home Assistant. Once every pump and valve reads off, the hold clears within a minute. Then switch watering back on.`,
    });
  // Said once for the room, not on each zone it holds: its zones' "needs attention" are left out above.
  if (roomHold)
    alerts.unshift({
      id: `${room.id}-reservoir-held`,
      severity: "warning",
      title: "Watering held: the reservoir is too low (CS-704)",
      detail: reservoirHoldWords(roomHold),
    });
  if (strategyEngaged)
    alerts.unshift({
      id: room.id + "-strategy",
      severity: strategyValid ? "info" : "critical",
      title: strategyValid
        ? "The irrigation strategy controls this room"
        : "Irrigation strategy snapshot unavailable",
      detail: strategyValid
        ? "Displayed VWC and EC references come from the active strategy. Manual setpoints are retained for use after the strategy is disarmed."
        : "The controller requires a valid strategy snapshot. Targets are unavailable until the strategy's status is restored. Do not treat legacy number values as active targets.",
    });
  const shot = config && beat.health === "stale" ? shotRunning(states, room, now) : null;
  if (shot)
    alerts.push({
      id: `${room.id}-controller`,
      severity: "info",
      title: "Watering",
      detail: `${valveOpen(states, room, shot)}. A shot is running, and the controller reports again when it ends (last report ${ageText(now - beat.at!)} ago). Zone phases and statuses are its last report, not live.`,
    });
  else if (config && beat.health === "stopped")
    alerts.push({
      id: `${room.id}-controller`,
      severity: "warning",
      title: "Controller stopped",
      detail: `${stoppedText(beat, now)} After an update or a restart it starts again by itself, which can take a few minutes. If it doesn't, start the controller app and check its log. Zone phases and statuses are its last report, not live.`,
    });
  // With no controller app on the system, the room's own line says it and has the way to install it.
  else if (config && !live && !(beat.health === "missing" && controllerAppMissing(states)))
    alerts.push({
      id: `${room.id}-controller`,
      severity: "critical",
      title: "Controller not running",
      detail:
        (beat.health === "stale"
          ? `The controller last reported ${ageText(now - beat.at!)} ago`
          : beat.health === "missing"
            ? `There is no controller heartbeat (sensor.${ROOT}${room.prefix}ai_heartbeat is missing)`
            : `The controller heartbeat has no readable time`) +
        ", so nothing confirms this room is being watered." +
        (beat.health === "missing" ? ` ${JUST_STARTED} If it lasts longer, start` : " Start") +
        " or restart the controller app and check its log. Zone phases and statuses are its last report, not live.",
    });
  // Only a running controller's version counts. A stopped one reports the version it last ran,
  // which an update under way replaces, and the notice above says the more urgent thing.
  const versions =
    config && (live || shot) ? versionNotice(room.id, runningVersions(states, room)) : null;
  if (versions) alerts.push(versions);
  if (config && boolean(engineEntity) === null)
    alerts.unshift({
      id: `${room.id}-engine-unavailable`,
      severity: "warning",
      title: "Watering switch unavailable",
      detail:
        typeof flag === "string" && flag
          ? `This room's engine switch, ${flag}, is missing or unavailable in Home Assistant, so the controller treats watering as off.`
          : "The controller has not said which switch lets it water this room. Check the controller app and its log.",
    });
  // The integration's stock sensor lists every stock tank; the low ones get one notice.
  const stockTanks = resolve(states, room, "sensor", "stock_low")?.attributes.tanks;
  const lowStock = (Array.isArray(stockTanks) ? stockTanks : []).filter(
    (tank): tank is { name: string; level_l: number; batches_left: number | null } =>
      !!tank && typeof tank === "object" && (tank as { low?: unknown }).low === true,
  );
  if (lowStock.length)
    alerts.push({
      id: `${room.id}-stock-low`,
      severity: "warning",
      title: `Stock ${lowStock.length === 1 ? "tank" : "tanks"} running low`,
      detail:
        lowStock
          .map(
            (tank) =>
              `${tank.name} has ${tank.level_l} L` +
              (typeof tank.batches_left === "number"
                ? `, about ${tank.batches_left} batch${tank.batches_left === 1 ? "" : "es"} left`
                : ""),
          )
          .join(". ") + ". Refill, then press Refilled in Feed → Reservoir.",
    });
  return {
    room,
    zones,
    engine: {
      entityId: engineEntity?.entity_id || null,
      enabled: boolean(engineEntity),
    },
    metrics: [
      // Named for how the zones read their probes: one zone's is its own reading ("Lowest VWC").
      tile("vwc", "VWC", "%"),
      tile("ec", "EC", "mS/cm"),
      aggregate("water", "Water today", "L"),
      // A one-valve room's every shot is every zone's: its shots are a zone's, not their sum.
      aggregate("shots", "Shots today", "", oneValveRoom(states, room)),
    ],
    events: eventsForRoom(states, room),
    entities,
    settings,
    choices,
    strategy: {
      status: strategyEntity?.state || "manual",
      engaged: strategyEngaged,
      valid: strategyValid,
    },
    // An off room is empty: probe, heartbeat and status warnings are noise there.
    // Physically stuck hardware is the one notice that still matters.
    alerts: (roomActive
      ? alerts
      : alerts.filter((alert) => alert.id === `${room.id}-hardware-fault`)
    ).sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]),
    roomActive,
    reservoirHold: roomHold,
    roomActiveEntity: activeSwitch?.entity_id ?? null,
    autoSetpoints: {
      entityId: autoSwitch?.entity_id ?? null,
      enabled: boolean(autoSwitch),
    },
    ecStacking: {
      entityId: stackingSwitch?.entity_id ?? null,
      enabled: boolean(stackingSwitch),
    },
    ecShotSizing: {
      entityId: sizingSwitch?.entity_id ?? null,
      enabled: boolean(sizingSwitch),
    },
    autoBatches: {
      entityId: batchSwitch?.entity_id ?? null,
      enabled: boolean(batchSwitch),
    },
    refillOneAtATime: {
      entityId: aloneSwitch?.entity_id ?? null,
      enabled: boolean(aloneSwitch),
    },
    notifyVitals: {
      entityId: vitalsSwitch?.entity_id ?? null,
      enabled: boolean(vitalsSwitch),
    },
    notifyPredictions: {
      entityId: predictSwitch?.entity_id ?? null,
      enabled: boolean(predictSwitch),
    },
    waterView: {
      entityId: waterSelect?.entity_id ?? null,
      view: waterSelect?.state === "Per plant" ? "plant" : "zone",
    },
  };
}

/** A heartbeat is missing until the controller's first pass after Home Assistant or the controller app
 * starts: the controller posts it over REST, and a restart of Home Assistant forgets it. */
const JUST_STARTED =
  "Just after Home Assistant or the controller app starts, or while the app updates, that lasts a few minutes.";
/** When the controller said it was stopping. */
const stoppedText = (beat: { at: number | null }, now: number) =>
  beat.at === null
    ? "The controller app has stopped."
    : `The controller app stopped ${ageText(now - beat.at)} ago.`;

/** When the controller takes on a saved setup change it has not taken on yet, in a few words, or
 * null when there is none: its heartbeat names an older setup revision than the room's descriptor.
 * Only while it reports: a silent controller has its own line, and nothing could water then anyway.
 * Until it has, watering waits rather than going back on (a grow, 2026-10-19: switched back on at
 * once, it held the room until it was cycled off again). */
export function setupWait(states: States, room: Room, now = Date.now()): string | null {
  const heartbeat = resolve(states, room, "sensor", "ai_heartbeat");
  const have = heartbeat?.attributes.setup_revision,
    want = descriptor(states, room)?.attributes.setup_revision,
    pending = heartbeat?.attributes.setup_pending;
  if (typeof have !== "number" || typeof want !== "number" || want <= have) return null;
  if (readHeartbeat(heartbeat, now).health !== "fresh") return null;
  // Held for hardware still running, it takes the change on once that reads off; else at its next
  // pass.
  return typeof pending === "string" && /every pump and valve/.test(pending)
    ? "once every pump and valve in the room reads off"
    : "within a minute";
}

/** Watering waits for the room's reservoir with nothing to refill it by itself (CS-704): why, and why
 * it can't refill; null when it doesn't. The controller says so on its batch status from the moment
 * the next round of shots would take the reservoir under its minimum; an older one only in its
 * decision, once a shot comes due and waits ("reservoir too low: <why> (<cannot>)"). */
export function reservoirHold(states: States, room: Room): { why: string; cannot: string } | null {
  const held = readBatchStatus(states, room.prefix)?.wateringHeld;
  if (held) return held;
  const blocked = resolve(states, room, "sensor", "current_decision")?.attributes.blocked;
  const entry = Array.isArray(blocked)
    ? blocked.find(
        (item): item is string => typeof item === "string" && / reservoir too low: /.test(item),
      )
    : undefined;
  const hit = entry && /reservoir too low: (.*) \(([^()]*)\)$/.exec(entry);
  return hit ? { why: hit[1], cannot: hit[2] } : null;
}

/** A reservoir hold in words: the level, why it can't refill, and what to do. */
export function reservoirHoldWords(hold: { why: string; cannot: string }): string {
  return `${hold.why.charAt(0).toUpperCase()}${hold.why.slice(1)}. It can't refill by itself (${hold.cannot}). Watering waits until it's refilled, by hand or with a test refill (Settings → Rooms & hardware), and carries on by itself once it reads enough.`;
}

/** The zone has no EC probe mapped: its EC sensor lists the probes mapped to it (`mapped`) and none
 * is. EC probes are optional, so that is not a fault. An integration that doesn't list them says
 * nothing of it (false). */
function noEcProbe(states: States, zone: Zone): boolean {
  const mapped = zone.ec.entityId ? states[zone.ec.entityId]?.attributes.mapped : undefined;
  return Array.isArray(mapped) && mapped.length === 0;
}

/** A held, stale or missing irrigation strategy holds the routine steering, never the rescues. The P3
 * rescue and the lights-on watchdog still fire (the controller's PLAN_HOLD_EXEMPT). */
export const RESCUES_ONLY = "Rescue shots only";
/** The causes a room's status gives a zone's line (RoomStatus.cause). A held schedule and a suspected
 * leak stop the routine shots but not the rescue and watchdog shots (the controller's
 * PLAN_HOLD_EXEMPT and _leak_block). */
const SETUP_CAUSE = "a setup change is waiting";
export const PLAN_CAUSE = "the irrigation strategy is held";
export const LEAK_CAUSE = "a leak is suspected";

/** One line per room from what the controller publishes: watering, holding and why, not watering
 * and what to do, or how old the data is once the controller has stopped reporting. */
export function roomStatus(states: States, room: Room, now = Date.now()): RoomStatus {
  const beat = readHeartbeat(resolve(states, room, "sensor", "ai_heartbeat"), now);
  const say = (
    tone: RoomStatus["tone"],
    text: string,
    detail: string,
    action?: RoomStatus["action"],
    cause?: string,
  ): RoomStatus => ({
    room,
    tone,
    text,
    detail,
    reportedAt: beat.at,
    ...(action ? { action } : {}),
    ...(cause ? { cause } : {}),
  });
  const note = (key: string) => {
    const value = beat.attributes[key];
    return typeof value === "string" && value.trim() ? value.trim() : null;
  };
  const fault = note("hardware_fault");
  if (fault)
    return say(
      "stopped",
      "Not watering",
      `Hardware fault (CS-301): ${hardwareFaultWords(fault)}. Switch watering off here and in every room that shares this hardware, and check it. The hold clears once every pump and valve reads off.`,
      undefined,
      "a hardware fault is latched",
    );
  if (!roomIsActive(states, room))
    return say(
      "off",
      "Room off",
      "Nothing growing, so no irrigation and no alerts.",
      undefined,
      "the room is off",
    );
  if (beat.health === "stopped")
    return say(
      "stopped",
      "Not watering",
      `${stoppedText(beat, now)} After an update or a restart it starts again by itself, which can take a few minutes. If it doesn't, start the controller app and check its log.`,
      undefined,
      "the controller is not running",
    );
  // Never heard from because it isn't there: the band has the button that installs it.
  if (beat.health === "missing" && controllerAppMissing(states))
    return say(
      "stopped",
      "Not watering",
      "The controller app isn't installed yet. It reads the probes and runs the pump and valves.",
      { label: "Install the controller app", route: "overview", app: true },
      "the controller app isn't installed",
    );
  if (beat.health === "missing")
    return say(
      "stopped",
      "Not watering",
      `No word from the controller. ${JUST_STARTED} If it lasts longer, start the controller app and check its log.`,
      undefined,
      "the controller is not running",
    );
  if (beat.health === "unreadable")
    return say(
      "stopped",
      "Not watering",
      "The controller is not running. Start the controller app and check its log.",
      undefined,
      "the controller is not running",
    );
  const shot = beat.health === "stale" ? shotRunning(states, room, now) : null;
  if (shot)
    return say(
      "watering",
      "Watering",
      `${valveOpen(states, room, shot)}. The controller reports again when the shot ends.`,
    );
  if (beat.health === "stale")
    return say(
      "stale",
      `Data ${ageText(now - beat.at!)} old`,
      "The controller stopped reporting. Check the controller app and its log.",
    );
  // The room's engine switch (the "watering" switch here): off, or unreadable, stops every shot.
  const flag = beat.attributes.enable_flag ?? descriptor(states, room)?.attributes.enable_flag;
  const flagId = typeof flag === "string" && /^(switch|input_boolean)\./.test(flag) ? flag : null;
  const engine = flagId ? states[flagId]?.state : undefined;
  const pending = note("setup_pending");
  if (pending)
    // A saved setup change the controller has not taken on: "Setup change waiting (…)", or
    // "Setup changed; disarm …" from a controller before 1.4.1.
    return /^Setup change/.test(pending)
      ? /every pump and valve/.test(pending)
        ? say(
            "stopped",
            "Not watering",
            "A setup change is waiting for every pump and valve in the room to read off. Once they do, the controller takes it on within a minute, and the room carries on as before.",
            undefined,
            SETUP_CAUSE,
          )
        : engine === "on"
          ? say(
              "stopped",
              "Not watering",
              "A setup change is waiting for the controller, which takes it on only while watering is off. Switch watering off. Within a minute it takes the change on, and watering can go back on.",
              { label: "Switch watering off…", route: "overview", mode: "watching" },
              SETUP_CAUSE,
            )
          : say(
              "stopped",
              "Not watering",
              "A setup change is waiting for the controller. Watering is off, so it takes the change on within a minute. Then watering can go back on.",
              undefined,
              SETUP_CAUSE,
            )
      : say(
          "stopped",
          "Not watering",
          `${pending}. Correct the room in Settings → Rooms & hardware.`,
          undefined,
          SETUP_CAUSE,
        );
  const wait = engine === "off" ? setupWait(states, room, now) : null;
  if (engine === "off")
    return say(
      "stopped",
      "Not watering",
      wait
        ? `The room is Watching only while the controller takes on a saved setup change, which it does ${wait}. Steering can start once it has.`
        : "The room is Watching only. The controller reads the probes and follows the phases, but opens no valve. A new room starts this way, so nothing is watered before its hardware has been checked.",
      { label: "Start steering…", route: "overview", mode: "steering" },
      "the room is Watching only",
    );
  if (engine !== "on")
    return say(
      "stopped",
      "Not watering",
      `This room's engine switch${flagId ? `, ${flagId},` : ""} is missing or unavailable in Home Assistant. The controller treats that as off, so nothing is watered until it reads on.`,
      undefined,
      "the watering switch is unavailable",
    );
  const plan = note("strategy_error");
  if (plan)
    return say(
      "stopped",
      RESCUES_ONLY,
      `Irrigation strategy hold: ${plan}. Routine shots wait, and only rescue and watchdog shots run. Re-activate or disarm it in Strategy → Schedule.`,
      undefined,
      PLAN_CAUSE,
    );
  const decision = resolve(states, room, "sensor", "current_decision");
  const entries = (key: string) => {
    const value = decision?.attributes[key];
    return Array.isArray(value)
      ? value.filter((item): item is string => typeof item === "string")
      : [];
  };
  // One valve for every zone: each zone's entry says the room's one decision, so it is said once.
  const once = (list: string[]) => (oneValveRoom(states, room) ? list.slice(0, 1) : list);
  const fired = once(entries("fired")),
    blocked = once(entries("blocked").map(holdWords));
  const app = resolve(states, room, "sensor", "app_status")?.state;
  // A shot runs inside the controller's pass, which reports once the pass is done: until then its
  // decision is the one from before the shot, and so is its app status. An open valve says it is
  // watering (a grow, 6 Dec 2026: "Holding" while the pump ran, "Watering" the minute after it
  // stopped).
  const open = shotRunning(states, room, now);
  if (open) return say("watering", "Watering", `${valveOpen(states, room, open)}.`);
  if (fired.length) return say("watering", "Watering", fired.join(" · "));
  if (app === "irrigating") return say("watering", "Watering", "A shot is running.");
  // "error": a fail-closed hold; its block names what failed.
  if (app === "error")
    return say(
      "stopped",
      "Not watering",
      blocked.join(" · ") || "The controller reports an error. Check its log.",
      undefined,
      "the controller holds it after a fault",
    );
  // A grow, 21 Nov 2026: a lateral off its clip. Watering held for a leak (CS-709) stays held until
  // someone switches watering off, so the line says so between shots too, with the way out.
  if (readBatchStatus(states, room.prefix)?.leakHold || blocked.some(leakHeld))
    return say(
      "stopped",
      "Not watering",
      LEAK_WORDS,
      { label: "Switch watering off…", route: "overview", mode: "watching" },
      LEAK_CAUSE,
    );
  // A grow, 4 Nov 2026: at 4% with automatic refills off, its line said "Holding" all evening.
  const hold = reservoirHold(states, room);
  if (hold)
    return say(
      "stopped",
      "Not watering",
      reservoirHoldWords(hold),
      { label: "Feed", route: "reservoir" },
      "the reservoir is too low",
    );
  // The recirculation left on holds every shot in the room (CS-707), not the routine holding.
  if (blocked.some(recircHeld))
    return say("stopped", "Not watering", RECIRC_WORDS, undefined, "the recirculation is on");
  if (blocked.length) return say("holding", "Holding", blocked.join(" · "));
  // A grow, 4 Nov 2026: renamed probes read nothing for hours, and between its timer shots the room
  // said "all zones in band". A zone without a reading is never in band.
  const blind = entries("blind");
  if (blind.length)
    return say("warning", "No moisture reading", noReadingWords(states, room, blind, now));
  // The controller says "all zones in band" whenever nothing fired, held or went blind this pass,
  // which is also every pass a zone under its level waits out the time between shots.
  const under = underLevels(states, room, now);
  // On one valve, a zone whose own probe is out leaves the room watered on the others' readings, and
  // the line says so. A grow, 17 Dec 2026: the first zone's probe stuck at 100% for hours, and the
  // room said "all zones in band" beside "<that zone>: sensor data unavailable".
  const unread = unreadZones(states, room);
  const also = (text: string) => (unread ? `${text.replace(/\.?$/, ".")} ${unread.words}` : text);
  if (under) return say("holding", under.timed ? "Between shots" : "Holding", also(under.text));
  const said = readable(decision)
    ? decision!.state.replace(/^Holding\s*[—,-]\s*/, "")
    : "No decision reported yet.";
  return say(
    "holding",
    "Holding",
    also(unread && said === "all zones in band" ? `${unread.read} in band` : said),
  );
}

/** A reading or level in words: 61.11 is "61.1%". */
const pct = (value: number | undefined) =>
  `${(value ?? NaN).toLocaleString(undefined, { maximumFractionDigits: 1 })}%`;

/** The moisture rules a shot fires under, in the order decide() takes them, and the level each one
 * is in words. A zone is in one phase, so only its own phase's rules are there to find. */
const SHOT_LEVELS: [string, (item: WaitingCondition, n: (value: number) => string) => string][] = [
  ["p3_emergency", (item) => `the ${pct(item.value)} rescue level`],
  [
    "p3_hold",
    (item, n) =>
      item.dryback !== undefined && item.peak
        ? `${pct(item.value)}, the ${n(item.dryback)}% dryback from ${item.zone_name ? "its own" : "the"} ${pct(item.peak)} peak`
        : `${pct(item.value)}, where the P3 dryback ends`,
  ],
  ["p1_ramp", (item) => `the ${pct(item.value)} peak target`],
  ["p2_topup", (item) => `the ${pct(item.value)} maintenance trigger`],
  // On one valve, a zone's own dryback line holds by day too: decide() checks it after the trigger.
  [
    "p2_hold",
    (item, n) =>
      `${pct(item.value)}, the ${n(item.dryback ?? NaN)}% dryback from its own ${pct(item.peak)} peak`,
  ],
];

/** The zones the controller steers in a room (its descriptor's active ones), and each one's name. */
function steeredZones(states: States, room: Room) {
  const config = descriptor(states, room);
  const names = config?.attributes.zone_names as Record<string, unknown> | undefined;
  const name = (id: number) => {
    const value = names?.[String(id)];
    return typeof value === "string" && value.trim() ? value.trim() : `Zone ${id}`;
  };
  const count = Number(config?.attributes.num_zones);
  const configured = Array.from({ length: Number.isFinite(count) ? count : 0 }, (_, i) => i + 1);
  const listed = config?.attributes.active_zone_ids;
  const active = Array.isArray(listed)
    ? configured.filter((id) => (listed as unknown[]).includes(id))
    : configured;
  return { active, name };
}

/** On one valve, the zones still in the room's reading (`read`, by name) while another's own probe is
 * out of it, and that in words. The controller then waters the room on their readings
 * (_group_readings), and its "all zones in band" is of them alone. Each zone's safety status carries
 * its own reading, null while it is out. Null in any other room, and in one with every zone out,
 * which is blind and says so itself. */
function unreadZones(states: States, room: Room): { read: string; words: string } | null {
  if (!oneValveRoom(states, room)) return null;
  const { active, name } = steeredZones(states, room);
  const own = (id: number) =>
    resolve(states, room, "sensor", `zone_${id}_safety_status`)?.attributes.vwc;
  const out = active.filter((id) => own(id) === null).map(name);
  const read = active.filter((id) => typeof own(id) === "number").map(name);
  if (!out.length || !read.length) return null;
  const list = (items: string[]) =>
    items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
  return {
    read: list(read),
    words:
      `${list(out)} ${out.length === 1 ? "has" : "have"} no moisture reading, so the room is ` +
      `watered on ${read.length === 1 ? `${read[0]}'s reading` : "the other zones' readings"}.`,
  };
}

/** Each zone under the moisture level a shot fires at: who, its reading and the level, and when the
 * next shot comes, once the time between shots has passed (`timed`: one does). Null when no zone is
 * under one. A grow, 6 Dec 2026: 13 points under its dryback line, a shot every 30 minutes, and
 * between them the room said "all zones in band". A one-valve room has one reading and one next
 * shot, said once. Under a level with no wait left and no shot, something the controller checks
 * beyond these rules holds it, so no shot is promised. */
function underLevels(
  states: States,
  room: Room,
  now: number,
): { text: string; timed: boolean } | null {
  const { active, name } = steeredZones(states, room);
  const one = oneValveRoom(states, room);
  const n = (value: number) => value.toLocaleString(undefined, { maximumFractionDigits: 1 });
  const clock = (at: number) =>
    new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const said = (one ? active.slice(0, 1) : active).flatMap((id) => {
    const waiting = readWaiting(resolve(states, room, "sensor", `zone_${id}_waiting_for_app`), now);
    if (!waiting) return [];
    for (const [rule, level] of SHOT_LEVELS) {
      const item = waiting.conditions.find((condition) => condition.rule === rule);
      if (
        !item?.shot ||
        item.metric !== "vwc" ||
        typeof item.now !== "number" ||
        typeof item.value !== "number" ||
        !(item.now < item.value)
      )
        continue;
      // In a one-valve room the reading is the room's, but a dryback goes by one zone's own.
      const who = item.zone_name ?? (one ? "The room" : name(id));
      const shot =
        rule === "p3_emergency" ? "rescue shot" : rule === "p1_ramp" ? "ramp shot" : "shot";
      const at = item.in_min ? waiting.at + item.in_min * 60_000 : null;
      // A dryback hold shot its probe hasn't shown yet holds the next one back, until the wait ends
      // (`unshown_until`). A controller from before that limit gives no time to give.
      const since =
        (rule === "p3_hold" || rule === "p2_hold") && item.unshown
          ? Date.parse(item.unshown_at ?? "")
          : null;
      const until = since !== null ? Date.parse(item.unshown_until ?? "") : NaN;
      const ends = Number.isFinite(until);
      return [
        {
          at: ends ? Math.max(until, at ?? waiting.at) : (at ?? waiting.at),
          timed: ends || (since === null && at !== null),
          text:
            `${who} reads ${pct(item.now)}, under ${level(item, n)}.` +
            (since !== null
              ? ` The next ${shot} waits until its probe shows the ${Number.isFinite(since) ? clock(since) : "last"} one${ends ? `, or until ${clock(until)}` : ""}.`
              : at === null
                ? ""
                : ` The next ${shot} is at ${clock(at)}.`),
        },
      ];
    }
    return [];
  });
  return said.length
    ? {
        text: said
          .sort((a, b) => a.at - b.at)
          .map((item) => item.text)
          .join(" "),
        timed: said.some((item) => item.timed),
      }
    : null;
}

/** The room's zones without a moisture reading, from the controller's decision ("Z<zone> <phase> no
 * moisture reading…"): who, how they are watered meanwhile (on a timer, its next shot from what the
 * zone waits for; or with another zone's shots), and where to look. */
function noReadingWords(states: States, room: Room, blind: string[], now: number): string {
  const names = descriptor(states, room)?.attributes.zone_names as
    Record<string, unknown> | undefined;
  const name = (id: string) => {
    const value = names?.[id];
    return typeof value === "string" && value.trim() ? value.trim() : `Zone ${id}`;
  };
  const said = blind.flatMap((entry) => {
    const hit = /^Z(\d+) \S+ (.*)$/.exec(entry);
    return hit ? [{ id: hit[1], text: hit[2] }] : [];
  });
  if (!said.length) return blind.join(" · ");
  const ids = [...new Set(said.map((item) => item.id))];
  const one = ids.length === 1;
  const who = one
    ? name(ids[0])
    : `${ids.slice(0, -1).map(name).join(", ")} and ${name(ids.at(-1)!)}`;
  const copied = /watered with Z(\d+)'s shots/.exec(said[0].text)?.[1];
  const waiting = readWaiting(
    resolve(states, room, "sensor", `zone_${said[0].id}_waiting_for_app`),
    now,
  );
  const timer = waiting?.conditions.find((item) => item.rule === "blind_timer");
  const next = timer?.in_min
    ? `the next shot at ${new Date(waiting!.at + timer.in_min * 60_000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
    : "a shot due now";
  const how = copied
    ? `watered with ${name(copied)}'s shots`
    : timer
      ? `watered on a timer, with ${next} and then one every ${timer.every_min ?? 90} minutes`
      : null;
  return (
    `${who} ${one ? "has" : "have"} no moisture reading` +
    (how ? `, so ${one ? "it's" : "they're"} ${how}` : "") +
    `. Check ${one ? "its probe" : "their probes"}, and in Settings → Rooms & hardware which ${one ? "sensor it reads" : "sensors they read"}.`
  );
}

export function validateChange(room: RoomView, states: States, change: Change): string | null {
  if (!room.room.id || !readable(descriptor(states, room.room)))
    return "No current readable room descriptor.";
  if (change.entityId === room.waterView.entityId) {
    // How Water today reads is a choice of display for the room, not a target: a plan does not own it.
    const options = states[change.entityId]?.attributes.options;
    return Array.isArray(options) && options.includes(change.value)
      ? null
      : "Choose Zone total or Per plant.";
  }
  // How a zone's probes are read is not a target a plan owns.
  const probeChoice = room.zones
    .flatMap((z) => [z.probes.vwc, z.probes.ec])
    .find((choice) => choice?.entityId === change.entityId);
  if (probeChoice)
    return typeof change.value === "string" && probeChoice.options.includes(change.value)
      ? null
      : "Choose Average, Median, Lowest or Highest.";
  if (room.strategy.engaged && /^(number|select)[.]/.test(change.entityId))
    return "An active irrigation strategy owns these targets. Disarm it before editing manual setpoints.";
  const hardware = discoverRooms(states).flatMap((r) => {
    const attributes = descriptor(states, r)?.attributes || {};
    return [
      attributes.pump,
      attributes.mainline,
      ...Object.values(
        typeof attributes.valves === "object" && attributes.valves ? attributes.valves : {},
      ),
      // The reservoir's solenoids and dosers: only the controller app switches them, in a batch.
      ...BATCH_SWITCH_KEYS.map((key) => attributes[key]),
    ];
  });
  if (hardware.includes(change.entityId))
    return "Direct hardware control is not available in this dashboard.";
  if (
    change.entityId === room.engine.entityId &&
    discoverRooms(states).some((other) => {
      if (other.id === room.room.id) return false;
      const otherFlag =
        resolve(states, other, "sensor", "ai_heartbeat")?.attributes.enable_flag ??
        descriptor(states, other)?.attributes.enable_flag;
      return otherFlag === change.entityId;
    })
  )
    return "This watering switch is shared with another room. Switching it here would switch that room too.";
  const entity = states[change.entityId];
  if (!entity || !readable(entity)) return "Entity is missing or unavailable.";
  if (room.zones.some((z) => z.setPhaseEntity === change.entityId))
    return typeof change.value === "string" && /^P[0-3]$/.test(change.value)
      ? null
      : "Choose a phase from P0 to P3.";
  const choice = room.choices.find((c) => c.entityId === change.entityId);
  if (choice)
    return typeof change.value === "string" && choice.options.includes(change.value)
      ? null
      : "Select an available steering mode.";
  const field = room.settings.find((s) => s.entityId === change.entityId);
  if (field) {
    if (typeof change.value !== "number" || !Number.isFinite(change.value))
      return "Enter a finite number.";
    if (change.value < field.min || change.value > field.max)
      return `Value must be between ${field.min} and ${field.max}.`;
    const steps = (change.value - field.min) / field.step;
    if (Math.abs(steps - Math.round(steps)) > 1e-6) return `Value must follow step ${field.step}.`;
    return null;
  }
  const safeSwitches = new Set([
    room.engine.entityId,
    room.roomActiveEntity,
    room.autoSetpoints.entityId,
    room.ecStacking.entityId,
    room.ecShotSizing.entityId,
    room.autoBatches.entityId,
    room.refillOneAtATime.entityId,
    room.notifyVitals.entityId,
    room.notifyPredictions.entityId,
    ...room.zones.flatMap((z) => [
      z.enabledEntity,
      `switch.${ROOT}${room.room.prefix}zone_${z.id}_manual_override`,
    ]),
  ]);
  if (
    safeSwitches.has(change.entityId) &&
    /^(switch|input_boolean)\./.test(change.entityId) &&
    boolean(entity) !== null &&
    typeof change.value === "boolean"
  )
    return null;
  return "This entity is not an editable configuration control in the current room.";
}
