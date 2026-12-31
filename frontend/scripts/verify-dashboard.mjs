/** Browser contracts against the compiled artifact. API traffic is fixture-only. ONLY=words runs the
 * checks whose names match. */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import AxeBuilder from "@axe-core/playwright";
import { fitsWidth } from "./fits-width.mjs";
import { settled } from "./settled.mjs";
import {
  chooseRoom as choose,
  confirm,
  currentRoom,
  openSection,
  openTab,
  openView as view,
  runRoom as run,
  saveBand,
} from "./shell.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const publicRoot = path.join(root, "addons/f2_control/www/public");
const out = path.join(root, "output/playwright");
await mkdir(out, { recursive: true });
const server = createServer(async (req, res) => {
  try {
    const requested = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
    const file = path.resolve(publicRoot, "." + (requested === "/" ? "/index.html" : requested));
    if (!file.startsWith(publicRoot + path.sep)) {
      res.writeHead(403);
      return res.end();
    }
    const type =
      {
        ".html": "text/html",
        ".js": "text/javascript",
        ".css": "text/css",
        ".png": "image/png",
      }[path.extname(file)] || "application/octet-stream";
    res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-store" });
    res.end(await readFile(file));
  } catch {
    res.writeHead(404);
    res.end("Not found");
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({
  headless: true,
  ...(process.env.PLAYWRIGHT_CHANNEL || process.platform === "win32"
    ? { channel: process.env.PLAYWRIGHT_CHANNEL || "chrome" }
    : {}),
});
const checks = [];
const failures = [];
const pageErrors = [];
const forbidden = [];
const accessibility = [];
const context = await browser.newContext({
  viewport: { width: 1440, height: 1000 },
  acceptDownloads: true,
  reducedMotion: "reduce",
});
/** The demo loads nothing from elsewhere: a CDN or API request is recorded, and fails. */
const guard = (route) => {
  const url = new URL(route.request().url());
  if (url.origin !== base || url.pathname.startsWith("/api/")) {
    forbidden.push(url.origin + url.pathname);
    return route.abort();
  }
  return route.continue();
};
await context.route("**/*", guard);
/** The demo's day follows the clock, so every check starts at 12:30 of it whatever the time is, and
 * the clock runs on from there. `AT=22:30` starts them at another hour. */
const [hour, minute] = (process.env.AT ?? "12:30").split(":").map(Number);
const startsAt = new Date(2026, 8, 20, hour, minute);
await context.clock.install({ time: startsAt });
const page = await context.newPage();
page.setDefaultTimeout(10_000);
page.on("pageerror", (error) => pageErrors.push(error.message));
const expectVisible = (locator) => locator.waitFor({ state: "visible" });
const only = process.env.ONLY && new RegExp(process.env.ONLY, "i");
async function check(name, body) {
  if (only && !only.test(name)) return;
  try {
    // From a fresh demo at a desktop's size, whatever the check before it left.
    await page.goto("about:blank");
    await page.setViewportSize({ width: 1440, height: 1000 });
    await context.clock.setSystemTime(startsAt);
    await body();
    checks.push(name);
    console.log(`PASS ${name}`);
  } catch (error) {
    failures.push({ name, error: error.stack });
    console.error(`FAIL ${name}: ${error.message}`);
    await page
      .screenshot({
        path: path.join(out, `dashboard-failure-${failures.length}.png`),
        fullPage: true,
      })
      .catch(() => {});
  }
}
async function go(route, room = "room:") {
  await page.goto(`${base}/dashboard.html?demo&room=${room}#/${route}`, {
    waitUntil: "networkidle",
  });
}
/** Another page of the same demo, keeping what has been done in it. */
const hash = (route) => page.evaluate((to) => (location.hash = "#/" + to), route);
/** Opens a page of the demo pinned to a moment, in a context of its own: a page's clock is its
 * context's, and the other checks' runs on. */
async function pinned(at, route, { room = "room:", width = 1440, height = 1000 } = {}) {
  const own = await browser.newContext({ viewport: { width, height }, reducedMotion: "reduce" });
  await own.route("**/*", guard);
  const other = await own.newPage();
  other.setDefaultTimeout(10_000);
  other.on("pageerror", (error) => pageErrors.push(error.message));
  await other.clock.setFixedTime(at);
  await other.goto(`${base}/dashboard.html?demo&room=${room}#/${route}`, {
    waitUntil: "networkidle",
  });
  return other;
}
const chooseRoom = (name) => choose(page, name);
const runRoom = (mode) => run(page, mode);
/** One of a section's views in the app, keeping what the demo has done so far. */
async function openView(section, name) {
  await openSection(page, section);
  await view(page, name);
}
/** Waits for a page by its heading and, in a section with several, by its place among them. */
async function expectPage(title, tab) {
  await expectVisible(
    page.getByRole("heading", { level: 1, name: title, exact: typeof title === "string" }),
  );
  if (tab)
    await expectVisible(
      page
        .locator('nav.section-tabs [aria-current="page"]')
        .filter({ hasText: new RegExp(`^${tab}$`) }),
    );
}
const save = () => saveBand(page).getByRole("button", { name: "Save", exact: true });
const discard = () => saveBand(page).getByRole("button", { name: "Discard", exact: true });
/** A group of settings that is shut away, opened. */
async function openGroup(id, on = page) {
  const group = on.locator(`[data-setup-group="${id}"]`);
  await group.waitFor();
  if ((await group.getAttribute("open")) === null) await group.locator(":scope > summary").click();
  return group;
}
const words = async (locator) => (await locator.innerText()).replace(/\s+/g, " ").trim();
async function noOverflow() {
  await fitsWidth(page);
}
/** axe on the page once nothing is easing any more (settled.mjs). */
async function axe(label) {
  await settled(page);
  const result = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  accessibility.push({
    page: label,
    violations: result.violations.map((v) => ({
      id: v.id,
      impact: v.impact,
      description: v.description,
      nodes: v.nodes.map((n) => ({ target: n.target, summary: n.failureSummary })),
    })),
  });
  assert.equal(
    result.violations.length,
    0,
    `${label} accessibility: ${result.violations
      .map(
        (v) =>
          `${v.id} (${v.nodes
            .slice(0, 3)
            .map((n) => n.target)
            .join(" | ")})`,
      )
      .join(", ")}`,
  );
}
/** Runs `open`, then axe, in the light theme and again in the dark one, each chosen as a person
 * would (the saved preference, applied on load), and leaves the page light. */
async function inBothThemes(label, open) {
  for (const theme of ["light", "dark"]) {
    await page.evaluate((value) => localStorage.setItem("irrigation-theme", value), theme);
    await page.reload({ waitUntil: "networkidle" });
    await open();
    assert.equal(
      await page.evaluate(() => document.documentElement.classList.contains("dark")),
      theme === "dark",
    );
    await axe(theme === "dark" ? `${label}, dark` : label);
  }
  await page.evaluate(() => localStorage.setItem("irrigation-theme", "light"));
}
try {
  // ---------------------------------------------------------------- pages
  await check("pages: primary entry preserves room, demo and route", async () => {
    await page.goto(`${base}/index.html?demo&room=room:f1_#/water`);
    await expectPage("Water", "Water");
    const opened = new URL(page.url());
    assert.equal(opened.pathname, "/dashboard.html");
    assert.ok(opened.searchParams.has("demo"));
    assert.equal(opened.searchParams.get("room"), "room:f1_");
    assert.equal(opened.hash, "#/water");
    assert.equal(await currentRoom(page), "Flower 1");
    assert.equal(await page.title(), "Insights › Water · Flower 1 · PHASE Control");
  });
  // Each page by its heading and its place in its section. A heading that says something about the
  // room says it here too.
  const routes = [
    ["overview", /^Flower 2 is /],
    ["zone?zone=1", /^Zone 1 /],
    ["strategy", "Today’s targets", "Today"],
    ["grow-plan", "Schedule", "Schedule"],
    ["insights", "Zone 1’s last seven days", "Zone"],
    ["water", "Water", "Water"],
    ["compare", "Compare runs", "Compare runs"],
    ["activity", "Activity", "Activity"],
    ["reservoir", "The reservoir is at 29%", "Reservoir"],
    ["recipes", "Flower goes in the next batch", "Recipes"],
    ["settings", "General", "General"],
    ["setup", "Rooms & hardware", "Rooms & hardware"],
    ["cards", "Cards", "Cards"],
    ["help", "Help"],
  ];
  for (const [route, title, tab] of routes)
    await check(`pages: ${route} renders, fits and is accessible, light and dark`, async () => {
      await go(route);
      await expectPage(title, tab);
      assert.equal(await page.getByRole("heading", { level: 1 }).count(), 1, "one page heading");
      await noOverflow();
      await inBothThemes(route, () => expectPage(title, tab));
      await page.screenshot({
        path: path.join(out, `dashboard-${route.split("?")[0]}.png`),
        fullPage: true,
      });
      // On a phone too, under its tabs.
      await page.setViewportSize({ width: 390, height: 844 });
      await expectVisible(page.locator("nav.phone-tabs"));
      await noOverflow();
      await axe(`${route} on a phone`);
    });
  await check("pages: an old link to Stock tanks opens Reservoir, which has them", async () => {
    await go("stock");
    await expectPage("The reservoir is at 29%", "Reservoir");
    await expectVisible(page.locator("[data-stock-tank]").first());
  });
  await check("pages: keyboard skip retains page and browser history works", async () => {
    await go("insights");
    await page.keyboard.press("Tab");
    const skip = page.getByRole("link", { name: "Skip to content" });
    await expectVisible(skip);
    await page.keyboard.press("Enter");
    assert.equal(await page.evaluate(() => document.activeElement.id), "main-content");
    assert.match(page.url(), /#\/insights$/);
    await openSection(page, "Help");
    await expectPage("Help");
    await page.goBack();
    await expectPage("Zone 1’s last seven days", "Zone");
  });
  await check(
    "pages: the theme button and Settings change the same choice, and it stays",
    async () => {
      await go("overview");
      const dark = () => page.evaluate(() => document.documentElement.classList.contains("dark"));
      assert.equal(await dark(), false);
      await page.getByRole("button", { name: "Switch to the dark theme", exact: true }).click();
      assert.equal(await dark(), true);
      await page.reload({ waitUntil: "networkidle" });
      assert.equal(await dark(), true, "it stays");
      // In the dark theme the Overview's band is white: the one thing that stands out either way.
      const band = await page
        .locator(".band")
        .first()
        .evaluate((el) => getComputedStyle(el).backgroundColor);
      assert.equal(band, "rgb(255, 255, 255)");
      await openSection(page, "Settings");
      const theme = page.locator('[data-setting="theme"]').getByRole("button", { name: "Dark" });
      assert.equal(await theme.getAttribute("aria-pressed"), "true");
      await page.locator('[data-setting="theme"]').getByRole("button", { name: "Light" }).click();
      assert.equal(await dark(), false);
    },
  );
  await check("pages: a phone reaches every page, from its tabs and More", async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await go("overview");
    for (const [tab, title] of [
      ["Strategy", "Today’s targets"],
      ["Insights", "Zone 1’s last seven days"],
      ["Feed", "The reservoir is at 29%"],
      ["Overview", /^Flower 2 is /],
    ]) {
      await openTab(page, tab);
      await expectPage(title);
    }
    for (const [row, title] of [
      [/^Settings/, "General"],
      [/^Rooms & hardware/, "Rooms & hardware"],
      [/^Cards/, "Cards"],
      [/^Activity/, "Activity"],
      [/^Help/, "Help"],
    ]) {
      await openTab(page, "More");
      await expectPage("Everything else");
      await page.locator(".more-page").getByRole("button", { name: row }).click();
      await expectPage(title);
      // Settings and Help are under More, so More stays the tab in use there.
      if (title !== "Activity")
        assert.equal(await words(page.locator('nav.phone-tabs [aria-current="page"]')), "More");
    }
    await chooseRoom("Flower 1");
    assert.equal(await currentRoom(page), "Flower 1");
    // Every target of the tabs is big enough for a thumb.
    for (const box of await page
      .locator("nav.phone-tabs button")
      .evaluateAll((all) => all.map((b) => b.getBoundingClientRect().toJSON())))
      assert.ok(box.height >= 44 && box.width >= 44, JSON.stringify(box));
  });
  await check(
    "pages: recent activity opens beside any page and leads to the full log",
    async () => {
      await go("water");
      assert.equal(await page.getByRole("dialog").count(), 0, "the panel starts closed");
      await page.getByRole("button", { name: "Recent activity", exact: true }).click();
      const panel = page.getByRole("dialog", { name: "Recent activity" });
      await expectVisible(panel);
      assert.ok((await panel.locator("li, .event-row").count()) > 0, "the demo room has records");
      await axe("recent activity panel");
      // Closing hands focus back to the button that opened it, a moment after the panel is hidden.
      await page.keyboard.press("Escape");
      await panel.waitFor({ state: "hidden" });
      await page
        .waitForFunction(
          () => document.activeElement?.getAttribute("aria-label") === "Recent activity",
          null,
          { timeout: 5_000 },
        )
        .catch(() => {
          throw new Error("focus did not return to the Recent activity button");
        });
      await page.getByRole("button", { name: "Recent activity", exact: true }).click();
      await expectVisible(panel);
      await panel.getByRole("button", { name: /^Open the activity log/ }).click();
      await expectPage("Activity", "Activity");
      assert.equal(
        await page.getByRole("dialog").count(),
        0,
        "the panel closes when the log opens",
      );
    },
  );
  await check(
    "pages: Save is in one place, at the foot of the screen, last of its buttons",
    async () => {
      // Wherever something can be left unsaved, on a desktop and on a phone: Discard, then Save, and
      // the dialog after it has Cancel, then Save.
      const drafts = [
        [
          "strategy",
          () => page.locator('[id="setting-number.crop_steering_zone_1_p2_shot_size"]').fill("3"),
        ],
        ["grow-plan", () => page.locator("#steering-balance").fill("77")],
        [
          "reservoir",
          async () => {
            await openGroup("Fill");
            await page.getByLabel("Fill litres", { exact: true }).fill("120");
          },
        ],
        [
          "recipes",
          () => page.locator('[data-recipe="Flower"]').getByLabel("In each litre").fill("1.2"),
        ],
        ["setup", () => page.locator("#room-name").fill("Renamed")],
      ];
      for (const width of [1440, 390])
        for (const [route, edit] of drafts) {
          await page.goto("about:blank");
          await page.setViewportSize({ width, height: 900 });
          await go(route);
          await edit();
          const band = saveBand(page);
          await expectVisible(band);
          const where = `${route} at ${width}`;
          assert.deepEqual(
            await band.getByRole("button").allInnerTexts(),
            ["Discard", "Save"],
            where,
          );
          const box = await band.boundingBox();
          const foot = width === 390 ? (await page.locator("nav.phone-tabs").boundingBox()).y : 900;
          assert.ok(foot - (box.y + box.height) < 30, `${where}: ${JSON.stringify(box)}`);
          assert.ok(box.y > 500, `${where}: at the foot, not the top`);
          await discard().click();
          await band.waitFor({ state: "detached" });
        }
      await page.goto("about:blank");
      await page.setViewportSize({ width: 1440, height: 1000 });
      await go("strategy");
      await drafts[0][1]();
      await save().click();
      const footer = page.getByRole("dialog").locator(".dialog-footer").getByRole("button");
      assert.deepEqual(await footer.allInnerTexts(), ["Cancel", "Save"]);
    },
  );

  // ---------------------------------------------------------------- strategy
  const setting = (id, on = page) =>
    on.locator(".setting-field", {
      has: page.locator(`[id="setting-number.crop_steering_${id}"]`),
    });
  const box = (id, on = page) => on.locator(`[id="setting-number.crop_steering_${id}"]`);
  await check(
    "strategy: a setting's ? explains it, in both themes, and closes on Escape",
    async () => {
      const trigger = () =>
        page.getByRole("button", { name: "About Maintenance shot when below", exact: true });
      const help = () => page.getByRole("dialog", { name: "Maintenance shot when below" });
      await go("strategy");
      await inBothThemes("setting explainer", async () => {
        await trigger().click();
        await expectVisible(help());
        const text = await help().innerText();
        for (const part of ["What it is", "When it acts", "What it affects", "Athena Handbook"])
          assert.match(text, new RegExp(part, "i"), `the explainer has "${part}"`);
        assert.match(text, /a level, not a crossing/);
        // What it accepts and the setting's key, which the field itself does not spell out.
        assert.match(text, /10-100 %.*step 0\.5/);
        assert.match(text, /p2_vwc_threshold/);
      });
      assert.equal(await page.locator(".setting-field code").count(), 0, "no key on any field");
      await page.reload({ waitUntil: "networkidle" });
      await trigger().click();
      await expectVisible(help());
      await page.keyboard.press("Escape");
      await help().waitFor({ state: "detached" });
      // The popover hands focus back as it finishes closing, a moment after Escape.
      await page.waitForFunction(
        () =>
          document.activeElement?.getAttribute("aria-label") ===
          "About Maintenance shot when below",
      );
    },
  );
  await check("strategy: a level out of order says what the controller does with it", async () => {
    // Flower 1: Auto setpoints is off there, so its peak target and trigger can be typed in.
    await go("strategy", "room:f1_");
    // The levels' own advisories, not the probe-history ones beside them.
    const advisory = (key) =>
      setting(`f1_zone_1_${key}`).locator(".setting-advisory", {
        hasText: /controller uses|stop tonight['’]s dryback|dries back overnight|ramp stops/,
      });
    for (const key of ["p1_target_vwc", "p2_vwc_threshold", "p3_emergency_vwc_threshold"]) {
      await expectVisible(setting(`f1_zone_1_${key}`));
      assert.equal(await advisory(key).count(), 0, "the demo's levels are in order");
    }
    // A trigger typed above the zone's 61% peak target: the controller keeps it 1 point under.
    await box("f1_zone_1_p2_vwc_threshold").fill("80");
    assert.match(
      await words(advisory("p2_vwc_threshold")),
      /^The controller uses 60%, because it keeps the trigger 1 point under the peak VWC target\. Advisory only/,
    );
    // A rescue level above where tonight's dryback ends, said beside both settings it involves.
    await box("f1_zone_1_p2_vwc_threshold").fill("58");
    await box("f1_zone_1_p3_emergency_vwc_threshold").fill("57");
    assert.match(
      await words(advisory("p3_emergency_vwc_threshold")),
      /^Rescue shots would stop tonight['’]s dryback at 57%, because /,
    );
    await box("f1_zone_1_p3_emergency_vwc_threshold").fill("35");
    assert.equal(await advisory("p3_emergency_vwc_threshold").count(), 0);
  });
  await check("strategy: what Auto setpoints sets can't be typed in or dragged", async () => {
    // A grow, 13 Dec 2026: a maintenance trigger dragged from 56.9% to 79% while Auto setpoints ran
    // was back at 56.9% two minutes later. Flower 2's zone 1 supervisor is tracking.
    await go("strategy");
    const trigger = box("zone_1_p2_vwc_threshold");
    await expectVisible(trigger);
    assert.equal(await trigger.isDisabled(), true);
    const owned = setting("zone_1_p2_vwc_threshold").locator("[data-auto-owned]");
    assert.equal(await owned.innerText(), "Set by Auto setpoints");
    const why =
      "Auto setpoints sets this while it is on, so a value typed here would not last. To set it yourself, turn Auto setpoints off for the room.";
    assert.equal(await owned.getAttribute("title"), why);
    // On the chart the trigger and the peak target are drawn but not handles. The rest still are.
    const chart = page.getByRole("region", { name: "Setpoint planning preview" });
    assert.deepEqual(
      (
        await chart
          .locator("circle[data-auto]")
          .evaluateAll((all) => all.map((c) => c.dataset.auto))
      ).sort(),
      ["p1_target_vwc", "p2_vwc_threshold"],
    );
    assert.equal(await chart.getByRole("slider", { name: /^Maintenance/ }).count(), 0);
    await expectVisible(chart.getByRole("slider", { name: /^Rescue/ }).first());
    // A setting Auto setpoints leaves alone takes a value as before.
    assert.equal(await box("zone_1_p2_shot_size").isDisabled(), false);
    // Flower 1 runs without it: its trigger is typed in and dragged.
    await go("strategy", "room:f1_");
    await expectVisible(box("f1_zone_1_p2_vwc_threshold"));
    assert.equal(await box("f1_zone_1_p2_vwc_threshold").isDisabled(), false);
    assert.equal(await page.locator("[data-auto-owned]").count(), 0);
    await expectVisible(chart.getByRole("slider", { name: /^Maintenance/ }));
  });
  await check("strategy: auto setpoints says when tonight's dryback is out of reach", async () => {
    await go("strategy");
    const note =
      "14% dryback unreachable at this zone’s uptake: about 12% tonight, with maintenance shots until 19:00";
    // Beside the P3 dryback target of the steering mode in use, and with what the zone has learned.
    const target = setting("zone_1_vegetative_dryback_target");
    assert.equal(
      await target.locator("[data-auto-dryback]").innerText(),
      `Auto setpoints: ${note}.`,
    );
    assert.match(await words(page.locator(".auto-chip").first()), new RegExp(`Tonight ${note}`));
  });
  await check(
    "strategy: auto setpoints says when each zone's peak was last relearned",
    async () => {
      // The zone's Relearn peak press, as its button keeps it, not when Auto setpoints last changed a
      // target.
      await go("strategy");
      await page.locator(".target-chips").getByRole("button", { name: "Whole room" }).click();
      const chip = (zone) => page.locator(".auto-chip", { hasText: `${zone}: ` });
      const last = (zone) => words(chip(zone).locator("[data-relearn-last]"));
      assert.match(await last("Zone 1"), /^Last pressed \S.* \(4 d ago\)$/);
      assert.equal(await last("Zone 2"), "Last pressed never");
      await chip("Zone 2").getByRole("button", { name: "Relearn peak…" }).click();
      // The next ramp finds the new peak, with no target from before the press in its way.
      assert.match(
        await words(page.getByRole("dialog")),
        /that ramp’s Peak target and Full saturation go up to 100%, so it ends where its substrate stops taking water\./,
      );
      await confirm(page, "Relearn the peak");
      assert.match(await last("Zone 2"), /^Last pressed \S.* \(<1 min ago\)$/);
      assert.match(await words(chip("Zone 2")), /Learned peak relearning, from the next ramp/);
      assert.equal(await last("Zone 3"), "Last pressed never");
    },
  );
  await check("strategy: a draft survives refresh, validates, is reviewed and saved", async () => {
    await go("strategy");
    // The first P1 shot, which Auto setpoints leaves alone (it sets zone 1's peak target).
    const field = box("zone_1_p1_initial_shot_size");
    const original = Number(await field.inputValue());
    await field.fill("999");
    await expectVisible(setting("zone_1_p1_initial_shot_size").locator(".field-error"));
    assert.equal(await save().isDisabled(), true, "Save waits for a value it can take");
    await field.fill(String(original + 1));
    await page.getByRole("button", { name: "Refresh controller data" }).click();
    assert.equal(await field.inputValue(), String(original + 1));
    // The band names the change, and so does the review: what it was, and what it will be.
    assert.match(
      await words(saveBand(page)),
      new RegExp(
        `^One change to Zone 1, not saved yet First P1 shot from ${original} to ${original + 1}%`,
      ),
    );
    await save().click();
    const review = page.getByRole("dialog", { name: "Save this change?", exact: true });
    await expectVisible(review.getByText(/for Flower 2 only/));
    assert.match(
      await words(review),
      new RegExp(`Zone 1 · First P1 shot ${original} % → ${original + 1} %`),
    );
    await axe("strategy review");
    await confirm(page, "Save");
    await saveBand(page).waitFor({ state: "detached" });
    assert.equal(await field.inputValue(), String(original + 1), "saved, and read back");
    // Another room waits for what isn't saved in this one.
    await field.fill(String(original + 2));
    await page.locator("nav.room-chips .room-chip", { hasText: "Flower 1" }).click();
    await expectVisible(page.getByRole("heading", { name: "Discard unsaved workspace changes?" }));
    await page.getByRole("button", { name: "Keep editing" }).click();
    assert.equal(await field.inputValue(), String(original + 2));
    assert.equal(await currentRoom(page), "Flower 2");
    await page.locator("nav.room-chips .room-chip", { hasText: "Flower 1" }).click();
    await page.getByRole("button", { name: "Discard and continue" }).click();
    await expectVisible(box("f1_zone_1_p1_target_vwc"));
    assert.equal(await currentRoom(page), "Flower 1");
  });
  await check("strategy: the settings of a phase are together, each phase in turn", async () => {
    await go("strategy");
    const groups = await page
      .locator(".target-group")
      .evaluateAll((all) =>
        all.map((group) => [
          group.querySelector("h3").textContent.replace(/\s+/g, " ").trim(),
          [...group.querySelectorAll("input")].map(
            (input) => /zone_1_(p[0-3])_/.exec(input.id)?.[1],
          ),
        ]),
      );
    const phases = groups.filter(([name]) => /^P[0-3]/.test(name));
    assert.deepEqual(
      phases.map(([name]) => name.slice(0, 2)),
      ["P0", "P1", "P2", "P3"],
    );
    for (const [name, inputs] of phases)
      for (const phase of inputs.filter(Boolean))
        assert.equal(phase.toUpperCase(), name.slice(0, 2), `${phase} in ${name}`);
  });
  await check("strategy: Today's targets go to a file and come back as a draft", async () => {
    await go("strategy");
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: "Export", exact: true }).click(),
    ]);
    assert.match(
      download.suggestedFilename(),
      /^phase-control-targets-[a-z0-9-]+-\d{4}-\d{2}-\d{2}\.json$/,
    );
    const file = JSON.parse(await readFile(await download.path(), "utf8"));
    assert.equal(file.format, "phase-control-targets");
    assert.ok(file.zones["1"].settings.p1_target_vwc > 0);
    assert.equal(file.zones["1"].settings.plant_count, undefined, "the hardware stays out");
    // A tester's copy: a bigger first P1 shot, a lower peak target, and their own lights hours.
    file.zones["1"].settings.p1_initial_shot_size += 1;
    file.zones["1"].settings.p1_target_vwc -= 2;
    file.room_settings.lights_on_hour = (file.room_settings.lights_on_hour + 1) % 24;
    const upload = (name, text) =>
      page.getByLabel("Import targets").setInputFiles({
        name,
        mimeType: "application/json",
        buffer: Buffer.from(text),
      });
    await upload("targets.json", JSON.stringify(file));
    const loaded = page.locator(".targets-loaded");
    await expectVisible(loaded.getByText(/^Loaded 1 change from /));
    await expectVisible(loaded.getByText(/^Left as this room has them: Lights on\.$/));
    // Zone 1's supervisor sets its peak target, so the file's is left to it.
    assert.equal(
      await loaded.locator("[data-auto-left]").innerText(),
      "Left to Auto setpoints, which sets them in this room: Zone 1 · Peak VWC target.",
    );
    // One change in the draft, named at the foot. It waits to be saved or discarded before another
    // file goes in.
    await expectVisible(saveBand(page).getByText(/^First P1 shot from /));
    assert.equal(
      await page.getByRole("button", { name: "Import", exact: true }).isDisabled(),
      true,
    );
    await save().click();
    await expectVisible(page.getByRole("dialog").getByText(/First P1 shot/));
    await confirm(page, "Cancel");
    await axe("Today, a targets file loaded into the draft");
    await discard().click();
    await upload("not-targets.json", "{}");
    await expectVisible(page.getByText("That file isn’t a PHASE Control targets file."));
    assert.equal(await saveBand(page).count(), 0, "a file that isn't one loads nothing");
  });
  await check("strategy: Schedule and Today say which of them is in charge", async () => {
    await go("strategy");
    // No schedule armed: Today runs the room, and says so.
    await expectVisible(
      page.getByText("Flower 2 runs on these every day, until you change them or arm a schedule."),
    );
    // Schedule: four steps with the current one marked. Arming it moves the step and tells Today.
    await openView("Strategy", "Schedule");
    await expectPage("Schedule", "Schedule");
    const current = page.locator('.steps [aria-current="step"] strong');
    assert.equal(await page.locator(".steps li").count(), 4);
    assert.equal(await current.innerText(), "Not armed");
    const status = page.getByRole("region", { name: "Schedule status", exact: true });
    await status.getByRole("button", { name: "Arm schedule", exact: true }).click();
    await confirm(page, "Arm it");
    await expectVisible(status.getByText("This schedule is armed", { exact: true }));
    assert.equal(await current.innerText(), "Armed");
    await axe("Schedule, armed");
    await view(page, "Today");
    // Today's targets still run until then, and Today leads to the schedule.
    await expectVisible(page.getByText(/^A schedule is armed\./));
    assert.equal(await box("zone_1_p2_shot_size").isDisabled(), false);
    await axe("Today with a schedule armed");
    await page.getByRole("link", { name: /^Open (the )?schedule$/i }).click();
    await expectPage("Schedule", "Schedule");
    await status.getByRole("button", { name: "Disarm", exact: true }).click();
    await confirm(page, "Disarm it");
    assert.equal(await current.innerText(), "Not armed");
    // One entry in the menu for the two, and the browser's own back and forward between them.
    assert.equal(await page.locator("nav.app-nav button", { hasText: "Schedule" }).count(), 0);
    await page.goBack();
    await expectPage("Today’s targets", "Today");
    await page.goForward();
    await expectPage("Schedule", "Schedule");
  });

  // ---------------------------------------------------------------- overview
  const AT = (hour, minute = 0, second = 0) => new Date(2026, 8, 20, hour, minute, second);
  const row = (zone, on = page) => on.locator(`[data-zone-row="${zone}"]`);
  const fact = (zone, name, on = page) =>
    row(zone, on)
      .locator(".zone-row-facts dt")
      .filter({ hasText: new RegExp(`^${name}$`) })
      .locator("xpath=following-sibling::dd[1]");
  /** Coming up's or Earlier today's lines, all of them: when, for whom, and what. */
  async function listed(on, list) {
    const card = on.locator(list);
    await card.locator("li").first().waitFor();
    const more = card.getByRole("button", { name: /^Show all \d+$/ });
    if (await more.count()) await more.click();
    return card.locator("li").evaluateAll((items) =>
      items.map((item) => {
        const say = (part) => item.querySelector(part)?.textContent.trim() ?? "";
        return {
          when: item.querySelector(".day-list-when")?.firstChild?.textContent.trim() ?? "",
          who: say(".day-list-who"),
          what: say("p"),
        };
      }),
    );
  }
  const drawn = (on = page) =>
    on.waitForFunction(() => {
      const rows = [...document.querySelectorAll("[data-zone-row]")];
      return rows.length > 0 && rows.every((zone) => zone.querySelector("svg path"));
    });
  await check(
    "overview: what the room is doing, then four numbers, the zones, and what is next",
    async () => {
      const room = await pinned(AT(16), "overview");
      await drawn(room);
      const order = await room.evaluate(() =>
        ["[data-room-status]", "[data-room-stats]", "[data-zones]", "[data-coming-up]"].map(
          (part) => document.querySelector(part).getBoundingClientRect().top,
        ),
      );
      assert.deepEqual(
        [...order].sort((a, b) => a - b),
        order,
      );
      // The band says it in a sentence, with the shot running now counted down.
      const band = room.locator('[data-room-status="room:"]');
      await expectVisible(
        room.getByRole("heading", { name: "Flower 2 is watering Zone 1", level: 1 }),
      );
      assert.match(await words(band), /A 2\.5% maintenance shot with about 1 min 10 s to go\./);
      assert.match(await words(band), /Steering on Today’s targets Change/);
      await expectVisible(band.getByRole("img", { name: /^The shot is \d+% done$/ }));
      // Its four numbers: the next shot, the water so far, the lights, and the reservoir.
      const stats = await room.locator("[data-room-stats] .stat").allInnerTexts();
      assert.equal(stats.length, 4);
      assert.match(
        stats[1].replace(/\s+/g, " "),
        /^[\d.]+ L given today, \d+ mL a plant over \d+ shots$/,
      );
      assert.match(stats[2].replace(/\s+/g, " "), /^6 h until lights off at /);
      assert.match(stats[3].replace(/\s+/g, " "), /^29% left in the reservoir, refill due /);
      // Each zone's row: its reading, its day, and what it has had.
      for (const zone of [1, 2, 3]) {
        assert.match(await words(row(zone, room).locator(".zone-row-vwc")), /^[\d.]+%$/);
        assert.match(await words(fact(zone, "Water", room)), /^[\d.]+ of 80 L$/);
        assert.match(
          (await row(zone, room)
            .locator(".zone-plot svg, svg.zone-plot, [role=img]")
            .first()
            .getAttribute("aria-label")) ?? "",
          new RegExp(`^Zone ${zone}`),
        );
      }
      await room.context().close();
    },
  );
  await check("overview: Coming up, each zone's Next, its chart and the band agree", async () => {
    // A grow, 2026-10-19: the list, the card and the chart each worked it out for themselves, and
    // differed. A shot several zones take together is each one's next.
    for (const at of [AT(12, 30), AT(16), AT(17, 43)]) {
      const room = await pinned(at, "overview");
      await drawn(room);
      const items = (await listed(room, "[data-coming-up]")).filter((item) =>
        /shot/i.test(item.what),
      );
      assert.ok(items.length > 0);
      for (const zone of [1, 2, 3]) {
        const said = await words(fact(zone, "Next", room));
        if (said === "Now") continue; // a shot is running, or due
        const first = items.find(
          (item) => item.who === "All zones" || item.who.split(", ").includes(`Zone ${zone}`),
        );
        assert.equal(said, first?.when ?? "None due", `Zone ${zone} at ${at.toLocaleTimeString()}`);
      }
      // The band and the first number name the same one.
      const next = await words(room.locator('[data-stat="next"]'));
      const head = items[0];
      if (head.when !== "Now") {
        assert.ok(next.startsWith(head.when), `${next} for ${JSON.stringify(head)}`);
        assert.ok((await words(room.locator("[data-room-status]"))).includes(head.when));
      }
      await room.context().close();
    }
  });
  await check(
    "overview: a zone's name opens its page, and its ⋯ holds what can be done to it",
    async () => {
      await go("overview");
      await page.getByRole("button", { name: "Zone 2", exact: true }).click();
      await expectPage(/^Zone 2 /);
      assert.equal(new URL(page.url()).hash, "#/zone?zone=2");
      await page.goBack();
      await expectPage(/^Flower 2 is /);
      const phase = await page.evaluate(
        () => document.querySelector('[data-zone-row="1"]') && null,
      );
      assert.equal(phase, null);
      await page.getByRole("button", { name: "Actions for Zone 1" }).click();
      const menu = page.getByRole("menu");
      await expectVisible(menu);
      const items = await menu.getByRole("menuitem").allInnerTexts();
      // The three phases it isn't in, then pausing it, its targets and its page.
      assert.equal(
        items.filter((text) => /^Move to P[0-3]/.test(text)).length,
        3,
        items.join(", "),
      );
      for (const wanted of [
        /^Pause Zone 1/,
        /^Edit (its|Zone 1’s) targets/,
        /^Open (its page|Zone 1)/,
      ])
        assert.ok(
          items.some((text) => wanted.test(text)),
          `${wanted} in ${items.join(", ")}`,
        );
      await axe("zone actions menu");
      const move = items.find((text) => /^Move to/.test(text));
      await menu.getByRole("menuitem", { name: move }).click();
      const review = page.getByRole("dialog", { name: /^Move Zone 1 to P[0-3]\?$/ });
      await expectVisible(review);
      assert.match(await words(review), /P[0-3] → P[0-3]/);
      await confirm(page, "Cancel");
    },
  );
  await check("overview: one switch flips every zone, through the review", async () => {
    // Flower 1's zone 3 is paused for inspection: the switch is on while any zone is on, as the
    // entities card's header toggle is, and switching it on again switches zone 3 on too.
    await go("overview", "room:f1_");
    const all = page.getByRole("switch", { name: "Every zone in Flower 1", exact: true });
    const count = page.locator(".all-zones-count");
    const flip = async (title, rows, action, after) => {
      await all.click();
      const review = page.getByRole("dialog", { name: title });
      await expectVisible(review);
      assert.deepEqual(
        await review.locator(".review-row strong").allInnerTexts(),
        rows.map((zone) => `Zone ${zone} scheduling`),
      );
      await axe(`every zone: ${action}`);
      await confirm(page, action);
      assert.equal(await count.innerText(), after);
    };
    assert.equal(await all.getAttribute("aria-checked"), "true");
    assert.equal(await count.innerText(), "2 of 3 zones on");
    await flip(/^Pause every zone/, [1, 2], "Pause them", "0 of 3 zones on");
    assert.equal(await all.getAttribute("aria-checked"), "false");
    await flip(/^Switch every zone on/, [1, 2, 3], "Switch them on", "3 of 3 zones on");
    assert.equal(await all.getAttribute("aria-checked"), "true");
  });
  await check("overview: Watching only says so, and starts steering where it says it", async () => {
    // Watching only: the room on, its watering (engine) switch off. A grow, 2026-10-17: the
    // Overview said Not watering with no way back but a small pill, beside a Critical "needs
    // attention" card for its zone whose only button was View zone.
    await go("overview", "room:f1_");
    await runRoom("Watching only");
    const band = page.locator('[data-room-status="room:f1_"]');
    await expectVisible(
      page.getByRole("heading", { name: "Flower 1 isn’t being watered", level: 1 }),
    );
    assert.match(
      await words(band),
      /The room is Watching only\. The controller reads the probes and follows the phases, but opens no valve\./,
    );
    const start = band.getByRole("button", { name: "Start steering…", exact: true });
    await expectVisible(start);
    // The demo's controller holds the zones it would water, as the controller does: they are not
    // a fault of their own, so nothing needs attention, and no zone has a shot coming.
    assert.equal(
      await page
        .locator("[data-needs-you]")
        .getByText(/needs? attention/)
        .count(),
      0,
    );
    assert.equal(await words(fact(1, "Next")), "None");
    assert.match(
      await words(page.locator('[data-stat="next"]')),
      /^None no shots while it isn’t steering$/,
    );
    // Nothing draws on its reservoir either, so no refill is due.
    await chooseRoom("Flower 2");
    assert.match(
      await words(page.locator('[data-stat="reservoir"]')),
      /refill due (today|tomorrow)/,
    );
    await runRoom("Room off");
    assert.equal(await words(page.locator('[data-stat="reservoir"]')), "29% left in the reservoir");
    await openView("Feed", "Reservoir");
    await expectVisible(
      page.getByText(
        "The room is switched off, so nothing draws on it and it won’t refill itself.",
      ),
    );
    await chooseRoom("Flower 1");
    await hash("overview");
    // Its chip says so on every page, without the colour of something wrong.
    const chip = page.locator("nav.room-chips .room-chip", { hasText: "Flower 1" });
    assert.match(await words(chip), /Watching only$/);
    assert.equal(await chip.getAttribute("data-tone"), "off");
    // Another room selected, on another page: a write reaches only the selected room, so its line
    // opens Flower 1 ...
    await chooseRoom("Flower 2");
    await hash("activity");
    const line = page.locator('.status-line[data-room="room:f1_"]');
    assert.match(await words(line), /Not watering\. The room is Watching only\. /);
    await line.getByRole("link", { name: "Open Flower 1", exact: true }).click();
    await expectPage("Flower 1 isn’t being watered");
    assert.equal(await currentRoom(page), "Flower 1");
    // ... whose own line, on any page, starts steering after the review.
    await hash("activity");
    await line.getByRole("button", { name: "Start steering…", exact: true }).click();
    const review = page.getByRole("dialog", { name: "Start steering Flower 1?", exact: true });
    assert.match(await words(review), /Flower 1 watering Off → On/);
    await confirm(page, "Cancel");
    // On the Overview, the band's button does it, and goes.
    await hash("overview");
    await start.click();
    await confirm(page, "Start steering");
    await expectVisible(band.getByText(/^Steering on/));
    assert.equal(await start.count(), 0);
  });
  await check("overview: Open to zones puts them first, on this device", async () => {
    await go("settings");
    const choice = page.getByRole("switch", { name: "Open to zones", exact: true });
    assert.equal(await choice.getAttribute("aria-checked"), "false");
    await choice.click();
    await hash("overview");
    const tops = () =>
      page.evaluate(() =>
        ["[data-room-status]", "[data-zones]", "[data-room-stats]"].map(
          (part) => document.querySelector(part).getBoundingClientRect().top,
        ),
      );
    const slim = page.locator(".band-slim");
    await expectVisible(slim);
    let [band, zones, stats] = await tops();
    assert.ok(band < zones && zones < stats, `${band}, ${zones}, ${stats}`);
    assert.ok((await slim.boundingBox()).height < 90, "one line");
    // The way to change how the room runs is still on it.
    await runRoom("Watching only");
    // What needs someone still comes first: the band is itself again, over it.
    await expectVisible(
      page.getByRole("heading", { name: "Flower 2 isn’t being watered", level: 1 }),
    );
    await inBothThemes("open to zones", async () => {
      await drawn();
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await noOverflow();
    [band, zones, stats] = await tops();
    assert.ok(band < zones && zones < stats, `on a phone: ${band}, ${zones}, ${stats}`);
    // The first of them is on the screen without scrolling, the demo's banner (which a real room
    // doesn't have) left out.
    const banner = (await page.locator(".demo-banner").boundingBox()).height;
    assert.ok(zones - banner < 480, `the zones start at ${zones}px on a phone`);
    // Off again, it opens as it always has.
    await hash("settings");
    await choice.click();
    await hash("overview");
    await page.locator("[data-zones]").waitFor();
    assert.equal(await slim.count(), 0);
  });
  await check("overview: today's events say who changed a setting, and what it was", async () => {
    // The demo day at 4 PM: Auto setpoints moved zone 1's peak target, and the demo's grower raised
    // zone 2's maximum EC, which ended its high-EC hold.
    const room = await pinned(AT(16), "overview");
    const changes = {
      "Zone 1": /^Peak target lowered to 58% \(was 60%\)\s*by Auto setpoints$/,
      "Zone 2": /^Maximum EC raised to 9 mS\/cm \(was 3\.3 mS\/cm\)\s*by Alex$/,
    };
    // Who made a change comes from the logbook, after the history.
    const named = (list) =>
      room.waitForFunction(
        (part) => /by (Auto setpoints|Alex)/.test(document.querySelector(part)?.textContent ?? ""),
        list,
      );
    await listed(room, "[data-earlier-today]");
    await named("[data-earlier-today]");
    const day = await listed(room, "[data-earlier-today]");
    for (const [zone, pattern] of Object.entries(changes))
      assert.ok(
        day.some((item) => item.who === zone && pattern.test(item.what)),
        `${pattern} in:\n${day.map((item) => `${item.who} ${item.what}`).join("\n")}`,
      );
    // And each zone's own, on its page.
    for (const [zone, pattern] of Object.entries(changes)) {
      await room.evaluate((id) => (location.hash = `#/zone?zone=${id}`), zone.slice(-1));
      await expectVisible(room.getByRole("heading", { level: 1, name: new RegExp(`^${zone} `) }));
      const events = room.locator("[data-zone-events]");
      const more = events.getByRole("button", { name: /^Show all \d+$/ });
      await more.click();
      await room.waitForFunction(
        (source) =>
          [...document.querySelectorAll("[data-zone-events] li p")].some((item) =>
            new RegExp(source).test(item.textContent.trim()),
          ),
        pattern.source,
      );
    }
    await room.context().close();
  });
  await check("overview: Yesterday lists the grow-day before, lights-on to lights-on", async () => {
    // A shot before lights-on left Earlier today by the time anyone looked. The demo room's lights
    // come on at 10:00: at 10:40 its day so far is that morning's phase changes, and the day before
    // ran from its 10:00 to today's.
    const room = await pinned(AT(10, 40), "overview");
    const earlier = room.locator("[data-earlier-today]");
    const pick = (name) => earlier.getByRole("button", { name, exact: true });
    await expectVisible(earlier.getByRole("heading", { name: "Earlier today" }));
    assert.equal(await pick("Today").getAttribute("aria-pressed"), "true");
    await listed(room, "[data-earlier-today]");
    await room.waitForFunction(() =>
      /by Auto setpoints/.test(document.querySelector("[data-earlier-today]")?.textContent ?? ""),
    );
    const today = await listed(room, "[data-earlier-today]");
    assert.ok(
      // The demo's first zone always has a shot running.
      today.every((item) => /^Into P0|by Auto setpoints$|^Shot, .+ so far$/.test(item.what)),
      today.map((item) => item.what).join("\n"),
    );
    await pick("Yesterday").click();
    await expectVisible(earlier.getByRole("heading", { name: "Yesterday" }));
    assert.equal(await pick("Today").getAttribute("aria-pressed"), "false");
    await earlier.getByRole("button", { name: /^Show all \d+$/ }).click();
    await room.waitForFunction(() =>
      /by Alex/.test(document.querySelector("[data-earlier-today]")?.textContent ?? ""),
    );
    const day = await listed(room, "[data-earlier-today]");
    // It says which hours those were.
    assert.match(
      await words(earlier.locator(".source")),
      /^From lights on, Saturday 10:00 AM, to lights on, Sunday 10:00 AM\.$/,
    );
    // Newest first: the evening's move into P3 at the top, the ramp and the top-ups under it, and
    // nothing left going.
    assert.match(day[0].what, /^Into P3/);
    for (const pattern of [/^Ramp-up shot, /, /^Maintenance shot, /])
      assert.ok(
        day.some((item) => pattern.test(item.what)),
        `${pattern}`,
      );
    assert.ok(
      day.every((item) => !/ so far\b/.test(item.what)),
      "nothing is still running",
    );
    assert.ok(day.length > today.length);
    await pick("Today").click();
    await expectVisible(earlier.getByRole("heading", { name: "Earlier today" }));
    await room.context().close();
  });
  await check(
    "overview: a zone's day is marked in red where a shot was held for something that needs someone",
    async () => {
      // The demo's day at 4 PM: Flower 1's zone 3 has been paused since about 2 PM, and Flower 2's
      // zone 2 was held by its high EC for a few minutes after 1 PM.
      for (const [id, zone] of [
        ["room:f1_", 3],
        ["room:", 2],
      ]) {
        const room = await pinned(AT(16), "overview", { room: id });
        await drawn(room);
        const held = (which) => row(which, room).locator(".held-mark");
        await held(zone).first().waitFor({ state: "attached" });
        for (const other of [1, 2, 3].filter((which) => which !== zone))
          assert.equal(await held(other).count(), 0, `zone ${other} of ${id} was not held`);
        await expectVisible(
          room.locator("[data-zones]").getByText("Watering held", { exact: true }),
        );
        await room.context().close();
      }
    },
  );
  await check("overview: per plant is the room's choice, made in Settings", async () => {
    const water = () => words(fact(1, "Water"));
    await go("overview");
    const litres = /^[\d.]+ of 80 L$/;
    assert.match(await water(), litres);
    const total = Number.parseFloat(await water());
    const choice = page.getByRole("group", { name: "Water today, shown as", exact: true });
    const pick = async (name) => {
      await hash("settings");
      await choice.getByRole("button", { name, exact: true }).click();
      await expectVisible(choice.getByRole("button", { name, exact: true, pressed: true }));
      await hash("overview");
      await drawn();
    };
    await pick("Per plant");
    const each = total / 36;
    const said = await water();
    assert.match(said, /^[\d.]+ (mL|L) of 2\.22 L$/, said);
    const [, value, unit] = /^([\d.]+) (mL|L)/.exec(said);
    assert.ok(
      Math.abs(Number(value) / (unit === "mL" ? 1000 : 1) - each) < 0.01,
      `${said} of ${total} L`,
    );
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await water(), said);
    await noOverflow();
    await page.setViewportSize({ width: 1440, height: 1000 });
    // The choice is Flower 2's: Flower 1 still shows each zone's total.
    await chooseRoom("Flower 1");
    await expectPage(/^Flower 1 /);
    assert.match(await water(), litres);
    await chooseRoom("Flower 2");
    await pick("Zone total");
    assert.match(await water(), litres);
  });
  await check("overview: two screens at most on a laptop", async () => {
    // 1440×800 ≈ the browser window of a 1440×900 laptop. It was 3.2 screens tall once.
    await page.setViewportSize({ width: 1440, height: 800 });
    await go("overview");
    await drawn();
    const height = await page.evaluate(() => {
      // A live Overview has no demo banner: the room it takes here is not counted.
      const banner = document.querySelector(".demo-banner");
      return (
        document.documentElement.scrollHeight -
        (banner.nextElementSibling.getBoundingClientRect().top - banner.getBoundingClientRect().top)
      );
    });
    assert.ok(height <= 2.1 * 800, `the Overview is ${height}px tall in an 800px window`);
  });

  // ---------------------------------------------------------------- a zone's own page
  await check("zone: its day against yesterday, a typical day and its targets", async () => {
    const room = await pinned(AT(16), "zone?zone=1");
    const day = room.locator("[data-day-chart]");
    await expectVisible(day.getByRole("heading", { name: /^It peaked at [\d.]+% at / }));
    await expectVisible(day.getByRole("heading", { name: /^EC is [\d.]+, / }));
    await expectVisible(
      day.getByRole("heading", { name: /^\w+ shots so far, [\d.]+ L of its 80 L limit$/ }),
    );
    const moisture = day.locator(".chart-block").first();
    const line = (name) => moisture.locator(`svg .${name}`);
    await line("line-context").first().waitFor({ state: "attached" });
    for (const name of ["line-actual", "line-plan", "line-context", "level-line"])
      assert.equal(await line(name).count(), 1, name);
    // Each line but the reading can be put away, and stays away in this browser.
    const toggle = (name) => moisture.getByRole("button", { name, exact: true });
    for (const [name, mark] of [
      ["Forecast", "line-plan"],
      ["Yesterday", "line-context"],
      ["What it aims for", "level-line"],
    ]) {
      assert.equal(await toggle(name).getAttribute("aria-pressed"), "true");
      await toggle(name).click();
      assert.equal(await line(mark).count(), 0, `${name} goes`);
    }
    await room.reload({ waitUntil: "networkidle" });
    await line("line-actual").waitFor({ state: "attached" });
    assert.equal(await toggle("What it aims for").getAttribute("aria-pressed"), "false");
    for (const name of ["Forecast", "Yesterday", "What it aims for"]) await toggle(name).click();
    await room.getByLabel("Compare with").selectOption("typical");
    await line("typical-area").waitFor({ state: "attached" });
    await room.getByLabel("Compare with").selectOption("none");
    assert.equal(await line("typical-area").count(), 0);
    assert.equal(await line("line-context").count(), 0);
    // The three charts share their hours: now is at the same place on each.
    const now = await day
      .locator("svg .now-line")
      .evaluateAll((all) => all.map((mark) => Math.round(mark.getBoundingClientRect().x)));
    assert.equal(now.length, 3);
    assert.ok(Math.max(...now) - Math.min(...now) <= 1, now.join(", "));
    await room.context().close();
  });
  await check("zone: pointing at its day says what it read and what was due then", async () => {
    const room = await pinned(AT(16), "zone?zone=1");
    const chart = room.locator("[data-day-chart] [role=img]").first();
    await chart.scrollIntoViewIfNeeded();
    const box = await chart.boundingBox();
    const tip = async (share) => {
      await room.mouse.move(box.x + box.width * share, box.y + box.height * 0.6);
      return words(room.locator(".chart-tip, [data-chart-tip]").first());
    };
    assert.match(await tip(0.25), /%.*read/);
    assert.match(await tip(0.4), /%.*forecast/);
    await room.context().close();
  });
  await check("zone: it says what the controller waits for next, by its phase", async () => {
    // The controller's own thresholds against the readings now, as the demo's controller publishes
    // them.
    for (const [at, pattern] of [
      [AT(12, 30), /ramp shot (due|at .+) \(VWC [\d.]+% under [\d.]+%\)/i],
      [
        AT(16),
        /shot when VWC < [\d.]+% \(now [\d.]+%[^)]*\) · dilution if pwEC > [\d.]+ \(now [\d.]+\) · P3 by /i,
      ],
      [AT(23, 30), /dryback|P0 at/i],
    ]) {
      const room = await pinned(at, "zone?zone=2");
      const status = room.locator('p[data-zone-status="2"]');
      await status.waitFor();
      assert.match(await words(status), pattern, at.toLocaleTimeString());
      await room.context().close();
    }
  });
  await check("zone: it is moved to a phase by hand, through the review", async () => {
    await go("zone?zone=1");
    const picker = page.getByRole("group", { name: "Move Zone 1 to" });
    await expectVisible(picker);
    const now = () => picker.locator('[aria-pressed="true"]').innerText();
    const from = (await now()).slice(0, 2);
    const to = from === "P2" ? "P1" : "P2";
    await picker.getByRole("button", { name: new RegExp(`^${to}`) }).click();
    const review = page.getByRole("dialog", { name: `Move Zone 1 to ${to}?`, exact: true });
    await expectVisible(review);
    await axe("zone phase review");
    await review.locator(".dialog-footer button").last().click();
    await review.waitFor({ state: "detached" });
    assert.equal((await now()).slice(0, 2), to);
  });
  await check("zone: it is paused and started again, through the review", async () => {
    await go("zone?zone=2");
    await page.getByRole("button", { name: "Pause Zone 2…", exact: true }).click();
    await page.getByRole("dialog").locator(".dialog-footer button").last().click();
    await expectPage("Zone 2 is paused");
    await expectVisible(
      page.getByText(/^Paused, Zone 2 gets no water at all, not even a rescue shot\./),
    );
    await hash("overview");
    await expectVisible(
      row(2)
        .getByText(/paused/i)
        .first(),
    );
    await hash("zone?zone=2");
    await page.getByRole("button", { name: "Start Zone 2 again…", exact: true }).click();
    await page.getByRole("dialog").locator(".dialog-footer button").last().click();
    await expectVisible(page.getByRole("button", { name: "Pause Zone 2…", exact: true }));
  });
  await check("zone: with two probes, it chooses how each reading combines them", async () => {
    await go("zone?zone=1");
    const moisture = page.getByLabel("Moisture from 2 probes");
    const options = await moisture.locator("option").allInnerTexts();
    const [, average] = /^Average · ([\d.]+)%$/.exec(options[0]);
    const low = Math.round((Number(average) - 2) * 10) / 10,
      high = Math.round((Number(average) + 2) * 10) / 10;
    assert.deepEqual(options, [
      `Average · ${average}%`,
      `Median · ${average}%`,
      `Lowest · ${low}% (Door End moisture)`,
      `Highest · ${high}% (AC End moisture)`,
    ]);
    await expectVisible(page.getByText(`Average of 2 probes: ${low} · ${high}`));
    await moisture.selectOption("Lowest");
    const review = page.getByRole("dialog", { name: /as lowest\?$/ });
    await expectVisible(review);
    assert.match(
      await words(review),
      new RegExp(`Average \\(${average}%\\) → Lowest \\(${low}%\\)`),
    );
    await review.locator(".dialog-footer button").last().click();
    await review.waitFor({ state: "detached" });
    await expectVisible(page.getByText(`Lowest of 2 probes: ${low} · ${high}`));
    // EC is its own choice, still the average.
    assert.equal(await page.getByLabel("EC from 2 probes").inputValue(), "Average");
    // The Overview reads the zone as its probes are now combined.
    await hash("overview");
    await page.waitForFunction(
      (value) =>
        document.querySelector('[data-zone-row="1"] .zone-row-vwc')?.textContent.startsWith(value),
      String(low),
    );
  });
  // ---------------------------------------------------------------- Feed
  const tank = (id) => page.locator(`[data-stock-tank="${id}"]`);
  const cell = (tankRow, label) => tankRow.locator(`[data-label="${label}"]`).innerText();
  await check(
    "feed: stock tanks are refilled, set and added, and a batch takes the recipe's",
    async () => {
      await go("reservoir");
      await expectVisible(tank("balance"));
      assert.equal(await page.locator("[data-stock-tank]").count(), 4);
      await expectVisible(
        page.getByRole("heading", { name: /^Enough stock for about \d+ more batches$/ }),
      );
      // Balance starts within half again of its low mark: amber, with the batches left in it.
      assert.equal(
        await tank("balance").locator("[data-stock-status]").getAttribute("data-stock-status"),
        "high",
      );
      // What a batch takes is the feed recipe's: Flower gives 150 mL of Balance from doser 3.
      assert.equal(await cell(tank("balance"), "Each batch"), "150 mL");
      assert.match(await words(tank("balance").locator("th")), /^Balance Doser 3$/);
      await tank("balance")
        .getByRole("button", { name: /^Refilled/ })
        .click();
      await page.locator('[data-stock-tank="balance"] [data-stock-status="normal"]').waitFor();
      assert.match(
        await words(tank("balance").locator('[data-label="Left in the tank"]')),
        /10 of 10 L$/,
      );
      await tank("cleanse")
        .getByRole("button", { name: /^Set level/ })
        .click();
      await page.getByRole("dialog").getByLabel("Left in the tank").fill("0.8");
      await confirm(page, "Save level");
      await page.locator('[data-stock-tank="cleanse"] [data-stock-status="over"]').waitFor();
      // The heading says which one, before how long the rest lasts.
      await expectVisible(
        page.getByRole("heading", { name: "Cleanse is running low", exact: true }),
      );
      // A tank is its name, capacity, level, low mark and doser.
      await page.getByRole("button", { name: "Edit stock tanks" }).click();
      const editor = page.getByRole("dialog");
      await editor.getByRole("button", { name: "Add a stock tank" }).click();
      await editor.getByLabel("Name", { exact: true }).last().fill("Fade");
      const doser = editor.getByLabel("Doser", { exact: true }).last();
      assert.deepEqual(await doser.locator("option").allInnerTexts(), [
        "None",
        "1, Core",
        "2, Bloom",
        "3, Balance",
        "4, Cleanse",
      ]);
      // The Fade bottle shares doser 2 with Bloom (bottles swapped between stages).
      await doser.selectOption("2");
      await axe("stock tank editor");
      await confirm(page, "Save stock tanks");
      await expectVisible(tank("fade"));
      assert.equal(
        await cell(tank("bloom"), "Each batch"),
        "750 mL",
        "Flower gives 750 mL from doser 2",
      );
      // Flower puts Bloom on doser 2, so the Fade bottle beside it takes nothing this week.
      assert.equal(await cell(tank("fade"), "Each batch"), "-");
      await page.locator(".stock-history > summary").click();
      await expectVisible(page.getByRole("region", { name: "Recent batches", exact: true }));
      await axe("stock tanks after edits");
      await page.setViewportSize({ width: 390, height: 844 });
      await noOverflow();
    },
  );
  const batch = page.locator("[data-batch-status]");
  const steps = () =>
    batch.locator(".batch-steps > li strong, .batch-steps > li .batch-step-name").allInnerTexts();
  const recipe = (name) => page.locator(`[data-recipe="${name}"]`);
  await check(
    "feed: a refill waits until its fill fits, then mixes in the recipe's order",
    async () => {
      await go("reservoir");
      await expectVisible(batch);
      assert.equal(await batch.getAttribute("data-batch-status"), "idle");
      // Half the fill, each dose in the recipe's order while the rest of it runs, then the rest.
      assert.deepEqual(await steps(), [
        "Fill half",
        "Core",
        "Bloom",
        "Balance",
        "Cleanse",
        "Fill the rest",
      ]);
      await expectVisible(page.getByRole("heading", { name: "Next batch, 150 L of Flower feed" }));
      // A refill by hand is a test, under Rooms & hardware. At 29%, with 1% holding 2.07 L, a 150 L fill
      // (about 72%) could overflow it: the dialog says why the controller would not start it, and only
      // someone who has checked that it fits can run it anyway.
      await batch.getByRole("button", { name: "Refill by hand…" }).click();
      const tests = page.locator("[data-room-tests]");
      await expectVisible(tests);
      await tests.getByRole("button", { name: "Run a test refill" }).click();
      const dialog = page.getByRole("dialog");
      await expectVisible(
        dialog.getByText(/reads 29%, and its 150 L fill adds about 72%, so it could overflow/),
      );
      assert.equal(
        await dialog.getByRole("button", { name: "Refill and mix", exact: true }).isDisabled(),
        true,
      );
      await dialog
        .getByLabel(/Run anyway: I have checked that the reservoir has room for 150\sL/)
        .check();
      assert.equal(
        await dialog.getByRole("button", { name: "Refill and mix anyway" }).isDisabled(),
        false,
      );
      await axe("test refill that could overflow, run anyway");
      await confirm(page, "Cancel");

      // Each recipe doses in its own order: drag Core's row below Balance's by its handle, as with a
      // finger or a mouse.
      await openView("Feed", "Recipes");
      const flower = recipe("Flower");
      const rows = flower.locator("[data-dose]");
      const order = () => rows.evaluateAll((all) => all.map((row) => Number(row.dataset.dose)));
      assert.deepEqual(await order(), [1, 2, 3, 4]);
      await rows.nth(2).scrollIntoViewIfNeeded(); // the mouse only reaches what is on screen
      const from = await rows.nth(0).locator(".feed-grip").boundingBox();
      const target = await rows.nth(2).boundingBox();
      await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
      await page.mouse.down();
      await page.mouse.move(from.x + from.width / 2, target.y + target.height * 0.75, { steps: 8 });
      await page.mouse.up();
      assert.deepEqual(await order(), [2, 3, 1, 4]);
      // The arrows move one too: Cleanse's doser first.
      for (let i = 0; i < 3; i++)
        await flower.getByRole("button", { name: "Move doser 4 earlier" }).click();
      assert.deepEqual(await order(), [4, 2, 3, 1]);
      // 1 part as mL of nutrient in each 150 L fill: 240 mL makes 5 parts of Bloom 1,200 mL, whole.
      await flower.getByLabel("1 part", { exact: true }).fill("240");
      assert.equal(await flower.getByLabel("In each litre", { exact: true }).inputValue(), "1.6");
      assert.match(await words(flower.locator('[data-dose="2"] .feed-amount')), /^1,200 mL /);
      await flower.getByRole("button", { name: "About a part", exact: true }).click();
      await expectVisible(
        page.getByText(
          /1 part is 240 mL of nutrient in each 150 L fill.*Bloom is 5 × 240 = 1,200 mL\./,
        ),
      );
      await page.keyboard.press("Escape");
      // A new recipe takes the bottles the last one had, and the next stage's name.
      await page.getByRole("button", { name: "Add recipe", exact: true }).click();
      const vege = recipe("Vege");
      await expectVisible(vege);
      assert.equal(await vege.getByLabel("Doser 1 nutrient").inputValue(), "Core");
      await vege.getByLabel("Doser 1 parts").fill("4");
      await expectVisible(saveBand(page));
      await axe("feed recipes with unsaved changes");
      // A 100 L fill adds about 48%: from 29% it fits now. The fill is the Reservoir's: Reservoir and
      // Recipes share one draft, so moving between them keeps it, with nothing to discard.
      await openView("Feed", "Reservoir");
      assert.equal(await page.getByRole("dialog").count(), 0, "nothing asks to discard");
      await openGroup("Fill");
      await page.getByLabel("Fill litres", { exact: true }).fill("100");
      await axe("reservoir with unsaved changes");
      await openView("Feed", "Recipes");
      assert.equal(await vege.getByLabel("Doser 1 parts").inputValue(), "4", "the draft kept Vege");
      await openView("Feed", "Reservoir");
      await openGroup("Fill");
      assert.equal(await page.getByLabel("Fill litres", { exact: true }).inputValue(), "100");
      await save().click();
      await expectVisible(page.getByText("Saved. The controller app takes it up within a minute"));
      await saveBand(page).waitFor({ state: "detached" });
      assert.deepEqual(await steps(), [
        "Fill half",
        "Cleanse",
        "Bloom",
        "Balance",
        "Core",
        "Fill the rest",
      ]);
      // Asked for, it runs: its steps say how far it has got, and no other can be asked for.
      await batch.getByRole("button", { name: "Refill by hand…" }).click();
      await tests.getByRole("button", { name: "Run a test refill" }).click();
      await confirm(page, "Refill and mix");
      await expectVisible(tests.getByText(/Test refill asked for at .*within a minute/));
      assert.equal(
        await tests.getByRole("button", { name: "Run a test refill" }).isDisabled(),
        true,
      );
      await openView("Feed", "Reservoir");
      assert.equal(await batch.getAttribute("data-batch-status"), "filling");
      await expectVisible(page.getByRole("heading", { name: /^Refilling now/, level: 1 }));
      await expectVisible(page.getByText(/^Filling.*, .* left\. Watering in this room waits/));
      assert.equal(await batch.locator('.batch-steps > li[data-state="now"]').count(), 1);
      await axe("reservoir while a batch fills");
      await page.setViewportSize({ width: 390, height: 844 });
      await noOverflow();
    },
  );
  await check("feed: while a batch runs the band says so once, and it needs nobody", async () => {
    // Every shot in the room waits for it, which is information and not a fault. Pinned to 12:30 of
    // the demo's day, when each zone has shots to come.
    const room = await pinned(new Date(2026, 8, 20, 12, 30), "setup");
    await room
      .locator("[data-room-tests]")
      .getByRole("button", { name: "Run a test refill" })
      .click();
    await room
      .getByRole("dialog")
      .getByLabel(/^Run anyway/)
      .check();
    await confirm(room, "Refill and mix anyway");
    await room.clock.setFixedTime(new Date(2026, 8, 20, 12, 31));
    await room.evaluate(() => (location.hash = "#/overview"));
    await expectVisible(
      room.getByRole("heading", { name: "Flower 2 is refilling its reservoir", level: 1 }),
    );
    const notices = await room
      .locator("[data-needs-you] [data-severity]")
      .evaluateAll((all) => all.map((notice) => notice.dataset.severity));
    assert.ok(
      notices.every((severity) => severity === "info"),
      notices.join(", "),
    );
    assert.match(await words(room.locator('[data-stat="next"]')), /^Waiting /);
    await room.context().close();
  });
  await check("feed: the leak check's Learn again forgets what the room's shots take", async () => {
    // A grow, 18 Dec 2026: shots that gave no water had taught its leak check a sixth of what its
    // shots take, and the next normal ones held watering for a leak.
    await go("reservoir");
    const group = await openGroup("Leak check");
    const last = () => words(group.locator("[data-leak-relearn-last]"));
    assert.match(await last(), /[Nn]ever/);
    await group.getByRole("button", { name: "Learn again…" }).click();
    const dialog = page.getByRole("dialog");
    assert.match(
      await words(dialog),
      /forgets that this room’s shots take about 1\.45 L from the reservoir for each litre they give, and learns it again from the next three shots\. It judges none of those three\./,
    );
    await confirm(page, "Learn again");
    await expectVisible(
      group.getByText(
        /^Asked at .* to learn again what this room’s shots take\. .*within a minute/,
      ),
    );
    assert.match(await words(group.locator("[data-usual-draw]")), /^Learning\./);
    await axe("reservoir leak check after Learn again");
  });
  const day = (at) =>
    `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;
  await check(
    "feed: each week of the schedule has its recipe, and a pick holds until the next",
    async () => {
      await go("recipes");
      await page.getByRole("button", { name: "Add recipe", exact: true }).click();
      await expectVisible(recipe("Vege"));
      const panel = page.locator("[data-feed-schedule]");
      const status = panel.locator("[data-schedule-status]");
      // Three weeks that began 8 days ago: today is in week 2.
      await panel
        .getByLabel("Week 1 starts on")
        .fill(day(new Date(startsAt.getTime() - 8 * 86_400_000)));
      for (let i = 0; i < 3; i++)
        await panel.getByRole("button", { name: "One more week" }).click();
      await panel.locator('[data-week="1"] select').selectOption({ label: "Vege" });
      assert.equal(await panel.locator("[data-week]").count(), 3);
      assert.equal(await panel.locator('[data-week="2"]').getAttribute("data-when"), "now");
      assert.match(await words(status), /^Week 2 of 3, on Flower\. Week 3, Flower, starts on /);
      // Picked by hand while it runs: held only until the next week, and the page says so.
      const using = panel.getByLabel("Recipe in use", { exact: true });
      await using.selectOption({ label: "Vege" });
      assert.match(
        await words(status),
        /^Vege is held by hand until Week 3 starts on .+\. Then the schedule’s Flower takes over again\. If you don’t want the scheduled recipe, remove the schedule\.$/,
      );
      await axe("feed schedule with a recipe held by hand");
      await save().click();
      await expectVisible(page.getByText("Saved. The controller app takes it up within a minute"));
      await expectVisible(
        page.getByRole("heading", { name: "Vege goes in the next batch", level: 1 }),
      );
      await openView("Feed", "Reservoir");
      await expectVisible(page.getByRole("heading", { name: "Next batch, 150 L of Vege feed" }));
      await openView("Feed", "Recipes");
      // Taken away, the recipe in use stays as it was, picked by hand.
      for (let i = 0; i < 3; i++)
        await panel.getByRole("button", { name: "One week fewer" }).click();
      assert.match(
        await words(status),
        /^No schedule, so the recipe picked above stays until you pick another\./,
      );
      assert.equal(await using.locator("option:checked").innerText(), "Vege");
      await page.setViewportSize({ width: 390, height: 844 });
      await panel.getByRole("button", { name: "One more week" }).click();
      await noOverflow();
    },
  );
  await check(
    "feed: a template or a recipe file puts each nutrient on the doser that carries it",
    async () => {
      await go("recipes");
      const cards = page.locator("[data-recipe]");
      await expectVisible(cards.first());
      const before = await cards.count();
      // Athena Bloom as Chill Division runs it: each nutrient goes on the doser the room's recipes give it.
      await page.getByLabel("Start from").selectOption("athena-cd-bloom");
      await page.getByRole("button", { name: "Add recipe", exact: true }).click();
      const note = page.locator("[data-recipe-added]");
      const name = "Athena Bloom (Chill Division modified)";
      await expectVisible(
        note.getByText(`Added ${name}. Each nutrient went on the doser that carries it.`),
      );
      assert.equal(await cards.count(), before + 1);
      assert.equal(await cards.last().getByLabel("Stage", { exact: true }).inputValue(), name);
      // Its recipe file, back in: the same recipe, under a name of its own.
      const [download] = await Promise.all([
        page.waitForEvent("download"),
        cards
          .last()
          .getByRole("button", { name: /^Export/ })
          .click(),
      ]);
      assert.equal(
        download.suggestedFilename(),
        "feed-recipe-athena-bloom-chill-division-modified.json",
      );
      const file = page.getByLabel("Import a feed recipe file");
      await file.setInputFiles(await download.path());
      await expectVisible(note.getByText(/^Added Athena Bloom \(Chill Division modified\) 2\./));
      assert.equal(await cards.count(), before + 2);
      // A file that isn't one says so, and adds nothing.
      await file.setInputFiles({
        name: "not-a-recipe.json",
        mimeType: "application/json",
        buffer: Buffer.from("{}"),
      });
      await expectVisible(note.getByText(/^That file isn[’']t a PHASE Control feed recipe\.$/));
      assert.equal(await cards.count(), before + 2);
      await axe("feed recipes from a template and a recipe file");
      await page.setViewportSize({ width: 390, height: 844 });
      await noOverflow();
    },
  );

  // ---------------------------------------------------------------- Rooms & hardware
  /** Maps one entity to a part, by the words on its button. */
  async function mapTo(label, entity, on = page) {
    await on.getByRole("button", { name: `Map ${label}`, exact: true }).click();
    await on.getByRole("textbox", { name: `Search ${label} entities` }).fill(entity);
    await on.locator(".mapping-result").filter({ hasText: entity }).click();
  }
  /** Saves what the page holds, through its review. */
  async function saveSetup(on = page) {
    await saveBand(on).getByRole("button", { name: "Save", exact: true }).click();
    await on.getByRole("dialog", { name: /^Save / }).waitFor();
    await confirm(on, "Save");
  }
  /** Watering off, from the band that says a switch can't move while it is on. */
  async function wateringOff(on = page) {
    await saveBand(on)
      .getByRole("button", { name: /^Switch watering off/ })
      .click();
    await on.getByRole("dialog").locator(".dialog-footer button").last().click();
    await on.locator("[data-switching]").waitFor({ state: "detached" });
  }
  await check("setup: every part says what it is mapped to, or that it isn't", async () => {
    await go("setup");
    await expectVisible(page.locator("#room-name"));
    for (const id of ["zone-1", "reservoir"]) await openGroup(id);
    const pickers = await page.locator(".mapping-picker").evaluateAll((all) =>
      all.map((picker) => ({
        label: picker.querySelector(".mapping-label").textContent.trim(),
        empty: picker.querySelector(".mapping-button").hasAttribute("data-empty"),
        says: picker.querySelector(".mapping-button").textContent.trim(),
      })),
    );
    assert.ok(pickers.length > 8);
    for (const { label, empty, says } of pickers) {
      assert.ok(says, `${label} says something`);
      assert.equal(/^Choose (one|probes)$/.test(says), empty, `${label}: ${says}`);
    }
    // The drawing has the same parts in the order the water goes, and the page says the controller
    // has them.
    const drawing = page.getByRole("group", { name: "How water reaches each zone" });
    assert.match(
      await words(drawing),
      /Reservoir .*Pump switch\.demo_pump Main line .*Zone 1 switch\.demo_valve_1 Zone 2 switch\.demo_valve_2 Zone 3 switch\.demo_valve_3/,
    );
    await expectVisible(page.locator('[data-mapping="confirmed"]'));
    await axe("rooms & hardware, opened");
    await page.setViewportSize({ width: 390, height: 844 });
    await noOverflow();
  });
  await check(
    "setup: the checks are ticked off, on this device, and a test shot says what it gives",
    async () => {
      await go("setup");
      const tests = page.locator("[data-room-tests]");
      await expectVisible(tests);
      const ticks = tests.getByRole("button", { name: /^Step \d+ done$/ });
      const count = await ticks.count();
      assert.ok(count >= 7, `${count} steps`);
      await ticks.nth(0).click();
      await ticks.nth(2).click();
      await expectVisible(tests.getByText(new RegExp(`^2 of ${count} ticked`)));
      await page.reload({ waitUntil: "networkidle" });
      await expectVisible(tests.getByText(new RegExp(`^2 of ${count} ticked`)));
      await tests.getByLabel("Zone to test").selectOption({ label: "Zone 2" });
      await tests.getByRole("button", { name: "Run a test shot" }).click();
      const dialog = page.getByRole("dialog", { name: "Water Zone 2 for 10 seconds now?" });
      // 36 plants with one 4 L/h dripper each: 10 s gives 0.4 L.
      await expectVisible(dialog.getByText(/About 0\.4 L across 36 plants, 11 mL each/));
      await axe("test shot dialog");
      await confirm(page, "Run the test shot");
      await expectVisible(tests.getByText(/Test shot for Zone 2 asked for at .*within a minute/));
      // A change not saved yet: a test runs on what is saved, so none runs until it is.
      await page.locator("#room-name").fill("Renamed");
      await expectVisible(tests.getByText(/Save or discard your changes first/));
      assert.equal(await tests.getByRole("button", { name: "Run a test shot" }).isDisabled(), true);
    },
  );
  await check(
    "setup: a room without a reservoir is sent there to map one, and tests no refill",
    async () => {
      await go("reservoir", "room:f1_");
      await expectVisible(page.getByText("No reservoir is mapped", { exact: true }));
      await page.getByRole("button", { name: "Map them in Rooms & hardware" }).click();
      await expectPage("Rooms & hardware", "Rooms & hardware");
      const group = await openGroup("reservoir");
      // Its level sensor, two valves and six dosers.
      assert.equal(await group.locator(".mapping-picker").count(), 9);
      const tests = page.locator("[data-room-tests]");
      await expectVisible(tests.getByRole("button", { name: "Run a test shot" }));
      assert.equal(await tests.getByText(/refill/i).count(), 0);
    },
  );
  await check("setup: a room that cannot refill shows its level, and no refill", async () => {
    // Flower 2 without its recirculation valve: nothing can refill it. (A switch needs watering off.)
    await go("overview");
    await runRoom("Watching only");
    await hash("setup");
    await openGroup("reservoir");
    await page.getByRole("button", { name: /^Map Recirculation/ }).click();
    await page.getByRole("button", { name: "Clear it", exact: true }).click();
    await page.getByRole("button", { name: "Done", exact: true }).click();
    await saveSetup();
    const tests = page.locator("[data-room-tests]");
    await expectVisible(tests.getByRole("button", { name: "Run a test shot" }));
    assert.equal(await tests.getByText(/refill/i).count(), 0, "the checks offer no refill");
    await hash("reservoir");
    await expectPage("The reservoir is at 29%");
    assert.equal(await batch.count(), 0, "no next batch");
    assert.equal(await page.getByText("Automatic refills").count(), 0);
    await expectVisible(page.locator("[data-reservoir]").getByText("Last refill", { exact: true }));
  });
  await check("setup: a name saves with watering on, a switch asks for it off", async () => {
    // A grow, 2026-10-19: mapping the tank's distance sensor meant watering off and on again.
    await go("setup"); // Flower 2, Steering
    const asks = page.locator("[data-switching]");
    await page.locator("#room-name").fill("Flower 2 renamed");
    assert.equal(await asks.count(), 0, "a name asks for nothing off");
    await saveSetup();
    assert.equal(await page.locator("#room-name").inputValue(), "Flower 2 renamed");
    // A valve is a switch: watering has to be off first, and the band that would save it says so and
    // switches it off.
    await openGroup("zone-1");
    await mapTo("Zone 1 valve", "switch.demo_spare_2");
    await expectVisible(asks);
    assert.match(
      await words(asks),
      /^Watering is on\. A probe, a name or a size can change with watering on\.$/,
    );
    assert.equal(await save().count(), 0);
    await wateringOff();
    assert.equal(await save().isEnabled(), true);
  });
  await check(
    "setup: watering waits for the controller to take a saved change on, then comes back",
    async () => {
      // A grow, 2026-10-19: switched back on before the controller took the change on, the room was
      // held until watering was cycled off again, while it said Steering.
      await go("setup"); // Flower 2, Steering
      await openGroup("zone-1");
      await mapTo("Zone 1 valve", "switch.demo_spare_2");
      await wateringOff();
      await saveSetup();
      await page.locator('[data-mapping="pending"]').waitFor();
      // Until the controller has taken it on, watering waits, and the Overview says why.
      await hash("overview");
      const band = page.locator('[data-room-status="room:"]');
      await expectVisible(band.getByText(/while the controller takes on a saved setup change/));
      assert.equal(
        await band.getByRole("button", { name: "Waiting for the controller…" }).isDisabled(),
        true,
      );
      await page.locator("[data-change-mode]").click();
      const steering = page.getByRole("dialog").getByRole("radio", { name: /^Steering/ });
      assert.equal(await steering.isDisabled(), true);
      assert.match(await words(steering), /Waits for the controller to take on the saved/);
      await page.keyboard.press("Escape");
      // Its next pass takes it on, watering being off (the demo's comes 5 s after the save:
      // DEMO_PASS_MS). Steering can start again.
      await page.waitForTimeout(5_000);
      await page.getByRole("button", { name: "Refresh controller data" }).click();
      const start = band.getByRole("button", { name: "Start steering…", exact: true });
      await expectVisible(start);
      await start.click();
      await confirm(page, "Start steering");
      await expectVisible(page.locator('.band-runs[data-mode="steering"]:not([data-held])'));
    },
  );
  await check(
    "setup: one valve for every zone is set up once, its shots and targets every zone's",
    async () => {
      // A main pump and one fertigation valve that water every zone at once. Pinned to 12:30 of the
      // demo's day, so the room has shots to come once it steers again.
      const at = (second) => new Date(2026, 8, 20, 12, 30, second);
      const room = await pinned(at(0), "strategy");
      // While each zone has its own valve, zone 2's own trigger goes to 50%, under zone 1's. Auto
      // setpoints goes off first, since it sets both. One valve leaves zone 2's unused (below).
      await room.getByRole("switch", { name: "Auto setpoints in Flower 2" }).click();
      await confirm(room, "Turn it off");
      const targets = room.getByRole("group", { name: "Targets of" }).getByRole("button");
      await targets.filter({ hasText: "Zone 2" }).click();
      await room
        .locator('input[id="setting-number.crop_steering_zone_2_p2_vwc_threshold"]')
        .fill("50");
      await saveBand(room).getByRole("button", { name: "Save", exact: true }).click();
      await confirm(room, "Save");
      await room.evaluate(() => (location.hash = "#/setup"));
      await room.locator("#room-plumbing").selectOption("pump_one_valve");
      // The valve is asked for once, beside the pump: no zone has one of its own any more.
      await openGroup("zone-1", room);
      assert.equal(
        await room.getByRole("button", { name: "Map Zone 1 valve", exact: true }).count(),
        0,
      );
      await mapTo("Valve for every zone", "switch.demo_spare_2", room);
      const drawing = await words(room.getByRole("group", { name: "How water reaches each zone" }));
      assert.match(drawing, /switch\.demo_spare_2/);
      assert.doesNotMatch(drawing, /demo_valve_/);
      // It switches something differently: watering off first, then it saves.
      await wateringOff(room);
      await saveSetup(room);
      // A test shot waters them all.
      const tests = room.locator("[data-room-tests]");
      await expectVisible(
        tests.getByText(/Run a 10 second test shot\. Water should come out in every zone\./),
      );
      assert.equal(await tests.getByLabel("Zone to test").count(), 0);
      // The controller's next pass takes the change on, and the room steers again.
      await room.clock.setFixedTime(at(10));
      await room.evaluate(() => (location.hash = "#/overview"));
      await room.getByRole("button", { name: "Refresh controller data" }).click();
      const start = room.getByRole("button", { name: "Start steering…", exact: true });
      await expectVisible(start);
      await start.click();
      await confirm(room, "Start steering");
      await room.locator('.band-runs[data-mode="steering"]').waitFor();
      await drawn(room);
      // Coming up says each shot once, for all of them.
      const coming = await listed(room, "[data-coming-up]");
      assert.ok(
        coming.some((item) => item.who === "All zones"),
        JSON.stringify(coming),
      );
      assert.ok(
        coming.every((item) => ["All zones", "Room"].includes(item.who)),
        JSON.stringify(coming),
      );
      // Every zone's row draws the band it is watered by, the room's: zone 1's peak target and trigger.
      // Zone 2's own trigger waters nothing on one valve (a grow, 13 Dec 2026: its second zone drew its
      // own unused Peak 94 and Trigger 79).
      const bands = await room
        .locator("[data-zone-row]")
        .evaluateAll((all) =>
          all.map((zone) =>
            [...zone.querySelectorAll("svg text")]
              .map((label) => label.textContent.trim())
              .filter((label) => /^(Peak|Trigger)/.test(label)),
          ),
        );
      assert.deepEqual(bands, Array(3).fill(["Peak 58%", "Trigger 55.5%"]));
      // Today's targets: one set, made on every zone.
      await room.evaluate(() => (location.hash = "#/strategy"));
      await expectVisible(targets.first());
      assert.deepEqual(
        (await targets.allInnerTexts()).map((text) => text.trim()),
        ["Every zone", "Whole room"],
      );
      await room
        .locator('input[id="setting-number.crop_steering_zone_1_p1_initial_shot_size"]')
        .fill("2");
      await saveBand(room).getByRole("button", { name: "Save", exact: true }).click();
      // The first zone's first P1 shot, made on all three.
      const review = room.getByRole("dialog");
      for (const zone of [1, 2, 3])
        await expectVisible(review.getByText(`Zone ${zone} · First P1 shot`, { exact: true }));
      await room.context().close();
    },
  );
  // [more]
  // ---------------------------------------------------------------- insights
  await check("insights: a zone against its targets, its week, and every probe", async () => {
    await go("insights");
    const findings = page.locator("[data-findings] li");
    // What its readings come to: its moisture and its EC now, each against what it is held to.
    const against = async (zone) => {
      await expectPage(`${zone}’s last seven days`, "Zone");
      await findings
        .filter({ hasText: /^Moisture is/ })
        .first()
        .waitFor();
      const said = (await findings.allInnerTexts()).map((line) => line.replace(/\s+/g, " ").trim());
      for (const pattern of [
        /^Moisture is [\d.]+% now\. That’s (on|[\d.]+ points (below|above)) its (peak target|maintenance trigger|rescue level|target), [\d.]+%\./,
        // Overnight a zone has no EC target to be held against.
        ...(said.some((line) => /its rescue level/.test(line))
          ? []
          : [
              /^Substrate EC is [\d.]+ mS\/cm now\. That’s (on|[\d.]+ (under|over)) its [\d.]+ target\.$/,
            ]),
      ])
        assert.ok(
          said.some((line) => pattern.test(line)),
          `${pattern} in:\n${said.join("\n")}`,
        );
      return said;
    };
    const said = await against("Zone 1");
    assert.ok(
      said.some((line) => /^It takes \d+( to \d+)? shots a day\./.test(line)),
      said.join("\n"),
    );
    // Two charts of the week, each headed by what it says.
    await expectVisible(page.locator('[data-week-chart="water"]').getByRole("heading"));
    assert.match(
      await words(page.locator('[data-week-chart="water"]').getByRole("heading")),
      /^It (drinks|drank) /,
    );
    // The week across the whole width: its eight grow-days (seven and today) in one row, the last at
    // the strip's right edge, and even rows where they wrap: four and four on a tablet, twos on a
    // phone.
    const strip = () =>
      page.locator(".zone-week-days").evaluate((el) => ({
        columns: getComputedStyle(el).gridTemplateColumns.split(" ").length,
        days: el.children.length,
        gap: Math.round(
          el.getBoundingClientRect().right - el.lastElementChild.getBoundingClientRect().right,
        ),
      }));
    // It evens its rows once it has been drawn and measured.
    const settle = async (columns) => {
      let got = await strip();
      for (let tries = 0; got.columns !== columns && tries < 20; tries++) {
        await page.waitForTimeout(100);
        got = await strip();
      }
      return got;
    };
    for (const [width, height, columns] of [
      [1440, 1000, 8],
      [820, 1180, 4],
      [390, 844, 2],
    ]) {
      await page.setViewportSize({ width, height });
      const got = await settle(columns);
      assert.equal(got.columns, columns, `the week's columns ${width}px wide`);
      assert.equal(got.days, 8);
      assert.ok(Math.abs(got.gap) <= 1, `the last day ends ${got.gap}px short at ${width}px`);
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
    // The zone is picked by its chip, one at a time.
    const chips = page.getByRole("group", { name: "Zone", exact: true }).getByRole("button");
    await chips.nth(1).click();
    await against("Zone 2");
    assert.deepEqual(
      await chips.evaluateAll((all) => all.map((chip) => chip.getAttribute("aria-pressed"))),
      ["false", "true", "false"],
    );
    // Every zone's probes, over them what they come to. Entity ids stay in Rooms & hardware.
    const probes = page.locator("[data-probes]");
    await expectVisible(probes.getByRole("heading", { name: "Every probe is reading" }));
    assert.equal(await probes.locator("tbody tr").count(), await chips.count());
    assert.equal(await page.locator(".insights-page code").count(), 0);
  });
  await check("insights: water totals every zone and charts its grow weeks", async () => {
    await go("water");
    const rows = page.locator(".water-table tbody tr");
    await expectVisible(rows.first());
    assert.equal(await rows.count(), 3, "one row per demo zone");
    for (let index = 0; index < 3; index++) {
      const cell = (label) => words(rows.nth(index).locator(`[data-label="${label}"]`));
      assert.match(
        await words(rows.nth(index).locator("th")),
        new RegExp(`^Zone ${index + 1} Day \\d+$`),
      );
      // Litres, and the grow-days each number covers.
      assert.match(await cell("Today"), /^[\d.]+ L$/);
      assert.match(await cell("A plant today"), /^[\d.]+ L 36 plants$/);
      assert.match(await cell("This grow week"), /^[\d,.]+ L .+/);
      assert.match(await cell("Since it started"), /^[\d,.]+ L .+/);
      assert.match(await cell("Whole grow, about"), /^[\d,]+ L \d+ days to go at [\d.]+ L a day$/);
    }
    // The demo's saved schedule dates the grow, and the page says it isn't armed.
    await expectVisible(
      page.getByText(/The grow started on .+, from the saved schedule, which isn’t armed\./),
    );
    // A chart a zone, on one scale, a bar for each grow week, headed by what they say.
    const charts = page.locator(".water-weeks").getByRole("img");
    assert.equal(await charts.count(), 3);
    for (const label of await charts.evaluateAll((all) =>
      all.map((c) => c.getAttribute("aria-label")),
    ))
      assert.match(label, /week/i);
    await expectVisible(
      page.getByRole("heading", {
        name: /^The room drank \d+% (more|less) in week|^Week \d+ took /,
      }),
    );
  });
  await check(
    "insights: each recorded range is a bar on one scale, the previous run grey",
    async () => {
      await go("compare");
      const bars = page.locator(".range-bar");
      await bars.first().waitFor();
      // Moisture, the run before it, EC, and the run before it, a day a row.
      const cells = await page
        .getByRole("region", { name: "Recorded ranges" })
        .locator("tbody tr")
        .evaluateAll((rows) =>
          rows.flatMap((row) =>
            [...row.querySelectorAll(".range-bar")].map((bar) => ({
              previous: "previous" in bar.querySelector("i").dataset,
              width: Math.round(bar.getBoundingClientRect().width),
            })),
          ),
        );
      assert.ok(cells.length >= 4 && cells.length % 4 === 0, `${cells.length} ranges`);
      cells.forEach((cell, index) => assert.equal(cell.previous, index % 2 === 1, `cell ${index}`));
      assert.equal(new Set(cells.map((cell) => cell.width)).size, 1, "one scale width for all");
      // The room's runs say which is going on now.
      const runs = page.locator(".run-list > li .badge");
      assert.deepEqual(
        (await runs.allInnerTexts()).map((text) => text.toLowerCase()),
        ["ongoing", "ended"],
      );
    },
  );
  await check("insights: activity filters and CSV export", async () => {
    await go("activity", "room:f1_");
    const rows = page.locator(".activity-rows > li");
    await rows.first().waitFor();
    // Every record's type is a pill in its colour. Flower 1's log has water, phases and a warning.
    const tones = { water: "water", phase: "phase", warning: "warn", info: "neutral" };
    const types = await page
      .locator(".activity-rows [data-event-type]")
      .evaluateAll((pills) => pills.map((pill) => [pill.dataset.eventType, pill.dataset.tone]));
    assert.equal(types.length, await rows.count());
    for (const [type, tone] of types) assert.equal(tone, tones[type], type);
    await page.getByLabel("Filter activity type").selectOption("water");
    assert.deepEqual(
      [
        ...new Set(
          await page
            .locator(".activity-rows [data-event-type]")
            .evaluateAll((all) => all.map((p) => p.dataset.eventType)),
        ),
      ],
      ["water"],
    );
    await page.getByLabel("Filter activity zone").selectOption({ label: "Zone 2" });
    for (const row of await rows.allInnerTexts()) assert.match(row, /Zone 2/);
    await page.getByRole("textbox", { name: "Search activity" }).fill("no-such-event");
    await expectVisible(page.getByRole("heading", { name: "Nothing matches" }));
    await page.getByRole("button", { name: "Clear the filters" }).click();
    const count = await rows.count();
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: `Export ${count} records`, exact: true }).click(),
    ]);
    assert.match(download.suggestedFilename(), /^flower-1-activity-.+\.csv$/);
    const csv = await readFile(await download.path(), "utf8");
    assert.match(csv, /Timestamp.*Room.*Zone.*Type.*Message/);
    assert.equal(
      csv.trim().split("\r\n").length,
      count + 1,
      "a line for each record, and the names",
    );
  });
  // ---------------------------------------------------------------- settings
  /** One setting's row in Settings, its choices and its switch. */
  const settingRow = (id) => page.locator(`[data-setting="${id}"]`);
  const pick = (id, name, pressed) =>
    settingRow(id).getByRole("button", {
      name,
      exact: true,
      ...(pressed === undefined ? {} : { pressed }),
    });
  await check("settings: the room's own choices are kept as soon as they are made", async () => {
    await go("settings");
    // The vitals notification, and what the controller will do next in it. Alerts are sent apart from
    // it, so the page says they still come.
    const vitals = settingRow("vitals").getByRole("switch"),
      next = settingRow("predictions").getByRole("switch");
    assert.equal(await vitals.getAttribute("aria-checked"), "true");
    assert.match(await words(settingRow("vitals")), /Alerts still come when something needs you\./);
    await next.click();
    await settingRow("predictions").locator('[role="switch"][aria-checked="false"]').waitFor();
    await next.click();
    await settingRow("predictions").locator('[role="switch"][aria-checked="true"]').waitFor();
    await vitals.click();
    await settingRow("vitals").locator('[role="switch"][aria-checked="false"]').waitFor();
    // With the vitals off, what goes in them says why it does nothing, and keeps its choice.
    await expectVisible(settingRow("predictions").getByText(/vitals/i));
    assert.equal(await next.getAttribute("aria-checked"), "true");
    await axe("settings, vitals off");
    // Two rooms that share a water supply can refill in turn, or together. A room with no reservoir
    // has nothing to choose.
    await expectVisible(pick("refills", "One at a time", true));
    await pick("refills", "Alongside other rooms").click();
    await expectVisible(pick("refills", "Alongside other rooms", true));
    await chooseRoom("Flower 1");
    await expectVisible(page.getByRole("heading", { name: "For everyone in Flower 1" }));
    assert.equal(await settingRow("refills").count(), 0);
    assert.equal(await vitals.getAttribute("aria-checked"), "true", "each room has its own");
  });
  await check("settings: the rooms are listed in the order chosen there, everywhere", async () => {
    await go("settings");
    const names = () => page.locator(".room-order > li strong").allInnerTexts();
    const chips = () => page.locator("nav.room-chips .room-chip > span").allInnerTexts();
    assert.deepEqual(await names(), ["Flower 2", "Flower 1"]);
    assert.equal(await page.getByRole("button", { name: "Move Flower 2 up" }).isDisabled(), true);
    await page.getByRole("button", { name: "Move Flower 1 up", exact: true }).click();
    await page.waitForFunction(
      () => document.querySelector("nav.room-chips .room-chip > span")?.textContent === "Flower 1",
    );
    assert.deepEqual(await names(), ["Flower 1", "Flower 2"]);
    assert.deepEqual(await chips(), ["Flower 1", "Flower 2"]);
    // The room the dashboard opens on follows it.
    assert.equal(
      await page.locator("#default-room option").first().innerText(),
      "The first room, Flower 1",
    );
    // A chosen one opens instead, on this device.
    await page.locator("#default-room").selectOption({ label: "Flower 2" });
    await page.goto("about:blank");
    await page.goto(`${base}/dashboard.html?demo#/overview`, { waitUntil: "networkidle" });
    assert.equal(await currentRoom(page), "Flower 2");
    await page.evaluate(() => localStorage.clear());
  });
  await check(
    "settings: phone notifications, once for every room, with a phone, what goes to it and a test",
    async () => {
      // Every alert went to the one phone in the controller app's options, most of them every 30
      // minutes while their cause lasted. The phones and what reaches them are chosen here, once for
      // every room.
      await go("settings");
      // None is chosen yet, so the page names the phone in the controller app's options.
      await expectVisible(
        settingRow("phones").getByText(
          "None chosen, so notifications go to Pixel 8, the Notification service in the controller app’s options.",
        ),
      );
      await pick("phones", "iPhone 15", false).click();
      await expectVisible(pick("phones", "iPhone 15", true));
      await expectVisible(
        settingRow("phones").getByText(/^Notifications go to the phone chosen here\./),
      );
      // Everything, as before, until another level is chosen.
      await expectVisible(pick("phone-level", "Everything", true));
      await pick("phone-level", "Urgent only").click();
      await expectVisible(pick("phone-level", "Urgent only", true));
      // Urgent ones ring through silent mode once that is on.
      const ring = (on) => settingRow("phone-critical").getByRole("switch", { checked: on });
      await ring(false).click();
      await expectVisible(ring(true));
      // The same for every room. Flower 1 shows what was chosen in Flower 2.
      await chooseRoom("Flower 1");
      await expectVisible(pick("phone-level", "Urgent only", true));
      await expectVisible(pick("phones", "iPhone 15", true));
      await expectVisible(ring(true));
      // A test goes to the phone chosen, whatever the level, and says so.
      await settingRow("phone-test")
        .getByRole("button", { name: "Send a test", exact: true })
        .click();
      await expectVisible(
        settingRow("phone-test").getByRole("status").filter({ hasText: "Sent to iPhone 15." }),
      );
      await axe("settings, phone notifications");
    },
  );
  await check(
    "settings: a card for Home Assistant, in its look, for the rooms picked, copied",
    async () => {
      // Set up in Settings › Cards and pasted straight into a Home Assistant dashboard.
      await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: base });
      await go("cards");
      const code = page.getByLabel("The card, to paste into Home Assistant");
      await expectVisible(code);
      // The demo is light: until one is picked, the PHASE look for a light dashboard.
      await expectVisible(pick("card-look", "PHASE Control, light", true));
      assert.match(await code.textContent(), /^type: markdown\ncontent: \|-\n/);
      assert.match(await code.textContent(), /next_event/);
      await pick("card-look", "Home Assistant’s own").click();
      assert.match(await code.textContent(), /^type: markdown\ntitle: Next up\n/);
      // A reservoir's refill needs its level: Flower 1 has no reservoir, Flower 2 refills itself.
      await pick("card-kind", "Reservoir refills").click();
      assert.equal(await pick("card-rooms", "Flower 1").isDisabled(), true);
      assert.match(
        await words(settingRow("card-rooms")),
        /Flower 1 has no reservoir level set up\. ?/,
      );
      assert.match(await words(settingRow("card-rooms")), /Flower 2 refills itself\./);
      assert.match(await code.textContent(), /refill_needed_by/);
      assert.doesNotMatch(await code.textContent(), /"Flower 1"/);
      await pick("card-kind", "Needs you").click();
      await pick("card-rooms", "Flower 2").click();
      assert.doesNotMatch(await code.textContent(), /"Flower 2"/);
      assert.match(await code.textContent(), /"Flower 1"/);
      await page.locator("[data-copy-card]").click();
      await expectVisible(page.locator("[data-copy-card]").getByText("Copied", { exact: true }));
      assert.equal(
        await page.evaluate(() => navigator.clipboard.readText()),
        await code.textContent(),
      );
      // With no room there is nothing to paste, and it says so.
      await pick("card-rooms", "Flower 1").click();
      await expectVisible(page.locator("[data-no-card]"));
      assert.equal(await page.locator("[data-copy-card]").count(), 0);
      await axe("settings, cards, no room picked");
    },
  );
  // ---------------------------------------------------------------- help
  await check("help: every error code is listed, searchable and linkable", async () => {
    const catalog = JSON.parse(await readFile(path.join(root, "docs/error-codes.json"), "utf8"));
    await go("help");
    const codes = page.locator("details.error-code");
    await codes.first().waitFor({ state: "attached" });
    assert.deepEqual(
      await codes.evaluateAll((all) => all.map((d) => d.id)),
      catalog.codes.map((entry) => entry.code.toLowerCase()),
      "Help must list exactly the codes in docs/error-codes.json",
    );
    // Shut away by group until one is opened or something is searched for.
    assert.equal(await codes.first().isVisible(), false);
    // The codes that reach a phone set to Urgent only are marked Urgent, as the catalogue says.
    await expectVisible(page.getByText("The ones marked Urgent reach a phone set to Urgent only."));
    assert.deepEqual(
      await codes.evaluateAll((all) =>
        all.filter((d) => d.querySelector(".error-code-urgent")).map((d) => d.id),
      ),
      catalog.codes.filter((entry) => entry.urgent).map((entry) => entry.code.toLowerCase()),
    );
    const search = page.getByRole("textbox", { name: "Search error codes" });
    await search.fill("101");
    assert.equal(await codes.count(), 1);
    const found = page.locator("details#cs-101");
    assert.equal(await found.getAttribute("open"), "", "A code typed in full opens by itself");
    await expectVisible(found.getByText("Likely causes", { exact: true }));
    await expectVisible(found.getByText(/No plant in the cube/));
    await search.fill("zebra crossing"); // words no code uses (every word must be found)
    await expectVisible(page.getByText(/No code matches/));
    await page.goto("about:blank");
    await go("help?code=CS-605");
    await expectVisible(page.locator("details#cs-605[open]"));
    assert.equal(await search.inputValue(), "CS-605");
    await search.fill("");
    // Every one of them open at once still fits and still reads, in both themes and on a phone.
    const openAll = async () => {
      await codes.first().waitFor({ state: "attached" });
      await page.evaluate(() =>
        document.querySelectorAll("details").forEach((d) => (d.open = true)),
      );
    };
    await go("help");
    await inBothThemes("help, every error code open", openAll);
    await page.setViewportSize({ width: 390, height: 844 });
    await openAll();
    await noOverflow();
  });
  await check("help: the terms and steering through flower, and no second menu", async () => {
    await go("help");
    await expectVisible(page.getByRole("heading", { name: "Terms and phases", exact: true }));
    await expectVisible(
      page.getByRole("heading", { name: "Steering mode through flower", exact: true }),
    );
    // The Athena Handbook's table (p. 40): each stage of flower, its steering mode and dryback.
    const stages = await page.locator(".flower-steering-table tbody tr").allInnerTexts();
    assert.deepEqual(
      stages.map((row) => row.replace(/\s+/g, " ").trim()),
      [
        "Stretch Weeks 1-4 Generative 40-50%",
        "Bulk Weeks 5-7 Vegetative 30-40%",
        "Finish Weeks 8-9 Generative for the dryback, with vegetative substrate EC 40-50%",
      ],
    );
    // Every page is in the menu: Help links to none of them.
    assert.equal(await page.locator('#main-content a[href^="#/"]').count(), 0);
  });
  // ---------------------------------------------------------------- what's new, and the tour
  await check(
    "what's new: once after an update, on a desktop and a phone, and from Help",
    async () => {
      const dialog = page.getByRole("dialog", { name: "What’s new in PHASE Control", exact: true });
      const versions = () => dialog.locator("section h3 .badge").allInnerTexts();
      // Every other check opens the demo as a new installation: nothing to catch up on.
      await go("overview");
      await page.waitForTimeout(300);
      assert.equal(await dialog.count(), 0, "a new installation shows no What's new");
      // Updated from 1.12.0: the releases since, newest first, in both themes.
      const updated = async () => {
        await page.goto(`${base}/dashboard.html?demo&whats-new=1.12.0#/overview`, {
          waitUntil: "networkidle",
        });
        await expectVisible(dialog);
      };
      await updated();
      await inBothThemes("what's new", updated);
      await updated();
      assert.deepEqual(await versions(), ["2.0.0", "1.13.0"]);
      assert.equal(
        await dialog.getByRole("link", { name: /Full release notes/ }).getAttribute("href"),
        "https://github.com/Chill-Division/PHASE-Control/releases/tag/v2.0.0",
      );
      await dialog.getByRole("button", { name: "Got it", exact: true }).click();
      await dialog.waitFor({ state: "hidden" });
      await hash("water"); // another page, same visit
      await page.waitForTimeout(300);
      assert.equal(await dialog.count(), 0, "shown once, not on every page");
      // A phone, where it cannot know what was shown: the latest of them, inside the screen with a
      // margin, the list scrolling and both buttons in reach.
      await page.setViewportSize({ width: 390, height: 640 });
      await page.goto(`${base}/dashboard.html?demo&whats-new=unknown#/overview`, {
        waitUntil: "networkidle",
      });
      await expectVisible(dialog);
      assert.ok((await versions()).length >= 3, (await versions()).join(", "));
      const fit = await dialog.evaluate((box) => {
        const outer = box.getBoundingClientRect();
        const list = box.querySelector(".whats-new-releases");
        return {
          margins: Math.min(outer.left, innerWidth - outer.right),
          inside: outer.top >= 0 && outer.bottom <= innerHeight,
          scrolls: list.scrollHeight > list.clientHeight,
          reach: [...box.querySelectorAll(".whats-new-actions > *")].map((item) => {
            const rect = item.getBoundingClientRect();
            return rect.top >= 0 && rect.bottom <= innerHeight;
          }),
        };
      });
      assert.ok(fit.margins >= 8, `${fit.margins}px from the screen's edge`);
      assert.ok(fit.inside, "the window fits the screen");
      assert.ok(fit.scrolls, "the releases scroll inside the window");
      assert.deepEqual(fit.reach, [true, true], "Got it and the release notes stay in reach");
      await axe("what's new on a phone");
      await noOverflow();
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      // Help opens it again at any time, whatever the window has shown.
      await go("help");
      await page.getByRole("button", { name: "What’s new", exact: true }).click();
      await expectVisible(dialog);
      assert.equal((await versions()).length, 4);
      await dialog.getByRole("button", { name: "Got it", exact: true }).click();
      await dialog.waitFor({ state: "hidden" });
    },
  );
  await check(
    "tour: by itself on a new installation, on a desktop and a phone, and from Help",
    async () => {
      const card = page.locator(".tour-card");
      // Every other check opens the demo as an installation the tour has been through.
      await go("overview");
      await page.waitForTimeout(300);
      assert.equal(await card.count(), 0, "the tour starts by itself only on a new installation");
      // A new one: it starts at once, opens each page in turn, rings what each stop is about and,
      // on a wide screen, its entry in the menu, and ends on how the room runs.
      await page.goto("about:blank");
      await page.goto(`${base}/dashboard.html?demo&tour=new#/overview`, {
        waitUntil: "networkidle",
      });
      await expectVisible(card);
      const walked = [];
      for (;;) {
        await page.waitForTimeout(250);
        walked.push([
          await card.getAttribute("data-tour-step"),
          new URL(page.url()).hash,
          await page.locator("[data-tour-ring]").count(),
        ]);
        const next = card.getByRole("button", { name: /^(Show me|Next)$/ });
        if (!(await next.count())) break;
        await next.click();
      }
      assert.deepEqual(walked, [
        ["welcome", "#/overview", 0],
        ["overview", "#/overview", 2],
        ["plan", "#/strategy", 2],
        ["feed", "#/reservoir", 2],
        ["settings", "#/setup", 2],
        ["switch", "#/overview", 2],
      ]);
      // The last stop rings the band's Change, which is how the room is switched on.
      const ringed = await page.evaluate(() => {
        const box = document.querySelector("[data-change-mode]").getBoundingClientRect();
        return [...document.querySelectorAll("[data-tour-ring]")].some((element) => {
          const ring = element.getBoundingClientRect();
          return (
            box.left >= ring.left &&
            box.right <= ring.right &&
            box.top >= ring.top &&
            box.bottom <= ring.bottom
          );
        });
      });
      assert.ok(ringed, "the last stop rings how the room runs");
      await axe("first-run tour");
      await card.getByRole("button", { name: "Done", exact: true }).click();
      await card.waitFor({ state: "detached" });
      await hash("water"); // another page, same visit
      await page.waitForTimeout(300);
      assert.equal(await card.count(), 0, "once, not on every page");
      // A phone: the card along the bottom, inside the screen, and each stop's ring above it. A
      // fresh load: the same address but for its hash would only change the page.
      await page.goto("about:blank");
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`${base}/dashboard.html?demo&tour=new#/overview`, {
        waitUntil: "networkidle",
      });
      await expectVisible(card);
      await card.getByRole("button", { name: "Show me", exact: true }).click();
      await page.waitForTimeout(400);
      const fit = await page.evaluate(() => {
        const box = document.querySelector(".tour-card").getBoundingClientRect();
        const ring = document.querySelector("[data-tour-ring]").getBoundingClientRect();
        return {
          margins: Math.min(box.left, innerWidth - box.right),
          inside: box.top >= 0 && box.bottom <= innerHeight,
          ringAbove: ring.top < box.top - 40,
        };
      });
      assert.ok(fit.margins >= 8, `${fit.margins}px from the screen's edge`);
      assert.ok(fit.inside, "the card fits the screen");
      assert.ok(fit.ringAbove, "the stop's ring shows above the card");
      await axe("first-run tour on a phone");
      await noOverflow();
      await page.keyboard.press("Escape");
      await card.waitFor({ state: "detached" });
      // Help starts it at any time, from its first stop.
      await page.setViewportSize({ width: 1440, height: 1000 });
      await go("help");
      await page.getByRole("button", { name: "Take the tour", exact: true }).click();
      await expectVisible(card);
      assert.equal(await card.getAttribute("data-tour-step"), "welcome");
      await card.getByRole("button", { name: "Close the tour", exact: true }).click();
      await card.waitFor({ state: "detached" });
      // The tour, and no What's new with it, even where the window's record is behind (a room set
      // up again on an installation that had one): someone new is shown round, not what changed.
      await page.goto("about:blank");
      await page.goto(`${base}/dashboard.html?demo&tour=new&whats-new=1.12.0#/overview`, {
        waitUntil: "networkidle",
      });
      await expectVisible(card);
      await page.waitForTimeout(300);
      const whatsNew = page.getByRole("dialog", {
        name: "What’s new in PHASE Control",
        exact: true,
      });
      assert.equal(await whatsNew.count(), 0, "no What's new with the tour");
      await card.getByRole("button", { name: "Close the tour", exact: true }).click();
      await card.waitFor({ state: "detached" });
    },
  );
  assert.deepEqual(forbidden, [], "Demo attempted live API or external CDN requests");
  assert.deepEqual(pageErrors, [], "Browser JavaScript exceptions");
  if (failures.length)
    throw new Error(`${failures.length} of ${checks.length + failures.length} checks failed`);
  console.log(`PASS ${checks.length} workflow groups; no runtime CDN/API calls in demo.`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await writeFile(
    path.join(out, "verification.json"),
    JSON.stringify({ checks, failures, pageErrors, forbidden, accessibility }, null, 2),
  );
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}
