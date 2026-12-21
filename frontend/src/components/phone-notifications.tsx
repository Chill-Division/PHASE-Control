import { useState, type ReactNode } from "react";
import {
  Bell,
  BellOff,
  BellRing,
  Check,
  LoaderCircle,
  Send,
  Smartphone,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  PHONE_LEVELS,
  osLabel,
  phoneNotifications,
  phoneRows,
  phonesNote,
  testLines,
  testPhones,
  type PhoneChanges,
  type PhoneLevel,
} from "@/lib/phone-notifications";
import type { Controller } from "@/lib/types";
import { errorText } from "@/lib/utils";
import "./phone-notifications.css";

const LEVEL_ICONS: Record<PhoneLevel, LucideIcon> = {
  urgent: BellRing,
  everything: Bell,
  off: BellOff,
};

/** Settings › Phone notifications. For the whole installation, which phones get PHASE Control's
 * notifications, and which ones they get. Every room's descriptor publishes the settings, and a
 * change goes to the integration (phone_notifications_save), as the room order does. Every alert
 * used to reach the one phone in the controller app's options, most of them every 30 minutes while
 * their cause lasted. In one room a probe stuck at 100% raised 71 in three days, and none needed
 * anyone right then. */
export function PhoneNotifications({ controller }: { controller: Controller }) {
  const published = phoneNotifications(controller.states, controller.room.room.prefix);
  // What a save under way asks for, shown until it is answered.
  const [saving, setSaving] = useState<PhoneChanges | null>(null);
  const [error, setError] = useState<{ field: keyof PhoneChanges; text: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const [tested, setTested] = useState<{ sent: boolean; text: string }[] | null>(null);
  const [testError, setTestError] = useState("");
  const label = (
    <div className="settings-label">
      <h2 id="phone-notifications-title">Phone notifications</h2>
      <p>
        For the whole installation, every room. Home Assistant still shows every notification,
        whatever is set here.
        {published && " Changing these, or sending a test, needs a Home Assistant administrator."}
      </p>
    </div>
  );
  // With no room yet there is no descriptor to read, and nothing to say about the integration.
  if (!published && !controller.rooms.length) return null;
  if (!published)
    return (
      <section
        className="panel settings-section phone-notifications"
        aria-labelledby="phone-notifications-title"
      >
        {label}
        <p className="small muted">
          Choosing phones here needs the updated PHASE Control integration. Until then,
          notifications go to the Notification service in the controller app&rsquo;s options, if it
          names one, as before.
        </p>
      </section>
    );
  const shown = { ...published, ...saving };
  const able = ["live", "demo"].includes(controller.connection) && saving === null && !testing;
  const rows = phoneRows(shown);
  const reach = testPhones(shown);
  async function save(field: keyof PhoneChanges, changes: PhoneChanges) {
    setSaving(changes);
    setError(null);
    setTested(null);
    setTestError("");
    try {
      await controller.operator("phone_notifications_save", changes);
    } catch (failure) {
      setError({ field, text: errorText(failure) });
    } finally {
      setSaving(null);
    }
  }
  async function sendTest() {
    setTesting(true);
    setTested(null);
    setTestError("");
    setError(null);
    try {
      setTested(testLines(await controller.operator("phone_test"), published));
    } catch (failure) {
      setTestError(errorText(failure));
    } finally {
      setTesting(false);
    }
  }
  const refused = (field: keyof PhoneChanges) =>
    error?.field === field && (
      <p className="small error-text" role="alert">
        {error.text}
      </p>
    );
  return (
    <section
      className="panel settings-section phone-notifications"
      aria-labelledby="phone-notifications-title"
    >
      {label}
      <div className="appearance-options">
        <div>
          <h3 id="phones-label">Phones</h3>
          {rows.length > 0 && (
            <div
              className="theme-options water-view-options phone-options"
              role="group"
              aria-labelledby="phones-label"
            >
              {rows.map((row) => {
                const line = row.known ? osLabel(row.os) : "Not among Home Assistant's phones";
                return (
                  <button
                    key={row.service}
                    type="button"
                    className={row.chosen ? "chosen" : ""}
                    aria-pressed={row.chosen}
                    disabled={!able}
                    onClick={() =>
                      void save("phones", {
                        phones: row.chosen
                          ? shown.phones.filter((phone) => phone !== row.service)
                          : [...shown.phones, row.service],
                      })
                    }
                  >
                    <Smartphone size={20} aria-hidden="true" />
                    <span className="phone-option-text">
                      <span>{row.name}</span>
                      {line && <small>{line}</small>}
                    </span>
                    {row.chosen && <Check size={16} aria-hidden="true" />}
                  </button>
                );
              })}
            </div>
          )}
          {refused("phones")}
          <p className="small muted mt-3" data-phones-note>
            {phonesNote(shown)}
          </p>
        </div>
        <div>
          <h3 id="phone-level-label">What goes to the phones</h3>
          <div className="phone-levels" role="group" aria-labelledby="phone-level-label">
            {PHONE_LEVELS.map((level) => {
              const Icon = LEVEL_ICONS[level.value];
              const chosen = shown.level === level.value;
              return (
                <button
                  key={level.value}
                  type="button"
                  className={chosen ? "chosen" : ""}
                  aria-pressed={chosen}
                  aria-label={level.label}
                  aria-describedby={`phone-level-${level.value}`}
                  disabled={!able}
                  onClick={() => {
                    if (!chosen) void save("level", { level: level.value });
                  }}
                >
                  <Icon size={20} aria-hidden="true" />
                  <span className="phone-level-text">
                    <strong>{level.label}</strong>
                    <span id={`phone-level-${level.value}`}>{level.line}</span>
                  </span>
                  {chosen && <Check size={16} aria-hidden="true" />}
                </button>
              );
            })}
          </div>
          {refused("level")}
          <p className="small muted mt-3">
            Each problem reaches a phone once, and an urgent one again every hour while it lasts.
            A leak check warning comes again only if another shot does the same, and has a Clear
            warning button. The phone&rsquo;s copy goes when the problem does. Help → Error codes
            marks the urgent ones.
          </p>
        </div>
        <div className="phone-switches">
          <PhoneSwitch
            id="phone-critical"
            label="Ring through silent mode"
            on={shown.critical}
            disabled={!able}
            onChange={(on) => void save("critical", { critical: on })}
            refused={refused("critical")}
          >
            For urgent notifications. An iPhone needs Critical Alerts allowed for the Home Assistant
            app. On Android it rings even on silent, and getting through Do Not Disturb takes
            letting the Home Assistant app&rsquo;s alarm notifications override it in the
            phone&rsquo;s settings.
          </PhoneSwitch>
          <PhoneSwitch
            id="phone-vitals"
            label="Send the vitals summary to the phone"
            on={shown.vitals}
            disabled={!able}
            onChange={(on) => void save("vitals", { vitals: on })}
            refused={refused("vitals")}
          >
            On Urgent only and on Everything, the vitals summary goes to the phones as well as to
            Home Assistant. Which rooms it covers is set for each room under Notifications.
          </PhoneSwitch>
          <PhoneSwitch
            id="phone-vitals-sticky"
            label="Keep the vitals on the phone"
            on={shown.vitals_sticky}
            disabled={!able}
            onChange={(on) => void save("vitals_sticky", { vitals_sticky: on })}
            refused={refused("vitals_sticky")}
          >
            Android only, with the vitals summary sent to the phone. It can&rsquo;t be swiped away,
            and each new summary updates it in place.
          </PhoneSwitch>
        </div>
        <div className="phone-test">
          <Button
            type="button"
            variant="outline"
            disabled={!able || !reach.length}
            onClick={() => void sendTest()}
          >
            {testing ? (
              <LoaderCircle size={16} className="spin" aria-hidden="true" />
            ) : (
              <Send size={16} aria-hidden="true" />
            )}
            {testing ? "Sending…" : "Send a test"}
          </Button>
          <p className="small muted">
            {reach.length
              ? "Sends “PHASE Control test” to each phone as an urgent notification, whatever the level, and rings through silent mode when that is on. It shows the phone gets notifications, and how they sound."
              : "Choose a phone above to send one."}
          </p>
          {tested?.map((line) =>
            line.sent ? (
              <p key={line.text} className="success-text" role="status">
                <Check size={16} aria-hidden="true" />
                {line.text}
              </p>
            ) : (
              <p key={line.text} className="small error-text" role="alert">
                {line.text}
              </p>
            ),
          )}
          {testError && (
            <p className="small error-text" role="alert">
              {testError}
            </p>
          )}
        </div>
      </div>
    </section>
  );
}

/** One on/off setting on a row, with its name and what it does, then Home Assistant's switch. */
function PhoneSwitch({
  id,
  label,
  on,
  disabled,
  onChange,
  refused,
  children,
}: {
  id: string;
  label: string;
  on: boolean;
  disabled: boolean;
  onChange: (on: boolean) => void;
  refused: ReactNode;
  children: ReactNode;
}) {
  return (
    <div>
      <div className="phone-switch">
        <div>
          <h3 id={`${id}-label`}>{label}</h3>
          <p className="small muted" id={`${id}-line`}>
            {children}
          </p>
        </div>
        <button
          type="button"
          role="switch"
          className="switch"
          aria-checked={on}
          aria-labelledby={`${id}-label`}
          aria-describedby={`${id}-line`}
          disabled={disabled}
          onClick={() => onChange(!on)}
        >
          <span className="switch-thumb" aria-hidden="true" />
        </button>
      </div>
      {refused}
    </div>
  );
}
