import { useState } from "react";
import { Check, LoaderCircle, Send } from "lucide-react";
import { ChoiceRow, SettingRow, SwitchRow } from "@/components/setting-row";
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
} from "@/lib/phone-notifications";
import type { Controller } from "@/lib/types";
import { errorText } from "@/lib/utils";

/** Settings › For every room: which phones get PHASE Control's notifications, and which ones they get.
 * Every room's descriptor publishes the settings, and a change goes to the integration
 * (phone_notifications_save), as the room order does. */
export function PhoneNotifications({ controller }: { controller: Controller }) {
  const published = phoneNotifications(controller.states, controller.room.room.prefix);
  // What a save under way asks for, shown until it is answered.
  const [saving, setSaving] = useState<PhoneChanges | null>(null);
  const [error, setError] = useState<{ field: keyof PhoneChanges; text: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const [tested, setTested] = useState<{ sent: boolean; text: string }[] | null>(null);
  const [testError, setTestError] = useState("");
  if (!published)
    return (
      <SettingRow id="phones" name="Phones" control={null}>
        Choosing phones here needs the updated PHASE Control integration. Until then, notifications
        go to the Notification service in the controller app’s options, if it names one.
      </SettingRow>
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
      setTested(testLines(await controller.operator("phone_test"), published!));
    } catch (failure) {
      setTestError(errorText(failure));
    } finally {
      setTesting(false);
    }
  }
  const refused = (field: keyof PhoneChanges) => (error?.field === field ? error.text : undefined);
  const level = PHONE_LEVELS.find((item) => item.value === shown.level)!;
  return (
    <>
      {rows.length > 0 ? (
        <ChoiceRow
          id="phones"
          name="Phones"
          options={rows.map((row) => ({
            value: row.service,
            label: row.name,
            title: row.known ? osLabel(row.os) : "Not among Home Assistant’s phones",
          }))}
          value={shown.phones}
          disabled={!able}
          error={refused("phones")}
          onChoose={(service) =>
            void save("phones", {
              phones: shown.phones.includes(service)
                ? shown.phones.filter((phone) => phone !== service)
                : [...shown.phones, service],
            })
          }
        >
          <span data-phones-note>{phonesNote(shown)}</span>
        </ChoiceRow>
      ) : (
        <SettingRow id="phones" name="Phones" control={null} error={refused("phones")}>
          <span data-phones-note>{phonesNote(shown)}</span>
        </SettingRow>
      )}
      <ChoiceRow
        id="phone-level"
        name="What goes to them"
        options={PHONE_LEVELS}
        value={shown.level}
        disabled={!able}
        error={refused("level")}
        onChoose={(value) => {
          if (value !== shown.level) void save("level", { level: value });
        }}
        tip={
          <>
            <p>
              Each problem reaches a phone once, and an urgent one again every hour while it lasts.
              A leak check warning comes again only if another shot does the same, and has a Clear
              warning button. The phone’s copy goes when the problem does.
            </p>
            <p>Help, Error codes marks the urgent ones.</p>
          </>
        }
      >
        {level.line} Home Assistant still shows every notification.
      </ChoiceRow>
      <SwitchRow
        id="phone-critical"
        name="Ring through silent mode"
        on={shown.critical}
        disabled={!able}
        error={refused("critical")}
        onChange={(on) => void save("critical", { critical: on })}
        tip={
          <p>
            On Android it rings even on silent. Getting through Do Not Disturb takes letting the
            Home Assistant app’s alarm notifications override it in the phone’s settings.
          </p>
        }
      >
        Urgent ones only. An iPhone needs Critical Alerts allowed for the Home Assistant app.
      </SwitchRow>
      <SwitchRow
        id="phone-vitals"
        name="Send the vitals to phones"
        on={shown.vitals}
        disabled={!able}
        error={refused("vitals")}
        onChange={(on) => void save("vitals", { vitals: on })}
      >
        The regular summary, as well as in Home Assistant. Each room above says whether it’s in it.
      </SwitchRow>
      <SwitchRow
        id="phone-vitals-sticky"
        name="Keep the vitals on the phone"
        on={shown.vitals_sticky}
        disabled={!able}
        error={refused("vitals_sticky")}
        onChange={(on) => void save("vitals_sticky", { vitals_sticky: on })}
      >
        Android only. It can’t be swiped away, and each summary replaces the last.
      </SwitchRow>
      <SettingRow
        id="phone-test"
        name="Send a test"
        error={testError}
        control={
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!able || !reach.length}
            onClick={() => void sendTest()}
          >
            {testing ? (
              <LoaderCircle className="spin" aria-hidden="true" />
            ) : (
              <Send aria-hidden="true" />
            )}
            {testing ? "Sending…" : "Send a test"}
          </Button>
        }
      >
        {reach.length
          ? "Goes to each phone as an urgent notification, so you know it gets through and how it sounds."
          : "Pick a phone above to send one."}
        {tested?.map((line) => (
          <span
            key={line.text}
            className={line.sent ? "success-text" : "field-error"}
            role={line.sent ? "status" : "alert"}
          >
            {line.sent && <Check size={16} aria-hidden="true" />}
            {line.text}
          </span>
        ))}
      </SettingRow>
    </>
  );
}
