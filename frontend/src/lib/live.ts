import {
  logbookEntries,
  type LogbookEntry,
  type LogbookRequest,
  type TimelineRequest,
  type TimelineRows,
} from "./day-timeline";
import { HEARTBEATS, isHeartbeat } from "./controller-health";
import type { EntityState, HaNotification, States } from "./types";
import { statisticSamples, type CounterSample, type WaterRecordRequest } from "./water-use";

/** The part of Home Assistant's frontend websocket connection (`hass.connection`, from
 * home-assistant-js-websocket) this console uses when it runs inside Home Assistant. */
export interface LiveConnection {
  connected?: boolean;
  subscribeMessage<T>(
    callback: (message: T) => void,
    message: Record<string, unknown>,
  ): Promise<() => unknown>;
  sendMessagePromise?<T>(message: Record<string, unknown>): Promise<T>;
  addEventListener?(event: "ready", callback: () => void): void;
  removeEventListener?(event: "ready", callback: () => void): void;
}
export function liveConnection(session: { connection?: unknown } | undefined) {
  const connection = session?.connection as LiveConnection | undefined;
  return typeof connection?.subscribeMessage === "function" ? connection : null;
}

/** The installed PHASE Controller app's slug ("47e929e1_f2_control"), as the Supervisor lists it to
 * an administrator over Home Assistant's websocket: the running one, and of two running, the one at
 * the controller's `version`. Null when none is installed. */
export async function liveAppSlug(
  connection: LiveConnection,
  version: string | null,
): Promise<string | null> {
  const result = await connection.sendMessagePromise!<{
    addons?: { slug?: unknown; state?: unknown; version?: unknown }[];
  }>({ type: "supervisor/api", endpoint: "/addons", method: "get" });
  const apps = (Array.isArray(result?.addons) ? result.addons : []).filter(
    (app): app is { slug: string; state?: unknown; version?: unknown } =>
      typeof app?.slug === "string" && /^(?:[a-z0-9]+_)?f2_control$/.test(app.slug),
  );
  const running = apps.filter((app) => app.state === "started");
  return (
    (running.find((app) => version !== null && app.version === version) ?? running[0] ?? apps[0])
      ?.slug ?? null
  );
}

/** The notifications Home Assistant shows now, as its websocket lists them to any signed-in user. An
 * entry without an id is left out. */
export async function liveNotifications(connection: LiveConnection): Promise<HaNotification[]> {
  const result = await connection.sendMessagePromise!<unknown>({
    type: "persistent_notification/get",
  });
  return (Array.isArray(result) ? result : []).flatMap((item: unknown) => {
    if (!item || typeof item !== "object") return [];
    const {
      notification_id: id,
      title,
      message,
      created_at: created,
    } = item as Record<string, unknown>;
    if (typeof id !== "string" || !id) return [];
    const raised = typeof created === "string" ? Date.parse(created) : NaN;
    return [
      {
        id,
        title: typeof title === "string" ? title : "",
        message: typeof message === "string" ? message : "",
        raised: Number.isFinite(raised) ? raised : null,
      },
    ];
  });
}

/** Home Assistant's compressed state, as `subscribe_entities` sends it (times in epoch seconds;
 * `lu` is left out when it equals `lc`). */
interface CompressedState {
  s?: string;
  a?: Record<string, unknown>;
  lc?: number;
  lu?: number;
}
export interface EntityUpdate {
  /** Added entities, and every subscribed entity in the first event of a subscription. */
  a?: Record<string, CompressedState>;
  /** Changed entities: "+" new values, "-" removed attribute keys. */
  c?: Record<string, { "+"?: CompressedState; "-"?: { a?: string[] } }>;
  /** Removed entities. */
  r?: string[];
}
const time = (seconds: number | undefined) =>
  typeof seconds === "number" ? new Date(seconds * 1000).toISOString() : undefined;

/** Recorder rows in the compressed form the websocket sends: `lu` on every row, `lc` only where it
 * differs, `a` only when attributes were asked for. */
export function compressedRows(result: unknown, attributes: boolean): TimelineRows {
  if (!result || typeof result !== "object")
    throw new Error("Home Assistant returned invalid history.");
  const rows: TimelineRows = {};
  for (const [id, list] of Object.entries(result as Record<string, unknown>)) {
    if (!Array.isArray(list)) continue;
    rows[id] = list
      .flatMap((row: CompressedState | null) => {
        const seconds = row?.lu ?? row?.lc;
        return typeof seconds === "number" && Number.isFinite(seconds)
          ? [
              {
                state: String(row!.s ?? ""),
                time: seconds * 1000,
                ...(attributes && row!.a ? { attributes: row!.a } : {}),
              },
            ]
          : [];
      })
      .sort((a, b) => a.time - b.time);
  }
  return rows;
}
/** One grow-day of history over Home Assistant's own websocket (`history/history_during_period`):
 * state changes without attributes in one request, every change of the decision sensor with
 * them in another. */
export async function liveHistory(
  connection: LiveConnection,
  request: TimelineRequest,
  timeoutMs = 30_000,
): Promise<TimelineRows> {
  const ask = async (ids: string[], attributes: boolean) =>
    ids.length
      ? compressedRows(
          await connection.sendMessagePromise!({
            type: "history/history_during_period",
            start_time: new Date(request.start).toISOString(),
            end_time: new Date(request.end).toISOString(),
            entity_ids: ids,
            include_start_time_state: true,
            significant_changes_only: !attributes,
            minimal_response: !attributes,
            no_attributes: !attributes,
          }),
          attributes,
        )
      : {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error("Home Assistant did not return the day's history in time.")),
      timeoutMs,
    );
  });
  try {
    const [plain, detailed] = await Promise.race([
      Promise.all([ask(request.entityIds, false), ask(request.attributeIds, true)]),
      deadline,
    ]);
    return { ...plain, ...detailed };
  } finally {
    clearTimeout(timer);
  }
}

/** Some entities' logbook lines over a span, over Home Assistant's own websocket
 * (`logbook/get_events`), with who or what made each change. */
export async function liveLogbook(
  connection: LiveConnection,
  request: LogbookRequest,
  timeoutMs = 30_000,
): Promise<LogbookEntry[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error("Home Assistant did not return the logbook in time.")),
      timeoutMs,
    );
  });
  try {
    return logbookEntries(
      await Promise.race([
        connection.sendMessagePromise!({
          type: "logbook/get_events",
          start_time: new Date(request.start).toISOString(),
          end_time: new Date(request.end).toISOString(),
          entity_ids: request.entityIds,
        }),
        deadline,
      ]),
    );
  } finally {
    clearTimeout(timer);
  }
}

/** Water-today counters as hourly long-term statistics over Home Assistant's own websocket
 * (`recorder/statistics_during_period`). Home Assistant keeps these indefinitely; its recorded
 * history only for the recorder's purge window. */
export async function liveStatistics(
  connection: LiveConnection,
  request: WaterRecordRequest,
  timeoutMs = 60_000,
): Promise<Record<string, CounterSample[]>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error("Home Assistant did not return the water statistics in time.")),
      timeoutMs,
    );
  });
  try {
    return statisticSamples(
      await Promise.race([
        connection.sendMessagePromise!({
          type: "recorder/statistics_during_period",
          start_time: new Date(request.start).toISOString(),
          end_time: new Date(request.end).toISOString(),
          statistic_ids: request.entityIds,
          period: "hour",
          types: ["state"],
        }),
        deadline,
      ]),
    );
  } finally {
    clearTimeout(timer);
  }
}

/** One subscribe_entities event applied to a snapshot, as home-assistant-js-websocket applies it.
 * Returns the same object when nothing changed. */
export function applyEntityUpdate(states: States, update: EntityUpdate): States {
  let next: States | null = null;
  const write = () => (next ??= { ...states });
  for (const [id, state] of Object.entries(update.a ?? {})) {
    const changed = time(state.lc);
    write()[id] = {
      entity_id: id,
      state: String(state.s ?? ""),
      attributes: state.a ?? {},
      last_changed: changed,
      last_updated: time(state.lu) ?? changed,
    };
  }
  for (const id of update.r ?? []) if (id in (next ?? states)) delete write()[id];
  for (const [id, diff] of Object.entries(update.c ?? {})) {
    const current = (next ?? states)[id];
    // A change to an entity never seen is dropped; the next full fetch brings it.
    if (!current) continue;
    const add = diff["+"],
      remove = diff["-"]?.a;
    const entity: EntityState = { ...current };
    if (add?.s !== undefined) entity.state = add.s;
    if (add?.lc !== undefined) entity.last_changed = entity.last_updated = time(add.lc);
    else if (add?.lu !== undefined) entity.last_updated = time(add.lu);
    if (add?.a || remove) {
      entity.attributes = { ...current.attributes, ...add?.a };
      for (const key of remove ?? []) delete entity.attributes[key];
    }
    write()[id] = entity;
  }
  return next ?? states;
}

// What the controller publishes (over REST, so these do not exist until it has posted them once:
// after a Home Assistant restart with the controller stopped they are missing, not stale).
const ROOM_SENSORS = [
  ...HEARTBEATS,
  "app_status",
  "current_decision",
  "activity_log",
  "batch_status",
];
const ZONE_SENSORS = [
  "phase",
  "status",
  "safety_status",
  "last_irrigation_app",
  "daily_water_app",
  "weekly_water_app",
  "irrigation_count_app",
  "auto_setpoints",
  "waiting_for_app",
];
const ENTITY_ID = /^(?!.+__)(?!_)[\da-z_]+(?<!_)\.(?!_)[\da-z_]+(?<!_)$/;
/** Every entity this console reads: all crop_steering entities, whatever the room descriptors and
 * heartbeats point at (kill switches, pumps, valves, tank and feed sensors), and the controller's
 * sensors for every configured zone, including the ones it has not posted yet. */
export function watchedEntities(states: States): string[] {
  const ids = new Set<string>();
  const visit = (value: unknown): void => {
    if (typeof value === "string") {
      if (Object.hasOwn(states, value)) ids.add(value);
    } else if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === "object") Object.values(value).forEach(visit);
  };
  for (const [id, entity] of Object.entries(states)) {
    if (!/^[a-z_]+\.crop_steering_/.test(id)) continue;
    ids.add(id);
    if (isHeartbeat(id)) visit(entity.attributes.enable_flag);
    if (!/^sensor\.crop_steering_.*engine_config$/.test(id)) continue;
    visit(entity.attributes);
    const { prefix, num_zones } = entity.attributes;
    if (typeof prefix !== "string") continue;
    const root = `sensor.crop_steering_${prefix}`;
    for (const key of ROOM_SENSORS) ids.add(root + key);
    for (let zone = 1; zone <= Math.min(Number(num_zones) || 0, 64); zone++) {
      for (const key of ZONE_SENSORS) ids.add(`${root}zone_${zone}_${key}`);
      ids.add(`${root}vwc_zone_${zone}`);
      ids.add(`${root}ec_zone_${zone}`);
    }
  }
  // One malformed id would make Home Assistant reject the whole subscription.
  return [...ids].filter((id) => ENTITY_ID.test(id)).sort();
}

export interface PageEvents {
  hidden(): boolean;
  on(event: "visibilitychange" | "focus", handler: () => void): () => void;
}
function browserPage(): PageEvents {
  const page = typeof document === "undefined" ? undefined : document;
  const view = typeof window === "undefined" ? undefined : window;
  return {
    hidden: () => page?.hidden === true,
    on(event, handler) {
      const target = event === "focus" ? view : page;
      if (typeof target?.addEventListener !== "function") return () => {};
      target.addEventListener(event, handler);
      return () => target.removeEventListener(event, handler);
    },
  };
}
/** Runs `run` every `interval` ms while the page is visible, and at once when it is shown or
 * focused again: at most once per `gap` ms, as showing a tab also focuses it and focus comes and
 * goes. Returns stop. */
export function whileVisible(
  run: () => void,
  interval: number,
  page: PageEvents = browserPage(),
  gap = 10_000,
): () => void {
  let last = -Infinity;
  const tick = (resume: boolean) => {
    if (page.hidden() || (resume && Date.now() - last < gap)) return;
    last = Date.now();
    run();
  };
  const timer = setInterval(() => tick(false), interval);
  const off = [page.on("visibilitychange", () => tick(true)), page.on("focus", () => tick(true))];
  return () => {
    clearInterval(timer);
    off.forEach((stop) => stop());
  };
}
