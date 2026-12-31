import { Cylinder, Droplets, Power, Sprout, type LucideIcon } from "lucide-react";
import type { SetupRoom } from "@/lib/operator-types";
import { oneValve, plumbingUses } from "@/lib/plumbing";
import "./plumbing-diagram.css";

/** The one valve a room's plumbing may have for all its zones, as its mapping is labelled. */
export const SHARED_VALVE = "Valve for every zone";

/** Open the group a mapping is in, then take the person to it by its label, as its button names it
 * ("Map Room pump"). */
function focusMapping(label: string) {
  const button = document.querySelector<HTMLButtonElement>(
    `[aria-label="Map ${CSS.escape(label)}"]`,
  );
  const group = button?.closest("details");
  if (group) group.open = true;
  button?.scrollIntoView({ behavior: "smooth", block: "center" });
  button?.focus({ preventScroll: true });
}

function Part({
  icon: Icon,
  name,
  entity,
  onOpen,
}: {
  icon: LucideIcon;
  name: string;
  entity: string | null;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      className="pipe-part"
      data-mapped={!!entity}
      title={`Map ${name}`}
      onClick={onOpen}
    >
      <span className="pipe-icon" aria-hidden="true">
        <Icon />
      </span>
      <strong>{name}</strong>
      <code>{entity ?? "Not mapped"}</code>
    </button>
  );
}

/** How water reaches each zone, as the room is set up in the draft: its reservoir, the pump and the
 * main line its plumbing has, then each zone's valve, or the one valve that waters them all. A part
 * not mapped yet says so; each opens its mapping below. */
export function PlumbingDiagram({ draft, plumbing }: { draft: SetupRoom; plumbing: string }) {
  const zones = draft.zones.filter((zone) => zone.active);
  const shared = oneValve(plumbing);
  const text = (value: unknown) => (typeof value === "string" && value ? value : null);
  const valves = new Set(zones.map((zone) => zone.valve));
  const level = text(draft.hardware.reservoir_distance_sensor);
  const line = [
    ...(level
      ? [{ label: "Reservoir level sensor", name: "Reservoir", icon: Cylinder, entity: level }]
      : []),
    ...(plumbingUses(plumbing, "pump_switch")
      ? [
          {
            label: "Room pump",
            name: "Pump",
            icon: Power,
            entity: text(draft.hardware.pump_switch),
          },
        ]
      : []),
    ...(plumbingUses(plumbing, "main_line_switch")
      ? [
          {
            label: "Main-line valve",
            name: "Main line",
            icon: Droplets,
            entity: text(draft.hardware.main_line_switch),
          },
        ]
      : []),
    ...(shared
      ? [
          {
            label: SHARED_VALVE,
            name: "Valve",
            icon: Droplets,
            entity: valves.size === 1 ? text([...valves][0]) : null,
          },
        ]
      : []),
  ];
  return (
    <div
      className="pipe"
      role="group"
      aria-label="How water reaches each zone"
      style={{ "--parts": line.length } as React.CSSProperties}
    >
      {line.map((part) => (
        <Part key={part.name} {...part} onOpen={() => focusMapping(part.label)} />
      ))}
      <ul className="pipe-zones">
        {zones.map((zone) => (
          <li key={zone.id}>
            <Part
              icon={Sprout}
              name={zone.name || `Zone ${zone.id}`}
              entity={shared ? "Waters with the rest" : text(zone.valve)}
              onOpen={() => focusMapping(`${zone.name} ${shared ? "VWC probes" : "valve"}`)}
            />
          </li>
        ))}
        {!zones.length && <li className="muted">No zones yet. Add one below.</li>}
      </ul>
    </div>
  );
}
