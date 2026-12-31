import { useEffect, useMemo, useRef, useState } from "react";
import { CalendarRange, Check, Download, TriangleAlert, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Empty,
  ReviewDialog,
  number,
  time as clock,
  type ReviewItem,
} from "@/components/dashboard";
import { DraftBand } from "@/components/draft-band";
import { PageHead } from "@/components/page-head";
import { ScheduleCallout, scheduleDays } from "@/components/targets-banner";
import { oneValveRoom } from "@/lib/model";
import { drybackWords } from "@/lib/dryback-words";
import { duration } from "@/lib/day-timeline";
import { estimatePercent, waterParameters } from "@/lib/water-delivery";
import { ecSizedWords } from "@/lib/ec-sizing";
import { plantText } from "@/lib/water-view";
import type { Controller, Setting } from "@/lib/types";
import { PlanningCurve } from "@/components/planning-curve";
import { buildSetpointPreview, validateSetpoint } from "@/lib/setpoint-preview";
import { buildPlanningCurve, smoothRecorded, type PlanningPhaseId } from "@/lib/planning-curve";
import { PHASE_LONG } from "@/lib/phases";
import {
  FieldSuggestionLine,
  SensorContextCard,
  useSensorContext,
} from "@/components/sensor-context";
import { AutoBadge, RoomSwitches } from "@/components/room-controls";
import { SettingHelp } from "@/components/setting-help";
import { AUTO_OWNED_WORDS, autoOwnedKeys, managedBy } from "@/lib/auto-setpoints";
import { SCHEDULE_LEAVES, scheduleStatus } from "@/lib/schedule-words";
import { localDate } from "@/lib/grow-plan";
import {
  exportTargets,
  loadTargets,
  readTargets,
  targetsFileName,
  type LoadedTargets,
} from "@/lib/targets-file";
import { errorText, typeset } from "@/lib/utils";
import { levelWarning } from "@/lib/level-order";
import {
  fieldHint,
  referenceLines,
  setpointMetric,
  setpointParam,
  suggestedDraft,
} from "@/lib/sensor-context";
import {
  DRYBACK_UNIT,
  GROUP_HELP,
  PHASE_GROUPS,
  TAG_TEXT,
  limitsText,
  settingWords,
} from "@/lib/setting-words";
import { ScaleLegend, ScaleMark } from "@/components/scale-mark";
import "./strategy.css";

function download(text: string, name: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function fieldGroup(setting: Setting) {
  const ecPhase = setting.entityId.match(/_ec_target_(?:veg|gen)_p([012])$/);
  return ecPhase ? PHASE_GROUPS[Number(ecPhase[1])] : setting.group;
}

export type Drafts = Record<
  string,
  {
    value: string;
    original: number | string | null;
    label: string;
    zone: string;
  }
>;
export function Strategy({
  controller,
  drafts,
  setDrafts,
  selectedZone,
}: {
  controller: Controller;
  drafts: Drafts;
  setDrafts: React.Dispatch<React.SetStateAction<Drafts>>;
  selectedZone?: number;
}) {
  const [zoneId, setZoneId] = useState<string>(
    selectedZone === undefined
      ? String(controller.room.zones[0]?.id ?? "room")
      : String(selectedZone),
  );
  const [review, setReview] = useState(false);
  const [saved, setSaved] = useState(false);
  // Every setting's own words and what the probe says about it, under its box.
  const [explain, setExplain] = useState(false);
  const [showInactive, setShowInactive] = useState(false);
  const [roomPreviewZone, setRoomPreviewZone] = useState(controller.room.zones[0]?.id);
  // What the last targets file loaded into the draft, or why it could not be read.
  const [loaded, setLoaded] = useState<{ from: string; result: LoadedTargets } | null>(null);
  const [fileError, setFileError] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (selectedZone !== undefined) setZoneId(String(selectedZone));
  }, [selectedZone]);
  // One valve for every zone (owner, 2026-10-22): one set of targets, the first zone's, written to
  // every zone. The zone on show is always the first.
  const shared = oneValveRoom(controller.states, controller.room.room);
  const lead = controller.room.zones[0];
  useEffect(() => {
    if (shared && lead && zoneId !== "room" && zoneId !== String(lead.id))
      setZoneId(String(lead.id));
  }, [shared, lead?.id, zoneId]);
  const planEngaged = controller.room.strategy.engaged;
  // The controller can require the schedule before its sensor says so: that is a running one.
  const reported = scheduleStatus(controller.room.strategy.status);
  const scheduleState =
    planEngaged && !["active", "disarming", "error"].includes(reported) ? "active" : reported;
  const allSettings = controller.room.settings;
  const zone = controller.room.zones.find((z) => String(z.id) === zoneId);
  const fields =
    zoneId === "room"
      ? allSettings.filter((field) => field.zoneId === undefined)
      : zone?.fields || [];
  const choices = (controller.room.choices || []).filter((choice) =>
    zoneId === "room" ? choice.zoneId === undefined : String(choice.zoneId) === zoneId,
  );
  const previewZoneId =
    zone?.id ??
    controller.room.zones.find((z) => z.id === roomPreviewZone)?.id ??
    controller.room.zones[0]?.id;
  const preview = buildSetpointPreview(
    controller.room,
    controller.states,
    previewZoneId ?? 0,
    drafts,
  );
  const activeMode =
    preview.draft.mode === "Vegetative"
      ? "veg"
      : preview.draft.mode === "Generative"
        ? "gen"
        : null;
  const visibleFields = fields.filter((setting) => {
    // Pot size, plants and drippers are the room's hardware: edited in Settings › Rooms & hardware.
    if (fieldGroup(setting) === "Hardware sizing") return false;
    if (showInactive || !activeMode) return true;
    const mode = setting.entityId.match(
      /_(vegetative|generative)_dryback_target$|_ec_target_(veg|gen)_p[012]$/,
    );
    return !mode || (mode[1]?.slice(0, 3) ?? mode[2]) === activeMode;
  });
  // The zone's moisture levels as the controller will read them, drafts included: what each one
  // does against the others (level-order.ts). A room's defaults are not a zone's levels.
  const levels = zone
    ? {
        peak: preview.draft.parameters.p1_target_vwc,
        fieldCapacity: preview.draft.parameters.field_capacity,
        trigger: preview.draft.parameters.p2_vwc_threshold,
        rescue: preview.draft.parameters.p3_emergency_vwc_threshold,
        dryback: preview.draft.parameters.dryback_target,
      }
    : null;
  const groups = [...new Set(visibleFields.map(fieldGroup))];
  // When each phase runs, as the plan graph lays the day out.
  const lightsOn = preview.draft.lightsOn;
  const layout = buildPlanningCurve(preview.draft.parameters, lightsOn, preview.draft.lightsOff);
  const hour = (value: number) =>
    clock(new Date(2000, 0, 1, 0, Math.round((lightsOn + value) * 60)).getTime());
  const windowOf = (id: string) => {
    const phase = layout.phases.find((item) => item.id === id);
    return phase && layout.photoperiod > 0 && phase.end > phase.start
      ? `${hour(phase.start)} to ${hour(phase.end)}`
      : null;
  };
  const invalid = validateSetpoint;
  const canEdit = !planEngaged && ["live", "demo"].includes(controller.connection);
  // Recorded probe behaviour for the zone being previewed. The chart lines and the hints
  // under each input read the same draft state as the form, so they move as you type.
  const sensorZone = controller.room.zones.find((z) => z.id === previewZoneId);
  // Seeing the probe never depends on being allowed to edit: a schedule-owned day still plots.
  const sensor = useSensorContext(
    controller,
    sensorZone,
    ["live", "demo"].includes(controller.connection),
  );
  // The plan graph redraws on every drag step, so the recorder dump is thinned once per load.
  // Medians, not extremes: drawn raw, pore EC is a wall of sensor flicker.
  const recorded = useMemo(
    () => ({
      vwc: smoothRecorded(sensor.vwc.points, 10),
      ec: smoothRecorded(sensor.ec.points, 20),
      now: sensor.now,
    }),
    [sensor.vwc.points, sensor.ec.points, sensor.now],
  );
  const sensorLines = referenceLines({
    draft: preview.draft.parameters,
    saved: preview.saved.parameters,
    typicalDailyPeak: sensor.vwc.stats?.typicalDailyPeak ?? null,
    learnedPeak: sensorZone?.auto?.learnedPeak ?? null,
  });
  const supervisors = controller.room.zones.map((z) => z.auto);
  // What Auto setpoints sets is drawn on the chart but not dragged, and not typed in.
  const locked = preview.readOnly ? [] : autoOwnedKeys(supervisors, preview.fields);
  const errors = Object.entries(drafts)
    .map(([id, draft]) => {
      const setting = allSettings.find((s) => s.entityId === id);
      const choice = controller.room.choices.find((c) => c.entityId === id);
      return setting
        ? invalid(setting, draft.value)
        : choice
          ? choice.options.includes(draft.value)
            ? ""
            : "Select an available mode."
          : "A draft setting is no longer available. Discard it before continuing.";
    })
    .filter(Boolean);
  const own: ReviewItem[] = Object.entries(drafts).flatMap<ReviewItem>(([id, draft]) => {
    const setting = allSettings.find((s) => s.entityId === id);
    const choice = controller.room.choices.find((c) => c.entityId === id);
    if (choice && choice.options.includes(draft.value))
      return [
        {
          change: { entityId: id, value: draft.value },
          label: `${draft.zone} · ${draft.label}`,
          before: choice.value || "Unavailable",
          after: draft.value,
        },
      ];
    // A draft from before Auto setpoints took the setting over would not last: it is left out.
    return !setting || invalid(setting, draft.value) || managedBy(supervisors, id)
      ? []
      : [
          {
            change: { entityId: id, value: Number(draft.value) },
            label: `${draft.zone} · ${draft.label}`,
            before: `${number(setting.value)} ${setting.unit}`,
            after: `${number(Number(draft.value))} ${setting.unit}`,
          },
        ];
  });
  // In a one-valve room a change to the first zone's target is every zone's, each listed.
  const items: ReviewItem[] = !shared
    ? own
    : own.flatMap((item) => {
        const zone = /zone_(\d+)_/.exec(item.change.entityId)?.[1];
        if (!zone) return [item];
        const what = item.label.slice(item.label.indexOf(" · ") + 3);
        return controller.room.zones.flatMap((each) => {
          const entityId = item.change.entityId.replace(`zone_${zone}_`, `zone_${each.id}_`);
          const setting = allSettings.find((s) => s.entityId === entityId);
          const choice = controller.room.choices.find((c) => c.entityId === entityId);
          if ((!setting && !choice) || managedBy(supervisors, entityId)) return [];
          return [
            {
              ...item,
              change: { ...item.change, entityId },
              label: `${each.name} · ${what}`,
              before: setting
                ? `${number(setting.value)} ${setting.unit}`
                : choice!.value || "Unavailable",
            },
          ];
        });
      });
  function edit(setting: Setting, value: string) {
    setSaved(false);
    setDrafts((current) => {
      const next = { ...current };
      if (value.trim() && Number(value) === (current[setting.entityId]?.original ?? setting.value))
        delete next[setting.entityId];
      else
        next[setting.entityId] = {
          value,
          original: current[setting.entityId]?.original ?? setting.value,
          label: setting.label,
          zone:
            setting.zoneId === undefined
              ? "Room settings"
              : (controller.room.zones.find((item) => item.id === setting.zoneId)?.name ??
                `Zone ${setting.zoneId}`),
        };
      return next;
    });
  }
  function exportFile() {
    download(
      exportTargets(controller.room, new Date().toISOString()),
      targetsFileName(controller.room.room.name, localDate()),
    );
  }
  async function importFile(file: File | undefined) {
    if (fileRef.current) fileRef.current.value = "";
    if (!file) return;
    setLoaded(null);
    setFileError("");
    try {
      const targets = readTargets(await file.text());
      const result = loadTargets(targets, controller.room);
      const exported = Date.parse(targets.exported_at);
      const when = Number.isFinite(exported)
        ? `, exported ${new Date(exported).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}`
        : "";
      setSaved(false);
      setDrafts(result.drafts);
      setLoaded({ from: `${targets.room || "another room"}’s targets${when}`, result });
    } catch (e) {
      setFileError(errorText(e));
    }
  }
  const drafted = Object.keys(drafts).length;
  const connected = ["live", "demo"].includes(controller.connection);
  // Draft values over the controller's, for what a percentage works out to.
  const overrides = Object.fromEntries(
    Object.entries(drafts)
      .filter(([, draft]) => draft.value.trim() && Number.isFinite(Number(draft.value)))
      .map(([id, draft]) => [id, Number(draft.value)]),
  );
  const water =
    previewZoneId === undefined
      ? null
      : waterParameters(controller, previewZoneId, undefined, overrides);
  const scaleWords = (param: string, value: number | null): string | null => {
    const words = settingWords(param);
    if (!words?.scale || value === null) return null;
    if (words.scale === "absolute") return "A moisture reading, on the probe’s own scale.";
    if (param === "p1_additional_runoff") {
      // The whole runoff, which goes through in several ramp-sized shots: not one shot, so not capped
      // at the longest shot as a shot's estimate is.
      const total = water && estimatePercent(water, value)?.requested;
      return total && value > 0
        ? `${number(value)}% of each plant’s substrate in all, ≈ ${plantText(total.mlPerPlant)} a plant, put through in ramp-sized shots.`
        : `${number(value)}% of each plant’s substrate.`;
    }
    if (words.scaleOf === "each plant’s substrate") {
      const given = water && estimatePercent(water, value);
      const shot = given?.effective ?? given?.requested;
      return shot
        ? `${number(value)}% of each plant’s substrate, ≈ ${plantText(shot.mlPerPlant)} a plant, ${duration(shot.seconds * 1000)} at the drippers.`
        : `${number(value)}% of each plant’s substrate.`;
    }
    if (param.endsWith("dryback_target")) {
      // Tonight's line from the day's peak once a zone has had it: each zone's own, on one valve.
      const shown = shared ? controller.room.zones : zone ? [zone] : [];
      return drybackWords(
        value,
        preview.draft.parameters.p1_target_vwc,
        shown.map((each) => ({
          name: each.name,
          phase: each.phase,
          peak: each.waiting?.peak ?? null,
        })),
        shared,
        (v) => number(v),
      );
    }
    return `${number(value)}% of ${words.scaleOf}.`;
  };
  /** What a value works out to, in a few words under its box: "133 mL a plant, 2 min". The whole
   * sentence comes with "Explain every setting". */
  const shortWords = (param: string, value: number | null): string | null => {
    const words = settingWords(param);
    if (value === null) return null;
    if (param === "p0_maximum_wait_time" && Number.isFinite(lightsOn))
      return `after lights on, so ${hour(value / 60)}`;
    if (param === "p1_additional_runoff") {
      const total = water && value > 0 ? estimatePercent(water, value)?.requested : null;
      return total ? `${plantText(total.mlPerPlant)} a plant in all` : null;
    }
    if (words?.scaleOf === "each plant’s substrate") {
      const given = water && estimatePercent(water, value);
      const shot = given?.effective ?? given?.requested;
      return shot
        ? `${param === "p1_shot_size_increment" ? "another " : ""}${plantText(shot.mlPerPlant)} a plant, ${duration(shot.seconds * 1000)}`
        : null;
    }
    if (param.endsWith("dryback_target")) return scaleWords(param, value);
    return null;
  };
  // Beside a shot size, the size it goes in at while pore EC scales it (ec-sizing.ts), from what the
  // controller publishes for the zone shown: in a room on one valve the first, whose EC is the room's.
  const ecWords = (param: string, value: number | null): string | null => {
    const size = (shot: number) => {
      const given = water && estimatePercent(water, shot);
      const at = given?.effective ?? given?.requested;
      return at
        ? `≈ ${plantText(at.mlPerPlant)} a plant, ${duration(at.seconds * 1000)} at the drippers`
        : null;
    };
    const sizing = zone?.waiting?.ecSizing;
    const scale = param === "p2_shot_size" ? sizing?.P2.scale : sizing?.P1.scale;
    return ecSizedWords(
      param,
      value,
      sizing,
      (v) => number(v, 2),
      value !== null && scale ? size(value * scale) : null,
    );
  };
  const countOf = (name: string) => Object.values(drafts).filter((d) => d.zone === name).length;
  const roomDrafts = countOf("Room settings");
  /** A draft in words, for the band: "Peak VWC target from 64 to 66%". */
  const draftWords = Object.entries(drafts).map(([id, draft]) => {
    const setting = allSettings.find((item) => item.entityId === id);
    const unit = setting?.unit ? (setting.unit === "%" ? "%" : ` ${setting.unit}`) : "";
    const from = typeof draft.original === "number" ? number(draft.original) : draft.original;
    return `${setting?.short ?? draft.label} from ${from ?? "nothing"} to ${draft.value || "nothing"}${unit}`;
  });
  const draftZones = [...new Set(Object.values(drafts).map((draft) => draft.zone))];
  const where =
    draftZones.length === 1
      ? draftZones[0] === "Room settings"
        ? "the whole room"
        : shared
          ? "every zone"
          : draftZones[0]
      : `${draftZones.length} places`;
  /** A setting: its name, its box, what the value works out to, and what is wrong with it. */
  const field = (setting: Setting) => {
    const draft = drafts[setting.entityId];
    const error = draft ? invalid(setting, draft.value) : "";
    const stale = draft && draft.original !== setting.value;
    const param = setpointParam(setting.entityId, controller.room.room.prefix);
    const metric = param ? setpointMetric(param) : null;
    const typed = !draft
      ? setting.value
      : draft.value.trim() && Number.isFinite(Number(draft.value))
        ? Number(draft.value)
        : null;
    const hint =
      param && metric
        ? fieldHint(param, typed, sensor[metric].stats, sensor.hours, sensorZone?.auto?.learnedPeak)
        : null;
    // A dryback target only for the steering mode in use: the other mode's is not tonight's.
    const inUse = !param?.endsWith("dryback_target") || param.slice(0, 3) === activeMode;
    const order = param && levels && inUse ? levelWarning(param, levels) : null;
    // Auto setpoints' plan for tonight, beside the dryback target it could not reach: the steering
    // mode in use only.
    const autoNote =
      param?.endsWith("dryback_target") &&
      param.slice(0, 3) === activeMode &&
      zone?.auto?.state === "tracking"
        ? zone.auto.drybackNote
        : null;
    const suggested = hint?.suggestion ? suggestedDraft(hint.suggestion.value, setting) : null;
    const auto = managedBy(supervisors, setting.entityId);
    const words = param ? settingWords(param) : undefined;
    // The daily water limit is the zone's, for all its plants: per plant too.
    const plants =
      param === "max_daily_volume"
        ? (allSettings.find(
            (other) => other.zoneId === setting.zoneId && other.entityId.endsWith("_plant_count"),
          )?.value ?? null)
        : null;
    const perPlant = plants && plants > 0 && typed !== null ? typed / plants : null;
    const said = param ? (explain ? scaleWords(param, typed) : shortWords(param, typed)) : null;
    const ecSaid = param ? ecWords(param, typed) : null;
    // What Auto setpoints sets is its to answer for: nothing to advise about a box that can't be typed in.
    const warnings = auto ? [] : [hint?.warning, order].filter((item): item is string => !!item);
    const id = setting.entityId;
    return (
      <div className={`setting-field target-field${draft ? " is-draft" : ""}`} key={id}>
        <div className="setting-name">
          <Label htmlFor={`setting-${id}`}>{setting.label}</Label>
          {param && (
            <SettingHelp
              label={setting.label}
              param={param}
              detail={words?.detail}
              limits={limitsText(param, setting)}
            />
          )}
          {auto && <AutoBadge />}
        </div>
        <div className="unit-input setting-input">
          <Input
            id={`setting-${id}`}
            type="number"
            inputMode="decimal"
            min={setting.min}
            max={setting.max}
            step={setting.step}
            value={draft?.value ?? setting.value ?? ""}
            placeholder={setting.value === null ? "Unavailable" : undefined}
            aria-invalid={Boolean(error)}
            aria-describedby={`context-${id}`}
            disabled={planEngaged || !connected || auto}
            onChange={(event) => edit(setting, event.target.value)}
          />
          <span>
            {setting.unit}
            {words?.scale && <ScaleMark scale={words.scale} of={words.scaleOf} />}
          </span>
        </div>
        <div className="setting-context" id={`context-${id}`}>
          {error ? (
            <p className="field-error">{error}</p>
          ) : draft ? (
            <p className="setting-was">
              {auto
                ? "Auto setpoints sets this now, so this change won’t be saved. Discard it."
                : stale
                  ? `Controller now reports ${number(setting.value)}. Check it before you save.`
                  : `Was ${number(setting.value)} ${setting.unit}`}
            </p>
          ) : null}
          {explain && (
            <p>
              {words?.tag && (
                <span className="setting-tag" data-tag={words.tag}>
                  {TAG_TEXT[words.tag]}
                </span>
              )}{" "}
              {setting.description ||
                `Set from ${setting.min} to ${setting.max}${setting.unit ? ` ${setting.unit}` : ""}.`}
            </p>
          )}
          {said && (
            <p className="scale-words" data-scale-words={words?.scale}>
              {typeset(said)}
            </p>
          )}
          {ecSaid && <p data-ec-sizing>{typeset(ecSaid)}</p>}
          {perPlant !== null && (
            <p data-per-plant>
              {number(perPlant, 2)} L per plant each grow-day, across {plants} plants.
            </p>
          )}
          {auto && (
            <p data-auto-owned title={AUTO_OWNED_WORDS}>
              {explain ? AUTO_OWNED_WORDS : "Set by Auto setpoints"}
            </p>
          )}
          {autoNote && <p data-auto-dryback>Auto setpoints: {typeset(autoNote)}.</p>}
          {explain && hint?.text && (
            <p className="setting-sensor-hint">
              {setting.zoneId === undefined ? `${sensor.zoneName} probe · ` : ""}
              {typeset(hint.text)}
            </p>
          )}
          {explain && hint?.suggestion && (
            <FieldSuggestionLine
              suggestion={hint.suggestion}
              zoneName={setting.zoneId === undefined ? sensor.zoneName : undefined}
              draftValue={suggested}
              unit={setting.unit}
              action="in draft"
              disabled={!canEdit || auto || typed === suggested}
              onUse={(value) => edit(setting, String(value))}
            />
          )}
          {warnings.map((warning) => (
            <p className="setting-advisory" key={warning}>
              <TriangleAlert aria-hidden="true" />
              <span>
                {typeset(warning[0].toUpperCase() + warning.slice(1))}. Advisory only. You can still
                save this value.
              </span>
            </p>
          ))}
        </div>
      </div>
    );
  };
  const drawnFor = controller.room.zones.find((z) => z.id === previewZoneId)?.name ?? "The zone";
  const autos = zone ? [zone] : controller.room.zones;
  return (
    <div className="page strategy-page">
      <div className="strategy-top">
        <PageHead title={planEngaged ? "The schedule’s targets today" : "Today’s targets"}>
          {planEngaged
            ? `${controller.room.room.name} follows its schedule${scheduleDays(controller) ? `, ${scheduleDays(controller)}` : ""}. These are read only here. Edit them in the Schedule.`
            : `${controller.room.room.name} runs on these every day, until you change them or arm a schedule.`}
        </PageHead>
        <ScheduleCallout controller={controller} status={scheduleState} />
        <input
          ref={fileRef}
          type="file"
          accept="application/json,.json"
          className="sr-only"
          aria-label="Import targets"
          onChange={(e) => void importFile(e.target.files?.[0])}
        />
        {fileError && (
          <div className="callout" data-tone="critical" role="alert">
            {fileError}
          </div>
        )}
        {loaded && (
          <div className="callout targets-loaded" role="status">
            <p>
              <strong>
                {Object.keys(loaded.result.drafts).length
                  ? `Loaded ${Object.keys(loaded.result.drafts).length} ${
                      Object.keys(loaded.result.drafts).length === 1 ? "change" : "changes"
                    } from ${loaded.from}.`
                  : `Nothing to change. ${loaded.from} match this room’s.`}
              </strong>{" "}
              {Object.keys(loaded.result.drafts).length > 0 &&
                "They’re in your draft. Nothing changes until you save them."}
            </p>
            {loaded.result.left.length > 0 && (
              <p>Left as this room has them: {loaded.result.left.join(", ")}.</p>
            )}
            {loaded.result.rounded.length > 0 && (
              <p>Rounded to this room’s steps: {loaded.result.rounded.join(". ")}.</p>
            )}
            {loaded.result.skipped.length > 0 && (
              <p>Skipped: {loaded.result.skipped.join(". ")}.</p>
            )}
            {loaded.result.auto.length > 0 && (
              <p data-auto-left>
                Left to Auto setpoints, which sets them in this room:{" "}
                {loaded.result.auto.join(", ")}.
              </p>
            )}
            {loaded.result.missingZones.length > 0 && (
              <p>Not in this room: {loaded.result.missingZones.join(", ")}.</p>
            )}
          </div>
        )}
        {saved && (
          <div className="success-banner" role="status">
            <Check size={18} aria-hidden="true" />
            Saved. The controller has read them back.
          </div>
        )}
        {shared && (
          <p className="muted" data-one-valve>
            One valve waters every zone, so they share one set of targets. A change here is made on
            every zone.
          </p>
        )}
        <div className="strategy-toolbar">
          <div className="chips chip-row target-chips" role="group" aria-label="Targets of">
            {(shared ? controller.room.zones.slice(0, 1) : controller.room.zones).map((z) => (
              <button
                key={z.id}
                type="button"
                className="chip"
                aria-pressed={zoneId === String(z.id)}
                onClick={() => setZoneId(String(z.id))}
              >
                {shared ? "Every zone" : z.name}
                {countOf(z.name) > 0 && (
                  <b className="chip-count" aria-label={`${countOf(z.name)} unsaved`}>
                    {countOf(z.name)}
                  </b>
                )}
              </button>
            ))}
            <button
              type="button"
              className="chip"
              aria-pressed={zoneId === "room"}
              onClick={() => setZoneId("room")}
            >
              Whole room
              {roomDrafts > 0 && (
                <b className="chip-count" aria-label={`${roomDrafts} unsaved`}>
                  {roomDrafts}
                </b>
              )}
            </button>
          </div>
          <div className="btn-row">
            <Button
              variant="outline"
              size="sm"
              onClick={exportFile}
              disabled={planEngaged || !allSettings.length}
              title={
                planEngaged
                  ? "While a schedule runs the room follows it. Export the schedule instead"
                  : "Save these targets to a file, both steering modes, for another room or a tester"
              }
            >
              <Download aria-hidden="true" /> Export
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => fileRef.current?.click()}
              disabled={!canEdit || drafted > 0}
              title={
                drafted
                  ? "Save or discard your changes first"
                  : "Load a targets file into the draft, to review before anything changes"
              }
            >
              <Upload aria-hidden="true" /> Import
            </Button>
          </div>
        </div>
      </div>
      <section className="card flush strategy-plan" aria-label="Setpoint planning preview">
        <div className="strategy-curve">
          <PlanningCurve
            name={drawnFor}
            recorded={recorded}
            retention={sensorZone?.auto?.gain}
            parameters={preview.draft.parameters}
            lightsOn={preview.draft.lightsOn}
            lightsOff={preview.draft.lightsOff}
            baseline={preview.readOnly ? undefined : preview.saved}
            bounds={preview.bounds}
            selectedPhase={
              /^P[0-3]$/.test(sensorZone?.phase ?? "")
                ? (sensorZone!.phase as PlanningPhaseId)
                : undefined
            }
            locked={locked}
            description={
              preview.readOnly
                ? "Today’s active scheduled targets."
                : "Drag a ring, or type a number under the chart. Nothing changes until you save it."
            }
            onChange={
              canEdit
                ? (key, value) => {
                    const setting = preview.fields[key];
                    if (setting && !locked.includes(key)) edit(setting, String(value));
                  }
                : undefined
            }
            side={
              zoneId === "room" && controller.room.zones.length > 1 ? (
                <label className="zone-compare">
                  <span>Drawn for</span>
                  <select
                    id="setpoint-preview-zone"
                    value={previewZoneId ?? ""}
                    onChange={(event) => setRoomPreviewZone(Number(event.target.value))}
                  >
                    {controller.room.zones.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name}
                      </option>
                    ))}
                  </select>
                </label>
              ) : undefined
            }
          />
          <p className="source">
            Source: {drawnFor}’s probes, and the plan its targets make. P3 is drawn from lights off.
            It can start up to 3 hours sooner when the dryback needs the time.
            {controller.demo ? " Demo data." : ""}
          </p>
          {preview.notes.map((note) => (
            <p className="source" key={note}>
              {typeset(note)}
            </p>
          ))}
          {preview.issues.length > 0 && (
            <div className="callout" data-tone="warning" role="status">
              {preview.issues.map((issue) => (
                <p key={issue}>{typeset(issue)}</p>
              ))}
            </div>
          )}
        </div>
        {planEngaged ? (
          <div className="target-group scheduled-targets">
            <div className="target-group-head">
              <h3>
                <CalendarRange size={18} aria-hidden="true" /> What the schedule sets
              </h3>
              <p>Read only here.</p>
              {preview.source === "active-plan" && <p>{SCHEDULE_LEAVES}</p>}
              {preview.source === "unavailable-plan" && (
                <p>Scheduled targets are unavailable. Reconnect to verify the active schedule.</p>
              )}
            </div>
            <div className="target-fields">
              {Object.entries(preview.draft.parameters).map(([key, value]) => {
                // Only what the schedule sets. The hardware and the rest keep Today's values.
                if (!preview.scheduled.includes(key)) return null;
                const setting =
                  allSettings.find(
                    (item) => item.zoneId === previewZoneId && item.entityId.endsWith(`_${key}`),
                  ) ??
                  allSettings.find(
                    (item) => item.zoneId === undefined && item.entityId.endsWith(`_${key}`),
                  );
                const words = settingWords(key);
                const unit =
                  key === "dryback_target"
                    ? DRYBACK_UNIT
                    : /^ec_target_p[012]$/.test(key)
                      ? "mS/cm"
                      : (setting?.unit ?? "");
                const said = shortWords(key, value);
                return (
                  <div className="setting-field target-field" key={key}>
                    <span className="setting-name">
                      {words?.label ?? setting?.label ?? key.replaceAll("_", " ")}
                    </span>
                    <strong>
                      {number(value)} <small>{unit}</small>
                      {words?.scale && <ScaleMark scale={words.scale} of={words.scaleOf} />}
                    </strong>
                    {said && <p className="scale-words">{typeset(said)}</p>}
                  </div>
                );
              })}
            </div>
          </div>
        ) : !fields.length && !choices.length ? (
          <Empty
            title="No editable settings available"
            detail="This controller has not exposed editable number entities for this selection. Sensor readings cannot be edited."
          />
        ) : (
          <>
            {choices.map((choice) => {
              const value = drafts[choice.entityId]?.value ?? choice.value ?? "";
              const name = shared
                ? choice.label.replace(/^.+? steering mode$/, "Every zone’s steering mode")
                : choice.label;
              return (
                <div className="target-group steering-choice" key={choice.entityId}>
                  <div className="target-group-head">
                    <h3 id={`choice-${choice.entityId}`}>
                      {/* One valve for every zone: the first zone's mode is every zone's. */}
                      {name}
                    </h3>
                    <p>It picks which of its two dryback and EC targets the zone uses.</p>
                  </div>
                  <div className="steering-chips">
                    <div
                      className="chips"
                      role="group"
                      aria-labelledby={`choice-${choice.entityId}`}
                    >
                      {choice.options.map((option) => (
                        <button
                          key={option}
                          type="button"
                          className="chip"
                          aria-pressed={option === value}
                          disabled={!connected}
                          onClick={() => {
                            setSaved(false);
                            setDrafts((current) => {
                              const next = { ...current };
                              if (option === (current[choice.entityId]?.original ?? choice.value))
                                delete next[choice.entityId];
                              else
                                next[choice.entityId] = {
                                  value: option,
                                  original: current[choice.entityId]?.original ?? choice.value,
                                  label: choice.label,
                                  zone: zone?.name || "Room settings",
                                };
                              return next;
                            });
                          }}
                        >
                          {option}
                        </button>
                      ))}
                    </div>
                    <SettingHelp
                      label={choice.label}
                      param={choice.entityId.replace(/^select\.crop_steering_/, "")}
                      detail={{
                        what: "Vegetative or Generative. It picks which of their two values this zone’s P3 dryback target and its substrate EC targets for P0 to P2 use. With Auto setpoints on, it also sets how early its maintenance shots may stop (3 hours before lights-off at the earliest when vegetative, from the middle of the day when generative).",
                        when: "From the controller’s next check after you save it.",
                        affects:
                          "Only those. Its peak target, maintenance trigger, shot sizes and timing stay as they are. Change those too if the new steering calls for it. Nothing changes until you save.",
                      }}
                    />
                    {drafts[choice.entityId] && (
                      <span className="setting-was">Was {choice.value || "unavailable"}</span>
                    )}
                  </div>
                </div>
              );
            })}
            {groups.map((item) => {
              const id = item.match(/^P[0-3]/)?.[0];
              return (
                <section
                  className="target-group settings-group"
                  key={item}
                  data-phase={id}
                  data-now={(id && zone?.phase === id) || undefined}
                  aria-label={item}
                >
                  <div className="target-group-head">
                    {id && windowOf(id) && <span className="label">{windowOf(id)}</span>}
                    <h3>
                      {id && <span>{id}</span>} {id ? PHASE_LONG[id] : item}
                    </h3>
                    <p>{GROUP_HELP[item] ?? ""}</p>
                  </div>
                  <div className="target-fields">
                    {visibleFields.filter((setting) => fieldGroup(setting) === item).map(field)}
                  </div>
                </section>
              );
            })}
          </>
        )}
        {!planEngaged && fields.length > 0 && (
          <div className="card-foot strategy-foot">
            <div className="strategy-toggles">
              <label>
                <input
                  type="checkbox"
                  checked={explain}
                  onChange={(event) => setExplain(event.target.checked)}
                />
                Explain every setting
              </label>
              {zone && activeMode && (
                <label className="setpoint-mode-visibility">
                  <input
                    type="checkbox"
                    checked={showInactive}
                    onChange={(event) => setShowInactive(event.target.checked)}
                  />
                  Show both modes
                </label>
              )}
            </div>
            <ScaleLegend />
            {zoneId === "room" && (
              <p className="footnote">
                Each zone has its own copy of these settings, apart from the lights, the longest
                shot and the pump and main line times. The controller uses the zone’s own. A room
                value counts only for a zone without one.
              </p>
            )}
          </div>
        )}
      </section>
      <RoomSwitches controller={controller} zones={autos} />
      <SensorContextCard
        context={sensor}
        lines={sensorLines}
        disabledNote={
          planEngaged
            ? "The active schedule owns today’s targets, so nothing can be typed here. Recorded history loads while Home Assistant is connected."
            : undefined
        }
      />
      {drafted > 0 && (
        <DraftBand
          title={
            errors.length
              ? "Fix the values marked before you save"
              : `${drafted === 1 ? "One change" : `${drafted} changes`} to ${where}, not saved yet`
          }
          actions={
            <>
              <Button
                variant="on-band"
                onClick={() => {
                  setDrafts({});
                  setSaved(false);
                  setLoaded(null);
                }}
              >
                Discard
              </Button>
              <Button
                variant="light"
                disabled={Boolean(errors.length) || !items.length || planEngaged || !connected}
                onClick={() => setReview(true)}
              >
                Save
              </Button>
            </>
          }
        >
          {draftWords.slice(0, 3).join(", ")}
          {draftWords.length > 3 ? ` and ${draftWords.length - 3} more` : ""}
        </DraftBand>
      )}
      <ReviewDialog
        open={review}
        onOpenChange={setReview}
        controller={controller}
        items={items}
        onApplied={(applied) => {
          setDrafts((current) =>
            Object.fromEntries(Object.entries(current).filter(([id]) => !applied.includes(id))),
          );
          if (applied.length) {
            setSaved(true);
            setLoaded(null);
          }
        }}
      />
    </div>
  );
}
