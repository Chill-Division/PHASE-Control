import { useEffect, useState } from "react";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Empty, number, type Page } from "@/components/dashboard";
import { DayBars } from "@/components/day-bars";
import { useDayData, WithLanes } from "@/components/day-timeline";
import { PageHead } from "@/components/page-head";
import { SensorContextCard, useSensorContext } from "@/components/sensor-context";
import { ZoneChips } from "@/components/zone-chips";
import { Findings, ZoneWeek } from "@/components/zone-week";
import { ageText } from "@/lib/controller-health";
import { fullDate } from "@/lib/dates";
import { growDayOf } from "@/lib/water-use";
import { oneValveRoom } from "@/lib/model";
import { referenceLines } from "@/lib/sensor-context";
import { buildSetpointPreview } from "@/lib/setpoint-preview";
import type { Controller, Metric, Zone } from "@/lib/types";
import { useWaterUse } from "@/lib/use-water-use";
import {
  dayName,
  drinkTitle,
  drybackTitle,
  weekDays,
  weekFindings,
  type Finding,
} from "@/lib/zone-week";
import { zonePlants } from "@/lib/water-view";
import { collectExport, DEFAULT_EXPORT_HOURS, EXPORT_HOURS, hoursLabel } from "@/lib/ai-export";
import { typeset } from "@/lib/utils";
import "./insights.css";

/** What a zone's moisture is held against in each phase. */
const LEVELS: Record<string, string> = {
  P1: "peak target",
  P2: "maintenance trigger",
  P3: "rescue level",
};
/** Its readings now against what it aims at, said as findings beside the week's. */
function nowFindings(zone: Zone): Finding[] {
  const found: Finding[] = [];
  if (zone.vwc.value !== null && zone.target.value !== null) {
    const off = zone.vwc.value - zone.target.value;
    found.push({
      tone: "info",
      lead: `Moisture is ${number(zone.vwc.value)}% now.`,
      text: `That’s ${Math.abs(off) < 0.05 ? "on" : `${number(Math.abs(off))} points ${off < 0 ? "below" : "above"}`} its ${LEVELS[zone.phase] ?? "target"}, ${number(zone.target.value)}%.${
        zone.phase === "P3" ? " That’s a safety floor, not a target." : ""
      }`,
    });
  }
  if (zone.ec.value !== null && zone.ecTarget.value !== null) {
    const off = zone.ec.value - zone.ecTarget.value;
    found.push({
      tone: "info",
      lead: `Substrate EC is ${number(zone.ec.value, 2)} mS/cm now.`,
      text: `That’s ${Math.abs(off) < 0.005 ? "on" : `${number(Math.abs(off), 2)} ${off < 0 ? "under" : "over"}`} its ${number(zone.ecTarget.value, 2)} target.`,
    });
  }
  return found;
}

/** Every zone's probes and whether the controller has a current reading from each. */
function Probes({ controller }: { controller: Controller }) {
  const zones = controller.room.zones;
  const missing = zones.flatMap((zone) =>
    (["vwc", "ec"] as const).flatMap((kind) =>
      zone[kind].value === null
        ? [`${zone.name}’s ${kind === "vwc" ? "moisture" : "EC"} probe`]
        : [],
    ),
  );
  /** How old the older of a zone's two readings is. */
  const age = (zone: Zone) => {
    const times = [zone.vwc, zone.ec].flatMap((metric) => {
      const at = metric.entityId
        ? Date.parse(controller.states[metric.entityId]?.last_updated ?? "")
        : NaN;
      return Number.isFinite(at) ? [at] : [];
    });
    if (!times.length) return "Never";
    const text = ageText(Date.now() - Math.min(...times));
    return text.startsWith("<") ? "Under a minute ago" : `${text} ago`;
  };
  const reads = (metric: Metric, digits: number) =>
    metric.value === null ? (
      <span className="not-reading">Not reading</span>
    ) : (
      `${number(metric.value, digits)}${metric.unit === "%" ? "%" : ` ${metric.unit}`}`
    );
  return (
    <section className="sec" aria-labelledby="probe-cover-title" data-probes>
      <div className="sec-head">
        <h2 id="probe-cover-title">
          {!missing.length
            ? "Every probe is reading"
            : missing.length === 1
              ? `${missing[0]} isn’t reading`
              : `${missing.length} probes aren’t reading`}
        </h2>
      </div>
      <div className="card flush table-scroll">
        <table className="data-table stack-table">
          <thead>
            <tr>
              <th scope="col">Zone</th>
              <th scope="col">Moisture</th>
              <th scope="col">EC</th>
              <th scope="col">Last reading</th>
              <th scope="col">Watering</th>
            </tr>
          </thead>
          <tbody>
            {zones.map((zone) => (
              <tr key={zone.id}>
                <th scope="row">{zone.name}</th>
                <td data-label="Moisture">{reads(zone.vwc, 1)}</td>
                <td data-label="EC">{reads(zone.ec, 2)}</td>
                <td data-label="Last reading">{age(zone)}</td>
                <td data-label="Watering">
                  {zone.enabled === true ? "On" : zone.enabled === false ? "Paused" : "Unknown"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** One file to hand an AI assistant: the room's setup, settings and learning, the notifications up
 * now, every probe's readings and the controller's log over the span chosen (ai-export.ts). */
function AiExport({ controller }: { controller: Controller }) {
  const [hours, setHours] = useState<number>(DEFAULT_EXPORT_HOURS);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ready = controller.connection === "live" || controller.demo;
  const run = async () => {
    setError(null);
    setBusy("Reading…");
    try {
      const { text, name } = await collectExport(controller, hours, (what) =>
        setBusy(`Reading ${what}…`),
      );
      const url = URL.createObjectURL(new Blob([text], { type: "text/markdown;charset=utf-8" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = name;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem));
    } finally {
      setBusy(null);
    }
  };
  return (
    <section className="highlight ai-export" aria-labelledby="ai-export-title">
      <div>
        <h2 id="ai-export-title">Ask an AI about this room</h2>
        <p>
          One file with the room’s settings, its readings, what Auto setpoints has learned and the
          controller’s log, to give Claude, ChatGPT or another assistant. Reading the log needs a
          Home Assistant administrator.
        </p>
      </div>
      <div className="btn-row">
        <select
          aria-label="Covering the last"
          id="ai-export-hours"
          value={hours}
          disabled={!!busy}
          onChange={(event) => setHours(Number(event.target.value))}
        >
          {EXPORT_HOURS.map((option) => (
            <option key={option} value={option}>
              Last {hoursLabel(option)}
            </option>
          ))}
        </select>
        <Button onClick={run} disabled={!!busy || !ready}>
          <Download aria-hidden="true" />
          {busy ?? "Download"}
        </Button>
      </div>
      {error && (
        <p className="field-error" role="alert">
          The export didn’t finish. {error}
        </p>
      )}
    </section>
  );
}

const DAY_WORDS = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight"];

/** Insights › Zone: one zone's week as two bar charts, what they mean, each day's shape, what its
 * probes have read, and every zone's probes. */
export function Insights({
  controller,
  navigate,
}: {
  controller: Controller;
  navigate?: (page: Page, zoneId?: number) => void;
}) {
  const [zoneId, setZoneId] = useState<number | null>(controller.room.zones[0]?.id ?? null);
  useEffect(() => {
    setZoneId(controller.room.zones[0]?.id ?? null);
  }, [controller.roomId]);
  const data = useDayData(controller);
  const water = useWaterUse(controller, 10);
  const zone = controller.room.zones.find((item) => item.id === zoneId) || controller.room.zones[0];
  const connected = ["live", "demo"].includes(controller.connection);
  const sensor = useSensorContext(controller, zone, connected);
  const open = (page: Page) => {
    if (navigate) navigate(page, zone?.id);
    else window.location.hash = `/${page}`;
  };
  if (!zone)
    return (
      <div className="page">
        <PageHead title="Insights">What each zone’s probes say.</PageHead>
        <section className="card">
          <Empty
            title="Set up a room first"
            detail="Insights reads a zone’s probes, and there’s no zone yet."
            action={<Button onClick={() => open("setup")}>Open Rooms &amp; hardware</Button>}
          />
        </section>
      </div>
    );
  const shared = oneValveRoom(controller.states, controller.room.room);
  const owner = shared ? controller.room.zones[0] : zone;
  const targets = buildSetpointPreview(controller.room, controller.states, owner.id, {}).saved
    .parameters;
  const plants = zonePlants(controller, zone.id);
  const litresOf =
    water.state === "ready" ? water.rows.find((row) => row.zone.id === zone.id)?.days : undefined;
  const stamp = `${fullDate(Date.now())}, ${new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.${
    controller.demo ? " Demo data." : ""
  }`;
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  return (
    <WithLanes controller={controller} data={data}>
      {(lanes) => {
        const lane = lanes?.lanes.find((item) => item.zone.id === zone.id);
        const traces = data.earlier?.traces.get(zone.id) ?? [];
        const days =
          data.day && lane
            ? weekDays({ day: data.day, points: lane.points, shots: lane.shots }, traces)
            : weekDays(null, traces);
        const complete = days.filter((day) => !day.today);
        const drybacks = complete.map((day) => day.dryback);
        const known = drybacks.filter((value): value is number => value !== null);
        const lightsOn = water.state === "ready" ? water.lightsOn : null;
        const litres = complete.map((day) => ({
          start: day.day.start,
          litres:
            lightsOn === null
              ? null
              : (litresOf?.get(growDayOf(day.day.start + 3_600_000, lightsOn, timeZone)) ?? null),
        }));
        const drunk = litres.filter((day) => day.litres !== null);
        const target = lane?.drybackTarget ?? null;
        const findings = [
          ...controller.room.alerts
            .filter((notice) => notice.zoneId === undefined || notice.zoneId === zone.id)
            .map((notice): Finding => ({
              tone: "warn",
              lead: typeset(notice.title.replace(/([^.!?])$/, "$1.")),
              text: typeset(notice.detail),
            })),
          ...weekFindings(days, target),
          ...nowFindings(zone),
        ];
        const name = (start: number) => ({
          name: dayName(start),
          short: new Date(start).toLocaleDateString([], { weekday: "short" }),
        });
        return (
          <div className="page insights-page">
            <div className="insights-top">
              <PageHead
                title={
                  complete.length > 1
                    ? `${zone.name}’s last ${DAY_WORDS[complete.length] ?? complete.length} days`
                    : `How ${zone.name} is going`
                }
              >
                What its probes say, and what to watch.
              </PageHead>
              <ZoneChips
                zones={controller.room.zones}
                value={zone.id}
                choose={(id) => id !== null && setZoneId(id)}
              />
              {complete.length > 0 && (
                <div className="cols">
                  <section className="card" data-week-chart="water">
                    <div className="chart-head">
                      <div>
                        <h2>{drinkTitle(litres)}</h2>
                        <p>
                          Litres a day
                          {plants ? `, for all ${plants} plants` : ", for the whole zone"}
                        </p>
                      </div>
                    </div>
                    {drunk.length ? (
                      <DayBars
                        bars={litres.map((day) => ({ ...name(day.start), value: day.litres }))}
                        unit={(value) => `${number(value, value < 20 ? 1 : 0)} L`}
                        label={`Litres a day, ${litres
                          .map(
                            (day) =>
                              `${dayName(day.start)} ${day.litres === null ? "not recorded" : `${number(day.litres)} L`}`,
                          )
                          .join(", ")}`}
                      />
                    ) : (
                      <p className="chart-placeholder" role="status">
                        {water.state === "loading"
                          ? "Loading recorded water…"
                          : water.state === "error"
                            ? `The water record couldn’t load. ${water.error}`
                            : "No water recorded for these days."}
                      </p>
                    )}
                    <p className="source">
                      Source: {zone.name}’s watering record, {stamp}
                    </p>
                  </section>
                  <section className="card" data-week-chart="dryback">
                    <div className="chart-head">
                      <div>
                        <h2>{drybackTitle(known, target)}</h2>
                        <p>Overnight dryback, as a share of the day’s peak</p>
                      </div>
                    </div>
                    {known.length ? (
                      <DayBars
                        bars={complete.map((day) => ({
                          ...name(day.day.start),
                          value: day.dryback,
                          note:
                            target === null || day.dryback === null
                              ? undefined
                              : `Today’s target is ${number(target, 1)}%`,
                        }))}
                        unit={(value) => `${number(value, 0)}%`}
                        target={target}
                        label={`Overnight dryback, ${complete
                          .map(
                            (day) =>
                              `${dayName(day.day.start)} ${day.dryback === null ? "not recorded" : `${number(day.dryback, 0)}%`}`,
                          )
                          .join(
                            ", ",
                          )}${target === null ? "" : `, against a ${number(target, 0)}% target`}`}
                      />
                    ) : (
                      <p className="chart-placeholder">No night’s end recorded yet.</p>
                    )}
                    <p className="source">
                      Source: {zone.name}’s moisture probe, {stamp}
                    </p>
                  </section>
                </div>
              )}
            </div>
            <Findings findings={findings} />
            <ZoneWeek
              days={days}
              peakTarget={lane?.peakTarget ?? null}
              triggerTarget={lane?.triggerTarget ?? null}
              name={zone.name}
              source={`Source: ${zone.name}’s moisture probe, ${stamp}`}
            />
            <SensorContextCard
              context={sensor}
              subtitle="Moisture and EC, with today’s targets drawn over them."
              lines={referenceLines({
                draft: targets,
                typicalDailyPeak: sensor.vwc.stats?.typicalDailyPeak ?? null,
                learnedPeak: zone.auto?.learnedPeak ?? null,
              })}
            />
            <Probes controller={controller} />
            <AiExport controller={controller} />
          </div>
        );
      }}
    </WithLanes>
  );
}
