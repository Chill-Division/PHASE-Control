import type { HistoryRequest, HistoryWindow } from "./comparison-types";
import type { LogbookEntry, LogbookRequest, TimelineRequest, TimelineRows } from "./day-timeline";
import type { OperatorAction } from "./operator-types";
import type { AutoSetpointStatus } from "./auto-setpoints";
import type { Waiting } from "./waiting-for";
import type { WaterRecord, WaterRecordRequest } from "./water-use";
import type { ProbeChoice } from "./probes";
export interface EntityState {
  entity_id: string;
  state: string;
  attributes: Record<string, unknown>;
  last_changed?: string;
  last_updated?: string;
}
export type States = Record<string, EntityState>;
export interface Room {
  id: string;
  name: string;
  prefix: string;
}
export interface Metric {
  entityId: string | null;
  label: string;
  value: number | null;
  unit: string;
  /** A room metric: the zone reading it totals or averages. */
  key?: "vwc" | "ec" | "water" | "shots";
}
export interface Setting {
  entityId: string;
  label: string;
  /** The label in a sentence or beside a line: "Maintenance trigger". */
  short?: string;
  description: string;
  value: number | null;
  min: number;
  max: number;
  step: number;
  unit: string;
  group: string;
  zoneId?: number;
}
export interface Choice {
  entityId: string;
  label: string;
  value: string | null;
  options: string[];
  zoneId?: number;
}
export interface Zone {
  id: number;
  name: string;
  enabledEntity: string | null;
  enabled: boolean | null;
  /** The zone's Manual Override switch: on, the controller fires no shot in the zone (a pause set
   * in Home Assistant, or by the set_manual_override service). Null entity: none. */
  overrideEntity: string | null;
  override: boolean | null;
  /** When an override on a timer ends (epoch ms); null for one with no end, or none. */
  overrideUntil: number | null;
  /** The zone's Set Phase select: the controller moves the zone to a phase picked there, once.
   * Null when the integration has none. */
  setPhaseEntity: string | null;
  valveEntity: string | null;
  valveOn: boolean | null;
  lastIrrigation: {
    entityId: string | null;
    timestamp: string | null;
    issue: string | null;
  };
  phase: string;
  vwc: Metric;
  ec: Metric;
  target: Metric;
  ecTarget: Metric;
  water: Metric;
  shots: Metric;
  status: string;
  /** The controller is not reporting: phase and status are its last word, not live. */
  stale: boolean;
  fields: Setting[];
  sensors: EntityState[];
  /** Setpoint supervisor status; null when this zone has no supervisor sensor. */
  auto: AutoSetpointStatus | null;
  /** What would move the zone next, as the controller worked it out; null when it is not fresh. */
  waiting: Waiting | null;
  /** How the zone's probes become its moisture and its EC reading; null where its sensor does not
   * list them. */
  probes: { vwc: ProbeChoice | null; ec: ProbeChoice | null };
}
export interface LogEvent {
  id: string;
  timestamp: string;
  message: string;
  type: "water" | "phase" | "warning" | "info";
  zoneId?: number;
}
export interface Notice {
  id: string;
  title: string;
  detail: string;
  severity: "warning" | "critical" | "info";
  zoneId?: number;
}
/** A notification Home Assistant shows now, one of its persistent notifications. */
export interface HaNotification {
  id: string;
  title: string;
  message: string;
  /** When it was raised, or raised again under the same id, in epoch ms. Null when unreadable. */
  raised: number | null;
}
export interface RoomView {
  room: Room;
  zones: Zone[];
  engine: { entityId: string | null; enabled: boolean | null };
  metrics: Metric[];
  events: LogEvent[];
  entities: EntityState[];
  settings: Setting[];
  choices: Choice[];
  strategy: { status: string; engaged: boolean; valid: boolean };
  alerts: Notice[];
  /** False only when switch.crop_steering_<prefix>room_active reports "off". */
  roomActive: boolean;
  /** Watering waits for the reservoir with nothing to refill it by itself (model.ts reservoirHold). */
  reservoirHold: { why: string; cannot: string } | null;
  /** Null when the controller has no room switch: the room is on and the control is hidden. */
  roomActiveEntity: string | null;
  autoSetpoints: { entityId: string | null; enabled: boolean | null };
  /** The room's EC stacking switch: on, P2 moves each zone's trigger toward its P2 EC target. */
  ecStacking: { entityId: string | null; enabled: boolean | null };
  /** The room's EC Shot Sizing switch: on, ramp and maintenance shots are sized by root-zone EC
   * against the phase's EC target; off, they go in as set. entityId null on an integration without
   * it, which sizes them by EC. */
  ecShotSizing: { entityId: string | null; enabled: boolean | null };
  /** The room's Automatic nutrient batches switch; entityId null on an integration without it. */
  autoBatches: { entityId: string | null; enabled: boolean | null };
  /** The room's Refill One Reservoir at a Time switch: on, its reservoir never takes fresh water
   * while another room's does; off, it fills alongside rooms set the same way. entityId null on an
   * integration without it, whose controller keeps every refill apart. */
  refillOneAtATime: { entityId: string | null; enabled: boolean | null };
  /** Whether the room is in the controller's vitals notification; entityId null on an integration
   * without the switch (the controller then includes it). */
  notifyVitals: { entityId: string | null; enabled: boolean | null };
  /** Whether the controller's vitals notification says what each zone will do next; entityId null
   * on an integration without the switch (the controller then includes it). */
  notifyPredictions: { entityId: string | null; enabled: boolean | null };
  /** How Water today reads in this room, from its select (entityId null: an integration without it,
   * the zone total). */
  waterView: { entityId: string | null; view: "zone" | "plant" };
}
/** One line per room: is it watering, and if not, why not and what to do. */
export interface RoomStatus {
  room: Room;
  /** "stopped": not watering until someone acts. "stale": the controller stopped reporting.
   * "warning": watered, but not as set up, until someone acts (no moisture reading: on a timer). */
  tone: "watering" | "holding" | "warning" | "stopped" | "stale" | "off";
  text: string;
  detail: string;
  /** When the controller last reported (epoch ms); null when it has not. */
  reportedAt: number | null;
  /** Where to fix it, when that is a page of this dashboard: a link after the detail. `mode`: the
   * fix is how the room runs, set through the mode pill's review (Steering for a room Watching
   * only, Watching only for a setup change waiting for watering off). `app`: the fix is the
   * controller app's own page in Home Assistant, which the Overview's band opens. */
  action?: { label: string; route: string; mode?: "steering" | "watching"; app?: true };
  /** Why the controller holds every zone in the room, in a few words for a zone's line ("a hardware
   * fault is latched"). Only while it does. */
  cause?: string;
}
export interface Change {
  entityId: string;
  value: number | boolean | string;
}
export interface WriteResult {
  applied: string[];
  failed: { entityId: string; reason: string }[];
}
export interface Series {
  entityId: string;
  label: string;
  points: { time: string; value: number }[];
}
export interface Controller {
  demo: boolean;
  connection: "connecting" | "live" | "demo" | "offline";
  error: string | null;
  lastUpdated: number | null;
  roomId: string;
  rooms: Room[];
  room: RoomView;
  states: States;
  refresh: () => Promise<void>;
  changeRoom: (id: string) => void;
  connect: (base: string, token: string) => Promise<void>;
  disconnect: () => void;
  write: (changes: Change[]) => Promise<WriteResult>;
  historyWindow: (request: HistoryRequest) => Promise<HistoryWindow>;
  /** `signal` stops a long read between its day-sized requests. `gaps`: a state that is not a
   * number comes back as a point whose value is NaN. The room's own entities, its reservoir level
   * sensor and the probes mapped to its zones. */
  history: (
    entityIds: string[],
    hours: number,
    signal?: AbortSignal,
    gaps?: boolean,
  ) => Promise<Series[]>;
  /** The PHASE Controller app's log, its last `lines` lines, as the Supervisor keeps it. Inside Home
   * Assistant, for an administrator. */
  appLog?: (lines: number, signal?: AbortSignal) => Promise<string>;
  /** Home Assistant's time zone, which the controller's log times are in. */
  timeZone?: () => Promise<string | null>;
  /** The notifications Home Assistant shows now, every one of them. Inside Home Assistant. */
  notifications?: () => Promise<HaNotification[]>;
  /** One grow-day of recorder history for the selected room's day timeline. */
  timeline: (request: TimelineRequest) => Promise<TimelineRows>;
  /** The logbook lines of the selected room's entities over a span: who or what changed them. */
  logbook: (request: LogbookRequest) => Promise<LogbookEntry[]>;
  /** The signed-in Home Assistant user, inside Home Assistant; null standalone or in the demo. */
  viewer: { id: string; name: string; admin: boolean } | null;
  /** The selected room's water-today counters over a span of grow-days (the Water use panel). */
  waterRecord: (request: WaterRecordRequest) => Promise<WaterRecord>;
  operator: <T>(action: OperatorAction, data?: Record<string, unknown>) => Promise<T>;
}
