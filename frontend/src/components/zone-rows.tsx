import { useRef, type ReactNode } from "react";
import { CirclePause, TriangleAlert } from "lucide-react";
import { number, time as clock, ZoneActions, type Page } from "@/components/dashboard";
import { nextText, type Lane } from "@/components/day-timeline";
import { useWidth } from "@/components/use-layout";
import { columnPath, hourLabel, hourTicks, lightsLabels, linePath, px } from "@/lib/chart";
import type { GrowDay } from "@/lib/day-timeline";
import { readingsPath } from "@/lib/day-timeline";
import type { DrybackTrend } from "@/lib/dryback";
import type { Controller, Notice, Zone } from "@/lib/types";
import { dailyWater } from "@/lib/water-delivery";
import { mlPerPlant, plantText, useWaterView } from "@/lib/water-view";
import { PHASE_LONG } from "@/lib/phases";
import { zoneDay } from "@/lib/zone-day";
import { typeset } from "@/lib/utils";
import "./zone-rows.css";

/** What the pill at now says, and where it sits. */
function nowPill(x: number, width: number, now: number) {
  const text = `Now ${clock(now)}`;
  const w = text.length * 6.9 + 16;
  return { text, w, left: Math.max(0, Math.min(width - w, x - w / 2)) };
}
/** The pill that says the time over the line at now. */
export function NowPill({
  x,
  width,
  now,
  y = 8,
}: {
  x: number;
  width: number;
  now: number;
  y?: number;
}) {
  const { text, w, left } = nowPill(x, width, now);
  return (
    <>
      <rect x={px(left)} y={y} width={px(w)} height={21} rx={10.5} className="now-pill" />
      <text x={px(left + w / 2)} y={y + 14.8} textAnchor="middle" className="now-pill-text">
        {text}
      </text>
    </>
  );
}

/** The hours over the zones' rows, the lights, and now. */
function DayAxis({ day, now }: { day: GrowDay; now: number }) {
  const box = useRef<HTMLDivElement>(null);
  const w = useWidth(box);
  const x = (time: number) => ((time - day.start) / (day.end - day.start)) * w;
  const H = 60;
  const pill = nowPill(x(now), w, now);
  const lights = lightsLabels(x(day.lightsOff), w, {
    left: pill.left,
    right: pill.left + pill.w,
    at: x(now),
  });
  return (
    <div className="zone-plot" ref={box} style={{ height: H }}>
      {w > 0 && (
        <svg
          className="chart-svg"
          width={w}
          height={H}
          viewBox={`0 0 ${w} ${H}`}
          aria-hidden="true"
        >
          <rect
            x={px(x(day.lightsOff))}
            width={px(w - x(day.lightsOff))}
            height={H}
            className="night"
          />
          {hourTicks(day.start, day.end, w).map((time, index, all) => (
            <text
              key={time}
              x={px(x(time))}
              y={51}
              textAnchor={index === 0 ? "start" : index === all.length - 1 ? "end" : "middle"}
            >
              {hourLabel(time)}
            </text>
          ))}
          {lights.on !== null && (
            <text x={lights.on} y={22.8} className="ink">
              Lights on
            </text>
          )}
          {lights.off !== null && (
            <text x={px(lights.off)} y={22.8} className="ink">
              Lights off
            </text>
          )}
          <NowPill x={x(now)} width={w} now={now} />
          <path d={`M${px(x(now))} 29V38M${px(x(now))} 56V${H}`} className="now-line" />
        </svg>
      )}
    </div>
  );
}

/** One zone's day on the shared hours: what its probe read, the forecast, each shot, and the phase it
 * is in. `axis`: with the hours of its own over it, on a phone, where each zone is a card. */
export function ZoneDayPlot({
  lane,
  lanes,
  day,
  now,
  shared,
  axis = false,
  named = false,
}: {
  lane: Lane;
  lanes: Lane[];
  day: GrowDay;
  now: number;
  shared: boolean;
  axis?: boolean;
  /** Names the forecast on the line itself: the first zone does, for them all. */
  named?: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const w = useWidth(box);
  const H = axis ? 212 : 150;
  return (
    <div className="zone-plot" ref={box} style={{ height: H }}>
      {w > 0 && <DayPlot w={w} h={H} {...{ lane, lanes, day, now, shared, axis, named }} />}
    </div>
  );
}
function DayPlot({
  w,
  h,
  lane,
  lanes,
  day,
  now,
  shared,
  axis,
  named,
}: {
  w: number;
  h: number;
  lane: Lane;
  lanes: Lane[];
  day: GrowDay;
  now: number;
  shared: boolean;
  axis: boolean;
  named: boolean;
}) {
  const pad = axis ? 14 : 0;
  const x = (time: number) =>
    pad +
    (Math.max(0, Math.min(1, (time - day.start) / (day.end - day.start))) || 0) * (w - 2 * pad);
  const { phases, ahead, held } = zoneDay(lane, lanes, day, now, shared);
  const past = lane.points;
  const last = past.at(-1);
  const next = (lane.projection?.points ?? []).filter((point) => point.time >= now);
  const forecast = last && next.length ? [last, ...next] : next;
  const { peakTarget: peak, triggerTarget: trigger } = lane;
  const band = peak !== null && trigger !== null && peak > trigger ? { peak, trigger } : null;
  // The strip of phases, the shots over it, then the readings: over their own range, never under 12
  // points of it, so a flat day does not read as a wild one.
  const head = axis ? 54 : 0,
    foot = 34,
    top = head + 20,
    base = h - foot,
    floor = base - 20;
  const values = [
    ...past.map((point) => point.value),
    ...next.map((point) => point.value),
    ...(band ? [band.peak, band.trigger] : []),
  ];
  let low = values.length ? Math.min(...values) : 40,
    high = values.length ? Math.max(...values) : 70;
  if (high - low < 12) [low, high] = [(low + high) / 2 - 6, (low + high) / 2 + 6];
  const y = (value: number) => floor - ((value - low) / (high - low)) * (floor - top);
  const off = x(day.lightsOff);
  // How tall a shot stands: by how long its valve was open, or how big it is expected to be.
  const longest = Math.max(1, ...lane.shots.map((shot) => shot.end - shot.start));
  const largest = Math.max(0.1, ...ahead.map((shot) => shot.size ?? 0));
  const labels = w - (axis ? 14 : 10);
  const showBand = band && w - off > 150;
  const bandStart = phases.find((phase) => phase.phase === "P2")?.start ?? day.start;
  const nightStart = [...phases].reverse().find((phase) => phase.phase === "P3")?.start ?? 0;
  const bandEnd = Math.min(nightStart > bandStart ? nightStart : day.lightsOff, day.lightsOff);
  const reached = lane.points.reduce<(typeof past)[number] | null>(
    (best, point) =>
      point.time >= day.start && (!best || point.value > best.value) ? point : best,
    null,
  );
  const label =
    `${lane.zone.name} today. ` +
    (last
      ? `Moisture was ${number(last.value)}% at ${clock(last.time)}${reached ? `, after a high of ${number(reached.value)}% at ${clock(reached.time)}` : ""}. `
      : "No moisture readings yet. ") +
    `${lane.shots.length} ${lane.shots.length === 1 ? "shot" : "shots"} so far` +
    (ahead.length ? `, ${ahead.length} more expected.` : ".") +
    (held.length ? " Watering was held from a due shot." : "");
  const forecastAt =
    named && next.find((point) => point.time >= day.lightsOff + (day.end - day.lightsOff) * 0.4);
  return (
    <svg
      className="chart-svg"
      width={w}
      height={h}
      viewBox={`0 0 ${w} ${h}`}
      role="img"
      aria-label={label}
    >
      <rect x={px(off)} width={px(w - off)} height={h} className="night" />
      {axis && (
        <>
          {hourTicks(day.start, day.end, w)
            .filter((time) => Math.abs(x(time) - x(now)) > 28)
            .map((time) => (
              <text
                key={time}
                x={px(x(time))}
                y={head - 8}
                textAnchor={
                  time === day.start ? "start" : time >= day.end - 60_000 ? "end" : "middle"
                }
              >
                {hourLabel(time)}
              </text>
            ))}
          <NowPill x={x(now)} width={w} now={now} />
        </>
      )}
      {band && bandEnd > bandStart && (
        <rect
          x={px(x(bandStart))}
          y={px(y(band.peak))}
          width={px(x(bandEnd) - x(bandStart))}
          height={px(Math.max(2, y(band.trigger) - y(band.peak)))}
          rx={3}
          className="band-fill"
        />
      )}
      {showBand && (
        <>
          <path
            d={`M${px(off + 2)} ${px(y(band.peak))}H${px(labels - 88)}M${px(off + 2)} ${px(y(band.trigger))}H${px(labels - 88)}`}
            className="band-edge"
          />
        </>
      )}
      {held.map((span, index) => (
        <rect
          key={index}
          x={px(x(span.start))}
          y={base - 6}
          width={px(Math.max(3, x(span.end) - x(span.start)))}
          height={4}
          rx={2}
          className="held-mark"
        />
      ))}
      {lane.shots.map((shot, index) => {
        const height = 6 + 13 * ((shot.end - shot.start) / longest);
        return (
          <path
            key={index}
            d={columnPath(x(shot.start) - 1.6, 3.2, base - 2 - height, base - 2, 1.6)}
            className="shot-mark"
          />
        );
      })}
      {ahead.map((shot, index) => {
        const height = 6 + 13 * ((shot.size ?? largest / 2) / largest);
        return (
          <path
            key={index}
            d={columnPath(x(shot.time) - 1.6, 3.2, base - 2 - height, base - 2, 1.6)}
            className="shot-mark ahead"
          />
        );
      })}
      {forecast.length > 1 && (
        <path d={linePath(forecast, (point) => x(point.time), y)} className="line-plan" />
      )}
      {forecastAt && (
        <text x={px(x(forecastAt.time))} y={px(y(forecastAt.value) + 20)} textAnchor="end">
          Forecast
        </text>
      )}
      {past.length > 1 && <path d={readingsPath(past, x, y, lane.gaps)} className="line-actual" />}
      {showBand && (
        <>
          <text
            x={labels}
            y={px(Math.min(y(band.peak) + 3, y(band.trigger) - 11))}
            textAnchor="end"
          >
            Peak {number(band.peak)}%
          </text>
          <text x={labels} y={px(y(band.trigger) + 7)} textAnchor="end" className="night-label">
            Trigger {number(band.trigger)}%
          </text>
        </>
      )}
      {phases.map((phase, index) => {
        const a = x(phase.start) + (index ? 1 : 0),
          width = Math.max(2, x(phase.end) - 1 - a);
        const full = `${phase.phase} ${PHASE_LONG[phase.phase] ?? ""}`;
        const name = width > full.length * 6.7 + 14 ? full : width > 17 ? phase.phase : "";
        return (
          <g key={index} data-phase={phase.phase} data-state={phase.state} className="phase-bar">
            <rect x={px(a)} y={base + 5} width={px(width)} height={19} rx={4} />
            {name && (
              <text
                x={px(name.length > 2 ? a + 8 : a + width / 2)}
                y={base + 18.8}
                textAnchor={name.length > 2 ? "start" : "middle"}
              >
                {name}
              </text>
            )}
          </g>
        );
      })}
      <path d={`M${px(x(now))} ${axis ? 29 : 0}V${base + 5}`} className="now-line" />
      {last && <circle cx={px(x(last.time))} cy={px(y(last.value))} r={5.5} className="now-dot" />}
    </svg>
  );
}

/** What is wrong with a zone, or that a person paused it: in its row in place of how fast it dries. */
function zoneTrouble(
  zone: Zone,
  notice: Notice | undefined,
): { tone: "paused" | "warning" | "critical"; text: string } | null {
  if (zone.override === true)
    return {
      tone: "paused",
      text: `Paused by hand${zone.overrideUntil ? ` until ${clock(zone.overrideUntil)}` : ""}. No shots.`,
    };
  if (zone.enabled === false)
    return { tone: "paused", text: "Paused. No water at all, not even a rescue shot." };
  if (notice?.severity === "critical") return { tone: "critical", text: typeset(notice.title) };
  if (zone.stale)
    return { tone: "warning", text: "The controller’s last word. It isn’t reporting." };
  if (notice?.severity === "warning") return { tone: "warning", text: typeset(notice.title) };
  return null;
}
/** How fast a zone dries, or what its shot is doing. */
function moving(
  lane: Lane | undefined,
  trend: DrybackTrend | undefined,
  steering: boolean,
): string {
  if (lane?.shots.at(-1)?.open) return steering ? "a shot is running" : "its valve is open";
  const rate = trend?.rate ?? null;
  if (rate === null) return "";
  if (Math.abs(rate) < 0.05) return "holding steady";
  const points = number(Math.abs(rate), Math.abs(rate) < 1 ? 2 : 1);
  return `${rate > 0 ? "drying" : "rising"} ${points} ${points === "1" ? "point" : "points"} an hour`;
}
/** When a zone's next shot is, in a word or two; `said` is Coming up's own first shot for it. */
function nextWord(
  lane: Lane | undefined,
  said: { time: number; due?: boolean } | undefined,
  steering: boolean,
) {
  if (!lane) return { text: "-", held: false };
  if (steering && lane.shots.at(-1)?.open) return { text: "Now", held: false };
  if (lane.stopped) return { text: "None", held: false };
  if (lane.next.basis === "held") return { text: "Held", held: true };
  if (said) return { text: said.due ? "Now" : clock(said.time), held: false };
  return { text: "None due", held: false };
}

export interface ZoneRowData {
  zone: Zone;
  lane?: Lane;
  limit: number | null;
  plants: number | null;
  trend?: DrybackTrend;
  /** The zone's most urgent notice, if it has one. */
  notice?: Notice;
  /** Its first shot in Coming up. */
  next?: { time: number; due?: boolean };
}

/** A zone's readings now, its day so far and the rest of it, and what it has been given. The whole
 * row opens the zone's own page. */
function ZoneRow({
  row,
  lanes,
  controller,
  day,
  now,
  shared,
  phone,
  steering,
  first,
  open,
  navigate,
}: {
  row: ZoneRowData;
  lanes: Lane[];
  controller: Controller;
  day: GrowDay | null;
  now: number;
  shared: boolean;
  phone: boolean;
  steering: boolean;
  first: boolean;
  open: () => void;
  navigate: (page: Page, zoneId?: number) => void;
}) {
  const { zone, lane, limit, plants, trend, notice } = row;
  const { view } = useWaterView();
  const water = dailyWater(zone, plants);
  const each = view === "plant" ? water.mlPerPlant : null;
  const eachLimit = each === null ? null : mlPerPlant(limit, plants);
  const share = water.zoneL !== null && limit !== null && limit > 0 ? water.zoneL / limit : null;
  const trouble = zoneTrouble(zone, notice);
  const next = nextWord(lane, row.next, steering);
  const Icon = trouble?.tone === "paused" ? CirclePause : TriangleAlert;
  const phase = /^P[0-3]$/.test(zone.phase) ? zone.phase : null;
  return (
    <article className="zone-row" data-zone-row={zone.id} data-tone={trouble?.tone}>
      <div className="zone-row-who">
        <h3>
          <button type="button" className="zone-row-name" onClick={open}>
            {zone.name}
          </button>
        </h3>
        <p className="zone-row-vwc" data-stale={zone.stale || undefined}>
          {zone.vwc.value === null ? (
            <span className="zone-row-none">No reading</span>
          ) : (
            <>
              {number(zone.vwc.value)}
              <small>%</small>
            </>
          )}
        </p>
        {trouble ? (
          <p className="zone-row-note" data-tone={trouble.tone} data-zone-status={zone.id}>
            <Icon size={15} aria-hidden="true" />
            <span>{trouble.text}</span>
          </p>
        ) : (
          <p className="zone-row-note" data-zone-status={zone.id}>
            {moving(lane, trend, steering)}
          </p>
        )}
      </div>
      {lane && day ? (
        <ZoneDayPlot {...{ lane, lanes, day, now, shared }} axis={phone} named={first} />
      ) : (
        <p className="zone-plot zone-row-empty">
          {day ? "Today’s readings load here…" : "No lights hours to draw the day on."}
        </p>
      )}
      <dl className="spec zone-row-facts" title={lane && day ? nextText(lane, day) : undefined}>
        <dt>EC</dt>
        <dd>
          {zone.ec.value === null ? (
            "-"
          ) : (
            <>
              {number(zone.ec.value)} <small>mS/cm</small>
            </>
          )}
        </dd>
        <dt>Water</dt>
        <dd
          data-water-share={share === null ? "" : Math.round(share * 100)}
          data-share={
            share === null ? undefined : share >= 1 ? "full" : share >= 0.8 ? "high" : undefined
          }
        >
          {each !== null ? (
            eachLimit === null ? (
              <>
                {plantText(each)} <small>a plant</small>
              </>
            ) : (
              <>
                {plantText(each)} <small>of {plantText(eachLimit)}</small>
              </>
            )
          ) : water.zoneL === null ? (
            "-"
          ) : (
            <>
              {number(water.zoneL)} <small>{limit === null ? "L" : `of ${number(limit)} L`}</small>
            </>
          )}
        </dd>
        <dt>Shots</dt>
        <dd>{zone.shots.value === null ? "-" : number(zone.shots.value, 0)}</dd>
        <dt>Next</dt>
        <dd data-held={next.held || undefined}>{next.text}</dd>
        {phone && phase && (
          <>
            <dt>Phase</dt>
            <dd>{phase}</dd>
          </>
        )}
      </dl>
      <div className="zone-row-actions">
        <ZoneActions controller={controller} zone={zone} onOpen={open} navigate={navigate} />
      </div>
    </article>
  );
}

/** Every zone of the room, one under the other on the same hours, so their days read side by side. */
export function ZoneRows({
  rows,
  controller,
  day,
  now,
  shared,
  phone,
  steering,
  open,
  navigate,
  source,
}: {
  rows: ZoneRowData[];
  controller: Controller;
  day: GrowDay | null;
  now: number;
  shared: boolean;
  phone: boolean;
  /** The room waters now (not roomStopped), so its days have a forecast to name in the key. */
  steering: boolean;
  open: (id: number) => void;
  navigate: (page: Page, zoneId?: number) => void;
  source: ReactNode;
}) {
  const lanes = rows.flatMap((row) => (row.lane ? [row.lane] : []));
  const held = day && lanes.some((lane) => zoneDay(lane, lanes, day, now, shared).held.length > 0);
  const band = lanes.some(
    (lane) =>
      lane.peakTarget !== null &&
      lane.triggerTarget !== null &&
      lane.peakTarget > lane.triggerTarget,
  );
  return (
    <div className="card flush zone-rows" data-zones>
      {!phone && day && lanes.length > 0 && (
        <div className="zone-row zone-row-axis" aria-hidden="true">
          <span />
          <DayAxis day={day} now={now} />
          <span />
        </div>
      )}
      {rows.map((row, index) => (
        <ZoneRow
          key={row.zone.id}
          first={index === 0}
          open={() => open(row.zone.id)}
          {...{ row, lanes, controller, day, now, shared, phone, steering, navigate }}
        />
      ))}
      {day && lanes.length > 0 && (
        <div className="zone-rows-foot">
          <ul className="legend" aria-label="Key">
            <li>
              <i aria-hidden="true" />
              What the probe read
            </li>
            {steering && (
              <li>
                <i data-key="plan" aria-hidden="true" />
                Forecast
              </li>
            )}
            <li>
              <i data-key="water" aria-hidden="true" />A shot
            </li>
            {band && (
              <li>
                <i data-key="hold" aria-hidden="true" />
                Between trigger and peak
              </li>
            )}
            {held && (
              <li>
                <i data-key="held" aria-hidden="true" />
                Watering held
              </li>
            )}
          </ul>
          <p className="source">{source}</p>
        </div>
      )}
    </div>
  );
}
