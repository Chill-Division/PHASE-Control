import { useState, type ReactNode } from "react";
import { HelpTip } from "@/components/help-tip";
import type { Controller } from "@/lib/types";
import { errorText } from "@/lib/utils";
import "./setting-row.css";

/** One setting on a row of a card: its name and what it does, then its control at the end. */
export function SettingRow({
  id,
  name,
  label,
  children,
  tip,
  control,
  error,
}: {
  /** Names the row's parts: `${id}-label` and `${id}-line`. */
  id: string;
  name: string;
  /** The control this names, where that is a box: its id. */
  label?: string;
  children: ReactNode;
  /** More than the line under its name has room for. */
  tip?: ReactNode;
  control: ReactNode;
  error?: string;
}) {
  return (
    <li className="setting-row" data-setting={id}>
      <div>
        <span className="setting-name">
          {label ? (
            <label htmlFor={label} id={`${id}-label`}>
              {name}
            </label>
          ) : (
            <strong id={`${id}-label`}>{name}</strong>
          )}
          {tip && <HelpTip about={name}>{tip}</HelpTip>}
        </span>
        <p id={`${id}-line`}>{children}</p>
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
      </div>
      {control}
    </li>
  );
}

type RowProps = Omit<Parameters<typeof SettingRow>[0], "control" | "label">;

export function SwitchRow({
  on,
  disabled,
  onChange,
  ...row
}: RowProps & { on: boolean; disabled?: boolean; onChange: (on: boolean) => void }) {
  return (
    <SettingRow
      {...row}
      control={
        <button
          type="button"
          role="switch"
          className="switch"
          aria-checked={on}
          aria-labelledby={`${row.id}-label`}
          aria-describedby={`${row.id}-line`}
          disabled={disabled}
          onClick={() => onChange(!on)}
        >
          <span className="switch-thumb" aria-hidden="true" />
        </button>
      }
    />
  );
}

/** A choice of a few, or with `value` a list, any of them. */
export function ChoiceRow<T extends string | boolean>({
  options,
  value,
  disabled,
  onChoose,
  ...row
}: RowProps & {
  options: readonly { value: T; label: string; title?: string; disabled?: boolean }[];
  value: T | null | readonly T[];
  disabled?: boolean;
  onChoose: (value: T) => void;
}) {
  const chosen = (option: T) => (Array.isArray(value) ? value.includes(option) : value === option);
  return (
    <SettingRow
      {...row}
      control={
        <div className="segmented" role="group" aria-labelledby={`${row.id}-label`}>
          {options.map((option) => (
            <button
              key={String(option.value)}
              type="button"
              aria-pressed={chosen(option.value)}
              title={option.title}
              disabled={disabled || option.disabled}
              onClick={() => onChoose(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>
      }
    />
  );
}

/** A switch of the room's that Home Assistant keeps, written as soon as it is pressed. */
export function useRoomSwitch(
  controller: Controller,
  { entityId, enabled }: { entityId: string | null; enabled: boolean | null },
) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function set(on: boolean) {
    if (!entityId || enabled === on) return;
    setBusy(true);
    setError("");
    try {
      const result = await controller.write([{ entityId, value: on }]);
      if (result.failed.length) setError(result.failed.map((failure) => failure.reason).join(" "));
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }
  return {
    set,
    error,
    disabled:
      !entityId || enabled === null || busy || !["live", "demo"].includes(controller.connection),
  };
}
