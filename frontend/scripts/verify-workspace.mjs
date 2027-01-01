/** Independent compiled-workspace browser contracts. All actions remain isolated demo/fixtures. */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import AxeBuilder from "@axe-core/playwright";
import { fitsWidth } from "./fits-width.mjs";
import { settled } from "./settled.mjs";
import {
  chooseRoom,
  confirm,
  currentRoom as current,
  openSection,
  openView,
  runRoom,
  saveBand,
} from "./shell.mjs";
const out = fileURLToPath(new URL("../../output/playwright/", import.meta.url));
await mkdir(out, { recursive: true });
// CI must exercise the checked-out artifact without relying on a developer's server.
let server;
let url = process.env.WORKSPACE_URL;
if (!url) {
  const dashboard = await readFile(
    new URL("../../addons/f2_control/www/public/dashboard.html", import.meta.url),
  );
  server = createServer((req, res) => {
    const pathname = new URL(req.url, "http://localhost").pathname;
    if (pathname !== "/" && pathname !== "/dashboard.html") {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
    res.end(dashboard);
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  server.unref();
  url = `http://127.0.0.1:${server.address().port}/dashboard.html?demo=1`;
}
const origin = new URL(url).origin;
const browser = await chromium.launch({
  headless: true,
  ...(process.platform === "win32" ? { channel: "chrome" } : {}),
});
const context = await browser.newContext({
  viewport: { width: 1440, height: 1000 },
  acceptDownloads: true,
});
// Follows the device's colour scheme, as the dashboard did by default before it defaulted to light.
await context.addInitScript(() => {
  if (!localStorage.getItem("irrigation-theme")) localStorage.setItem("irrigation-theme", "auto");
});
const forbidden = [],
  pageErrors = [],
  checks = [],
  accessibility = [];
await context.route("**/*", (route) => {
  const u = new URL(route.request().url());
  if (u.origin !== origin || u.pathname.startsWith("/api/")) {
    forbidden.push(u.origin + u.pathname);
    return route.abort();
  }
  return route.continue();
});
const page = await context.newPage();
page.setDefaultTimeout(10000);
page.on("dialog", (dialog) => dialog.accept());
page.on("pageerror", (e) => pageErrors.push(e.message));
async function visible(locator) {
  await locator.waitFor({ state: "visible", timeout: 10000 });
}
let freshId = 0;
async function fresh(route) {
  const target = new URL(url);
  target.searchParams.set("verification", String(++freshId));
  target.hash = "/" + route;
  await page.goto(target.toString(), { waitUntil: "networkidle" });
}
/** A section, by its short name in the top bar: Overview, Strategy, Insights, Feed, Settings, Help. */
const navigate = (label, target = page) => openSection(target, label);
async function navigateSchedule(target = page) {
  await navigate("Strategy", target);
  await openView(target, "Schedule");
}
async function navigateSetup(target = page) {
  await navigate("Settings", target);
  await openView(target, "Rooms & hardware");
}
const currentRoom = (target = page) => current(target);
/** The Overview's heading, which starts with the room's name and says what it is doing. */
function overviewHeading(name, target = page) {
  return target
    .locator("[data-room-status]")
    .getByRole("heading", { level: 1, name: new RegExp(`^${name} `) });
}
/** Save and Discard at the foot of the screen, there while something isn't saved. */
const save = (target = page) => saveBand(target).getByRole("button", { name: "Save", exact: true });
const discard = (target = page) =>
  saveBand(target).getByRole("button", { name: "Discard", exact: true });
/** A group of settings that is shut away, opened: a zone ("zone-1") or the reservoir. */
async function openGroup(id, target = page) {
  const group = target.locator(`[data-setup-group="${id}"]`);
  if ((await group.getAttribute("open")) === null) await group.locator(":scope > summary").click();
  return group;
}
async function exported() {
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export", exact: true }).click();
  return JSON.parse(await readFile(await (await download).path(), "utf8")).plan;
}
function block(plan, zone, day) {
  return plan.zones
    .find((z) => z.zone_id === zone)
    .schedule.find((s) => day >= s.start_day && day <= s.end_day);
}
/** A week's or a day's balance on the grid, by the words it is read out with. */
const dayCell = (zone, unit) =>
  page.getByRole("textbox", {
    name: `Zone ${zone}, ${unit}, steering balance percent generative`,
    exact: true,
  });
async function setBalance(value) {
  await page.locator("#steering-balance").fill(String(value));
}
async function noOverflow() {
  await fitsWidth(page, "Document overflow");
}
async function axe(label) {
  await settled(page);
  const result = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  accessibility.push({ label, violations: result.violations });
  assert.deepEqual(
    result.violations.map((v) => v.id),
    [],
    label + " axe",
  );
}
async function check(name, run) {
  try {
    await run();
    checks.push({ name, status: "pass" });
    console.log("PASS " + name);
  } catch (e) {
    checks.push({ name, status: "fail", error: e.stack });
    console.error("FAIL " + name + ": " + e.message);
    await page.screenshot({
      path: out + "workspace-failure-" + checks.length + ".png",
      fullPage: true,
    });
  }
}
/** Watering off: the room put to Watching only (the engine switch off). */
async function pause() {
  await navigate("Overview");
  await visible(page.locator("[data-change-mode]"));
  if ((await page.locator(".band-runs").getAttribute("data-mode")) === "steering")
    await runRoom(page, "Watching only");
}
async function saveSetup(target = page) {
  await save(target).click();
  await visible(target.getByRole("dialog", { name: /^Save / }));
  await confirm(target, "Save");
}
/** Mocked live Home Assistant with one room, so a check can read the exact setup_save payload.
 * `calls` records every service the page reached, which is how "never actuates" is proven. */
async function liveSetup(run) {
  const live = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const calls = [];
  const stamp = new Date().toISOString();
  const entity = (entity_id, state, attributes = {}) => ({
    entity_id,
    state,
    attributes,
    last_updated: stamp,
    last_changed: stamp,
  });
  const states = [
    entity("sensor.crop_steering_f1_engine_config", "ready", {
      prefix: "f1_",
      slug: "f1",
      num_zones: 1,
      friendly_name: "Flower 1 engine config",
      enable_flag: "switch.crop_steering_f1_engine_enabled",
    }),
    entity("switch.crop_steering_f1_engine_enabled", "off"),
  ];
  const room = {
    entry_id: "sizing-fixture-entry",
    revision: 1,
    room_name: "Flower 1",
    prefix: "f1_",
    slug: "f1",
    active: true,
    num_zones: 1,
    active_zone_ids: [1],
    zones: [
      {
        id: 1,
        name: "Zone 1",
        active: true,
        valve: "switch.fixture_valve",
        vwc_sensors: [],
        ec_sensors: [],
        plant_count: 12,
        substrate_volume: 6,
        drippers_per_plant: 1,
        dripper_flow_rate: 4,
      },
    ],
    hardware: {},
    safety: { ready: true, blockers: [] },
  };
  await live.addInitScript(() =>
    localStorage.setItem("hassTokens", JSON.stringify({ access_token: "sizing-fixture-token" })),
  );
  await live.route("**/*", (route) => {
    const req = route.request(),
      u = new URL(req.url());
    if (u.origin !== origin) {
      forbidden.push(u.origin + u.pathname);
      return route.abort();
    }
    if (!u.pathname.startsWith("/api/")) return route.continue();
    const reply = (data, status = 200) =>
      route.fulfill({ status, contentType: "application/json", body: JSON.stringify(data) });
    if (u.pathname === "/api/states") return reply(states);
    const action = u.pathname.split("/").at(-1),
      data = req.postDataJSON();
    calls.push({ action, data });
    if (action === "setup_read")
      return reply({
        service_response: {
          api_version: 1,
          capabilities: { create: true, save: true, remove: true, stable_zone_ids: true },
          rooms: [room],
          candidates: [],
          limits: { max_zones: 24 },
        },
      });
    if (action === "setup_save") {
      Object.assign(room, { zones: data.zones, revision: room.revision + 1 });
      return reply({ changed_states: [], service_response: room });
    }
    return reply({ message: "The sizing fixture has no such service" }, 400);
  });
  const lp = await live.newPage();
  lp.setDefaultTimeout(10000);
  lp.on("pageerror", (e) => pageErrors.push(e.message));
  try {
    await lp.goto(origin + "/dashboard.html?room=room:f1_#/setup");
    await visible(lp.locator("#room-name"));
    assert.equal(
      await lp.locator("#room-plumbing").count(),
      0,
      "An integration that does not report the plumbing capability must not be asked about it",
    );
    await run(lp, calls);
    assert.deepEqual(
      // The dashboard asks once per visit whether there is anything new to show: not the helpers.
      [...new Set(calls.map((call) => call.action))].filter((a) => a !== "whats_new_get").sort(),
      ["setup_read", "setup_save"],
      "Sizing helpers must reach no service except reading and saving the setup",
    );
  } finally {
    await live.close();
  }
}
const savedZone = (calls) => calls.findLast((call) => call.action === "setup_save").data.zones[0];
try {
  await check(
    "Planning slider changes both plotted VWC and EC; exact day and week edits preserve neighboring days and other zones",
    async () => {
      await fresh("grow-plan");
      await visible(page.locator("#steering-balance"));
      await page.getByRole("button", { name: "Days", exact: true }).click();
      await dayCell(1, "day 16").click();
      const initial = await exported(),
        oldVwc = await page.locator('[data-planning-line="vwc"]').getAttribute("d"),
        oldEc = await page
          .locator('[data-planning-line="ec"]')
          .evaluateAll((es) => es.map((e) => e.getAttribute("d")));
      await setBalance(90);
      assert.notEqual(await page.locator('[data-planning-line="vwc"]').getAttribute("d"), oldVwc);
      assert.notDeepEqual(
        await page
          .locator('[data-planning-line="ec"]')
          .evaluateAll((es) => es.map((e) => e.getAttribute("d"))),
        oldEc,
      );
      let plan = await exported();
      assert.equal(block(plan, 1, 16).bias, 90);
      assert.equal(block(plan, 1, 15).bias, block(initial, 1, 15).bias);
      assert.equal(block(plan, 1, 17).bias, block(initial, 1, 17).bias);
      assert.deepEqual(plan.zones[1], initial.zones[1]);
      await page.getByRole("button", { name: "Weeks", exact: true }).click();
      await setBalance(30);
      plan = await exported();
      for (let d = 15; d <= 21; d++) assert.equal(block(plan, 1, d).bias, 30);
      assert.equal(block(plan, 1, 14).bias, 20);
      assert.equal(block(plan, 1, 22).bias, 70);
      await page.screenshot({ path: out + "workspace-grow-planner.png", fullPage: true });
    },
  );
  await check(
    "Typing a balance into a grid cell updates that cell and the slider; preview, Esc, rejection, arrows and Mixed weeks",
    async () => {
      await fresh("grow-plan");
      await visible(page.locator("#steering-balance"));
      const initial = await exported();
      const cell = dayCell;
      const panel = page.locator(".schedule-week");
      const message = page.locator("#plan-cell-message");
      // The week in progress says how the zone reads now.
      await cell(1, "week 3").click();
      assert.match(
        await panel.innerText(),
        /It reads [\d.]+% and [\d.]+ mS\/cm now, with [\d.]+ L given today\./,
      );
      // Week 5 is days 29–35, inside the demo's 70% block for days 15–35.
      await cell(1, "week 5").click();
      await page.keyboard.type("55");
      assert.match(await panel.innerText(), /Showing 55%, where it’s 70% now\. Enter sets it/);
      // The table shows the page's own interpolation: P1 59 → 57 % VWC at 55% is 58, now 57.5.
      const p1 = panel.locator("tr").filter({ hasText: "Peak VWC target" });
      assert.equal((await p1.locator(".ends-at").innerText()).trim(), "58");
      assert.match(await p1.innerText(), /% VWC\s+59\s+57\.5\s+58\s+57/);
      assert.match(await panel.innerText(), /P3 dryback target\s+% below peak/);
      assert.equal(
        await page.locator("#steering-balance").inputValue(),
        "70",
        "Typing applies nothing",
      );
      await page.keyboard.press("Escape");
      assert.equal(await cell(1, "week 5").inputValue(), "70%");
      await page.keyboard.type("150");
      await page.keyboard.press("Enter");
      assert.equal(await cell(1, "week 5").getAttribute("aria-invalid"), "true");
      assert.match(await message.innerText(), /^150 is outside 0/);
      await axe("grow-plan-cell-invalid");
      await page.keyboard.press("Escape");
      await page.keyboard.type("55");
      await page.keyboard.press("Enter");
      assert.equal(await cell(1, "week 5").inputValue(), "55%");
      assert.equal(await page.locator("#steering-balance").inputValue(), "55");
      let plan = await exported();
      for (let d = 29; d <= 35; d++) assert.equal(block(plan, 1, d).bias, 55);
      assert.equal(block(plan, 1, 28).bias, 70);
      assert.equal(block(plan, 1, 36).bias, 40);
      assert.deepEqual(plan.zones.slice(1), initial.zones.slice(1));
      // Both controls edit the same block.
      await setBalance(65);
      assert.equal(await cell(1, "week 5").inputValue(), "65%");
      // Arrows move between cells, and leaving a cell applies what was typed there.
      await cell(1, "week 5").click();
      await page.keyboard.press("ArrowRight");
      await page.keyboard.type("45");
      await page.keyboard.press("ArrowDown");
      assert.equal(await cell(1, "week 6").inputValue(), "45%");
      assert.equal(
        await page.evaluate(() => document.activeElement?.getAttribute("aria-label")),
        "Zone 2, week 6, steering balance percent generative",
      );
      await page.keyboard.type("4.5");
      await page.keyboard.press("Tab");
      assert.equal(
        await page.evaluate(() => document.activeElement?.getAttribute("aria-label")),
        "Zone 2, week 7, steering balance percent generative",
      );
      assert.match(await message.innerText(), /Zone 2, week 6: “4\.5” wasn[’']t set/);
      assert.equal(await cell(2, "week 6").inputValue(), "40%");
      // A day edit makes week 3 Mixed; one entry then sets exactly its seven days.
      await page.getByRole("button", { name: "Days", exact: true }).click();
      await cell(1, "day 16").click();
      await page.keyboard.type("90");
      await page.keyboard.press("Enter");
      await page.getByRole("button", { name: "Weeks", exact: true }).click();
      assert.equal(await cell(1, "week 3").inputValue(), "");
      assert.equal(await cell(1, "week 3").getAttribute("placeholder"), "Mixed");
      await cell(1, "week 3").click();
      await page.keyboard.type("30");
      await page.keyboard.press("Enter");
      plan = await exported();
      for (let d = 15; d <= 21; d++) assert.equal(block(plan, 1, d).bias, 30);
      assert.equal(block(plan, 1, 14).bias, 20);
      assert.equal(block(plan, 1, 22).bias, 70);
      await page.emulateMedia({ colorScheme: "dark" });
      await page.waitForFunction(() => document.documentElement.classList.contains("dark"));
      await cell(1, "week 4").click();
      await page.keyboard.type("5");
      await axe("grow-plan-cell-dark");
      await page.emulateMedia({ colorScheme: "light" });
    },
  );
  await check(
    "Planner draft guards navigation, hash changes, browser back and selected room; keep editing preserves draft",
    async () => {
      await fresh("grow-plan");
      await visible(page.locator("#steering-balance"));
      await setBalance(83);
      await openView(page, "Today");
      await visible(page.getByRole("heading", { name: "Discard unsaved workspace changes?" }));
      await page.getByRole("button", { name: "Keep editing" }).click();
      assert.equal(new URL(page.url()).hash, "#/grow-plan");
      assert.equal(await page.locator("#steering-balance").inputValue(), "83");
      await navigate("Overview");
      await visible(page.getByRole("heading", { name: "Discard unsaved workspace changes?" }));
      await page.getByRole("button", { name: "Keep editing" }).click();
      assert.equal(await page.locator("#steering-balance").inputValue(), "83");
      await page.evaluate(() => (location.hash = "/water"));
      await visible(page.getByRole("heading", { name: "Discard unsaved workspace changes?" }));
      await page.getByRole("button", { name: "Keep editing" }).click();
      assert.equal(new URL(page.url()).hash, "#/grow-plan");
      assert.equal(await currentRoom(), "Flower 2");
      await page.locator("nav.room-chips .room-chip", { hasText: "Flower 1" }).click();
      await visible(page.getByRole("heading", { name: "Discard unsaved workspace changes?" }));
      await page.getByRole("button", { name: "Keep editing" }).click();
      assert.equal(await currentRoom(), "Flower 2", "Keep editing stays in the room");
      await navigate("Overview");
      await page.getByRole("button", { name: "Discard and continue" }).click();
      await visible(overviewHeading("Flower 2"));
      await navigateSchedule();
      assert.notEqual(await page.locator("#steering-balance").inputValue(), "83");
      await setBalance(81);
      await page.goBack();
      await visible(page.getByRole("heading", { name: "Discard unsaved workspace changes?" }));
      await page.getByRole("button", { name: "Keep editing" }).click();
      assert.equal(await page.locator("#steering-balance").inputValue(), "81");
    },
  );
  await check(
    "Endpoint profile edits, duplicate, local curve handle and save/arm/disarm lifecycle",
    async () => {
      await fresh("grow-plan");
      await visible(page.locator("#steering-balance"));
      await page.getByRole("button", { name: "Edit the endpoints", exact: true }).click();
      await page.getByRole("button", { name: "Duplicate profile" }).click();
      await page.locator("#profile-name").fill("Verification profile");
      await page.locator("#vegetative-p1_target_vwc").fill("66");
      await page.locator("#generative-p1_target_vwc").fill("62");
      await page.getByRole("button", { name: "Close the endpoints", exact: true }).click();
      const handle = page.getByRole("slider", { name: "Maintenance shot when below", exact: true });
      const before = Number(await handle.getAttribute("aria-valuenow"));
      await handle.focus();
      await handle.press("ArrowUp");
      assert.ok(Number(await handle.getAttribute("aria-valuenow")) > before);
      const plan = await exported(),
        profile = plan.profiles.find((p) => p.name === "Verification profile");
      assert.equal(profile.vegetative.p2_vwc_threshold, profile.generative.p2_vwc_threshold);
      assert.equal(profile.vegetative.p1_target_vwc, 66);
      await save().click();
      const review = page.getByRole("dialog", { name: "Save this schedule?", exact: true });
      await visible(review);
      assert.match(await review.innerText(), /Flower 2 only/);
      await confirm(page, "Save");
      // Saved, the same place at the foot of the screen has Arm, and Disarm once it is armed.
      const status = page.getByRole("region", { name: "Schedule status", exact: true });
      const arm = status.getByRole("button", { name: "Arm schedule", exact: true });
      await visible(arm);
      assert.equal(await arm.isEnabled(), true);
      await arm.click();
      await confirm(page, "Arm it");
      const disarm = status.getByRole("button", { name: "Disarm", exact: true });
      await visible(disarm);
      await visible(status.getByText("This schedule is armed", { exact: true }));
      assert.equal(await page.locator("#steering-balance").isDisabled(), true);
      const gridCell = dayCell(1, "week 2");
      assert.equal(await gridCell.isEditable(), false, "An armed plan's grid is read only");
      await disarm.click();
      await confirm(page, "Disarm it");
      await visible(arm);
      assert.equal(await page.locator("#steering-balance").isEnabled(), true);
      assert.equal(await gridCell.isEditable(), true);
    },
  );
  await check(
    "Setup room-change discard resets selected configuration and stale draft",
    async () => {
      await fresh("setup");
      await visible(page.locator("#room-name"));
      await page.locator("#room-name").fill("Must be discarded");
      await page.locator("nav.room-chips .room-chip", { hasText: "Flower 1" }).click();
      await visible(page.getByRole("heading", { name: "Discard unsaved workspace changes?" }));
      await page.getByRole("button", { name: "Discard and continue" }).click();
      await page.waitForFunction(() => document.querySelector("#room-name")?.value === "Flower 1");
      assert.equal(await currentRoom(), "Flower 1");
    },
  );
  await check(
    "Setup maps a new zone, saves sizing, archives/restores the stable zone ID, and retains other room mappings",
    async () => {
      await fresh("grow-plan");
      await visible(page.locator("#steering-balance"));
      await pause();
      await navigateSetup();
      await visible(page.locator("#room-name"));
      await page.getByRole("button", { name: "Add zone", exact: true }).click();
      await openGroup("zone-4");
      await page.getByRole("button", { name: "Map Zone 4 valve", exact: true }).click();
      await page
        .getByRole("textbox", { name: "Search Zone 4 valve entities" })
        .fill("switch.demo_spare_1");
      await page.locator(".mapping-result").filter({ hasText: "switch.demo_spare_1" }).click();
      await page.getByRole("button", { name: "Map Zone 4 VWC probes", exact: true }).click();
      await page
        .getByRole("textbox", { name: "Search Zone 4 VWC probes entities" })
        .fill("sensor.crop_steering_vwc_zone_1");
      await page
        .locator(".mapping-result")
        .filter({ hasText: "sensor.crop_steering_vwc_zone_1" })
        .click();
      await page.getByRole("button", { name: "Done", exact: true }).click();
      await page.locator("#zone-4-plant_count").fill("12");
      await page.locator("#zone-4-substrate_volume").fill("8");
      await saveSetup();
      assert.equal(await page.locator('input[aria-label="Zone 4 name"]').count(), 1);
      await openGroup("zone-4");
      await page.getByRole("button", { name: "Remove Zone 4", exact: true }).click();
      await saveSetup();
      assert.equal(await page.locator('input[aria-label="Zone 4 name"]').count(), 0);
      const removed = await openGroup("archived-zones");
      await removed.getByRole("button", { name: /^Restore/ }).click();
      await saveSetup();
      assert.equal(await page.locator("#zone-4-plant_count").inputValue(), "12");
      await chooseRoom(page, "Flower 1");
      await page.waitForFunction(() => document.querySelector("#room-name")?.value === "Flower 1");
      assert.equal(await page.locator('input[aria-label="Zone 4 name"]').count(), 0);
      assert.equal(await page.locator("#zone-1-plant_count").inputValue(), "36");
      await chooseRoom(page, "Flower 2");
      await navigateSchedule();
      await visible(page.locator("#steering-balance"));
      await page.getByRole("button", { name: "Match the room’s zones", exact: true }).click();
      assert.equal(
        await page.locator(".grow-zone").filter({ hasText: "Zone 4" }).count(),
        1,
        "A new active setup zone must be configurable in an existing plan",
      );
      await save().click();
      await confirm(page, "Save");
      const synced = await exported();
      assert.equal(synced.zones.length, 4);
    },
  );
  await check(
    "Setup creates a room without actuating equipment, then archives/restores it with stable identifiers",
    async () => {
      await fresh("setup");
      await visible(page.locator("#room-name"));
      await page.getByRole("button", { name: "Add a room", exact: true }).click();
      await page.getByRole("heading", { name: "A new room", exact: true }).waitFor();
      await page.locator("#room-name").fill("Verification room");
      await openGroup("zone-1");
      await page.getByRole("button", { name: "Map Zone 1 valve", exact: true }).click();
      await page
        .getByRole("textbox", { name: "Search Zone 1 valve entities" })
        .fill("switch.demo_spare_2");
      await page.locator(".mapping-result").filter({ hasText: "switch.demo_spare_2" }).click();
      // A new room has to SAY how it is plumbed; nothing is guessed from empty fields.
      const band = saveBand(page);
      await visible(band.getByText(/Choose how this room is plumbed\./));
      assert.ok(await save().isDisabled(), "A room with no plumbing answer can't be saved");
      // "It has a pump" with no pump chosen is the mistake 2.18.0 saved and then ran dry.
      await page.locator("#room-plumbing").selectOption("pump_valves");
      await visible(band.getByText(/plumbed with a pump: choose the pump switch/));
      assert.ok(await save().isDisabled(), "A pumped room with no pump can't be saved");
      await visible(page.getByRole("button", { name: "Map Room pump", exact: true }));
      assert.equal(
        await page.getByRole("button", { name: "Map Main-line valve", exact: true }).count(),
        0,
        "A layout without a main-line valve must not offer one",
      );
      // A one-switch room says so, and is then complete with nothing but its valve.
      await page.locator("#room-plumbing").selectOption("valves_only");
      assert.equal(
        await page.getByRole("button", { name: "Map Room pump", exact: true }).count(),
        0,
      );
      await save().click();
      const review = page.getByRole("dialog", { name: "Save Verification room?", exact: true });
      await visible(review.getByText("Zone valves only"));
      await confirm(page, "Save");
      assert.equal(await page.locator("#room-plumbing").inputValue(), "valves_only");
      assert.equal(await page.locator("#room-name").inputValue(), "Verification room");
      await page.getByRole("button", { name: "Archive room…", exact: true }).click();
      await page
        .getByRole("textbox", { name: "Type the room’s name to confirm" })
        .fill("Verification room");
      await confirm(page, "Archive room");
      await visible(page.getByText("Verification room is archived.", { exact: true }));
      assert.equal(await page.locator("#room-name").inputValue(), "Verification room");
      await page.getByRole("button", { name: "Restore room", exact: true }).click();
      await saveSetup();
      assert.equal(await page.locator("#room-name").inputValue(), "Verification room");
      assert.equal(await page.getByText("Verification room is archived.").count(), 0);
    },
  );
  await check(
    "Setup's review lists only what a save changes, with the whole room folded away",
    async () => {
      await fresh("grow-plan");
      await visible(page.locator("#steering-balance"));
      await pause();
      await navigateSetup();
      await openGroup("zone-1");
      const name = page.locator('input[aria-label="Zone 1 name"]');
      await visible(name);
      const was = await name.inputValue();
      await name.fill("Bench A");
      await save().click();
      const dialog = page.getByRole("dialog", {
        name: "Save this change to Flower 2?",
        exact: true,
      });
      await visible(dialog);
      // What the logbook will record for the save (setup_api.setup_changes), and nothing else.
      assert.deepEqual(await dialog.locator(".setup-changes li").allInnerTexts(), [
        `Zone 1 renamed from “${was}” to “Bench A”`,
      ]);
      const plumbing = dialog.getByText("A pump, a main-line valve, then zone valves");
      assert.equal(await plumbing.isVisible(), false, "The rest of the room starts folded away");
      await dialog.locator(".setup-all > summary").click();
      await visible(plumbing);
      await confirm(page, "Save");
      assert.equal(await name.inputValue(), "Bench A");
    },
  );
  await check(
    "Substrate presets fill the pot volume in litres, show their litres, and never name a pot from its volume",
    async () => {
      await fresh("setup");
      await visible(page.locator("#room-name"));
      await openGroup("zone-1");
      const preset = page.locator("#zone-1-substrate-preset");
      assert.equal(await preset.inputValue(), "custom", "6 L is not a preset");
      const options = await preset.locator("option").allInnerTexts();
      assert.deepEqual(options, [
        "Custom, type its volume",
        "Rockwool 4 in cube · 10 × 10 × 6.5 cm · 0.65 L",
        "Rockwool Hugo · 15 × 15 × 14.2 cm · 3.2 L",
        "Nutrifield 0.9 gal · 15 × 15 × 16 cm · 3.37 L",
        "Nutrifield 1.5 gal · 18 × 18 × 18 cm · 5.8 L",
        "1 gal pot (nominal) · 3.8 L",
        "2 gal pot (nominal) · 7.6 L",
        "3 gal pot (nominal) · 11.4 L",
        "5 gal pot (nominal) · 18.9 L",
        "7 gal pot (nominal) · 26.5 L",
        "5 L pot · 5 L",
        "10 L pot · 10 L",
        "15 L pot · 15 L",
        "20 L pot · 20 L",
      ]);
      await page.getByRole("button", { name: "About pots", exact: true }).first().click();
      await visible(
        page
          .getByText(
            /^Nursery “trade” pots often hold less than their nominal gallons\. Shot sizes/,
          )
          .first(),
      );
      await page.keyboard.press("Escape");
      await axe("setup-sizing-helpers");
      assert.deepEqual(
        await preset.locator("optgroup").evaluateAll((groups) => groups.map((g) => g.label)),
        [
          "Rockwool blocks · volume from dimensions",
          "Nutrifield",
          "Pots · nominal US gallons",
          "Pots · litres",
        ],
      );
      await preset.selectOption("nutrifield-15x15x16");
      assert.equal(await page.locator("#zone-1-substrate_volume").inputValue(), "3.37");
      await preset.selectOption("rockwool-4in");
      assert.equal(await page.locator("#zone-1-substrate_volume").inputValue(), "0.65");
      assert.equal(await preset.inputValue(), "rockwool-4in", "The preset just picked shows");
      await page.locator("#zone-1-substrate_volume").fill("6.5");
      assert.equal(await preset.inputValue(), "custom", "Typing a volume is a custom entry");
      await page.locator("#zone-1-substrate_volume").fill("20");
      assert.equal(await preset.inputValue(), "custom", "A typed volume never names a pot");
      await liveSetup(async (lp, calls) => {
        await openGroup("zone-1", lp);
        await lp.locator("#zone-1-substrate-preset").selectOption("pot-5gal");
        assert.equal(await lp.locator("#zone-1-substrate_volume").inputValue(), "18.9");
        await saveSetup(lp);
        assert.equal(savedZone(calls).substrate_volume, 18.9, "Nominal 5 gal pot is 18.9 L");
        // The panel it was changed in stays open once it is saved.
        await saveBand(lp).waitFor({ state: "detached" });
        const panel = lp.locator('[data-setup-group="zone-1"]');
        assert.equal(await panel.evaluate((item) => item.open), true, "Saving shuts nothing");
        await lp.locator("#zone-1-substrate-preset").selectOption("rockwool-hugo");
        await saveSetup(lp);
        assert.equal(savedZone(calls).substrate_volume, 3.2, "Hugo block is 3.2 L");
        assert.equal(savedZone(calls).dripper_flow_rate, 4, "Other sizing is untouched");
        // Opened again, the saved 3.2 L is as likely a coco bag as a Hugo block: it reads
        // Custom, and Custom chosen by hand stays chosen with the volume as it was.
        await lp.reload({ waitUntil: "networkidle" });
        await openGroup("zone-1", lp);
        const saved = lp.locator("#zone-1-substrate-preset");
        await visible(saved);
        assert.equal(await saved.inputValue(), "custom", "3.2 L is not read as a Hugo block");
        await saved.selectOption("rockwool-hugo");
        assert.equal(await saved.inputValue(), "rockwool-hugo");
        await saved.selectOption("custom");
        assert.equal(await saved.inputValue(), "custom", "Custom stays chosen");
        assert.equal(await lp.locator("#zone-1-substrate_volume").inputValue(), "3.2");
      });
    },
  );
  await check("An entity's reading in the picker shows at most three decimals", async () => {
    await fresh("setup");
    await visible(page.locator("#room-name"));
    await openGroup("zone-1");
    await page.getByRole("button", { name: "Map Zone 1 EC probes", exact: true }).click();
    await page
      .getByRole("textbox", { name: "Search Zone 1 EC probes entities" })
      .fill("estimated pwec");
    const reading = page
      .locator(".mapping-result")
      .filter({ hasText: "sensor.demo_substrate_estimated_pwec" })
      .locator(".mapping-reading");
    assert.equal((await reading.innerText()).split("\n")[0], "0.639");
    await page.keyboard.press("Escape");
  });
  await check("The EC picker asks for pore-water EC, and lists it before bulk EC", async () => {
    // A probe gives a raw conductivity, a bulk EC and an estimated pwEC, and they differ a lot. The EC
    // targets are pwEC. The picker said nothing and listed the bulk ones first.
    await fresh("setup");
    await visible(page.locator("#room-name"));
    await openGroup("zone-1");
    const map = page.getByRole("button", { name: "Map Zone 1 EC probes", exact: true });
    const hint = page.locator(`[id="${await map.getAttribute("aria-describedby")}"]`);
    assert.match(await hint.innerText(), /Pore-water EC \(pwEC\), not bulk EC\.$/);
    await map.click();
    const dialog = page.getByRole("dialog");
    assert.match(
      await dialog.innerText(),
      /Pore-water EC \(pwEC\) is what the EC targets are written in/,
    );
    const names = await dialog.locator(".mapping-result strong").allInnerTexts();
    assert.equal(names[0], "Demo Substrate Estimated pwEC");
    const others = names.filter((name) => /\bEC\b/.test(name) && !/Bulk|pwEC/.test(name));
    assert.ok(others.length > 0, "the zones' own EC probes are offered too");
    const after = Math.max(...others.map((name) => names.indexOf(name)));
    for (const name of ["Demo Substrate Bulk EC", "Demo Substrate Conductivity"])
      assert.ok(names.indexOf(name) > after, `${name} comes after every other EC`);
    await page.keyboard.press("Escape");
  });
  await check(
    "Schedule and setup are accessible and fit 390px with keyboard reachable mappings",
    async () => {
      await fresh("grow-plan");
      await visible(page.locator("#steering-balance"));
      await axe("grow-plan-desktop");
      await page.setViewportSize({ width: 390, height: 844 });
      await noOverflow();
      await page.locator("#steering-balance").focus();
      await page.locator("#steering-balance").press("ArrowRight");
      await page.screenshot({ path: out + "workspace-grow-mobile.png", fullPage: true });
      await axe("grow-plan-mobile");
      await fresh("setup");
      await visible(page.locator("#room-name"));
      await noOverflow();
      await axe("setup-mobile");
      await openGroup("zone-1");
      await noOverflow();
      await page.getByRole("button", { name: "Map Zone 1 VWC probes", exact: true }).click();
      await page.getByRole("textbox", { name: "Search Zone 1 VWC probes entities" }).fill("vwc");
      await noOverflow();
      await axe("mapping-mobile");
      await page.screenshot({ path: out + "workspace-setup-mobile.png", fullPage: true });
    },
  );
  await check(
    "Strict response-bearing API contract, revision conflict draft retention, and active/stale plan overlay",
    async () => {
      const live = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
      const apiCalls = [],
        states = {};
      let failSave = false,
        deferRead = false,
        releaseRead,
        readStarted;
      const stamp = () => new Date().toISOString();
      const put = (id, state, attributes = {}) =>
        (states[id] = {
          entity_id: id,
          state: String(state),
          attributes,
          last_updated: stamp(),
          last_changed: stamp(),
        });
      const values = {
        dryback_target: 10,
        p1_target_vwc: 64,
        p2_vwc_threshold: 54,
        p1_initial_shot_size: 6,
        p2_shot_size: 4,
        p3_emergency_vwc_threshold: 35,
        p3_emergency_shot_size: 3,
        ec_target_p0: 3,
        ec_target_p1: 3,
        ec_target_p2: 3,
        p0_maximum_wait_time: 120,
        p1_time_between_shots: 15,
        p1_maximum_shots: 8,
      };
      for (const prefix of ["", "f1_"]) {
        const flag = `switch.crop_steering_${prefix}engine_enabled`;
        put(`sensor.crop_steering_${prefix}engine_config`, "ready", {
          prefix,
          slug: prefix ? "f1" : "",
          num_zones: 1,
          friendly_name: prefix ? "Flower 1 engine config" : "Flower 2 engine config",
          enable_flag: flag,
        });
        put(flag, "off");
        put(`sensor.crop_steering_${prefix}controller_heartbeat`, "online", {
          enable_flag: flag,
          last_beat: stamp(),
          strategy_snapshot_version: 1,
        });
        put(`switch.crop_steering_${prefix}zone_1_enabled`, "on");
        put(`sensor.crop_steering_${prefix}zone_1_phase`, "P2");
        put(`sensor.crop_steering_${prefix}zone_1_status`, "monitoring");
        put(`sensor.crop_steering_${prefix}vwc_zone_1`, 55, { unit_of_measurement: "%" });
        put(`sensor.crop_steering_${prefix}ec_zone_1`, 3, { unit_of_measurement: "mS/cm" });
        for (const [key, value] of Object.entries(values))
          put(`number.crop_steering_${prefix}zone_1_${key}`, value, {
            min: 0,
            max: key.includes("time") ? 360 : 100,
            step: 0.1,
          });
      }
      const catalog = Object.fromEntries(
        Object.entries(values).map(([key, value]) => [
          key,
          {
            value,
            min: 0,
            max: key.includes("time") ? 360 : 100,
            step: 0.1,
            unit: key.startsWith("ec_") ? "mS/cm" : "%",
            entity_ids: [`number.crop_steering_f1_zone_1_${key}`],
          },
        ]),
      );
      const document = {
        room_id: "room:f1_",
        revision: 1,
        status: "draft",
        error: null,
        plan: {
          schema_version: 1,
          profiles: [
            {
              id: "fixture-profile",
              name: "Fixture endpoints",
              vegetative: values,
              generative: { ...values, p1_target_vwc: 60, p2_vwc_threshold: 48, ec_target_p2: 4 },
            },
          ],
          zones: [
            {
              zone_id: 1,
              start_date: stamp().slice(0, 10),
              schedule: [{ start_day: 1, end_day: 84, profile_id: "fixture-profile", bias: 50 }],
            },
          ],
        },
        catalog: { 1: catalog },
        active: { grow_day: null, zones: [] },
        capabilities: { strategy_snapshot_version: 1, controller_supported: true },
      };
      const setupRoom = {
        entry_id: "fixture-f1-entry",
        revision: 1,
        room_name: "Flower 1",
        prefix: "f1_",
        slug: "f1",
        active: true,
        num_zones: 1,
        active_zone_ids: [1],
        zones: [
          {
            id: 1,
            name: "Zone 1",
            active: true,
            valve: "switch.fixture_valve",
            vwc_sensors: ["sensor.crop_steering_f1_vwc_zone_1"],
            ec_sensors: ["sensor.crop_steering_f1_ec_zone_1"],
            plant_count: 12,
            substrate_volume: 6,
            drippers_per_plant: 1,
            dripper_flow_rate: 4,
          },
        ],
        hardware: {},
        safety: { ready: true, blockers: [] },
      };
      await live.addInitScript(() =>
        localStorage.setItem(
          "hassTokens",
          JSON.stringify({ access_token: "workspace-fixture-token" }),
        ),
      );
      await live.addInitScript(() => {
        const interval = window.setInterval.bind(window);
        window.setInterval = (handler, ms, ...args) =>
          interval(handler, ms === 20000 ? 200 : ms, ...args);
      });
      await live.route("**/*", async (route) => {
        const req = route.request(),
          u = new URL(req.url());
        if (u.origin !== origin) {
          forbidden.push(u.origin + u.pathname);
          return route.abort();
        }
        if (!u.pathname.startsWith("/api/")) return route.continue();
        const reply = (data, status = 200) =>
          route.fulfill({ status, contentType: "application/json", body: JSON.stringify(data) });
        if (req.headers().authorization !== "Bearer workspace-fixture-token")
          return reply({ message: "Fixture authentication missing" }, 401);
        if (u.pathname === "/api/states") return reply(Object.values(states));
        if (u.pathname.startsWith("/api/history/")) return reply([]);
        const action = u.pathname.split("/").at(-1),
          data = req.postDataJSON();
        apiCalls.push({ action, data });
        if (action === "setup_read")
          return reply({
            service_response: {
              api_version: 1,
              capabilities: { create: true, save: true, remove: true, stable_zone_ids: true },
              rooms: [setupRoom],
              candidates: [],
              limits: { max_zones: 24 },
            },
          });
        if (action === "setup_save") {
          if (data.entry_id !== setupRoom.entry_id || data.expected_revision !== setupRoom.revision)
            return reply({ message: "Setup revision or scope mismatch" }, 400);
          Object.assign(setupRoom, {
            room_name: data.room_name,
            active: data.active,
            zones: data.zones,
            hardware: data.hardware,
            revision: setupRoom.revision + 1,
          });
          return reply({ changed_states: [], service_response: setupRoom });
        }
        const schemas = {
          strategy_get: ["room_id"],
          strategy_preview: ["room_id", "plan", "date"],
          strategy_save: ["room_id", "plan", "expected_revision"],
          strategy_activate: ["room_id", "expected_revision"],
          strategy_disarm: ["room_id"],
        };
        if (!schemas[action] || Object.keys(data).some((k) => !schemas[action].includes(k)))
          return reply({ message: "Strict fixture schema rejected extra data" }, 400);
        if (data.room_id !== "room:f1_")
          return reply({ message: "Wrong canonical room scope" }, 400);
        if (!u.searchParams.has("return_response"))
          return reply({ message: "Service response flag required" }, 400);
        if (action === "strategy_preview")
          return reply({
            service_response: {
              ...document,
              preview: {
                date: data.date,
                zones: [{ zone_id: 1, day: 1, bias: 50, parameters: values, errors: [] }],
              },
            },
          });
        if (action === "strategy_save") {
          if (failSave || data.expected_revision !== document.revision)
            return reply({ message: "Strategy revision changed. Reload before saving." }, 400);
          if (document.status !== "draft") return reply({ message: "Only draft may save" }, 400);
          document.plan = structuredClone(data.plan);
          document.revision++;
        }
        if (action === "strategy_get" && deferRead) {
          deferRead = false;
          const pending = new Promise((resolve) => (releaseRead = resolve));
          readStarted?.();
          await pending;
        }
        if (action === "strategy_activate") {
          if (document.status !== "draft") return reply({ message: "Only draft may arm" }, 400);
          document.status = "armed";
          document.revision++;
        }
        if (action === "strategy_disarm") {
          document.status = document.status === "error" ? "disarming" : "draft";
          document.revision++;
        }
        return reply({ changed_states: [], service_response: structuredClone(document) });
      });
      const lp = await live.newPage();
      lp.setDefaultTimeout(10000);
      lp.on("pageerror", (e) => pageErrors.push(e.message));
      try {
        await lp.goto(origin + "/dashboard.html?room=room:f1_#/grow-plan");
        await visible(lp.locator("#steering-balance"));
        await lp.locator("#steering-balance").fill("80");
        const review = lp.getByRole("dialog");
        await save(lp).click();
        failSave = true;
        await review.getByRole("button", { name: "Save", exact: true }).click();
        await visible(review.getByRole("alert"));
        assert.match(await review.innerText(), /revision changed/);
        await confirm(lp, "Cancel");
        assert.equal(await lp.locator("#steering-balance").inputValue(), "80");
        failSave = false;
        await save(lp).click();
        await confirm(lp, "Save");
        const status = lp.getByRole("region", { name: "Schedule status", exact: true });
        await status.getByRole("button", { name: "Arm schedule", exact: true }).click();
        await confirm(lp, "Arm it");
        const disarm = status.getByRole("button", { name: "Disarm", exact: true });
        await visible(disarm);
        const weekFour = lp.getByRole("textbox", {
          name: "Zone 1, week 4, steering balance percent generative",
        });
        const shown = lp.locator("#schedule-week-title");
        await weekFour.click();
        await visible(shown.getByText("Zone 1 in week 4", { exact: true }));
        document.status = "active";
        document.revision++;
        await visible(status.getByText(/^The schedule is running/));
        assert.equal(
          await shown.innerText(),
          "Zone 1 in week 4",
          "Background status must retain the week on show",
        );
        await disarm.click();
        await confirm(lp, "Disarm it");
        assert.deepEqual(apiCalls.find((c) => c.action === "strategy_disarm").data, {
          room_id: "room:f1_",
        });
        const pendingRead = new Promise((resolve) => (readStarted = resolve));
        deferRead = true;
        await Promise.race([
          pendingRead,
          new Promise((_, reject) =>
            setTimeout(() => reject(new Error("Background status read did not start")), 3000),
          ),
        ]);
        await lp.locator("#steering-balance").fill("91");
        document.plan.zones[0].schedule[0].bias = 12;
        document.revision++;
        const completedRead = lp.waitForResponse((response) =>
          response.url().includes("strategy_get"),
        );
        releaseRead();
        await completedRead;
        await lp.waitForTimeout(400);
        assert.equal(
          await lp.locator("#steering-balance").inputValue(),
          "91",
          "A late background response must not overwrite edits",
        );
        assert.equal(await shown.innerText(), "Zone 1 in week 4");
        await discard(lp).click();
        document.status = "error";
        document.error = "Fixture invalid snapshot";
        await lp.reload();
        await visible(lp.locator("#steering-balance"));
        assert.equal(await lp.locator("#steering-balance").isDisabled(), true);
        assert.equal(
          await status.getByRole("button", { name: "Arm schedule", exact: true }).count(),
          0,
        );
        assert.equal(await disarm.isEnabled(), true);
        put("sensor.crop_steering_f1_strategy_plan", "active", {
          enabled: true,
          snapshot_version: 1,
          room_id: "room:f1_",
          updated_at: stamp(),
          valid_until: new Date(Date.now() + 120000).toISOString(),
          zones: [
            {
              zone_id: 1,
              status: "active",
              parameters: { ...values, p1_target_vwc: 84, p2_vwc_threshold: 77, ec_target_p2: 4.2 },
            },
          ],
        });
        await navigate("Overview", lp);
        await lp.getByRole("button", { name: "Refresh controller data" }).click();
        // Insights holds each zone's readings against the schedule's levels while it runs.
        const zoneTargets = async () => {
          await lp.evaluate(() => (location.hash = "#/insights"));
          const said = lp.getByText(/^(Moisture is|Substrate EC is) .* now\./);
          await lp.getByRole("heading", { name: "What that means", exact: true }).waitFor();
          return (await said.count()) ? (await said.locator("..").allInnerTexts()).join("\n") : "";
        };
        assert.match(await zoneTargets(), /maintenance trigger, 77%/);
        const mutations = () =>
          apiCalls.filter(
            (call) => !["setup_read", "strategy_get", "strategy_preview"].includes(call.action),
          );
        const writesBeforeToday = structuredClone(mutations());
        await navigate("Strategy", lp);
        await visible(
          lp.locator('nav.section-tabs button[aria-current="page"]', { hasText: /^Today$/ }),
        );
        await visible(
          lp.getByRole("heading", { name: "The schedule’s targets today", exact: true, level: 1 }),
        );
        await visible(lp.getByText(/These are read only here\. Edit them in the Schedule\./));
        const targets = lp.locator(".scheduled-targets .setting-field");
        const target = (name) => targets.filter({ hasText: name }).locator("strong").innerText();
        assert.match(await target(/maintenance shot when below/i), /^77\b/);
        assert.match(await target(/substrate ec target, p2/i), /^4\.2\s+mS\/cm/);
        assert.equal(await lp.locator('input[id^="setting-"], select[id^="choice-"]').count(), 0);
        // Save is on the band only a draft brings up: none can be made.
        assert.equal(
          await saveBand(lp).count(),
          0,
          "Nothing can be reviewed or saved while the schedule is in charge",
        );
        assert.deepEqual(
          mutations(),
          writesBeforeToday,
          "Reading scheduled targets must not write services",
        );
        states["sensor.crop_steering_f1_strategy_plan"].attributes.valid_until = new Date(
          Date.now() - 1000,
        ).toISOString();
        await lp.getByRole("button", { name: "Refresh controller data" }).click();
        await visible(
          lp.getByText(
            "Scheduled targets are unavailable. Reconnect to verify the active schedule.",
            { exact: true },
          ),
        );
        assert.equal(await targets.count(), 0);
        assert.equal(await lp.locator('input[id^="setting-"], select[id^="choice-"]').count(), 0);
        assert.deepEqual(
          mutations(),
          writesBeforeToday,
          "An expired schedule must not enable fallback writes",
        );
        await navigate("Overview", lp);
        await lp.getByRole("button", { name: "Refresh controller data" }).click();
        await visible(
          lp.getByRole("heading", { name: /^Irrigation strategy snapshot unavailable/ }),
        );
        await lp.screenshot({ path: out + "workspace-stale-plan.png", fullPage: true });
        assert.doesNotMatch(await zoneTargets(), /77%|54%/);
        await navigateSetup(lp);
        await visible(lp.locator("#room-name"));
        await lp.locator("#room-name").fill("Flower 1 verified");
        await saveSetup(lp);
        assert.equal(await lp.locator("#room-name").inputValue(), "Flower 1 verified");
        assert.equal(setupRoom.revision, 2);
        assert.equal(
          apiCalls.find((c) => c.action === "setup_save").data.entry_id,
          "fixture-f1-entry",
        );
      } finally {
        await live.close();
      }
    },
  );

  await check(
    "Same-origin Home Assistant theme: light or dark and its accent, live changes, an explicit override and the dashboard’s own colours and font",
    async () => {
      const themed = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
      await themed.addInitScript(() => localStorage.setItem("irrigation-theme", "auto"));
      const tp = await themed.newPage();
      tp.on("pageerror", (e) => pageErrors.push(e.message));
      await themed.route("**/*", (route) => {
        const u = new URL(route.request().url());
        if (u.origin !== origin || u.pathname.startsWith("/api/")) {
          forbidden.push(u.origin + u.pathname);
          return route.abort();
        }
        if (u.pathname === "/workspace-theme-parent.html")
          return route.fulfill({
            contentType: "text/html",
            body: `<!doctype html><html style="--primary-background-color:#111111;--card-background-color:#1c1c1c;--primary-text-color:#e1e1e1;--secondary-text-color:#9b9b9b;--primary-color:#03a9f4;--divider-color:#343434;--sidebar-background-color:#1c1c1c;--secondary-background-color:#262626;--primary-font-family:Roboto"><body style="margin:0"><iframe title="Home Assistant dashboard fixture" src="/dashboard.html?demo=1#/overview" style="border:0;width:100vw;height:100vh"></iframe></body></html>`,
          });
        return route.continue();
      });
      try {
        await tp.goto(origin + "/workspace-theme-parent.html");
        const frame = tp.frames().find((f) => f !== tp.mainFrame());
        assert.ok(frame);
        await visible(overviewHeading("Flower 2", frame));
        await frame.waitForFunction(
          () =>
            document.documentElement.dataset.themeSource === "home-assistant" &&
            document.documentElement.classList.contains("dark"),
        );
        // Home Assistant's theme says dark, and its accent. The page keeps its own near-black.
        const style = (name) =>
          frame.evaluate(
            (key) => getComputedStyle(document.documentElement).getPropertyValue(key).trim(),
            name,
          );
        assert.equal(await style("--ha-native-primary"), "#03a9f4");
        assert.equal(await style("--background"), "#0d0d0d");
        assert.equal(
          await frame.evaluate(async () => {
            await document.fonts.ready;
            return [...document.fonts].some(
              (f) => f.family.includes("Inter") && f.status === "loaded",
            );
          }),
          true,
        );
        // The theme names its own font, and the dashboard keeps Inter.
        assert.match(
          await frame.evaluate(() => getComputedStyle(document.body).fontFamily),
          /^Inter/,
        );
        assert.match(
          await frame.locator("script[data-font-license=Inter]").textContent(),
          /SIL OPEN FONT LICENSE/,
        );
        await tp.screenshot({ path: out + "ha-native-dark-overview.png" });
        await navigateSchedule(frame);
        await visible(frame.locator("#steering-balance"));
        assert.equal(await frame.locator("[data-planning-cadence]").count(), 1);
        await tp.screenshot({ path: out + "workspace-ha-native-dark.png", fullPage: true });
        await navigateSetup(frame);
        await visible(frame.locator("#room-name"));
        await settled(frame); // the tabs ease between their colours
        await tp.screenshot({ path: out + "ha-native-dark-rooms-setup.png" });
        await navigate("Overview", frame);
        await visible(overviewHeading("Flower 2", frame));
        await tp.setViewportSize({ width: 390, height: 844 });
        await tp.screenshot({ path: out + "ha-native-dark-mobile-overview.png" });
        await tp.setViewportSize({ width: 1440, height: 1000 });

        await tp.evaluate(() => {
          const s = document.documentElement.style;
          s.setProperty("--primary-background-color", "#fafafa");
          s.setProperty("--card-background-color", "#ffffff");
          s.setProperty("--primary-text-color", "#212121");
        });
        await frame.waitForFunction(() => !document.documentElement.classList.contains("dark"));
        assert.equal(await style("--background"), "#f5f5f2");
        await navigate("Settings", frame);
        await frame.getByRole("button", { name: "Light", exact: true }).click();
        await frame.waitForFunction(
          () => document.documentElement.dataset.themeSource === "override",
        );
        await tp.evaluate(() =>
          document.documentElement.style.setProperty("--primary-background-color", "#111111"),
        );
        assert.equal(
          await frame.evaluate(() => document.documentElement.classList.contains("dark")),
          false,
        );
        await frame.getByRole("button", { name: "Home Assistant", exact: true }).click();
        await frame.waitForFunction(
          () =>
            document.documentElement.dataset.themeSource === "home-assistant" &&
            document.documentElement.classList.contains("dark"),
        );
      } finally {
        await themed.close();
      }
    },
  );

  await check("The dashboard opens light with nothing saved, whatever the device", async () => {
    for (const colorScheme of ["light", "dark"]) {
      const first = await browser.newContext({
        viewport: { width: 1440, height: 1000 },
        colorScheme,
      });
      const lp = await first.newPage();
      lp.on("pageerror", (e) => pageErrors.push(e.message));
      await lp.goto(url + "#/overview", { waitUntil: "networkidle" });
      await visible(overviewHeading("Flower 2", lp));
      assert.equal(
        await lp.evaluate(() => document.documentElement.classList.contains("dark")),
        false,
      );
      await first.close();
    }
  });

  assert.deepEqual(forbidden, [], "Demo unexpectedly attempted API/external traffic");
  assert.deepEqual(pageErrors, [], "Browser exceptions");
} finally {
  await writeFile(
    out + "workspace-verification.json",
    JSON.stringify({ url, checks, forbidden, pageErrors, accessibility }, null, 2),
  );
  await browser.close();
  if (server)
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
}
if (checks.some((c) => c.status === "fail")) process.exitCode = 1;
