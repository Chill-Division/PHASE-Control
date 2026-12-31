import { number, PlantAmount } from "@/components/dashboard";
import { todayColumn, unitName, type Granularity } from "@/components/grow-grid";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { longDate } from "@/lib/dates";
import { columnRange, dateForDay, rangeBlock, setpointRows } from "@/lib/grow-plan";
import type { ParameterLimit, SteeringProfile, ZonePlan } from "@/lib/operator-types";
import type { Metric, Zone } from "@/lib/types";
import { dailyWater } from "@/lib/water-delivery";
import { useWaterView } from "@/lib/water-view";
import "./schedule-week.css";

const value = (v?: number) => (v === undefined ? "-" : number(v, 2));
const reading = (metric: Metric, digits = 1) =>
  metric.value === null
    ? null
    : `${number(metric.value, digits)}${metric.unit === "%" ? "%" : ` ${metric.unit}`}`;

/** The zone's own figures now, said in a line beside this week's targets. */
function ReadsNow({ live, plants }: { live: Zone; plants: number | null }) {
  const { view } = useWaterView();
  const each = view === "plant" ? dailyWater(live, plants).mlPerPlant : null;
  const water = reading(live.water);
  const reads = [reading(live.vwc), reading(live.ec, 2)].filter(Boolean).join(" and ");
  if (!reads && !water) return null;
  return (
    <span data-reads-now>
      {reads ? `It reads ${reads} now` : "It has no reading now"}
      {each !== null ? (
        <>
          , with <PlantAmount ml={each} /> a plant given today.
        </>
      ) : water ? (
        `, with ${water} given today.`
      ) : (
        "."
      )}
    </span>
  );
}

/** A zone in the week (or on the day) picked in the grid: how generative it runs, and what that makes
 * each target, between the two ends it is blended from. */
export function ScheduleWeek({
  zone,
  name,
  live,
  livePlants = null,
  profile,
  profiles,
  limits,
  granularity,
  column,
  typed,
  readOnly,
  editing,
  onBalance,
  onStart,
  onProfile,
  onEditing,
}: {
  zone: ZonePlan;
  name: string;
  live?: Zone;
  /** The live zone's configured plant count, for water per plant (Settings). */
  livePlants?: number | null;
  profile?: SteeringProfile;
  profiles: SteeringProfile[];
  limits: Record<string, ParameterLimit>;
  granularity: Granularity;
  column: number;
  /** A valid balance being typed into the selected cell, not set yet. */
  typed: number | null;
  readOnly: boolean;
  /** The two ends are open for editing, under this. */
  editing: boolean;
  onBalance: (bias: number) => void;
  onStart: (date: string) => void;
  onProfile: (id: string) => void;
  onEditing: () => void;
}) {
  const { start, end } = columnRange(granularity, column);
  const { block, mixed } = rangeBlock(zone, start, end);
  const saved = mixed ? null : (block?.bias ?? null);
  const bias = typed ?? saved;
  // The balance as it is, shown beside a different one being typed.
  const now = typed !== null && typed !== saved ? saved : null;
  const rows = setpointRows(profile, bias, limits, now);
  const moving = rows.filter((row) => row.vegetative !== row.generative),
    fixed = rows.filter((row) => row.vegetative === row.generative);
  const today = column === todayColumn(zone, granularity);
  const unit = unitName(granularity, column);
  const from = longDate(dateForDay(zone.start_date, start) || "");
  const slider = saved ?? 50;
  const middle =
    typed !== null
      ? `At ${typed}%`
      : today
        ? granularity === "week"
          ? "This week"
          : "Today"
        : unit;
  return (
    <section className="sec schedule-week" aria-labelledby="schedule-week-title">
      <div className="sec-head">
        <h2 id="schedule-week-title">
          {name} {granularity === "week" ? "in" : "on"} {unit.toLowerCase()}
        </h2>
        {zone.start_date && (
          <span className="muted">
            {granularity === "week" ? `Days ${start}-${end}, from ${from}` : from}
          </span>
        )}
        <p>
          {typed !== null ? (
            `Showing ${typed}%${now !== null ? `, where it’s ${now}% now` : mixed ? ", where these days differ now" : saved === null ? ", where there’s no balance yet" : ""}. Enter sets it, Esc puts it back.`
          ) : mixed ? (
            `These ${end - start + 1} days run at different balances. One number here sets them all.`
          ) : saved === null ? (
            "No balance is set for these days. On them, a running schedule gives the zone only rescue and watchdog shots. Type a balance to add one."
          ) : live && today ? (
            <ReadsNow live={live} plants={livePlants} />
          ) : (
            "Each target sits between its two ends, by how generative the zone runs."
          )}
        </p>
      </div>
      <div className="card flush">
        <div className="week-balance">
          <Label htmlFor="steering-balance" className="label">
            Steering balance
          </Label>
          <strong>
            {saved !== null ? `${saved}% generative` : mixed ? "Mixed" : "Nothing set"}
          </strong>
          <input
            id="steering-balance"
            type="range"
            className="range"
            min={0}
            max={100}
            step={1}
            value={slider}
            disabled={readOnly}
            data-unset={saved === null || undefined}
            style={{ "--share": `${slider}%` } as React.CSSProperties}
            onChange={(event) => onBalance(Number(event.target.value))}
          />
          <div className="range-ends">
            <span>Vegetative</span>
            <span>Generative</span>
          </div>
        </div>
        {moving.length > 0 ? (
          <div className="table-scroll">
            <table className="data-table ends-table">
              <caption className="sr-only">
                {bias === null
                  ? "Each target at both ends"
                  : `Each target at ${bias}% generative, between its two ends`}
              </caption>
              <thead>
                <tr>
                  <th scope="col">Target</th>
                  <th scope="col">
                    Veg<span className="ends-long">etative</span>
                  </th>
                  {now !== null && <th scope="col">Now {now}%</th>}
                  {bias !== null && <th scope="col">{middle}</th>}
                  <th scope="col">
                    Gen<span className="ends-long">erative</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {moving.map((row) => (
                  <tr key={row.key}>
                    <th scope="row">
                      {row.label}
                      <small>{row.unit}</small>
                    </th>
                    <td>{value(row.vegetative)}</td>
                    {now !== null && <td>{value(row.now)}</td>}
                    {bias !== null && (
                      <td className="ends-at">
                        <strong>{value(row.value)}</strong>
                      </td>
                    )}
                    <td>{value(row.generative)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          rows.length > 0 && (
            <p className="ends-level">
              Both ends hold the same values, so the balance changes nothing yet. Edit the endpoints
              to set them apart.
            </p>
          )
        )}
        {fixed.length > 0 && (
          <details className="card-foot ends-fixed">
            <summary>
              {moving.length > 0
                ? `${fixed.length} more ${fixed.length === 1 ? "is" : "are"} the same at both ends`
                : "The targets it holds"}
            </summary>
            <dl className="spec">
              {fixed.map((row) => (
                <div key={row.key}>
                  <dt>{row.label}</dt>
                  <dd>
                    {value(row.vegetative)} <small>{row.unit}</small>
                  </dd>
                </div>
              ))}
            </dl>
          </details>
        )}
        <div className="card-foot week-foot">
          <div>
            <Label htmlFor="zone-start-date">{name} started</Label>
            <Input
              id="zone-start-date"
              type="date"
              disabled={readOnly}
              value={zone.start_date || ""}
              onChange={(event) => onStart(event.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="block-profile">Endpoint profile</Label>
            <select
              id="block-profile"
              value={profile?.id || ""}
              disabled={readOnly}
              onChange={(event) => onProfile(event.target.value)}
            >
              {profiles.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </div>
          <Button variant="outline" aria-expanded={editing} onClick={onEditing}>
            {editing ? "Close the endpoints" : "Edit the endpoints"}
          </Button>
        </div>
      </div>
    </section>
  );
}
