import { loadHistoryWindow } from "./comparison-history";
import type { HistoryRequest } from "./comparison-types";
import {
  logbookEntries,
  type LogbookEntry,
  type LogbookRequest,
  type TimelineRequest,
  type TimelineRows,
} from "./day-timeline";
import type { OperatorAction } from "./operator-types";
import type { Change, EntityState, RoomView, Series, States, WriteResult } from "./types";
import { numeric, validateChange } from "./model";
import { liveConnection } from "./live";

export interface HassSession {
  callApi: <T>(method: string, path: string, data?: unknown) => Promise<T>;
  callService: (domain: string, service: string, data: Record<string, unknown>) => Promise<unknown>;
  /** Home Assistant's own websocket (`hass.connection`); see live.ts. */
  connection?: unknown;
  /** The signed-in Home Assistant user. */
  user?: { id?: string; name?: string; is_admin?: boolean };
  /** A request whose answer is not JSON, as a fetch Response (newer Home Assistant frontends). */
  callApiRaw?: (
    method: string,
    path: string,
    parameters?: unknown,
    headers?: Record<string, string>,
    signal?: AbortSignal,
  ) => Promise<Response>;
  /** The session's tokens, for a fetch where callApiRaw is missing. */
  auth?: { data?: { access_token?: string } };
  /** Home Assistant's configuration: its time zone. */
  config?: { time_zone?: string };
}
export function findSession(base?: string): HassSession | undefined {
  if (typeof window === "undefined") return;
  for (const target of [window.parent, window]) {
    try {
      if (base && new URL(base).origin !== target.location.origin) continue;
      const root = target.document.querySelector("home-assistant") as
        (Element & { hass?: HassSession }) | null;
      const session = root?.hass;
      if (session) return session;
    } catch {
      /* Cross-origin parent; still inspect this window. */
    }
  }
}
export function haSessionToken(): string {
  try {
    const value = JSON.parse(localStorage.getItem("hassTokens") || "null");
    return typeof value?.access_token === "string" ? value.access_token : "";
  } catch {
    return "";
  }
}
export function asStates(payload: unknown): States {
  if (!Array.isArray(payload))
    throw new Error("Home Assistant returned an invalid states response.");
  return Object.fromEntries(
    payload
      .filter(
        (e): e is EntityState =>
          !!e &&
          typeof e.entity_id === "string" &&
          typeof e.state === "string" &&
          !!e.attributes &&
          typeof e.attributes === "object",
      )
      .map((e) => [e.entity_id, e]),
  );
}
/** Rows of `GET history/period`: one array per entity, the first row naming it; a minimal
 * response leaves later rows with only `state` and `last_changed`. */
export function recordedRows(payload: unknown, attributes: boolean): TimelineRows {
  if (!Array.isArray(payload)) throw new Error("Home Assistant returned invalid history.");
  const rows: TimelineRows = {};
  for (const group of payload) {
    const id = Array.isArray(group) ? group[0]?.entity_id : undefined;
    if (typeof id !== "string") continue;
    rows[id] = (group as Partial<EntityState>[])
      .flatMap((row) => {
        const time = Date.parse(row?.last_updated ?? row?.last_changed ?? "");
        return typeof row?.state === "string" && Number.isFinite(time)
          ? [
              {
                state: row.state,
                time,
                ...(attributes ? { attributes: row.attributes ?? {} } : {}),
              },
            ]
          : [];
      })
      .sort((a, b) => a.time - b.time);
  }
  return rows;
}
export class HaClient {
  private controller = new AbortController();
  readonly base: string;
  constructor(
    base: string,
    private token = "",
    private session?: HassSession,
    private timeoutMs = 12_000,
  ) {
    const url = new URL(base || window.location.origin);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password)
      throw new Error("Enter a Home Assistant HTTP or HTTPS URL without embedded credentials.");
    this.base = url.origin;
  }
  dispose() {
    this.controller.abort();
  }
  private async request<T>(
    method: string,
    path: string,
    data?: unknown,
    inSession?: (session: HassSession) => Promise<unknown>,
    externalSignal?: AbortSignal,
  ): Promise<T> {
    if (externalSignal?.aborted) throw new DOMException("History request cancelled.", "AbortError");
    if (this.controller.signal.aborted) throw new Error("Connection was closed.");
    const abort = new AbortController();
    const cancel = () => abort.abort();
    this.controller.signal.addEventListener("abort", cancel, { once: true });
    externalSignal?.addEventListener("abort", cancel, { once: true });
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    const deadline = new Promise<never>((_, reject) => {
      onAbort = () =>
        reject(
          new Error(
            this.controller.signal.aborted
              ? "Connection was closed."
              : externalSignal?.aborted
                ? "History request cancelled."
                : "Home Assistant request timed out.",
          ),
        );
      abort.signal.addEventListener("abort", onAbort, { once: true });
      timeout = setTimeout(() => abort.abort(), this.timeoutMs);
    });
    try {
      const operation = this.session
        ? inSession
          ? inSession(this.session)
          : this.session.callApi<T>(method, path, data)
        : fetch(`${this.base}/api/${path}`, {
            method,
            headers: {
              ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
              "Content-Type": "application/json",
            },
            signal: abort.signal,
            ...(data === undefined ? {} : { body: JSON.stringify(data) }),
          }).then(async (response) => {
            if (!response.ok) {
              const detail = await response.json().catch(() => null);
              throw new Error(
                response.status === 401 || response.status === 403
                  ? "Home Assistant authentication failed or this action needs an administrator."
                  : typeof detail?.message === "string"
                    ? detail.message
                    : response.status === 500
                      ? "Home Assistant could not complete that (500). Its log, under Settings → System → Logs, says why."
                      : "Home Assistant request failed (" +
                        response.status +
                        "). Check that the integration is updated.",
              );
            }
            return response.json();
          });
      return (await Promise.race([operation, deadline])) as T;
    } finally {
      clearTimeout(timeout);
      this.controller.signal.removeEventListener("abort", cancel);
      externalSignal?.removeEventListener("abort", cancel);
      if (onAbort) abort.signal.removeEventListener("abort", onAbort);
    }
  }
  async operator<T>(action: OperatorAction, data: Record<string, unknown>): Promise<T> {
    const allowed = [
      "runs_get",
      "runs_save",
      "runs_archive",
      "runs_import",
      "strategy_get",
      "strategy_save",
      "strategy_preview",
      "strategy_activate",
      "strategy_disarm",
      "setup_read",
      "setup_create",
      "setup_save",
      "setup_remove",
      "stock_get",
      "stock_save",
      "stock_refill",
      "feed_get",
      "feed_save",
      "feed_mix",
      "feed_relearn",
      "feed_clear_warning",
      "test_shot",
      "relearn_peak",
      "whats_new_get",
      "whats_new_seen",
      "whats_new_tour_seen",
      "room_order_save",
      "phone_notifications_save",
      "phone_test",
    ];
    if (!allowed.includes(action)) throw new Error("Unsupported workspace action.");
    const outdated = new Error(
      "This action needs the updated PHASE Control integration. Open Setup for installation instructions.",
    );
    // Inside Home Assistant, over its websocket, the way its own frontend calls a service: a
    // refusal comes back with the integration's reason. Over REST, Home Assistant answers every
    // refusal with a bare "500 Internal Server Error" and the reason reaches only its log.
    const path = "services/crop_steering/" + action + "?return_response";
    const socket = liveConnection(this.session);
    const reply = socket?.sendMessagePromise
      ? (
          await this.request<{ response?: T }>("POST", path, data, () =>
            socket.sendMessagePromise!({
              type: "call_service",
              domain: "crop_steering",
              service: action,
              service_data: data,
              return_response: true,
            }).catch((error) => {
              throw error?.code === "not_found" ? outdated : error;
            }),
          )
        )?.response
      : (await this.request<{ service_response?: T }>("POST", path, data))?.service_response;
    if (reply === undefined) throw outdated;
    return reply;
  }
  async states(): Promise<States> {
    return asStates(await this.request("GET", "states"));
  }
  async state(entityId: string): Promise<EntityState> {
    return this.request("GET", `states/${encodeURIComponent(entityId)}`);
  }
  async service(domain: string, action: string, data: Record<string, unknown>): Promise<void> {
    await this.request("POST", `services/${domain}/${action}`, data, (session) =>
      session.callService(domain, action, data),
    );
  }
  async historyWindow(request: HistoryRequest) {
    return loadHistoryWindow(
      (path, signal) => this.request("GET", path, undefined, undefined, signal),
      request,
    );
  }
  /** One grow-day of history for the day timeline, in requests short enough for any URL limit. */
  async timeline(request: TimelineRequest): Promise<TimelineRows> {
    const read = async (ids: string[], attributes: boolean) => {
      const rows: TimelineRows = {};
      for (let index = 0; index < ids.length; index += 40) {
        const query = new URLSearchParams({
          end_time: new Date(request.end).toISOString(),
          filter_entity_id: ids.slice(index, index + 40).join(","),
          ...(attributes
            ? { significant_changes_only: "0" }
            : { minimal_response: "", no_attributes: "" }),
        });
        const start = new Date(request.start).toISOString();
        const payload = await this.request<unknown>("GET", `history/period/${start}?${query}`);
        Object.assign(rows, recordedRows(payload, attributes));
      }
      return rows;
    };
    return {
      ...(await read(request.entityIds, false)),
      ...(await read(request.attributeIds, true)),
    };
  }
  /** Some entities' logbook lines over a span, with who or what made each change: in requests
   * short enough for any URL limit, like the day's history. */
  async logbook(request: LogbookRequest): Promise<LogbookEntry[]> {
    const entries: LogbookEntry[] = [];
    for (let index = 0; index < request.entityIds.length; index += 40) {
      const query = new URLSearchParams({
        end_time: new Date(request.end).toISOString(),
        entity: request.entityIds.slice(index, index + 40).join(","),
      });
      const start = new Date(request.start).toISOString();
      entries.push(
        ...logbookEntries(await this.request<unknown>("GET", `logbook/${start}?${query}`)),
      );
    }
    return entries;
  }
  /** A GET whose answer is text, not JSON (the Supervisor's logs), within `timeoutMs`. */
  async text(path: string, signal?: AbortSignal, timeoutMs = 60_000): Promise<string> {
    const abort = new AbortController();
    const cancel = () => abort.abort();
    this.controller.signal.addEventListener("abort", cancel, { once: true });
    signal?.addEventListener("abort", cancel, { once: true });
    const timeout = setTimeout(cancel, timeoutMs);
    try {
      const session = this.session;
      const token = this.token || session?.auth?.data?.access_token || "";
      const response = session?.callApiRaw
        ? await session.callApiRaw("GET", path, undefined, undefined, abort.signal)
        : await fetch(`${this.base}/api/${path}`, {
            headers: token ? { Authorization: `Bearer ${token}` } : {},
            signal: abort.signal,
          });
      if (!response.ok)
        throw new Error(
          response.status === 401 || response.status === 403
            ? "It needs a Home Assistant administrator."
            : `Home Assistant answered ${response.status}.`,
        );
      return await response.text();
    } catch (error) {
      if (abort.signal.aborted && !signal?.aborted && !this.controller.signal.aborted)
        throw new Error("Home Assistant took too long to answer.");
      throw error;
    } finally {
      clearTimeout(timeout);
      this.controller.signal.removeEventListener("abort", cancel);
      signal?.removeEventListener("abort", cancel);
    }
  }
  /** Home Assistant's time zone, as its configuration says. */
  async timeZone(): Promise<string | null> {
    const zone = this.session?.config?.time_zone;
    if (zone) return zone;
    const config = await this.request<{ time_zone?: unknown }>("GET", "config");
    return typeof config?.time_zone === "string" ? config.time_zone : null;
  }
  /** `gaps`: a state that is not a number (unavailable, unknown) is kept as a point whose value is
   * NaN, so a chart or table can show the reading missing rather than holding its last value. */
  async history(
    entityIds: string[],
    hours: number,
    states: States,
    signal?: AbortSignal,
    gaps = false,
  ): Promise<Series[]> {
    if (!entityIds.length) return [];
    if (!Number.isFinite(hours) || hours <= 0 || hours > 720)
      throw new Error("History range must be between 0 and 720 hours.");
    const end = Date.now(),
      start = end - hours * 3_600_000;
    // One day per request, two at a time. A busy probe records thousands of changes a day: a
    // month of a room's two tank probes in one request took 19 s on a live install, past the request
    // timeout, and a day about 1 s. Each request needs its end_time; without one Home Assistant
    // stops at start + 24 h. Each day starts with the state then in force, the value held then.
    const days: number[] = [];
    for (let from = start; from < end; from += 86_400_000) days.push(from);
    const payloads: unknown[][] = [];
    let next = 0;
    const worker = async () => {
      while (next < days.length) {
        const index = next++,
          from = days[index];
        const query = new URLSearchParams({
          end_time: new Date(Math.min(end, from + 86_400_000)).toISOString(),
          filter_entity_id: entityIds.join(","),
          minimal_response: "",
          no_attributes: "",
        });
        try {
          const payload = await this.request<unknown>(
            "GET",
            `history/period/${new Date(from).toISOString()}?${query}`,
            undefined,
            undefined,
            signal,
          );
          if (!Array.isArray(payload)) throw new Error("Home Assistant returned invalid history.");
          payloads[index] = payload;
        } catch (error) {
          next = days.length; // no more requests once one has failed or been cancelled
          throw error;
        }
      }
    };
    await Promise.all([worker(), worker()]);
    return entityIds.map((entityId) => ({
      entityId,
      label: String(states[entityId]?.attributes.friendly_name || entityId),
      points: payloads.flatMap((payload) => {
        const rows = payload.find(
          (group: unknown) => Array.isArray(group) && group[0]?.entity_id === entityId,
        ) as EntityState[] | undefined;
        return (rows || []).flatMap((row) => {
          const value = numeric(row) ?? (gaps ? NaN : null);
          const time = row.last_changed || row.last_updated;
          return value !== null && time && Number.isFinite(Date.parse(time))
            ? [{ value, time }]
            : [];
        });
      }),
    }));
  }
}

export async function applyChanges(
  client: Pick<HaClient, "service" | "state">,
  room: RoomView,
  states: States,
  changes: Change[],
  isCurrent = () => true,
): Promise<WriteResult> {
  const result: WriteResult = { applied: [], failed: [] };
  const seen = new Set<string>();
  for (const change of changes) {
    let reason = !isCurrent()
      ? "Room or connection changed; remaining changes cancelled."
      : validateChange(room, states, change);
    if (seen.has(change.entityId)) reason = "Duplicate entity in this batch.";
    seen.add(change.entityId);
    if (reason) {
      result.failed.push({ entityId: change.entityId, reason });
      continue;
    }
    try {
      const domain = change.entityId.split(".")[0];
      await client.service(
        domain,
        domain === "number"
          ? "set_value"
          : domain === "select"
            ? "select_option"
            : change.value
              ? "turn_on"
              : "turn_off",
        {
          entity_id: change.entityId,
          ...(domain === "number"
            ? { value: change.value }
            : domain === "select"
              ? { option: change.value }
              : {}),
        },
      );
      const readback = await client.state(change.entityId);
      if (!isCurrent())
        throw new Error(
          "The room or the connection changed while this was being saved. Check it before trying again.",
        );
      const matches =
        typeof change.value === "number"
          ? numeric(readback) !== null && Math.abs(numeric(readback)! - change.value) < 1e-6
          : readback.state ===
            (typeof change.value === "boolean" ? (change.value ? "on" : "off") : change.value);
      if (readback.entity_id !== change.entityId || !matches)
        throw new Error(
          "Readback did not confirm the requested value. Refresh and review before retrying.",
        );
      result.applied.push(change.entityId);
    } catch (error) {
      result.failed.push({
        entityId: change.entityId,
        reason: error instanceof Error ? error.message : "Write failed.",
      });
    }
  }
  return result;
}
