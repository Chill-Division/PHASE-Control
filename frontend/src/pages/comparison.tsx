import { useLayoutEffect, useEffect, useRef, useState } from "react";
import { Download, LoaderCircle, Plus, RefreshCw, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { Controller } from "@/lib/types";
import type { HistoryWindow, RunRecord, RunsDocument, RunZone } from "@/lib/comparison-types";
import { addDays, boundedRange, comparisonRange, dateInZone, daysBetween } from "@/lib/comparison";
import { RunCharts, RunTable, format, type Loaded } from "./comparison-views";
import { buildSetpointPreview } from "@/lib/setpoint-preview";
import { buildComparisonTarget } from "@/lib/comparison-target";
import { fullDate } from "@/lib/dates";
import "./comparison.css";
type Form = { id?: string; name: string; start_date: string; end_date: string };
const errorText = (error: unknown) =>
  error instanceof Error ? error.message : "Comparison request failed.";
const sensorIds = (zone: RunZone) =>
  [zone.vwc_sensor, zone.ec_sensor].filter((id): id is string => !!id);
function liveZone(controller: Controller, id: number): RunZone | null {
  const zone = controller.room.zones.find((z) => z.id === id);
  return zone
    ? {
        zone_id: zone.id,
        name: zone.name,
        vwc_sensor: zone.vwc.entityId,
        ec_sensor: zone.ec.entityId,
        plant_count: null,
        parameters: {},
      }
    : null;
}
export function Comparison({
  controller,
  onDirtyChange,
}: {
  controller: Controller;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const [document, setDocument] = useState<RunsDocument | null>(null),
    [metadataError, setMetadataError] = useState<string | null>(null),
    [metadataLoading, setMetadataLoading] = useState(false),
    [metadataReload, setMetadataReload] = useState(0);
  const [currentId, setCurrentId] = useState(""),
    [previousId, setPreviousId] = useState(""),
    [zoneId, setZoneId] = useState(0),
    [archived, setArchived] = useState(false);
  const [period, setPeriod] = useState("week"),
    [customStart, setCustomStart] = useState(""),
    [customEnd, setCustomEnd] = useState(""),
    [refresh, setRefresh] = useState(0),
    [monthly, setMonthly] = useState(false),
    [reference, setReference] = useState("current");
  const [form, setForm] = useState<Form | null>(null),
    [saving, setSaving] = useState(false),
    [formError, setFormError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<Loaded | null>(null),
    [historyError, setHistoryError] = useState<string | null>(null),
    [loading, setLoading] = useState(false);
  const roomRef = useRef(controller.roomId);
  roomRef.current = controller.roomId;
  const fileRef = useRef<HTMLInputElement>(null);
  const doc = document?.room_id === controller.roomId ? document : null;
  const currentRun = doc?.runs.find((run) => run.id === currentId) || null,
    previousRun = doc?.runs.find((run) => run.id === previousId) || null;
  const timeZone =
    currentRun?.time_zone ||
    doc?.time_zone ||
    Intl.DateTimeFormat().resolvedOptions().timeZone ||
    "UTC";
  const zoneChoices =
    currentRun?.zones ||
    controller.room.zones.map((zone) => ({ zone_id: zone.id, name: zone.name }));
  const effectiveZone = zoneChoices.some((zone) => zone.zone_id === zoneId)
    ? zoneId
    : zoneChoices[0]?.zone_id || 0;
  const currentZone = controller.room.zones.find((zone) => zone.id === effectiveZone);
  const runChoices = doc?.runs.filter((run) => archived || !run.archived) || [];
  useLayoutEffect(() => {
    onDirtyChange?.(Boolean(form));
    return () => onDirtyChange?.(false);
  }, [form, onDirtyChange]);
  useEffect(() => {
    setDocument(null);
    setCurrentId("");
    setPreviousId("");
    setForm(null);
    setLoaded(null);
    setFormError(null);
    setZoneId(0);
    setSaving(false);
    setReference("current");
  }, [controller.roomId]);
  useEffect(() => {
    let cancelled = false;
    if (!controller.roomId) return;
    setMetadataLoading(true);
    setMetadataError(null);
    controller
      .operator<RunsDocument>("runs_get")
      .then((value) => {
        if (!cancelled) {
          setDocument(value);
          setMetadataError(value.error);
          if (controller.demo && metadataReload === 0) {
            const current = value.runs.find(
              (run) => !run.archived && !run.end_date && run.name.startsWith("Demo • current run"),
            );
            const previous = value.runs.find(
              (run) => !run.archived && run.name.startsWith("Demo • previous run"),
            );
            setCurrentId((selected) => selected || current?.id || "");
            setPreviousId((selected) => selected || previous?.id || "");
          }
        }
      })
      .catch((error) => {
        if (!cancelled) setMetadataError(errorText(error));
      })
      .finally(() => {
        if (!cancelled) setMetadataLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [controller.roomId, controller.operator, metadataReload]);
  const runKey = JSON.stringify([currentRun, previousRun]);
  const sensorKey = JSON.stringify([currentZone?.vwc.entityId, currentZone?.ec.entityId]);
  useEffect(() => {
    const abort = new AbortController();
    setLoaded(null);
    setHistoryError(null);
    setLoading(true);
    async function load() {
      if (!controller.roomId || !effectiveZone) throw new Error("Choose a room and a zone first.");
      const now = Date.now(),
        today = dateInZone(now, timeZone);
      let anchor =
        currentRun?.end_date && currentRun.end_date < today ? currentRun.end_date : today;
      let first =
        period === "day"
          ? anchor
          : period === "month"
            ? anchor.slice(0, 7) + "-01"
            : addDays(anchor, -6);
      if (period === "run") {
        if (!currentRun) throw new Error("Choose a current run to see it from its start.");
        first = currentRun.start_date;
      }
      if (period === "custom") {
        first = customStart;
        anchor = customEnd;
      }
      if (currentRun) {
        if (first < currentRun.start_date) first = currentRun.start_date;
        if (currentRun.end_date && anchor > currentRun.end_date) anchor = currentRun.end_date;
      }
      const window = boundedRange(first, anchor, timeZone, now);
      const zone =
        currentRun?.zones.find((z) => z.zone_id === effectiveZone) ||
        liveZone(controller, effectiveZone);
      if (!zone || !sensorIds(zone).length)
        throw new Error("This zone has no moisture or EC probe to read.");
      const current = await controller.historyWindow({
        entityIds: sensorIds(zone),
        start: new Date(window.start).toISOString(),
        end: new Date(window.end).toISOString(),
        timeZone,
        signal: abort.signal,
      });
      let previous: HistoryWindow | null = null,
        previousZone: RunZone | null = null,
        warning: string | null = null;
      if (previousRun && currentRun) {
        previousZone = previousRun.zones.find((z) => z.zone_id === effectiveZone) || null;
        const range = comparisonRange(currentRun, previousRun, window.start, window.end, now);
        if (!previousZone || !sensorIds(previousZone).length)
          warning =
            "The previous run had no probes noted for this zone, so there’s nothing to draw.";
        else if (!range) warning = "The previous run never reached these days of its grow.";
        else
          previous = await controller.historyWindow({
            entityIds: sensorIds(previousZone),
            start: new Date(range.start).toISOString(),
            end: new Date(range.end).toISOString(),
            timeZone: previousRun.time_zone,
            signal: abort.signal,
          });
      }
      if (!abort.signal.aborted)
        setLoaded({
          current,
          previous,
          ...window,
          loadedAt: Date.now(),
          currentRun,
          previousRun,
          zone,
          previousZone,
          timeZone,
          warning,
        });
    }
    void load()
      .catch((error) => {
        if (!abort.signal.aborted) setHistoryError(errorText(error));
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false);
      });
    return () => abort.abort();
    // Long windows refresh only on selection or explicit Refresh, never the 30s live snapshot.
  }, [
    controller.roomId,
    controller.historyWindow,
    effectiveZone,
    sensorKey,
    runKey,
    period,
    customStart,
    customEnd,
    timeZone,
    refresh,
  ]);
  async function save() {
    if (!form || !doc) return;
    const room = controller.roomId;
    setSaving(true);
    setFormError(null);
    try {
      const next = await controller.operator<RunsDocument>("runs_save", {
        record: form,
        expected_revision: doc.revision,
      });
      if (roomRef.current === room) {
        setDocument(next);
        if (!form.id)
          setCurrentId(
            next.runs.find((run) => !doc.runs.some((old) => old.id === run.id))?.id || "",
          );
        setForm(null);
      }
    } catch (error) {
      if (roomRef.current === room) setFormError(errorText(error));
    } finally {
      if (roomRef.current === room) setSaving(false);
    }
  }
  async function archiveRun(run: RunRecord) {
    if (!doc) return;
    const room = controller.roomId;
    setSaving(true);
    setFormError(null);
    try {
      const next = await controller.operator<RunsDocument>("runs_archive", {
        id: run.id,
        archived: !run.archived,
        expected_revision: doc.revision,
      });
      if (roomRef.current !== room) return;
      setDocument(next);
      if (!run.archived) {
        if (currentId === run.id) {
          setCurrentId("");
          setReference("current");
        }
        if (previousId === run.id) setPreviousId("");
      }
    } catch (error) {
      if (roomRef.current === room) setFormError(errorText(error));
    } finally {
      if (roomRef.current === room) setSaving(false);
    }
  }
  function exportRuns() {
    if (!doc) return;
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(doc, null, 2)], { type: "application/json" }),
    );
    const link = window.document.createElement("a");
    link.href = url;
    link.download = "crop-steering-run-metadata.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  async function importRuns(file?: File) {
    if (!file || !doc) return;
    const room = controller.roomId;
    setFormError(null);
    setSaving(true);
    try {
      if (file.size > 2_000_000) throw new Error("That file is too large (2 MB at most).");
      const value = JSON.parse(await file.text());
      if (roomRef.current !== room) throw new Error("You changed rooms, so nothing was imported.");
      if (value.schema_version !== 1 || value.room_id !== room || !Array.isArray(value.runs))
        throw new Error("That isn’t an export of this room’s runs.");
      const next = await controller.operator<RunsDocument>("runs_import", {
        runs: value.runs,
        expected_revision: doc.revision,
      });
      if (roomRef.current === room) setDocument(next);
    } catch (error) {
      if (roomRef.current === room) setFormError(errorText(error));
    } finally {
      if (roomRef.current === room) setSaving(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }
  const savedZone = currentRun?.zones.find((zone) => zone.zone_id === effectiveZone);
  const preview = currentZone
    ? buildSetpointPreview(controller.room, controller.states, effectiveZone, {})
    : null;
  const targetParameters =
    reference === "saved" ? savedZone?.parameters : preview?.draft.parameters;
  const lights =
    reference === "saved"
      ? { on: currentRun?.lights.on, off: currentRun?.lights.off }
      : { on: preview?.draft.lightsOn, off: preview?.draft.lightsOff };
  const dailyTarget =
    loaded && reference !== "phase"
      ? buildComparisonTarget({
          parameters: targetParameters || {},
          lightsOn: lights.on ?? NaN,
          lightsOff: lights.off ?? NaN,
          start: loaded.start,
          end: loaded.end,
          now: loaded.loadedAt,
          timeZone: loaded.timeZone,
          runStartDate: currentRun?.start_date || dateInZone(loaded.start, loaded.timeZone),
        })
      : undefined;
  const targets =
    reference === "saved"
      ? {
          vwc: savedZone?.parameters.p2_vwc_threshold ?? null,
          ec: savedZone?.parameters.ec_target_p2 ?? null,
        }
      : { vwc: currentZone?.target.value ?? null, ec: currentZone?.ecTarget.value ?? null };
  const warnings = [
    ...(loaded?.current.warnings || []),
    ...(loaded?.previous?.warnings || []),
    ...(dailyTarget?.warnings || []),
    ...(reference === "current" ? preview?.issues || [] : []),
  ];
  const today = dateInZone(Date.now(), timeZone);
  const edit = (next: Form) => {
    setFormError(null);
    setForm(next);
  };
  const runOption = (run: RunRecord) => (
    <option key={run.id} value={run.id}>
      {run.name}
      {run.archived ? " (archived)" : ""}
    </option>
  );
  const field = (label: string, control: React.ReactNode, id: string) => (
    <div>
      <Label htmlFor={id}>{label}</Label>
      {control}
    </div>
  );
  return (
    <div className="page compare-page">
      <div className="compare-top">
        <section className="card compare-controls" aria-label="What to compare">
          {field(
            "Current run",
            <select
              id="compare-current"
              value={currentId}
              onChange={(event) => {
                setCurrentId(event.target.value);
                setPreviousId("");
                if (!event.target.value) setReference("current");
              }}
            >
              <option value="">No run, just dates</option>
              {runChoices.map(runOption)}
            </select>,
            "compare-current",
          )}
          {field(
            "Previous run",
            <select
              id="compare-previous"
              value={previousId}
              disabled={!currentRun}
              onChange={(event) => setPreviousId(event.target.value)}
            >
              <option value="">Nothing to compare</option>
              {runChoices.filter((run) => run.id !== currentId).map(runOption)}
            </select>,
            "compare-previous",
          )}
          {field(
            "Zone",
            <select
              id="compare-zone"
              value={effectiveZone}
              onChange={(event) => setZoneId(Number(event.target.value))}
            >
              {zoneChoices.map((zone) => (
                <option key={zone.zone_id} value={zone.zone_id}>
                  {zone.name}
                  {currentRun && !controller.room.zones.some((live) => live.id === zone.zone_id)
                    ? " (no longer in the room)"
                    : ""}
                </option>
              ))}
            </select>,
            "compare-zone",
          )}
          {field(
            "Covering",
            <select
              id="compare-period"
              value={period}
              onChange={(event) => setPeriod(event.target.value)}
            >
              <option value="day">Today</option>
              <option value="week">The last 7 days</option>
              <option value="month">This calendar month</option>
              <option value="run" disabled={!currentRun}>
                The whole run so far
              </option>
              <option value="custom">Dates I choose</option>
            </select>,
            "compare-period",
          )}
          {period === "custom" && (
            <>
              {field(
                "From",
                <Input
                  id="compare-from"
                  type="date"
                  value={customStart}
                  onChange={(event) => setCustomStart(event.target.value)}
                />,
                "compare-from",
              )}
              {field(
                "To",
                <Input
                  id="compare-to"
                  type="date"
                  value={customEnd}
                  onChange={(event) => setCustomEnd(event.target.value)}
                />,
                "compare-to",
              )}
            </>
          )}
        </section>
        {metadataError && (
          <div className="callout compare-callout" data-tone="critical" role="alert">
            <p>{metadataError}</p>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setMetadataReload((value) => value + 1)}
            >
              <RefreshCw aria-hidden="true" /> Try again
            </Button>
          </div>
        )}
        {historyError && (
          <p className="callout" data-tone="warning" role="alert">
            {historyError}
          </p>
        )}
        {loaded?.warning && (
          <p className="callout" data-tone="warning" role="status">
            {loaded.warning}
          </p>
        )}
        {loading ? (
          <section className="card">
            <p className="chart-placeholder" role="status">
              <LoaderCircle className="spin" aria-hidden="true" /> Loading recorded history…
            </p>
          </section>
        ) : (
          loaded && (
            <RunCharts
              loaded={loaded}
              targets={reference === "phase" ? targets : { vwc: null, ec: null }}
              dailyTarget={dailyTarget}
              side={
                <div className="compare-targets">
                  <Label htmlFor="compare-reference">Targets drawn</Label>
                  <select
                    id="compare-reference"
                    value={reference}
                    onChange={(event) => setReference(event.target.value)}
                  >
                    <option value="current">Today’s targets</option>
                    <option value="saved" disabled={!currentRun}>
                      The run’s, as noted when it was added
                    </option>
                    <option value="phase">The phase it’s in now</option>
                  </select>
                </div>
              }
            >
              <p className="source">
                Source: Home Assistant’s record of the zone’s probes, to{" "}
                {new Date(loaded.end).toLocaleString([], {
                  timeZone: loaded.timeZone,
                  day: "numeric",
                  month: "long",
                  hour: "numeric",
                  minute: "2-digit",
                })}
                .{controller.demo ? " Demo data." : ""}{" "}
                <button
                  type="button"
                  className="source-link"
                  onClick={() => setRefresh((value) => value + 1)}
                >
                  Refresh history
                </button>
              </p>
              <details className="compare-notes">
                <summary>How to read this</summary>
                <ul>
                  <li>
                    Both runs line up by calendar day from their start dates, midnight to midnight.
                    The previous one stops at the day this one has reached.
                  </li>
                  <li>
                    {reference === "saved" && currentRun
                      ? `The targets are ${currentRun.name}’s, noted on ${fullDate(currentRun.captured_at)} with the lights on from ${format(currentRun.lights.on)} to ${format(currentRun.lights.off)} h.`
                      : reference === "phase"
                        ? `The targets are what the zone is held to in its phase now, ${format(targets.vwc)}% and ${format(targets.ec)} mS/cm.`
                        : `The targets are the ones set now, with the lights on from ${format(lights.on)} to ${format(lights.off)} h.`}{" "}
                    They aren’t a record of what either run was steered by.
                  </li>
                  <li>
                    A line breaks where a probe was unavailable or said nothing for over 30 minutes.
                    Long spans keep every high and low.
                  </li>
                  {[...new Set(warnings)].map((warning) => (
                    <li key={warning}>{warning}</li>
                  ))}
                </ul>
              </details>
            </RunCharts>
          )
        )}
      </div>
      {loaded && !loading && <RunTable loaded={loaded} monthly={monthly} onMonthly={setMonthly} />}
      <section className="sec" aria-labelledby="runs-title">
        <div className="sec-head">
          <h2 id="runs-title">This room’s runs</h2>
          <div className="btn-row">
            <Button variant="outline" size="sm" onClick={exportRuns} disabled={!doc?.runs.length}>
              <Download aria-hidden="true" /> Export
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => fileRef.current?.click()}
              disabled={!doc || !!doc.error || saving}
            >
              <Upload aria-hidden="true" /> Import
            </Button>
            <Button
              size="sm"
              onClick={() => edit({ name: "", start_date: today, end_date: "" })}
              disabled={!doc || !!doc.error || saving}
            >
              <Plus aria-hidden="true" /> Add a run
            </Button>
          </div>
          <p>Name each grow by its dates and it can be held up against the next one.</p>
        </div>
        <input
          ref={fileRef}
          hidden
          type="file"
          accept="application/json,.json"
          aria-label="Import runs"
          onChange={(event) => void importRuns(event.target.files?.[0])}
        />
        {formError && !form && (
          <p role="alert" className="callout" data-tone="critical">
            {formError}
          </p>
        )}
        <div className="card flush">
          {metadataLoading && !doc ? (
            <p className="runs-none" role="status">
              Loading this room’s runs…
            </p>
          ) : !runChoices.length ? (
            <p className="runs-none">
              No runs yet. Add one with the day the grow really started. Dates work without a run
              too.
            </p>
          ) : (
            <ul className="rows run-list">
              {runChoices.map((run) => {
                const day = daysBetween(run.start_date, run.end_date ?? today) + 1;
                return (
                  <li key={run.id}>
                    <div>
                      <h3>
                        {run.name}{" "}
                        <span
                          className={`badge ${run.archived || run.end_date ? "status-neutral" : "status-good"}`}
                        >
                          {run.archived ? "Archived" : run.end_date ? "Ended" : "Ongoing"}
                        </span>
                      </h3>
                      <p>
                        {fullDate(`${run.start_date}T12:00:00`)} to{" "}
                        {run.end_date
                          ? `${fullDate(`${run.end_date}T12:00:00`)}, ${day} days`
                          : day > 0
                            ? `now, day ${day}`
                            : "now"}
                      </p>
                      <details>
                        <summary>What was noted when it was added</summary>
                        <p>
                          {fullDate(run.captured_at)}. {run.reference_source}.
                        </p>
                        {run.zones.map((zone) => (
                          <p key={zone.zone_id}>
                            {zone.name}, {zone.plant_count ?? "unknown"} plants. Moisture{" "}
                            {zone.vwc_sensor || "not mapped"}, EC {zone.ec_sensor || "not mapped"}.
                          </p>
                        ))}
                      </details>
                    </div>
                    <div className="btn-row">
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={saving || !!doc?.error}
                        onClick={() =>
                          edit({
                            id: run.id,
                            name: run.name,
                            start_date: run.start_date,
                            end_date: run.end_date || "",
                          })
                        }
                      >
                        Edit<span className="sr-only"> {run.name}</span>
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={saving || !!doc?.error}
                        onClick={() => void archiveRun(run)}
                      >
                        {run.archived ? "Restore" : "Archive"}
                        <span className="sr-only"> {run.name}</span>
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          {!!doc?.runs.some((run) => run.archived) && (
            <div className="card-foot">
              <label className="show-archived">
                <input
                  type="checkbox"
                  checked={archived}
                  onChange={(event) => {
                    setArchived(event.target.checked);
                    if (!event.target.checked) {
                      if (currentRun?.archived) {
                        setCurrentId("");
                        setPreviousId("");
                      }
                      if (previousRun?.archived) setPreviousId("");
                    }
                  }}
                />
                Show archived runs
              </label>
            </div>
          )}
        </div>
      </section>
      <Dialog open={!!form} onOpenChange={(open) => !open && !saving && setForm(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{form?.id ? "Edit this run" : "Add a run"}</DialogTitle>
            <DialogDescription>
              {form?.id
                ? "Its name and dates change. What was noted when it was added stays."
                : "It notes this room’s probes, plant counts, targets and light hours as they are now. For a grow that’s already over, that’s today’s setup, not what it had then."}
            </DialogDescription>
          </DialogHeader>
          {form && (
            <form
              id="run-form"
              className="run-form"
              onSubmit={(event) => {
                event.preventDefault();
                void save();
              }}
            >
              {field(
                "Name",
                <Input
                  id="run-name"
                  required
                  autoFocus
                  maxLength={80}
                  value={form.name}
                  onChange={(event) => setForm({ ...form, name: event.target.value })}
                />,
                "run-name",
              )}
              {field(
                "Started",
                <Input
                  id="run-start"
                  type="date"
                  required
                  value={form.start_date}
                  onChange={(event) => setForm({ ...form, start_date: event.target.value })}
                />,
                "run-start",
              )}
              {field(
                "Ended (leave empty while it runs)",
                <Input
                  id="run-end"
                  type="date"
                  value={form.end_date}
                  onChange={(event) => setForm({ ...form, end_date: event.target.value })}
                />,
                "run-end",
              )}
            </form>
          )}
          {formError && (
            <p role="alert" className="field-error">
              {formError}
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" disabled={saving} onClick={() => setForm(null)}>
              Cancel
            </Button>
            <Button type="submit" form="run-form" disabled={saving}>
              {saving ? "Saving…" : "Save run"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
