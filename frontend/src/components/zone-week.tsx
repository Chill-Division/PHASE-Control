import { Check, Info, TriangleAlert } from "lucide-react";
import { number, time as clock } from "@/components/dashboard";
import { dayName, weekTitle, type Finding, type WeekDay } from "@/lib/zone-week";
import { useBalancedRows } from "@/lib/use-balanced-rows";
import "./zone-week.css";

const TONE_ICON = { good: Check, warn: TriangleAlert, info: Info } as const;

/** What the readings show: what each comes to, then the figures behind it. */
export function Findings({ findings }: { findings: Finding[] }) {
  return (
    <section className="sec" aria-labelledby="findings-title" data-findings>
      <div className="sec-head">
        <h2 id="findings-title">What that means</h2>
      </div>
      <div className="card flush">
        {findings.length ? (
          <ul className="rows findings">
            {findings.map((finding) => {
              const Icon = TONE_ICON[finding.tone];
              return (
                <li key={finding.lead + finding.text} data-tone={finding.tone}>
                  <Icon aria-hidden="true" />
                  <p>
                    <strong>{finding.lead}</strong> {finding.text}
                  </p>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="findings-none">
            Nothing to say yet. A finding needs a few recorded grow-days, which load from Home
            Assistant’s history.
          </p>
        )}
      </div>
    </section>
  );
}

const dayLabel = (day: WeekDay) => (day.today ? "Today" : dayName(day.day.start));
const shotsText = (count: number) => `${count} ${count === 1 ? "shot" : "shots"}`;

/** The zone's week as small charts, one a grow-day: its moisture lights-on to lights-on, the night
 * shaded, its band from the maintenance trigger to the peak target. */
export function ZoneWeek({
  days,
  peakTarget,
  triggerTarget,
  name,
  source,
}: {
  days: WeekDay[];
  peakTarget: number | null;
  triggerTarget: number | null;
  name: string;
  /** Where the readings come from, and when: the line under the charts. */
  source: string;
}) {
  const values = [
    ...days.flatMap((day) => day.points.map((point) => point.value)),
    ...[peakTarget, triggerTarget].filter((value): value is number => value !== null),
  ];
  const low = values.length ? Math.min(...values) : 40,
    high = values.length ? Math.max(...values) : 70;
  const pad = Math.max(1, (high - low) * 0.08);
  const W = 120,
    H = 66;
  const y = (value: number) =>
    H - 3 - ((value - (low - pad)) / (high - low + 2 * pad || 1)) * (H - 6);
  const band =
    peakTarget !== null && triggerTarget !== null && peakTarget > triggerTarget
      ? { top: y(peakTarget), bottom: y(triggerTarget) }
      : null;
  const grid = useBalancedRows<HTMLOListElement>(days.length);
  return (
    <section className="sec" aria-labelledby="zone-week-title">
      <div className="sec-head">
        <h2 id="zone-week-title">{weekTitle(days)}</h2>
        <p>
          Moisture from lights-on to lights-on.
          {band ? " The grey band runs from today’s maintenance trigger to its peak target." : ""}
        </p>
      </div>
      <div className="card flush zone-week">
        {days.length ? (
          <ol className="zone-week-days" ref={grid.ref} style={grid.style}>
            {days.map((day) => {
              const length = (day.day.end - day.day.start) / 3_600_000;
              const x = (hour: number) => (hour / length) * W;
              const off = x((day.day.lightsOff - day.day.start) / 3_600_000);
              const path = day.points
                .map(
                  (point, i) =>
                    `${i ? "L" : "M"}${x(point.hour).toFixed(1)} ${y(point.value).toFixed(1)}`,
                )
                .join("");
              const last = day.today ? day.points.at(-1) : undefined;
              const label = `${name}, ${dayLabel(day)}: ${
                day.peak
                  ? `peak ${number(day.peak.value)}% at ${clock(day.day.start + day.peak.hour * 3_600_000)}`
                  : "no peak recorded"
              }${day.dryback === null ? "" : `, dried back ${number(day.dryback, 0)}% overnight`}, ${shotsText(day.shots)}`;
              return (
                <li key={day.day.start} data-today={day.today || undefined}>
                  <strong>{dayLabel(day)}</strong>
                  <svg
                    viewBox={`0 0 ${W} ${H}`}
                    preserveAspectRatio="none"
                    role="img"
                    aria-label={label}
                  >
                    <rect
                      x={off}
                      y={0}
                      width={Math.max(0, W - off)}
                      height={H}
                      className="week-night"
                    />
                    {band && (
                      <rect
                        x={0}
                        y={band.top}
                        width={W}
                        height={Math.max(0, band.bottom - band.top)}
                        className="week-band"
                      />
                    )}
                    {path && <path d={path} className="week-line" />}
                    {last && (
                      <path
                        d={`M${x(last.hour).toFixed(1)} ${y(last.value).toFixed(1)}h0`}
                        className="week-now"
                      />
                    )}
                  </svg>
                  <p>
                    {day.peak ? (
                      <>
                        Peaked at <b>{number(day.peak.value)}%</b>
                      </>
                    ) : (
                      "No peak recorded"
                    )}
                    {day.dryback !== null && (
                      <>
                        <br />
                        Dried back {number(day.dryback, 0)}%
                      </>
                    )}
                    <br />
                    {shotsText(day.shots)}
                    {day.today ? " so far" : ""}
                  </p>
                </li>
              );
            })}
          </ol>
        ) : (
          <p className="findings-none">Loading the week from Home Assistant’s history…</p>
        )}
        <div className="card-foot">
          <p className="source">{source}</p>
        </div>
      </div>
    </section>
  );
}
