import { useId, useState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { number } from "@/components/dashboard";
import { ZoneChips } from "@/components/zone-chips";
import { settingWords } from "@/lib/setting-words";
import type { Controller } from "@/lib/types";
import {
  coreWaterValue,
  estimatePhaseShot,
  estimateRuntime,
  flowInputs,
  p1WaterBudget,
  positiveCount,
  totalSubstrateL,
  waterParameters,
  type RuntimeEstimate,
} from "@/lib/water-delivery";
import "./water-delivery.css";

const PHASE_SHOTS = ["p1_initial_shot_size", "p2_shot_size", "p3_emergency_shot_size"] as const;
const quantity = (value: number | null | undefined, unit: string, digits = 1) =>
  value === null || value === undefined ? "-" : `${number(value, digits)} ${unit}`;

/** Why a shot runs for another time than it was asked for, if it does. */
function timing(result: RuntimeEstimate, longest: number | null): string {
  const asked = quantity(result.requested?.seconds, "s", 1);
  return result.capped
    ? `${asked} asked for. The longest shot setting stops it at ${quantity(longest, "s", 0)}.`
    : result.minimumApplied
      ? `${asked} asked for. The controller never opens a valve for under 5 s.`
      : result.rounded
        ? `${asked} asked for. The controller works in whole seconds.`
        : "";
}

/** A setting outside what the controller takes, and what it uses instead. */
function limitNote(limit: ReturnType<typeof coreWaterValue>, unit: string): string {
  return limit.changed
    ? `Set to ${quantity(limit.configured, unit, 2)}. The controller takes ${limit.min}-${limit.max}, so it uses ${number(limit.value, 2)}.`
    : "";
}

/** What a shot of a given length gives a zone's plants, and what each phase's own shot gives as the
 * settings stand. Worked out from the drippers; nothing here waters anything. */
export function ShotCalculator({ controller }: { controller: Controller }) {
  const id = useId();
  const zones = controller.room.zones;
  const [zoneId, setZoneId] = useState(zones[0].id);
  const [runtime, setRuntime] = useState("120");
  const zone = zones.find((item) => item.id === zoneId) ?? zones[0];
  const config = waterParameters(controller, zone.id);
  const seconds = runtime.trim() ? Number(runtime) : null;
  const result = estimateRuntime(flowInputs(config), seconds);
  const budget = p1WaterBudget(config);
  const daily = coreWaterValue("max_daily_volume", config.max_daily_volume);
  const longest = config.max_shot_duration;
  const missing = [
    !(config.substrate_volume !== null && config.substrate_volume > 0) && "its pot size",
    !positiveCount(config.plant_count) && "its plant count",
    !positiveCount(config.drippers_per_plant) && "drippers a plant",
    !(config.dripper_flow_rate !== null && config.dripper_flow_rate > 0) && "each dripper’s flow",
    !(longest !== null && longest >= 5) && "a longest shot of 5 seconds or more",
  ].filter((item): item is string => !!item);
  const note = timing(result, longest);
  return (
    <section className="sec shot-calculator" aria-labelledby={`${id}-title`}>
      <div className="sec-head">
        <h2 id={`${id}-title`}>What a shot gives</h2>
        <ZoneChips
          zones={zones}
          value={zone.id}
          choose={(next) => next !== null && setZoneId(next)}
          label="Work it out for"
        />
        <p>Worked out from {zone.name}’s drippers. Trying a time here waters nothing.</p>
      </div>
      <div className="card flush">
        <div className="shot-try">
          <div>
            <Label htmlFor={`${id}-seconds`}>Valve open for</Label>
            <div className="unit-input">
              <Input
                id={`${id}-seconds`}
                type="number"
                inputMode="decimal"
                min="0"
                step="1"
                value={runtime}
                aria-describedby={`${id}-note`}
                onChange={(event) => setRuntime(event.target.value)}
              />
              <span>seconds</span>
            </div>
          </div>
          <dl aria-live="polite">
            <div>
              <dt>Each plant</dt>
              <dd>{quantity(result.effective?.mlPerPlant, "mL", 0)}</dd>
            </div>
            <div>
              <dt>The zone</dt>
              <dd>{quantity(result.effective?.zoneL, "L", 2)}</dd>
            </div>
            <div>
              <dt>Runs for</dt>
              <dd>{quantity(result.effective?.seconds, "s", 0)}</dd>
            </div>
          </dl>
          <p id={`${id}-note`} className={missing.length ? "field-error" : "source"}>
            {missing.length
              ? `This needs ${missing.join(", ").replace(/, (?=[^,]*$)/, " and ")}. Set them in Settings → Rooms & hardware.`
              : note || "Seconds × drippers a plant × litres an hour each, divided by 3.6."}
          </p>
        </div>
        <table className="data-table stack-table shot-table">
          <caption>Each phase’s shot, as the settings stand</caption>
          <thead>
            <tr>
              <th scope="col">Shot</th>
              <th scope="col">Of the pot</th>
              <th scope="col">Runs for</th>
              <th scope="col">Each plant</th>
              <th scope="col">The zone</th>
            </tr>
          </thead>
          <tbody>
            {PHASE_SHOTS.map((key) => {
              const phase = estimatePhaseShot(config, key);
              const shot = phase.controlled;
              const said = [limitNote(phase.limit, "%"), timing(shot, longest)]
                .filter(Boolean)
                .join(" ");
              return (
                <tr key={key}>
                  <th scope="row">
                    {settingWords(key)!.short}
                    {said && <small>{said}</small>}
                  </th>
                  <td data-label="Of the pot">
                    {quantity(config[key], "%", 2).replace(" %", "%")}
                  </td>
                  <td data-label="Runs for">{quantity(shot.effective?.seconds, "s", 0)}</td>
                  <td data-label="Each plant">{quantity(shot.effective?.mlPerPlant, "mL", 0)}</td>
                  <td data-label="The zone">{quantity(shot.effective?.zoneL, "L", 2)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <div className="card-foot shot-facts">
          <dl className="spec">
            <dt>Growing medium</dt>
            <dd>
              {quantity(totalSubstrateL(config.substrate_volume, config.plant_count), "L", 1)}{" "}
              <small>
                ({quantity(config.substrate_volume, "L", 2)} for each of{" "}
                {positiveCount(config.plant_count) ? config.plant_count : "-"} plants)
              </small>
            </dd>
            <dt>Drippers</dt>
            <dd>
              {number(config.drippers_per_plant, 0)} a plant{" "}
              <small>({quantity(config.dripper_flow_rate, "L", 2)} an hour each)</small>
            </dd>
            <dt>Longest shot</dt>
            <dd>{quantity(longest, "s", 0)}</dd>
            <dt>Daily water limit</dt>
            <dd>{quantity(daily.value, "L", 1)}</dd>
          </dl>
          <div>
            {budget && (
              <p>
                If all {budget.count} ramp shots fire, they give{" "}
                <strong>{quantity(budget.effectiveMlPerPlant, "mL", 0)}</strong> a plant and{" "}
                <strong>{quantity(budget.effectiveZoneL, "L", 1)}</strong> in the zone, growing from{" "}
                {number(budget.initial.value, 2)}% to {number(budget.coreLastPercent, 2)}% of the
                pot
                {budget.minimumSpacingMinutes !== null
                  ? ` over at least ${number(budget.minimumSpacingMinutes, 0)} minutes`
                  : ""}
                . The ramp ends sooner at its peak, so this is the most it can give, not a forecast.
              </p>
            )}
            {[
              limitNote(daily, "L"),
              ...(budget
                ? [
                    limitNote(budget.initial, "%"),
                    limitNote(budget.increment, "%"),
                    limitNote(budget.shotsLimit, "shots"),
                    limitNote(budget.spacing, "minutes"),
                  ]
                : []),
            ]
              .filter(Boolean)
              .map((text) => (
                <p key={text}>{text}</p>
              ))}
            <p>
              Ramp shots up to the peak, rescue and watchdog shots and high-EC flushes can go past
              the daily water limit. Pressure and blocked drippers change what really arrives.
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}
