import { useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { number, time as clock } from "@/components/dashboard";
import { useYesterday, type DayData, type DayEvent, type Lane } from "@/components/day-timeline";
import { inTime, type Upcoming } from "@/lib/coming-up";
import type { GrowDay } from "@/lib/day-timeline";
import type { Controller } from "@/lib/types";
import { plantText } from "@/lib/water-view";
import { typeset } from "@/lib/utils";
import "./day-lists.css";

/** How much a lane's shot gives: litres for the zone, or each plant's millilitres. */
const amountText = (lane: Lane | undefined, value: number | null) =>
  value === null || !lane
    ? ""
    : lane.view === "plant"
      ? `${plantText(value)} a plant`
      : `${number(value)} L`;

/** How long ago: "27 min ago", "1 h 2 min ago". */
const ago = (ms: number) => {
  const words = inTime(ms);
  return words === "now" ? "just now" : `${words.replace(/^in /, "")} ago`;
};

function More({ open, count, toggle }: { open: boolean; count: number; toggle: () => void }) {
  const Icon = open ? ChevronUp : ChevronDown;
  return (
    <div className="card-foot">
      <button type="button" className="link-button" aria-expanded={open} onClick={toggle}>
        {open ? "Show fewer" : `Show all ${count}`}
        <Icon aria-hidden="true" />
      </button>
    </div>
  );
}

/** The rest of the grow-day in order: each zone's shots, the phase changes and the lights. */
export function ComingUp({
  items,
  lanes,
  day,
  now,
  limit,
  loading,
  quiet,
}: {
  items: Upcoming[];
  lanes: Lane[];
  day: GrowDay | null;
  now: number;
  limit: number;
  loading: boolean;
  /** Why nothing is coming, when the room waters nothing. */
  quiet: string | null;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? items : items.slice(0, limit);
  const tomorrow = day && new Date(day.end).toDateString() !== new Date(now).toDateString();
  return (
    <section className="sec coming-up" aria-labelledby="coming-up-title" data-coming-up>
      <div className="sec-head">
        <h2 id="coming-up-title">Coming up</h2>
        {shown.some((item) => item.estimate) && (
          <span className="muted small">Times are forecasts</span>
        )}
      </div>
      <div className="card flush">
        {loading ? (
          <p className="day-list-note">Working out the rest of the day from today’s readings…</p>
        ) : (
          <>
            {quiet && <p className="day-list-note">{quiet}</p>}
            {shown.length > 0 && (
              <ol className="rows day-list">
                {shown.map((item, index) => {
                  const lane = lanes.find((other) => other.zone.id === item.zoneId);
                  return (
                    <li key={index}>
                      <span className="day-list-when">
                        {item.due ? "Now" : clock(item.time)}
                        <small>{item.due ? "due" : inTime(item.time - now)}</small>
                      </span>
                      <span className="day-list-who">{item.who}</span>
                      <p>{typeset(item.text)}</p>
                      <span className="day-list-end">
                        {/* Zones together may each get a different amount. */}
                        {item.shot && item.zones.length === 1 && item.who !== "All zones"
                          ? amountText(lane, lane?.sized(item.size ?? null) ?? null)
                          : ""}
                      </span>
                    </li>
                  );
                })}
                {/* The day's end, once the whole of it is on show. */}
                {day && shown.length === items.length && (
                  <li>
                    <span className="day-list-when">
                      {clock(day.end)}
                      <small>{tomorrow ? "tomorrow" : inTime(day.end - now)}</small>
                    </span>
                    <span className="day-list-who">Room</span>
                    <p>Lights on, a new grow-day</p>
                    <span />
                  </li>
                )}
              </ol>
            )}
            {!shown.length && !quiet && (
              <p className="day-list-note">Nothing more is expected before lights on.</p>
            )}
            {items.length > limit && (
              <More open={all} count={items.length} toggle={() => setAll(!all)} />
            )}
          </>
        )}
      </div>
    </section>
  );
}

const weekday = (at: number) => new Date(at).toLocaleDateString([], { weekday: "long" });
/** The day so far, newest first: phase changes, shots, holds and setting changes. Yesterday lists the
 * grow-day before in the same way, from its lights-on to today's, the night included, read from Home
 * Assistant's history the first time it is asked for. */
export function EarlierToday({
  controller,
  data,
  events,
  loading,
  limit,
}: {
  controller: Controller;
  data: DayData;
  events: DayEvent[];
  loading: boolean;
  limit: number;
}) {
  const [past, setPast] = useState(false);
  const [all, setAll] = useState(false);
  const yesterday = useYesterday(controller, data, past);
  const listed = past ? (yesterday.events ?? []) : events;
  const newest = [...listed].reverse();
  const shown = all ? newest : newest.slice(0, limit);
  const span = past ? yesterday.day : null;
  const show = (value: boolean) => {
    setPast(value);
    setAll(false);
  };
  return (
    <section className="sec earlier-today" aria-labelledby="earlier-title" data-earlier-today>
      <div className="sec-head">
        <h2 id="earlier-title">{past ? "Yesterday" : "Earlier today"}</h2>
        <div className="segmented sm" role="group" aria-label="Which grow-day">
          <button type="button" aria-pressed={!past} onClick={() => show(false)}>
            Today
          </button>
          <button type="button" aria-pressed={past} onClick={() => show(true)}>
            Yesterday
          </button>
        </div>
      </div>
      <div className="card flush">
        {past && yesterday.error ? (
          <p className="day-list-note">
            Yesterday’s history could not be loaded. {yesterday.error}{" "}
            <button type="button" className="link-button" onClick={yesterday.retry}>
              Try again
            </button>
          </p>
        ) : (past ? !yesterday.events && !!yesterday.day : loading) ? (
          <p className="day-list-note">
            Loading {past ? "yesterday’s" : "today’s"} recorded history…
          </p>
        ) : shown.length ? (
          <EventRows
            events={shown}
            when={(event) => (past ? weekday(event.time) : ago(data.now - event.time))}
          />
        ) : (
          <p className="day-list-note">
            {past ? "Nothing recorded yesterday." : "Nothing recorded yet today."}
          </p>
        )}
        {listed.length > limit && (
          <More open={all} count={listed.length} toggle={() => setAll(!all)} />
        )}
      </div>
      {span && (
        <p className="source">
          From lights on, {weekday(span.start)} {clock(span.start)}, to lights on,{" "}
          {weekday(span.end)} {clock(span.end)}.
        </p>
      )}
    </section>
  );
}

/** A grow-day's events as rows: when, whose, what happened and how much it gave. */
export function EventRows({
  events,
  when,
  place = true,
  notes = false,
}: {
  events: DayEvent[];
  /** The small line under each time. */
  when?: (event: DayEvent) => string;
  /** With whose each is; not on a zone's own page. */
  place?: boolean;
  /** With why each happened under it, on a zone's own page. Who changed a setting is always there. */
  notes?: boolean;
}) {
  return (
    <ol className="rows day-list" data-place={place || undefined}>
      {events.map((event, index) => (
        <li key={index} title={event.text}>
          <span className="day-list-when">
            {clock(event.time)}
            {when && <small>{when(event)}</small>}
          </span>
          {place && <span className="day-list-who">{event.place}</span>}
          <p data-kind={event.kind}>
            {event.what}
            {(notes || event.kind === "setting") && event.note && <small>{event.note}</small>}
          </p>
          <span className="day-list-end">{event.amount}</span>
        </li>
      ))}
    </ol>
  );
}
