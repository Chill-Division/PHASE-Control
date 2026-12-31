import { useState } from "react";
import { HelpTip } from "@/components/help-tip";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  SUBSTRATE_PRESETS,
  SUBSTRATE_PRESET_GROUPS,
  matchPreset,
  presetLabel,
} from "@/lib/substrate-presets";
import { SIZING_BOUNDS, displayNumber, sizingError, type SizingKey } from "@/lib/units";

const SIZING: Record<SizingKey, [string, string]> = {
  substrate_volume: ["Pot volume", "L a plant"],
  dripper_flow_rate: ["Dripper flow", "L/h each"],
};

/** A zone's pot volume (L) or dripper flow (L/h), as the draft holds it. */
export function SizingField({
  id,
  sizingKey,
  value,
  disabled,
  onChange,
}: {
  id: string;
  sizingKey: SizingKey;
  value: number;
  disabled: boolean;
  onChange: (value: number) => void;
}) {
  const [entry, setEntry] = useState({ value, text: displayNumber(value) });
  let text = entry.text;
  // The draft moved without this field being typed in (preset, discard, reload): show the draft
  // again instead of the stale keystrokes.
  if (!Object.is(entry.value, value)) {
    text = displayNumber(value);
    setEntry({ value, text });
  }
  const error = sizingError(value, sizingKey),
    { min, max } = SIZING_BOUNDS[sizingKey];
  const [label, unit] = SIZING[sizingKey];
  return (
    <div className="field">
      <Label htmlFor={id}>{label}</Label>
      <div className="unit-input">
        <Input
          id={id}
          type="number"
          inputMode="decimal"
          min={min}
          max={max}
          step={0.1}
          disabled={disabled}
          value={text}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? id + "-note" : undefined}
          onChange={(event) => {
            const typed = event.target.value;
            const number = typed === "" ? NaN : Number(typed);
            const next = Number.isFinite(number) ? number : NaN;
            setEntry({ value: next, text: typed });
            onChange(next);
          }}
        />
        <span>{unit}</span>
      </div>
      {error && (
        <small id={id + "-note"} className="field-error">
          {error}
        </small>
      )}
    </div>
  );
}

/** Fills in the pot volume from a pot or block people buy by name. */
export function SubstratePresetPicker({
  id,
  volumeFieldId,
  litres,
  disabled,
  onPick,
}: {
  id: string;
  volumeFieldId: string;
  litres: number;
  disabled: boolean;
  onPick: (litres: number) => void;
}) {
  // A zone keeps its pot volume, not what fills the pot, and the volume cannot say: a 3.2 L coco
  // bag holds what a Rockwool Hugo block does. So a preset shows only while the volume is the one
  // it filled in here; any other volume, typed or saved, reads Custom.
  const [picked, setPicked] = useState<string | null>(null);
  return (
    <div className="field">
      <span className="setting-name">
        <Label htmlFor={id}>Pot</Label>
        <HelpTip about="pots">
          <p>
            Nursery “trade” pots often hold less than their nominal gallons. Shot sizes are a
            percentage of this volume, so measure it if you’re not sure.
          </p>
        </HelpTip>
      </span>
      <select
        id={id}
        disabled={disabled}
        value={picked !== null && matchPreset(litres)?.id === picked ? picked : "custom"}
        onChange={(event) => {
          const preset = SUBSTRATE_PRESETS.find((item) => item.id === event.target.value);
          setPicked(preset?.id ?? null);
          if (preset) onPick(preset.litres);
          else document.getElementById(volumeFieldId)?.focus();
        }}
      >
        <option value="custom">Custom, type its volume</option>
        {SUBSTRATE_PRESET_GROUPS.map((group) => (
          <optgroup key={group.id} label={group.label}>
            {SUBSTRATE_PRESETS.filter((item) => item.group === group.id).map((item) => (
              <option key={item.id} value={item.id}>
                {presetLabel(item)}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
    </div>
  );
}
