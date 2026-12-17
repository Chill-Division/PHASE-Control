import { describe, expect, it } from "vitest";
import { createDemo } from "./demo";
import { OperatorDemo } from "./operator-demo";
import {
  phoneNotifications,
  phoneRows,
  phonesNote,
  readPhoneSettings,
  testLines,
  testPhones,
  type PhoneSettings,
} from "./phone-notifications";
import type { States } from "./types";

const PIXEL = { service: "notify.mobile_app_pixel_8", name: "Pixel 8", os: "Android" as const };
const IPHONE = { service: "notify.mobile_app_iphone_15", name: "iPhone 15", os: "iOS" as const };
/** As the integration publishes them, with two phones, none chosen and the app's phone remembered. */
function published(overrides: Partial<PhoneSettings> = {}): PhoneSettings {
  return {
    level: "everything",
    phones: [],
    critical: false,
    vitals: true,
    vitals_sticky: false,
    app_phone: PIXEL.service,
    choices: [PIXEL, IPHONE],
    ...overrides,
  };
}
/** A room's descriptor, with or without the installation's phone notifications. */
function descriptor(prefix: string, phones?: unknown) {
  const id = `sensor.crop_steering_${prefix}engine_config`;
  return {
    [id]: {
      entity_id: id,
      state: "ready",
      attributes: {
        prefix,
        num_zones: 1,
        ...(phones === undefined ? {} : { phone_notifications: phones }),
      },
    },
  };
}

describe("phone notifications, as the integration publishes them", () => {
  it("reads the published settings", () => {
    expect(readPhoneSettings(published({ level: "urgent", phones: [IPHONE.service] }))).toEqual(
      published({ level: "urgent", phones: [IPHONE.service] }),
    );
  });

  it("keeps each setting at its default where it can't be read", () => {
    expect(
      readPhoneSettings({ level: "loud", critical: "yes", vitals: null, vitals_sticky: 1 }),
    ).toEqual({
      level: "everything",
      phones: [],
      critical: false,
      vitals: true,
      vitals_sticky: false,
      app_phone: null,
      choices: [],
    });
    expect(readPhoneSettings({ vitals: false })?.vitals).toBe(false);
    for (const nothing of [null, undefined, "everything", [], 3]) {
      expect(readPhoneSettings(nothing)).toBeNull();
    }
  });

  it("takes notify services only, each once, and the app's option written either way", () => {
    const read = readPhoneSettings({
      phones: [PIXEL.service, PIXEL.service, "switch.pump", 7, "notify/mobile_app_iphone_15"],
      app_phone: "notify/mobile_app_pixel_8",
      choices: [
        { service: "notify.mobile_app_tablet", name: "  ", os: "ipados" },
        { service: "light.kitchen", name: "Kitchen", os: "Android" },
        { service: PIXEL.service, name: "Pixel 8", os: "android" },
        { service: PIXEL.service, name: "Again", os: "Android" },
        "notify.mobile_app_loose",
      ],
    })!;
    expect(read.phones).toEqual([PIXEL.service, IPHONE.service]);
    expect(read.app_phone).toBe(PIXEL.service);
    // A choice without a name goes by its service, and only iOS and Android are named.
    expect(read.choices).toEqual([
      { service: "notify.mobile_app_tablet", name: "notify.mobile_app_tablet", os: null },
      PIXEL,
    ]);
  });

  it("comes from the room's own descriptor, else from another room's, and not from an older integration", () => {
    const own = published({ level: "off" });
    const other = published({ level: "urgent" });
    const states: States = { ...descriptor("", other), ...descriptor("f1_", own) };
    expect(phoneNotifications(states, "f1_")?.level).toBe("off");
    expect(phoneNotifications(states, "")?.level).toBe("urgent");
    // A room whose descriptor has none, beside one that has, reads the installation's settings.
    expect(phoneNotifications({ ...descriptor(""), ...descriptor("f1_", own) }, "")?.level).toBe(
      "off",
    );
    // An integration from before them publishes nothing to read.
    expect(phoneNotifications({ ...descriptor(""), ...descriptor("f1_") }, "")).toBeNull();
    expect(phoneNotifications({ ...descriptor("", null) }, "")).toBeNull();
  });

  it("lists Home Assistant's phones, then a chosen one it no longer has, so it can be taken off", () => {
    const rows = phoneRows(published({ phones: ["notify.mobile_app_old", IPHONE.service] }));
    expect(rows.map((row) => [row.name, row.chosen, row.known])).toEqual([
      ["Pixel 8", false, true],
      ["iPhone 15", true, true],
      ["notify.mobile_app_old", true, false],
    ]);
  });

  it("says where notifications go, naming the controller app's phone while none is chosen", () => {
    expect(phonesNote(published())).toMatch(
      /^None chosen, so notifications go to Pixel 8, the Notification service in the controller app's options\.$/,
    );
    // The app's phone isn't one of Home Assistant's phones with its app, so it goes by its service.
    expect(phonesNote(published({ app_phone: "notify.telegram_grow" }))).toMatch(
      /go to notify\.telegram_grow,/,
    );
    // The app hasn't sent one. It may still name one in its options.
    expect(phonesNote(published({ app_phone: null }))).toMatch(
      /^None chosen\. Until one is, notifications go to the Notification service in the controller app's options, if it names one\.$/,
    );
    expect(phonesNote(published({ choices: [] }))).toMatch(
      /^Home Assistant has no phone with its app signed in yet\./,
    );
    expect(phonesNote(published({ phones: [IPHONE.service] }))).toMatch(
      /^Notifications go to the phone chosen here\. It takes precedence over/,
    );
    expect(phonesNote(published({ phones: [IPHONE.service, PIXEL.service] }))).toMatch(
      /^Notifications go to each phone chosen here\. They take precedence over/,
    );
  });

  it("sends a test to the phones chosen, else to the controller app's", () => {
    expect(testPhones(published({ phones: [IPHONE.service] }))).toEqual([IPHONE.service]);
    expect(testPhones(published())).toEqual([PIXEL.service]);
    expect(testPhones(published({ app_phone: null }))).toEqual([]);
  });

  it("says which phones a test reached and which it didn't, by their names", () => {
    const settings = published();
    expect(testLines({ sent: [PIXEL.service, IPHONE.service], failed: [] }, settings)).toEqual([
      { sent: true, text: "Sent to Pixel 8 and iPhone 15." },
    ]);
    expect(
      testLines(
        {
          sent: [PIXEL.service],
          failed: [
            { phone: IPHONE.service, error: "Device not connected to push notifications." },
            { phone: "notify.mobile_app_old", error: "" },
          ],
        },
        settings,
      ),
    ).toEqual([
      { sent: true, text: "Sent to Pixel 8." },
      {
        sent: false,
        text: "Not sent to iPhone 15. Home Assistant said “Device not connected to push notifications”.",
      },
      { sent: false, text: "Not sent to notify.mobile_app_old." },
    ]);
    expect(
      testLines(
        { sent: ["notify.a", { phone: "notify.b" }, "notify.c"], failed: [] },
        published({ choices: [] }),
      ),
    ).toEqual([{ sent: true, text: "Sent to notify.a, notify.b and notify.c." }]);
    for (const nothing of [{ sent: [], failed: [] }, null, "ok"]) {
      expect(testLines(nothing, settings)).toEqual([
        { sent: false, text: "There was no phone to send it to." },
      ]);
    }
  });
});

describe("phone notifications in the demo", () => {
  function demo() {
    let states = createDemo();
    const operator = new OperatorDemo(
      () => states,
      (next) => (states = next),
    );
    const every = () =>
      Object.values(states)
        .filter((entity) => entity.entity_id.endsWith("engine_config"))
        .map((entity) => readPhoneSettings(entity.attributes.phone_notifications));
    return { operator, every, states: () => states };
  }

  it("has two phones, an Android and an iPhone, none chosen yet", () => {
    const settings = phoneNotifications(createDemo())!;
    expect(settings.choices.map((choice) => choice.os).sort()).toEqual(["Android", "iOS"]);
    expect(settings.phones).toEqual([]);
    expect(settings.choices.some((choice) => choice.service === settings.app_phone)).toBe(true);
  });

  it("saves any of the settings on every room's descriptor, and answers with them", async () => {
    const { operator, every } = demo();
    const saved = await operator.call<PhoneSettings>("phone_notifications_save", {
      phones: [IPHONE.service],
      level: "urgent",
      critical: true,
    });
    expect(saved).toMatchObject({ phones: [IPHONE.service], level: "urgent", critical: true });
    expect(saved.vitals).toBe(true);
    expect(every().length).toBeGreaterThan(1);
    for (const settings of every()) expect(settings).toEqual(saved);
    // A test goes to the phone chosen.
    expect(await operator.call("phone_test", {})).toEqual({ sent: [IPHONE.service], failed: [] });
  });

  it("refuses what the integration refuses", async () => {
    const { operator, every } = demo();
    const before = every();
    for (const bad of [
      { level: "loud" },
      { phones: ["notify.mobile_app_nobody"] },
      { phones: "notify.mobile_app_pixel_8" },
      { critical: "yes" },
      { volume: 3 },
    ])
      await expect(operator.call("phone_notifications_save", bad)).rejects.toThrow();
    expect(every()).toEqual(before);
  });

  it("sends a test to the controller app's phone while none is chosen", async () => {
    const { operator } = demo();
    expect(await operator.call("phone_test", {})).toEqual({ sent: [PIXEL.service], failed: [] });
  });
});
