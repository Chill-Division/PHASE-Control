/** Compiled visual editing, delivery and comparison contracts; isolated demo only. */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import AxeBuilder from "@axe-core/playwright";
import { settled } from "./settled.mjs";
import { fitsWidth } from "./fits-width.mjs";
import { chooseRoom, confirm, runRoom, saveBand } from "./shell.mjs";
const out = fileURLToPath(new URL("../../output/playwright/", import.meta.url));
await mkdir(out, { recursive: true });
const html = await readFile(
  new URL("../../addons/f2_control/www/public/dashboard.html", import.meta.url),
);
const server = createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/html", "Cache-Control": "no-store" });
  res.end(html);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({
  headless: true,
  ...(process.platform === "win32" ? { channel: "chrome" } : {}),
});
const context = await browser.newContext({
  viewport: { width: 1600, height: 1100 },
  acceptDownloads: true,
  colorScheme: "dark",
  ...(process.env.VERIFY_TZ ? { timezoneId: process.env.VERIFY_TZ } : {}),
});
// Follows the device's colour scheme, as the dashboard did by default before it defaulted to light.
const followDevice = () => {
  // The blank page between checks (fresh) has no storage.
  if (location.protocol === "about:") return;
  if (!localStorage.getItem("irrigation-theme")) localStorage.setItem("irrigation-theme", "auto");
};
await context.addInitScript(followDevice);
const forbidden = [],
  errors = [],
  checks = [],
  accessibility = [];
const isolate = (route) => {
  const u = new URL(route.request().url());
  if (u.origin !== origin || u.pathname.startsWith("/api/")) {
    forbidden.push(u.origin + u.pathname);
    return route.abort();
  }
  return route.continue();
};
await context.route("**/*", isolate);
const page = await context.newPage();
// The demo's readings depend on the hour. VERIFY_TZ=UTC VERIFY_AT=2026-09-20T11:41:00Z replays any
// wall clock (CI runs in UTC, at whatever hour the push happened) without changing how timers run.
if (process.env.VERIFY_AT) await page.clock.setFixedTime(new Date(process.env.VERIFY_AT));
page.setDefaultTimeout(10000);
page.on("pageerror", (e) => errors.push(e.message));
page.on("dialog", (d) => d.accept());
async function fresh(route, room = "") {
  // Through a blank page, so a draft a failed check left behind cannot hold the route: within the
  // same document the dashboard keeps the page with a draft and asks before leaving it. `room` is a
  // demo room's prefix: "" is Flower 2, whose zones Auto setpoints runs, "f1_" Flower 1, without it.
  await page.goto("about:blank");
  await page.goto(`${origin}/dashboard.html?demo=1&room=room:${room}#/${route}`, {
    waitUntil: "networkidle",
  });
  await page.reload({ waitUntil: "networkidle" });
}
async function check(name, fn) {
  try {
    await fn();
    checks.push({ name, status: "pass" });
    console.log("PASS " + name);
  } catch (e) {
    checks.push({ name, status: "fail", error: e.stack });
    console.error("FAIL " + name + ": " + e.message);
    await page.screenshot({
      path: out + "visual-failure-" + checks.length + ".png",
      fullPage: true,
    });
  }
}
async function axe(name) {
  await settled(page);
  const result = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  accessibility.push({ name, violations: result.violations });
  assert.deepEqual(
    result.violations.map((v) => v.id),
    [],
    name + " accessibility",
  );
}
async function noOverflow() {
  await fitsWidth(page, "Document overflow");
}
const field = (suffix, room = "") =>
  page.locator(`[id="setting-number.crop_steering_${room}zone_1_${suffix}"]`);
const line = (name) => page.locator(`[data-planning-line="${name}"]`);
// Whose targets the page shows: a chip per zone, then "Whole room".
const zoneChip = (n) =>
  page.locator(".target-chips").getByRole("button", { name: new RegExp("^Zone " + n) });
const discard = saveBand(page).getByRole("button", { name: "Discard", exact: true });
const save = saveBand(page).getByRole("button", { name: "Save", exact: true });
try {
  await check(
    "P3 floor follows numeric edits; saved baseline and room values remain unchanged",
    async () => {
      await fresh("strategy");
      const floor = field("p3_emergency_vwc_threshold");
      // Each zone's axis scales to its own recorded data, so zones are compared by value and a
      // zone's draft line only against that same zone's saved line, never by pixels across zones.
      const zoneTab = (n) => zoneChip(n).click();
      const otherFloor = page.locator(
        '[id="setting-number.crop_steering_zone_2_p3_emergency_vwc_threshold"]',
      );
      await zoneTab(2);
      const other = await otherFloor.inputValue();
      await zoneTab(1);
      await line("vwc").waitFor();
      const original = await floor.inputValue();
      const savedY = await line("p3-floor").getAttribute("y1");
      const curve = await line("vwc").getAttribute("d");
      await floor.fill(String(Number(original) + 5));
      assert.notEqual(await line("p3-floor").getAttribute("y1"), savedY);
      assert.equal(await line("baseline-p3-floor").getAttribute("y1"), savedY);
      assert.equal(
        await line("vwc").getAttribute("d"),
        curve,
        "Emergency floor must not pretend to reshape daytime moisture",
      );
      await discard.waitFor();
      await noOverflow();
      await axe("manual preview");
      await zoneTab(2);
      assert.equal(await otherFloor.inputValue(), other, "Zone 2 remains unchanged");
      assert.equal(await line("baseline-p3-floor").count(), 0, "Zone 2 draws no draft floor");
      await zoneTab(1);
      assert.equal(await floor.inputValue(), String(Number(original) + 5));
      await discard.click();
      assert.equal(await floor.inputValue(), original);
      assert.equal(await line("p3-floor").getAttribute("y1"), savedY);
    },
  );
  await check("Today graph carries the recorded probe and the whole projected day", async () => {
    // The demo's history always ends at its fixed live reading, so what the recorded day looks like
    // depends on the hour. An hour before lights-on the grow-day is complete (P0 dip, ramp, top-ups,
    // overnight dry-down) and lines up with the targets; a pinned clock also stops the README images
    // changing on every run. The clock belongs to the browser context, so this gets its own and the
    // other checks keep real time.
    const pinned = await browser.newContext({
      viewport: { width: 1600, height: 1100 },
      colorScheme: "dark",
    });
    await pinned.addInitScript(followDevice);
    await pinned.route("**/*", isolate);
    const shot = await pinned.newPage();
    shot.on("pageerror", (e) => errors.push(e.message));
    await shot.clock.setFixedTime(new Date(2026, 8, 20, 9, 0, 0));
    await shot.goto(`${origin}/dashboard.html?demo=1#/strategy`, { waitUntil: "networkidle" });
    const graph = shot.locator(".planning-curve");
    await graph.locator('[data-planning-line="recorded-vwc"]').waitFor();
    assert.ok(await graph.locator('[data-planning-line="recorded-vwc-previous"]').count());
    assert.ok(await graph.locator('[data-planning-line="recorded-ec"]').count());
    await graph.getByText(/^\d+(\.\d+)?% now$/).waitFor();
    // every phase is drawn the way it runs: all six demo ramp shots, and the P2 top-ups
    assert.equal(await graph.locator('[data-planning-shot="P1"]').count(), 6);
    assert.ok((await graph.locator('[data-planning-shot="P2"]').count()) > 1);
    // What the plan comes to, in words over it and under it.
    await graph
      .getByRole("heading", { name: /^Zone 1 fills to 58%, then dries back to 49\.9% overnight$/ })
      .waitFor();
    assert.match(
      await graph.innerText(),
      /\d+ maintenance shots, then it dries to [\d.]+% overnight.* A forecast, not a timetable\./,
    );
    assert.doesNotMatch(await graph.innerText(), /NaN|undefined/);
    // Under the settings, what the probe has read over days, with the targets over it.
    const history = shot
      .locator("section")
      .filter({ has: shot.getByRole("heading", { name: "What Zone 1’s probe has read" }) })
      .last();
    await history.getByRole("img").first().waitFor();
    for (const span of ["24 h", "72 h", "7 d"])
      assert.equal(await history.getByRole("button", { name: span, exact: true }).count(), 1);
    await history.getByText("Typical daily peak", { exact: true }).first().waitFor();
    await pinned.close();
  });
  await check("Room off stands the room down and says so", async () => {
    await fresh("overview");
    // How the room runs is one choice, behind the band's Change: Room off, reviewed (the room's
    // switch, one change) and done.
    const band = page.locator('[data-room-status="room:"]');
    assert.match(await band.innerText(), /Steering on Today’s targets/);
    await runRoom(page, "Room off");
    await page.locator('[data-room-status="room:"][data-tone="off"]').waitFor();
    await page.getByRole("heading", { name: "Flower 2 is switched off", level: 1 }).waitFor();
    assert.match(await band.innerText(), /no irrigation and no alerts/i);
    assert.equal(await page.locator("[data-needs-you]").count(), 0, "Nothing needs anyone");
    // The way back is on the band, and it is the only one on the page.
    await band.getByRole("button", { name: "Switch Flower 2 on…", exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: /^Switch .* on/ }).count(), 1);
    // On any other page a line at the top says so, with the same way back. Same document, so the demo keeps its in-memory
    // state: a reload would switch the room back on.
    await page.evaluate(() => (location.hash = "#/insights"));
    const banner = page.locator(".room-off-banner");
    await banner.getByRole("button", { name: /^Switch .*on…$/ }).waitFor();
  });
  await check("P1 controls reshape preview; invalid drafts cannot apply", async () => {
    // Flower 1: Auto setpoints sets Flower 2's peak targets, which can't be typed in.
    await fresh("strategy", "f1_");
    await line("vwc").waitFor();
    const target = field("p1_target_vwc", "f1_");
    // The VWC axis scales to what is plotted, so compare what each line plots, not its pixels.
    const before = await line("vwc").getAttribute("data-planning-values");
    await target.fill("70");
    assert.notEqual(await line("vwc").getAttribute("data-planning-values"), before);
    assert.equal(await line("baseline-vwc").getAttribute("data-planning-values"), before);
    await target.fill("999");
    assert.equal(await target.getAttribute("aria-invalid"), "true");
    assert.equal(await save.isDisabled(), true);
    await discard.click();
  });
  await check(
    "A target dragged on the chart stays under the pointer with the page scrolled down",
    async () => {
      // The field being dragged turns into a draft, the words around the chart change length and the
      // band to save it comes up from the foot of the window. None of it may move the chart under a
      // still pointer: when it did, the maintenance trigger ran away (from 55.5 to 30 in one 10 px
      // step).
      await page.setViewportSize({ width: 1280, height: 720 });
      // Flower 1: on Flower 2 Auto setpoints sets the trigger, which the chart then holds still.
      await fresh("strategy", "f1_");
      await page.evaluate(() => {
        document.scrollingElement.scrollTop = document.scrollingElement.scrollHeight;
      });
      const handle = page.locator("circle.planning-handle[aria-label^='Maintenance']").first();
      await handle.scrollIntoViewIfNeeded();
      assert.ok(
        await page.evaluate(() => document.scrollingElement.scrollTop > 0),
        "the page is scrolled down",
      );
      const chartTop = () => handle.evaluate((h) => h.ownerSVGElement.getBoundingClientRect().top);
      const handleY = () =>
        handle.evaluate((h) => {
          const r = h.getBoundingClientRect();
          return r.top + r.height / 2;
        });
      const box = await handle.boundingBox();
      const x = box.x + box.width / 2;
      let y = box.y + box.height / 2;
      const top = await chartTop();
      const start = Number(await handle.getAttribute("aria-valuenow"));
      await page.mouse.move(x, y);
      await page.mouse.down();
      for (let step = 1; step <= 40; step++) {
        y += 2;
        await page.mouse.move(x, y);
        await page.waitForTimeout(20);
        assert.ok(Math.abs((await chartTop()) - top) < 2, `the chart moved at step ${step}`);
        assert.ok(
          Math.abs((await handleY()) - y) < 4,
          `the target left the pointer at step ${step}`,
        );
      }
      await page.mouse.up();
      const end = Number(await handle.getAttribute("aria-valuenow"));
      assert.ok(end < start && end > start - 30, `80 px moved the trigger from ${start} to ${end}`);
      await discard.click();
      await page.setViewportSize({ width: 1600, height: 1100 });
    },
  );
  await check(
    "Field capacity suggestion names its source, fills only the local draft and is never applied by itself",
    async () => {
      await fresh("strategy");
      // The suggestions come with everything else each setting has to say.
      const explain = page.getByLabel("Explain every setting", { exact: true });
      await explain.check();
      // Zone 1's supervisor is tracking, so the controller has a learned peak to offer. It sets
      // Full saturation itself, though, so neither the field nor the suggestion can change it.
      const managed = page.locator('[id="context-number.crop_steering_zone_1_field_capacity"]');
      const learned = managed.locator(".setting-suggestion");
      await learned.waitFor();
      assert.match(
        await learned.innerText(),
        /^Suggestion · Learned peak 59\.0%, the ceiling Auto setpoints has learned for this zone\. Auto setpoints itself sets Full saturation 2 points above the peak VWC target\./,
      );
      assert.equal(await field("field_capacity").isDisabled(), true);
      assert.equal(
        await managed.getByRole("button", { name: "Use 59% in draft", exact: true }).isDisabled(),
        true,
      );
      // Zone 2's supervisor is still learning: the suggestion falls back to recorded history.
      await zoneChip(2).click();
      const typical = page.locator(
        '[id="context-number.crop_steering_zone_2_field_capacity"] .setting-suggestion',
      );
      await typical.waitFor();
      assert.match(
        await typical.innerText(),
        /^Suggestion · Typical daily peak \d+\.\d%, the median daily high this probe recorded over \d+ days? \(72 h window\)\./,
      );
      // Flower 1 runs without Auto setpoints: its suggestion goes into the draft, and only there.
      await fresh("strategy", "f1_");
      await explain.check();
      const capacity = field("field_capacity", "f1_");
      const context = page.locator('[id="context-number.crop_steering_f1_zone_1_field_capacity"]');
      await context.locator(".setting-suggestion").waitFor();
      const use = context.getByRole("button", { name: /^Use \d+(?:\.\d+)?% in draft$/ });
      const offered = (await use.innerText()).match(/^Use (\S+)% in draft$/)[1];
      const saved = await capacity.inputValue();
      assert.notEqual(offered, saved, "The demo's suggestion differs from the zone's own");
      assert.equal(await discard.count(), 0, "A suggestion must not create a draft");
      await use.click();
      assert.equal(await capacity.inputValue(), offered, "The draft holds the suggested value");
      // Draft only: the controller keeps its saved value until the change is reviewed and saved.
      await context.getByText(`Was ${saved} %`, { exact: true }).waitFor();
      assert.equal(await use.isDisabled(), true);
      await saveBand(page)
        .getByText("One change to Zone 1, not saved yet", { exact: true })
        .waitFor();
      await save.click();
      const review = page.getByRole("dialog");
      await review.getByText("Zone 1 · Full saturation (most it holds)", { exact: true }).waitFor();
      assert.match(
        await review.innerText(),
        new RegExp(`${saved} %[\\s\\S]*${offered} %`),
        "the review says what it was and what it will be",
      );
      await confirm(page, "Cancel");
      await discard.click();
      assert.equal(await capacity.inputValue(), saved);
      await axe("field capacity suggestion");
    },
  );
  await check(
    "Runtime estimates show all-plant zone litres and per-plant water separately",
    async () => {
      await fresh("water");
      const water = page.getByRole("region", { name: "What a shot gives", exact: true });
      const says = async (name) =>
        water
          .locator(".shot-try dl > div")
          .filter({ has: page.getByText(name, { exact: true }) })
          .locator("dd")
          .innerText();
      const seconds = water.getByLabel("Valve open for", { exact: true });
      await seconds.fill("120");
      assert.equal(await says("Each plant"), "133 mL");
      assert.equal(await says("The zone"), "4.8 L");
      await seconds.fill("60");
      assert.equal(await says("Each plant"), "67 mL");
      assert.equal(await says("The zone"), "2.4 L");
      assert.match(await water.innerText(), /Growing medium\s+216 L/);
      // Today's water, shared across the zone's 36 plants, beside the zone's total.
      const row = page.locator(".water-table tbody tr").filter({ hasText: "Zone 1" });
      await row.waitFor();
      const cell = async (label) =>
        Number.parseFloat(await row.locator(`[data-label="${label}"]`).innerText());
      const [zone, plant] = [await cell("Today"), await cell("A plant today")];
      assert.ok(Math.abs(zone / 36 - plant) < 0.006, `${zone} L is ${plant} L a plant`);
      assert.match(await row.innerText(), /36 plants/);
    },
  );
  await check(
    "Register, compare and archive runs with bounded dates and room isolation",
    async () => {
      await fresh("compare");
      await page.getByRole("heading", { name: "Compare runs", exact: true, level: 1 }).waitFor();
      const drawn = page.locator('[data-comparison-series="current-vwc"]');
      await drawn.first().waitFor();
      const loaded = () =>
        page.getByText("Loading recorded history…").waitFor({ state: "detached" });
      const run = (name) => page.locator(".run-list > li").filter({ hasText: name });
      const dateAgo = (days) => new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
      const form = page.getByRole("dialog");
      async function register(name, start, end = "") {
        await page.getByRole("button", { name: "Add a run", exact: true }).click();
        await form.getByLabel("Name", { exact: true }).fill(name);
        await form.getByLabel("Started", { exact: true }).fill(start);
        await form.getByLabel(/^Ended/).fill(end);
        await confirm(page, "Save run");
        await run(name).waitFor();
      }
      // Cancelled, nothing is kept of it.
      await page.getByRole("button", { name: "Add a run", exact: true }).click();
      await form.getByLabel("Name", { exact: true }).fill("Never saved");
      await confirm(page, "Cancel");
      assert.equal(await run("Never saved").count(), 0);
      await register("Previous room run", dateAgo(80), dateAgo(50));
      await register("Current room run", dateAgo(16));
      await page
        .getByLabel("Previous run", { exact: true })
        .selectOption({ label: "Previous room run" });
      const previous = page.locator('[data-comparison-series="previous-vwc"]').first();
      await previous.waitFor();
      assert.ok((await previous.getAttribute("d"))?.length > 10, "Previous retained curve");
      const covering = page.getByLabel("Covering", { exact: true });
      for (const period of ["day", "week", "month", "run"]) {
        await covering.selectOption(period);
        await loaded();
        // Moisture and EC, each on its own chart: this run, the one before it and the targets.
        for (const metric of ["vwc", "ec"])
          for (const series of ["current", "target"])
            await page
              .locator(`[data-comparison-series="${series}-${metric}"]`)
              .first()
              .waitFor({ state: "attached" }); // a level line has no height to be seen by
      }
      await covering.selectOption("week");
      await page.getByLabel("Targets drawn", { exact: true }).selectOption("saved");
      await loaded();
      assert.ok(
        (await page.locator('[data-comparison-series="target-floor"]').count()) > 0,
        "Daily P3 reference is rendered",
      );
      assert.ok(
        (await page.locator('[data-comparison-series="target-vwc"]').count()) > 0,
        "Full daily VWC reference is rendered",
      );
      await noOverflow();
      await axe("run comparison");
      const downloaded = page.waitForEvent("download");
      await page.getByRole("button", { name: "Export", exact: true }).click();
      const metadata = JSON.parse(await readFile(await (await downloaded).path(), "utf8"));
      assert.equal(metadata.room_id, "room:");
      assert.equal(metadata.runs.length, 5); // Three sample records plus this workflow's two.
      assert.ok(metadata.runs.every((item) => item.zones.length === 3 && item.captured_at));
      const past = run("Previous room run");
      await past.getByRole("button", { name: /^Archive/ }).click();
      await past.waitFor({ state: "detached" });
      await page.getByLabel("Show archived runs", { exact: true }).check();
      await past.getByRole("button", { name: /^Restore/ }).click();
      await past.getByRole("button", { name: /^Archive/ }).waitFor();
      await chooseRoom(page, "Flower 1");
      await page.waitForFunction(() => document.querySelectorAll(".run-list > li").length >= 2);
      assert.equal(await run("Previous room run").count(), 0);
      assert.equal(await run("Current room run").count(), 0);
      await page.setViewportSize({ width: 390, height: 844 });
      await noOverflow();
      await axe("mobile run comparison");
      await page.screenshot({ path: out + "visual-mobile-comparison.png", fullPage: true });
      await page.setViewportSize({ width: 1600, height: 1100 });
    },
  );
  await check("Mobile phase editing stays usable without page overflow", async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await fresh("strategy");
    await field("p3_emergency_vwc_threshold").fill("40");
    // What isn't saved yet stays in reach, over the tabs at the foot of the screen.
    const band = await saveBand(page).boundingBox();
    const tabs = await page.locator("nav.phone-tabs").boundingBox();
    assert.ok(band.y > 0 && band.y + band.height <= tabs.y + 1, JSON.stringify({ band, tabs }));
    await noOverflow();
    await axe("mobile setpoints");
    await page.screenshot({ path: out + "visual-mobile-setpoints.png", fullPage: true });
    await page.setViewportSize({ width: 1600, height: 1100 });
  });
  assert.deepEqual(forbidden, [], "Demo attempted external/API traffic");
  assert.deepEqual(errors, [], "Browser exceptions");
} finally {
  await writeFile(
    out + "steering-visual-verification.json",
    JSON.stringify({ checks, forbidden, errors, accessibility }, null, 2),
  );
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}
if (checks.some((c) => c.status === "fail")) process.exitCode = 1;
