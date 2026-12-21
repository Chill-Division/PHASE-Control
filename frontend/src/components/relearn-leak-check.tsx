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
import { number } from "@/components/dashboard";
import { lastResetText } from "@/lib/auto-setpoints";
import { leakRelearnedAt } from "@/lib/feed-status";
import type { Controller } from "@/lib/types";
import { errorText } from "@/lib/utils";
import "./relearn-peak.css";

// The controller acts on a press at the room's next pass (_draw_relearn), within a minute, and a press
// it first sees more than RELEARN_REQUEST_S (30 minutes) after it was made is noted, not acted on. It
// forgets the room's usual (draw_pct_per_l), and the next DRAW_LEARN_SHOTS (3) shots teach it again,
// none judged until then. A leak hold (CS-709) and the warnings (CS-708, CS-710) end with it.

const clock = (iso: string | null | undefined) => {
  const at = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(at)
    ? ` at ${new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
    : "";
};

/** The leak check's Learn again: asks the controller app (the feed_relearn service, which presses the
 * room's Relearn Leak Check button) to forget how far the room's shots usually take the reservoir
 * down, and learn it again from the next three shots. A confirm first, with what it forgets and what
 * ends with it, then the answer. Shown once the check has learned something or holds watering. */
export function RelearnLeakCheck({
  controller,
  usualDraw,
  litresPerPct,
  held,
}: {
  controller: Controller;
  /** What the check learned, points of the level a litre of shots, or null while it learns. */
  usualDraw: number | null;
  litresPerPct: number | null;
  held: boolean;
}) {
  const [ask, setAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const learned =
    usualDraw === null
      ? null
      : litresPerPct
        ? `about ${number(usualDraw * litresPerPct, 2)} L from the reservoir for each litre they give`
        : `its level down about ${number(usualDraw, 2)}% for each litre they give`;

  function close() {
    if (busy) return;
    setAsk(false);
    setError("");
  }
  async function run() {
    setBusy(true);
    setError("");
    try {
      const result = await controller.operator<{ requested?: string | null }>("feed_relearn");
      setNotice(
        `Asked${clock(result.requested)} to learn again what this room’s shots take. The controller app forgets it at its next pass, within a minute. If it can’t act on it within 30 minutes, the press is ignored.`,
      );
      setAsk(false);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  if (learned === null && !held && !notice) return null;
  return (
    <div className="res-leak-relearn" data-leak-relearn>
      {(learned !== null || held) && (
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
            Learn again…
          </Button>
          <span className="muted small" data-leak-relearn-last>
            Last pressed{" "}
            <b>
              {lastResetText(
                leakRelearnedAt(controller.states, controller.room.room.prefix),
                Date.now(),
              )}
            </b>
          </span>
        </span>
      )}
      {notice && (
        <span className="relearn-peak-notice" role="status">
          {notice}
        </span>
      )}
      {ask && (
        <Dialog open onOpenChange={(open) => !open && close()}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Learn again what this room’s shots take?</DialogTitle>
              <DialogDescription>
                {learned === null
                  ? "The leak check learns from the next three shots what this room’s shots take from the reservoir."
                  : `The leak check forgets that this room’s shots take ${learned}, and learns it again from the next three shots.`}{" "}
                It judges none of those three.
                {held && " Watering is no longer held for a leak."}
              </DialogDescription>
            </DialogHeader>
            <p>
              Use it when nothing is leaking but the check keeps saying so, or after shots that gave
              no water, such as when the pump lost its prime. If water is escaping, fix that first.
              Otherwise those three shots teach the check that the leak is normal.
            </p>
            {error && (
              <p className="workspace-message error" role="alert">
                {error}
              </p>
            )}
            <DialogFooter>
              <Button variant="ghost" disabled={busy} onClick={close}>
                Cancel
              </Button>
              <Button disabled={busy} onClick={() => void run()}>
                {busy && <LoaderCircle className="spin" size={16} />} Learn again
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
