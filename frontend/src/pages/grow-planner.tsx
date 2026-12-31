import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Download, Plus, RefreshCw, Upload } from "lucide-react";
import { Empty, number } from "@/components/dashboard";
import { DraftBand } from "@/components/draft-band";
import { EndpointEditor } from "@/components/endpoint-editor";
import { GrowGrid, unitName, type CellDraft, type Granularity } from "@/components/grow-grid";
import { PageHead } from "@/components/page-head";
import { PlanningCurve } from "@/components/planning-curve";
import { RecipeLibrary } from "@/components/recipe-library";
import { ScheduleWeek } from "@/components/schedule-week";
import { SensorContextCard, useSensorContext } from "@/components/sensor-context";
import { scheduleDays } from "@/components/targets-banner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { longDate } from "@/lib/dates";
import { growDay as growDayAt } from "@/lib/day-timeline";
import { planFileName } from "@/lib/recipe-library";
import {
  HELD_NOTE,
  HOW_IT_WORKS,
  PRIORITY_NOTES,
  TAKES_OVER_ONCE,
  lightsOnText,
  scheduleMeaning,
  scheduleStatus,
} from "@/lib/schedule-words";
import { fieldCapacitySuggestion, referenceLines, suggestedDraft } from "@/lib/sensor-context";
import { syncPlanZones } from "@/lib/sync-plan-zones";
import { oneValveRoom } from "@/lib/model";
import type { Controller } from "@/lib/types";
import { errorText } from "@/lib/utils";
import { zonePlants } from "@/lib/water-view";
import type { GrowPlan, StrategyDocument, ScheduleBlock, ZonePlan } from "@/lib/operator-types";
import {
  blockForDay,
  dateForDay,
  growDay,
  growStory,
  interpolate,
  localDate,
  parseBalance,
  parsePlanImport,
  planErrors,
  rangeBlock,
  replaceRange,
} from "@/lib/grow-plan";
import "./grow-planner.css";

/** The last grow-day the grid shows: twelve weeks, or as far as any zone is scheduled. */
const lastDayOf = (plan: GrowPlan | null) =>
  Math.min(
    366,
    Math.max(84, ...(plan?.zones.flatMap((z) => z.schedule.map((b) => b.end_day)) || [])),
  );
const moves: Record<string, [number, number]> = {
  ArrowUp: [-1, 0],
  ArrowDown: [1, 0],
  ArrowLeft: [0, -1],
  ArrowRight: [0, 1],
};

export function GrowPlanner({
  controller,
  onDirtyChange,
}: {
  controller: Controller;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const [document, setDocument] = useState<StrategyDocument | null>(null);
  const [plan, setPlan] = useState<GrowPlan | null>(null);
  const [zoneId, setZoneId] = useState(controller.room.zones[0]?.id || 1);
  const [day, setDay] = useState(1);
  const [granularity, setGranularity] = useState<Granularity>("week");
  // The two ends a balance blends, open for editing.
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const [review, setReview] = useState<"save" | "activate" | "disarm" | null>(null);
  const [libraryDirty, setLibraryDirty] = useState(false);
  const [preview, setPreview] = useState<StrategyDocument | null>(null);
  // A balance being typed into the grid, and the last entry that was refused.
  const [cell, setCell] = useState<CellDraft | null>(null);
  const [rejected, setRejected] = useState("");
  const importRef = useRef<HTMLInputElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const dirty = !!plan && !!document && JSON.stringify(plan) !== JSON.stringify(document.plan);
  useLayoutEffect(() => {
    onDirtyChange(dirty || libraryDirty);
    return () => onDirtyChange(false);
  }, [dirty, libraryDirty, onDirtyChange]);
  async function load() {
    if (!controller.roomId) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const value = await controller.operator<StrategyDocument>("strategy_get");
      if (!value.plan || !value.catalog)
        throw new Error("Update the PHASE Control integration to use schedules.");
      setDocument(value);
      setPlan(structuredClone(value.plan));
      const first = value.plan.zones.find((z) => z.zone_id === zoneId) || value.plan.zones[0];
      if (first) {
        setZoneId(first.zone_id);
        setDay(
          Math.max(1, Math.min(lastDayOf(value.plan), growDay(first.start_date, localDate()))) || 1,
        );
      }
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    if (!document && ["live", "demo"].includes(controller.connection)) void load();
  }, [controller.roomId, controller.connection]);
  const statusContext = useRef({ document, dirty, busy, review });
  statusContext.current = { document, dirty, busy, review };
  useEffect(() => {
    if (!document || dirty || !["live", "demo"].includes(controller.connection)) return;
    let cancelled = false,
      reading = false;
    const refreshStatus = async () => {
      const before = statusContext.current;
      if (cancelled || reading || !before.document || before.dirty || before.busy || before.review)
        return;
      reading = true;
      try {
        const next = await controller.operator<StrategyDocument>("strategy_get");
        const current = statusContext.current;
        // Reads cannot be allowed to replace edits or a newer explicit load/save result.
        if (
          cancelled ||
          current.dirty ||
          current.busy ||
          current.review ||
          current.document !== before.document
        )
          return;
        if (next.room_id !== controller.roomId || !next.plan || !next.catalog) return;
        setDocument(next);
        setPlan(structuredClone(next.plan));
        // Deliberately retain the selected zone, preview day, tab and local review messages.
      } catch {
        // The normal connection monitor reports transport outages. Retry quietly next interval.
      } finally {
        reading = false;
      }
    };
    const timer = window.setInterval(() => void refreshStatus(), 20_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [controller.roomId, controller.connection, Boolean(document), dirty]);
  const zonePlan = plan?.zones.find((z) => z.zone_id === zoneId);
  // One valve for every zone (owner, 2026-10-22): one schedule, the zone on show's with each edit,
  // for every zone. `edits` says which zones an edit changes; `base`, the schedule it starts from.
  const shared = oneValveRoom(controller.states, controller.room.room);
  const edits = (id: number) => shared || id === zoneId;
  const base = (z: ZonePlan) => (shared && zonePlan ? zonePlan : z);
  const currentBlock = blockForDay(zonePlan, day);
  const profile =
    plan?.profiles.find((p) => p.id === currentBlock?.profile_id) || plan?.profiles[0];
  const limits = document?.catalog[String(zoneId)] || {};
  const params = interpolate(profile, currentBlock?.bias ?? 50, limits);
  const errors = plan && document ? planErrors(plan, document.catalog) : [];
  const editable = document?.status === "draft";
  const status = scheduleStatus(document?.status);
  const connected = ["live", "demo"].includes(controller.connection);
  const disabled = busy || !editable || !connected;
  const activeZoneIds = controller.room.zones.map((zone) => zone.id);
  const zoneMismatch =
    !!plan &&
    (activeZoneIds.length !== plan.zones.length ||
      activeZoneIds.some((id) => !plan.zones.some((zone) => zone.zone_id === id)));
  function updateZonesFromSetup() {
    if (!plan || !document || disabled) return;
    const result = syncPlanZones(plan, activeZoneIds, document.catalog, localDate());
    setPlan(result.plan);
    setPreview(null);
    if (!activeZoneIds.includes(zoneId)) {
      setZoneId(activeZoneIds[0] || 1);
      setDay(1);
    }
    setNotice(
      `Your draft now has the room’s zones: ${result.added.length} added, ${result.removed.length} taken out. Save it before arming.${result.unseeded.length ? " Zones " + result.unseeded.join(", ") + " have no values yet, so fill in their endpoints first." : ""}`,
    );
  }
  const firstDay = granularity === "week" ? Math.floor((day - 1) / 7) * 7 + 1 : day;
  const lastDay = granularity === "week" ? Math.min(366, firstDay + 6) : day;
  const lastScheduled = lastDayOf(plan);
  const columns = granularity === "week" ? Math.ceil(lastScheduled / 7) : lastScheduled;
  const selectedColumn = granularity === "week" ? Math.floor((day - 1) / 7) : day - 1;
  const typedBalance = cell?.text.trim() ? parseBalance(cell.text) : null;
  const typed = typedBalance && "value" in typedBalance ? typedBalance.value : null;
  const cellError = typedBalance && "error" in typedBalance ? typedBalance.error : "";
  const selectedZone = controller.room.zones.find((z) => z.id === zoneId);
  // What the zone's probes have read, beside its endpoints while they are edited: the chart, and
  // where to put Full saturation.
  const sensor = useSensorContext(controller, selectedZone, connected && editing);
  const learnedPeak = selectedZone?.auto?.learnedPeak ?? null;
  const capacitySuggestion = fieldCapacitySuggestion(learnedPeak, sensor.vwc.stats, sensor.hours);
  const capacityDraft =
    capacitySuggestion && limits.field_capacity
      ? suggestedDraft(capacitySuggestion.value, limits.field_capacity)
      : null;
  const configuredLightsOn = controller.room.settings.find((f) =>
    f.entityId.endsWith("_lights_on_hour"),
  )?.value;
  const configuredLightsOff = controller.room.settings.find((f) =>
    f.entityId.endsWith("_lights_off_hour"),
  )?.value;
  const lightsOn = configuredLightsOn ?? 0,
    lightsOff = configuredLightsOff ?? 12;
  function setZone(next: number) {
    setZoneId(next);
    setPreview(null);
  }
  function updateBlock(patch: Partial<ScheduleBlock>) {
    if (!plan || !zonePlan || !profile || disabled) return;
    const block = {
      start_day: firstDay,
      end_day: lastDay,
      profile_id: currentBlock?.profile_id || profile.id,
      bias: currentBlock?.bias ?? 50,
      ...patch,
    };
    setPlan({
      ...plan,
      zones: plan.zones.map((z) =>
        edits(z.zone_id) ? { ...z, schedule: replaceRange(base(z).schedule, block) } : z,
      ),
    });
    setNotice("");
    setPreview(null);
  }
  // Focusing a grid cell selects it, so a typed balance edits the same block as the slider.
  function applyBalance(bias: number) {
    // The plan can turn read only while a value is typed (disconnected, busy or armed elsewhere).
    if (disabled) setRejected(`${bias}% wasn’t set. The schedule can’t be edited right now.`);
    else if (
      zonePlan &&
      (rangeBlock(zonePlan, firstDay, lastDay).mixed || currentBlock?.bias !== bias)
    )
      updateBlock({ bias });
  }
  function leaveCell() {
    if (!cell) return;
    if (cellError)
      setRejected(
        `${selectedZone?.name || "Zone " + zoneId}, ${granularity === "week" ? "week " + (selectedColumn + 1) : "day " + day}: “${cell.text.trim()}” wasn’t set. ${cellError}`,
      );
    else if (typed !== null) applyBalance(typed);
    setCell(null);
  }
  function cellKey(e: React.KeyboardEvent<HTMLInputElement>, row: number, col: number) {
    const input = e.currentTarget,
      move = moves[e.key];
    if (move && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
      e.preventDefault();
      gridRef.current
        ?.querySelector<HTMLInputElement>(`[data-cell="${row + move[0]}:${col + move[1]}"]`)
        ?.focus();
    } else if ((e.key === "Enter" && !cellError) || (e.key === "Escape" && cell)) {
      e.preventDefault();
      // Render the applied or restored value now, so it is selected ready to type over.
      flushSync(() => {
        if (e.key === "Enter" && typed !== null) applyBalance(typed);
        setCell(null);
      });
      input.select();
    }
  }
  function editProfile(side: "vegetative" | "generative", key: string, value: number) {
    if (!plan || !profile || disabled) return;
    setPlan({
      ...plan,
      profiles: plan.profiles.map((p) =>
        p.id === profile.id ? { ...p, [side]: { ...p[side], [key]: value } } : p,
      ),
    });
    setPreview(null);
    setNotice("");
  }
  function curveEdit(key: string, value: number) {
    // Moving a target makes the effective value explicit at both endpoints for this profile.
    if (!plan || !profile || disabled) return;
    setPlan({
      ...plan,
      profiles: plan.profiles.map((p) =>
        p.id === profile.id
          ? {
              ...p,
              vegetative: { ...p.vegetative, [key]: value },
              generative: { ...p.generative, [key]: value },
            }
          : p,
      ),
    });
    setNotice("");
    setPreview(null);
  }
  function addWeek() {
    if (!plan || !zonePlan || !profile || disabled) return;
    const start = Math.max(0, ...zonePlan.schedule.map((b) => b.end_day)) + 1;
    if (start > 366) return;
    const week = {
      start_day: start,
      end_day: Math.min(start + 6, 366),
      profile_id: profile.id,
      bias: zonePlan.schedule.at(-1)?.bias ?? 50,
    };
    setDay(start);
    setPlan({
      ...plan,
      zones: plan.zones.map((z) =>
        edits(z.zone_id) ? { ...z, schedule: replaceRange(base(z).schedule, week) } : z,
      ),
    });
    setNotice("");
    setPreview(null);
  }
  function duplicateProfile() {
    if (!plan || !profile || disabled) return;
    const id = "profile-" + Date.now().toString(36);
    const copy = { ...structuredClone(profile), id, name: profile.name + " copy" };
    setPlan({
      ...plan,
      profiles: [...plan.profiles, copy],
      zones: plan.zones.map((z) =>
        edits(z.zone_id)
          ? {
              ...z,
              schedule: replaceRange(base(z).schedule, {
                start_day: firstDay,
                end_day: lastDay,
                bias: currentBlock?.bias ?? 50,
                profile_id: id,
              }),
            }
          : z,
      ),
    });
  }
  async function previewPlan() {
    if (!plan || !zonePlan) return;
    setBusy(true);
    setError("");
    try {
      const result = await controller.operator<StrategyDocument>("strategy_preview", {
        plan,
        date: dateForDay(zonePlan.start_date, day),
      });
      setPreview(result);
      setReview("save");
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  async function commit() {
    if (!document || !plan || !review) return;
    setBusy(true);
    setError("");
    try {
      const result = await controller.operator<StrategyDocument>(
        review === "save"
          ? "strategy_save"
          : review === "activate"
            ? "strategy_activate"
            : "strategy_disarm",
        review === "save"
          ? { plan, expected_revision: document.revision }
          : review === "activate"
            ? { expected_revision: document.revision }
            : {},
      );
      setDocument(result);
      setPlan(structuredClone(result.plan));
      setReview(null);
      setNotice(
        review === "save"
          ? "Saved. It changes nothing in the room until you arm it."
          : review === "activate"
            ? `Armed. It takes over from Today’s targets ${lightsOnText(result.armed_after)}, ${TAKES_OVER_ONCE}.`
            : result.status === "draft"
              ? "Disarmed. The room carries on with Today’s targets."
              : `Disarming. It hands back to Today’s targets ${lightsOnText(result.disarm_after)}.`,
      );
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  function exportPlan() {
    if (!plan) return;
    const url = URL.createObjectURL(
      new Blob(
        [
          JSON.stringify(
            { format: "crop-steering-plan", room_name: controller.room.room.name, plan },
            null,
            2,
          ),
        ],
        { type: "application/json" },
      ),
    );
    const a = window.document.createElement("a");
    a.href = url;
    // Named for the room and the profiles it holds.
    a.download = planFileName(
      controller.room.room.name,
      ...plan.profiles.map((profile) => profile.name),
    );
    a.click();
    URL.revokeObjectURL(url);
  }
  async function importPlan(file?: File) {
    if (!file) return;
    setError("");
    try {
      const value = parsePlanImport(await file.text());
      if (value.zones.some((z) => !controller.room.zones.some((actual) => actual.id === z.zone_id)))
        throw new Error("The file has zones this room doesn’t. Add them in Setup first.");
      setPlan(value);
      setNotice("The file is in your draft. Check its dates and endpoints, then save it.");
    } catch (e) {
      setError(errorText(e));
    }
    if (importRef.current) importRef.current.value = "";
  }
  // In Days the grid starts at day 1, weeks from the day in question: bring that day into view.
  useEffect(() => {
    const scroller = gridRef.current?.parentElement;
    const chosen = gridRef.current?.querySelector<HTMLElement>("[data-selected]");
    if (!scroller || !chosen) return;
    // The zones' names stay put at the left, over whatever is under them.
    const names = scroller.querySelector<HTMLElement>(".grow-zone")?.offsetWidth ?? 0;
    scroller.scrollLeft =
      chosen.offsetLeft - names - (scroller.clientWidth - names - chosen.offsetWidth) / 2;
  }, [granularity, Boolean(document)]);
  if (!controller.roomId)
    return (
      <div className="page">
        <PageHead title="Schedule">Steer a whole grow, week by week.</PageHead>
        <section className="card">
          <Empty
            title="Add or select a room"
            detail="A schedule belongs to a room and its zones."
            action={
              <Button asChild>
                <a href="#/setup">Set up a room</a>
              </Button>
            }
          />
        </section>
      </div>
    );
  // A running schedule is in charge once the controller requires it, whatever its sensor says yet.
  const shown =
    controller.room.strategy.engaged && !["active", "disarming", "error"].includes(status)
      ? "active"
      : status;
  const roomName = controller.room.room.name;
  const nameOf = (id: number) =>
    controller.room.zones.find((zone) => zone.id === id)?.name || `Zone ${id}`;
  const zoneName = shared ? "Every zone" : nameOf(zoneId);
  const unit = unitName(granularity, selectedColumn).toLowerCase();
  const lights = growDayAt(configuredLightsOn ?? null, configuredLightsOff ?? null, Date.now());
  const nextLightsOn = lightsOnText(lights ? new Date(lights.end).toISOString() : null);
  const days = scheduleDays(controller);
  const canArm =
    !busy && !dirty && !errors.length && !!document?.capabilities.controller_supported && connected;
  const ask = (what: "activate" | "disarm") => {
    setError("");
    setReview(what);
  };
  const disarm = (
    <Button
      variant="on-band"
      disabled={busy || document?.status === "disarming" || !connected}
      onClick={() => ask("disarm")}
    >
      Disarm
    </Button>
  );
  return (
    <div className="page schedule-page">
      <div className="schedule-top">
        <PageHead title="Schedule">
          Steer the whole grow from vegetative to generative, week by week. It only runs the room
          once you arm it.
        </PageHead>
        {error && (
          <div className="callout" data-tone="critical" role="alert">
            <p>{error}</p>
            {dirty && <p>Your changes are still here. Export them before you reload.</p>}
          </div>
        )}
        {notice && (
          <div className="callout" role="status">
            {notice}
          </div>
        )}
        {document && !document.capabilities.controller_supported && (
          <div className="callout" data-tone="warning">
            Update the PHASE Control app before you arm a schedule. Until then you can plan one and
            check it here.
          </div>
        )}
        {zoneMismatch && (
          <div className="callout schedule-callout" data-tone="warning">
            <div>
              <h3>This room’s zones have changed</h3>
              <p>
                {editable
                  ? "Bring the schedule into line and new zones start from their targets now, at both ends. Zones you’ve removed drop out, and the rest stay as they are."
                  : "Disarm the schedule first. Then bring it into line with the room."}
              </p>
            </div>
            <Button variant="outline" size="sm" disabled={disabled} onClick={updateZonesFromSetup}>
              Match the room’s zones
            </Button>
          </div>
        )}
        {plan && document && (
          <section className="card schedule-state" aria-label="How a schedule runs">
            <ol className="steps">
              {HOW_IT_WORKS.map((step) => {
                const current = step.status.includes(shown);
                const held = current && shown === "error";
                return (
                  <li key={step.title} aria-current={current ? "step" : undefined}>
                    <strong>{held ? "Held" : step.title}</strong>
                    <p>{held ? HELD_NOTE : step.text}</p>
                  </li>
                );
              })}
            </ol>
            <details>
              <summary>What takes priority</summary>
              <ul>
                {PRIORITY_NOTES.map((note) => (
                  <li key={note}>{note}</li>
                ))}
              </ul>
            </details>
          </section>
        )}
      </div>
      <input
        ref={importRef}
        type="file"
        accept="application/json,.json"
        className="sr-only"
        aria-label="Import strategy"
        tabIndex={-1}
        onChange={(e) => void importPlan(e.target.files?.[0])}
      />
      {!plan || !document ? (
        <section className="card">
          <Empty
            title={busy ? "Loading the schedule" : "The schedule isn’t available"}
            detail={
              busy
                ? "It’s read from Home Assistant."
                : "It needs the current PHASE Control integration and app. Update both, then try again."
            }
            action={
              busy ? undefined : (
                <Button onClick={() => void load()}>
                  <RefreshCw aria-hidden="true" /> Try again
                </Button>
              )
            }
          />
        </section>
      ) : (
        <>
          <section className="sec" aria-labelledby="grow-title">
            <div className="sec-head">
              <h2 id="grow-title">{growStory(roomName, plan)}</h2>
              <div className="btn-row">
                <RecipeLibrary
                  key={`${controller.roomId}:${controller.demo ? "demo" : "live"}`}
                  roomId={controller.roomId}
                  roomName={roomName}
                  demo={controller.demo}
                  plan={plan}
                  catalog={document.catalog}
                  activeZoneIds={activeZoneIds}
                  dirty={dirty}
                  canLoad={!disabled && !controller.room.strategy.engaged}
                  onDirtyChange={setLibraryDirty}
                  onLoad={(next) => {
                    if (disabled || controller.room.strategy.engaged)
                      throw new Error(
                        "Disarm the schedule and connect to Home Assistant before loading a saved one.",
                      );
                    setPlan(next);
                    setPreview(null);
                    setError("");
                    setNotice(
                      "It’s in your draft, on this room’s start dates. Save it before arming.",
                    );
                  }}
                />
                <Button variant="outline" size="sm" onClick={exportPlan}>
                  <Download aria-hidden="true" /> Export
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={disabled}
                  onClick={() => importRef.current?.click()}
                >
                  <Upload aria-hidden="true" /> Import
                </Button>
              </div>
              <p>
                How generative each zone runs, from 0 to 100%.{" "}
                {editable
                  ? "Type over any number to change it. Enter sets it, Esc puts it back and the arrow keys move."
                  : "Disarm the schedule to change it."}
                {shared ? " One valve waters every zone, so they share one schedule." : ""}
              </p>
            </div>
            <div className="card">
              <div className="grow-top">
                <ul className="legend" aria-label="Key">
                  <li>
                    <i data-key="done" aria-hidden="true" /> Done
                  </li>
                  <li>
                    <i data-key="now" aria-hidden="true" />{" "}
                    {granularity === "week" ? "This week" : "Today"}
                  </li>
                  <li>
                    <i data-key="ahead" aria-hidden="true" /> To come
                  </li>
                </ul>
                <div className="segmented sm" role="group" aria-label="Show the grow in">
                  {(["week", "day"] as const).map((item) => (
                    <button
                      key={item}
                      type="button"
                      aria-pressed={granularity === item}
                      onClick={() => setGranularity(item)}
                    >
                      {item === "week" ? "Weeks" : "Days"}
                    </button>
                  ))}
                </div>
              </div>
              <GrowGrid
                plan={plan}
                nameOf={nameOf}
                granularity={granularity}
                columns={columns}
                zoneId={zoneId}
                day={day}
                cell={cell}
                typed={typed}
                invalid={!!cellError}
                readOnly={disabled}
                gridRef={gridRef}
                onZone={setZone}
                onSelect={(id, first) => {
                  setZone(id);
                  setDay(first);
                }}
                onType={(draft) => {
                  setCell(draft);
                  setRejected("");
                }}
                onKey={cellKey}
                onLeave={leaveCell}
              />
              <p id="plan-cell-message" className="plan-cell-message" aria-live="polite">
                {cellError || rejected}
              </p>
              <div className="grow-foot">
                <p className="source">
                  {dirty
                    ? "Source: your draft, not saved yet."
                    : `Source: this schedule as last saved${controller.demo ? " in the demo" : " in Home Assistant"}, revision ${document.revision}.`}{" "}
                  {!dirty && (
                    <button
                      type="button"
                      className="source-link"
                      disabled={busy || !connected}
                      onClick={() => void load()}
                    >
                      Reload
                    </button>
                  )}
                </p>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={disabled || !zonePlan || !profile || lastScheduled >= 366}
                  onClick={addWeek}
                >
                  <Plus aria-hidden="true" /> Add a week
                </Button>
              </div>
            </div>
          </section>
          {errors.length > 0 && (
            <div className="callout" data-tone="critical" role="alert">
              <h3>
                {errors.length === 1
                  ? "One thing to sort out before it can be saved"
                  : `${errors.length} things to sort out before it can be saved`}
              </h3>
              <ul className="schedule-errors">
                {errors.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </div>
          )}
          {zonePlan && selectedColumn < columns && (
            <ScheduleWeek
              zone={zonePlan}
              name={zoneName}
              live={shared ? undefined : selectedZone}
              livePlants={selectedZone ? zonePlants(controller, selectedZone.id) : null}
              profile={profile}
              profiles={plan.profiles}
              limits={limits}
              granularity={granularity}
              column={selectedColumn}
              typed={typed}
              readOnly={disabled}
              editing={editing}
              onBalance={(bias) => updateBlock({ bias })}
              onStart={(date) =>
                setPlan({
                  ...plan,
                  zones: plan.zones.map((z) => (edits(z.zone_id) ? { ...z, start_date: date } : z)),
                })
              }
              onProfile={(id) => updateBlock({ profile_id: id })}
              onEditing={() => setEditing(!editing)}
            />
          )}
          {editing && profile && (
            <EndpointEditor
              profile={profile}
              limits={limits}
              zoneName={selectedZone?.name}
              readOnly={disabled}
              suggestion={
                capacitySuggestion ? { says: capacitySuggestion, draft: capacityDraft } : null
              }
              onRename={(name) =>
                setPlan({
                  ...plan,
                  profiles: plan.profiles.map((p) => (p.id === profile.id ? { ...p, name } : p)),
                })
              }
              onDuplicate={duplicateProfile}
              onEdit={editProfile}
              onBoth={curveEdit}
            />
          )}
          {editing && (
            <SensorContextCard
              context={sensor}
              lines={referenceLines({
                draft: params,
                typicalDailyPeak: sensor.vwc.stats?.typicalDailyPeak ?? null,
                learnedPeak,
              })}
              subtitle={`The targets for ${unit} over what the probes read`}
              disabledNote="Recorded history loads while Home Assistant is connected."
            />
          )}
          <section className="card schedule-day" aria-label="Setpoint planning preview">
            {(configuredLightsOn == null || configuredLightsOff == null) && (
              <p className="callout" data-tone="warning">
                This room’s lights aren’t set, so the day is drawn with them
                {configuredLightsOn == null ? " coming on at midnight" : ""}
                {configuredLightsOn == null && configuredLightsOff == null ? " and" : ""}
                {configuredLightsOff == null ? " going off at midday" : ""}. Set the light hours on
                Today to see its real windows.
              </p>
            )}
            <PlanningCurve
              name={`${granularity === "week" ? "In" : "On"} ${unit}, ${shared ? "every zone" : zoneName}`}
              description={
                disabled
                  ? "The day its targets make."
                  : "Drag a ring to set that target at both ends. Nothing changes until you save it."
              }
              parameters={params}
              lightsOn={lightsOn}
              lightsOff={lightsOff}
              onChange={disabled ? undefined : curveEdit}
            />
            <p className="source">
              Source: this schedule’s targets. A plan, not a forecast. The controller waters by what
              the probes read.
            </p>
          </section>
          {dirty ? (
            <DraftBand
              title={errors.length ? "Sort out what’s marked before you save" : "Not saved yet"}
              actions={
                <>
                  <Button
                    variant="on-band"
                    disabled={busy}
                    onClick={() => {
                      setPlan(structuredClone(document.plan));
                      setNotice("");
                    }}
                  >
                    Discard
                  </Button>
                  <Button
                    variant="light"
                    disabled={disabled || errors.length > 0}
                    onClick={() => void previewPlan()}
                  >
                    Save
                  </Button>
                </>
              }
            >
              Saving keeps the schedule. It changes nothing in the room until you arm it.
            </DraftBand>
          ) : (
            <DraftBand
              standing
              label="Schedule status"
              title={
                shown === "active"
                  ? `The schedule is running${days ? `, ${days}` : ""}`
                  : shown === "armed"
                    ? "This schedule is armed"
                    : shown === "disarming"
                      ? "This schedule is disarming"
                      : shown === "error"
                        ? "The schedule is holding its zones"
                        : "This schedule isn’t armed"
              }
              actions={
                document.status === "draft" ? (
                  <>
                    <Button
                      variant="on-band"
                      disabled={disabled || errors.length > 0}
                      onClick={() => void previewPlan()}
                    >
                      Check it first
                    </Button>
                    <Button variant="light" disabled={!canArm} onClick={() => ask("activate")}>
                      Arm schedule
                    </Button>
                  </>
                ) : (
                  disarm
                )
              }
            >
              {document.status === "draft"
                ? `Arm it and it takes over from Today’s targets ${nextLightsOn}.`
                : scheduleMeaning(
                    shown,
                    shown === "armed" ? document.armed_after : document.disarm_after,
                  )}
            </DraftBand>
          )}
        </>
      )}
      <Dialog
        open={!!review}
        onOpenChange={(open) => {
          if (!open && !busy) setReview(null);
        }}
      >
        <DialogContent className="plan-review-dialog">
          <DialogHeader>
            <DialogTitle>
              {review === "activate"
                ? "Arm this schedule?"
                : review === "disarm"
                  ? "Disarm this schedule?"
                  : dirty
                    ? "Save this schedule?"
                    : `How it would run${zonePlan ? ` on ${longDate(dateForDay(zonePlan.start_date, day))}` : ""}`}
            </DialogTitle>
            <DialogDescription>
              {review === "activate"
                ? `In ${roomName} it takes over from Today’s targets ${nextLightsOn}, ${TAKES_OVER_ONCE}. Without them it waits, and tries again each minute. Arming never switches watering on.`
                : review === "disarm"
                  ? document?.active.zones.length || document?.status === "error"
                    ? `${roomName} carries on as it is until the next lights-on. From then it runs on the targets set on Today.`
                    : `It hasn’t started, so it stops at once and ${roomName} carries on with the targets set on Today.`
                  : `${roomName} only. ${dirty ? "Saving changes nothing in the room until you arm it." : "Nothing changes by looking."}`}
            </DialogDescription>
          </DialogHeader>
          {review === "save" && (
            <>
              <ul className="rows plan-review-zones">
                {preview?.preview?.zones.map((z) => (
                  <li key={z.zone_id}>
                    <strong>
                      {nameOf(z.zone_id)}
                      <small>Day {z.day}</small>
                    </strong>
                    {z.errors?.length ? (
                      <p className="field-error">{z.errors.join(" ")}</p>
                    ) : (
                      <dl className="spec">
                        <dt>Balance</dt>
                        <dd>
                          {z.bias === null || z.bias === undefined
                            ? "None set"
                            : `${z.bias}% generative`}
                        </dd>
                        <dt>Peak target</dt>
                        <dd>{number(z.parameters.p1_target_vwc ?? null)}%</dd>
                        <dt>Maintenance trigger</dt>
                        <dd>{number(z.parameters.p2_vwc_threshold ?? null)}%</dd>
                        <dt>P2 EC target</dt>
                        <dd>{number(z.parameters.ec_target_p2 ?? null)} mS/cm</dd>
                        {z.hydraulics && (
                          <>
                            <dt>First shot</dt>
                            <dd>
                              {number(z.hydraulics.shots.p1_initial_shot_size?.volume_l ?? null)} L
                              over{" "}
                              {number(
                                z.hydraulics.shots.p1_initial_shot_size?.capped_duration_s ?? null,
                                0,
                              )}{" "}
                              s
                            </dd>
                          </>
                        )}
                      </dl>
                    )}
                  </li>
                ))}
              </ul>
              <p className="source">
                {plan?.zones.length} zones, {plan?.profiles.length} endpoint{" "}
                {plan?.profiles.length === 1 ? "profile" : "profiles"}, revision{" "}
                {document?.revision}.
              </p>
            </>
          )}
          {error && (
            <p role="alert" className="field-error">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => setReview(null)}>
              {review === "save" && !dirty ? "Close" : "Cancel"}
            </Button>
            {(review !== "save" || dirty) && (
              <Button
                variant={review === "disarm" ? "destructive" : "default"}
                disabled={busy || !connected || (review === "save" && errors.length > 0)}
                onClick={() => void commit()}
              >
                {busy
                  ? "Working…"
                  : review === "save"
                    ? "Save"
                    : review === "activate"
                      ? "Arm it"
                      : "Disarm it"}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
