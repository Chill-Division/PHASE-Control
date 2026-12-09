import { useEffect, useState } from "react";
import { ageText, ageTone } from "@/lib/controller-health";
import { ModeButton } from "@/components/overview-parts";
import { roomStatus } from "@/lib/model";
import type { Controller } from "@/lib/types";
import "./status-line.css";

/** Every room, on every page: watering, holding and why, or not watering and what to do, with
 * how old the controller's last report is. `problemsOnly`: only a room not watering, not watered as
 * set up, or not reporting (the rooms column and the Overview say the rest); `skip`: a room said
 * elsewhere. */
export function StatusLines({
  controller,
  problemsOnly = false,
  skip = null,
}: {
  controller: Controller;
  problemsOnly?: boolean;
  skip?: string | null;
}) {
  const [, tick] = useState(0);
  useEffect(() => {
    // Ages keep counting between snapshots, and a silent controller sends none.
    const timer = window.setInterval(() => tick((value) => value + 1), 15_000);
    return () => window.clearInterval(timer);
  }, []);
  if (!controller.rooms.length) return null;
  const now = Date.now();
  const shown = controller.rooms
    .filter((room) => room.id !== skip)
    .map((room) => ({ room, status: roomStatus(controller.states, room, now) }))
    .filter(({ status }) => !problemsOnly || ["warning", "stopped", "stale"].includes(status.tone));
  if (!shown.length) return null;
  return (
    <section className="status-lines" aria-label="Irrigation status by room">
      {shown.map(({ room, status }) => {
        const age = status.reportedAt === null ? null : now - status.reportedAt;
        return (
          <p key={room.id} className="status-line" data-tone={status.tone} data-room={room.id}>
            <strong className="status-line-room">
              <span className="status-line-dot" aria-hidden="true" />
              {room.name}
            </strong>
            <span className="status-line-text">
              <b data-age={status.tone === "stale" ? ageTone(age) : undefined}>{status.text}</b>
              {/* A watering or holding line's detail is the controller's own fragment. The rest
                  are sentences. */}
              {status.tone === "watering" || status.tone === "holding" ? " · " : ". "}
              {status.detail}
              {status.action && (
                <>
                  {" "}
                  {status.action.mode && room.id === controller.roomId ? (
                    <ModeButton controller={controller} mode={status.action.mode} compact />
                  ) : (
                    /* Opens the page for THIS line's room, which need not be the selected one:
                     * a write reaches only the selected room, so Watching only elsewhere opens it. */
                    <a
                      className="status-line-action"
                      href={`#/${status.action.route}`}
                      onClick={() => controller.changeRoom(room.id)}
                    >
                      {status.action.mode ? `Open ${room.name}` : status.action.label}
                    </a>
                  )}
                </>
              )}
            </span>
            {status.tone !== "stale" && (
              <span className="status-line-age" data-age={ageTone(age)}>
                {age === null ? "No controller data" : `Data ${ageText(age)} old`}
              </span>
            )}
          </p>
        );
      })}
    </section>
  );
}
