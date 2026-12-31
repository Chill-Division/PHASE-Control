import { useState } from "react";
import { Download, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Empty, EventType, time } from "@/components/dashboard";
import type { Controller, LogEvent } from "@/lib/types";
import "./activity.css";

/** The day a record belongs to, as its heading: "Today", "Yesterday", "Tuesday 29 December". */
function dayHeading(at: number): string {
  if (!Number.isFinite(at)) return "Date not recorded";
  const midnight = (time: number) => new Date(time).setHours(0, 0, 0, 0);
  const days = Math.round((midnight(Date.now()) - midnight(at)) / 86_400_000);
  return days === 0
    ? "Today"
    : days === 1
      ? "Yesterday"
      : new Date(at).toLocaleDateString([], {
          weekday: "long",
          day: "numeric",
          month: "long",
          ...(days > 300 ? { year: "numeric" as const } : {}),
        });
}
/** Records in the order they come, split where the day changes. */
function byDay(events: LogEvent[]): { day: string; events: LogEvent[] }[] {
  const groups: { day: string; events: LogEvent[] }[] = [];
  for (const event of events) {
    const day = dayHeading(Date.parse(event.timestamp));
    if (groups.at(-1)?.day === day) groups.at(-1)!.events.push(event);
    else groups.push({ day, events: [event] });
  }
  return groups;
}

/** Insights › Activity: what the controller has recorded in this room, a card a day. */
export function ActivityPage({ controller }: { controller: Controller }) {
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState("all");
  const [zoneId, setZoneId] = useState("all");
  const events = controller.room.events.filter(
    (event) =>
      (kind === "all" || event.type === kind) &&
      (zoneId === "all" || String(event.zoneId) === zoneId) &&
      event.message.toLowerCase().includes(query.toLowerCase()),
  );
  function exportCsv() {
    const cell = (value: string) => `"${value.replace(/^[=+@-]/, "'$&").replaceAll('"', '""')}"`;
    const csv = [
      ["Timestamp", "Room", "Zone", "Type", "Message"],
      ...events.map((e) => [
        e.timestamp,
        controller.room.room.name,
        e.zoneId === undefined ? "Room" : String(e.zoneId),
        e.type,
        e.message,
      ]),
    ]
      .map((row) => row.map(cell).join(","))
      .join("\r\n");
    const url = URL.createObjectURL(new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `${
      controller.room.room.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "") || "room"
    }-activity-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return (
    <div className="page activity-page">
      <div className="activity-tools">
        <div className="search-field">
          <Search size={17} aria-hidden="true" />
          <Input
            aria-label="Search activity"
            placeholder="Search activity"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <select
          aria-label="Filter activity type"
          value={kind}
          onChange={(e) => setKind(e.target.value)}
        >
          <option value="all">Everything</option>
          <option value="water">Water</option>
          <option value="phase">Phase changes</option>
          <option value="warning">Warnings</option>
          <option value="info">Notes</option>
        </select>
        <select
          aria-label="Filter activity zone"
          value={zoneId}
          onChange={(e) => setZoneId(e.target.value)}
        >
          <option value="all">All zones</option>
          {controller.room.zones.map((zone) => (
            <option value={zone.id} key={zone.id}>
              {zone.name}
            </option>
          ))}
        </select>
        <Button variant="outline" disabled={!events.length} onClick={exportCsv}>
          <Download aria-hidden="true" />
          Export {events.length} {events.length === 1 ? "record" : "records"}
        </Button>
      </div>
      {events.length ? (
        byDay(events).map((group) => (
          <section className="sec" key={group.day} aria-label={group.day}>
            <div className="sec-head">
              <h2>{group.day}</h2>
            </div>
            <div className="card flush">
              <ol className="rows activity-rows">
                {group.events.map((event) => (
                  <li key={event.id}>
                    <time dateTime={event.timestamp}>{time(event.timestamp)}</time>
                    <span>
                      {controller.room.zones.find((z) => z.id === event.zoneId)?.name || "Room"}
                    </span>
                    <p>{event.message}</p>
                    <EventType type={event.type} />
                  </li>
                ))}
              </ol>
            </div>
          </section>
        ))
      ) : (
        <section className="card">
          <Empty
            title={controller.room.events.length ? "Nothing matches" : "No records yet"}
            detail={
              controller.room.events.length
                ? "Try another word, or take a filter off."
                : "The controller hasn’t given any. That doesn’t mean nothing was watered."
            }
            action={
              controller.room.events.length > 0 ? (
                <Button
                  variant="outline"
                  onClick={() => {
                    setQuery("");
                    setKind("all");
                    setZoneId("all");
                  }}
                >
                  Clear the filters
                </Button>
              ) : undefined
            }
          />
        </section>
      )}
      <p className="footnote">
        These are the controller’s own records. Home Assistant’s logbook may hold more, further
        back.
      </p>
    </div>
  );
}
