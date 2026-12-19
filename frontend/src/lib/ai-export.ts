/**
 * Insights › Export for an AI assistant: one Markdown file with what an assistant needs to review a
 * room. Its setup and settings, what Auto setpoints has learned, the notifications up now, every
 * probe's readings and the controller's log, over the last 24 hours, 72 hours or 7 days, with a
 * brief on how PHASE works so the assistant can read them. Pure, apart from collectExport, which
 * reads them through the controller.
 */
import { descriptor, runningVersions } from "./model";
import { isPlumbingLayout, PLUMBING_LABELS } from "./plumbing";
import { mappedProbes } from "./probes";
import { waitingText } from "./waiting-for";
import type { Controller, HaNotification, RoomView, Series, States, Zone } from "./types";

/** The spans the export offers, in hours, and the one it starts on. */
export const EXPORT_HOURS = [24, 72, 168] as const;
export const DEFAULT_EXPORT_HOURS = 72;
/** Every minute, each zone logs its reading and what it waits for. The export keeps one of those
 * lines a zone every this many minutes, and each one at a change of phase. */
export const STATUS_EVERY_MIN = 15;
/** The log is read this many lines at a time, more each time it does not reach back far enough. */
const LOG_LINES_FIRST = 20_000;
const LOG_LINES_MOST = 320_000;

export interface Column {
  entityId: string;
  /** What the column is: a probe's name, or the reading a zone combines from its probes. */
  name: string;
  zone: string;
}
export interface Readings {
  columns: Column[];
  series: Series[];
}
/** The controller's log over the span, or why it could not be read. */
export type LogPart =
  { lines: string[]; from: string | null; complete: boolean } | { error: string };
/** The controller's notifications Home Assistant shows now, or why they could not be read. */
export type NotificationsPart = { list: HaNotification[] } | { error: string };
export interface ExportData {
  room: RoomView;
  states: States;
  timeZone: string;
  start: number;
  end: number;
  hours: number;
  moisture: Readings;
  ec: Readings;
  reservoir: Readings;
  log: LogPart;
  notifications: NotificationsPart;
}

const num = (value: number, digits: number) => String(Number(value.toFixed(digits)));
const cell = (value: unknown) =>
  value === null || value === undefined || value === ""
    ? "-"
    : String(value)
        .replace(/\|/g, "/")
        .replace(/\s*\n\s*/g, " ");

/** A time as the controller's log writes it, in Home Assistant's time zone: "2026-12-13 09:53",
 * with ":07" seconds when asked. */
export function stamp(ms: number, timeZone: string, seconds = false): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(new Date(ms))
      .map((part) => [part.type, part.value]),
  );
  const time = `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
  return seconds ? `${time}:${parts.second}` : time;
}

/** Rows of a readings table: one for each step in which a column's reading changed, each cell the
 * reading at the end of that step. A cell is blank before a column's first reading, and while it
 * had none (a point whose value is not a number). */
export function readingRows(
  series: Series[],
  start: number,
  end: number,
  stepMin: number,
  digits: number,
  timeZone: string,
): string[] {
  const step = stepMin * 60_000;
  const lists = series.map((one) =>
    one.points
      .map((point) => ({ time: Date.parse(point.time), value: point.value }))
      .filter((point) => Number.isFinite(point.time))
      .sort((a, b) => a.time - b.time),
  );
  const at = lists.map(() => 0);
  const rows: string[] = [];
  let last: string | null = null;
  for (let time = Math.ceil(start / step) * step; time <= end; time += step) {
    const cells = lists.map((list, i) => {
      while (at[i] < list.length && list[at[i]].time <= time) at[i]++;
      const point = list[at[i] - 1];
      return point && Number.isFinite(point.value) ? num(point.value, digits) : "";
    });
    const row = cells.join(",");
    if (row !== last) rows.push(`${stamp(time, timeZone)},${row}`);
    last = row;
  }
  return rows;
}

const STAMPED = /^(\d{4}-\d\d-\d\d \d\d:\d\d):\d\d (.*)$/;
// A zone's line of the minute: "Room A · Bench 1 (Z1) · P3 · VWC 77.1% · ...", its room and zone
// first unless the controller has one unnamed room.
const STATUS = /^(?:(.*?) · )?(P[0-3]) · (?:VWC \d|no probe reading)/;
// The app's web server says every page it serves.
const ACCESS = /^\S+ - \S+ \[[^\]]+\] "[A-Z]+ /;

/** Whether a line of the log, or a notification's title, is about one of the controller's other
 * rooms (`others`, as the log names them). Each starts with where it is, "Room B · Zone 1 · " or
 * "Room B: ", and an alert's line in the log with "ALERT " before that. */
function aboutOthers(words: string, others: string[]): boolean {
  const where = words.startsWith("ALERT ") ? words.slice(6) : words;
  return others.some((name) => where.startsWith(`${name} · `) || where.startsWith(`${name}: `));
}

/** The log's lines from `since` ("2026-12-13 09:53", the controller's local time) on: every line,
 * but a zone's line of the minute only every STATUS_EVERY_MIN minutes and at a change of phase, and
 * none about the controller's other rooms (`others`, as the log names them), their alerts included,
 * or its web server. `from` is the earliest time the log holds, and `complete` whether it reaches
 * back to `since`. */
export function logLines(
  text: string,
  since: string,
  others: string[],
): { lines: string[]; from: string | null; complete: boolean } {
  const lines: string[] = [];
  const said = new Map<string, string>();
  let from: string | null = null;
  let keep = false;
  for (const line of text.split(/\r?\n/)) {
    const stamped = STAMPED.exec(line);
    if (!stamped) {
      // A line without a time continues the one before it (a traceback): kept with it.
      if (keep && line.trim() && !ACCESS.test(line)) lines.push(line);
      continue;
    }
    const [, minute, words] = stamped;
    from ??= minute;
    keep = minute >= since && !aboutOthers(words, others);
    if (!keep) continue;
    const status = STATUS.exec(words);
    if (status) {
      const slot = Math.floor(Number(minute.slice(14, 16)) / STATUS_EVERY_MIN) * STATUS_EVERY_MIN;
      const mark = `${minute.slice(0, 14)}${String(slot).padStart(2, "0")} ${status[2]}`;
      const zone = status[1] ?? "";
      if (said.get(zone) === mark) {
        keep = false;
        continue;
      }
      said.set(zone, mark);
    }
    lines.push(line);
  }
  return { lines, from, complete: from !== null && from <= since };
}

/** The controller's notifications among those Home Assistant shows (ids starting "f2_"), newest
 * first. Those about the controller's other rooms (`others`, as the log names them) are left out,
 * and so is the vitals summary, whose readings the tables give in full. */
export function phaseNotifications(list: HaNotification[], others: string[]): HaNotification[] {
  return list
    .filter(
      (item) =>
        item.id.startsWith("f2_") && item.id !== "f2_vitals" && !aboutOthers(item.title, others),
    )
    .sort((a, b) => (b.raised ?? 0) - (a.raised ?? 0));
}

// The line every one of the controller's notifications ends with, which points to Help.
const HELP_LINE =
  /\s*Code CS-\d{3}\. What it means and what to do: PHASE Control → Help → Error codes\.\s*$/;

/** A notification as the export lists it: its title, when it was last raised and its message, on
 * one line and without its line that points to Help. */
function notificationLine(item: HaNotification, timeZone: string): string {
  const when = item.raised === null ? "" : `Last raised ${stamp(item.raised, timeZone)}. `;
  const words = item.message.replace(HELP_LINE, "").replace(/\s+/g, " ").trim();
  return `- **${item.title || item.id}.** ${when}${words}`;
}

/** The log, read through `read` (its last N lines), far enough back to reach `since`, or as far as
 * it goes. */
export async function readLog(
  read: (lines: number) => Promise<string>,
  since: string,
  others: string[],
): Promise<{ lines: string[]; from: string | null; complete: boolean }> {
  for (let count = LOG_LINES_FIRST; ; count *= 2) {
    const text = await read(count);
    const got = logLines(text, since, others);
    const all = text.split(/\r?\n/).filter((line) => line.trim()).length < count;
    if (got.complete || all || count >= LOG_LINES_MOST) return got;
  }
}

const BRIEF = `## How to read this

This file comes from PHASE Control, crop-steering irrigation for Home Assistant. It holds one room's setup, its settings, what the controller has learned about each zone, the notifications up now, every probe's readings and the controller's log, so that an assistant can review how the room is watering and suggest what to change. Shot sizes, targets and readings are the controller's own numbers.

How PHASE waters, in brief:

- Each grow-day runs four phases in order. **P0** starts at lights-on and fires no shots while the substrate dries back, until it has dried by the additional dryback from its highest reading since lights-on, or P0's longest wait is over, or moisture is under the rescue level. **P1** is the ramp. Its shots grow by a step each time and are spaced by the time between P1 shots, until moisture reaches the Peak target (or Full saturation, if that is lower), the minimum P1 shots have gone in, any additional runoff has gone through, and root-zone EC is no more than 15% over the P1 EC target. Maximum P1 shots ends it anyway. **P2** fires a maintenance shot whenever moisture reads under the maintenance trigger. **P3** starts in the last 3 hours before lights-off, or at lights-off, and lets the zone dry back overnight toward the P3 dryback target, then holds it there with hold shots. A rescue shot fires whenever moisture is under the rescue level.
- A shot's size is a percentage of the substrate. 1% is 1% of each plant's substrate volume, for every plant in the zone. How long it runs comes from the plant count, drippers per plant and each dripper's flow.
- A dryback is a percentage of the day's peak. A 30% dryback from an 84% peak ends at 58.8%.
- Each zone's moisture and EC come from its probes, combined by the zone's choice (Average, Median, Lowest or Highest). In a room whose zones share one valve, every zone gets the same shots, and each zone dries back from its own peak of the day.
- EC shot sizing scales ramp and maintenance shots by root-zone EC against the phase's EC target. Under half the target they go in at half size, under 0.8 of it at 0.7, and over it they get bigger, up to double over 1.5 times it. A ramp relearning its peak goes in at full size.
- Auto setpoints learns each zone from its own shots. It records what each shot kept (its rise 20 minutes on, or just before the next shot), how many points a 1% shot lifts the zone (its gain), how fast the zone dries by day and by night, and its peak, where two ramp shots in a row stop lifting it (a plateau). A plateau's peak is held for 3 days, then the ramp aims a point higher. Relearn peak forgets the peak, and the next ramp finds a new one, which has to hold for two more shots. With Auto setpoints on, it sets the Peak target, Full saturation and the maintenance trigger from what it has learned. By day the trigger sits one maintenance shot under the peak. Two maintenance shots in a row that keep nothing near the peak show where the zone settles once a shot's water has drained, and the trigger then stays one maintenance shot under that level until Relearn peak.

Notifications now gives the controller's notifications showing in Home Assistant, each title ending in its error code, then what the dashboard's Overview lists under Needs you.

The log's lines start with the controller's local time. A line about a zone names its room and zone, "Room A · Bench 1 (Z1)". Every minute each zone logs its reading and what it waits for next. This export keeps one of those lines every ${STATUS_EVERY_MIN} minutes and at each change of phase, and every other line about this room or the whole controller. The readings tables give moisture each minute in which a reading changed, and EC and the reservoir every 5 minutes. A cell is the reading at the end of that minute, and a blank cell means no reading.`;

const lineCount = (count: number) =>
  `${count.toLocaleString("en-NZ")} line${count === 1 ? "" : "s"}`;
const yesNo = (value: boolean | null) => (value === null ? "-" : value ? "On" : "Off");

function table(head: string[], rows: unknown[][]): string {
  return [
    `| ${head.join(" | ")} |`,
    `| ${head.map(() => "---").join(" | ")} |`,
    ...rows.map((row) => `| ${row.map(cell).join(" | ")} |`),
  ].join("\n");
}

function zoneSection(zone: Zone, room: RoomView, timeZone: string): string {
  const reading = (value: number | null, unit: string, digits = 1) =>
    value === null ? "-" : `${num(value, digits)}${unit}`;
  const next = zone.waiting
    ? waitingText(zone.waiting, {
        number: (value) => num(value, 2),
        clock: (ms) => stamp(ms, timeZone).slice(11),
      })
    : null;
  const now = table(
    ["Now", "Value"],
    [
      ["Phase", zone.phase],
      ["Status", zone.status],
      ["Moisture", reading(zone.vwc.value, "%")],
      ["Root-zone EC", reading(zone.ec.value, " mS/cm", 2)],
      [zone.target.label, reading(zone.target.value, "%")],
      [zone.ecTarget.label, reading(zone.ecTarget.value, " mS/cm", 2)],
      ["Water today", reading(zone.water.value, ` ${zone.water.unit}`)],
      ["Shots today", zone.shots.value],
      ["Watering", yesNo(zone.enabled)],
      ["Next", next],
    ],
  );
  const probes = (["vwc", "ec"] as const).flatMap((kind) => {
    const choice = zone.probes[kind];
    if (!choice) return [];
    return choice.readings.map((probe) => [
      kind === "vwc" ? "Moisture" : "EC",
      choice.method,
      probe.name,
      probe.entityId,
      num(probe.value, 2),
    ]);
  });
  const auto = zone.auto;
  const learned = auto
    ? table(
        ["Auto setpoints", "Value"],
        [
          ["State", auto.state],
          ["Learned peak", auto.learnedPeak === null ? "-" : `${num(auto.learnedPeak, 1)}%`],
          ["Settles once drained", auto.settles === null ? "-" : `${num(auto.settles, 1)}%`],
          ["Gain, points a 1% shot", auto.gain],
          ["Dryback by day, points an hour", auto.dayRate],
          ["Dryback by night, points an hour", auto.nightRate],
          ["Today's ramp", auto.p1Outcome],
          ["Days the peak is held", auto.holdDays],
          ["Relearning its peak", auto.relearning ? "Yes" : "No"],
          ["Paused because", auto.frozenReason],
          ["Last change", auto.lastChange],
          ["Tonight's dryback", auto.drybackNote],
          ["Maintenance shots stop at", auto.p2Stop],
        ],
      )
    : "This zone publishes no Auto setpoints status.";
  const settings = table(
    ["Setting", "Value", "Unit", "Entity"],
    [
      ...room.choices
        .filter((choice) => choice.zoneId === zone.id)
        .map((choice) => [choice.label, choice.value, "", choice.entityId]),
      ...zone.fields.map((field) => [field.label, field.value, field.unit, field.entityId]),
    ],
  );
  return [
    `### ${zone.name} (zone ${zone.id})`,
    now,
    probes.length
      ? table(["Probe for", "Combined by", "Probe", "Entity", "Reading now"], probes)
      : "No probe readings are listed for this zone.",
    learned,
    settings,
  ].join("\n\n");
}

function readingsSection(
  title: string,
  readings: Readings,
  data: ExportData,
  stepMin: number,
  digits: number,
): string {
  if (!readings.columns.length) return "";
  const legend = table(
    ["Column", "Zone", "What", "Entity"],
    readings.columns.map((column, i) => [`c${i + 1}`, column.zone, column.name, column.entityId]),
  );
  const rows = readingRows(readings.series, data.start, data.end, stepMin, digits, data.timeZone);
  const head = ["time", ...readings.columns.map((_, i) => `c${i + 1}`)].join(",");
  return [`### ${title}`, legend, ["```csv", head, ...rows, "```"].join("\n")].join("\n\n");
}

/** The whole export, as Markdown. */
export function buildExport(data: ExportData): string {
  const { room, states } = data;
  const name = room.room.name || "Room";
  const versions = runningVersions(states, room.room);
  const config = descriptor(states, room.room)?.attributes ?? {};
  const roomSettings = room.settings.filter((setting) => setting.zoneId === undefined);
  const head = [
    `# PHASE Control export: ${name}`,
    `Exported ${stamp(data.end, data.timeZone)} (${data.timeZone}) from the Insights page. It covers the ${data.hours} hours from ${stamp(data.start, data.timeZone)} to ${stamp(data.end, data.timeZone)}, all times in ${data.timeZone}.`,
    table(
      ["Room", "Value"],
      [
        ["Room", name],
        ["Integration version", versions.integration],
        ["Controller version", versions.controller],
        ["Zones", room.zones.map((zone) => `${zone.name} (zone ${zone.id})`).join(", ")],
        [
          "Plumbing",
          isPlumbingLayout(config.plumbing) ? PLUMBING_LABELS[config.plumbing] : "Not declared",
        ],
        ["Pump", config.pump],
        ["Main line", config.mainline],
        [
          "Valves",
          Object.entries((config.valves as Record<string, unknown>) ?? {})
            .map(([zone, valve]) => `zone ${zone} ${String(valve)}`)
            .join(", "),
        ],
        ["Watering", yesNo(room.engine.enabled)],
        ["Room on", room.roomActive ? "Yes" : "No"],
        ["Auto setpoints", yesNo(room.autoSetpoints.enabled)],
        ["EC shot sizing", yesNo(room.ecShotSizing.enabled)],
        ["EC stacking", yesNo(room.ecStacking.enabled)],
        ["Automatic nutrient batches", yesNo(room.autoBatches.enabled)],
        ["Irrigation strategy", room.strategy.status],
        ["Watering waits for the reservoir", room.reservoirHold?.why ?? "No"],
      ],
    ),
  ].join("\n\n");
  const alerts = room.alerts.length
    ? room.alerts.map((alert) => `- **${alert.title}.** ${alert.detail}`).join("\n")
    : "None.";
  const raised =
    "error" in data.notifications
      ? `Home Assistant's notifications could not be read. ${data.notifications.error}`
      : data.notifications.list.length
        ? [
            "The controller's notifications for this room and for the controller as a whole, newest first. The time on each is when it was last raised. Most are raised again every 30 minutes while their cause lasts.",
            data.notifications.list.map((item) => notificationLine(item, data.timeZone)).join("\n"),
          ].join("\n\n")
        : "None.";
  const log =
    "error" in data.log
      ? `The controller's log could not be read. ${data.log.error} It can be downloaded from Home Assistant, under Settings → Apps → PHASE Controller → Log.`
      : [
          data.log.complete
            ? `${lineCount(data.log.lines.length)} from ${stamp(data.start, data.timeZone)}.`
            : `The log reaches back only to ${data.log.from ?? "now"}. Here is all of it, ${lineCount(data.log.lines.length)}.`,
          "```log",
          ...data.log.lines,
          "```",
        ].join("\n");
  return [
    head,
    BRIEF,
    "## Zones",
    ...room.zones.map((zone) => zoneSection(zone, room, data.timeZone)),
    "## Room settings",
    table(
      ["Setting", "Value", "Unit", "Entity"],
      [
        ...room.choices
          .filter((choice) => choice.zoneId === undefined)
          .map((choice) => [choice.label, choice.value, "", choice.entityId]),
        ...roomSettings.map((setting) => [
          setting.label,
          setting.value,
          setting.unit,
          setting.entityId,
        ]),
      ],
    ),
    "## Notifications now",
    "### In Home Assistant",
    raised,
    "### Needs you, on the Overview",
    alerts,
    "## Readings",
    readingsSection("Moisture (VWC %)", data.moisture, data, 1, 1),
    readingsSection("Root-zone EC (mS/cm)", data.ec, data, 5, 2),
    readingsSection("Reservoir level", data.reservoir, data, 5, 1),
    "## Controller log",
    log,
    "",
  ]
    .filter((part) => part !== "")
    .join("\n\n");
}

/** The file's name: "phase-room-c-2026-12-13-0953-72h.md". */
export function exportName(room: string, end: number, hours: number, timeZone: string): string {
  const slug =
    room
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "room";
  return `phase-${slug}-${stamp(end, timeZone)
    .replace(/[ :]/g, "-")
    .replace(/-(\d\d)-(\d\d)$/, "-$1$2")}-${hours}h.md`;
}

/** Each zone's probes for one reading, then the reading the zone combines from them. */
function columns(states: States, zones: Zone[], kind: "vwc" | "ec"): Column[] {
  return zones.flatMap((zone) => {
    const sensor = zone[kind].entityId;
    if (!sensor) return [];
    const probes = mappedProbes(states[sensor]).map((entityId) => ({
      entityId,
      name: String(states[entityId]?.attributes.friendly_name || entityId),
      zone: zone.name,
    }));
    const method = zone.probes[kind]?.method;
    return [
      ...probes,
      {
        entityId: sensor,
        name: `${zone.name}'s ${kind === "vwc" ? "moisture" : "EC"}${method ? `, ${method.toLowerCase()} of its probes` : ""}`,
        zone: zone.name,
      },
    ];
  });
}

/** Reads everything the export holds through the controller, then builds it. `step` says what it is
 * reading, for the button's label. */
export async function collectExport(
  controller: Controller,
  hours: number,
  step: (what: string) => void = () => {},
  signal?: AbortSignal,
): Promise<{ text: string; name: string }> {
  const { room, states } = controller;
  const end = Date.now(),
    start = end - hours * 3_600_000;
  const timeZone =
    (await controller.timeZone?.().catch(() => null)) ||
    Intl.DateTimeFormat().resolvedOptions().timeZone ||
    "UTC";
  const read = async (cols: Column[], label: string): Promise<Readings> => {
    if (!cols.length) return { columns: [], series: [] };
    step(label);
    const ids = [...new Set(cols.map((column) => column.entityId))];
    const series = await controller.history(ids, hours, signal, true);
    const byId = new Map(series.map((one) => [one.entityId, one]));
    return {
      columns: cols,
      series: cols.map(
        (column) => byId.get(column.entityId) ?? { ...column, label: column.name, points: [] },
      ),
    };
  };
  const moisture = await read(columns(states, room.zones, "vwc"), "moisture");
  const ec = await read(columns(states, room.zones, "ec"), "EC");
  const level = descriptor(states, room.room)?.attributes.reservoir_distance_sensor;
  const unit = typeof level === "string" ? states[level]?.attributes.unit_of_measurement : null;
  const reservoir = await read(
    typeof level === "string" && level
      ? [
          {
            entityId: level,
            name: `Reservoir level sensor${unit ? ` (${unit})` : ""}`,
            zone: "Room",
          },
        ]
      : [],
    "the reservoir",
  );
  step("the controller's log");
  // The log names a room as its descriptor does, or by its slug when it has no name.
  const others = controller.rooms
    .filter((other) => other.id !== room.room.id)
    .flatMap((other) => {
      const named = descriptor(states, other)?.attributes ?? {};
      return [named.room_name, named.slug, other.name].filter(
        (name): name is string => typeof name === "string" && name.trim() !== "",
      );
    });
  let log: LogPart;
  try {
    if (!controller.appLog) throw new Error("This dashboard can't read it.");
    const appLog = controller.appLog;
    log = await readLog((lines) => appLog(lines, signal), stamp(start, timeZone), others);
  } catch (error) {
    log = { error: error instanceof Error ? error.message : String(error) };
  }
  step("the notifications");
  let notifications: NotificationsPart;
  try {
    if (!controller.notifications) throw new Error("This dashboard can't read them.");
    notifications = { list: phaseNotifications(await controller.notifications(), others) };
  } catch (error) {
    notifications = { error: error instanceof Error ? error.message : String(error) };
  }
  const data: ExportData = {
    room,
    states,
    timeZone,
    start,
    end,
    hours,
    moisture,
    ec,
    reservoir,
    log,
    notifications,
  };
  return { text: buildExport(data), name: exportName(room.room.name, end, hours, timeZone) };
}

/** "72 hours", or "7 days" for a week. */
export const hoursLabel = (hours: number) =>
  hours >= 168 && hours % 24 === 0 ? `${hours / 24} days` : `${hours} hours`;
