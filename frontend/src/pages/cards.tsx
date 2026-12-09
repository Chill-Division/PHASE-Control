import { useMemo, useState } from "react";
import {
  AlertCircle,
  CalendarClock,
  Check,
  Copy,
  Droplet,
  Droplets,
  LayoutGrid,
  Monitor,
  Moon,
  Sun,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Heading } from "@/components/dashboard";
import type { Controller, Room } from "@/lib/types";
import { tankTelemetry } from "@/lib/tank-telemetry";
import {
  CARD_KINDS,
  CARD_LOOKS,
  browserHour12,
  cardSensors,
  cardYaml,
  type CardKind,
  type CardLook,
} from "@/lib/ha-cards";
import "./cards.css";

const KIND_ICONS: Record<CardKind, LucideIcon> = {
  next: CalendarClock,
  refill: Droplets,
  glance: LayoutGrid,
  needs: AlertCircle,
  water: Droplet,
};
const LOOK_ICONS: Record<CardLook, LucideIcon> = { plain: Monitor, dark: Moon, light: Sun };
/** Who keeps what a card reads up to date (cardSensors lists the room's own sensors, not the zones'). */
const READS: Record<CardKind, string> = {
  next: "The controller app keeps these up to date.",
  refill: "The controller app keeps these up to date.",
  needs: "The controller app keeps these up to date.",
  glance:
    "The controller app keeps these up to date, all but engine_config, the room's setup, which the integration keeps. The card also reads each zone's own sensors.",
  water:
    "engine_config is the room's setup, which the integration keeps. The card also reads each zone's water and shot count, which the controller app keeps up to date.",
};

/** Copy `text`: the clipboard API where the page may use it, the older way on a plain http:// page
 * (Home Assistant on a local address), which has none. False when neither works. */
async function copyText(text: string): Promise<boolean> {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // carry on the older way
    }
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.select();
  try {
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    area.remove();
  }
}

/** Settings → Cards: cards for Home Assistant's own dashboards (lib/ha-cards), like PISTIL's, in
 * PHASE Control's colours, set up here and pasted straight into Home Assistant. */
export function Cards({ controller, dark }: { controller: Controller; dark: boolean }) {
  const [kind, setKind] = useState<CardKind>("next");
  // Until one is picked, the PHASE look for the theme this dashboard is shown in, which Home
  // Assistant's theme can still be settling as the page opens.
  const [pickedLook, setLook] = useState<CardLook | null>(null);
  const look = pickedLook ?? (dark ? "dark" : "light");
  const [picked, setPicked] = useState<string[]>(() => controller.rooms.map((room) => room.id));
  const [copied, setCopied] = useState<"yes" | "no" | null>(null);
  // A reservoir's refill can be estimated only from a level that is set up (Feed → Reservoir).
  const reservoir = useMemo(() => {
    const found = new Map<string, { level: boolean; self: boolean }>();
    for (const room of controller.rooms) {
      const source = tankTelemetry(controller.states, room).source;
      found.set(room.id, { level: source !== null, self: source?.selfRefilling ?? false });
    }
    return found;
  }, [controller.rooms, controller.states]);
  const offered = (room: Room) => kind !== "refill" || !!reservoir.get(room.id)?.level;
  const rooms = controller.rooms.filter((room) => picked.includes(room.id) && offered(room));
  const yaml = rooms.length ? cardYaml(kind, look, rooms, browserHour12()) : "";
  const about = CARD_KINDS.find((item) => item.id === kind)?.about ?? "";
  const choose = (next: () => void) => {
    setCopied(null);
    next();
  };
  return (
    <>
      <Heading title="Cards" />
      <div className="settings-stack">
        <section className="panel settings-section">
          <div className="settings-label">
            <h2>Cards for Home Assistant</h2>
            <p>
              Put PHASE Control on any Home Assistant dashboard. Pick a card, its look and its
              rooms, then copy it. In Home Assistant, edit a dashboard, add a card, pick Manual and
              paste it in. Nothing needs installing.
            </p>
          </div>
          <div className="appearance-options ha-cards">
            <div>
              <h3 id="card-kind-label">Card</h3>
              <div
                className="theme-options card-choices"
                role="group"
                aria-labelledby="card-kind-label"
              >
                {CARD_KINDS.map((option) => {
                  const Icon = KIND_ICONS[option.id];
                  return (
                    <button
                      key={option.id}
                      className={kind === option.id ? "chosen" : ""}
                      aria-pressed={kind === option.id}
                      onClick={() => choose(() => setKind(option.id))}
                    >
                      <Icon size={20} aria-hidden="true" />
                      <span>{option.label}</span>
                      {kind === option.id && <Check size={16} aria-hidden="true" />}
                    </button>
                  );
                })}
              </div>
              <p className="small muted mt-3" data-card-about>
                {about}
              </p>
            </div>
            <div>
              <h3 id="card-look-label">Its look</h3>
              <div
                className="theme-options card-choices"
                role="group"
                aria-labelledby="card-look-label"
              >
                {CARD_LOOKS.map((option) => {
                  const Icon = LOOK_ICONS[option.id];
                  return (
                    <button
                      key={option.id}
                      className={look === option.id ? "chosen" : ""}
                      aria-pressed={look === option.id}
                      onClick={() => choose(() => setLook(option.id))}
                    >
                      <Icon size={20} aria-hidden="true" />
                      <span>{option.label}</span>
                      {look === option.id && <Check size={16} aria-hidden="true" />}
                    </button>
                  );
                })}
              </div>
              <p className="small muted mt-3">
                A card can't tell which theme it's shown in, so PHASE Control's colours come in one
                for a dark dashboard and one for a light one. Home Assistant's own look follows the
                theme.
              </p>
            </div>
            {controller.rooms.length > 1 && (
              <fieldset className="card-rooms">
                <legend>
                  <h3>Rooms</h3>
                </legend>
                {controller.rooms.map((room) => {
                  const tank = reservoir.get(room.id);
                  const note =
                    kind !== "refill"
                      ? ""
                      : !tank?.level
                        ? "No reservoir level set up"
                        : tank.self
                          ? "Refills itself"
                          : "";
                  return (
                    <label key={room.id} className="card-room" data-disabled={!offered(room)}>
                      <input
                        type="checkbox"
                        checked={picked.includes(room.id) && offered(room)}
                        disabled={!offered(room)}
                        onChange={(event) =>
                          choose(() =>
                            setPicked((now) =>
                              event.target.checked
                                ? [...now, room.id]
                                : now.filter((id) => id !== room.id),
                            ),
                          )
                        }
                      />
                      <span>{room.name}</span>
                      {note && <small className="muted">{note}</small>}
                    </label>
                  );
                })}
              </fieldset>
            )}
            {yaml ? (
              <div className="card-code">
                <pre tabIndex={0} role="region" aria-label="The card, to paste into Home Assistant">
                  {yaml}
                </pre>
                <div className="form-actions">
                  <Button
                    onClick={async () => setCopied((await copyText(yaml)) ? "yes" : "no")}
                    data-copy-card
                  >
                    <Copy size={16} aria-hidden="true" />
                    Copy
                  </Button>
                  {copied === "yes" && (
                    <p className="success-text" role="status">
                      <Check size={16} aria-hidden="true" />
                      Copied. Paste it into a Manual card.
                    </p>
                  )}
                  {copied === "no" && (
                    <p className="small error-text" role="alert">
                      It couldn't be copied here. Select the text and copy it.
                    </p>
                  )}
                </div>
                <details className="card-sensors">
                  <summary>What it reads</summary>
                  <ul>
                    {cardSensors(kind, rooms).map((id) => (
                      <li key={id}>
                        <code>{id}</code>
                      </li>
                    ))}
                  </ul>
                  <p className="small muted">{READS[kind]}</p>
                </details>
              </div>
            ) : (
              <p className="notice-inline" data-no-card>
                {kind === "refill" && !controller.rooms.some(offered)
                  ? "No room has its reservoir's level set up yet. Map the level sensor in Settings → Rooms & hardware, then set its distances when full and when empty on Feed → Reservoir. This card can then say when it needs refilling."
                  : "Pick a room for the card."}
              </p>
            )}
          </div>
        </section>
      </div>
    </>
  );
}
