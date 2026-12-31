import { useEffect, useState, type ReactNode } from "react";
import { LoaderCircle } from "lucide-react";
import { ChartBox, frameOf, TipRow } from "@/components/chart-box";
import { number, time as clock } from "@/components/dashboard";
import type { RefillBy } from "@/components/refill-estimate";
import { HALO, hourLabel, linePath, px } from "@/lib/chart";
import { levelTitle } from "@/lib/feed-words";
import { nearestHour } from "@/lib/refill-estimate";
import { whileVisible } from "@/lib/live";
import { levelSeries, type LevelSource } from "@/lib/tank-telemetry";
import type { Controller, Series } from "@/lib/types";
import { errorText } from "@/lib/utils";
import "./level-chart.css";

const HOUR = 3_600_000;
/** The windows on offer, and how far past now each looks: a quarter of what it shows of the past. */
const WINDOWS = [12, 24] as const;
/** How often the chart reads the level sensor's history again while the page is open. */
const REFRESH_MS = 10 * 60_000;
/** A rise this big from one step to the next is a refill. */
const REFILL_RISE_PCT = 3;

/** The reservoir's level over the last 12 or 24 hours, from Home Assistant's record of its sensor, and
 * where the last day's use takes it from here: what was read in ink, the forecast in the plan's
 * colour, the minimum ruled across. */
export function LevelChart({
  controller,
  source,
  current,
  by,
  caption,
}: {
  controller: Controller;
  source: LevelSource;
  current: number | null;
  /** When it needs its next refill, once that is known. */
  by: RefillBy | null;
  /** The line under the chart: where the readings come from. */
  caption: ReactNode;
}) {
  const [hours, setHours] = useState<(typeof WINDOWS)[number]>(24);
  const [loaded, setLoaded] = useState<{ entityId: string; points: Series["points"] } | null>(null);
  const [error, setError] = useState("");
  const [tick, setTick] = useState(0);
  const entityId = source.entityId;
  useEffect(() => whileVisible(() => setTick((value) => value + 1), REFRESH_MS), []);
  useEffect(() => {
    let live = true;
    const abort = new AbortController();
    setError("");
    controller
      .history([entityId], hours, abort.signal)
      .then(([series]) => {
        if (live) setLoaded({ entityId, points: series?.points ?? [] });
      })
      .catch((reason) => {
        if (live) setError(errorText(reason));
      });
    return () => {
      live = false;
      abort.abort();
    };
  }, [controller.roomId, controller.connection, entityId, hours, tick]);
  const now = Date.now();
  const points = loaded?.entityId === entityId ? loaded.points : null;
  const steps = points ? levelSeries(points, source, hours, current, now) : [];
  const read = steps.flatMap((step) =>
    step.pct === null ? [] : [{ time: step.at, value: step.pct }],
  );
  const refills = read.filter(
    (step, index) => index > 0 && step.value - read[index - 1].value >= REFILL_RISE_PCT,
  );
  // One refill rises over several steps: only its first counts.
  const count = refills.filter(
    (step, index) => index === 0 || step.time - refills[index - 1].time > HOUR,
  ).length;
  const at = by?.estimate.at ?? null;
  const ahead = at !== null && at !== Infinity && at > now && current !== null;
  const start = now - hours * HOUR,
    end = ahead ? now + (hours / 4) * HOUR : now;
  // The forecast runs level by level to the minimum, or as far towards it as the window shows.
  const floor = by?.minimum ?? 0;
  const share = ahead ? Math.min(1, (end - now) / (at - now)) : 0;
  const forecast = ahead
    ? [
        { time: now, value: current },
        { time: now + (at - now) * share, value: current + (floor - current) * share },
      ]
    : [];
  const refill = ahead && at <= end ? at : null;
  const refillWords =
    refill === null
      ? ""
      : `${by!.selfRefilling ? "Refills" : "Needs a refill"} around ${hourLabel(nearestHour(refill))}`;
  const title = levelTitle(hours === 24 ? (by?.estimate.perDay ?? null) : null, count);
  const lowest = read.length ? Math.min(...read.map((step) => step.value)) : 0,
    highest = read.length ? Math.max(...read.map((step) => step.value)) : 0;
  return (
    <div className="level-chart">
      <div className="chart-head">
        <div>
          <h2>{hours === 24 ? title : `Its level over the last ${hours} hours`}</h2>
          <p>
            How full it was, %
            {ahead ? `, and where that takes it in the next ${hours / 4} hours` : ""}
          </p>
        </div>
        <div className="level-side">
          <div className="segmented sm" role="group" aria-label="Level history window">
            {WINDOWS.map((option) => (
              <button
                type="button"
                key={option}
                aria-pressed={hours === option}
                onClick={() => setHours(option)}
              >
                {option} h
              </button>
            ))}
          </div>
          <ul className="legend" aria-label="Key">
            <li>
              <i aria-hidden="true" /> What the sensor read
            </li>
            {ahead && (
              <li>
                <i data-key="plan" aria-hidden="true" /> Forecast
              </li>
            )}
          </ul>
        </div>
      </div>
      {error && !points ? (
        <p className="chart-placeholder">{error}</p>
      ) : !points ? (
        <p className="chart-placeholder" role="status">
          <LoaderCircle className="spin" aria-hidden="true" /> Loading the recorded level…
        </p>
      ) : !read.length ? (
        <p className="chart-placeholder">No level recorded in the last {hours} hours.</p>
      ) : (
        <ChartBox
          height={244}
          label={`Reservoir level over the last ${hours} hours: ${number(read[0].value, 0)}% then, ${number(
            read.at(-1)!.value,
            0,
          )}% now, lowest ${number(lowest, 0)}%, highest ${number(highest, 0)}%.${
            source.minPct ? ` Its minimum is ${number(source.minPct, 0)}%.` : ""
          }${source.remindPct ? ` A reminder to refill it comes at ${number(source.remindPct, 0)}%.` : ""}`}
          frame={(w, h) =>
            frameOf(w, h, { start, end }, [0, 100], {
              top: 14,
              left: w < 560 ? 44 : 46,
              right: w < 560 ? 8 : 78,
            })
          }
          tip={(time) => {
            const was = time <= now ? read.filter((step) => step.time <= time).at(-1) : undefined;
            const then =
              time > now && forecast.length
                ? current! + (floor - current!) * Math.min(1, (time - now) / (at! - now))
                : null;
            return was || then !== null ? (
              <>
                <b>{clock(time)}</b>
                {was && (
                  <TipRow line="actual" value={`${number(was.value, 0)}%`}>
                    full
                  </TipRow>
                )}
                {then !== null && (
                  <TipRow line="plan" value={`${number(then, 0)}%`}>
                    at this rate
                  </TipRow>
                )}
              </>
            ) : null;
          }}
        >
          {({ w, left, right, top, base, x, y }) => {
            const wide = w >= 560;
            const every = (hours === 24 ? 6 : 3) * (wide ? 1 : 2);
            const ticks: number[] = [];
            for (let hour = -hours; hour < 0; hour += every) ticks.push(now + hour * HOUR);
            const edge = w - right;
            return (
              <>
                {[0, 50, 100].map((value) => (
                  <g key={value}>
                    <path
                      d={`M${left} ${px(y(value))}H${edge}`}
                      className={value ? "grid" : "baseline"}
                    />
                    <text x={left - 9} y={px(y(value) + 4.3)} textAnchor="end">
                      {value}%
                    </text>
                  </g>
                ))}
                {ticks.map((time, index) => (
                  <text
                    key={time}
                    x={px(x(time))}
                    y={base + 21}
                    textAnchor={index ? "middle" : "start"}
                  >
                    {hourLabel(time)}
                  </text>
                ))}
                <text
                  x={px(x(now))}
                  y={base + 21}
                  textAnchor={ahead ? "middle" : "end"}
                  className="ink"
                >
                  Now
                </text>
                {(
                  [
                    [source.minPct, "Minimum", "min"],
                    [source.remindPct, "Reminder", "remind"],
                  ] as const
                ).map(
                  ([level, name, key]) =>
                    level !== null && (
                      <g key={key}>
                        <path
                          d={`M${left} ${px(y(level))}H${edge}`}
                          className="level-line"
                          data-level={key}
                        />
                        {wide && (
                          <text x={edge + 8} y={px(y(level) + 4)}>
                            {name}
                          </text>
                        )}
                      </g>
                    ),
                )}
                {forecast.length > 0 && (
                  <path
                    d={linePath(forecast, (point) => x(point.time), y)}
                    className="line-plan"
                    data-level-line="forecast"
                  />
                )}
                <path
                  d={linePath(read, (point) => x(point.time), y)}
                  className="line-actual"
                  data-level-line="read"
                />
                <path d={`M${px(x(now))} ${top}V${base}`} className="now-line" />
                {refill !== null && (
                  <>
                    <circle cx={px(x(refill))} cy={px(y(floor))} r={5} className="plan-dot" />
                    {/* Clear of the line, which falls to the dot from the left. */}
                    {wide && (
                      <text
                        x={px(Math.min(x(refill) + 9, w - 6.6 * refillWords.length))}
                        y={px(y(floor) - 12)}
                        style={HALO}
                      >
                        {refillWords}
                      </text>
                    )}
                  </>
                )}
                {current !== null && (
                  <>
                    <circle cx={px(x(now))} cy={px(y(current))} r={6} className="now-dot" />
                    <text
                      x={px(x(now) + (ahead ? 11 : -11))}
                      y={px(y(current) - 11)}
                      textAnchor={ahead ? "start" : "end"}
                      className="ink"
                      style={HALO}
                    >
                      {number(current, 0)}%
                    </text>
                  </>
                )}
              </>
            );
          }}
        </ChartBox>
      )}
      <p className="source">{caption}</p>
    </div>
  );
}
