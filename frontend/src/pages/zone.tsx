import { useState, type ReactNode } from "react";
import { LoaderCircle, Pause, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Empty,
  number,
  PROBE_READINGS,
  ProbeNote,
  ProbeReview,
  time as clock,
  ZoneOverrideReview,
  ZonePhaseReview,
  ZoneSchedulingReview,
  type Page,
} from "@/components/dashboard";
import {
  nextText,
  useDayData,
  WithLanes,
  type Compare,
  type DayData,
  type Lane,
  type Lanes,
} from "@/components/day-timeline";
import { EventRows } from "@/components/day-lists";
import { PageHead } from "@/components/page-head";
import { NeedsYou } from "@/components/room-band";
import { PHONE, useMedia } from "@/components/use-layout";
import { EcChart, MoistureChart, ShotsChart } from "@/components/zone-charts";
import { ZoneChips } from "@/components/zone-chips";
import { comingUp } from "@/lib/coming-up";
import { ageText, ageTone } from "@/lib/controller-health";
import type { GrowDay, Reading } from "@/lib/day-timeline";
import { oneValveRoom, roomStatus, roomStopped } from "@/lib/model";
import { nextWords } from "@/lib/overview-words";
import { PHASE_LONG, PHASES } from "@/lib/phases";
import { choiceLabel } from "@/lib/probes";
import { buildSetpointPreview } from "@/lib/setpoint-preview";
import type { Controller, Metric, Zone } from "@/lib/types";
import { stateText } from "@/lib/units";
import { useDrybackTrends, useRecentHistory } from "@/lib/use-recent-moisture";
import { coreWaterValue, dailyWater, waterParameters } from "@/lib/water-delivery";
import { mlPerPlant, plantText, useWaterView, zonePlants } from "@/lib/water-view";
import { ecTitle, moistureTitle, rateWords, shotsTitle, zoneTitle } from "@/lib/zone-facts";
import { typeset } from "@/lib/utils";
import "./zone.css";

const HOUR = 3_600_000;
const EVENTS = 6;

/** One zone: its whole day in three charts on the same hours, what has happened in it, how it is now,
 * and everything that can be done to it. */
export function ZonePage({
  controller,
  zoneId,
  navigate,
}: {
  controller: Controller;
  zoneId: number | undefined;
  navigate: (page: Page, zoneId?: number) => void;
}) {
  const { room } = controller;
  const zone = room.zones.find((item) => item.id === zoneId) ?? room.zones[0];
  const data = useDayData(controller);
  if (!zone)
    return (
      <Empty
        title="No zones discovered"
        detail="Connect Home Assistant in Settings. Zones are discovered from the controller entities available to your account."
        action={<Button onClick={() => navigate("settings")}>Open connection settings</Button>}
      />
    );
  return (
    <WithLanes controller={controller} data={data}>
      {(lanes) => <ZoneBody key={zone.id} {...{ controller, zone, data, lanes, navigate }} />}
    </WithLanes>
  );
}

function ZoneBody({
  controller,
  zone,
  data,
  lanes,
  navigate,
}: {
  controller: Controller;
  zone: Zone;
  data: DayData;
  lanes: Lanes | null;
  navigate: (page: Page, zoneId?: number) => void;
}) {
  const { room, states } = controller;
  const { day, now } = data;
  const [scheduling, setScheduling] = useState(false);
  const [resume, setResume] = useState(false);
  const [phaseChoice, setPhaseChoice] = useState<string | null>(null);
  const [allNotices, setAllNotices] = useState(false);
  const trends = useDrybackTrends(controller);
  const connected = ["live", "demo"].includes(controller.connection);
  const shared = oneValveRoom(states, room.room);
  const lane = lanes?.lanes.find((item) => item.zone.id === zone.id);
  const phase = lane?.phase ?? (/^P[0-3]$/.test(zone.phase) ? zone.phase : null);
  const items =
    lanes && day
      ? comingUp(shared ? lanes.lanes : lane ? [lane] : [], day, now, shared).filter(
          (item) => item.who !== "Room",
        )
      : [];
  const next = nextWords(items, [zone.name], clock, (value) => number(value))
    .replace(`${zone.name} is due`, "It’s due")
    .replace(`Next is ${zone.name} at`, "The next shot is at");
  const alerts = room.alerts.filter((notice) => notice.zoneId === zone.id);
  return (
    <div className="page zone-page" data-zone-page={zone.id}>
      <div className="zone-top">
        <PageHead
          eyebrow={
            <a
              href="#/overview"
              onClick={(event) => {
                event.preventDefault();
                navigate("overview");
              }}
            >
              {room.room.name}
            </a>
          }
          title={zoneTitle(zone, lane, roomStopped(roomStatus(states, room.room)))}
          side={
            <div className="btn-row">
              <Button
                variant="outline"
                disabled={!zone.enabledEntity || zone.enabled === null || !connected}
                onClick={() => setScheduling(true)}
              >
                {zone.enabled ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
                {zone.enabled ? `Pause ${zone.name}…` : `Start ${zone.name} again…`}
              </Button>
              <Button onClick={() => navigate("strategy", zone.id)}>Edit its targets</Button>
            </div>
          }
        >
          {phase
            ? `${phase} ${PHASE_LONG[phase]}${lane?.since ? ` since ${clock(lane.since)}` : ""}. `
            : ""}
          {zone.enabled === false || zone.override === true
            ? ""
            : `${lane?.shots.at(-1)?.open ? "" : rateWords(trends?.[zone.id])} ${lane?.stopped ? "" : next}`}
        </PageHead>
        <ZoneChips
          zones={room.zones}
          value={zone.id}
          choose={(id) => navigate("zone", id ?? undefined)}
        />
        {zone.enabled === false && (
          <div className="callout" data-tone="warning">
            <p>
              Paused, {zone.name} gets no water at all, not even a rescue shot. Its probes are still
              read.
            </p>
          </div>
        )}
        {zone.override === true && (
          <div className="callout zone-override" data-tone="warning" data-zone-override>
            <p>
              <strong>
                Paused by hand{zone.overrideUntil ? ` until ${clock(zone.overrideUntil)}` : ""}.
              </strong>{" "}
              {zone.name}’s manual override is on in Home Assistant, so the controller fires no shot
              in it{zone.overrideUntil ? " until then" : " until it is switched off"}. Its probes
              are still read.
            </p>
            <Button
              variant="outline"
              size="sm"
              disabled={!zone.overrideEntity || !connected}
              onClick={() => setResume(true)}
            >
              Resume {zone.name} now
            </Button>
          </div>
        )}
      </div>
      <NeedsYou
        alerts={alerts}
        shown={allNotices ? alerts : alerts.slice(0, 3)}
        more={() => setAllNotices(true)}
      />
      {lane && day ? (
        <ZoneDay {...{ controller, zone, lane, day, data, shared }} lanes={lanes!.lanes} />
      ) : (
        <div className="card">
          {data.error ? (
            <Empty
              title="The grow-day could not load"
              detail={data.error}
              action={
                <Button variant="outline" onClick={data.retry}>
                  Try again
                </Button>
              }
            />
          ) : !day ? (
            <Empty
              title="No lights hours"
              detail="Set the room’s lights-on and lights-off hours in Strategy → Today to draw its grow-day."
            />
          ) : (
            <div className="chart-placeholder" role="status">
              <LoaderCircle className="spin" aria-hidden="true" />
              {data.ready ? "Loading today’s recorded history…" : "Waiting for Home Assistant…"}
            </div>
          )}
        </div>
      )}
      <div className="cols">
        <ZoneEvents
          lane={lane}
          lanes={lanes}
          zone={zone}
          loading={!!day && !lanes && !data.error}
        />
        <section className="sec" aria-labelledby="zone-now-title">
          <div className="sec-head">
            <h2 id="zone-now-title">Right now</h2>
          </div>
          <div className="card">
            <ZoneFacts {...{ controller, zone, lane, now }} />
            {lane && day && (
              <p className="zone-next" data-zone-status={zone.id}>
                {typeset(sentence(nextText(lane, day)))}
              </p>
            )}
            {zone.setPhaseEntity && (
              <div className="zone-phases">
                <span className="label">Move it to another phase</span>
                <div className="chips" role="group" aria-label={`Move ${zone.name} to`}>
                  {PHASES.map((id) => (
                    <button
                      key={id}
                      type="button"
                      className="chip sm"
                      aria-pressed={id === zone.phase}
                      disabled={!connected}
                      onClick={() => id !== zone.phase && setPhaseChoice(id)}
                    >
                      {id} {PHASE_LONG[id]}
                    </button>
                  ))}
                </div>
                <p className="footnote">
                  The controller moves it within a minute and carries on from there. Lights off
                  still moves it to P3, and lights on to P0.
                </p>
              </div>
            )}
          </div>
        </section>
      </div>
      <ZoneProbes controller={controller} zone={zone} connected={connected} />
      <p className="footnote">
        Pausing a zone stops a shot already running in it within a few seconds. It is not an
        emergency stop. Use the installation’s physical shut-off for that.
      </p>
      <ZoneSchedulingReview
        controller={controller}
        zone={zone}
        open={scheduling}
        onOpenChange={setScheduling}
      />
      <ZoneOverrideReview
        controller={controller}
        zone={zone}
        open={resume}
        onOpenChange={setResume}
      />
      <ZonePhaseReview
        controller={controller}
        zone={zone}
        phase={phaseChoice}
        onClose={() => setPhaseChoice(null)}
      />
    </div>
  );
}
const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** The zone's day in three charts, one measure each, on the same hours. */
function ZoneDay({
  controller,
  zone,
  lane,
  lanes,
  day,
  data,
  shared,
}: {
  controller: Controller;
  zone: Zone;
  lane: Lane;
  lanes: Lane[];
  day: GrowDay;
  data: DayData;
  shared: boolean;
}) {
  const { now, layers, change } = data;
  const phone = useMedia(PHONE);
  const { view } = useWaterView();
  const compared = layers.compared && layers.compare === "yesterday";
  // The EC's own record, for this zone only: the room's day is loaded without it.
  const hours = Math.min(49, Math.ceil((now - day.start) / HOUR) + (compared ? 24 : 0) + 1);
  const history = useRecentHistory(controller, zone.ec.entityId ? [zone.ec.entityId] : [], hours);
  const all: Reading[] = (history?.[0]?.points ?? [])
    .map((point) => ({ time: Date.parse(point.time), value: point.value }))
    .filter((point) => Number.isFinite(point.time) && Number.isFinite(point.value))
    .sort((a, b) => a.time - b.time);
  const readings = all.filter((point) => point.time >= day.start && point.time <= now);
  if (zone.ec.value !== null && (readings.at(-1)?.time ?? 0) < now)
    readings.push({ time: now, value: zone.ec.value });
  const before = compared
    ? all
        .filter((point) => point.time < day.start && point.time >= day.start - 24 * HOUR)
        .map((point) => ({ ...point, time: point.time + 24 * HOUR }))
    : [];
  const owner = shared ? controller.room.zones[0] : zone;
  const targets = buildSetpointPreview(controller.room, controller.states, owner.id, {}).saved
    .parameters;
  const limit = coreWaterValue(
    "max_daily_volume",
    waterParameters(controller, zone.id).max_daily_volume,
  ).value;
  const plants = zonePlants(controller, zone.id);
  const water = dailyWater(zone, plants);
  const each = view === "plant" ? water.mlPerPlant : null;
  const given =
    each !== null
      ? `${plantText(each)} a plant`
      : water.zoneL === null
        ? null
        : `${number(water.zoneL)} L`;
  const most =
    each !== null
      ? plants === null || limit === null
        ? null
        : plantText(mlPerPlant(limit, plants)!)
      : limit === null
        ? null
        : `${number(limit)} L`;
  const chart = { lane, lanes, day, now, shared, phone };
  const days = lane.past.length;
  const layer = (key: "projected" | "compared" | "targets", mark: string, name: string) => (
    <li>
      <button
        type="button"
        className="legend-toggle"
        aria-pressed={layers[key]}
        onClick={() => change({ [key]: !layers[key] })}
      >
        <i data-key={mark} aria-hidden="true" />
        {name}
      </button>
    </li>
  );
  return (
    <section className="card zone-day" aria-label={`${zone.name} today`} data-day-chart>
      <div className="chart-block">
        <div className="chart-head">
          <div>
            <h2>{moistureTitle(lane, day)}</h2>
            <p>Moisture, as the probe reads it</p>
          </div>
          <div className="zone-day-side">
            <label className="zone-compare">
              <span>Compare with</span>
              <select
                value={layers.compare}
                onChange={(event) => change({ compare: event.target.value as Compare })}
              >
                <option value="yesterday">Yesterday</option>
                <option value="typical">A typical day, from the last 7</option>
                <option value="none">Nothing</option>
              </select>
            </label>
          </div>
        </div>
        <MoistureChart {...chart} layers={layers} />
        <ul className="legend zone-legend" aria-label="Key">
          <li>
            <i aria-hidden="true" />
            What the probe read
          </li>
          {layer("projected", "plan", "Forecast")}
          {layers.compare === "yesterday" && layer("compared", "context", "Yesterday")}
          {layers.compare === "typical" &&
            layer(
              "compared",
              "context",
              days >= 3 ? `A typical day (${days} days)` : "A typical day (too few days yet)",
            )}
          {layer("targets", "level", "What it aims for")}
          {lane.changes.length > 0 && (
            <li>
              <i data-key="change" aria-hidden="true" />A setting changed
            </li>
          )}
        </ul>
      </div>
      <div className="chart-block">
        <div className="chart-head">
          <div>
            <h2>{ecTitle(zone)}</h2>
            <p>Root-zone EC, mS/cm. Orange is its target in each phase.</p>
          </div>
        </div>
        <EcChart
          {...chart}
          readings={readings}
          before={before}
          targets={{
            P0: targets.ec_target_p0,
            P1: targets.ec_target_p1,
            P2: targets.ec_target_p2,
          }}
        />
      </div>
      <div className="chart-block">
        <div className="chart-head">
          <div>
            <h2>{shotsTitle(lane, given, most)}</h2>
            <p>
              {lane.view === "plant"
                ? "Water a plant from each shot."
                : `Litres a shot${plants ? `, for all ${number(plants, 0)} plants` : ""}.`}{" "}
              Paler shots are forecast.
              {lane.blocks.length > 0 && " The marks along the foot are when it was held."}
            </p>
          </div>
        </div>
        <ShotsChart {...chart} />
        <p className="source">
          Source: {zone.name}’s probes and the controller’s record,{" "}
          {new Date(now).toLocaleDateString([], { day: "numeric", month: "long", year: "numeric" })}
          , {clock(now)}. Water is worked out from dripper flow and valve time, not metered.
          {controller.demo ? " Demo data." : ""}
        </p>
      </div>
    </section>
  );
}

/** What has happened in the zone today, newest first, with why. */
function ZoneEvents({
  lane,
  lanes,
  zone,
  loading,
}: {
  lane: Lane | undefined;
  lanes: Lanes | null;
  zone: Zone;
  loading: boolean;
}) {
  const [all, setAll] = useState(false);
  const events = (lanes?.events ?? [])
    .filter(
      (event) =>
        event.place === zone.name || !lanes?.lanes.some((l) => l.zone.name === event.place),
    )
    .reverse();
  const shown = all ? events : events.slice(0, EVENTS);
  return (
    <section className="sec" aria-labelledby="zone-events-title" data-zone-events>
      <div className="sec-head">
        <h2 id="zone-events-title">Today’s events</h2>
      </div>
      <div className="card flush">
        {shown.length ? (
          <EventRows events={shown} place={false} notes />
        ) : (
          <p className="day-list-note">
            {loading || !lane ? "Loading today’s recorded history…" : "Nothing recorded yet today."}
          </p>
        )}
        {events.length > EVENTS && (
          <div className="card-foot">
            <button
              type="button"
              className="link-button"
              aria-expanded={all}
              onClick={() => setAll(!all)}
            >
              {all ? "Show fewer" : `Show all ${events.length}`}
            </button>
          </div>
        )}
      </div>
    </section>
  );
}

/** How long ago a probe was read, in its age's tone. */
function ProbeAge({ metric, controller }: { metric: Metric; controller: Controller }): ReactNode {
  const entity = metric.entityId ? controller.states[metric.entityId] : undefined;
  if (!metric.entityId) return "Not mapped";
  const at = entity?.last_updated ? Date.parse(entity.last_updated) : NaN;
  if (metric.value === null) return "No current reading";
  if (!Number.isFinite(at)) return "Read";
  const age = Date.now() - at;
  return <span data-age={ageTone(age)}>Read {ageText(age)} ago</span>;
}

function ZoneFacts({
  controller,
  zone,
  lane,
  now,
}: {
  controller: Controller;
  zone: Zone;
  lane: Lane | undefined;
  now: number;
}) {
  const plants = zonePlants(controller, zone.id);
  const water = dailyWater(zone, plants);
  const limit = coreWaterValue(
    "max_daily_volume",
    waterParameters(controller, zone.id).max_daily_volume,
  ).value;
  const { timestamp, issue } = zone.lastIrrigation;
  // The controller's own time for it is when it finished, so not one still running.
  const last = lane?.shots.filter((shot) => !shot.open).at(-1);
  const lastWater = last ? lane!.water((last.end - last.start) / 1000) : null;
  const lastAt = timestamp ? new Date(timestamp) : null;
  const today = lastAt && lastAt.toDateString() === new Date(now).toDateString();
  const peak = lane?.overnight ?? null;
  return (
    <dl className="spec zone-facts">
      <dt>Valve</dt>
      <dd
        data-zone-valve={zone.id}
        data-open={zone.valveOn ?? undefined}
        title={
          zone.valveEntity
            ? `Reported by ${zone.valveEntity}`
            : "No valve mapped in this room’s engine configuration"
        }
      >
        {zone.valveOn === true ? "Open" : zone.valveOn === false ? "Shut" : "Unknown"}
      </dd>
      <dt>Last shot</dt>
      <dd data-last-irrigation={zone.id}>
        {lastAt ? (
          <time dateTime={timestamp!} title={lastAt.toLocaleString()}>
            {today
              ? clock(timestamp)
              : lastAt.toLocaleString([], {
                  weekday: "short",
                  hour: "numeric",
                  minute: "2-digit",
                })}
            {lastWater !== null && today ? (
              <small>
                ,{" "}
                {lane!.view === "plant"
                  ? `${plantText(lastWater)} a plant`
                  : `${number(lastWater)} L`}
              </small>
            ) : null}
          </time>
        ) : (
          <>
            Not reported <small>{issue}</small>
          </>
        )}
      </dd>
      {peak && lane?.drybackTarget !== null && lane && (
        <>
          <dt>Dried back from its peak</dt>
          <dd>
            {number(peak.dryback)}% <small>of tonight’s {number(lane.drybackTarget)}%</small>
          </dd>
        </>
      )}
      <dt>Water today</dt>
      <dd>
        {water.zoneL === null ? (
          "-"
        ) : (
          <>
            {number(water.zoneL)}{" "}
            <small>
              {limit === null
                ? "L"
                : `of ${number(limit)} L (${number((water.zoneL / limit) * 100, 0)}%)`}
            </small>
          </>
        )}
      </dd>
      {water.mlPerPlant !== null && (
        <>
          <dt>Water a plant</dt>
          <dd>{plantText(water.mlPerPlant)}</dd>
        </>
      )}
      <dt>Shots today</dt>
      <dd>{zone.shots.value === null ? "-" : number(zone.shots.value, 0)}</dd>
      <dt>Moisture probe</dt>
      <dd>
        <ProbeAge metric={zone.vwc} controller={controller} />
        <ProbeNote choice={zone.probes.vwc} />
      </dd>
      <dt>EC probe</dt>
      <dd>
        <ProbeAge metric={zone.ec} controller={controller} />
        <ProbeNote choice={zone.probes.ec} />
      </dd>
    </dl>
  );
}

/** How several probes become the zone's one reading, and every sensor that reports for it. */
function ZoneProbes({
  controller,
  zone,
  connected,
}: {
  controller: Controller;
  zone: Zone;
  connected: boolean;
}) {
  const [choice, setChoice] = useState<{ metric: "vwc" | "ec"; option: string } | null>(null);
  const several = PROBE_READINGS.some(
    ([metric]) => (zone.probes[metric]?.readings.length ?? 0) > 1,
  );
  return (
    <section className="sec" aria-labelledby="zone-probes-title">
      <div className="sec-head">
        <h2 id="zone-probes-title">Its probes</h2>
        {several && (
          <p>
            Choose how {zone.name}’s probes become its one moisture reading and its one EC reading.
            The controller steers on those.
          </p>
        )}
      </div>
      <div className="card flush">
        {several && (
          <div className="zone-probe-choices">
            {PROBE_READINGS.map(([metric, label, unit]) => {
              const probes = zone.probes[metric];
              if (!probes?.entityId || probes.readings.length < 2) return null;
              return (
                <div key={metric}>
                  <Label htmlFor={`probe-${zone.id}-${metric}`}>
                    {label} from {probes.readings.length} probes
                  </Label>
                  <select
                    id={`probe-${zone.id}-${metric}`}
                    value={probes.method}
                    disabled={!connected}
                    onChange={(event) =>
                      event.target.value !== probes.method &&
                      setChoice({ metric, option: event.target.value })
                    }
                  >
                    {probes.options.map((option) => (
                      <option key={option} value={option}>
                        {choiceLabel(probes, option, unit, (value) => number(value, 2))}
                      </option>
                    ))}
                  </select>
                </div>
              );
            })}
          </div>
        )}
        {zone.sensors.length ? (
          <details className="zone-sensor-list">
            <summary>
              Every sensor that reports for it{" "}
              <span className="muted">({zone.sensors.length})</span>
            </summary>
            <ul className="rows zone-sensors">
              {zone.sensors.map((sensor) => (
                <li key={sensor.entity_id} title={sensor.entity_id}>
                  <span>{String(sensor.attributes.friendly_name || sensor.entity_id)}</span>
                  <strong>
                    {stateText(sensor.state)} {String(sensor.attributes.unit_of_measurement || "")}
                  </strong>
                </li>
              ))}
            </ul>
          </details>
        ) : (
          <p className="day-list-note">No sensors are mapped to this zone.</p>
        )}
      </div>
      {choice && zone.probes[choice.metric]?.entityId && (
        <ProbeReview
          controller={controller}
          zone={zone}
          metric={choice.metric}
          option={choice.option}
          onClose={() => setChoice(null)}
        />
      )}
    </section>
  );
}
