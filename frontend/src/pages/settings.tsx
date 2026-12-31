import { useState } from "react";
import { Check, LoaderCircle } from "lucide-react";
import { PhoneNotifications } from "@/components/phone-notifications";
import { RoomOrder } from "@/components/room-order";
import { ChoiceRow, SettingRow, SwitchRow, useRoomSwitch } from "@/components/setting-row";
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
import { defaultRoomChoice, setDefaultRoomChoice } from "@/lib/default-room";
import { canRefill } from "@/lib/feed";
import type { ThemePreference, ThemeSource } from "@/lib/ha-theme";
import { descriptor } from "@/lib/model";
import { openToZones, setOpenToZones } from "@/lib/open-to-zones";
import type { Controller } from "@/lib/types";
import { errorText } from "@/lib/utils";
import { useWaterView, type WaterView } from "@/lib/water-view";
import "./settings.css";

const NEEDS_UPDATE = "This needs the updated PHASE Control integration.";

/** Settings › General, grouped by who each one changes things for: this device, everyone in the room,
 * or every room. Each is kept as soon as it is pressed. */
export function Settings({
  controller,
  theme,
  setTheme,
  themeSource,
  embedded,
}: {
  controller: Controller;
  theme: ThemePreference;
  setTheme: (value: ThemePreference) => void;
  themeSource: ThemeSource;
  /** Inside Home Assistant, which is the connection: no form to connect with a token. */
  embedded: boolean;
}) {
  const connection = !embedded && <Connection controller={controller} />;
  // Nothing else here can be changed until it is connected.
  const offline = !["live", "demo"].includes(controller.connection);
  return (
    <div className="page settings-page">
      {offline && connection}
      <ThisDevice
        controller={controller}
        theme={theme}
        setTheme={setTheme}
        themeSource={themeSource}
      />
      {controller.roomId && <ThisRoom key={controller.roomId} controller={controller} />}
      {controller.rooms.length > 0 && (
        <section className="sec" aria-labelledby="settings-every-room">
          <div className="sec-head">
            <h2 id="settings-every-room">For every room</h2>
            <p>Changing these needs a Home Assistant administrator.</p>
          </div>
          <div className="card flush">
            <ul className="rows setting-rows">
              {controller.rooms.length > 1 && <RoomOrder controller={controller} />}
              <PhoneNotifications controller={controller} />
            </ul>
          </div>
        </section>
      )}
      {!offline && connection}
      {controller.demo && <DemoSession />}
    </div>
  );
}

function ThisDevice({
  controller,
  theme,
  setTheme,
  themeSource,
}: {
  controller: Controller;
  theme: ThemePreference;
  setTheme: (value: ThemePreference) => void;
  themeSource: ThemeSource;
}) {
  const [openOn, setOpenOn] = useState(defaultRoomChoice);
  const [zones, setZones] = useState(openToZones);
  return (
    <section className="sec" aria-labelledby="settings-device">
      <div className="sec-head">
        <h2 id="settings-device">On this device</h2>
        <p>Nobody else’s screen changes.</p>
      </div>
      <div className="card flush">
        <ul className="rows setting-rows">
          <ChoiceRow
            id="theme"
            name="Theme"
            options={
              [
                { value: "light", label: "Light" },
                { value: "dark", label: "Dark" },
                { value: "auto", label: "Home Assistant" },
              ] as const
            }
            value={theme}
            onChoose={setTheme}
          >
            {theme === "auto" && themeSource !== "home-assistant"
              ? "Following this device, light or dark, until it’s opened in Home Assistant."
              : "Home Assistant follows whichever it’s set to, light or dark."}
          </ChoiceRow>
          {controller.rooms.length > 1 && (
            <SettingRow
              id="open-on"
              name="Open on"
              label="default-room"
              control={
                <select
                  id="default-room"
                  value={openOn}
                  onChange={(event) => {
                    setOpenOn(event.target.value);
                    setDefaultRoomChoice(event.target.value);
                  }}
                >
                  <option value="">The first room, {controller.rooms[0].name}</option>
                  <option value="last">The room I looked at last</option>
                  {controller.rooms.map((room) => (
                    <option key={room.id} value={room.id}>
                      {room.name}
                    </option>
                  ))}
                </select>
              }
            >
              The room you see first. A link to a room still opens that room.
            </SettingRow>
          )}
          <SwitchRow
            id="open-to-zones"
            name="Open to zones"
            on={zones}
            onChange={(on) => {
              setZones(on);
              setOpenToZones(on);
            }}
          >
            The Overview puts your zones first, with what the room’s doing in a slim band above
            them. If something needs you, that still comes before the zones.
          </SwitchRow>
        </ul>
      </div>
    </section>
  );
}

function ThisRoom({ controller }: { controller: Controller }) {
  const { room, notifyVitals, notifyPredictions, refillOneAtATime } = controller.room;
  const water = useWaterView();
  const [waterBusy, setWaterBusy] = useState(false);
  const [waterError, setWaterError] = useState("");
  const vitals = useRoomSwitch(controller, notifyVitals);
  const predictions = useRoomSwitch(controller, notifyPredictions);
  const alone = useRoomSwitch(controller, refillOneAtATime);
  const connected = ["live", "demo"].includes(controller.connection);
  // Each room that can refill says whether it fills alone or alongside the others.
  const refills =
    controller.rooms.length > 1 && canRefill(descriptor(controller.states, room)?.attributes ?? {});
  async function chooseWater(view: WaterView) {
    if (view === water.view) return;
    setWaterBusy(true);
    setWaterError("");
    try {
      await water.setView(view);
    } catch (error) {
      setWaterError(errorText(error));
    } finally {
      setWaterBusy(false);
    }
  }
  return (
    <section className="sec" aria-labelledby="settings-room">
      <div className="sec-head">
        <h2 id="settings-room">For everyone in {room.name}</h2>
        <p>Kept in Home Assistant, so every device sees the same.</p>
      </div>
      <div className="card flush">
        <ul className="rows setting-rows">
          <ChoiceRow
            id="water-view"
            name="Water today, shown as"
            options={
              [
                { value: "zone", label: "Zone total" },
                { value: "plant", label: "Per plant" },
              ] as const
            }
            value={water.view}
            disabled={!water.available || waterBusy || !connected}
            error={waterError}
            onChoose={(view) => void chooseWater(view)}
            tip={
              <p>
                Per plant is each zone’s water today, and its daily limit, divided by its plant
                count from Rooms & hardware, as if every plant got the same. The vitals follow it.
                Water over the grow stays in litres a zone.
              </p>
            }
          >
            {water.available
              ? "Per plant shares a zone’s water evenly across its plants."
              : NEEDS_UPDATE}
          </ChoiceRow>
          <SwitchRow
            id="vitals"
            name="Vitals notification"
            on={notifyVitals.enabled === true}
            disabled={vitals.disabled}
            error={vitals.error}
            onChange={(on) => void vitals.set(on)}
            tip={
              <>
                <p>
                  Every 30 minutes, unless the controller app’s options say otherwise.
                  {controller.rooms.length > 1
                    ? ` Off leaves ${room.name} out of it. With every room off there is none, in Home Assistant or on a phone.`
                    : " Off, there is none, in Home Assistant or on a phone."}
                </p>
                <p>Cards can put a room’s readings on a Home Assistant dashboard instead.</p>
              </>
            }
          >
            {notifyVitals.entityId
              ? "Each zone’s phase, moisture, EC and water, every 30 minutes. Alerts still come when something needs you."
              : `${NEEDS_UPDATE} Until then the controller sends it.`}
          </SwitchRow>
          <SwitchRow
            id="predictions"
            name="Say what’s next"
            on={notifyPredictions.enabled === true}
            disabled={predictions.disabled}
            error={predictions.error}
            onChange={(on) => void predictions.set(on)}
          >
            {!notifyPredictions.entityId
              ? `${NEEDS_UPDATE} Until then the controller says it.`
              : notifyVitals.enabled === false
                ? "Adds what the controller will do next in each zone to the vitals, for when they’re on again."
                : "Adds what the controller will do next in each zone to the vitals."}
          </SwitchRow>
          {refills && (
            <ChoiceRow
              id="refills"
              name="Refills"
              options={[
                { value: true, label: "One at a time" },
                { value: false, label: "Alongside other rooms" },
              ]}
              value={refillOneAtATime.enabled}
              disabled={alone.disabled}
              error={alone.error}
              onChoose={(one) => void alone.set(one)}
              tip={
                <p>
                  One at a time, {room.name}’s reservoir never takes fresh water while another
                  room’s does, and a refill due waits for the other’s fill to end. Alongside, it
                  fills at the same time as other rooms set the same way.
                </p>
              }
            >
              {refillOneAtATime.entityId
                ? "Pick one at a time if your rooms share a water supply. Two fills at once each get less water than their doses are mixed for."
                : `${NEEDS_UPDATE} Until then the controller refills one reservoir at a time.`}
            </ChoiceRow>
          )}
        </ul>
      </div>
    </section>
  );
}

const CONNECTION: Record<Controller["connection"], string> = {
  live: "Connected to Home Assistant",
  demo: "Showing the demo",
  connecting: "Connecting to Home Assistant",
  offline: "Not connected to Home Assistant",
};

/** Opened on its own rather than inside Home Assistant: the address and token it connects with. */
function Connection({ controller }: { controller: Controller }) {
  const [base, setBase] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [connected, setConnected] = useState(false);
  async function connect(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setConnected(false);
    try {
      await controller.connect(base.trim(), token.trim());
      setToken("");
      setConnected(true);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section
      className="sec"
      aria-labelledby="settings-connection"
      data-connection={controller.connection}
    >
      <div className="sec-head">
        <h2 id="settings-connection">{CONNECTION[controller.connection]}</h2>
        <p>
          Opened from Home Assistant’s sidebar, it needs none of this. On its own, it uses your Home
          Assistant session or a long-lived access token.
        </p>
      </div>
      <form onSubmit={connect} className="card connection-form">
        <div className="field">
          <Label htmlFor="ha-url">Home Assistant URL</Label>
          <Input
            id="ha-url"
            type="url"
            placeholder="http://homeassistant.local:8123"
            value={base}
            onChange={(event) => setBase(event.target.value)}
          />
          <small>Leave it blank to use this address and the session you’re signed in with.</small>
        </div>
        <div className="field">
          <Label htmlFor="ha-token">Long-lived access token</Label>
          <Input
            id="ha-token"
            type="password"
            autoComplete="off"
            placeholder="Paste it for this tab"
            value={token}
            onChange={(event) => setToken(event.target.value)}
          />
          <small>Kept for this tab only, and never in an address.</small>
        </div>
        <div className="connection-end">
          <Button type="submit" variant="outline" disabled={busy || controller.demo}>
            {busy && <LoaderCircle className="spin" aria-hidden="true" />}
            {busy ? "Connecting…" : "Connect"}
          </Button>
          {controller.connection === "live" && (
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                controller.disconnect();
                setConnected(false);
              }}
            >
              Disconnect this tab
            </Button>
          )}
          {controller.demo && (
            <p className="source">
              This tab only shows the demo. Take “demo” out of its address to connect.
            </p>
          )}
          {(error || controller.error) && (
            <p className="field-error" role="alert">
              {error || controller.error}
            </p>
          )}
          {connected && controller.connection === "live" && (
            <p className="success-text" role="status">
              <Check size={16} aria-hidden="true" />
              Connected.
            </p>
          )}
        </div>
      </form>
    </section>
  );
}

function DemoSession() {
  const [ask, setAsk] = useState(false);
  return (
    <section className="sec" aria-labelledby="settings-demo">
      <div className="sec-head">
        <h2 id="settings-demo">This demo</h2>
      </div>
      <div className="card flush">
        <ul className="rows setting-rows">
          <SettingRow
            id="demo-session"
            name="Start again"
            control={
              <Button variant="outline" size="sm" onClick={() => setAsk(true)}>
                Reset demo session…
              </Button>
            }
          >
            Puts the sample rooms, readings and runs back as they were. Saved strategies stay in
            this browser.
          </SettingRow>
        </ul>
      </div>
      <Dialog open={ask} onOpenChange={setAsk}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Reset the demo?</DialogTitle>
            <DialogDescription>
              The example rooms, readings, runs and schedules go back to how they started, and what
              you’ve changed here is lost. Your strategy libraries and any live connection are kept.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAsk(false)}>
              Keep exploring
            </Button>
            <Button onClick={() => window.location.reload()}>Reset demo session</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
