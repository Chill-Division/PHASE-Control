import { useState } from "react";
import { BellOff, LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { LeakWarning } from "@/lib/feed-status";
import type { Controller } from "@/lib/types";
import { errorText } from "@/lib/utils";
import "./clear-leak-warning.css";

// The controller acts on a press at the room's next pass (_draw_clear), within a minute, and a press it
// first sees more than RELEARN_REQUEST_S (30 minutes) after it was made is noted, not acted on. The
// warning about one shot ends (CS-708 or CS-710), and what the check learned stays, so the next shot is
// judged as before. A leak hold (CS-709) doesn't end with it. The same button is on the warning's
// notification on a phone.

const clock = (iso: string | null | undefined) => {
  const at = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(at)
    ? ` at ${new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`
    : "";
};

/** What a warning means, and what clearing it does. `holds`: the room's leak check holds watering at
 * the second leaky shot in a row. */
function words(warning: LeakWarning, holds: boolean): string {
  if (warning === "dry")
    return "A shot took almost nothing from the reservoir (CS-710), so its water most likely didn’t reach the plants. Check the pump, the valves and the drippers. If the plants got their water, clear the warning, or press Learn again under Leak check below if the room’s drippers or plants have changed. Clearing it keeps what the check has learned.";
  return `A shot took far more from the reservoir than this room’s shots usually do (CS-708). Water may be escaping, from a burst line, a loose fitting or a lateral off its clip. ${
    holds
      ? "If the next shot does the same, watering is held."
      : "Watering carries on, as this room’s leak check only warns."
  } If nothing is leaking, clear the warning. Clearing it keeps what the check has learned, and the next shot is judged as before.`;
}

/** The leak check's Clear warning: asks the controller app (the feed_clear_warning service, which
 * presses the room's Clear Leak Warning button) to end its warning about one shot, keeping what it has
 * learned. Shown while a warning stands and holds nothing, then with the answer, which names the
 * warning, as the box with its words is gone by then. */
export function ClearLeakWarning({
  controller,
  warning,
  holds,
}: {
  controller: Controller;
  /** The warning that stands (the status sensor's leak_warning), or null. */
  warning: LeakWarning | null;
  holds: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function run() {
    setBusy(true);
    setError("");
    try {
      const result = await controller.operator<{ requested?: string | null }>("feed_clear_warning");
      setNotice(
        `Asked${clock(result.requested)} to clear the ${
          warning === "dry" ? "dry-shot warning (CS-710)" : "leak warning (CS-708)"
        }. The controller app clears it at its next pass, within a minute. If it can’t act on it within 30 minutes, the press is ignored.`,
      );
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  if (!warning && !notice) return null;
  return (
    <div className="res-leak-clear" data-leak-warning={warning ?? ""}>
      {warning && !notice && (
        <div className="callout leak-warning" data-tone="warning" role="alert">
          <div>
            <h3>
              {warning === "dry" ? "A shot’s water may not have arrived" : "Water may be escaping"}
            </h3>
            <p>{words(warning, holds)}</p>
          </div>
          <Button variant="outline" size="sm" disabled={busy} onClick={() => void run()}>
            {busy ? (
              <LoaderCircle className="spin" aria-hidden="true" />
            ) : (
              <BellOff aria-hidden="true" />
            )}
            Clear warning
          </Button>
        </div>
      )}
      {notice && (
        <span className="callout" role="status">
          {notice}
        </span>
      )}
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
