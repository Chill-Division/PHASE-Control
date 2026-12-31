import { LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Empty, number } from "@/components/dashboard";
import { DayBars } from "@/components/day-bars";
import { fullDate, longDate } from "@/lib/dates";
import { useWaterUse, type WaterRow } from "@/lib/use-water-use";
import { waterTitle } from "@/lib/water-story";
import type { GrowStart, WaterRecord } from "@/lib/water-use";
import { zonePlants } from "@/lib/water-view";
import type { Controller } from "@/lib/types";
import "./water-use.css";

/** Days as people read them: "24-30 Dec", or "24 Dec" for one. */
function dates(first: string, last: string, today: string) {
  const noon = (day: string) => new Date(day + "T12:00:00Z");
  const format = new Intl.DateTimeFormat(undefined, {
    day: "numeric",
    month: "short",
    ...(first.slice(0, 4) !== today.slice(0, 4) ? { year: "numeric" } : {}),
    timeZone: "UTC",
  });
  return (
    first === last ? format.format(noon(first)) : format.formatRange(noon(first), noon(last))
  ).replace(/\s*–\s*/g, "-");
}
const big = (value: number) => Math.round(value).toLocaleString();
/** Litres in full while they're few, to the litre once they aren't. */
const litres = (value: number) => (value < 100 ? number(value, 1) : big(value));
const missing = (count: number) =>
  count ? `${count} ${count === 1 ? "day" : "days"} not recorded` : "";

function startText(start: GrowStart, today: string) {
  const day = dates(start.date, start.date, today);
  return start.source === "plan"
    ? `${day}, from the armed schedule`
    : start.source === "draft"
      ? `${day}, from the saved schedule, which isn’t armed`
      : start.source === "inferred"
        ? `${day}, the first day with water after ${start.afterDry} days without any`
        : `on or before ${day}, when the records begin`;
}

/** Everything the room's zones have been given: in total, week by week and zone by zone. */
export function WaterUse({ controller }: { controller: Controller }) {
  const water = useWaterUse(controller);
  if (water.state === "ready" && water.rows.some((row) => row.days.size))
    return <WaterUseBody controller={controller} {...water} />;
  return (
    <section className="card" aria-label="Water use">
      {water.state === "no-counters" ? (
        <Empty
          title="Nothing counts this room’s water"
          detail="Its zones don’t report the water they’ve had today, so there’s nothing to add up."
        />
      ) : water.state === "no-lights" ? (
        <Empty
          title="This room’s lights-on hour isn’t set"
          detail="Water is counted by grow-day, from lights-on. Set the hour on Today’s targets."
        />
      ) : water.state === "error" ? (
        <Empty
          title="The water record couldn’t load"
          detail={water.error}
          action={
            <Button variant="outline" onClick={water.retry}>
              Try again
            </Button>
          }
        />
      ) : water.state === "ready" ? (
        <Empty
          title="No water recorded yet"
          detail="Totals start once Home Assistant has recorded the zones’ water. A day it missed is never counted as none."
        />
      ) : (
        <div className="chart-placeholder" role="status">
          {water.state === "loading" ? (
            <>
              <LoaderCircle className="spin" aria-hidden="true" /> Loading recorded water…
            </>
          ) : (
            "Connect to Home Assistant to load recorded water."
          )}
        </div>
      )}
    </section>
  );
}

/** A table cell: the figure, and under it what it covers. */
function Figure({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <td data-label={label}>
      <span>
        {value}
        {note && <small>{note}</small>}
      </span>
    </td>
  );
}

function WaterUseBody({
  controller,
  rows,
  today,
  source,
}: {
  controller: Controller;
  rows: WaterRow[];
  today: string;
  source: WaterRecord["source"];
}) {
  const plants = new Map(rows.map((row) => [row.zone.id, zonePlants(controller, row.zone.id)]));
  const counted = rows.filter((row) => plants.get(row.zone.id) && row.use.today.litres !== null);
  const plantCount = counted.reduce((sum, row) => sum + plants.get(row.zone.id)!, 0);
  const todayEach =
    counted.reduce((sum, row) => sum + row.use.today.litres!, 0) / Math.max(1, plantCount);
  const started = rows.filter((row) => row.use.sinceStart);
  const given = started.reduce((sum, row) => sum + row.use.sinceStart!.litres, 0);
  const starts = [...new Set(started.map((row) => row.start!.date))];
  const estimates = rows.flatMap((row) => row.use.estimate ?? []);
  const whole = estimates.length === rows.length && estimates.length > 0;
  const lengths = [...new Set(estimates.map((estimate) => estimate.planDays))];
  const averages = rows.flatMap((row) => row.use.average?.perDay ?? []);
  const weeks = Math.max(0, ...rows.map((row) => row.use.weeks.length));
  const most = Math.max(...rows.flatMap((row) => row.use.weeks.map((week) => week.litres)), 0);
  const texts = [...new Set(rows.map((row) => (row.start ? startText(row.start, today) : "")))];
  const undated = rows.some(
    (row) => !row.start || ["inferred", "records"].includes(row.start.source),
  );
  const firstRecorded = rows
    .flatMap((row) => [...row.days.keys()])
    .sort()
    .at(0);
  return (
    <>
      <dl className="stats" style={{ "--stat-columns": 3 } as React.CSSProperties}>
        {started.length > 0 && (
          <div className="stat">
            <dt>
              {big(given)} <small>L</small>
            </dt>
            <dd>
              given since the grow started
              {starts.length === 1
                ? ` on ${longDate(starts[0])}`
                : ", each zone from its own start"}
            </dd>
          </div>
        )}
        {plantCount > 0 && (
          <div className="stat">
            <dt>
              {number(todayEach, 2)} <small>L</small>
            </dt>
            <dd>a plant so far today, across {plantCount} plants</dd>
          </div>
        )}
        {(whole || averages.length > 0) && (
          <div className="stat">
            <dt>
              {whole
                ? big(Math.round(estimates.reduce((sum, item) => sum + item.total, 0) / 10) * 10)
                : big(averages.reduce((sum, value) => sum + value, 0) * 7)}{" "}
              <small>L</small>
            </dt>
            <dd>
              {whole
                ? `about what the whole ${lengths.length === 1 ? `${lengths[0]}-day ` : ""}grow will take at this rate`
                : "about what a week takes at this rate"}
            </dd>
          </div>
        )}
      </dl>
      {weeks > 0 && (
        <section className="sec" aria-labelledby="water-weeks-title">
          <div className="sec-head">
            <h2 id="water-weeks-title">
              {waterTitle(
                rows.map((row) => row.use.weeks),
                today,
              )}
            </h2>
            <p>
              Litres each grow week. The last full week is green, and the one still running is
              paler.
            </p>
          </div>
          <div className="card">
            <div className="water-weeks">
              {rows.map((row) => (
                <div key={row.zone.id}>
                  <h3>{row.zone.name}</h3>
                  <DayBars
                    height={210}
                    max={most}
                    unit={(value) => `${litres(value)} L`}
                    bars={Array.from({ length: weeks }, (_, index) => {
                      const week = row.use.weeks[index];
                      return {
                        name: `Week ${index + 1}`,
                        short: String(index + 1),
                        value: week && week.missing < week.days ? week.litres : null,
                        partial: week?.last === today,
                        note: week
                          ? [dates(week.first, week.last, today), missing(week.missing)]
                              .filter(Boolean)
                              .join(", ")
                          : undefined,
                      };
                    })}
                    label={`${row.zone.name}, litres a grow week: ${row.use.weeks
                      .map(
                        (week) =>
                          `week ${week.week} ${week.missing < week.days ? `${litres(week.litres)} L` : "not recorded"}${week.last === today ? " so far" : ""}`,
                      )
                      .join(", ")}`}
                  />
                </div>
              ))}
            </div>
            <p className="source">
              Source: the controller’s record, worked out from dripper flow and valve time, not a
              meter. {fullDate(Date.now())}.{source === "demo" ? " Demo data." : ""}
            </p>
          </div>
        </section>
      )}
      <section className="sec" aria-labelledby="water-zones-title">
        <div className="sec-head">
          <h2 id="water-zones-title">Zone by zone</h2>
        </div>
        <div
          className="card flush table-scroll"
          tabIndex={0}
          role="region"
          aria-label="Water use by zone"
        >
          <table className="data-table stack-table water-table">
            <thead>
              <tr>
                <th scope="col">Zone</th>
                <th scope="col">Today</th>
                <th scope="col">A plant today</th>
                <th scope="col">
                  {rows.every((row) => row.use.week.growWeek) ? "This grow week" : "Last 7 days"}
                </th>
                <th scope="col">Since it started</th>
                <th scope="col">Whole grow, about</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ zone, use }) => {
                const count = plants.get(zone.id);
                return (
                  <tr key={zone.id}>
                    <th scope="row">
                      {zone.name}
                      {use.growDay !== null && <small>Day {use.growDay}</small>}
                    </th>
                    <Figure
                      label="Today"
                      value={
                        use.today.litres === null ? "Not recorded" : `${litres(use.today.litres)} L`
                      }
                    />
                    <Figure
                      label="A plant today"
                      value={
                        count && use.today.litres !== null
                          ? `${number(use.today.litres / count, 2)} L`
                          : "-"
                      }
                      note={count ? `${count} plants` : "No plant count"}
                    />
                    <Figure
                      label={use.week.growWeek ? "This grow week" : "Last 7 days"}
                      value={`${litres(use.week.litres)} L`}
                      note={[dates(use.week.first, use.week.last, today), missing(use.week.missing)]
                        .filter(Boolean)
                        .join(", ")}
                    />
                    <Figure
                      label="Since it started"
                      value={use.sinceStart ? `${litres(use.sinceStart.litres)} L` : "-"}
                      note={
                        use.sinceStart
                          ? [
                              dates(use.sinceStart.first, use.sinceStart.last, today),
                              use.sinceStart.recordsBegin ? "earlier days not recorded" : "",
                              missing(use.sinceStart.missing),
                            ]
                              .filter(Boolean)
                              .join(", ")
                          : "No start date"
                      }
                    />
                    <Figure
                      label="Whole grow, about"
                      value={
                        use.estimate
                          ? `${litres(use.estimate.total)} L`
                          : use.perWeek !== null
                            ? `${litres(use.perWeek)} L a week`
                            : "Not yet"
                      }
                      note={
                        use.estimate
                          ? `${use.estimate.daysLeft} days to go at ${number(use.average!.perDay, 1)} L a day`
                          : use.perWeek !== null
                            ? "No schedule gives its length"
                            : "Needs one full day"
                      }
                    />
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className="card-foot water-notes">
            <p className="footnote">
              {texts.length === 1 && rows[0].start
                ? `The grow started ${startText(rows[0].start, today).replace(/^(?!on )/, "on ")}.`
                : texts.length > 1
                  ? `Each zone’s start: ${rows
                      .map(
                        (row) =>
                          `${row.zone.name} ${row.start ? startText(row.start, today) : "none"}`,
                      )
                      .join(". ")}.`
                  : "No zone has had water lately and no schedule is armed, so there’s no grow to count from."}
              {undated
                ? " To count from its real start, save that date on the Schedule. It doesn’t need arming."
                : ""}
              {source === "history"
                ? ` These figures come from Home Assistant’s recorded history, which goes back only to ${firstRecorded ? dates(firstRecorded, firstRecorded, today) : "today"} here. Opened inside Home Assistant, this page reads its long-term statistics instead.`
                : ""}{" "}
              The estimate adds the last 7 full days’ average for every day left in the schedule.
            </p>
          </div>
        </div>
      </section>
    </>
  );
}
