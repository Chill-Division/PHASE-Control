import type { Zone } from "@/lib/types";

/** The room's zones as chips, the one on show in ink. `all`: one more, for the whole room. */
export function ZoneChips({
  zones,
  value,
  choose,
  all,
  label = "Zone",
}: {
  zones: readonly Zone[];
  /** The zone on show; null is the whole room. */
  value: number | null;
  choose: (id: number | null) => void;
  /** The last chip's name, for everything the zones share. */
  all?: string;
  label?: string;
}) {
  return (
    <div className="chips chip-row zone-chips" role="group" aria-label={label}>
      {zones.map((zone) => (
        <button
          key={zone.id}
          type="button"
          className="chip"
          aria-pressed={zone.id === value}
          onClick={() => choose(zone.id)}
        >
          {zone.name}
        </button>
      ))}
      {all && (
        <button
          type="button"
          className="chip"
          aria-pressed={value === null}
          onClick={() => choose(null)}
        >
          {all}
        </button>
      )}
    </div>
  );
}
