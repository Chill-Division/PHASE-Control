import { useState } from "react";
import { LoaderCircle, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { SettingHelp } from "@/components/setting-help";
import { lastResetText, relearnedAt, type AutoSetpointStatus } from "@/lib/auto-setpoints";
import type { SettingDetail } from "@/lib/setting-words";
import type { Controller } from "@/lib/types";
import { errorText } from "@/lib/utils";
import "./relearn-peak.css";

// The controller acts on a press in the zone's Auto setpoints pass (_relearn_if_asked), which runs
// only while the room is on and the zone's probe reads. A press it first sees more than
// RELEARN_REQUEST_S (30 minutes) after it was made is noted, not acted on. The next ramp's Peak target
// and Full saturation at 100% (auto_setpoints.SEEK_PCT), and its stop where the substrate is full, are
// Auto setpoints' writes, which it makes only when on and with no schedule running. A ramp already
// over when it acts is not judged again (auto_setpoints.relearn). Its plateau must hold for two more
// ramp shots (auto_setpoints.SEEK_HOLD_SHOTS), which may run past Maximum P1 shots (SEEK_EXTRA_SHOTS),
// and a relearning ramp that ends short of that and of its target learns nothing. Its ramp shots go in
// at the size set, whatever the root-zone EC reads (ZoneParams.relearning).
/** What Relearn peak does, for its "?" beside the button. */
export const RELEARN_HELP: SettingDetail = {
  what: "Forgets the peak Auto setpoints learned for this zone (how wet its substrate gets before more water just runs off). It waters nothing. Use it after a defoliation, a transplant or a probe moved, or when Auto setpoints has paused because the zone’s ramp keeps ending well under that peak.",
  when: "At the controller app’s next pass, within a minute, while the room is on and the zone’s probe reads. A press it first sees more than 30 minutes later is ignored.",
  affects:
    "The zone’s next ramp sets its new peak. Pressed before or during today’s ramp, that is today’s. Pressed once it is over, it is the next morning’s, because a ramp already over may be from before the change. That ramp’s shots go in at full size, the size they are set to, even where EC shot sizing would halve them, so the peak is found with the shots you set. How much a shot lifts the zone and how fast it dries stay learned.",
  auto: "For that ramp the zone’s Peak target and Full saturation go up to 100%, so the ramp ends where the substrate stops taking water. That is two shots in a row that don’t lift the moisture, then two more that lift it less than half a point, so a probe the water reaches late isn’t taken for a full substrate. For those two the ramp may fire two shots more than Maximum P1 shots. A ramp that runs out of shots first learns no peak, and the next morning’s ramp tries again. Then those targets and the Maintenance trigger follow the new peak. Until then the zone keeps the targets it has. With Auto setpoints off, or a schedule running, the ramp keeps to the Peak target as set, and its peak is used once Auto setpoints acts again.",
};

const clock = (iso: string | null | undefined) => {
  const at = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(at)
    ? ` at ${new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
    : "";
};

/** A zone's Relearn peak: asks the controller app (the relearn_peak service, which presses the
 * zone's Relearn Peak button) to forget the peak Auto setpoints learned for the zone. A confirm first,
 * with the peak it forgets; then the answer, when the controller acts. */
export function RelearnPeak({
  controller,
  zoneId,
  zoneName,
  status,
}: {
  controller: Controller;
  zoneId: number;
  zoneName: string;
  status: AutoSetpointStatus;
}) {
  const [ask, setAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const peak = status.learnedPeak;

  function close() {
    if (busy) return;
    setAsk(false);
    setError("");
  }
  async function run() {
    setBusy(true);
    setError("");
    try {
      const result = await controller.operator<{ requested?: string | null }>("relearn_peak", {
        zone: zoneId,
      });
      setNotice(
        `Asked${clock(result.requested)} to relearn ${zoneName}’s peak. The controller app forgets it at its next pass, within a minute, while the room is on and the zone’s probe reads. If it can’t act on it within 30 minutes, the press is ignored.`,
      );
      setAsk(false);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  // A fragment: in the zone's Auto setpoints line the button sits beside the learned peak, with
  // when it was last pressed after it, and the answer takes a line of its own under it. The press is
  // what the button keeps, acted on or not, so the line says pressed, not reset.
  return (
    <>
      <span className="relearn-peak">
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            setNotice("");
            setError("");
            setAsk(true);
          }}
        >
          <RotateCcw size={14} aria-hidden="true" />
          Relearn peak…
        </Button>
        <SettingHelp label="Relearn peak" param="relearn_peak" detail={RELEARN_HELP} />
      </span>
      <span data-relearn-last>
        Last pressed{" "}
        <b>
          {lastResetText(
            relearnedAt(controller.states, controller.room.room.prefix, zoneId),
            Date.now(),
          )}
        </b>
      </span>
      {notice && (
        <span className="relearn-peak-notice" role="status">
          {notice}
        </span>
      )}
      {ask && (
        <Dialog open onOpenChange={(open) => !open && close()}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Relearn {zoneName}’s peak?</DialogTitle>
              <DialogDescription>
                {peak === null
                  ? `Auto setpoints hasn’t learned a peak for ${zoneName} yet, so its next ramp sets one.`
                  : `Auto setpoints forgets the ${peak.toFixed(1)}% it learned for ${zoneName}, and the zone’s next ramp sets a new one.`}{" "}
                With Auto setpoints on and no schedule running, that ramp’s Peak target and Full
                saturation go up to 100%, so it ends where its substrate stops taking water.
              </DialogDescription>
            </DialogHeader>
            <p>
              Use it after defoliating, transplanting or moving the probe. Nothing is watered, and
              the rest of what it learned stays: how much a shot lifts the zone and how fast it
              dries.
              {status.p1Outcome === "suspect" && " Its pause on automatic targets ends with it."}
            </p>
            {error && (
              <div className="callout" data-tone="critical" role="alert">
                <p>{error}</p>
              </div>
            )}
            <DialogFooter>
              <Button variant="ghost" disabled={busy} onClick={close}>
                Cancel
              </Button>
              <Button disabled={busy} onClick={() => void run()}>
                {busy && <LoaderCircle className="spin" size={16} />} Relearn the peak
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
