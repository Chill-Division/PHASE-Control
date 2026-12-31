import type { SetupRoom, SetupZone } from "./operator-types";
import { isPlumbingLayout, type PlumbingLayout } from "./plumbing";

/** How the water goes, over the drawing of it. */
const TITLES: Record<PlumbingLayout, string> = {
  valves_only: "One zone valve at a time",
  pump_valves: "Pump, then one zone at a time",
  mainline_valves: "Main line, then one zone at a time",
  pump_mainline_valves: "Pump, then the main line, then one zone at a time",
  pump_one_valve: "Pump, then one valve for every zone",
};
export const plumbingTitle = (layout: unknown) =>
  isPlumbingLayout(layout) ? TITLES[layout] : "How is this room plumbed?";

/** Whether every part is mapped, and the controller has what was saved. */
export function mappingWords(
  missing: readonly string[],
  { confirmed, fresh, published }: { confirmed: boolean; fresh: boolean; published: boolean },
): string {
  if (missing.length)
    return missing.length === 1
      ? `${missing[0]} isn’t mapped yet.`
      : `${missing.length} parts aren’t mapped yet.`;
  if (fresh) return "Every part is mapped. Save the room and the controller picks it up.";
  if (!published) return "Every part is mapped. Home Assistant hasn’t published the room yet.";
  return confirmed
    ? "Every part is mapped and the controller has it."
    : "Every part is mapped. The controller hasn’t picked it up yet.";
}

const trim = (value: number) => String(Number(value.toFixed(2)));
/** A zone's sizing in a line: "36 plants in 6 L pots, 1 dripper each at 4 L/h". */
export function zoneWords(zone: SetupZone): string {
  const { plant_count: plants, substrate_volume: pot, drippers_per_plant: drippers } = zone;
  const flow = zone.dripper_flow_rate;
  const known = (value: number | undefined): value is number =>
    value !== undefined && Number.isFinite(value) && value > 0;
  return [
    known(plants)
      ? `${plants} ${plants === 1 ? "plant" : "plants"}${known(pot) ? ` in ${plants === 1 ? "a " : ""}${trim(pot)} L ${plants === 1 ? "pot" : "pots"}` : ""}`
      : "No plant count",
    known(drippers)
      ? `${drippers} ${drippers === 1 ? "dripper" : "drippers"} each${known(flow) ? ` at ${trim(flow)} L/h` : ""}`
      : "no drippers set",
  ].join(", ");
}
/** What a zone still lacks, worst first; null when it has everything. */
export function zoneGap(zone: SetupZone, shared: boolean): { text: string; fault: boolean } | null {
  if (!shared && !zone.valve) return { text: "No valve", fault: true };
  if (!zone.vwc_sensors.length) return { text: "No moisture probe", fault: false };
  if (!zone.ec_sensors.length) return { text: "No EC probe", fault: false };
  return null;
}
/** What of a reservoir is mapped: "A level sensor, both valves and 4 dosers". */
export function reservoirWords(hardware: SetupRoom["hardware"]): string {
  const has = (key: string) => typeof hardware[key] === "string" && !!hardware[key];
  const dosers = Object.keys(hardware).filter((key) => /^doser_\d+_switch$/.test(key) && has(key));
  const valves = [has("fresh_water_switch"), has("recirc_switch")];
  const parts = [
    has("reservoir_distance_sensor") && "a level sensor",
    valves[0] && valves[1]
      ? "both valves"
      : valves[0]
        ? "the fresh-water valve"
        : valves[1] && "the recirculation valve",
    dosers.length > 0 && `${dosers.length} ${dosers.length === 1 ? "doser" : "dosers"}`,
  ].filter((part): part is string => !!part);
  if (!parts.length) return "Nothing mapped, so the controller mixes no feed here";
  const text =
    parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
  return text[0].toUpperCase() + text.slice(1);
}
/** What a jug under one dripper should hold after its valve has been open a minute, mL: one figure,
 * or the range where the zones' drippers differ. */
export function jugWords(flows: readonly number[]): string | null {
  const known = [...new Set(flows.filter((flow) => Number.isFinite(flow) && flow > 0))].sort(
    (a, b) => a - b,
  );
  if (!known.length) return null;
  const ml = (flow: number) => Math.round((flow * 1000) / 60);
  return known.length === 1
    ? `At ${trim(known[0])} L an hour the jug should hold about ${ml(known[0])} mL.`
    : `The jug should hold about ${ml(known[0])} to ${ml(known.at(-1)!)} mL, by that zone’s dripper flow.`;
}
