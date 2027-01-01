/** Mock-HA integration checks. No connection to a live Home Assistant installation. */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import {
  chooseRoom as choose,
  confirm,
  currentRoom as current,
  openSection as open,
  saveBand,
} from "./shell.mjs";
const root = fileURLToPath(new URL("../../", import.meta.url)),
  out = path.join(root, "output/playwright");
await mkdir(out, { recursive: true });
const html = await readFile(path.join(root, "addons/f2_control/www/public/dashboard.html"));
const server = createServer((req, res) => {
  res.writeHead(200, {
    "Content-Type": "text/html",
    "Cache-Control": "no-store",
  });
  res.end(html);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({
  headless: true,
  ...(process.env.PLAYWRIGHT_CHANNEL || process.platform === "win32"
    ? { channel: process.env.PLAYWRIGHT_CHANNEL || "chrome" }
    : {}),
});
const context = await browser.newContext({
  viewport: { width: 1440, height: 1000 },
});
await context.addInitScript(() =>
  localStorage.setItem(
    "hassTokens",
    JSON.stringify({
      access_token: "browser-fixture-token",
      expires: Date.now() + 3600000,
    }),
  ),
);
const states = {};
const calls = [];
const errors = [];
const checks = [];
let failStates = false,
  failWrite = "",
  ignoreWrite = "",
  noEntities = false,
  /** What crop_steering.whats_new_get answers; null: an integration without What's new. */
  whatsNew = null,
  /** The installation's phone notifications, which every room's descriptor publishes, and whether
   * a save is refused. Null for an integration without them. */
  phones = null;
/** Every room's descriptor publishes the installation's phone notifications, as the integration does. */
const publishPhones = () => {
  for (const entity of Object.values(states))
    if (entity.entity_id.endsWith("engine_config"))
      entity.attributes = {
        ...entity.attributes,
        phone_notifications: structuredClone(phones.settings),
      };
};
const put = (entity_id, state, attributes = {}) =>
  (states[entity_id] = {
    entity_id,
    state: String(state),
    attributes,
    last_changed: new Date().toISOString(),
    last_updated: new Date().toISOString(),
  });
for (const prefix of ["", "f1_"]) {
  const name = prefix ? "Flower 1" : "Flower 2",
    flag = prefix ? "switch.crop_steering_f1_engine_enabled" : "input_boolean.f2_control_enabled";
  put(`sensor.crop_steering_${prefix}engine_config`, "ready", {
    prefix,
    slug: prefix ? "f1" : "",
    num_zones: 2,
    friendly_name: `${name} engine config`,
    enable_flag: flag,
    // The f1_ room runs a matching pair that reports its versions. The default room models an older
    // pair that does not.
    ...(prefix ? { integration_version: "1.9.1" } : {}),
    // The f1_ room has a pump and a reservoir whose distances aren't set, so the Overview's reservoir
    // number says something that can go stale.
    ...(prefix
      ? {
          pump: "switch.f1_irrigation_pump",
          reservoir_distance_sensor: "sensor.f1_reservoir_distance",
        }
      : {}),
  });
  if (prefix) {
    put("switch.f1_irrigation_pump", "off");
    put("sensor.f1_reservoir_distance", 640, { unit_of_measurement: "mm" });
  }
  put(`sensor.crop_steering_${prefix}ai_heartbeat`, "online", {
    enable_flag: flag,
    last_beat: new Date().toISOString(),
    ...(prefix ? { controller_version: "1.9.1" } : {}),
  });
  put(flag, "on");
  put(`sensor.crop_steering_${prefix}activity_log`, "active", {
    feed: `12:30 ${prefix ? "f1 " : ""}Z1 P1 -> P2`,
  });
  for (let z = 1; z <= 2; z++) {
    const k = `crop_steering_${prefix}zone_${z}_`;
    put(`switch.${k}enabled`, "on");
    put(`sensor.${k}phase`, "P2");
    put(`sensor.${k}status`, "monitoring");
    put(`sensor.crop_steering_${prefix}vwc_zone_${z}`, 54 + z, {
      unit_of_measurement: "%",
    });
    put(`sensor.crop_steering_${prefix}ec_zone_${z}`, 3, {
      unit_of_measurement: "mS/cm",
    });
    // Today's water and shots so far, for the Overview's totals.
    put(`sensor.${k}daily_water_app`, 1.5, { unit_of_measurement: "L" });
    put(`sensor.${k}irrigation_count_app`, 4);
    put(`number.${k}p1_target_vwc`, 64, {
      min: 10,
      max: 90,
      step: 1,
      unit_of_measurement: "%",
    });
    put(`number.${k}p2_vwc_threshold`, 54, {
      min: 10,
      max: 90,
      step: 1,
      unit_of_measurement: "%",
    });
    put(`select.${k}steering_mode`, "Vegetative", {
      options: ["Vegetative", "Generative"],
    });
  }
}
await context.route("**/*", async (route) => {
  const req = route.request(),
    url = new URL(req.url());
  if (url.origin !== base) {
    errors.push(`Unexpected external request ${url.origin}`);
    return route.abort();
  }
  if (!url.pathname.startsWith("/api/")) return route.continue();
  if (req.headers().authorization !== "Bearer browser-fixture-token") {
    errors.push("Missing fixture auth");
    return route.fulfill({ status: 401, body: "Unauthorized" });
  }
  const reply = (body, status = 200) =>
    route.fulfill({
      status,
      contentType: "application/json",
      body: JSON.stringify(body),
    });
  if (url.pathname === "/api/states")
    return failStates
      ? reply({ message: "Unauthorized" }, 401)
      : reply(noEntities ? [] : Object.values(states));
  if (url.pathname.startsWith("/api/states/")) {
    const id = decodeURIComponent(url.pathname.slice("/api/states/".length));
    return states[id] ? reply(states[id]) : reply({}, 404);
  }
  if (url.pathname.startsWith("/api/history/")) return reply([]);
  if (whatsNew && url.pathname.startsWith("/api/services/crop_steering/whats_new_")) {
    const action = url.pathname.split("/").pop(),
      body = req.postDataJSON() ?? {};
    calls.push({ path: url.pathname + url.search, ...body });
    if (action === "whats_new_seen") whatsNew.seen = body.version;
    return reply({
      changed_states: [],
      service_response: action === "whats_new_get" ? whatsNew : { seen: whatsNew.seen },
    });
  }
  if (phones && url.pathname.startsWith("/api/services/crop_steering/phone_")) {
    const action = url.pathname.split("/").pop(),
      body = req.postDataJSON() ?? {};
    calls.push({ path: url.pathname + url.search, ...body });
    // Over REST, Home Assistant answers a refused call (a user who isn't an administrator) with a
    // bare 500, and the reason reaches only its log.
    if (phones.refuse)
      return route.fulfill({
        status: 500,
        contentType: "text/plain",
        body: "500 Internal Server Error\n\nServer got itself in trouble",
      });
    if (action === "phone_test")
      return reply({
        changed_states: [],
        service_response: {
          sent: ["notify.mobile_app_pixel_8"],
          failed: [
            {
              phone: "notify.mobile_app_iphone_15",
              error: "Device not registered for push notifications",
            },
          ],
        },
      });
    Object.assign(phones.settings, body);
    publishPhones();
    return reply({ changed_states: [], service_response: phones.settings });
  }
  if (url.pathname.startsWith("/api/services/crop_steering/"))
    return reply({ message: "Fixture has no workspace API" }, 404);
  if (url.pathname.startsWith("/api/services/")) {
    const body = req.postDataJSON();
    calls.push({ path: url.pathname, ...body });
    if (body.entity_id === failWrite) return reply({ message: "Fixture refused write" }, 500);
    if (body.entity_id !== ignoreWrite)
      states[body.entity_id].state = String(
        body.value ?? body.option ?? (url.pathname.endsWith("turn_on") ? "on" : "off"),
      );
    return reply([]);
  }
  return reply({}, 404);
});
const page = await context.newPage();
page.setDefaultTimeout(10_000);
page.on("pageerror", (e) => errors.push(e.message));
const visible = (locator) => locator.waitFor({ state: "visible", timeout: 10000 });
async function check(name, run) {
  await run();
  checks.push(name);
  console.log("PASS " + name);
}
const field = (key) => page.locator(`input[id="setting-number.crop_steering_f1_zone_1_${key}"]`);
const openSection = (name) => open(page, name);
const chooseRoom = (name) => choose(page, name);
const currentRoom = () => current(page);
/** Discard and Save, at the foot of the screen while anything isn't saved. */
const band = () => saveBand(page);
const save = () => band().getByRole("button", { name: "Save", exact: true }).click();
try {
  await check("live connection selects requested room without showing demo", async () => {
    await page.goto(`${base}/dashboard.html?room=room:f1_#/strategy`, {
      waitUntil: "networkidle",
    });
    // Beside the rooms it says live, and when the newest data came.
    const status = page.locator('.page-utilities .live-status[data-connection="live"]');
    await visible(status);
    assert.match(await status.innerText(), /^Live, updated \d{1,2}:\d{2}/);
    assert.equal(await currentRoom(), "Flower 1");
    assert.equal(await page.locator(".demo-banner").count(), 0);
    await visible(field("p1_target_vwc"));
  });
  await check("with no controller app, the Overview offers it, and the tour waits", async () => {
    // A first install: Home Assistant has the integration, the Supervisor and no controller app yet.
    const gone = Object.keys(states).filter((id) => /ai_heartbeat$/.test(id));
    const kept = gone.map((id) => states[id]);
    const before = calls.length;
    for (const id of gone) delete states[id];
    put("update.home_assistant_supervisor_update", "off", { title: "Home Assistant Supervisor" });
    whatsNew = { version: "1.9.1", seen: "1.9.1", releases: [], tour: true };
    // Inside Home Assistant, which says who is signed in
    const inside = await context.newPage();
    inside.setDefaultTimeout(10_000);
    inside.on("pageerror", (e) => errors.push(e.message));
    await inside.addInitScript(() => {
      const call = async (method, path, data) => {
        const answer = await fetch(`/api/${path}`, {
          method,
          headers: {
            authorization: "Bearer browser-fixture-token",
            "content-type": "application/json",
          },
          ...(data ? { body: JSON.stringify(data) } : {}),
        });
        if (!answer.ok) throw new Error(String(answer.status));
        return answer.json();
      };
      const shell = document.createElement("home-assistant");
      shell.hass = {
        callApi: call,
        callService: (domain, service, data) => call("POST", `services/${domain}/${service}`, data),
        user: { id: "u1", name: "Grower", is_admin: !location.search.includes("guest") },
      };
      // There is no page to put it in until the parser has started on one
      new MutationObserver((_, watch) => {
        if (!document.body) return;
        document.body.append(shell);
        watch.disconnect();
      }).observe(document, { childList: true, subtree: true });
    });
    const band = inside.locator("[data-room-status]");
    const tour = inside.getByText("Welcome to PHASE Control", { exact: true });
    try {
      await inside.goto(`${base}/dashboard.html?room=room:f1_`, { waitUntil: "networkidle" });
      await visible(band.getByRole("heading", { name: "Flower 1 isn’t being watered" }));
      assert.equal(
        (await band.locator(".band-text").innerText()).trim(),
        "The controller app isn’t installed yet. It reads the probes and runs the pump and valves. Press Add if Home Assistant asks, then Install, then Start.",
      );
      const install = band.getByRole("link", { name: "Install the controller app", exact: true });
      // The app's own page in Home Assistant, in place of the page this one is a part of
      assert.equal(await install.getAttribute("target"), "_top");
      const to = new URL(await install.getAttribute("href"), base);
      assert.equal(to.pathname, "/_my_redirect/supervisor_app/");
      assert.deepEqual(Object.fromEntries(to.searchParams), {
        app: "4cddaccb_f2_control",
        repository_url: "https://github.com/Chill-Division/PHASE-Control",
      });
      assert.equal(await inside.getByText("Controller not running").count(), 0);
      assert.equal(await tour.count(), 0);
      assert.ok(!calls.some((call) => call.path?.includes("whats_new_tour_seen")));
      // Home Assistant's Settings are an administrator's, so nobody else is sent there
      await inside.goto(`${base}/dashboard.html?guest&room=room:f1_`, { waitUntil: "networkidle" });
      await visible(band.getByText(/An administrator of this Home Assistant can install it/));
      assert.equal(await install.count(), 0);
      // Installed and running: the room as ever, and now the tour
      for (const entity of kept) states[entity.entity_id] = entity;
      put("update.phase_controller_update", "off", { title: "PHASE Controller" });
      await inside.goto(`${base}/dashboard.html?room=room:f1_`, { waitUntil: "networkidle" });
      await visible(tour);
      assert.equal(await install.count(), 0);
      assert.ok(calls.some((call) => call.path?.includes("whats_new_tour_seen")));
    } finally {
      await inside.close();
      calls.length = before;
      whatsNew = null;
      for (const entity of kept) states[entity.entity_id] = entity;
      delete states["update.home_assistant_supervisor_update"];
      delete states["update.phase_controller_update"];
    }
  });
  await check("opening, nothing is said of a room before Home Assistant has answered", async () => {
    let answer;
    const held = new Promise((resolve) => (answer = resolve));
    const slow = await context.newPage();
    slow.setDefaultTimeout(10_000);
    await slow.route("**/api/states", async (route) => {
      await held;
      await route.fallback();
    });
    try {
      await slow.goto(`${base}/dashboard.html?room=room:f1_`);
      await visible(slow.getByRole("heading", { name: "Reading your rooms", level: 1 }));
      assert.equal(await slow.getByText(/No room discovered|isn’t being watered/).count(), 0);
      answer();
      await visible(slow.getByRole("heading", { name: /^Flower 1 /, level: 1 }));
      assert.equal(await slow.locator("[data-opening]").count(), 0);
    } finally {
      answer();
      await slow.close();
    }
  });
  await check("a shot size says what the room's pore EC makes it go in at", async () => {
    // A grow, 2 Nov 2026: the ramp was set to start at 5% and every shot went in at 2.5%, its EC
    // 0.62 against a target of 5, and nothing said so. The controller publishes how EC sizes the
    // shots beside what the zone waits for, and Today says it under each shot size.
    const k = "crop_steering_f1_zone_1_";
    const percent = { min: 0.5, max: 20, step: 0.5, unit_of_measurement: "%" };
    const added = [
      [`number.${k}p1_initial_shot_size`, 5, percent],
      [`number.${k}p1_shot_size_increment`, 0.5, { ...percent, min: 0, step: 0.05 }],
      [`number.${k}p2_shot_size`, 5, percent],
      [
        `sensor.${k}waiting_for_app`,
        "P2",
        {
          at: new Date().toISOString(),
          conditions: [
            { rule: "p2_topup", shot: true, to: null, metric: "vwc", op: "<", value: 54, now: 55 },
          ],
          ec_sizing: { ec: 0.62, P1: { target: 5, scale: 0.5 }, P2: { target: 6, scale: 0.5 } },
        },
      ],
    ];
    for (const [id, state, attributes] of added) put(id, state, attributes);
    try {
      await page.goto(`${base}/dashboard.html?room=room:f1_#/strategy`, {
        waitUntil: "networkidle",
      });
      // Already on this address, going to it again loads nothing new: the states added above need a
      // reload.
      await page.reload({ waitUntil: "networkidle" });
      const said = (key) =>
        page.locator(`[id="context-number.${k}${key}"] [data-ec-sizing]`).innerText();
      await visible(
        page.locator(`[id="context-number.${k}p1_initial_shot_size"] [data-ec-sizing]`),
      );
      assert.match(
        await said("p1_initial_shot_size"),
        /^Root-zone EC reads 0\.62, under half its P1 target of 5, so ramp shots go in halved \(the first at 2\.5%/,
      );
      assert.equal(
        await said("p1_shot_size_increment"),
        "Ramp shots go in halved while root-zone EC reads under half its P1 target, so each adds 0.25%.",
      );
      await visible(page.locator(`[id="context-number.${k}p2_shot_size"] [data-ec-sizing]`));
      assert.match(
        await said("p2_shot_size"),
        /^Root-zone EC reads 0\.62, under half its P2 target of 6, so maintenance shots go in halved \(2\.5%\)/,
      );
      // Within its targets EC leaves them as set, and nothing is said.
      put(`sensor.${k}waiting_for_app`, "P2", {
        ...states[`sensor.${k}waiting_for_app`].attributes,
        at: new Date().toISOString(),
        ec_sizing: { ec: 5.5, P1: { target: 5, scale: 1 }, P2: { target: 6, scale: 1 } },
      });
      await page.reload({ waitUntil: "networkidle" });
      await visible(field("p2_shot_size"));
      assert.equal(await page.locator("[data-ec-sizing]").count(), 0);
    } finally {
      for (const [id] of added) delete states[id];
    }
  });
  await check("the room's EC shot sizing says it is on, and turns off after a review", async () => {
    // Off, ramp and maintenance shots go in as set: a grow's probes read bulk EC and halved them
    // all.
    const id = "switch.crop_steering_f1_ec_shot_sizing";
    put(id, "on");
    const before = calls.length;
    try {
      await page.goto(`${base}/dashboard.html?room=room:f1_#/strategy`, {
        waitUntil: "networkidle",
      });
      await page.reload({ waitUntil: "networkidle" });
      const control = page.getByRole("switch", { name: "EC shot sizing in Flower 1", exact: true });
      await visible(control);
      assert.equal(await control.getAttribute("aria-checked"), "true");
      await control.click();
      const dialog = page.getByRole("dialog", { name: "Turn EC shot sizing off?", exact: true });
      await visible(
        dialog.getByText(/^Ramp and maintenance shots go in at the size they are set to/),
      );
      await confirm(page, "Turn it off");
      assert.deepEqual(
        calls.slice(before).map((call) => [call.path, call.entity_id]),
        [["/api/services/switch/turn_off", id]],
      );
      assert.equal(states[id].state, "off");
      await page
        .locator('[role="switch"][aria-label="EC shot sizing in Flower 1"][aria-checked="false"]')
        .waitFor();
    } finally {
      delete states[id];
      calls.splice(before); // the checks after this one count the writes they make from none
    }
  });
  await check(
    "Help shows the versions the running integration and controller report, per room",
    async () => {
      await openSection("Help");
      const versions = page.locator('dl.running-versions[aria-label="Running versions"]');
      await visible(versions);
      assert.match(await versions.innerText(), /Integration\s+1\.9\.1/);
      assert.match(await versions.innerText(), /Controller\s+1\.9\.1/);
      // An older pair reports nothing: say so, never show a number this page made up.
      await chooseRoom("Flower 2");
      await visible(versions.getByText("not reported").first());
      assert.equal((await versions.innerText()).match(/not reported/g).length, 2);
      await chooseRoom("Flower 1");
      await visible(versions.getByText("1.9.1").first());
    },
  );
  await check(
    "Needs you says which half is out of date while the two differ, and nothing once they match",
    async () => {
      const beat = states["sensor.crop_steering_f1_ai_heartbeat"];
      const notice = page.locator('[data-needs-you] [data-notice="room:f1_-versions"]');
      const refresh = () => page.getByRole("button", { name: "Refresh controller data" }).click();
      await openSection("Overview");
      await visible(page.locator("[data-overview]"));
      assert.equal(await notice.count(), 0, "a matching pair raises nothing");
      // The integration updated first: the controller app is behind until it updates too.
      beat.attributes = { ...beat.attributes, controller_version: "1.9.0" };
      await refresh();
      await visible(notice);
      assert.equal(await notice.getAttribute("data-severity"), "warning");
      assert.match(await notice.innerText(), /Controller app out of date/);
      assert.match(
        await notice.innerText(),
        /The integration is 1\.9\.1 and the controller app is 1\.9\.0\./,
      );
      // The app updated first, as in a grow on 22 Nov 2026: the integration is behind.
      beat.attributes = { ...beat.attributes, controller_version: "1.9.2" };
      await refresh();
      await visible(notice.getByRole("heading", { name: /^Integration out of date \(CS-406\)/ }));
      beat.attributes = { ...beat.attributes, controller_version: "1.9.1" };
      await refresh();
      await notice.waitFor({ state: "detached" });
    },
  );
  await check(
    "the versions stay reachable: at Help's foot on a phone, above its tabs, and in a short window",
    async () => {
      // Seen on a real phone: a menu taller than the screen would not scroll. A phone reaches the
      // versions through More, at the foot of Help, which scrolls as a page under tabs fixed at the
      // foot of the screen: they must come out from under them.
      const phone = await context.newPage();
      try {
        await phone.setViewportSize({ width: 390, height: 640 });
        await phone.goto(`${base}/dashboard.html?room=room:f1_#/overview`, {
          waitUntil: "networkidle",
        });
        const tabs = phone.locator('nav.phone-tabs[aria-label="Sections"]');
        await tabs.getByRole("button", { name: "More", exact: true }).click();
        const rows = phone.locator(".more-page");
        await rows.getByRole("button", { name: /^Settings/ }).waitFor();
        assert.ok(
          await phone.evaluate(() => document.scrollingElement.scrollHeight > innerHeight),
          "the fixture must make More taller than the phone's screen",
        );
        await rows.getByRole("button", { name: /^Help/ }).click();
        const versions = phone.locator('dl.running-versions[aria-label="Running versions"]');
        await versions.waitFor();
        // Scrolled to its very end, the versions sit above the tabs, not under them.
        await phone.evaluate(() => window.scrollTo(0, document.scrollingElement.scrollHeight));
        const box = await versions.boundingBox();
        const tabsBox = await tabs.boundingBox();
        assert.ok(
          box && tabsBox && box.y >= 0 && box.y + box.height <= tabsBox.y,
          `versions must be reachable above the tabs (${JSON.stringify({ box, tabsBox })})`,
        );
        assert.match(await versions.innerText(), /Controller\s+1\.9\.1/);
        assert.ok((await phone.evaluate(() => window.scrollY)) > 0, "it really scrolled");
      } finally {
        await phone.close();
      }
      const short = await context.newPage();
      try {
        await short.setViewportSize({ width: 1280, height: 480 });
        await short.goto(`${base}/dashboard.html?room=room:f1_#/overview`, {
          waitUntil: "networkidle",
        });
        await open(short, "Help");
        const versions = short.locator('dl.running-versions[aria-label="Running versions"]');
        await versions.scrollIntoViewIfNeeded();
        const box = await versions.boundingBox();
        assert.ok(box && box.y + box.height <= 480, "versions must be reachable in a short window");
        assert.match(await versions.innerText(), /Controller\s+1\.9\.1/);
      } finally {
        await short.close();
      }
    },
  );
  await check(
    "an open dropdown can be read on a dark Home Assistant theme (settings, activity, the export, compare runs)",
    async () => {
      // Home Assistant's input fill is a translucent rgba of the text colour. The browser cannot
      // paint an option list with it and fell back to white under light text.
      const themed = await context.newPage();
      try {
        const alpha = (colour) => {
          const parts = colour.match(/[\d.]+/g).map(Number);
          return parts.length < 4 ? 1 : parts[3];
        };
        const luminance = (colour) => {
          const [r, g, b] = colour.match(/[\d.]+/g).map(Number);
          return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
        };
        for (const route of ["settings", "activity", "insights", "compare"]) {
          await themed.goto(`${base}/dashboard.html?room=room:f1_#/${route}`, {
            waitUntil: "networkidle",
          });
          await themed.evaluate(() => {
            document.documentElement.classList.add("dark");
            document.documentElement.style.setProperty(
              "--ha-native-input",
              "rgba(225, 225, 225, 0.05)",
            );
          });
          const options = await themed.locator("select option").evaluateAll((nodes) =>
            nodes.map((node) => {
              const style = getComputedStyle(node);
              return {
                text: node.textContent,
                background: style.backgroundColor,
                colour: style.color,
              };
            }),
          );
          assert.ok(options.length > 0, `${route}: expected at least one dropdown`);
          for (const option of options) {
            assert.equal(
              alpha(option.background),
              1,
              `${route}: "${option.text}" has a see-through background`,
            );
            assert.ok(
              Math.abs(luminance(option.background) - luminance(option.colour)) > 0.4,
              `${route}: "${option.text}" is ${option.colour} on ${option.background}`,
            );
          }
        }
      } finally {
        await themed.close();
      }
    },
  );
  await check("partial failure keeps failed draft and writes only selected room", async () => {
    await openSection("Strategy");
    failWrite = "number.crop_steering_f1_zone_1_p2_vwc_threshold";
    await field("p1_target_vwc").fill("65");
    await field("p2_vwc_threshold").fill("55");
    // Both wait at the foot of the screen, where Save opens the review.
    await visible(band().getByText("2 changes to Zone 1, not saved yet", { exact: true }));
    await save();
    const dialog = page.getByRole("dialog", { name: /^Save / });
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await visible(dialog.getByText("Some weren’t saved.", { exact: true }));
    assert.equal(states["number.crop_steering_f1_zone_1_p1_target_vwc"].state, "65");
    assert.equal(states["number.crop_steering_zone_1_p1_target_vwc"].state, "64");
    assert.equal(calls.length, 2);
    assert.equal(
      calls.every((c) => c.entity_id.startsWith("number.crop_steering_f1_")),
      true,
    );
    await page.screenshot({
      path: path.join(out, "live-partial-failure.png"),
      fullPage: true,
    });
    failWrite = "";
    // What was saved has left the review: only what wasn't is tried again.
    await confirm(page, "Save");
    assert.equal(calls.length, 3);
    assert.equal(calls[2].entity_id, "number.crop_steering_f1_zone_1_p2_vwc_threshold");
  });
  await check("service acknowledgement without readback is a visible failure", async () => {
    ignoreWrite = "number.crop_steering_f1_zone_1_p1_target_vwc";
    await field("p1_target_vwc").fill("66");
    await save();
    const dialog = page.getByRole("dialog", { name: "Save this change?", exact: true });
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await visible(dialog.getByText("Not saved.", { exact: true }));
    assert.equal(states[ignoreWrite].state, "65");
    await confirm(page, "Cancel");
    await band().getByRole("button", { name: "Discard", exact: true }).click();
    await band().waitFor({ state: "detached" });
    ignoreWrite = "";
  });
  await check("missing live sensor stays unavailable and timestamps remain honest", async () => {
    states["sensor.crop_steering_f1_ec_zone_1"].state = "unavailable";
    await page.getByRole("button", { name: "Refresh controller data" }).click();
    await openSection("Overview");
    // Needs you says so, and so does Zone 1's row, its EC a dash rather than the last number.
    await visible(
      page
        .locator("[data-needs-you]")
        .getByRole("heading", { name: /^Zone 1: sensor data unavailable/ }),
    );
    const row = page.locator('[data-zone-row="1"]');
    const note = row.locator('[data-zone-status="1"]');
    assert.equal((await note.innerText()).trim(), "Zone 1: sensor data unavailable");
    assert.equal(await note.getAttribute("data-tone"), "warning");
    assert.equal(await row.locator("dd").first().innerText(), "-");
    assert.equal(await page.getByText("Invalid Date", { exact: false }).count(), 0);
    assert.equal(await page.locator(".demo-banner").count(), 0);
    // What the room is doing first, then what needs someone, the day so far in numbers, the zones,
    // and what is next and has been.
    const order = await page.evaluate(() =>
      [
        ...document.querySelectorAll(
          "[data-room-status], [data-needs-you], [data-room-stats], [data-zones], [data-coming-up]",
        ),
      ].map((el) => Object.keys(el.dataset).find((key) => /^(room|needs|zones|coming)/.test(key))),
    );
    assert.deepEqual(order, ["roomStatus", "needsYou", "roomStats", "zones", "comingUp"]);
    assert.match(
      await page.locator('[data-room-stats] [data-stat="water"]').innerText(),
      /^3 L\s+given today.* over 8 shots$/,
    );
  });
  await check("stale probe is unavailable in zone diagnostics, with its age", async () => {
    const probe = "sensor.crop_steering_f1_vwc_zone_1";
    states[probe].last_updated = "2020-01-01T00:00:00Z";
    await page.getByRole("button", { name: "Refresh controller data" }).click();
    await openSection("Insights");
    // Insights › Zone ends with every zone's probes, over them which one is not reading.
    const probes = page.locator("[data-probes]");
    await visible(probes.getByRole("heading"));
    const cell = (zone, column) =>
      probes
        .locator("tbody tr")
        .filter({ hasText: `Zone ${zone}` })
        .locator(`[data-label="${column}"]`)
        .innerText();
    // Zone 1's moisture is stale and its EC is down. Zone 2's both report.
    assert.equal(await cell(1, "Moisture"), "Not reading");
    assert.equal(await cell(1, "EC"), "Not reading");
    assert.match(await cell(1, "Last reading"), /^\d+ d ago$/);
    assert.equal(await cell(2, "Moisture"), "56%");
    assert.equal(await cell(2, "EC"), "3 mS/cm");
    assert.equal(await probes.getByRole("heading").innerText(), "2 probes aren’t reading");
  });
  await check(
    "a room switched to Steering but held says so, on its band and its chip",
    async () => {
      // A grow, 2026-10-19: it said Steering over a room held for a setup change.
      const beat = "sensor.crop_steering_ai_heartbeat";
      const before = states[beat].attributes;
      put(beat, "online", {
        ...before,
        last_beat: new Date().toISOString(),
        setup_pending: "Setup change waiting (taken on while watering is off)",
      });
      await page.goto(`${base}/dashboard.html?room=room:#/overview`, { waitUntil: "networkidle" });
      const runs = page.locator(".band-runs");
      await visible(runs);
      assert.equal(await runs.getAttribute("data-held"), "true");
      assert.match(await runs.innerText(), /^Steering, on hold/);
      await visible(
        page.getByRole("heading", { name: /^Flower 2 (is on hold|isn’t being watered)$/ }),
      );
      const chip = (name) =>
        page
          .locator("nav.room-chips .room-chip")
          .filter({ has: page.getByText(name, { exact: true }) });
      assert.equal(await chip("Flower 2").getAttribute("data-tone"), "stopped");
      assert.notEqual(await chip("Flower 1").getAttribute("data-tone"), "stopped");
      // Taken on: plain Steering again.
      put(beat, "online", { ...before, last_beat: new Date().toISOString() });
      await page.reload({ waitUntil: "networkidle" });
      await visible(runs);
      assert.equal(await runs.getAttribute("data-held"), null);
      assert.match(await runs.innerText(), /^Steering on Today’s targets/);
      await chooseRoom("Flower 1"); // where the checks below look
    },
  );
  await check("a valve that didn't switch off is a fault, not a shot with time to go", async () => {
    // CS-301: the valve still reads on, so on the record it looks like a shot. Counted down as one, it
    // would read as nearly done, over the notice that says it is stuck.
    const beat = "sensor.crop_steering_ai_heartbeat",
      config = "sensor.crop_steering_engine_config",
      valve = "switch.zone_1_valve";
    const before = { beat: states[beat].attributes, config: states[config].attributes };
    put("number.crop_steering_lights_on_hour", 0, { min: 0, max: 23, step: 1 });
    put("number.crop_steering_lights_off_hour", 23, { min: 0, max: 23, step: 1 });
    put(config, "ready", { ...before.config, valves: { 1: valve, 2: "switch.zone_2_valve" } });
    put("switch.zone_2_valve", "off");
    put(valve, "on");
    const opened = new Date(Date.now() - 70_000).toISOString();
    Object.assign(states[valve], { last_changed: opened, last_updated: opened });
    const overview = async (extra) => {
      put(beat, "online", { ...before.beat, last_beat: new Date().toISOString(), ...extra });
      await page.goto(`${base}/dashboard.html?room=room:#/overview`, { waitUntil: "networkidle" });
      await page.reload({ waitUntil: "networkidle" }); // the same address again loads nothing afresh
    };
    const row = page.locator('[data-zone-row="1"]');
    await overview({
      hardware_fault: "hardware fault (CS-301): zone 1 shot end: switch.zone_1_valve still read ON",
    });
    const band = page.locator('[data-room-status="room:"]');
    await visible(page.getByRole("heading", { name: "Flower 2 isn’t being watered", level: 1 }));
    await visible(row.getByText("its valve is open"));
    assert.match(await band.innerText(), /switch\.zone_1_valve still read ON/);
    assert.doesNotMatch(await band.innerText(), /to go|so far/);
    assert.equal(await band.locator(".shot-bar").count(), 0);
    // The same valve with nothing wrong is a shot.
    await overview({});
    await visible(page.getByRole("heading", { name: "Flower 2 is watering Zone 1", level: 1 }));
    await visible(row.getByText("a shot is running"));
    assert.match(await band.innerText(), /to go|so far/);
    for (const id of [
      valve,
      "switch.zone_2_valve",
      "number.crop_steering_lights_on_hour",
      "number.crop_steering_lights_off_hour",
    ])
      delete states[id];
    put(config, "ready", before.config);
    await page.reload({ waitUntil: "networkidle" });
    await chooseRoom("Flower 1"); // where the checks below look
  });
  await check(
    "authentication failure preserves explicit offline state and disables writes",
    async () => {
      failStates = true;
      await page.getByRole("button", { name: "Refresh controller data" }).click();
      await visible(
        page.locator(".connection-banner").getByText("Can’t reach Home Assistant", { exact: true }),
      );
      await openSection("Overview");
      // Beside the rooms it says offline, with when the last data came. Each room's word, and the
      // reservoir's number, are the last known ones.
      const status = page.locator('.page-utilities .live-status[data-connection="offline"]');
      await visible(status);
      assert.match(await status.innerText(), /^Offline, last \d{1,2}:\d{2}.* \(.+ ago\)$/);
      for (const word of await page.locator("nav.room-chips .room-chip small").allInnerTexts())
        assert.match(word, /^Last known: /);
      assert.match(
        await page.locator('[data-stat="reservoir"]').innerText(),
        /the reservoir’s level isn’t set up \(last known\)/,
      );
      await openSection("Strategy");
      assert.equal(await field("p1_target_vwc").isDisabled(), true);
      assert.equal(await page.locator(".demo-banner").count(), 0);
      await page.screenshot({
        path: path.join(out, "live-disconnected.png"),
        fullPage: true,
      });
    },
  );
  await check("empty HA response clears stale room controls with useful empty state", async () => {
    failStates = false;
    noEntities = true;
    await page.getByRole("button", { name: "Refresh controller data" }).click();
    await openSection("Overview");
    await visible(page.getByRole("heading", { level: 1 }));
    await visible(page.getByRole("heading", { name: "No zones discovered", exact: true }));
    // No room is left to pick: the room chips offer no stale one.
    assert.equal(await page.locator("nav.room-chips, button.room-chip").count(), 0);
  });
  await check(
    "a named room stays distinct from default and unsupported tools cannot misroute",
    async () => {
      noEntities = false;
      const prefix = "f2_",
        flag = "switch.crop_steering_f2_engine_enabled";
      put("sensor.crop_steering_f2_engine_config", "ready", {
        prefix,
        slug: "f2",
        num_zones: 1,
        friendly_name: "Named room engine config",
        enable_flag: flag,
      });
      put(flag, "on");
      put("sensor.crop_steering_f2_ai_heartbeat", "online", { enable_flag: flag });
      put("switch.crop_steering_f2_zone_1_enabled", "on");
      put("sensor.crop_steering_f2_zone_1_phase", "P2");
      put("sensor.crop_steering_f2_vwc_zone_1", 60, { unit_of_measurement: "%" });
      put("sensor.crop_steering_f2_ec_zone_1", 3, { unit_of_measurement: "mS/cm" });
      put("number.crop_steering_f2_zone_1_p2_vwc_threshold", 50, {
        min: 10,
        max: 90,
        step: 1,
        unit_of_measurement: "%",
      });
      await page.goto(`${base}/dashboard.html?room=room:f2_#/strategy`, {
        waitUntil: "networkidle",
      });
      assert.equal(await currentRoom(), "Named room");
      await visible(
        page.locator('input[id="setting-number.crop_steering_f2_zone_1_p2_vwc_threshold"]'),
      );
      await page.goto(`${base}/dashboard.html?room=room:f2_#/help`, { waitUntil: "networkidle" });
      await chooseRoom("Flower 2");
      await visible(page.getByRole("heading", { level: 1, name: "Help", exact: true }));
      assert.equal(new URL(page.url()).hash, "#/help");
      assert.equal(await currentRoom(), "Flower 2");
      assert.equal(new URL(page.url()).searchParams.get("room"), "room:");
    },
  );
  await check("what's new: an update shows it once, and the integration is told", async () => {
    // Every check above ran against an integration without What's new: no window, no error.
    const dialog = page.getByRole("dialog", { name: "What’s new in PHASE Control", exact: true });
    assert.equal(await dialog.count(), 0);
    whatsNew = {
      version: "2.25.0",
      seen: "2.24.0",
      releases: [
        { version: "2.25.0", date: "2026-10-05", items: ["Each zone says what it waits for."] },
        { version: "2.24.0", date: "2026-09-26", items: ["Bug fixes and improvements."] },
      ],
    };
    const told = () =>
      calls.filter((call) => call.path.startsWith("/api/services/crop_steering/whats_new_seen"));
    await page.goto(`${base}/dashboard.html?room=room:f1_#/overview`, { waitUntil: "networkidle" });
    await visible(dialog);
    assert.deepEqual(
      (await dialog.locator("section h3").allInnerTexts()).map((text) => text.split("\n")[0]),
      ["2.25.0"],
    );
    // Told as it opens, with the installed version, over the REST call the integration answers.
    assert.deepEqual(told(), [
      { path: "/api/services/crop_steering/whats_new_seen?return_response", version: "2.25.0" },
    ]);
    await dialog.getByRole("button", { name: "Got it", exact: true }).click();
    await page.reload({ waitUntil: "networkidle" });
    await page.waitForTimeout(300);
    assert.equal(await dialog.count(), 0, "the next visit, by anyone, does not show it again");
    assert.equal(told().length, 1);
    whatsNew = null;
  });
  await check(
    "phone notifications: an older integration says so, and a save and a test go to the integration",
    async () => {
      // Every check above ran against an integration without phone notifications.
      await page.goto(`${base}/dashboard.html?room=room:f1_#/settings`, {
        waitUntil: "networkidle",
      });
      // The card of settings for every room, where the phones are.
      const section = page.getByRole("region", { name: "For every room", exact: true });
      await visible(
        section.getByText(/^Choosing phones here needs the updated PHASE Control integration\./),
      );
      assert.equal(await section.locator('[data-setting^="phone"]').getByRole("group").count(), 0);
      // An integration with them, which no phone has been chosen in, and whose controller app has
      // sent no phone of its own yet.
      phones = {
        refuse: false,
        settings: {
          level: "everything",
          phones: [],
          critical: false,
          vitals: true,
          vitals_sticky: false,
          app_phone: null,
          choices: [
            { service: "notify.mobile_app_pixel_8", name: "Pixel 8", os: "Android" },
            { service: "notify.mobile_app_iphone_15", name: "iPhone 15", os: "iOS" },
          ],
        },
      };
      publishPhones();
      const before = calls.length;
      try {
        await page.reload({ waitUntil: "networkidle" });
        await visible(
          section.getByText(
            /^None chosen\. Until one is, notifications go to the Notification service/,
          ),
        );
        // No phone to send a test to.
        const test = section.getByRole("button", { name: "Send a test", exact: true });
        assert.equal(await test.isDisabled(), true);
        const phone = (name, pressed) =>
          section
            .getByRole("group", { name: "Phones", exact: true })
            .getByRole("button", { name: new RegExp(`^${name}`), pressed });
        await phone("Pixel 8", false).click();
        await visible(phone("Pixel 8", true));
        // A refusal is said under the setting changed, which stays as it was.
        phones.refuse = true;
        const level = section.getByRole("group", { name: "What goes to them", exact: true });
        await level.getByRole("button", { name: "Off", exact: true }).click();
        await visible(
          section.getByRole("alert").filter({ hasText: /could not complete that \(500\)/ }),
        );
        await visible(
          level.getByRole("button", { name: "Everything", exact: true, pressed: true }),
        );
        phones.refuse = false;
        // A test says the phones it went to, and Home Assistant's reason for one it didn't.
        await phone("iPhone 15", false).click();
        await visible(phone("iPhone 15", true));
        await test.click();
        await visible(section.getByRole("status").filter({ hasText: "Sent to Pixel 8." }));
        await visible(
          section.getByRole("alert").filter({
            hasText:
              "Not sent to iPhone 15. Home Assistant said “Device not registered for push notifications”.",
          }),
        );
        const save = "/api/services/crop_steering/phone_notifications_save?return_response";
        assert.deepEqual(
          calls.slice(before).map(({ path, ...data }) => [path, data]),
          [
            [save, { phones: ["notify.mobile_app_pixel_8"] }],
            [save, { level: "off" }],
            [save, { phones: ["notify.mobile_app_pixel_8", "notify.mobile_app_iphone_15"] }],
            ["/api/services/crop_steering/phone_test?return_response", {}],
          ],
        );
      } finally {
        phones = null;
        for (const entity of Object.values(states)) delete entity.attributes.phone_notifications;
        calls.splice(before);
      }
    },
  );
  await check("explicit missing room never falls through to default controls", async () => {
    await page.goto(`${base}/dashboard.html?room=missing-room#/strategy`, {
      waitUntil: "networkidle",
    });
    assert.equal(await currentRoom(), "");
    assert.equal(await page.locator('input[type="number"]').count(), 0);
  });
  assert.deepEqual(errors, []);
  console.log(`PASS ${checks.length} mocked HA workflow groups.`);
} catch (error) {
  console.error(error);
  await page
    .screenshot({ path: path.join(out, "live-failure.png"), fullPage: true })
    .catch(() => {});
  process.exitCode = 1;
} finally {
  await writeFile(
    path.join(out, "live-verification.json"),
    JSON.stringify({ checks, calls, errors }, null, 2),
  );
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}
