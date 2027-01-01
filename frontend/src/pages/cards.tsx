import { useMemo, useState } from "react";
import { Check, Copy } from "lucide-react";
import { ChoiceRow } from "@/components/setting-row";
import { Button } from "@/components/ui/button";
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
import { dashboardAddress } from "@/lib/ha-shell";
import "./cards.css";

/** Who keeps what a card reads up to date (cardSensors lists the room's own sensors, not the zones'). */
const READS: Record<CardKind, string> = {
  next: "The controller app keeps these up to date.",
  refill: "The controller app keeps these up to date.",
  needs: "The controller app keeps these up to date.",
  glance:
    "The controller app keeps these up to date, all but engine_config, the room’s set-up, which the integration keeps. The card also reads each zone’s own sensors.",
  water:
    "engine_config is the room’s set-up, which the integration keeps. The card also reads each zone’s water and shot count, which the controller app keeps up to date.",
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

/** Settings › Cards: cards for Home Assistant's own dashboards (lib/ha-cards), in PHASE Control's
 * colours, set up here and pasted straight into Home Assistant. */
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
  const yaml = rooms.length ? cardYaml(kind, look, rooms, browserHour12(), dashboardAddress()) : "";
  const about = CARD_KINDS.find((item) => item.id === kind)?.about ?? "";
  const choose = (next: () => void) => {
    setCopied(null);
    next();
  };
  const notes =
    kind === "refill"
      ? controller.rooms.flatMap((room) => {
          const tank = reservoir.get(room.id);
          return !tank?.level
            ? [`${room.name} has no reservoir level set up.`]
            : tank.self
              ? [`${room.name} refills itself.`]
              : [];
        })
      : [];
  return (
    <div className="page cards-page">
      <section className="card flush" aria-label="Which card">
        <ul className="rows setting-rows">
          <ChoiceRow
            id="card-kind"
            name="Card"
            options={CARD_KINDS.map((item) => ({ value: item.id, label: item.label }))}
            value={kind}
            onChoose={(next) => choose(() => setKind(next))}
          >
            <span data-card-about>{about}</span>
          </ChoiceRow>
          <ChoiceRow
            id="card-look"
            name="Its look"
            options={CARD_LOOKS.map((item) => ({ value: item.id, label: item.label }))}
            value={look}
            onChoose={(next) => choose(() => setLook(next))}
          >
            Pick the one that suits the dashboard it’s going on. Home Assistant’s own follows the
            theme by itself.
          </ChoiceRow>
          {controller.rooms.length > 1 && (
            <ChoiceRow
              id="card-rooms"
              name="Rooms"
              options={controller.rooms.map((room) => ({
                value: room.id,
                label: room.name,
                disabled: !offered(room),
              }))}
              value={rooms.map((room) => room.id)}
              onChoose={(id) =>
                choose(() =>
                  setPicked((now) =>
                    now.includes(id) ? now.filter((item) => item !== id) : [...now, id],
                  ),
                )
              }
            >
              One card can hold as many as you like.{notes.length ? ` ${notes.join(" ")}` : ""}
            </ChoiceRow>
          )}
        </ul>
      </section>
      <section className="sec" aria-labelledby="card-code-title">
        <div className="sec-head">
          <h2 id="card-code-title">{yaml ? "Ready to paste" : "Nothing to show yet"}</h2>
          {yaml && (
            <Button
              onClick={async () => setCopied((await copyText(yaml)) ? "yes" : "no")}
              data-copy-card
            >
              {copied === "yes" ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
              {copied === "yes" ? "Copied" : "Copy the card"}
            </Button>
          )}
          <p>
            In Home Assistant, edit a dashboard, add a card, pick Manual and paste it in. Nothing
            needs installing.
          </p>
        </div>
        {copied === "yes" && (
          <p className="sr-only" role="status">
            Copied. Paste it into a Manual card.
          </p>
        )}
        {copied === "no" && (
          <p className="callout" data-tone="warning" role="alert">
            It couldn’t be copied here. Select the text and copy it.
          </p>
        )}
        {yaml ? (
          <div className="card flush">
            <pre
              className="card-yaml"
              tabIndex={0}
              role="region"
              aria-label="The card, to paste into Home Assistant"
            >
              {yaml}
            </pre>
            <details className="card-foot card-sensors">
              <summary>What it reads</summary>
              <ul>
                {cardSensors(kind, rooms).map((id) => (
                  <li key={id}>
                    <code>{id}</code>
                  </li>
                ))}
              </ul>
              <p className="footnote">{READS[kind]}</p>
            </details>
          </div>
        ) : (
          <p className="callout" data-tone="info" data-no-card>
            {kind === "refill" && !controller.rooms.some(offered)
              ? "No room has its reservoir’s level set up yet. Map the level sensor in Rooms & hardware, then set its distances when full and when empty on Feed. This card can then say when it needs refilling."
              : "Pick a room for the card."}
          </p>
        )}
      </section>
    </div>
  );
}
