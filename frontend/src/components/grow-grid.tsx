import { type FocusEvent, type KeyboardEvent, type Ref } from "react";
import { shortDate } from "@/lib/dates";
import { blockForDay, columnRange, growDay, localDate, rangeBlock } from "@/lib/grow-plan";
import type { GrowPlan, ZonePlan } from "@/lib/operator-types";
import "./grow-grid.css";

export type Granularity = "week" | "day";
/** A balance being typed into a cell of the grid, not set yet. */
export interface CellDraft {
  zone: number;
  col: number;
  text: string;
}
/** A week or a day of the grow, by its number. */
export const unitName = (granularity: Granularity, column: number) =>
  `${granularity === "week" ? "Week" : "Day"} ${column + 1}`;
/** The column a zone is in today, or -1 before its grow starts. */
export function todayColumn(zone: ZonePlan | undefined, granularity: Granularity) {
  const day = zone ? growDay(zone.start_date, localDate()) : 0;
  return day < 1 ? -1 : granularity === "week" ? Math.floor((day - 1) / 7) : day - 1;
}
/** 0% still shows as a sliver, so a balance of 0 never looks like none. */
const bar = (bias: number) => ({ height: `${Math.max(4, bias * 0.66)}px` });

/** Every zone's whole grow: how generative each week (or day) runs, as a bar with its number on it. The
 * numbers are typed into. What's done is ink, this week the accent and what's ahead grey. */
export function GrowGrid({
  plan,
  nameOf,
  granularity,
  columns,
  zoneId,
  day,
  cell,
  typed,
  invalid,
  readOnly,
  gridRef,
  onZone,
  onSelect,
  onType,
  onKey,
  onLeave,
}: {
  plan: GrowPlan;
  nameOf: (id: number) => string;
  granularity: Granularity;
  columns: number;
  /** The zone and the grow-day on show under the grid. */
  zoneId: number;
  day: number;
  cell: CellDraft | null;
  /** What is typed so far, when it is a balance: its cell's bar shows it. */
  typed: number | null;
  /** What was typed can't be set. */
  invalid: boolean;
  readOnly: boolean;
  gridRef: Ref<HTMLDivElement>;
  onZone: (id: number) => void;
  onSelect: (zone: number, day: number) => void;
  onType: (draft: CellDraft) => void;
  onKey: (event: KeyboardEvent<HTMLInputElement>, row: number, column: number) => void;
  onLeave: () => void;
}) {
  const now = todayColumn(
    plan.zones.find((zone) => zone.zone_id === zoneId),
    granularity,
  );
  const all = Array.from({ length: columns }, (_, column) => column);
  return (
    <div className="grow-scroll" tabIndex={0} role="region" aria-label="Grow schedule">
      <div
        className="grow-grid"
        ref={gridRef}
        data-granularity={granularity}
        style={{ "--columns": columns } as React.CSSProperties}
      >
        <div className="grow-zone" aria-hidden="true" />
        {all.map((column) => (
          <div className="grow-when" key={column} data-now={column === now || undefined}>
            {column === 0 || column === now ? unitName(granularity, column) : column + 1}
          </div>
        ))}
        {plan.zones.map((zone, row) => {
          const name = nameOf(zone.zone_id);
          const today = growDay(zone.start_date, localDate());
          return (
            <div className="grow-row" key={zone.zone_id}>
              <button
                type="button"
                className="grow-zone"
                aria-pressed={zone.zone_id === zoneId}
                onClick={() => onZone(zone.zone_id)}
              >
                {name}
                <small>{zone.start_date ? `from ${shortDate(zone.start_date)}` : "no date"}</small>
              </button>
              {all.map((column) => {
                const { start, end } = columnRange(granularity, column);
                const { block, mixed } = rangeBlock(zone, start, end);
                const editing = cell?.zone === zone.zone_id && cell.col === column;
                const wrong = editing && invalid;
                return (
                  <label
                    key={column}
                    className="grow-cell"
                    data-when={end < today ? "done" : start <= today ? "now" : "ahead"}
                    data-selected={
                      (zone.zone_id === zoneId && day >= start && day <= end) || undefined
                    }
                    data-editing={editing || undefined}
                    data-invalid={wrong || undefined}
                  >
                    <input
                      data-cell={`${row}:${column}`}
                      aria-label={`${name}, ${
                        granularity === "week" ? `week ${column + 1}` : `day ${start}`
                      }, steering balance percent generative`}
                      aria-invalid={wrong || undefined}
                      aria-describedby={wrong ? "plan-cell-message" : undefined}
                      inputMode="numeric"
                      autoComplete="off"
                      readOnly={readOnly}
                      placeholder={mixed ? "Mixed" : "-"}
                      value={editing ? cell.text : mixed || !block ? "" : `${block.bias}%`}
                      onFocus={(event: FocusEvent<HTMLInputElement>) => {
                        onSelect(zone.zone_id, start);
                        event.currentTarget.select();
                      }}
                      // A click after focus would drop the selection that lets typing replace the value.
                      onClick={(event) => !editing && event.currentTarget.select()}
                      onChange={(event) =>
                        onType({ zone: zone.zone_id, col: column, text: event.target.value })
                      }
                      onKeyDown={(event) => onKey(event, row, column)}
                      onBlur={onLeave}
                    />
                    <span className="grow-bars" aria-hidden="true">
                      {editing && typed !== null ? (
                        <i style={bar(typed)} />
                      ) : mixed ? (
                        Array.from({ length: end - start + 1 }, (_, i) => {
                          const bias = blockForDay(zone, start + i)?.bias;
                          return <i key={i} style={bias === undefined ? undefined : bar(bias)} />;
                        })
                      ) : (
                        block && <i style={bar(block.bias)} />
                      )}
                    </span>
                  </label>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}
