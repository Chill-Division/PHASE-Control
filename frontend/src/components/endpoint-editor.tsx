import { Copy } from "lucide-react";
import { ScaleLegend, ScaleMarkFor } from "@/components/scale-mark";
import { FieldSuggestionLine } from "@/components/sensor-context";
import { SettingHelp } from "@/components/setting-help";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { parameterLabels } from "@/lib/grow-plan";
import type { ParameterLimit, SteeringProfile } from "@/lib/operator-types";
import type { FieldSuggestion } from "@/lib/sensor-context";
import { limitsText, settingWords } from "@/lib/setting-words";
import "./endpoint-editor.css";

const SIDES = [
  ["vegetative", "Vegetative"],
  ["generative", "Generative"],
] as const;

/** The two ends a profile's targets are blended between, side by side. */
export function EndpointEditor({
  profile,
  limits,
  zoneName,
  readOnly,
  suggestion,
  onRename,
  onDuplicate,
  onEdit,
  onBoth,
}: {
  profile: SteeringProfile;
  /** What each target takes, for the zone on show. */
  limits: Record<string, ParameterLimit>;
  zoneName?: string;
  readOnly: boolean;
  /** Where the zone's own readings put Full saturation, and that as a value the box takes. */
  suggestion: { says: FieldSuggestion; draft: number | null } | null;
  onRename: (name: string) => void;
  onDuplicate: () => void;
  onEdit: (side: "vegetative" | "generative", key: string, value: number) => void;
  /** One value for both ends. */
  onBoth: (key: string, value: number) => void;
}) {
  return (
    <section className="sec endpoint-editor" aria-labelledby="endpoints-title">
      <div className="sec-head">
        <h2 id="endpoints-title">The two ends the balance blends</h2>
        <Button variant="outline" size="sm" disabled={readOnly} onClick={onDuplicate}>
          <Copy aria-hidden="true" /> Duplicate profile
        </Button>
        <p>
          0% runs the vegetative column and 100% the generative one. Set them for your substrate,
          cultivar and stage.
        </p>
      </div>
      <div className="card flush">
        <div className="endpoint-name">
          <Label htmlFor="profile-name">Profile name</Label>
          <Input
            id="profile-name"
            value={profile.name}
            disabled={readOnly}
            onChange={(event) => onRename(event.target.value)}
          />
        </div>
        <div className="endpoint-row endpoint-heads" aria-hidden="true">
          <span className="label">Target</span>
          <span className="label">Vegetative</span>
          <span className="label">Generative</span>
        </div>
        {Object.entries(limits).map(([key, limit]) => {
          const words = settingWords(key);
          const label = parameterLabels[key] || key.replaceAll("_", " ");
          return (
            <div className="endpoint-row" key={key}>
              <div className="setting-name">
                <strong>{label}</strong>
                <SettingHelp
                  label={label}
                  param={key}
                  detail={words?.detail}
                  limits={limitsText(key, limit)}
                />
                {key === "field_capacity" && suggestion && (
                  <FieldSuggestionLine
                    suggestion={suggestion.says}
                    zoneName={zoneName}
                    draftValue={suggestion.draft}
                    unit={limit.unit}
                    action="for both ends"
                    disabled={
                      readOnly ||
                      (profile.vegetative[key] === suggestion.draft &&
                        profile.generative[key] === suggestion.draft)
                    }
                    onUse={(value) => onBoth(key, value)}
                  />
                )}
              </div>
              {SIDES.map(([side, name]) => (
                <div key={side}>
                  <Label htmlFor={`${side}-${key}`}>
                    {name}
                    <span className="sr-only"> {label}</span>
                  </Label>
                  <div className="unit-input">
                    <Input
                      id={`${side}-${key}`}
                      type="number"
                      inputMode="decimal"
                      min={limit.min}
                      max={limit.max}
                      step={limit.step || "any"}
                      disabled={readOnly}
                      value={Number.isFinite(profile[side][key]) ? profile[side][key] : ""}
                      onChange={(event) =>
                        onEdit(
                          side,
                          key,
                          event.target.value === "" ? NaN : Number(event.target.value),
                        )
                      }
                    />
                    <span>
                      {limit.unit}
                      <ScaleMarkFor param={key} />
                    </span>
                  </div>
                </div>
              ))}
            </div>
          );
        })}
        <div className="card-foot">
          <ScaleLegend />
          <p className="footnote">
            A new schedule starts with this room’s own targets at both ends. Changing a pot’s size
            never sets a target.
          </p>
        </div>
      </div>
    </section>
  );
}
