/** Browser contracts against the compiled artifact. API traffic is fixture-only. */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import AxeBuilder from "@axe-core/playwright";
import { fitsWidth } from "./fits-width.mjs";
import { settled } from "./settled.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const publicRoot = path.join(root, "addons/f2_control/www/public");
const out = path.join(root, "output/playwright");
// The README's screenshots, from the same demo the checks drive.
const img = (name) => path.join(root, "img", name);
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
const pageErrors = [];
const forbidden = [];
const accessibility = [];
const planViewLayouts = [];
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
const page = await context.newPage();
page.on("pageerror", (error) => pageErrors.push(error.message));
const expectVisible = async (locator) => {
  await locator.waitFor({ state: "visible", timeout: 10_000 });
};
async function check(name, run) {
  await run();
  checks.push(name);
  console.log(`PASS ${name}`);
}
async function go(route, room = "room:") {
  await page.goto(`${base}/dashboard.html?demo&room=${room}#/${route}`, {
    waitUntil: "networkidle",
  });
}
/** A section's entry in the rail down the left of a tablet or a desktop, by its short name. */
const rail = (name) => page.locator("nav.app-rail").getByRole("button", { name, exact: true });
/** The rail's short names for the sections whose title is longer. */
const SHORT = { "Irrigation strategy": "Strategy" };
/** Opens one of a section's views in the app, keeping what the demo has done so far: the section
 * from the rail, then the view from its tabs. */
async function openView(section, view) {
  await rail(SHORT[section] ?? section).click();
  await page
    .getByRole("navigation", { name: `${section} views` })
    .getByRole("button", { name: view, exact: true })
    .click();
}
/** Waits for a page by what names it now: its section's title and, for a section with tabs, the
 * tab in use. The Overview's title is the room's name. */
async function expectPage(title, tab) {
  await expectVisible(page.getByRole("heading", { level: 1, name: title, exact: true }));
  if (tab)
    await expectVisible(
      page
        .getByRole("navigation", { name: `${title} views` })
        .getByRole("button", { name: tab, exact: true })
        .and(page.locator('[aria-current="page"]')),
    );
}
/** Picks a room as a person would: its card in a wide desktop's rooms column, else its chip. */
async function chooseRoom(name) {
  await page
    .locator(".rooms-column .room-card, .room-chips .room-chip")
    .filter({ visible: true })
    .filter({ has: page.getByText(name, { exact: true }) })
    .click();
}
/** The room picked now, as the rooms column (or the chips) marks it. */
async function selectedRoom() {
  return page
    .locator(
      '.rooms-column .room-card[aria-current="page"] strong, .room-chips .room-chip[aria-current="page"] > span',
    )
    .filter({ visible: true })
    .innerText();
}
/** Sets how the room runs from the Overview's mode pill (Steering, Watching only or Room off), as
 * a person would: the choice, then its review. */
async function runRoom(mode) {
  await page.locator(".mode-pill").click();
  const choices = page.getByRole("radiogroup", { name: /^How .+ runs$/ });
  await choices.getByRole("radio").filter({ hasText: mode }).click();
  const review = page.getByRole("dialog", { name: new RegExp(`^${mode}: `) });
  await review.getByRole("button", { name: /Apply \d+ change/ }).click();
  await review.waitFor({ state: "hidden" });
}
/** Opens a zone's details from its card on the Overview, by its name. */
async function openZone(name) {
  await page.locator(".zone-cards").getByRole("button", { name, exact: true }).click();
  await expectVisible(page.getByRole("dialog"));
}
/** Closes the zone's details, and waits until they have gone. */
async function closeZone() {
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "hidden" });
}
/** Opens a card of Today's targets by its name ("P2 · Maintenance"): one is open at a time. */
async function openCard(name, on = page) {
  const card = on.locator(`section.phase-card[aria-label="${name}"]`);
  const head = card.locator(".phase-card-head");
  if ((await head.getAttribute("aria-expanded")) !== "true") await head.click();
  await expectVisible(card.locator(".setting-fields"));
}
async function noOverflow() {
  await fitsWidth(page);
}
async function planViewsShareRow() {
  const views = page.getByRole("navigation", { name: "Irrigation strategy views" });
  const [today, schedule] = await Promise.all([
    views.getByRole("button", { name: "Today", exact: true }).boundingBox(),
    views.getByRole("button", { name: "Schedule", exact: true }).boundingBox(),
  ]);
  assert.ok(today && schedule, "Both irrigation plan view buttons must be visible");
  assert.ok(
    Math.abs(today.y - schedule.y) <= 2 &&
      Math.abs(today.y + today.height - schedule.y - schedule.height) <= 2,
    "Today and Schedule must share one horizontal row",
  );
  assert.ok(
    schedule.x >= today.x + today.width - 1,
    "Schedule must sit beside Today without overlap",
  );
  planViewLayouts.push({
    route: new URL(page.url()).hash,
    viewport: page.viewportSize(),
    today,
    schedule,
  });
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
  await page.reload({ waitUntil: "networkidle" });
}
/** The words and the colour (tone, or phase) of every pill `scope` matches. */
async function pillTones(scope) {
  return page
    .locator(scope)
    .evaluateAll((pills) =>
      pills.map((pill) => [pill.textContent.trim(), pill.dataset.tone ?? pill.dataset.phase]),
    );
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
      nodes: v.nodes.map((n) => ({
        target: n.target,
        summary: n.failureSummary,
      })),
    })),
  });
  assert.equal(
    result.violations.length,
    0,
    `${label} accessibility: ${result.violations.map((v) => v.id).join(", ")}`,
  );
}
try {
  await check("primary entry preserves room, demo and route", async () => {
    await page.goto(`${base}/index.html?demo&room=room:f1_#/water`);
    await expectPage("Insights", "Water");
    const opened = new URL(page.url());
    assert.equal(opened.pathname, "/dashboard.html");
    assert.ok(opened.searchParams.has("demo"));
    assert.equal(opened.searchParams.get("room"), "room:f1_");
    assert.equal(opened.hash, "#/water");
    assert.equal(await selectedRoom(), "Flower 1");
  });
  // Each page by its section's title and its tab; the Overview's title is the room's name.
  const routes = [
    ["overview", "Flower 2"],
    ["strategy", "Irrigation strategy", "Today"],
    ["grow-plan", "Irrigation strategy", "Schedule"],
    ["insights", "Insights", "Zone"],
    ["water", "Insights", "Water"],
    ["compare", "Insights", "Compare runs"],
    ["activity", "Insights", "Activity"],
    ["reservoir", "Feed", "Reservoir"],
    ["recipes", "Feed", "Recipes"],
    ["stock", "Feed", "Stock tanks"],
    ["settings", "Settings", "General"],
    ["setup", "Settings", "Rooms & hardware"],
    ["cards", "Settings", "Cards"],
    ["help", "Help"],
  ];
  for (const [route, title, tab] of routes)
    await check(`${route}: render, desktop layout and accessibility`, async () => {
      await go(route);
      await expectPage(title, tab);
      // A heading carries a sentence only for a behaviour someone could get wrong.
      if (!["strategy", "grow-plan"].includes(route))
        assert.equal(
          await page.locator(".page-heading > p").count(),
          0,
          `${route}: the heading repeats itself in a description`,
        );
      if (["strategy", "grow-plan"].includes(route)) await planViewsShareRow();
      await noOverflow();
      await axe(route);
      await page.screenshot({
        path: path.join(out, `dashboard-${route}.png`),
        fullPage: true,
      });
    });
  await check("irrigation plan: a setting's ? explains it, in both themes, and closes on Escape", async () => {
    const trigger = () =>
      page.getByRole("button", { name: "About Maintenance shot when below", exact: true });
    const help = () => page.getByRole("dialog", { name: "Maintenance shot when below" });
    // The setting is in P2's card, which opens on its head (the zone's own phase, P1, opens first).
    await inBothThemes("setting explainer", async () => {
      await go("strategy");
      await openCard("P2 · Maintenance");
      await trigger().click();
      await expectVisible(help());
      const text = await help().innerText();
      for (const part of ["What it is", "When it acts", "What it affects", "Athena Handbook"])
        assert.match(text, new RegExp(part, "i"), `the explainer has "${part}"`);
      assert.match(text, /a level, not a crossing/);
      // What it accepts and the setting's key, which the field itself no longer spells out.
      assert.match(text, /^10-100 % · step 0\.5$/m);
      assert.match(text, /^p2_vwc_threshold$/m);
    });
    // No field spells out its key, in any of the zone's cards (one is open at a time).
    const cards = await page
      .locator("section.phase-card")
      .evaluateAll((all) => all.map((card) => card.getAttribute("aria-label")));
    assert.ok(cards.length >= 4, `the zone's cards: ${cards.join(", ")}`);
    for (const name of cards) {
      await openCard(name);
      assert.equal(
        await page.locator(".setting-field code").count(),
        0,
        `no setting key on a field in ${name}`,
      );
    }
    await go("strategy");
    await openCard("P2 · Maintenance");
    await trigger().click();
    await expectVisible(help());
    await page.keyboard.press("Escape");
    assert.equal(await help().count(), 0, "Escape closes the explainer");
    // The popover hands focus back as it finishes closing, a moment after Escape: read it until it
    // arrives (up to 2 s) rather than once, which failed at random on a slower machine.
    let focused = false;
    for (let tries = 0; tries < 20 && !focused; tries++) {
      focused = await trigger().evaluate((button) => button === document.activeElement);
      if (!focused) await page.waitForTimeout(100);
    }
    assert.equal(focused, true, "focus returns to the ?");
  });
  await check("irrigation plan: a level out of order says what the controller does with it", async () => {
    // Flower 1: Auto setpoints is off there, so its peak target and trigger can be typed in.
    await go("strategy", "room:f1_");
    const field = (key) =>
      page.locator(".setting-field", {
        has: page.locator(`[id="setting-number.crop_steering_f1_zone_1_${key}"]`),
      });
    // The levels' own advisories, not the probe-history ones beside them.
    const advisory = (key) =>
      field(key).locator(".setting-advisory", {
        hasText: /controller uses|stop tonight's dryback|dries back overnight|ramp stops/,
      });
    // Each level in its phase's card, one card open at a time.
    const card = {
      p1_target_vwc: "P1 · Ramp-up",
      p2_vwc_threshold: "P2 · Maintenance",
      p3_emergency_vwc_threshold: "P3 · Overnight dryback",
    };
    for (const key of ["p1_target_vwc", "p2_vwc_threshold", "p3_emergency_vwc_threshold"]) {
      await openCard(card[key]);
      await expectVisible(field(key));
      assert.equal(await advisory(key).count(), 0, "the demo's levels are in order");
    }
    // A trigger typed above the zone's 66% peak target: the controller keeps it 1 point under.
    await openCard(card.p2_vwc_threshold);
    await field("p2_vwc_threshold").locator("input").fill("80");
    assert.match(
      await advisory("p2_vwc_threshold").innerText(),
      /^The controller uses 65%, because it keeps the trigger 1 point under the peak VWC target\. Advisory only/,
    );
    // A rescue level above where tonight's dryback ends, said beside both settings it involves.
    await field("p2_vwc_threshold").locator("input").fill("61");
    await openCard(card.p3_emergency_vwc_threshold);
    await field("p3_emergency_vwc_threshold").locator("input").fill("62");
    assert.match(
      await advisory("p3_emergency_vwc_threshold").innerText(),
      /^Rescue shots would stop tonight's dryback at 62%, because /,
    );
    await field("p3_emergency_vwc_threshold").locator("input").fill("35");
    assert.equal(await advisory("p3_emergency_vwc_threshold").count(), 0);
  });
  await check("irrigation plan: what Auto setpoints sets can't be typed in or dragged", async () => {
    // A grow, 13 Dec 2026: a maintenance trigger dragged from 56.9% to 79% while Auto setpoints ran
    // was back at 56.9% two minutes later. Flower 2's zone 1 supervisor is tracking.
    await go("strategy");
    await openCard("P2 · Maintenance");
    const trigger = page.locator('input[id="setting-number.crop_steering_zone_1_p2_vwc_threshold"]');
    await expectVisible(trigger);
    assert.equal(await trigger.isDisabled(), true);
    const field = page.locator(".setting-field", { has: trigger });
    assert.equal(
      await field.locator("[data-auto-owned]").innerText(),
      "Auto setpoints sets this while it is on, so a value typed here would not last. To set it yourself, turn Auto setpoints off for the room.",
    );
    // On the chart the trigger and the peak target are drawn but not handles. The rest still are.
    const chart = page.getByRole("region", { name: "Setpoint planning preview" });
    assert.deepEqual(
      (await chart.locator("circle[data-auto]").evaluateAll((all) => all.map((c) => c.dataset.auto))).sort(),
      ["p1_target_vwc", "p2_vwc_threshold"],
    );
    assert.equal(await chart.getByRole("slider", { name: /^Maintenance/ }).count(), 0);
    await expectVisible(chart.getByRole("slider", { name: /^Rescue/ }).first());
    // A setting Auto setpoints leaves alone takes a value as before.
    const shot = page.locator('input[id="setting-number.crop_steering_zone_1_p2_shot_size"]');
    assert.equal(await shot.isDisabled(), false);
    // Flower 1 runs without it: its trigger is typed in and dragged.
    await go("strategy", "room:f1_");
    await openCard("P2 · Maintenance");
    const own = page.locator('input[id="setting-number.crop_steering_f1_zone_1_p2_vwc_threshold"]');
    await expectVisible(own);
    assert.equal(await own.isDisabled(), false);
    assert.equal(await page.locator("[data-auto-owned]").count(), 0);
    await expectVisible(
      page.getByRole("region", { name: "Setpoint planning preview" }).getByRole("slider", { name: /^Maintenance/ }),
    );
  });
  await check("irrigation plan: auto setpoints says when tonight's dryback is out of reach", async () => {
    await go("strategy");
    const note =
      "8% dryback unreachable at this zone's uptake: about 6% tonight, with maintenance shots until 19:00";
    // Beside the P3 dryback target of the steering mode in use, and on the zone's Auto chip.
    await openCard("P3 · Overnight dryback");
    const target = page.locator(".setting-field", {
      has: page.locator('[id="setting-number.crop_steering_zone_1_vegetative_dryback_target"]'),
    });
    assert.equal(await target.locator("[data-auto-dryback]").innerText(), `Auto setpoints: ${note}.`);
    assert.match(await page.locator(".auto-chip").first().innerText(), /Tonight/);
  });
  await check("irrigation plan: auto setpoints says when each zone's peak was last relearned", async () => {
    // Owner, 26 Nov 2026: "So I know when I last booped the button per-zone". The zone's Relearn Peak
    // press, as its button keeps it, not when Auto setpoints last changed a target.
    await go("strategy");
    await page.getByRole("group", { name: "Targets of" }).getByRole("button", { name: "Whole room" }).click();
    const chip = (zone) => page.locator(".auto-chip", { hasText: `${zone} · Auto` });
    const last = async (zone) => (await chip(zone).locator("[data-relearn-last]").innerText()).replace(/\s+/g, " ");
    assert.match(await last("Zone 1"), /^Last pressed \S.* \(4 d ago\)$/);
    assert.equal(await last("Zone 2"), "Last pressed never");
    await chip("Zone 2").getByRole("button", { name: "Relearn peak…" }).click();
    const dialog = page.getByRole("dialog");
    // The next ramp finds the new peak, with no target from before the press in its way.
    assert.match(
      (await dialog.innerText()).replace(/\s+/g, " "),
      /that ramp’s Peak target and Full saturation go up to 100%, so it ends where its substrate stops taking water\./,
    );
    await dialog.getByRole("button", { name: "Relearn the peak" }).click();
    await dialog.waitFor({ state: "detached" });
    assert.match(await last("Zone 2"), /^Last pressed \S.* \(<1 min ago\)$/);
    assert.match(
      (await chip("Zone 2").innerText()).replace(/\s+/g, " "),
      /Learned peak relearning, from the next ramp/,
    );
    assert.equal(await last("Zone 3"), "Last pressed never");
  });
  await check("Watching only says so, and starts steering where it says it", async () => {
    // Watching only: the room on, its watering (engine) switch off. A grow, 2026-10-17: the
    // Overview said Not watering with no way back but the mode pill, beside a Critical "needs
    // attention" card for its zone whose only button was View zone.
    await go("overview", "room:f1_");
    await runRoom("Watching only");
    const row = page.locator('[data-room-status="room:f1_"]');
    assert.match(
      await row.innerText(),
      /^Not watering\. The room is Watching only\. The controller reads the probes and follows the phases, but opens no valve\./,
    );
    const start = row.getByRole("button", { name: "Start steering…", exact: true });
    await expectVisible(start);
    // The demo's controller holds the zones it would water, as the controller does: they are not
    // a fault of their own, so no zone needs attention, and the count says none waters.
    assert.equal(await page.locator("[data-needs-you]").getByText(/needs attention/).count(), 0);
    assert.equal(
      await page.locator('[data-zone-status="1"]').innerText(),
      "Not watering (the room is Watching only)",
    );
    assert.match(
      await page.locator(".zones-note").innerText(),
      /· none watering \(the room is Watching only\)$/,
    );
    // Another room selected, on another page: a write reaches only the selected room, so its line
    // opens Flower 1 ...
    await chooseRoom("Flower 2");
    await page.evaluate(() => (location.hash = "#/activity"));
    const line = page.locator('.status-line[data-room="room:f1_"]');
    assert.match(await line.innerText(), /Not watering\. The room is Watching only\. /);
    await line.getByRole("link", { name: "Open Flower 1", exact: true }).click();
    await expectPage("Flower 1");
    assert.match(page.url(), /room=room(%3A|:)f1_/);
    assert.equal(await selectedRoom(), "Flower 1");
    // ... whose own line, on any page, starts steering after the mode pill's review.
    await page.evaluate(() => (location.hash = "#/activity"));
    await line.getByRole("button", { name: "Start steering…", exact: true }).click();
    const review = page.getByRole("dialog", { name: "Steering: Flower 1" });
    assert.match(await review.innerText(), /Flower 1 watering\s*Off\s*→\s*On/);
    await review.getByRole("button", { name: "Back to editing" }).click();
    await review.waitFor({ state: "hidden" });
    // On the Overview, the button under the line applies it, and goes.
    await page.evaluate(() => (location.hash = "#/overview"));
    await start.click();
    await review.getByRole("button", { name: /Apply \d+ change/ }).click();
    await review.waitFor({ state: "hidden" });
    const mode = page.getByRole("button", { name: "How Flower 1 runs: Steering. Change" });
    await expectVisible(mode);
    assert.equal(await mode.getAttribute("data-mode"), "steering");
    assert.equal(await start.count(), 0);
    assert.doesNotMatch(await page.locator(".zones-note").innerText(), /Watching only/);
  });
  await check("help: the terms, steering through flower and the error codes, no second menu", async () => {
    await go("help");
    await expectVisible(page.getByRole("heading", { name: "Terms & phases", exact: true }));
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
    await expectVisible(page.getByRole("heading", { name: "Error codes", exact: true }));
    // Every page is in the menu: Help links to none of them.
    assert.equal(await page.locator('#main-content a[href^="#/"]').count(), 0);
  });
  await check("recent activity opens beside any page and leads to the full log", async () => {
    await go("water");
    assert.equal(await page.getByRole("dialog").count(), 0, "the panel starts closed");
    await page.getByRole("button", { name: "Recent activity", exact: true }).click();
    const panel = page.getByRole("dialog", { name: "Recent activity" });
    await expectVisible(panel);
    assert.ok((await panel.locator(".event-row").count()) > 0, "the demo room has records");
    await axe("recent activity panel");
    await page.screenshot({ path: path.join(out, "dashboard-activity-panel.png") });
    // Closing hands focus back to the button that opened it.
    await page.keyboard.press("Escape");
    await panel.waitFor({ state: "hidden" });
    // Radix restores focus as the panel unmounts, a moment after it is hidden: wait, don't sample.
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
    await panel.getByRole("button", { name: "Open the activity log" }).click();
    await expectPage("Insights", "Activity");
    assert.equal(await page.getByRole("dialog").count(), 0, "the panel closes when the log opens");
    await go("overview");
    assert.equal(await page.getByRole("heading", { name: "Recent activity" }).count(), 0);
  });
  await check("overview: the grow day comes first, above the zones and the tank", async () => {
    await go("overview");
    // The grow day is the Today card's clock; each zone's own day is drawn on its card, once
    // today's readings are in, and in full in its details.
    const today = page.locator("[data-today]");
    await expectVisible(today.getByRole("img", { name: /grow-day/ }));
    await expectVisible(page.locator("[data-zone-card] .zone-mini-chart").first());
    const tops = await page.evaluate(() =>
      ["[data-today]", "[data-tank-status]", ".zone-cards"].map(
        (selector) => document.querySelector(selector).getBoundingClientRect().top,
      ),
    );
    assert.ok(
      tops[0] < tops[1] && tops[0] < tops[2],
      `today ${tops[0]}, tank ${tops[1]}, zones ${tops[2]}`,
    );
    assert.equal(
      await page.locator("[data-day-timeline]").count(),
      0,
      "the full grow-day chart is in a zone's details, not on the Overview",
    );
    assert.equal(await page.locator(".wd-daily").count(), 0, "no water table on the Overview");
    assert.equal(await page.getByText("Controller scheduling", { exact: true }).count(), 0);
  });
  await check("overview: the clock says what comes next, and Coming up stops at its height", async () => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await go("overview");
    const today = page.locator("[data-today]");
    const coming = page.locator("[data-coming-up]");
    await expectVisible(today.getByRole("img", { name: /grow-day/ }));
    // The middle says the next shot, or when the lights next change: not the time (the hand and
    // the heading say that).
    assert.match(
      await today.locator(".dial-center-label").innerText(),
      /^(Next shot|Lights on|Lights off)$/,
    );
    // Lights-on at the top and lights-off where the ring turns dark, not four quarters.
    assert.equal(await today.locator(".dial-hour[data-lights]").count(), 2);
    assert.ok((await today.locator(".dial-hour").count()) <= 3, "lights on, off and midnight");
    // Side by side, Coming up is as tall as the clock's card, whatever it has to list. The two are
    // read in one frame, once they hold still: the clock card is drawn before its dial has its
    // width (useWidth) and grows 20 px when it has, a redraw later. The checks above open the
    // Overview from the activity log a moment before, and CI read the pair either side of that
    // redraw on 5 Nov 2026.
    const pairNow = () =>
      page.evaluate(() =>
        ["[data-coming-up]", "[data-today]"].map(
          (selector) => document.querySelector(selector).getBoundingClientRect().height,
        ),
      );
    const pair = async () => {
      let heights = await pairNow();
      for (let still = 0, tries = 0; still < 3 && tries < 60; tries += 1) {
        await page.waitForTimeout(50);
        const next = await pairNow();
        still = next[0] === heights[0] && next[1] === heights[1] ? still + 1 : 0;
        heights = next;
      }
      return heights;
    };
    let [comingUp, clockCard] = await pair();
    assert.ok(
      Math.abs(comingUp - clockCard) < 2,
      `the pair's height: ${comingUp} and ${clockCard}`,
    );
    const rows = coming.locator(".upcoming-list > li:not([data-clipped])");
    const more = coming.locator(".upcoming-more");
    if (await more.count()) {
      const shown = await rows.count();
      assert.match(await more.innerText(), /^Show \d+ more$/);
      await more.click();
      assert.equal(await coming.getAttribute("data-all"), "true");
      assert.ok((await rows.count()) > shown, "Show more lists the rest of the day");
      assert.equal(await more.innerText(), "Show fewer");
      [comingUp, clockCard] = await pair();
      assert.ok(comingUp > clockCard, `opened, it grows: ${comingUp} beside ${clockCard}`);
    }
    // The shots the projection expects are the dial's ticks too.
    const predicted = await coming
      .locator(".upcoming-text")
      .filter({ hasText: /shot \(predicted\)$/ })
      .count();
    const ticks = await today.locator(".dial-planned").count();
    assert.ok(
      ticks >= predicted && (predicted === 0 || ticks > 0),
      `${ticks} ticks for ${predicted} predicted shots`,
    );
    if (await coming.getAttribute("data-all")) {
      await more.click();
      assert.equal(await coming.getAttribute("data-all"), null);
      [comingUp, clockCard] = await pair();
      assert.ok(Math.abs(comingUp - clockCard) < 2, `closed again: ${comingUp} and ${clockCard}`);
    }
    // A phone stacks them: three rows, and the rest behind the same button.
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok((await rows.count()) <= 3);
    await page.setViewportSize({ width: 1440, height: 1000 });
  });
  await check("stock tanks: refill, set a level and add a tank; a batch is the recipe's", async () => {
    await go("stock");
    const card = (id) => page.locator(`[data-stock-tank="${id}"]`);
    await expectVisible(card("balance"));
    assert.equal(await page.locator("[data-stock-tank]").count(), 4);
    await page.screenshot({ path: img("stock-tanks.png") });
    // Balance starts within half again of its low mark: amber, "Getting low".
    assert.equal(await card("balance").locator(".pill").textContent(), "Getting low");
    // What a batch takes is the feed recipe's: Flower gives 150 mL of Balance from doser 3.
    assert.match(await card("balance").innerText(), /150\s*mL\s*from doser 3/);
    await card("balance").getByRole("button", { name: "Refilled" }).click();
    await expectVisible(card("balance").getByText("OK", { exact: true }));
    assert.match(await card("balance").locator("dd").first().textContent(), /^10 of 10 L$/);

    await card("cleanse").getByRole("button", { name: "Set level" }).click();
    await card("cleanse").getByLabel("Level read off the tank (L)").fill("0.8");
    await card("cleanse").getByRole("button", { name: "Save level" }).click();
    await expectVisible(card("cleanse").getByText("Low", { exact: true }));
    // Every batch comes from the Reservoir: none is recorded by hand.
    assert.equal(await page.getByRole("button", { name: "Record a batch" }).count(), 0);
    await expectVisible(page.getByRole("heading", { name: "Recent batches" }));

    await page.getByRole("button", { name: "Edit stock tanks" }).click();
    const editor = page.getByRole("dialog");
    // A tank is its name, capacity, level, low mark and doser: no dose per batch, no dose entity.
    assert.equal(await editor.getByLabel(/Per batch/).count(), 0);
    assert.equal(await editor.getByLabel(/Dose entity/).count(), 0);
    await editor.getByRole("button", { name: "Add a stock tank" }).click();
    await editor.getByLabel("Name").last().fill("Silica");
    await editor.getByRole("button", { name: "Save stock tanks" }).click();
    await expectVisible(card("silica"));
    assert.match(await card("silica").innerText(), /On no doser/);
    await axe("stock tanks after edits");
    await noOverflow();
  });
  await check("stock tanks: a tank on a Reservoir doser takes what the stage in use gives from it", async () => {
    await go("stock");
    await page.reload({ waitUntil: "networkidle" }); // the same address: a fresh demo
    await page.getByRole("button", { name: "Edit stock tanks" }).click();
    const editor = page.getByRole("dialog");
    await editor.getByRole("button", { name: "Add a stock tank" }).click();
    await editor.getByLabel("Name").last().fill("Fade");
    const doser = editor.getByLabel("Doser", { exact: true }).last();
    assert.deepEqual(await doser.locator("option").allInnerTexts(), [
      "Not on a doser",
      "Doser 1 · Core",
      "Doser 2 · Bloom",
      "Doser 3 · Balance",
      "Doser 4 · Cleanse",
    ]);
    // The Fade bottle shares doser 2 with Bloom (bottles swapped between stages).
    await doser.selectOption("2");
    await axe("stock tank editor with dosers");
    await editor.getByRole("button", { name: "Save stock tanks" }).click();
    const bloom = page.locator('[data-stock-tank="bloom"]');
    await expectVisible(bloom);
    const text = await bloom.innerText();
    assert.match(text, /750\s*mL/, "Flower gives 750 mL from doser 2");
    assert.match(text, /from doser 2/);
    // Flower puts Bloom on doser 2, so the Fade bottle beside it takes nothing this week.
    assert.match(await page.locator('[data-stock-tank="fade"]').innerText(), /Per batch\s*-/);
    await expectVisible(page.locator("[data-stock-dosers]"));
    await noOverflow();
  });
  await check("reservoir: a refill waits until its fill fits, then mixes in the room's order", async () => {
    await go("reservoir");
    const batch = page.locator("[data-batch-status]");
    await expectVisible(batch);
    assert.equal(await batch.getAttribute("data-batch-status"), "idle");
    // Fill, then fill and mix (the pump from half-way) with a chip inside it for each dose, in the
    // recipe's order: the doses go in while it fills, and all fit, so it ends with the fill.
    const steps = () => batch.locator(".res-step-label").allInnerTexts();
    const fill = ["Fill", "Fill and mix"];
    assert.deepEqual(await steps(), [...fill, "Core", "Bloom", "Balance", "Cleanse"]);
    assert.equal(await batch.locator(".res-steps-group .res-step-label").count(), 5);
    // The level is the distance between the distances when full and empty: 640 mm of 125-850 is 29%.
    await expectVisible(
      batch.getByRole("img", { name: "The reservoir is 29% full. Its minimum is 5%." }),
    );
    await page.screenshot({ path: img("reservoir.png") });

    // A refill by hand is a test, under Tests in Settings → Rooms & hardware. At 29%, with 1% holding
    // 2.07 L, a 150 L fill (about 72%) could overflow it: the dialog says why the controller would not
    // start it, and only someone who has checked that it fits can run it anyway.
    await batch.getByRole("button", { name: "Refill by hand…" }).click();
    const tests = page.locator("[data-room-tests]");
    await expectVisible(tests);
    await tests.getByRole("button", { name: "Run a test refill" }).click();
    let dialog = page.getByRole("dialog");
    await expectVisible(dialog.getByText(/reads 29%, and its 150 L fill adds about 72%, so it could overflow/));
    assert.equal(await dialog.getByRole("button", { name: "Refill and mix", exact: true }).isDisabled(), true);
    await dialog.getByLabel(/Run anyway: I have checked that the reservoir has room for 150\sL/).check();
    assert.equal(await dialog.getByRole("button", { name: "Refill and mix anyway" }).isDisabled(), false);
    await axe("test refill that could overflow, run anyway");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await dialog.waitFor({ state: "hidden" });
    await openView("Feed", "Reservoir");
    // The Dosers section keeps only what each pumps: no order to set there.
    await expectVisible(page.locator(".res-doser").first());
    assert.equal(await page.locator(".res-doser .res-grip").count(), 0);

    // The feed recipes have a tab of their own. Each recipe doses in its own order: drag Core's
    // row below Balance's by its handle, as with a finger or a mouse.
    await openView("Feed", "Recipes");
    const flowerCard = page.locator('[data-recipe="Flower"]');
    const rows = flowerCard.locator("tbody tr");
    const names = () => rows.evaluateAll((trs) => trs.map((tr) => `Doser ${tr.dataset.dose}`));
    await rows.nth(2).scrollIntoViewIfNeeded(); // the mouse only reaches what is on screen: the drop row too
    const from = await rows.nth(0).locator(".res-grip").boundingBox();
    const target = await rows.nth(2).boundingBox();
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + from.width / 2, target.y + target.height * 0.75, { steps: 8 });
    await page.mouse.up();
    assert.deepEqual(await names(), ["Doser 2", "Doser 3", "Doser 1", "Doser 4"]);
    // The arrows move one too: Cleanse's doser first.
    for (let i = 0; i < 3; i++)
      await flowerCard.getByRole("button", { name: "Move doser 4 earlier" }).click();
    assert.deepEqual(await names(), ["Doser 4", "Doser 2", "Doser 3", "Doser 1"]);
    // 1 part as mL of nutrient in each 150 L fill: 240 mL makes 5 parts of Bloom 1,200 mL, whole.
    await flowerCard.getByLabel("1 part (mL)").fill("240");
    await expectVisible(
      flowerCard.getByText(/1 part is 240 mL of nutrient in each 150 L fill, so a nutrient gets its parts × 240 mL \(Bloom: 5 × 240 = 1,200 mL\)/),
    );
    assert.equal(await flowerCard.getByLabel("mL per litre per part").inputValue(), "1.6");
    assert.match(
      await flowerCard.locator('tbody tr[data-dose="2"] td').nth(4).innerText(),
      /^1,200\s*mL$/,
    );

    // A new recipe takes the bottles the last one had, and the next stage name.
    await page.getByRole("button", { name: "Add a feed recipe" }).click();
    const vege = page.locator('[data-recipe="Vege"]');
    await expectVisible(vege);
    assert.equal(await vege.getByLabel("Doser 1 nutrient").inputValue(), "Core");
    await vege.getByLabel("Doser 1 parts").fill("4");
    const bar = page.getByRole("region", { name: "Unsaved changes" });
    await expectVisible(bar);
    await axe("feed recipes with unsaved changes");
    // A 100 L fill adds about 48%: from 29% it fits now. The fill is the Reservoir's: Reservoir and
    // Recipes share one draft, so moving between them keeps it, with nothing to discard.
    await openView("Feed", "Reservoir");
    assert.equal(
      await page.getByRole("heading", { name: "Discard unsaved workspace changes?" }).count(),
      0,
    );
    await page.getByLabel("Fill litres (L)").fill("100");
    await expectVisible(bar);
    await axe("reservoir with unsaved changes");
    await openView("Feed", "Recipes");
    assert.equal(await vege.getByLabel("Doser 1 parts").inputValue(), "4", "the draft kept Vege");
    await openView("Feed", "Reservoir");
    assert.equal(await page.getByLabel("Fill litres (L)").inputValue(), "100");
    await bar.getByRole("button", { name: "Save" }).click();
    await expectVisible(page.getByText("Saved. The controller app runs the next batch"));
    assert.equal(await bar.count(), 0);
    const stages = await page.getByLabel("Stage in use").locator("option").allInnerTexts();
    assert.deepEqual(stages, ["None: no batches", "Flower", "Vege"]);
    assert.deepEqual(await steps(), [...fill, "Cleanse", "Bloom", "Balance", "Core"]);

    await batch.getByRole("button", { name: "Refill by hand…" }).click();
    await tests.getByRole("button", { name: "Run a test refill" }).click();
    dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Refill and mix", exact: true }).click();
    await expectVisible(tests.getByText(/Test refill asked for at .*within a minute/));
    // One runs now: no other can be asked for until it is done.
    assert.equal(await tests.getByRole("button", { name: "Run a test refill" }).isDisabled(), true);
    await openView("Feed", "Reservoir");
    assert.equal(await batch.getAttribute("data-batch-status"), "filling");
    await expectVisible(batch.getByText(/s left$/));
    await axe("reservoir while a batch fills");
    await noOverflow();
    await page.setViewportSize({ width: 390, height: 844 });
    await noOverflow();
    await page.setViewportSize({ width: 1440, height: 1000 });
    // Owner, 2026-10-25: while a batch runs every shot in the room waits, and that is information,
    // not a Critical "needs attention" (a grow's raised one with automatic refills set up).
    await go("overview");
    const needs = page.locator("[data-needs-you] .needs-row");
    await expectVisible(needs.first());
    const notices = await needs.evaluateAll((all) =>
      all.map((row) => [row.dataset.severity, row.querySelector(".needs-title strong").textContent]),
    );
    assert.ok(
      notices.some(([tone, title]) => tone === "info" && title === "Zone 1, Zone 2 and Zone 3 are waiting"),
      JSON.stringify(notices),
    );
    assert.ok(!notices.some(([tone]) => tone === "critical"), JSON.stringify(notices));
  });
  await check("reservoir: the leak check's Learn again forgets what the room's shots take", async () => {
    // A grow, 18 Dec 2026: shots that gave no water had taught its leak check a sixth of what its
    // shots take, and the next normal ones held watering for a leak.
    await go("reservoir");
    const card = page.locator("[data-leak-check]");
    const last = async () => (await card.locator("[data-leak-relearn-last]").innerText()).replace(/\s+/g, " ");
    assert.equal(await last(), "Last pressed never");
    await card.getByRole("button", { name: "Learn again…" }).click();
    const dialog = page.getByRole("dialog");
    assert.match(
      (await dialog.innerText()).replace(/\s+/g, " "),
      /forgets that this room’s shots take about 1\.45 L from the reservoir for each litre they give, and learns it again from the next three shots\. It judges none of those three\./,
    );
    await dialog.getByRole("button", { name: "Learn again", exact: true }).click();
    await dialog.waitFor({ state: "detached" });
    await expectVisible(card.getByText(/^Asked at .* to learn again what this room’s shots take\. .*within a minute/));
    assert.match(await card.locator("[data-usual-draw]").innerText(), /^Learning\./);
    await axe("reservoir leak check after Learn again");
  });
  await check("feed schedule: each week its recipe from Week 1's day; a pick holds until next week", async () => {
    await go("reservoir");
    await page.reload({ waitUntil: "networkidle" }); // the same address: a fresh demo, no refill running
    // Vege, on Recipes; the feed schedule is the Reservoir's, in the same draft.
    await openView("Feed", "Recipes");
    await page.getByRole("button", { name: "Add a feed recipe" }).click();
    await expectVisible(page.locator('[data-recipe="Vege"]'));
    await openView("Feed", "Reservoir");
    const panel = page.locator("[data-feed-schedule]");
    // Three weeks that began 8 days ago: today is in week 2.
    const began = new Date(Date.now() - 8 * 86_400_000);
    const day = (d) =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    await panel.getByLabel("Week 1 starts on").fill(day(began));
    for (let i = 0; i < 3; i++) await panel.getByRole("button", { name: "One more week" }).click();
    await panel.locator('[data-week="1"] select').selectOption({ label: "Vege" });
    assert.equal(await panel.locator("[data-week]").count(), 3);
    assert.equal(await panel.locator('[data-week="2"]').getAttribute("data-now"), "");
    await expectVisible(panel.getByText(/This week: Week 2 of 3, Flower\. Week 3 \(Flower\) starts on /));
    await expectVisible(page.locator("[data-stage-source]"));
    // Picked by hand while it runs: held only until the next week, and the page says so.
    await page.getByLabel("Stage in use").selectOption({ label: "Vege" });
    await expectVisible(page.locator("[data-stage-held]").getByText(/Held by hand only until Week 3 starts on/));
    await expectVisible(panel.getByText(/If you don't want the scheduled recipe, remove the schedule/));
    await axe("feed schedule with a stage held by hand");
    const bar = page.getByRole("region", { name: "Unsaved changes" });
    await bar.getByRole("button", { name: "Save" }).click();
    await expectVisible(page.getByText("Saved. The controller app runs the next batch"));
    await expectVisible(page.locator("[data-batch-status]").getByText("Next refill: Vege, 150 L."));
    // Removed, the stage in use stays as it was, picked by hand.
    await panel.getByRole("button", { name: "Remove the schedule" }).click();
    await expectVisible(panel.getByText(/No schedule\. The stage in use is the one picked by hand/));
    assert.equal(await page.getByLabel("Stage in use").inputValue(), await page.getByLabel("Stage in use").locator("option", { hasText: "Vege" }).getAttribute("value"));
    await page.setViewportSize({ width: 390, height: 844 });
    await panel.getByRole("button", { name: "One more week" }).click();
    await noOverflow();
    await page.setViewportSize({ width: 1440, height: 1000 });
    await bar.getByRole("button", { name: "Discard" }).click(); // leave nothing unsaved behind
    await bar.waitFor({ state: "hidden" });
  });
  await check("reservoir: a template or a recipe file puts each nutrient on the doser that carries it", async () => {
    await go("recipes");
    const recipes = page.locator("section.res-recipes");
    await expectVisible(recipes);
    const cards = recipes.locator(".res-recipe");
    const before = await cards.count();
    // Athena Bloom as Chill Division runs it: each nutrient goes on the doser the room's recipes give it.
    await page.getByLabel("Start from").selectOption("athena-cd-bloom");
    await page.getByRole("button", { name: "Add a feed recipe" }).click();
    const note = page.locator("[data-recipe-added]");
    await expectVisible(
      note.getByText(
        "Added Athena Bloom (Chill Division modified). Each nutrient went on the doser that carries it.",
      ),
    );
    assert.equal(await cards.count(), before + 1);
    const added = cards.last();
    assert.equal(await added.getByLabel("Stage name").inputValue(), "Athena Bloom (Chill Division modified)");
    // Its recipe file, back in: the same recipe, under a name of its own.
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      added.getByRole("button", { name: "Export Athena Bloom (Chill Division modified)" }).click(),
    ]);
    assert.equal(download.suggestedFilename(), "feed-recipe-athena-bloom-chill-division-modified.json");
    await page.getByLabel("Import a feed recipe file").setInputFiles(await download.path());
    await expectVisible(note.getByText(/^Added Athena Bloom \(Chill Division modified\) 2\./));
    assert.equal(await cards.count(), before + 2);
    // A file that isn't one says so, and adds nothing.
    await page.getByLabel("Import a feed recipe file").setInputFiles({
      name: "not-a-recipe.json",
      mimeType: "application/json",
      buffer: Buffer.from("{}"),
    });
    await expectVisible(note.getByText("That file isn't a PHASE Control feed recipe."));
    assert.equal(await cards.count(), before + 2);
    await axe("feed recipes from a template and a recipe file");
    await page.setViewportSize({ width: 390, height: 844 });
    await noOverflow();
    await page.setViewportSize({ width: 1440, height: 1000 });
    const bar = page.getByRole("region", { name: "Unsaved changes" });
    await bar.getByRole("button", { name: "Discard" }).click(); // leave nothing unsaved behind
    await bar.waitFor({ state: "hidden" });
  });
  await check("tests: a zone's test shot says what it gives, and is asked for once confirmed", async () => {
    await go("setup");
    const tests = page.locator("[data-room-tests]");
    await expectVisible(tests);
    await tests.getByLabel("Zone").selectOption({ label: "Zone 2" });
    await tests.getByRole("button", { name: "Run a test shot" }).click();
    const dialog = page.getByRole("dialog", { name: "Water Zone 2 for 10 seconds now?" });
    // 36 plants with one 4 L/h dripper each: 10 s gives 0.4 L.
    await expectVisible(dialog.getByText(/About 0\.4 L across 36 plants, 11 mL each/));
    await axe("test shot dialog");
    await dialog.getByRole("button", { name: "Run the test shot" }).click();
    await expectVisible(tests.getByText(/Test shot for Zone 2 asked for at .*within a minute/));
    // A change not saved yet: a test runs on the saved configuration, so none runs until it is.
    await page.getByLabel("Room name").fill("Renamed");
    await expectVisible(tests.getByText("Save or discard your changes first"));
    assert.equal(await tests.getByRole("button", { name: "Run a test shot" }).isDisabled(), true);
    await inBothThemes("rooms & hardware tests", async () => {
      await go("setup");
      await page.locator("[data-room-tests]").scrollIntoViewIfNeeded();
      await expectVisible(page.locator("[data-room-tests]"));
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await go("setup");
    await page.locator("[data-room-tests]").scrollIntoViewIfNeeded();
    await noOverflow();
    await page.setViewportSize({ width: 1440, height: 1000 });
  });
  await check("reservoir: a room without one points to Rooms & hardware, which maps it", async () => {
    await go("reservoir", "room:f1_");
    await expectVisible(page.getByRole("heading", { name: "No reservoir mapped" }));
    await page.getByRole("button", { name: "Map them in Rooms & hardware" }).click();
    const card = page.locator("[data-setup-reservoir]");
    await expectVisible(card);
    assert.equal(await card.locator(".mapping-picker").count(), 9);
    // Nothing here can refill: the Tests offer no refill, and say nothing about one.
    const tests = page.locator("[data-room-tests]");
    await expectVisible(tests.getByRole("button", { name: "Run a test shot" }));
    assert.equal(await tests.getByText(/refill/i).count(), 0);
    await inBothThemes("rooms & hardware reservoir card", async () => {
      await go("setup", "room:f1_");
      await expectVisible(page.locator("[data-setup-reservoir]"));
    });
  });
  await check("reservoir: a room that cannot refill shows its level, and no refill", async () => {
    // Flower 2 without its recirculation solenoid: nothing can refill it. (A setup change needs
    // watering off: the room watching only.)
    await go("overview");
    await runRoom("Watching only");
    await page.evaluate(() => (location.hash = "#/setup"));
    const card = page.locator("[data-setup-reservoir]");
    await expectVisible(card);
    await card.getByRole("button", { name: "Map Recirculation solenoid", exact: true }).click();
    await page.getByRole("button", { name: "Clear mapping", exact: true }).click();
    await page.getByRole("button", { name: "Done", exact: true }).click();
    await page.getByRole("button", { name: "Review configuration", exact: true }).click();
    await page.getByRole("button", { name: "Save configuration", exact: true }).click();
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    const tests = page.locator("[data-room-tests]");
    await expectVisible(tests.getByRole("button", { name: "Run a test shot" }));
    assert.equal(await tests.getByText(/refill/i).count(), 0, "the Tests offer no refill");
    await page.evaluate(() => (location.hash = "#/reservoir"));
    const panel = page.locator(".res-batch");
    await expectVisible(panel.getByText("Level", { exact: true }));
    for (const gone of ["Refill by hand…", "Fill and mix", "Automatic refills", "A batch cannot start", "Next refill"])
      assert.equal(await panel.getByText(gone).count(), 0, gone);
    assert.equal(await panel.locator(".eyebrow").first().innerText(), "Reservoir");
    // Its last batch, recorded when it could, still shows.
    await expectVisible(panel.getByText("Last batch", { exact: true }));
    // go() changes only the hash of a page on the same address, which keeps this demo's changes:
    // the next check starts from a fresh one.
    await page.goto("about:blank");
  });
  await check("rooms & hardware: a name saves with watering on, a switch asks for it off", async () => {
    // A grow, 2026-10-19: mapping the tank's distance sensor meant watering off and on again, and
    // "must read OFF … it is ON" then stayed on the page beside "Watering off".
    await go("setup"); // Flower 2, Steering
    const asks = page.locator("[data-switching]");
    await page.getByLabel("Room name").fill("Flower 2 renamed");
    assert.equal(await asks.count(), 0, "a name asks for nothing off");
    await page.getByRole("button", { name: "Review configuration", exact: true }).click();
    await page.getByRole("button", { name: "Save configuration", exact: true }).click();
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    assert.equal(await page.getByLabel("Room name").inputValue(), "Flower 2 renamed");
    // A valve is a switch: watering has to be off first, and the page says which switch.
    await page.getByRole("button", { name: "Map Zone 1 valve", exact: true }).click();
    await page
      .getByRole("textbox", { name: "Search Zone 1 valve entities" })
      .fill("switch.demo_spare_2");
    await page.locator(".mapping-result").filter({ hasText: "switch.demo_spare_2" }).click();
    await expectVisible(asks);
    assert.match(await asks.innerText(), /^Watering is on\.$/m); // not "must read OFF … then submit again"
    // Switched off from there, the line goes at once.
    await asks.getByRole("button", { name: /^Switch watering off/ }).click();
    await page.getByRole("button", { name: /^Apply \d+ change/ }).click();
    await asks.waitFor({ state: "detached" });
    await page.goto("about:blank"); // the next check starts from a fresh demo
  });
  await check("a saved setup change: watering waits for the controller, then comes back", async () => {
    // A grow, 2026-10-19: switched back on before the controller took the change on, the room was
    // held until watering was cycled off again, while the pill said Steering.
    await go("setup"); // Flower 2, Steering
    await page.getByRole("button", { name: "Map Zone 1 valve", exact: true }).click();
    await page
      .getByRole("textbox", { name: "Search Zone 1 valve entities" })
      .fill("switch.demo_spare_2");
    await page.locator(".mapping-result").filter({ hasText: "switch.demo_spare_2" }).click();
    const asks = page.locator("[data-switching]");
    await asks.getByRole("button", { name: /^Switch watering off/ }).click();
    await page.getByRole("button", { name: /^Apply \d+ change/ }).click();
    await asks.waitFor({ state: "detached" });
    await page.getByRole("button", { name: "Review configuration", exact: true }).click();
    await page.getByRole("button", { name: "Save configuration", exact: true }).click();
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    await expectVisible(page.getByText("Controller acknowledgement pending", { exact: true }));
    // Until the controller has taken it on, watering waits, and the Overview says why.
    await page.evaluate(() => (location.hash = "#/overview"));
    const row = page.locator('[data-room-status="room:"]');
    assert.match(await row.innerText(), /while the controller takes on a saved setup change/);
    const waiting = row.getByRole("button", { name: "Waiting for the controller…" });
    assert.equal(await waiting.isDisabled(), true);
    await page.locator(".mode-pill").click();
    const steering = page
      .getByRole("radiogroup", { name: "How Flower 2 runs" })
      .getByRole("radio")
      .filter({ hasText: "Steering" });
    assert.equal(await steering.isDisabled(), true);
    assert.match(await steering.innerText(), /Waits for the controller to take on the saved/);
    await page.keyboard.press("Escape");
    // The controller's next pass takes it on, watering being off (the demo's comes 5 s after the
    // save: DEMO_PASS_MS). Steering can start again.
    await page.waitForTimeout(5_000);
    await page.getByRole("button", { name: "Refresh controller data" }).first().click();
    const start = row.getByRole("button", { name: "Start steering…", exact: true });
    await expectVisible(start);
    await start.click();
    await page.getByRole("button", { name: /^Apply \d+ change/ }).click();
    await expectVisible(page.getByRole("button", { name: "How Flower 2 runs: Steering. Change" }));
    await page.goto("about:blank"); // the next check starts from a fresh demo
  });
  await check("one valve for every zone: set up once, its shots and targets every zone's", async () => {
    // Owner, 2026-10-22: the main pump and one fertigation valve water all three zones at once.
    // A demo of its own at 12:30 of its day, whatever the hour the check runs, so the room has shots
    // to come once it steers again: CI ran it at 3:30 AM, when the demo's night had none to list.
    const own = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
      reducedMotion: "reduce",
    });
    await own.route("**/*", guard);
    const pin = (second) => own.clock.setFixedTime(new Date(2026, 8, 20, 12, 30, second));
    await pin(0);
    const room = await own.newPage();
    room.on("pageerror", (error) => pageErrors.push(error.message));
    // While each zone has its own valve, zone 2's own trigger goes to 55%, under zone 1's 61%. Auto
    // setpoints goes off first, since it sets both. One valve leaves zone 2's unused (below).
    await room.goto(`${base}/dashboard.html?demo&room=room:#/strategy`, { waitUntil: "networkidle" });
    await room.getByRole("button", { name: "Turn auto off…", exact: true }).click();
    await room.getByRole("button", { name: /^Apply 1 change/ }).click();
    await room.getByRole("dialog").waitFor({ state: "hidden" });
    await room.getByRole("group", { name: "Targets of" }).getByRole("button", { name: /^Zone 2/ }).click();
    await openCard("P2 · Maintenance", room);
    await room.locator('input[id="setting-number.crop_steering_zone_2_p2_vwc_threshold"]').fill("55");
    await room
      .getByRole("region", { name: "Unsaved changes" })
      .getByRole("button", { name: "Review and apply", exact: true })
      .click();
    await room.getByRole("button", { name: /^Apply 1 change/ }).click();
    await expectVisible(room.getByText("Changes applied and verified by controller readback."));
    await room.evaluate(() => (location.hash = "#/setup"));
    // Flower 2, Steering, a valve each.
    await room.locator("#room-plumbing").selectOption("pump_one_valve");
    // The valve is asked for once, beside the pump: no zone has one of its own any more.
    assert.equal(await room.getByRole("button", { name: "Map Zone 1 valve", exact: true }).count(), 0);
    await room.getByRole("button", { name: "Map Valve for every zone", exact: true }).click();
    await room
      .getByRole("textbox", { name: "Search Valve for every zone entities" })
      .fill("switch.demo_spare_2");
    await room.locator(".mapping-result").filter({ hasText: "switch.demo_spare_2" }).click();
    const diagram = room.getByRole("group", { name: "How water reaches each zone" });
    assert.match(await diagram.innerText(), /Valve\s+switch\.demo_spare_2/);
    assert.doesNotMatch(await diagram.innerText(), /demo_valve_/);
    // It switches something differently: watering off first, then it saves.
    const asks = room.locator("[data-switching]");
    await asks.getByRole("button", { name: /^Switch watering off/ }).click();
    await room.getByRole("button", { name: /^Apply \d+ change/ }).click();
    await asks.waitFor({ state: "detached" });
    await room.getByRole("button", { name: "Review configuration", exact: true }).click();
    await room.getByRole("button", { name: "Save configuration", exact: true }).click();
    await room.getByRole("dialog").waitFor({ state: "hidden" });
    // A test shot waters them all.
    const tests = room.locator("[data-room-tests]");
    await expectVisible(tests.getByText(/^Waters every zone for 10 seconds/));
    assert.equal(await tests.locator("#room-test-zone").count(), 0);
    // The controller's next pass takes the change on (the demo's 5 s after the save: DEMO_PASS_MS),
    // and the room steers again.
    await pin(10);
    await room.evaluate(() => (location.hash = "#/overview"));
    await room.getByRole("button", { name: "Refresh controller data" }).first().click();
    const start = room
      .locator('[data-room-status="room:"]')
      .getByRole("button", { name: "Start steering…", exact: true });
    await expectVisible(start);
    await start.click();
    await room.getByRole("button", { name: /^Apply \d+ change/ }).click();
    await expectVisible(room.getByRole("button", { name: "How Flower 2 runs: Steering. Change" }));
    // Coming up says each shot once, for all of them.
    const rows = room.locator("[data-coming-up] .upcoming-list li");
    await expectVisible(rows.filter({ hasText: /shot/ }).first());
    const who = (await rows.locator(".upcoming-who").allTextContents()).map((name) => name.trim());
    assert.ok(who.includes("All zones"), who.join(", "));
    assert.ok(who.every((name) => ["All zones", "Room"].includes(name)), who.join(", "));
    // Every zone's card draws the band it is watered by, the room's: zone 1's 64% peak target and
    // 61% trigger. Zone 2's own 55% trigger waters nothing on one valve (a grow, 13 Dec 2026: its
    // second zone's card drew its own unused Peak 94 and Trigger 79).
    const cards = "[data-zone-card]";
    await room.waitForFunction(
      (cards) =>
        document.querySelectorAll(`${cards} .zone-mini-chart`).length ===
        document.querySelectorAll(cards).length,
      cards,
    );
    const bands = await room.evaluate(
      (cards) =>
        [...document.querySelectorAll(cards)].map((card) =>
          [...card.querySelectorAll(".mini-label")].map((label) => label.textContent.trim()),
        ),
      cards,
    );
    assert.deepEqual(bands, [
      ["Peak 64", "Trigger 61"],
      ["Peak 64", "Trigger 61"],
      ["Peak 64", "Trigger 61"],
    ]);
    // Today's targets: one set, made on every zone.
    await room.evaluate(() => (location.hash = "#/strategy"));
    const chips = room.getByRole("group", { name: "Targets of" }).getByRole("button");
    await expectVisible(chips.first());
    assert.deepEqual(
      (await chips.allInnerTexts()).map((text) => text.trim()),
      ["Every zone", "Whole room"],
    );
    await openCard("P1 · Ramp-up", room);
    // The first zone's first P1 shot, made on all three.
    const field = room.locator('input[id="setting-number.crop_steering_zone_1_p1_initial_shot_size"]');
    await field.fill(String(Number(await field.inputValue()) + 1));
    await room
      .getByRole("region", { name: "Unsaved changes" })
      .getByRole("button", { name: "Review and apply", exact: true })
      .click();
    await expectVisible(room.getByRole("dialog").getByRole("button", { name: "Apply 3 changes", exact: true }));
    await own.close();
  });
  await check("overview: every zone and room metric has its mini visual", async () => {
    await go("overview");
    // Each zone's card draws its own day once today's readings arrive: its moisture so far against
    // the band from its maintenance trigger to its peak target. (Its line needs two of today's
    // readings: none just after lights-on.)
    const cards = "[data-zone-card]";
    await page.waitForFunction(
      (cards) =>
        document.querySelectorAll(`${cards} .zone-mini-chart`).length ===
        document.querySelectorAll(cards).length,
      cards,
    );
    const facts = await page.evaluate((cards) => ({
      zones: [...document.querySelectorAll(cards)].map((card) => ({
        name: card.querySelector(".zone-card-name").textContent.trim(),
        chart: card.querySelector(".zone-mini-chart").getAttribute("aria-label"),
        share: card.querySelector("[data-water-share]")?.dataset.waterShare ?? null,
        water: card.querySelector("[data-water-share] strong")?.textContent.trim() ?? null,
      })),
      totals: document.querySelector(".status-row-totals")?.textContent.trim() ?? null,
    }), cards);
    assert.ok(facts.zones.length > 0);
    for (const zone of facts.zones) {
      assert.match(
        zone.chart,
        /^Zone \d today: moisture against its band from the maintenance trigger, [\d.]+%, to the peak target, [\d.]+%, measured until .+\. Open its details$/,
        "every zone draws its moisture today against its band",
      );
      // Water against its daily limit: the share, and the amount of the limit.
      assert.match(zone.share ?? "", /^\d+$/, `${zone.name}'s water as a share of its limit`);
      assert.match(zone.water ?? "", /^[\d.]+ \/ [\d.]+ L$/, zone.name);
    }
    // The room's water and shots so far today, in its line.
    assert.match(facts.totals ?? "", /^Today so far: [\d.]+ L, \d+ mL a plant · \d+ shots$/);
    // In each zone's details: its recent moisture as a line, its water against its daily limit as
    // a meter, and its valve in the colour of what it says.
    for (const { name } of facts.zones) {
      await openZone(name);
      const sheet = page.getByRole("dialog");
      await sheet.locator("[data-dryback] .sparkline").waitFor();
      const details = await sheet.evaluate((box) => ({
        sparklines: box.querySelectorAll(".dryback .sparkline").length,
        water: [...box.querySelectorAll(".water-use .meter")].map((meter) =>
          meter.getAttribute("aria-label"),
        ),
        valves: [...box.querySelectorAll("[data-zone-valve]")].map((v) => [
          v.textContent.trim(),
          v.dataset.tone,
        ]),
      }));
      assert.equal(details.sparklines, 1, `${name} draws its recent moisture`);
      assert.equal(details.water.length, 1, `${name} shows water against its daily limit`);
      for (const label of details.water) assert.match(label, /^\d+% of the [\d.]+ L daily limit$/);
      assert.equal(details.valves.length, 1, `${name} says its valve`);
      for (const [text, tone] of details.valves)
        assert.equal(tone, /on$/.test(text) ? "on" : /off$/.test(text) ? "off" : "unknown", text);
      await closeZone();
    }
  });
  await check(
    "zone details: the grow day tracks today against yesterday, a typical day and its targets",
    async () => {
      // Each zone's grow day is in its details, drawn with its own lane only.
      await go("overview");
      await openZone("Zone 1");
      const timeline = page.getByRole("dialog").locator("[data-day-timeline]");
      await expectVisible(timeline.getByRole("heading", { name: "Zone 1 today", exact: true }));
      const lane = timeline.locator(".timeline-zone").first();
      const layer = (name) => lane.locator(`[data-layer="${name}"]`);
      // The earlier days load after today's: yesterday's line is the last to arrive.
      await expectVisible(layer("yesterday"));
      assert.equal(await timeline.locator(".timeline-zone").count(), 1, "the zone's own lane");
      for (const name of ["targets", "projected", "expected", "yesterday-shots"])
        assert.equal(await layer(name).count(), 1, `the ${name} layer is drawn`);
      // Above the zone's chart, its phase and VWC now; how it tracks against yesterday and what
      // comes next are in Predictions.
      const line = lane.locator(".timeline-zone-line");
      assert.match(await line.textContent(), /^Zone 1 P\d · [\d.]+% now$/);
      const predictions = async () => {
        await timeline.getByRole("button", { name: "Predictions" }).click();
        const box = page.locator("[data-predictions]");
        await expectVisible(box);
        const text = await box.locator("p[data-zone]").first().textContent();
        await page.keyboard.press("Escape");
        await box.waitFor({ state: "detached" });
        return text;
      };
      const tracked = await predictions();
      assert.match(tracked, /% now · [+−±][\d.]+ pts vs yesterday at .+ · Peak target [\d.]+% /);
      assert.match(tracked, /L so far \([+−±][\d.]+ L\)/);
      // The key is behind the "?" at the right of Today's events, its layers' switches with it.
      const openKey = async () => {
        await timeline.getByRole("button", { name: "Chart key" }).click();
        const key = page.getByRole("list", { name: "Timeline key" });
        await expectVisible(key);
        return key;
      };
      let key = await openKey();
      for (const [name, layers] of [
        ["Yesterday", ["yesterday", "yesterday-shots"]],
        ["Projected (estimate)", ["projected", "expected"]],
        ["Target for the phase", ["targets"]],
      ]) {
        const toggle = key.getByRole("button", { name, exact: true });
        assert.equal(await toggle.getAttribute("aria-pressed"), "true");
        await toggle.click();
        assert.equal(await toggle.getAttribute("aria-pressed"), "false");
        for (const hidden of layers) assert.equal(await layer(hidden).count(), 0, `${name} hides`);
      }
      await page.keyboard.press("Escape");
      // The choices are remembered in the browser.
      await page.reload({ waitUntil: "networkidle" });
      await openZone("Zone 1");
      await expectVisible(lane);
      key = await openKey();
      assert.equal(
        await key
          .getByRole("button", { name: "Target for the phase" })
          .getAttribute("aria-pressed"),
        "false",
      );
      for (const name of ["Yesterday", "Projected (estimate)", "Target for the phase"])
        await key.getByRole("button", { name, exact: true }).click();
      await page.keyboard.press("Escape");
      await expectVisible(layer("yesterday"));
      assert.equal(await layer("targets").count(), 1);
      const compare = timeline.getByLabel("Compare with");
      await compare.selectOption("typical");
      await expectVisible(layer("typical"));
      assert.ok(
        (await layer("typical").locator(".typical-band").getAttribute("d")).length > 100,
        "the typical day is a p25-p75 band",
      );
      assert.equal(await layer("yesterday").count(), 0);
      key = await openKey();
      await expectVisible(key.getByRole("button", { name: "Typical (7 days)", exact: true }));
      await page.keyboard.press("Escape");
      assert.match(await predictions(), /pts vs typical at /);
      await axe("zone details grow day, typical");
      await compare.selectOption("none");
      assert.equal(await layer("typical").count(), 0);
      assert.doesNotMatch(await predictions(), / vs (yesterday|typical)/);
      await compare.selectOption("yesterday");
      await expectVisible(layer("yesterday"));
      // Dark: the timeline's own layers and controls, as the error codes are checked below.
      await page.evaluate(() => document.documentElement.classList.add("dark"));
      await settled(page);
      const dark = await new AxeBuilder({ page })
        .include("[data-day-timeline]")
        .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
        .analyze();
      // The key's popover, its switches on the popover's own background.
      await openKey();
      await settled(page);
      const darkKey = await new AxeBuilder({ page })
        .include(".timeline-popover")
        .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
        .analyze();
      await page.keyboard.press("Escape");
      dark.violations.push(...darkKey.violations);
      await page.evaluate(() => document.documentElement.classList.remove("dark"));
      assert.deepEqual(
        dark.violations.map((v) => v.id),
        [],
        "The grow day must be readable on a dark theme",
      );
      await closeZone();
    },
  );
  await check("overview: every zone card marks its targets and colours its state", async () => {
    const cards = "[data-zone-card]";
    const loaded = () =>
      page.waitForFunction(
        (cards) =>
          document.querySelectorAll(`${cards} .zone-mini-chart`).length ===
          document.querySelectorAll(cards).length,
        cards,
      );
    await inBothThemes("overview zone cards", async () => {
      await go("overview");
      await loaded();
    });
    await go("overview");
    await loaded();
    const zones = await page.evaluate((cards) => {
      // What each phase's colour is now, as the page resolves it.
      const colour = (phase) => {
        const probe = document.createElement("span");
        probe.style.background = `var(--phase-${phase.toLowerCase()})`;
        document.body.append(probe);
        const value = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return value;
      };
      return [...document.querySelectorAll(cards)].map((card) => {
        const chip = card.querySelector(".phase-chip");
        const phase = /^P[0-3]/.exec(chip.textContent.trim())?.[0] ?? null;
        return {
          name: card.querySelector(".zone-card-name").textContent.trim(),
          stats: [...card.querySelectorAll(".zone-card-stats > span > small")].map((label) =>
            label.textContent.trim(),
          ),
          marks: [...card.querySelectorAll(".mini-label")].map((label) => label.textContent.trim()),
          phase,
          chip: [getComputedStyle(chip).backgroundColor, phase && colour(phase)],
          foot: card.querySelector(".zone-card-foot").dataset.tone,
        };
      });
    }, cards);
    assert.ok(zones.length > 0);
    for (const zone of zones) {
      // Moisture with its trend, EC and water with its shots, and the day against both targets.
      assert.match(zone.stats.join(" | "), /^VWC.* \| EC \| Water( · \d+ shots?)?$/, zone.name);
      assert.deepEqual(
        zone.marks.map((mark) => mark.replace(/ [\d.]+$/, "")),
        ["Peak", "Trigger"],
        `${zone.name} marks its peak target and its trigger`,
      );
      assert.ok(zone.phase, `${zone.name} has its phase`);
      assert.equal(zone.chip[0], zone.chip[1], `${zone.name}'s ${zone.phase} in its colour`);
    }
    // Each zone's details: what the old zone table had in its columns, its moisture against its
    // target as a bar with a mark, and every state as a pill in its colour, as the card's foot is.
    const states = {
      "Valve on": "on",
      "Valve off": "off",
      "Valve unknown": "unknown",
      Enabled: "on",
      Paused: "warn",
      Unavailable: "unknown",
      Stale: "warn",
    };
    for (const zone of zones) {
      await openZone(zone.name);
      const sheet = page.getByRole("dialog");
      const tiles = await sheet.locator(".detail-metrics > div").evaluateAll((all) =>
        all.map((tile) => ({
          name: tile.firstElementChild.textContent.trim(),
          marked: !!tile.querySelector(".meter .meter-mark"),
        })),
      );
      assert.deepEqual(
        tiles.map((tile) => tile.name.replace(/ · last \d+ hours$/, "")),
        ["Last irrigation", "Shots today", "Moisture", "Root-zone EC", "Water today", "Dryback"],
      );
      assert.ok(
        tiles.find((tile) => tile.name === "Moisture").marked,
        `${zone.name}'s moisture has its bar and target mark`,
      );
      const pills = await pillTones('[role="dialog"] .zone-state-flags .pill:has(.pill-dot)');
      for (const [text, tone] of pills) assert.equal(tone, states[text], text);
      // A zone paused, by its switch or by hand, says so at the foot of its card.
      const paused = pills.some(([text]) => /^Paused/.test(text));
      assert.equal(zone.foot === "paused", paused, `${zone.name}'s card foot: ${zone.foot}`);
      await closeZone();
    }
  });
  await check("overview: every zone's ⋯ holds its actions, and a phase move is reviewed first", async () => {
    await go("overview");
    const actions = page
      .locator('[data-zone-card="1"]')
      .getByRole("button", { name: "Actions for Zone 1" });
    await actions.click();
    const menu = page.getByRole("menu");
    await expectVisible(menu);
    // Zone 1 is in P1: the other three phases, then its scheduling, its strategy and its details.
    assert.deepEqual(await menu.getByRole("menuitem").allInnerTexts(), [
      "Move to P0 · Dry-back",
      "Move to P2 · Maintenance",
      "Move to P3 · Overnight",
      "Pause zone scheduling",
      "Edit Zone 1 strategy",
      "Open zone details",
    ]);
    await axe("zone actions menu");
    await menu.getByRole("menuitem", { name: "Move to P2 · Maintenance" }).click();
    const review = page.getByRole("dialog", { name: "Move Zone 1 to P2?" });
    await expectVisible(review);
    assert.match(await review.innerText(), /Zone 1 phase\s*P1\s*→\s*P2/);
    await review.getByRole("button", { name: "Back to editing" }).click();
    await review.waitFor({ state: "hidden" });
    // The last item opens the zone's details, as its name does.
    await actions.click();
    await page.getByRole("menuitem", { name: "Open zone details" }).click();
    await expectVisible(page.getByRole("dialog").getByRole("heading", { name: "Phase" }));
    await closeZone();
  });
  await check("zone details: a zone with two probes chooses how each reading combines them", async () => {
    await go("overview");
    await openZone("Zone 1");
    const sheet = page.getByRole("dialog");
    await expectVisible(sheet.getByRole("heading", { name: "Probes" }));
    const moisture = sheet.getByLabel("Moisture from 2 probes");
    assert.deepEqual(await moisture.locator("option").allInnerTexts(), [
      "Average · 56%",
      "Median · 56%",
      "Lowest · 54% (Door End moisture)",
      "Highest · 58% (AC End moisture)",
    ]);
    assert.match(await sheet.locator(".detail-metrics").innerText(), /Average of 2 probes: 54 · 58/);
    await axe("zone details with probes");
    await moisture.selectOption("Lowest");
    const review = page.getByRole("dialog", { name: /as lowest\?/ });
    await expectVisible(review);
    assert.match(await review.innerText(), /Average \(56%\)\s*→\s*Lowest \(54%\)/);
    await review.getByRole("button", { name: /Apply 1 change/ }).click();
    await review.waitFor({ state: "hidden" });
    await expectVisible(sheet.getByText(/Lowest of 2 probes: 54 · 58/));
    assert.equal(await sheet.getByLabel("Moisture from 2 probes").inputValue(), "Lowest");
    // EC is its own choice, still the average.
    assert.equal(await sheet.getByLabel("EC from 2 probes").inputValue(), "Average");
    await closeZone();
    // The Overview reads the zone as its probes are now combined: zone 1's card, its lowest.
    assert.equal(
      await page.locator('[data-zone-card="1"] .zone-vwc strong').innerText(),
      "54",
      "zone 1's moisture is its lowest probe's",
    );
  });
  await check(
    "zone details: readings as meters, water against its limit, dryback, state pills",
    async () => {
      const open = async () => {
        await go("overview");
        await openZone("Zone 2");
        await page.getByRole("dialog").locator("[data-dryback] .sparkline").waitFor();
      };
      await inBothThemes("zone details", open);
      await open();
      const sheet = page.getByRole("dialog");
      const tiles = await sheet.locator(".detail-metrics > div").evaluateAll((tiles) =>
        tiles.map((tile) => ({
          name: tile.firstElementChild.textContent.trim(),
          meter: tile.querySelector(".meter")?.getAttribute("aria-label") ?? null,
          mark: !!tile.querySelector(".meter-mark"),
        })),
      );
      const tile = (name) => tiles.find((item) => item.name.startsWith(name));
      assert.match(tile("Moisture").meter, /^Moisture [\d.]+ %, .+ [\d.]+ % marked$/);
      assert.ok(tile("Moisture").mark && tile("Root-zone EC").mark, "targets are marked");
      assert.match(tile("Root-zone EC").meter, /^Root-zone EC [\d.]+ mS\/cm, .+ marked$/);
      assert.match(tile("Water today").meter, /^\d+% of the [\d.]+ L daily limit$/);
      assert.ok(tile("Dryback"), "the dryback has a tile");
      const pills = await pillTones('[role="dialog"] .zone-state-flags .pill');
      assert.deepEqual(
        pills.map(([, tone]) => tone),
        ["off", "P2", "on"],
        `valve off, the phase, enabled: ${JSON.stringify(pills)}`,
      );
      await closeZone();
    },
  );
  await check("overview: each zone says what the controller waits for next", async () => {
    // The controller's own thresholds against the readings now, as the demo's controller publishes
    // them: in a zone's details, and at the foot of its card on the Overview.
    const P1 = /^Next: ramp shot (due|at .+) \(VWC [\d.]+% under [\d.]+%\) · P2 at VWC ≥ /;
    const P2 =
      /^Next: shot when VWC < [\d.]+% \(now [\d.]+%[^)]*\) · dilution if pwEC > [\d.]+ \(now [\d.]+\) · P3 by /;
    await go("overview");
    for (const [zone, next] of [
      ["Zone 1", P1],
      ["Zone 2", P2],
    ]) {
      await openZone(zone);
      assert.match(await page.getByRole("dialog").locator(".zone-waiting").innerText(), next);
      await closeZone();
    }
    /** A page of its own at a fixed time of the demo's day: 12:30 or 4 PM, or 11:30 PM. */
    const at = async (hour, minute, width = 1440, height = 1000) => {
      const pinned = await context.newPage();
      pinned.on("pageerror", (error) => pageErrors.push(error.message));
      await pinned.setViewportSize({ width, height });
      await pinned.clock.setFixedTime(new Date(2026, 8, 20, hour, minute, 0));
      await pinned.goto(`${base}/dashboard.html?demo&room=room:#/overview`, {
        waitUntil: "networkidle",
      });
      await pinned.locator("[data-zone-card] .zone-mini-chart").first().waitFor();
      return pinned;
    };
    const feet = (pinned) =>
      pinned.locator("[data-zone-card] .zone-card-foot").allInnerTexts();
    // A zone's card says it on a phone too, for a zone whose recorded day is in the phase the
    // controller worked it out for: at 12:30 the demo's recorded day has zone 1 in P1, as its
    // controller has it; at 4 PM it has zone 2 in P2 as its controller does, and zone 1 in P2
    // where its controller has it in P1.
    let pinned = await at(12, 30, 390, 844);
    assert.match((await feet(pinned))[0], P1);
    await fitsWidth(pinned);
    await pinned.close();
    pinned = await at(16, 0, 390, 844);
    const [card1, card2] = await feet(pinned);
    assert.match(card2, P2);
    assert.doesNotMatch(card1, /^Next: ramp shot/, "no P1 conditions beside a P2 day");
    await pinned.close();
    // The zone's grow-day line in its details says it too, in Predictions.
    pinned = await at(16, 0);
    const predictions = async (zone) => {
      await pinned.locator(".zone-cards").getByRole("button", { name: zone, exact: true }).click();
      const sheet = pinned.getByRole("dialog");
      await sheet.locator(".timeline-zone-line").waitFor();
      const line = await sheet.locator(".timeline-zone-line").innerText();
      await sheet.getByRole("button", { name: "Predictions" }).click();
      const box = pinned.locator("[data-predictions]");
      await box.waitFor();
      const texts = await box.locator("p[data-zone]").allInnerTexts();
      await pinned.keyboard.press("Escape");
      await box.waitFor({ state: "detached" });
      await pinned.keyboard.press("Escape");
      await sheet.waitFor({ state: "hidden" });
      assert.equal(texts.length, 1, `${zone}'s details predict ${zone} alone`);
      return { line, text: texts[0] };
    };
    assert.match(
      (await predictions("Zone 2")).text,
      / · next: shot when VWC < [\d.]+% \(now [\d.]+%[^)]*\) · dilution if pwEC > /,
    );
    assert.doesNotMatch(
      (await predictions("Zone 1")).text,
      /next:/,
      "no P1 conditions beside a P2 lane",
    );
    await pinned.close();
    // Overnight a lane says how far it has dried from today's peak, what the P3 dryback target
    // reads. The morning's P0 figure beside "P3" read as tonight's (a grow, 28 Sep).
    pinned = await at(23, 30);
    const zones = await pinned.locator("[data-zone-card] .zone-card-name").allInnerTexts();
    assert.ok(zones.length > 0);
    for (const zone of zones) {
      const { line, text } = await predictions(zone);
      assert.ok(line.includes(" P3 · "), line);
      assert.ok(text.includes(" P3 · "), text);
      assert.match(text, / · P3 dryback [\d.]+% of [\d.]+% from today's [\d.]+% peak/);
      assert.doesNotMatch(text, /P0 dryback/);
    }
    await pinned.close();
  });
  await check("overview: today's events say who changed a setting, and what it was", async () => {
    // The demo day at 4 PM: Auto setpoints moved zone 1's peak target, and the demo's grower raised
    // zone 2's maximum EC, which ended its high-EC hold.
    const pinned = await context.newPage();
    pinned.on("pageerror", (error) => pageErrors.push(error.message));
    await pinned.clock.setFixedTime(new Date(2026, 8, 20, 16, 0, 0));
    await pinned.goto(`${base}/dashboard.html?demo&room=room:#/overview`, {
      waitUntil: "networkidle",
    });
    const expected = {
      "Zone 1": / · Zone 1 · Auto setpoints lowered Peak target to 64% \(was 66%\)$/,
      "Zone 2": / · Zone 2 · Alex raised Maximum EC to 9 mS\/cm \(was 8\.5 mS\/cm\)$/,
    };
    const found = (lines, pattern) =>
      assert.ok(
        lines.filter((line) => / (raised|lowered) /.test(line)).some((line) => pattern.test(line)),
        `${pattern} in:\n${lines.join("\n")}`,
      );
    // The Overview's events of the day so far, all of them: each its time, then its zone's.
    const earlier = pinned.locator("[data-earlier-today]");
    await earlier.getByRole("button", { name: /^All \d+$/ }).click();
    await pinned.waitForFunction(() =>
      [...document.querySelectorAll("[data-earlier-today] li")].some((item) =>
        item.textContent.includes(" Auto setpoints "),
      ),
    );
    const day = await earlier
      .locator("li")
      .evaluateAll((items) =>
        items.map(
          (item) =>
            `${item.querySelector("time").textContent} · ${item.querySelector("span").textContent}`,
        ),
      );
    for (const pattern of Object.values(expected)) found(day, pattern);
    // And each zone's in its details, under its grow day: Today's events.
    for (const [zone, pattern] of Object.entries(expected)) {
      await pinned.locator(".zone-cards").getByRole("button", { name: zone, exact: true }).click();
      const events = pinned.getByRole("dialog").locator(".timeline-events");
      await events.locator("summary").click();
      await events.locator("li").first().waitFor();
      found(await events.locator("li").allInnerTexts(), pattern);
      await pinned.keyboard.press("Escape");
      await pinned.getByRole("dialog").waitFor({ state: "hidden" });
    }
    await pinned.close();
  });
  await check("overview: Yesterday lists the grow-day before, lights-on to lights-on", async () => {
    // Owner, 2026-11-25: a shot before lights-on had left Earlier today by the time they looked.
    // The demo room's lights come on at 10:00: at 10:40 its day so far is that morning's phase
    // changes, and the day before ran from its 10:00 to today's. In a context of its own, since a
    // page's clock is its context's.
    const own = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
      reducedMotion: "reduce",
    });
    await own.route("**/*", guard);
    await own.clock.setFixedTime(new Date(2026, 8, 20, 10, 40, 0));
    const room = await own.newPage();
    room.on("pageerror", (error) => pageErrors.push(error.message));
    await room.goto(`${base}/dashboard.html?demo&room=room:#/overview`, {
      waitUntil: "networkidle",
    });
    const earlier = room.locator("[data-earlier-today]");
    const pressed = (name) =>
      earlier.getByRole("button", { name, exact: true }).getAttribute("aria-pressed");
    // All of the day shown, once its setting changes say who made them (the logbook comes after
    // the history): each line its time, then its zone's.
    const listed = async () => {
      await earlier.locator("li").first().waitFor();
      const more = earlier.getByRole("button", { name: /^All \d+$/ });
      if (await more.count()) await more.click();
      await room.waitForFunction(() =>
        [...document.querySelectorAll("[data-earlier-today] li")].some((item) =>
          item.textContent.includes(" Auto setpoints "),
        ),
      );
      return earlier.locator("li").evaluateAll((items) =>
        items.map(
          (item) =>
            `${item.querySelector("time").textContent} · ${item.querySelector("span").textContent}`,
        ),
      );
    };
    await earlier.getByRole("heading", { name: "Earlier today" }).waitFor();
    assert.equal(await pressed("Today"), "true");
    const today = await listed();
    assert.ok(
      today.every((line) => / · P3 → P0$| · Auto setpoints /.test(line)),
      today.join("\n"),
    );
    await earlier.getByRole("button", { name: "Yesterday", exact: true }).click();
    await earlier.getByRole("heading", { name: "Yesterday" }).waitFor();
    assert.equal(await pressed("Yesterday"), "true");
    assert.equal(await pressed("Today"), "false");
    const [saturday, sunday] = await room.evaluate(() =>
      [19, 20].map((date) =>
        new Date(2026, 8, date).toLocaleDateString([], { weekday: "short" }),
      ),
    );
    const span = await earlier.locator(".earlier-span").textContent();
    assert.ok(span.startsWith(`Lights-on ${saturday} `), span);
    assert.ok(span.includes(` to lights-on ${sunday} `), span);
    const day = await listed();
    // Newest first: the evening's P2 → P3 at the top, the first change after lights-on at the
    // bottom, the ramp and the top-ups between, and nothing left going.
    assert.match(day[0], / · P2 → P3$/);
    assert.match(day.at(-1), / · Zone 1 · Auto setpoints lowered Peak target to 64% \(was 66%\)$/);
    for (const pattern of [
      / · Zone 2 · Alex raised Maximum EC to 9 mS\/cm \(was 8\.5 mS\/cm\)$/,
      / · P1 shot .+ · P1 ramp shot 1\/6 \(demo\)$/,
      / · P2 shot .+ · P2 top-up \(demo\)$/,
    ])
      assert.ok(
        day.some((line) => pattern.test(line)),
        `${pattern} in:\n${day.join("\n")}`,
      );
    assert.ok(day.every((line) => !/ so far\b/.test(line)), day.join("\n"));
    assert.ok(day.length > today.length);
    // And back to today, as it was.
    await earlier.getByRole("button", { name: "Today", exact: true }).click();
    await earlier.getByRole("heading", { name: "Earlier today" }).waitFor();
    assert.equal(await earlier.locator(".earlier-span").count(), 0);
    assert.deepEqual(await listed(), today);
    await own.close();
  });
  await check("overview: the clock draws in red where a shot was held for something that needs someone", async () => {
    // Owner, 2026-11-18: the clock should tell a held shot from one given. The demo's day at 4 PM, in
    // a context of its own, since a page's clock is its context's: Flower 1's zone 3 has been paused
    // since about 2 PM, and Flower 2's zone 2 was held by its high EC for a few minutes after 1 PM.
    const own = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
      reducedMotion: "reduce",
    });
    await own.route("**/*", guard);
    await own.clock.setFixedTime(new Date(2026, 8, 20, 16, 0, 0));
    const room = await own.newPage();
    room.on("pageerror", (error) => pageErrors.push(error.message));
    const clockOf = async (id) => {
      await room.goto(`${base}/dashboard.html?demo&room=${id}#/overview`, {
        waitUntil: "networkidle",
      });
      // The holds come with the day's history, after the clock first draws.
      await room.waitForFunction(() =>
        document
          .querySelector("[data-today] .day-dial")
          ?.getAttribute("aria-label")
          ?.includes("watering held"),
      );
      const dial = room.locator("[data-today] .day-dial");
      return {
        label: await dial.getAttribute("aria-label"),
        held: await dial.locator(".dial-held").count(),
        key: await room.locator("[data-today] .dial-legend").innerText(),
      };
    };
    const paused = await clockOf("room:f1_");
    assert.equal(paused.held, 1, paused.label);
    assert.match(paused.label, /Zone 3 P2 \(watering held .+ to now\)/);
    assert.doesNotMatch(paused.label, /Zone [12] P\d \(/);
    assert.match(paused.key, /watering held/);
    const ec = await clockOf("room:");
    assert.equal(ec.held, 1, ec.label);
    assert.match(ec.label, /Zone 2 P2 \(watering held .+ to (?!now).+\)/);
    await own.close();
  });
  await check("water today: per plant is the room's choice, made in Settings", async () => {
    // Each zone's water today on its card, against its daily limit.
    const cells = () => page.locator("[data-zone-card] [data-water-share] strong").allInnerTexts();
    // In a zone's details: its grow day's shots in Today's events, its water so far in
    // Predictions, and its Water today tile, which all read the same.
    const details = async (zone = "Zone 1") => {
      await openZone(zone);
      const sheet = page.getByRole("dialog");
      const timeline = sheet.locator("[data-day-timeline]");
      const lines = timeline.locator(".timeline-events li", { hasText: "at the configured flow" });
      await lines.first().waitFor({ state: "attached" });
      const shots = await lines.allTextContents();
      await timeline.getByRole("button", { name: "Predictions" }).click();
      const box = page.locator("[data-predictions]");
      await expectVisible(box);
      const soFar = await box.locator("p[data-zone]").first().textContent();
      await page.keyboard.press("Escape");
      await box.waitFor({ state: "detached" });
      const tile = sheet.locator(".detail-metrics > div", { hasText: "Water today" });
      const water = {
        label: await tile.evaluate((box) => box.firstElementChild.textContent.trim()),
        text: await tile.innerText(),
      };
      await closeZone();
      return { shots, soFar, water };
    };
    // Within the visit, not a reload: the demo keeps each room's choice as Home Assistant would.
    const visit = async (route) => {
      await page.evaluate((hash) => (location.hash = hash), `#/${route}`);
      await page.waitForTimeout(300);
    };
    const choose = async (name) => {
      await visit("settings");
      const choice = page.getByRole("group", { name: "Water today, shown as", exact: true });
      await choice.getByRole("button", { name, exact: true }).click();
      await page.waitForFunction(
        (name) =>
          [...document.querySelectorAll(".water-view-options button")].some(
            (button) =>
              button.textContent.trim() === name && button.getAttribute("aria-pressed") === "true",
          ),
        name,
      );
    };
    const litres = /^[\d.]+ \/ [\d.]+ L$/;
    // Each zone's total, as always, until someone chooses otherwise.
    await go("overview");
    assert.match((await cells())[0], litres);
    let zone1 = await details();
    for (const line of zone1.shots) assert.match(line, / · ≈[\d.]+ L at the configured flow/);
    assert.equal(zone1.water.label, "Water today");
    await choose("Per plant");
    await axe("settings: water per plant");
    // The demo's zone 1: 5.3 L for 36 plants, a 40 L limit, 13% of it.
    await visit("overview");
    assert.equal((await cells())[0], "147 mL / 1.11 L");
    const share = page.locator('[data-zone-card="1"] [data-water-share]');
    assert.equal(await share.getAttribute("data-water-share"), "13");
    zone1 = await details();
    for (const line of zone1.shots)
      assert.match(line, / · ≈[\d.]+ (mL|L) per plant at the configured flow/);
    assert.match(zone1.soFar, / · ≈[\d.]+ (mL|L) per plant so far \([+−±][\d.]+ (mL|L)\)/);
    assert.equal(zone1.water.label, "Water today per plant");
    assert.match(zone1.water.text, /147 mL \/ 1\.11 L/);
    // The room's line keeps the room's total, and what that is a plant.
    assert.match(
      await page.locator(".status-row-totals").innerText(),
      /^Today so far: [\d.]+ L, \d+ mL a plant · \d+ shots$/,
    );
    const wide = await page.evaluate(() =>
      [...document.querySelectorAll("[data-zone-card]")]
        .filter((card) => card.scrollWidth > card.clientWidth + 1)
        .map((card) => card.dataset.zoneCard),
    );
    assert.deepEqual(wide, [], "per plant, the zone cards' numbers stick out of them");
    // The choice is Flower 2's: Flower 1 still shows each zone's total.
    await chooseRoom("Flower 1");
    await expectPage("Flower 1");
    assert.match((await cells())[0], litres);
    await chooseRoom("Flower 2");
    await expectPage("Flower 2");
    await page.setViewportSize({ width: 390, height: 844 });
    await visit("overview");
    assert.match(
      await page.locator("[data-zone-card]").first().locator("[data-water-share]").innerText(),
      /147 mL \/ 1\.11 L/,
    );
    await noOverflow();
    await page.setViewportSize({ width: 1440, height: 1000 });
    await choose("Zone total");
    await visit("overview");
    assert.match((await cells())[0], litres);
    for (const line of (await details()).shots)
      assert.match(line, / · ≈[\d.]+ L at the configured flow/);
  });
  await check("what's new: once after an update, on a desktop and a phone, and from Help", async () => {
    const dialog = page.getByRole("dialog", { name: "What’s new in PHASE Control", exact: true });
    const versions = () => dialog.locator("section h3").allInnerTexts();
    // Every other check opens the demo as a new installation: nothing to catch up on.
    await go("overview");
    await page.waitForTimeout(300);
    assert.equal(await dialog.count(), 0, "a new installation shows no What's new");
    // Updated from 2.22.0: the releases since, newest first, in both themes.
    const updated = async () => {
      await page.goto(`${base}/dashboard.html?demo&whats-new=2.22.0#/overview`, {
        waitUntil: "networkidle",
      });
      await expectVisible(dialog);
    };
    await inBothThemes("what's new", updated);
    await updated();
    assert.deepEqual(
      (await versions()).map((text) => text.split("\n")[0]),
      ["Version 2.24.0", "Version 2.23.0"],
    );
    assert.equal(
      await dialog.getByRole("link", { name: /Full release notes/ }).getAttribute("href"),
      "https://github.com/Chill-Division/PHASE-Control/releases/tag/v2.24.0",
    );
    await page.screenshot({ path: path.join(out, "whats-new-desktop.png") });
    await dialog.getByRole("button", { name: "Got it", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    await page.evaluate(() => (location.hash = "#/water")); // another page, same visit
    await page.waitForTimeout(300);
    assert.equal(await dialog.count(), 0, "shown once, not on every page");
    // A phone, where it cannot know what was shown: the last 30 days, inside the screen with a
    // margin, the list scrolling and both buttons in reach.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${base}/dashboard.html?demo&whats-new=unknown#/overview`, {
      waitUntil: "networkidle",
    });
    await expectVisible(dialog);
    assert.equal((await versions()).length, 4, "2.21.0 to 2.24.0, all within 30 days");
    const fit = await dialog.evaluate((box) => {
      const outer = box.getBoundingClientRect();
      const list = box.querySelector(".whats-new-releases");
      const reach = [...box.querySelectorAll(".whats-new-actions > *")].map((item) => {
        const rect = item.getBoundingClientRect();
        return rect.top >= 0 && rect.bottom <= innerHeight;
      });
      return {
        margins: Math.min(outer.left, innerWidth - outer.right),
        inside: outer.top >= 0 && outer.bottom <= innerHeight,
        scrolls: list.scrollHeight > list.clientHeight,
        reach,
      };
    });
    assert.ok(fit.margins >= 16, `${fit.margins}px from the screen's edge`);
    assert.ok(fit.inside, "the window fits the screen");
    assert.ok(fit.scrolls, "the releases scroll inside the window");
    assert.deepEqual(fit.reach, [true, true], "Got it and the release notes stay in reach");
    await axe("what's new on a phone");
    await noOverflow();
    await page.screenshot({ path: path.join(out, "whats-new-phone.png") });
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await page.setViewportSize({ width: 1440, height: 1000 });
    // Help opens it again at any time, whatever the window has shown.
    await go("help");
    await page.getByRole("button", { name: "What’s new", exact: true }).click();
    await expectVisible(dialog);
    assert.equal((await versions()).length, 4);
    await dialog.getByRole("button", { name: "Got it", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
  });
  await check("first-run tour: by itself on a new installation, on a desktop and a phone, and from Help", async () => {
    const card = page.locator(".tour-card");
    // Every other check opens the demo as an installation the tour has been through.
    await go("overview");
    await page.waitForTimeout(300);
    assert.equal(await card.count(), 0, "the tour starts by itself only on a new installation");
    // A new one: it starts at once, opens each page in turn, rings what each stop is about and,
    // on a wide screen, its entry in the menu, and ends on the room's switches.
    await page.goto(`${base}/dashboard.html?demo&tour=new#/overview`, { waitUntil: "networkidle" });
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
    // The room's two switches are one choice now, how it runs: its pill in the room's heading.
    const ringed = await page.evaluate(() => {
      const ring = document.querySelector("[data-tour-ring]").getBoundingClientRect();
      const pills = [...document.querySelectorAll(".room-header .mode-pill")];
      return (
        pills.length > 0 &&
        pills.every((pill) => {
          const box = pill.getBoundingClientRect();
          return (
            box.left >= ring.left &&
            box.right <= ring.right &&
            box.top >= ring.top &&
            box.bottom <= ring.bottom
          );
        })
      );
    });
    assert.ok(ringed, "the last stop rings how the room runs, its switches");
    await axe("first-run tour");
    await page.screenshot({ path: path.join(out, "tour-desktop.png") });
    await card.getByRole("button", { name: "Done", exact: true }).click();
    await card.waitFor({ state: "detached" });
    await page.evaluate(() => (location.hash = "#/water")); // another page, same visit
    await page.waitForTimeout(300);
    assert.equal(await card.count(), 0, "once, not on every page");
    // A phone: the card along the bottom, inside the screen, and each stop's ring above it. A
    // fresh load: the same address but for its hash would only change the page.
    await page.goto("about:blank");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${base}/dashboard.html?demo&tour=new#/overview`, { waitUntil: "networkidle" });
    await expectVisible(card);
    await card.getByRole("button", { name: "Show me", exact: true }).click();
    await page.waitForTimeout(400);
    const fit = await page.evaluate(() => {
      const box = document.querySelector(".tour-card").getBoundingClientRect();
      const ring = document.querySelector("[data-tour-ring]").getBoundingClientRect();
      return {
        margins: Math.min(box.left, innerWidth - box.right),
        inside: box.top >= 0 && box.bottom <= innerHeight,
        ringAbove: ring.top >= 0 && ring.top < box.top - 40,
      };
    });
    assert.ok(fit.margins >= 12, `${fit.margins}px from the screen's edge`);
    assert.ok(fit.inside, "the card fits the screen");
    assert.ok(fit.ringAbove, "the stop's ring shows above the card");
    await axe("first-run tour on a phone");
    await noOverflow();
    await page.screenshot({ path: path.join(out, "tour-phone.png") });
    await page.keyboard.press("Escape");
    await card.waitFor({ state: "detached" });
    await page.setViewportSize({ width: 1440, height: 1000 });
    // Help starts it at any time, from its first stop.
    await go("help");
    await page.getByRole("button", { name: "Take the tour", exact: true }).click();
    await expectVisible(card);
    assert.equal(await card.getAttribute("data-tour-step"), "welcome");
    await card.getByRole("button", { name: "Close the tour", exact: true }).click();
    await card.waitFor({ state: "detached" });
    // The tour, and no What's new with it, even where the window's record is behind (a room set
    // up again on an installation that had one): someone new is shown round, not what changed.
    await page.goto("about:blank");
    await page.goto(`${base}/dashboard.html?demo&tour=new&whats-new=2.22.0#/overview`, {
      waitUntil: "networkidle",
    });
    await expectVisible(card);
    await page.waitForTimeout(300);
    const whatsNew = page.getByRole("dialog", { name: "What’s new in PHASE Control", exact: true });
    assert.equal(await whatsNew.count(), 0, "no What's new with the tour");
    await card.getByRole("button", { name: "Close the tour", exact: true }).click();
    await card.waitFor({ state: "detached" });
  });
  await check(
    "activity: every record's type is a coloured pill, in the log and the panel",
    async () => {
      // Flower 1's demo log has all but one kind: water, phase changes and a warning.
      const tones = { water: "water", phase: "phase", warning: "warn", info: "neutral" };
      await inBothThemes("activity", async () => {
        await go("activity", "room:f1_");
        await page.locator(".activity-table [data-event-type]").first().waitFor();
      });
      await go("activity", "room:f1_");
      const types = await page
        .locator(".activity-table [data-event-type]")
        .evaluateAll((pills) => pills.map((pill) => [pill.dataset.eventType, pill.dataset.tone]));
      assert.equal(types.length, await page.locator(".activity-table tbody tr").count());
      assert.deepEqual([...new Set(types.map(([type]) => type))].sort(), [
        "phase",
        "warning",
        "water",
      ]);
      for (const [type, tone] of types) assert.equal(tone, tones[type], type);
      const panel = async () => {
        await page.getByRole("button", { name: "Recent activity", exact: true }).click();
        await expectVisible(page.getByRole("dialog", { name: "Recent activity" }));
      };
      await inBothThemes("recent activity panel", async () => {
        await go("activity", "room:f1_");
        await panel();
      });
      await go("activity", "room:f1_");
      await panel();
      const rows = page.getByRole("dialog", { name: "Recent activity" }).locator(".event-row");
      assert.equal(
        await rows.locator(".event-meta [data-event-type]").count(),
        await rows.count(),
        "every record in the panel names its type in a pill",
      );
      await page.keyboard.press("Escape");
    },
  );
  await check("insights: a zone against its targets, and each zone's probes as pills", async () => {
    await inBothThemes("insights", async () => {
      await go("insights");
      await expectVisible(
        page.getByRole("heading", { name: "Every zone’s probes, now", exact: true }),
      );
    });
    await go("insights");
    // What the zone's readings show: its moisture and its EC now, each against its target.
    const findings = page.locator("[data-findings]");
    const against = async (zone) => {
      await expectVisible(
        findings.getByRole("heading", { name: `What ${zone}’s readings show`, exact: true }),
      );
      const said = await findings.locator("li").allInnerTexts();
      const moisture = /^Moisture now [\d.]+%, (on|[\d.]+ points (below|above)) its .+, [\d.]+%\./;
      const ec = /^Substrate EC now [\d.]+ mS\/cm, (on|[\d.]+ (under|over)) its .+, [\d.]+\./;
      assert.ok(
        said.some((line) => moisture.test(line)),
        `${zone}'s moisture against its target in:\n${said.join("\n")}`,
      );
      assert.ok(
        said.some((line) => ec.test(line)),
        `${zone}'s EC against its target in:\n${said.join("\n")}`,
      );
    };
    await against("Zone 1");
    // The week across the whole width: its eight grow-days (seven and today) in one row, the last at
    // the strip's right edge; four and four on a tablet; three a row on a phone.
    const week = page.locator(".zone-week-days");
    const strip = () =>
      week.evaluate((el) => ({
        columns: getComputedStyle(el).gridTemplateColumns.split(" ").length,
        days: el.children.length,
        gap: Math.round(
          el.getBoundingClientRect().right - el.lastElementChild.getBoundingClientRect().right,
        ),
      }));
    /** The strip once it settles: it evens its rows once it has been measured. */
    const settle = async (columns) => {
      let got = await strip();
      for (let tries = 0; got.columns !== columns && tries < 20; tries++) {
        await page.waitForTimeout(250);
        got = await strip();
      }
      return got;
    };
    assert.deepEqual(await settle(8), { columns: 8, days: 8, gap: 0 });
    for (const [width, height, columns] of [
      [820, 1180, 4],
      [390, 844, 3],
    ]) {
      await page.setViewportSize({ width, height });
      assert.equal((await settle(columns)).columns, columns, `the week's columns ${width}px wide`);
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
    // Entity ids stay in Rooms & hardware.
    assert.equal(await page.locator(".insights-page code").count(), 0);
    const probes = await pillTones(".insights-page .data-table .pill");
    assert.equal(probes.length, 3 * (await chips.count()));
    for (const [text, tone] of probes)
      assert.equal(tone, text === "Current" || text === "Enabled" ? "on" : "off", text);
  });
  await check("cards fill their rows, and wrap into even rows", async () => {
    // Owner, 2026-10-22: the Insights week stopped short of the page's right edge on a desktop, as
    // the dosers, the Schedule's blocks and the stock tanks did, a column or more left empty. Where
    // cards wrap, the rows come out even ("Option B!"): four where three fit go two and two.
    /** Each row of a grid's cards: how many, and how far its last stops short of the right edge. */
    const rows = (selector) => {
      const el = document.querySelector(selector);
      const edge = el.getBoundingClientRect().right - parseFloat(getComputedStyle(el).paddingRight);
      const found = new Map();
      for (const card of el.children) {
        const box = card.getBoundingClientRect();
        const row = found.get(Math.round(box.top)) ?? { cards: 0, short: Infinity };
        row.cards += 1;
        row.short = Math.min(row.short, Math.round(edge - box.right));
        found.set(Math.round(box.top), row);
      }
      return [...found.values()];
    };
    /** The rows once they settle: the week's days load from the history, and a grid evens its rows
     * once it has been drawn and measured. */
    const settled = async (selector, want) => {
      let got = await page.evaluate(rows, selector);
      for (let tries = 0; JSON.stringify(got) !== JSON.stringify(want) && tries < 20; tries++) {
        await page.waitForTimeout(250);
        got = await page.evaluate(rows, selector);
      }
      return got;
    };
    await page.setViewportSize({ width: 1920, height: 1080 });
    for (const [route, grid, cards] of [
      ["insights", ".zone-week-days", 8],
      ["reservoir", ".res-dosers", 4],
      ["grow-plan", ".schedule-blocks", 4],
      ["stock", ".stock-grid", 4],
    ]) {
      await go(route);
      await expectVisible(page.locator(grid).first());
      const full = [{ cards, short: 0 }];
      assert.deepEqual(await settled(grid, full), full, `${route}: ${grid} as one full row`);
    }
    // Beside the rooms list three stock tanks fit a row: the four go two and two, both rows full.
    await page.setViewportSize({ width: 1440, height: 1000 });
    await go("stock");
    await expectVisible(page.locator(".stock-grid"));
    const even = [
      { cards: 2, short: 0 },
      { cards: 2, short: 0 },
    ];
    assert.deepEqual(await settled(".stock-grid", even), even, "four stock tanks: two and two");
  });
  await check(
    "compare runs: each recorded range is a bar on one scale, the previous run grey",
    async () => {
      const table = ".comparison-table tbody";
      await inBothThemes("compare runs", async () => {
        await go("compare");
        await page.locator(`${table} .meter`).first().waitFor();
      });
      await go("compare");
      await page.locator(`${table} .meter`).first().waitFor();
      const cells = await page.locator(`${table} tr`).evaluateAll((rows) =>
        rows.flatMap((row) =>
          [...row.cells].slice(1).map((cell) => {
            const meter = cell.querySelector(".meter");
            return meter
              ? [
                  meter.querySelector(".meter-fill").dataset.tone,
                  meter.getBoundingClientRect().width,
                ]
              : null;
          }),
        ),
      );
      assert.ok(cells.length > 0 && cells.every(Boolean), "every recorded day has its range bars");
      // Current VWC, current EC, previous VWC, previous EC: the previous run's ranges are grey.
      assert.deepEqual(
        [...new Set(cells.map(([tone], i) => `${i % 4 < 2 ? "current" : "previous"} ${tone}`))],
        ["current normal", "previous muted"],
      );
      assert.equal(new Set(cells.map(([, width]) => width)).size, 1, "one scale width for all");
      assert.deepEqual(await pillTones(".comparison-run-list h3 .pill"), [
        ["Ongoing", "on"],
        ["Ended", "neutral"],
      ]);
    },
  );
  await check("setup: every mapping says whether it is mapped; the checks are pills", async () => {
    await inBothThemes("rooms & hardware", async () => {
      await go("setup");
      await expectVisible(page.locator("#room-name"));
    });
    await go("setup");
    await expectVisible(page.locator("#room-name"));
    const mappings = await page.locator(".mapping-picker").evaluateAll((pickers) =>
      pickers.map((picker) => ({
        mapped: !!picker.querySelector(".mapping-id"),
        pill: [
          picker.querySelector(".mapping-head .pill")?.textContent.trim(),
          picker.querySelector(".mapping-head .pill")?.dataset.tone,
        ],
      })),
    );
    assert.ok(mappings.some((m) => m.mapped) && mappings.some((m) => !m.mapped));
    for (const { mapped, pill } of mappings)
      assert.deepEqual(pill, mapped ? ["Mapped", "on"] : ["Not mapped", "neutral"]);
    // Watering is on, and nothing asks for it off until a switch is mapped differently (a name or
    // a sensor saves with watering on: "rooms & hardware: a name saves with watering on").
    assert.deepEqual(await pillTones(".workspace-card .pill:has(.pill-dot)"), [
      ["Mapping acknowledged", "on"],
      ["Room descriptor discovered", "on"],
    ]);
  });
  await check("settings: the vitals notification's predictions can be left out and put back", async () => {
    await go("settings");
    const group = page.getByRole("group", {
      name: "Include room predictions in informational notifications",
    });
    await expectVisible(group);
    const option = (name) => group.getByRole("button", { name, exact: true });
    assert.equal(await option("Included").getAttribute("aria-pressed"), "true");
    await option("Left out").click();
    await page.waitForFunction(() =>
      [...document.querySelectorAll('[aria-pressed="true"]')].some((b) => b.textContent.includes("Left out")),
    );
    await option("Included").click();
    await page.waitForFunction(() =>
      [...document.querySelectorAll('[aria-pressed="true"]')].some((b) => b.textContent.includes("Included")),
    );
    await axe("settings notifications");
  });
  await check("settings: the vitals notification can be turned off, and its predictions with it", async () => {
    // A room whose readings are on a Home Assistant dashboard in cards needs no vitals every half hour.
    // Alerts are sent apart from it, so the page says they still come.
    await go("settings");
    const vitals = page.getByRole("group", { name: "Vitals notification", exact: true });
    const predictions = page.getByRole("group", {
      name: "Include room predictions in informational notifications",
    });
    await expectVisible(vitals);
    await expectVisible(page.getByText("Alerts still come when something needs you."));
    const option = (group, name) => group.getByRole("button", { name, exact: true });
    const chosen = (name) =>
      page.waitForFunction(
        (label) => [...document.querySelectorAll('[aria-pressed="true"]')].some((b) => b.textContent.trim() === label),
        name,
      );
    const offFor = page.getByText(/They go only in the vitals notification, which is off for /);
    assert.equal(await option(vitals, "On").getAttribute("aria-pressed"), "true");
    assert.equal(await offFor.count(), 0);
    await option(vitals, "Off").click();
    await chosen("Off");
    // The predictions keep their choice, for when the vitals are on again.
    await expectVisible(offFor);
    assert.equal(await option(predictions, "Included").getAttribute("aria-pressed"), "true");
    await axe("settings vitals off");
    await option(vitals, "On").click();
    await chosen("On");
    assert.equal(await offFor.count(), 0);
  });
  await check("settings: a card for Home Assistant, in its look, for the rooms picked, copied", async () => {
    // Cards like PISTIL's, in PHASE Control's colours, set up in Settings → Cards and pasted
    // straight into a Home Assistant dashboard.
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: base });
    await go("cards");
    const code = page.getByRole("region", { name: "The card, to paste into Home Assistant" });
    await expectVisible(code);
    const card = (name) =>
      page.getByRole("group", { name: "Card", exact: true }).getByRole("button", { name, exact: true });
    const look = (name) =>
      page.getByRole("group", { name: "Its look", exact: true }).getByRole("button", { name, exact: true });
    // The demo is light: until one is picked, the PHASE look for a light dashboard.
    assert.equal(await look("PHASE Control, light").getAttribute("aria-pressed"), "true");
    assert.match(await code.textContent(), /^type: markdown\ncontent: \|-\n/);
    assert.match(await code.textContent(), /next_event/);
    await look("Home Assistant's own").click();
    assert.match(await code.textContent(), /^type: markdown\ntitle: Next up\n/);
    // A reservoir's refill needs its level: Flower 1 has no reservoir, Flower 2 refills itself.
    await card("Reservoir refills").click();
    const room = (name) => page.locator(".card-room").filter({ hasText: name });
    assert.equal(await room("Flower 1").getByRole("checkbox").isDisabled(), true);
    await expectVisible(room("Flower 1").getByText("No reservoir level set up"));
    await expectVisible(room("Flower 2").getByText("Refills itself"));
    assert.match(await code.textContent(), /refill_needed_by/);
    assert.doesNotMatch(await code.textContent(), /"Flower 1"/);
    await card("Needs you").click();
    await room("Flower 2").getByRole("checkbox").uncheck();
    assert.doesNotMatch(await code.textContent(), /"Flower 2"/);
    assert.match(await code.textContent(), /"Flower 1"/);
    await page.getByRole("button", { name: "Copy", exact: true }).click();
    await expectVisible(page.getByRole("status").filter({ hasText: "Copied. Paste it into a Manual card." }));
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), await code.textContent());
    await room("Flower 1").getByRole("checkbox").uncheck();
    await expectVisible(page.getByText("Pick a room for the card."));
    await axe("settings cards");
  });
  await check("settings: a room's reservoir refills one at a time, or alongside other rooms", async () => {
    // Owner, 3 Nov 2026: two grows filled from the one water supply at once, and both batches came
    // out too strong. Flower 2 can refill; Flower 1, with no reservoir, has nothing to choose.
    await go("settings");
    const group = page.getByRole("group", { name: "Refill Flower 2’s reservoir" });
    await expectVisible(group);
    const option = (name) => group.getByRole("button", { name, exact: true });
    assert.equal(await option("One at a time").getAttribute("aria-pressed"), "true");
    await option("Alongside other rooms").click();
    await page.waitForFunction(() =>
      [...document.querySelectorAll('[aria-pressed="true"]')].some((b) =>
        b.textContent.includes("Alongside other rooms"),
      ),
    );
    await option("One at a time").click();
    await page.waitForFunction(() =>
      [...document.querySelectorAll('[aria-pressed="true"]')].some((b) =>
        b.textContent.includes("One at a time"),
      ),
    );
    await axe("settings refills");
  });
  await check("settings: the rooms are listed in the order chosen there, everywhere", async () => {
    // Owner, 2026-10-22: a room set up after another was listed second with no way to move it.
    await go("settings");
    await expectVisible(page.getByRole("list", { name: "Room order" }));
    const names = (where) => page.locator(where).allInnerTexts();
    assert.deepEqual(await names(".room-order-name"), ["Flower 2", "Flower 1"]);
    assert.equal(await page.getByRole("button", { name: "Move Flower 2 up" }).isDisabled(), true);
    await page.getByRole("button", { name: "Move Flower 1 up", exact: true }).click();
    await page.waitForFunction(
      () => document.querySelector(".room-order-name")?.textContent === "Flower 1",
    );
    // The rooms column, and the room the dashboard opens on, follow it.
    assert.deepEqual(await names(".rooms-column .room-card strong"), ["Flower 1", "Flower 2"]);
    assert.equal(
      await page.locator("#default-room option").first().innerText(),
      "The first room, Flower 1",
    );
    await axe("settings room order");
    // The next check starts from a fresh demo, its rooms in no chosen order.
    await page.goto("about:blank");
    await go("settings");
  });
  await check("settings: phone notifications, once for every room, with a phone, what goes to it and a test", async () => {
    // Every alert went to the one phone in the controller app's options, most of them every 30
    // minutes while their cause lasted. The phones and what reaches them are chosen here, once for
    // every room.
    await page.goto("about:blank");
    await go("settings");
    const section = page.getByRole("region", { name: "Phone notifications", exact: true });
    await expectVisible(section);
    const phones = section.getByRole("group", { name: "Phones", exact: true });
    const phone = (name, pressed) => phones.getByRole("button", { name: new RegExp(`^${name}`), pressed });
    // None is chosen yet, so the page names the phone in the controller app's options.
    await expectVisible(
      section.getByText(
        "None chosen, so notifications go to Pixel 8, the Notification service in the controller app's options.",
      ),
    );
    await expectVisible(phone("Pixel 8", false).getByText("Android", { exact: true }));
    await expectVisible(phone("iPhone 15", false).getByText("iPhone", { exact: true }));
    await phone("iPhone 15", false).click();
    await expectVisible(phone("iPhone 15", true));
    await expectVisible(section.getByText(/^Notifications go to the phone chosen here\./));
    // Everything, as before, until another level is chosen.
    const level = section.getByRole("group", { name: "What goes to the phones", exact: true });
    const choice = (name, pressed) => level.getByRole("button", { name, exact: true, pressed });
    await expectVisible(choice("Everything", true));
    await choice("Urgent only", false).click();
    await expectVisible(choice("Urgent only", true));
    // Urgent ones ring through silent mode once that is on.
    const ring = (checked) =>
      section.getByRole("switch", { name: "Ring through silent mode", exact: true, checked });
    await ring(false).click();
    await expectVisible(ring(true));
    // The room's vitals switch says where the phone's copy is set.
    await expectVisible(
      page.getByText(/A phone gets it only with Send the vitals summary to the phone on, under Phone notifications\./),
    );
    // The same for every room. Flower 1 shows what was chosen in Flower 2.
    await chooseRoom("Flower 1");
    await expectVisible(choice("Urgent only", true));
    await expectVisible(phone("iPhone 15", true));
    await expectVisible(ring(true));
    // A test goes to the phone chosen, whatever the level, and says so.
    await section.getByRole("button", { name: "Send a test", exact: true }).click();
    await expectVisible(section.getByRole("status").filter({ hasText: "Sent to iPhone 15." }));
    await axe("settings phone notifications");
    // The next check starts from a fresh demo, with no phone chosen.
    await page.goto("about:blank");
    await go("settings");
  });
  await check(
    "state pills: the connection in Settings, the room and its watering on the Overview",
    async () => {
      await inBothThemes("settings", async () => {
        await go("settings");
        await expectVisible(page.locator(".settings-section [data-connection]"));
      });
      await go("settings");
      assert.deepEqual(await pillTones(".settings-section .pill"), [["Demo mode", "warn"]]);
      // The room on and its watering on: one state, how it runs, Steering, in its colour.
      await go("overview");
      const modes = await page
        .locator(".room-header .mode-pill")
        .evaluateAll((pills) => pills.map((pill) => [pill.textContent.trim(), pill.dataset.mode]));
      assert.deepEqual(modes, [["Steering", "steering"]]);
    },
  );
  await check("overview: two screens at most, the day and the tank beside a list", async () => {
    // 1440×800 ≈ the browser window of a 1440×900 laptop; the Overview was 3.2 screens tall.
    await page.setViewportSize({ width: 1440, height: 800 });
    await go("overview");
    await expectPage("Flower 2");
    // Measured with each zone's day drawn on its card, as it stays once the readings are in.
    await page.waitForFunction(
      () =>
        document.querySelectorAll("[data-zone-card] .zone-mini-chart").length ===
        document.querySelectorAll("[data-zone-card]").length,
    );
    const measure = () =>
      page.evaluate(() => {
        const box = (selector) => document.querySelector(selector).getBoundingClientRect();
        // A live Overview has no demo banner: the room it takes here is not counted.
        const banner = document.querySelector(".demo-banner");
        const demo = banner
          ? banner.nextElementSibling.getBoundingClientRect().top -
            banner.getBoundingClientRect().top
          : 0;
        const cards = [...document.querySelectorAll("[data-zone-card]")];
        return {
          height: document.documentElement.scrollHeight - demo,
          window: innerHeight,
          today: box("[data-today]"),
          coming: box("[data-coming-up]"),
          tank: box("[data-tank-status]"),
          earlier: box("[data-earlier-today]"),
          cards: cards.map((card) => Math.round(card.getBoundingClientRect().top)),
          sticking: cards.filter((card) => card.scrollWidth > card.clientWidth + 1).length,
          subtitles: document.querySelectorAll("#main-content .panel-heading p").length,
        };
      });
    let layout = await measure();
    assert.ok(
      layout.height <= 2 * layout.window,
      `Overview is ${layout.height}px tall without the demo banner, in a ${layout.window}px window`,
    );
    assert.equal(layout.today.top, layout.coming.top, "the day's clock beside what comes next");
    assert.equal(layout.tank.top, layout.earlier.top, "the tank beside the day's events");
    assert.equal(new Set(layout.cards).size, 1, "the zones side by side");
    // The zones across the page: one card the whole width, two halves, three thirds, and more in
    // rows of three beneath (data-columns is the zones, up to 3); fewer a row where three cards of
    // about 300 px don't fit, and one on a phone.
    const grid = page.locator(".zone-cards");
    const columns = () =>
      grid.evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(" ").length);
    const room = () => grid.evaluate((el) => el.parentElement.getBoundingClientRect().width);
    assert.equal(await grid.getAttribute("data-columns"), "3");
    assert.ok((await room()) >= 940, "three zones fit a row on a laptop beside the rooms");
    assert.equal(await columns(), 3, "three zones, three a row");
    // A card the whole width has the room for its day's own numbers; half the width does not.
    const wide = page.locator("[data-zone-card]").first().locator("[data-wide]");
    for (const zones of [1, 2]) {
      await grid.evaluate((el, value) => (el.dataset.columns = value), String(zones));
      assert.equal(await columns(), zones, `${zones} zone(s) across the whole width`);
      assert.equal(
        await wide.first().isVisible(),
        zones === 1,
        `${zones} zone(s) across: the day's own numbers ${zones === 1 ? "shown" : "left out"}`,
      );
    }
    assert.deepEqual(
      await wide.evaluateAll((all) =>
        all.map((stat) => stat.querySelector("small").textContent.split(" · ")[0]),
      ),
      ["Peak today", "Dryback from it", "Last shot"],
    );
    await grid.evaluate((el) => (el.dataset.columns = "3"));
    assert.equal(layout.sticking, 0, "a zone card's contents stick out of it");
    assert.equal(layout.subtitles, 0, "a panel on the Overview repeats its title in a subtitle");
    await page.screenshot({
      path: path.join(out, "dashboard-overview-laptop.png"),
      fullPage: true,
    });
    // A narrow desktop keeps the pairs side by side without sideways page scroll; a phone stacks
    // them.
    await page.setViewportSize({ width: 1100, height: 800 });
    await noOverflow();
    layout = await measure();
    assert.equal(layout.today.top, layout.coming.top, "at 1100 px the day beside what comes next");
    assert.equal(layout.tank.top, layout.earlier.top, "at 1100 px the tank beside the events");
    assert.equal(
      await columns(),
      (await room()) >= 940 ? 3 : 2,
      "at 1100 px, three zones a row only where they fit",
    );
    await page.setViewportSize({ width: 900, height: 800 });
    assert.equal(await columns(), 2, "a tablet: two zones a row");
    await page.setViewportSize({ width: 390, height: 844 });
    await noOverflow();
    layout = await measure();
    assert.ok(layout.coming.top >= layout.today.bottom, "on a phone, the day's next under it");
    assert.ok(layout.earlier.top >= layout.tank.bottom, "on a phone, the events under the tank");
    assert.equal(await columns(), 1, "on a phone, one zone a row");
    await page.setViewportSize({ width: 1440, height: 1000 });
  });
  await check("help: every error code is listed, searchable and linkable", async () => {
    const catalog = JSON.parse(await readFile(path.join(root, "docs/error-codes.json"), "utf8"));
    await go("help");
    await expectVisible(page.getByRole("heading", { name: "Error codes", exact: true }));
    const codes = page.locator("details.error-code");
    assert.deepEqual(
      await codes.evaluateAll((all) => all.map((d) => d.id)),
      catalog.codes.map((entry) => entry.code.toLowerCase()),
      "Help must list exactly the codes in docs/error-codes.json",
    );
    // The codes that reach a phone set to Urgent only are marked Urgent, as the catalogue says.
    await expectVisible(page.getByText(/^The codes marked Urgent are the ones that reach a phone/));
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
    await search.fill("zebra crossing");  // words no code uses (every word must be found)
    await expectVisible(page.getByText(/No code matches/));
    await page.goto(`${base}/dashboard.html?demo&room=room:#/help?code=CS-605`, {
      waitUntil: "networkidle",
    });
    await expectVisible(page.locator("details#cs-605[open]"));
    assert.equal(await search.inputValue(), "CS-605");
    await search.fill("");
    await codes.evaluateAll((all) => all.forEach((d) => (d.open = true)));
    await noOverflow();
    await axe("help error codes, all open");
    // Dark: only the new section. Toggling the class alone is not the app's full dark theme, so
    // the rest of the page is not judged on it here.
    await page.evaluate(() => document.documentElement.classList.add("dark"));
    await settled(page);
    const dark = await new AxeBuilder({ page })
      .include(".error-codes")
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    accessibility.push({
      page: "help error codes, all open, dark",
      violations: dark.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) })),
    });
    assert.deepEqual(
      dark.violations.map((v) => v.id),
      [],
      "Error codes must be readable on a dark theme",
    );
    await page.screenshot({
      path: path.join(out, "dashboard-help-error-codes.png"),
      fullPage: true,
    });
    await page.evaluate(() => document.documentElement.classList.remove("dark"));
  });
  /** Irrigation strategy's Today or its Schedule, by its tab and its page. */
  const strategyShows = async (tab) => {
    await expectPage("Irrigation strategy", tab);
    await expectVisible(page.locator(tab === "Today" ? ".strategy-page" : ".schedule-page"));
  };
  await check(
    "one Irrigation strategy entry exposes Today and Schedule with working history",
    async () => {
      await go("overview");
      // The rail names it short: Strategy.
      const primary = page.getByRole("navigation", { name: "Sections" });
      const plan = primary.getByRole("button", { name: "Strategy", exact: true });
      assert.equal(await plan.count(), 1);
      // No entries of its own for its views, or under the old names.
      const others = ["Irrigation strategy", "Manual setpoints", "Grow plan", "Today", "Schedule"];
      for (const gone of others)
        assert.equal(
          await primary.getByRole("button", { name: gone, exact: true }).count(),
          0,
          `no ${gone} entry`,
        );
      await plan.click();
      await strategyShows("Today");
      const views = page.getByRole("navigation", { name: "Irrigation strategy views" });
      const today = views.getByRole("button", { name: "Today", exact: true });
      const schedule = views.getByRole("button", { name: "Schedule", exact: true });
      assert.equal(await today.getAttribute("aria-current"), "page");
      assert.equal(await schedule.getAttribute("aria-current"), null);
      await schedule.click();
      await strategyShows("Schedule");
      assert.equal(new URL(page.url()).hash, "#/grow-plan");
      assert.equal(await plan.getAttribute("aria-current"), "page");
      assert.equal(await schedule.getAttribute("aria-current"), "page");
      assert.equal(await today.getAttribute("aria-current"), null);
      await page.goBack();
      await strategyShows("Today");
      await page.goForward();
      await strategyShows("Schedule");
      await today.click();
      await strategyShows("Today");
    },
  );
  await check("Schedule and Today say which of them is in charge", async () => {
    await go("strategy");
    await strategyShows("Today");
    // No schedule armed: Today runs the room, and says so.
    const banner = page.locator(".strategy-page .targets-banner");
    assert.equal(await banner.getAttribute("data-source"), "today");
    await expectVisible(
      banner.getByText("Flower 2 · Today’s targets are in charge", { exact: true }),
    );
    await expectVisible(
      banner.getByText(
        "No schedule is armed. The room runs on the targets set here, every grow-day, until you change them.",
      ),
    );
    // Schedule: four steps with the current one marked; arming it moves the step and tells Today.
    await openView("Irrigation strategy", "Schedule");
    const current = page.locator('.schedule-steps [aria-current="step"] strong');
    assert.equal(await page.locator(".schedule-steps li").count(), 4);
    assert.equal(await current.innerText(), "Not armed");
    await page.getByRole("button", { name: "Arm strategy", exact: true }).click();
    await page.getByRole("button", { name: "Arm for next lights-on", exact: true }).click();
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    await expectVisible(page.locator(".plan-state").getByText("Armed", { exact: true }));
    assert.equal(await current.innerText(), "Armed");
    await axe("Schedule, how it works with Today");
    await openView("Irrigation strategy", "Today");
    await expectVisible(
      page
        .locator('.strategy-page .targets-banner[data-schedule-status="armed"]')
        .getByText(/^A schedule is armed\./),
    );
    // Today's targets still run until then, and Today leads to the schedule.
    assert.equal(await banner.getAttribute("data-source"), "today");
    await expectVisible(banner.getByRole("link", { name: "Open schedule", exact: true }));
    await axe("Today with a schedule armed");
    await page.setViewportSize({ width: 390, height: 844 });
    await noOverflow();
    await page.setViewportSize({ width: 1440, height: 1000 });
    // Leave the demo as it was.
    await openView("Irrigation strategy", "Schedule");
    await page.getByRole("button", { name: "Disarm strategy", exact: true }).click();
    await page.getByRole("button", { name: "Confirm disarm", exact: true }).click();
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    assert.equal(await current.innerText(), "Not armed");
  });
  await check("Today's targets go to a file and come back as a draft", async () => {
    await go("strategy");
    await strategyShows("Today");
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: "Export targets", exact: true }).click(),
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
    await page.getByLabel("Import targets").setInputFiles({
      name: "targets.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(file)),
    });
    const loaded = page.locator(".targets-loaded");
    await expectVisible(loaded.getByText(/^Loaded 1 change from /));
    await expectVisible(loaded.getByText(/^Left as this room has them: Lights on\.$/));
    // Zone 1's supervisor sets its peak target, so the file's is left to it.
    assert.equal(
      await loaded.locator("[data-auto-left]").innerText(),
      "Left to Auto setpoints, which sets them in this room: Zone 1 · Peak VWC target.",
    );
    // One change in the draft: the bar counts it and names it.
    const bar = page.getByRole("region", { name: "Unsaved changes" });
    await expectVisible(bar);
    assert.equal(await bar.locator(".draft-count").innerText(), "1");
    await expectVisible(bar.getByText("Zone 1 · First P1 shot", { exact: true }));
    // A draft waits to be reviewed or discarded before another file goes in.
    assert.equal(await page.getByRole("button", { name: "Import", exact: true }).isDisabled(), true);
    await bar.getByRole("button", { name: "Review and apply", exact: true }).click();
    await expectVisible(page.getByRole("dialog").getByText(/First P1 shot/));
    await page.getByRole("button", { name: "Back to editing", exact: true }).click();
    await axe("Today, a targets file loaded into the draft");
    await bar.getByRole("button", { name: "Discard", exact: true }).click();
    await page.getByLabel("Import targets").setInputFiles({
      name: "not-targets.json",
      mimeType: "application/json",
      buffer: Buffer.from("{}"),
    });
    await expectVisible(page.getByText("That file isn’t a PHASE Control targets file."));
    assert.equal(await bar.count(), 0, "a file that isn't one loads nothing");
    await page.setViewportSize({ width: 390, height: 844 });
    await noOverflow();
    await page.setViewportSize({ width: 1440, height: 1000 });
  });
  await check("keyboard skip retains page and browser history works", async () => {
    await go("water");
    await page.getByRole("link", { name: "Skip to content" }).focus();
    await page.keyboard.press("Enter");
    await expectPage("Insights", "Water");
    assert.equal(await page.evaluate(() => document.activeElement?.id), "main-content");
    assert.match(page.url(), /#\/water$/);
    await page
      .getByRole("navigation", { name: "Sections" })
      .getByRole("button", { name: "Settings", exact: true })
      .click();
    await expectPage("Settings", "General");
    await page.goBack();
    await expectPage("Insights", "Water");
    await page.goForward();
    await expectPage("Settings", "General");
  });
  await check("overview: a zone's name opens its details", async () => {
    await go("overview");
    await openZone("Zone 1");
    await axe("zone drawer");
    await page.screenshot({
      path: path.join(out, "dashboard-zone-detail.png"),
    });
    await page.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).click();
  });
  await check("overview: a zone is moved to a phase by hand, through the review", async () => {
    await go("overview");
    await openZone("Zone 1");
    const sheet = page.getByRole("dialog").filter({ hasText: "zone details" });
    const picker = sheet.getByRole("group", { name: "Move Zone 1 to" });
    await expectVisible(picker);
    const move = async (from, to) => {
      assert.equal(await picker.getByRole("button", { name: from, exact: true }).isDisabled(), true);
      await picker.getByRole("button", { name: to, exact: true }).click();
      const review = page.getByRole("dialog", { name: `Move Zone 1 to ${to.slice(0, 2)}?` });
      await expectVisible(review);
      await review.getByRole("button", { name: /^Apply 1 change/ }).click();
      await review.waitFor({ state: "hidden" });
      await expectVisible(sheet.locator(`.pill[data-phase="${to.slice(0, 2)}"]`));
    };
    await move("P1 · Ramp-up", "P2 · Maintenance");
    await axe("zone phase picker");
    await move("P2 · Maintenance", "P1 · Ramp-up"); // the demo as the other checks expect it
    await sheet.getByRole("button", { name: "Close", exact: true }).click();
  });
  await check("overview: one switch flips every zone, through the review", async () => {
    // Flower 1's zone 3 is paused for inspection: the switch is on while any zone is on, as the
    // entities card's header toggle is, and switching it on again switches zone 3 on too.
    await go("overview", "room:f1_");
    const all = page.getByRole("switch", { name: "Every zone in Flower 1", exact: true });
    const count = page.locator(".zones-head [data-all-zones] .all-zones-count");
    const flip = async (title, rows, after) => {
      await all.click();
      const review = page.getByRole("dialog", { name: title, exact: true });
      await expectVisible(review);
      assert.deepEqual(
        await review.locator(".review-row strong").allInnerTexts(),
        rows.map((zone) => `Zone ${zone} scheduling`),
      );
      await axe(`every zone: ${title}`);
      await review.getByRole("button", { name: `Apply ${rows.length} changes` }).click();
      await review.waitFor({ state: "hidden" });
      assert.equal(await count.innerText(), after);
    };
    assert.equal(await all.getAttribute("aria-checked"), "true");
    assert.equal(await count.innerText(), "2 of 3 zones on");
    await flip("Pause every zone", [1, 2], "0 of 3 zones on");
    assert.equal(await all.getAttribute("aria-checked"), "false");
    await flip("Switch every zone on", [1, 2, 3], "3 of 3 zones on");
    assert.equal(await all.getAttribute("aria-checked"), "true");
    // At a phone's width too.
    await page.setViewportSize({ width: 390, height: 844 });
    await go("overview");
    await expectVisible(page.getByRole("switch", { name: "Every zone in Flower 2", exact: true }));
    await noOverflow();
    await page.setViewportSize({ width: 1440, height: 1000 });
  });
  await check("water: Water use totals every zone and charts its grow weeks", async () => {
    await go("water");
    const panel = page.locator(".wu-panel");
    await expectVisible(panel.getByRole("heading", { name: "Water use", exact: true }));
    const rows = panel.locator(".wu-table tbody tr");
    await expectVisible(rows.first());
    assert.equal(await rows.count(), 3, "one row per demo zone");
    for (let index = 0; index < 3; index++) {
      const [zone, today, week, since, estimate] = await rows
        .nth(index)
        .locator("td")
        .allInnerTexts();
      assert.match(zone, new RegExp(`Zone ${index + 1}`));
      // Litres, and the grow-days each number covers.
      assert.match(today, /[\d.]+ L\n.+ from 10:00/, `Zone ${index + 1} today: ${today}`);
      assert.match(week, /[\d,.]+ L\nWeek \d+ · /, `Zone ${index + 1} this week: ${week}`);
      assert.match(
        since,
        /[\d,.]+ L\n.+ · grow-day \d+/,
        `Zone ${index + 1} since start: ${since}`,
      );
      assert.match(estimate, /≈ [\d,]+ L\n.*last 7 days’ average.*\n84-day strategy/);
    }
    // Today is the live counter, shared across the zone's plants; the demo's saved draft plan
    // dates the grow and says so.
    assert.match(
      (await rows.first().locator("td").allInnerTexts())[1],
      /^5\.3 L\n[^\n]+\n147 mL per plant, 36 plants$/,
    );
    await expectVisible(panel.getByText(/^Grow start: .+ saved strategy \(a draft, not armed\)/));
    const chart = panel.getByRole("img", {
      name: /^Litres per grow week for Zone 1, Zone 2, Zone 3/,
    });
    await expectVisible(chart);
    const bars = chart.locator(".recharts-bar-rectangle");
    await bars.first().waitFor();
    const count = await bars.count();
    assert.ok(count >= 6 && count % 3 === 0, `one bar per zone and grow week, got ${count}`);
    await panel.screenshot({ path: img("water-use.png") });
    // The definition of "This week" is reachable from the keyboard.
    await panel.getByRole("button", { name: "How this week is counted" }).focus();
    await expectVisible(panel.getByRole("tooltip", { name: /grow week/ }));
    await axe("water use");
    await page.screenshot({ path: path.join(out, "dashboard-water-use.png"), fullPage: true });
    await page.evaluate(() => document.documentElement.classList.add("dark"));
    await settled(page);
    const dark = await new AxeBuilder({ page })
      .include(".wu-panel")
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    accessibility.push({
      page: "water use, dark",
      violations: dark.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) })),
    });
    assert.deepEqual(
      dark.violations.map((v) => v.id),
      [],
      "Water use must be readable on a dark theme",
    );
    await page.evaluate(() => document.documentElement.classList.remove("dark"));
  });
  await check("strategy draft survives refresh, validates, reviews and applies", async () => {
    await go("strategy");
    await openCard("P1 · Ramp-up");
    // The first P1 shot, which Auto setpoints leaves alone (it sets zone 1's peak target).
    const field = page.locator('input[id="setting-number.crop_steering_zone_1_p1_initial_shot_size"]');
    const original = Number(await field.inputValue());
    await field.fill("999");
    await expectVisible(page.locator('[id="hint-number.crop_steering_zone_1_p1_initial_shot_size"]'));
    // The draft bar's review waits for a valid value.
    const review = page
      .getByRole("region", { name: "Unsaved changes" })
      .getByRole("button", { name: "Review and apply", exact: true });
    assert.equal(await review.isDisabled(), true);
    await field.fill(String(original + 1));
    await page.getByRole("button", { name: "Refresh controller data" }).click();
    assert.equal(await field.inputValue(), String(original + 1));
    await review.click();
    await expectVisible(page.getByRole("dialog").getByText(/Flower 2 only/));
    await axe("strategy review");
    await page.screenshot({ path: path.join(out, "dashboard-review.png") });
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Apply 1 change", exact: true })
      .click();
    await expectVisible(page.getByText("Changes applied and verified by controller readback."));
    assert.equal(await field.inputValue(), String(original + 1));
    await field.fill(String(original + 2));
    await chooseRoom("Flower 1");
    await expectVisible(
      page.getByRole("heading", {
        name: "Discard unsaved workspace changes?",
      }),
    );
    await page.getByRole("button", { name: "Keep editing" }).click();
    assert.equal(await field.inputValue(), String(original + 2));
    assert.equal(await selectedRoom(), "Flower 2");
    await chooseRoom("Flower 1");
    await page.getByRole("button", { name: "Discard and continue" }).click();
    assert.equal(await selectedRoom(), "Flower 1");
    await expectVisible(
      page.locator('input[id="setting-number.crop_steering_f1_zone_1_p1_target_vwc"]'),
    );
  });
  await check("activity filters and CSV export", async () => {
    await go("activity");
    await page.getByRole("textbox", { name: "Search activity" }).fill("no-such-event");
    await expectVisible(page.getByRole("heading", { name: "No activity matches this view" }));
    await page.getByRole("button", { name: "Clear filters" }).click();
    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export CSV" }).click();
    const download = await downloadPromise;
    assert.match(download.suggestedFilename(), /flower-2-activity-.+\.csv/);
    await download.saveAs(path.join(out, "activity-export.csv"));
    const csv = await readFile(path.join(out, "activity-export.csv"), "utf8");
    assert.match(csv, /Timestamp.*Room.*Zone.*Type.*Message/);
  });
  await check("dark theme persists and remains accessible", async () => {
    await go("settings");
    await page.getByRole("button", { name: "Dark", exact: true }).click();
    assert.equal(await page.locator("html").evaluate((el) => el.classList.contains("dark")), true);
    await page.reload({ waitUntil: "networkidle" });
    assert.equal(await page.locator("html").evaluate((el) => el.classList.contains("dark")), true);
    await axe("dark settings");
    await page.screenshot({
      path: path.join(out, "dashboard-dark.png"),
      fullPage: true,
    });
    await page.getByRole("button", { name: "Light", exact: true }).click();
  });
  await check("mobile navigation and every primary page fit 390px", async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await go("overview");
    // A phone has tabs at the foot of the screen instead of the rail: the four sections, and More
    // for the rest.
    const tabs = page.locator("nav.phone-tabs");
    await expectVisible(tabs);
    assert.equal(await page.locator("nav.app-rail").isVisible(), false, "no rail on a phone");
    assert.deepEqual(await tabs.getByRole("button").allInnerTexts(), [
      "Overview",
      "Strategy",
      "Insights",
      "Feed",
      "More",
    ]);
    for (const gone of ["Irrigation strategy", "Manual setpoints", "Grow plan"])
      assert.equal(await tabs.getByRole("button", { name: gone, exact: true }).count(), 0, gone);
    await axe("mobile navigation");
    // More: Settings, Rooms & hardware, Help and the tour, the recent records and the live status.
    await tabs.getByRole("button", { name: "More", exact: true }).click();
    await expectPage("More");
    const tab = (name) => tabs.getByRole("button", { name, exact: true });
    assert.equal(await tab("More").getAttribute("aria-current"), "page");
    const more = page.locator(".more-page");
    const row = (name) => more.locator(".more-row", { has: page.getByText(name, { exact: true }) });
    for (const entry of ["Settings", "Rooms & hardware", "Help", "Take the tour"])
      await expectVisible(row(entry));
    await expectVisible(more.getByRole("heading", { name: "Recent activity" }));
    await expectVisible(more.locator(".live-status"));
    await noOverflow();
    await axe("mobile more");
    await page.screenshot({ path: path.join(out, "mobile-more.png"), fullPage: true });
    await row("Rooms & hardware").click();
    await expectPage("Settings", "Rooms & hardware");
    await tab("Strategy").click();
    await expectPage("Irrigation strategy", "Today");
    assert.equal(await tab("Strategy").getAttribute("aria-current"), "page");
    const views = page.getByRole("navigation", { name: "Irrigation strategy views" });
    await views.getByRole("button", { name: "Schedule", exact: true }).click();
    await expectPage("Irrigation strategy", "Schedule");
    await noOverflow();
    await views.getByRole("button", { name: "Today", exact: true }).click();
    await expectPage("Irrigation strategy", "Today");
    for (const [route, title, tab] of routes) {
      await go(route);
      await expectPage(title, tab);
      if (["strategy", "grow-plan"].includes(route)) await planViewsShareRow();
      await noOverflow();
      await page.screenshot({
        path: path.join(out, `mobile-${route}.png`),
        fullPage: true,
      });
    }
    await axe("mobile help");
  });
  assert.deepEqual(forbidden, [], "Demo attempted live API or external CDN requests");
  assert.deepEqual(pageErrors, [], "Browser JavaScript exceptions");
  console.log(`PASS ${checks.length} workflow groups; no runtime CDN/API calls in demo.`);
} catch (error) {
  await page.screenshot({ path: path.join(out, "failure.png"), fullPage: true }).catch(() => {});
  await writeFile(path.join(out, "failure.txt"), String(error.stack));
  console.error(error);
  process.exitCode = 1;
} finally {
  await writeFile(
    path.join(out, "verification.json"),
    JSON.stringify({ checks, pageErrors, forbidden, accessibility, planViewLayouts }, null, 2),
  );
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}
