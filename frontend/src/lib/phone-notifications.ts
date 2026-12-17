// Settings → Phone notifications, which phones get PHASE Control's notifications and which ones
// they get. The integration keeps one set for the whole installation, and every room's descriptor
// (sensor.crop_steering_<prefix>engine_config) publishes it as `phone_notifications`. An integration
// from before it publishes nothing there, and its controller app sends every alert to the
// Notification service in its options, as it always has.
import type { States } from "./types";

export type PhoneLevel = "urgent" | "everything" | "off";

/** A phone with the Home Assistant app signed in, as Home Assistant registered it. */
export interface PhoneChoice {
  /** Its notify service, such as notify.mobile_app_pixel_8. */
  service: string;
  name: string;
  os: "iOS" | "Android" | null;
}

/** The installation's phone notifications, as the integration publishes them. */
export interface PhoneSettings {
  level: PhoneLevel;
  /** The phones chosen, by notify service. With none, the controller app's Notification service. */
  phones: string[];
  /** Urgent ones ring through silent mode. */
  critical: boolean;
  /** The vitals summary goes to the phones too, on Urgent only and on Everything. */
  vitals: boolean;
  /** On Android, the vitals summary can't be swiped away and updates in place. */
  vitals_sticky: boolean;
  /** The controller app's Notification service as it last sent it (notify.x). Null until it has. */
  app_phone: string | null;
  /** Home Assistant's phones with its app signed in. */
  choices: PhoneChoice[];
}

/** What a save sends, any of the five settings. */
export type PhoneChanges = Partial<
  Pick<PhoneSettings, "level" | "phones" | "critical" | "vitals" | "vitals_sticky">
>;

/** The three levels, each with what it sends. */
export const PHONE_LEVELS: readonly { value: PhoneLevel; label: string; line: string }[] = [
  {
    value: "urgent",
    label: "Urgent only",
    line: "What needs someone now, such as watering stopped, a suspected leak, a pump or valve stuck on, a rescue shot or the controller app stopping.",
  },
  { value: "everything", label: "Everything", line: "Every alert, urgent or not." },
  { value: "off", label: "Off", line: "Nothing goes to a phone." },
];

const DESCRIPTOR = /^sensor\.crop_steering_.*engine_config$/;

/** A notify service as notify.x (the controller app's option is written notify/x), else null. */
function notifyService(value: unknown): string | null {
  const id = typeof value === "string" ? value.trim().replace(/^notify\//, "notify.") : "";
  return /^notify\.\w+$/.test(id) ? id : null;
}

/** The settings in a descriptor's `phone_notifications`, each unreadable one at its default.
 * Null when there are none to read. */
export function readPhoneSettings(value: unknown): PhoneSettings | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const phones: string[] = [];
  for (const item of Array.isArray(raw.phones) ? raw.phones : []) {
    const id = notifyService(item);
    if (id && !phones.includes(id)) phones.push(id);
  }
  const choices: PhoneChoice[] = [];
  for (const item of Array.isArray(raw.choices) ? raw.choices : []) {
    if (!item || typeof item !== "object") continue;
    const entry = item as Record<string, unknown>;
    const id = notifyService(entry.service);
    if (!id || choices.some((choice) => choice.service === id)) continue;
    const os = typeof entry.os === "string" ? entry.os.trim().toLowerCase() : "";
    choices.push({
      service: id,
      name: typeof entry.name === "string" && entry.name.trim() ? entry.name.trim() : id,
      os: os === "ios" ? "iOS" : os === "android" ? "Android" : null,
    });
  }
  return {
    level: raw.level === "urgent" || raw.level === "off" ? raw.level : "everything",
    phones,
    critical: raw.critical === true,
    vitals: raw.vitals !== false,
    vitals_sticky: raw.vitals_sticky === true,
    app_phone: notifyService(raw.app_phone),
    choices,
  };
}

/** The installation's phone notifications, from the room's own descriptor, else from any room's
 * (every room's publishes the same). Null from an integration without them. */
export function phoneNotifications(states: States, prefix?: string): PhoneSettings | null {
  const published = Object.values(states).filter(
    (entity) => DESCRIPTOR.test(entity.entity_id) && "phone_notifications" in entity.attributes,
  );
  const own = published.filter((entity) => entity.attributes.prefix === prefix);
  for (const entity of [...own, ...published]) {
    const settings = readPhoneSettings(entity.attributes.phone_notifications);
    if (settings) return settings;
  }
  return null;
}

/** "iPhone" or "Android", as a phone's line says it. */
export function osLabel(os: PhoneChoice["os"]): string {
  return os === "iOS" ? "iPhone" : os === "Android" ? "Android" : "";
}

/** A phone by the name Home Assistant has for it, else by its notify service. */
export function phoneName(settings: PhoneSettings, service: string): string {
  return settings.choices.find((choice) => choice.service === service)?.name ?? service;
}

/** "A", "A and B", "A, B and C". */
function listed(items: string[]): string {
  return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/** Each phone to choose from. Home Assistant's come first, then any chosen one it doesn't list
 * now (a phone since removed), so that one can be taken off. */
export function phoneRows(
  settings: PhoneSettings,
): (PhoneChoice & { chosen: boolean; known: boolean })[] {
  return [
    ...settings.choices.map((choice) => ({
      ...choice,
      chosen: settings.phones.includes(choice.service),
      known: true,
    })),
    ...settings.phones
      .filter((service) => !settings.choices.some((choice) => choice.service === service))
      .map((service) => ({ service, name: service, os: null, chosen: true, known: false })),
  ];
}

/** Where notifications go, for the line under the phones. */
export function phonesNote(settings: PhoneSettings): string {
  if (settings.phones.length === 1)
    return "Notifications go to the phone chosen here. It takes precedence over the Notification service in the controller app's options.";
  if (settings.phones.length)
    return "Notifications go to each phone chosen here. They take precedence over the Notification service in the controller app's options.";
  const none = settings.choices.length
    ? ""
    : "Home Assistant has no phone with its app signed in yet. Sign in to the Home Assistant app on a phone, and the phone is listed here. ";
  return settings.app_phone
    ? `${none}None chosen, so notifications go to ${phoneName(settings, settings.app_phone)}, the Notification service in the controller app's options.`
    : `${none}None chosen. Until one is, notifications go to the Notification service in the controller app's options, if it names one.`;
}

/** The phones a test goes to, the ones chosen, else the controller app's. */
export function testPhones(settings: PhoneSettings): string[] {
  return settings.phones.length ? settings.phones : settings.app_phone ? [settings.app_phone] : [];
}

/** What a test's answer ({sent, failed}) says, a line each. First the phones it went to, then
 * each it didn't, with Home Assistant's reason. */
export function testLines(
  result: unknown,
  settings: PhoneSettings | null,
): { sent: boolean; text: string }[] {
  const raw = result && typeof result === "object" ? (result as Record<string, unknown>) : {};
  const id = (item: unknown): string =>
    typeof item === "string"
      ? item
      : item && typeof item === "object"
        ? String(
            (item as Record<string, unknown>).phone ??
              (item as Record<string, unknown>).service ??
              "",
          )
        : "";
  const name = (item: unknown) => (settings ? phoneName(settings, id(item)) : id(item));
  const sent = (Array.isArray(raw.sent) ? raw.sent : []).filter((item) => id(item)).map(name);
  const failed = (Array.isArray(raw.failed) ? raw.failed : []).filter((item) => id(item));
  if (!sent.length && !failed.length)
    return [{ sent: false, text: "There was no phone to send it to." }];
  return [
    ...(sent.length ? [{ sent: true, text: `Sent to ${listed(sent)}.` }] : []),
    ...failed.map((item) => {
      const error =
        item && typeof item === "object"
          ? String((item as Record<string, unknown>).error ?? "")
              .trim()
              .replace(/\.+$/, "")
          : "";
      return {
        sent: false,
        text: error
          ? `Not sent to ${name(item)}. Home Assistant said “${error}”.`
          : `Not sent to ${name(item)}.`,
      };
    }),
  ];
}
