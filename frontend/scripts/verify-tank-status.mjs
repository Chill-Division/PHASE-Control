/** The reservoir against the isolated compiled demo: its level, refills and reminder on Feed ›
 * Reservoir, and as one of the Overview's numbers. */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { chromium } from "playwright";
import AxeBuilder from "@axe-core/playwright";
import { settled } from "./settled.mjs";
import { fitsWidth } from "./fits-width.mjs";
import { chooseRoom, confirm, openSection, saveBand } from "./shell.mjs";
const html = await readFile(
  new URL("../../addons/f2_control/www/public/dashboard.html", import.meta.url),
);
const out = new URL("../../output/playwright/", import.meta.url);
await mkdir(out, { recursive: true });
const server = createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/html" });
  res.end(html);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({
  headless: true,
  ...(process.platform === "win32" ? { channel: "chrome" } : {}),
});
const errors = [],
  forbidden = [];
async function open(theme) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1080 } });
  await context.addInitScript((value) => localStorage.setItem("irrigation-theme", value), theme);
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin || url.pathname.startsWith("/api/")) {
      forbidden.push(url.href);
      return route.abort();
    }
    return route.continue();
  });
  return page;
}
const go = (page, hash) => page.evaluate((to) => (location.hash = to), hash);
async function axe(page, part, name) {
  await settled(page);
  const audit = await new AxeBuilder({ page }).include(part).analyze();
  assert.deepEqual(
    audit.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) })),
    [],
    name,
  );
}
/** The level's card on Feed › Reservoir, its chart, and the Overview's number for it. */
const CARD = "[data-reservoir]",
  CHART = `${CARD} [aria-label^="Reservoir level over"]`,
  STAT = '[data-stat="reservoir"]';
/** A fact under the chart, by its name. */
const fact = (page, name) =>
  page
    .locator(`${CARD} .feed-facts > div`)
    .filter({ has: page.getByText(name, { exact: true }) })
    .locator("dd")
    .innerText();
const checks = [];
const passed = (name) => {
  checks.push(name);
  console.log("PASS " + name);
};
const page = await open("dark");
try {
  await page.goto(`${origin}/dashboard.html?demo=1#/reservoir`);
  await page.locator(CHART).waitFor();
  // The reservoir's own level, as the controller works it out: 640 mm between 125 (full) and 850
  // (empty) is 29%. When it next needs a refill comes from how fast it went in the last day (the
  // demo's refill left out).
  await page.getByRole("heading", { name: "The reservoir is at 29%", level: 1 }).waitFor();
  await page
    .getByText(
      /^It’ll refill itself (today|tomorrow|on \w+|\w+day)\b.*, before its shots take it under its 5% minimum\.$/,
    )
    .waitFor();
  assert.equal(await fact(page, "To the water"), "640 mm");
  assert.equal(await fact(page, "Minimum"), "5%");
  assert.equal(await fact(page, "Pump"), "On");
  assert.match(await fact(page, "Last refill"), /\d/, "the controller's own record of it");
  const card = await page.locator(CARD).innerText();
  assert.doesNotMatch(card, /°C|mS\/cm|\bpH\b/, "a level and nothing else about the tank");
  assert.doesNotMatch(card, /Not mapped/, "nothing on the card asks to be mapped");
  assert.equal(await page.locator("[data-remind-note]").count(), 0);
  passed("the level, its minimum, the pump and the last refill, from the controller's own record");

  // Its level over the last day, ending on now, and the forecast on to its minimum.
  assert.match(
    await page.locator(CHART).getAttribute("aria-label"),
    /last 24 hours: .*29% now.*minimum is 5%/,
  );
  await page.getByRole("heading", { name: /^It used \d+% of a tank in the last day/ }).waitFor();
  assert.equal(await page.locator(`${CARD} [data-level-line="read"]`).count(), 1);
  assert.equal(await page.locator(`${CARD} [data-level-line="forecast"]`).count(), 1);
  assert.equal(await page.locator(`${CARD} [data-level="min"]`).count(), 1);
  const spans = page.getByRole("group", { name: "Level history window", exact: true });
  for (const hours of [12, 24]) {
    const button = spans.getByRole("button", { name: `${hours} h`, exact: true });
    await button.click();
    await page.locator(`${CARD} [aria-label*="last ${hours} hours"]`).waitFor();
    assert.equal(await button.getAttribute("aria-pressed"), "true");
  }
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await fitsWidth(page, `Feed › Reservoir: horizontal overflow at ${width}`);
    // The times under the chart stay apart. It redraws for the new width a little later.
    const apart = await page
      .waitForFunction(
        (chart) => {
          const box = document.querySelector(chart).getBoundingClientRect();
          const times = [...document.querySelectorAll(`${chart} text`)]
            .filter((text) =>
              /\d(:\d\d)?\s?[ap]m$|^\d{1,2}:\d\d$|^Now$/i.test(text.textContent.trim()),
            )
            .map((text) => text.getBoundingClientRect())
            .filter((text) => text.top > box.bottom - 40)
            .sort((a, b) => a.left - b.left);
          return times.length >= 2 && times.slice(1).every((t, i) => t.left - times[i].right >= 6);
        },
        CHART,
        { polling: "raf", timeout: 2_000 },
      )
      .then(
        () => true,
        () => false,
      );
    assert.ok(apart, `the level chart's times run together at ${width} px`);
    await axe(page, CARD, `the level's card at ${width} px`);
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  passed(
    "the level over the last 12 or 24 hours and the forecast, its times apart at 1440 and 390 px",
  );

  // The Overview has it as one of the room's numbers: how full it is and when it's refilled, the
  // whole of it the way to Feed.
  await openSection(page, "Overview");
  const stat = page.locator(STAT);
  await stat.waitFor();
  assert.equal(
    await page.locator(CARD).count(),
    0,
    "the level's card is on Feed, not the Overview",
  );
  assert.equal(await stat.getAttribute("data-tank-level"), "29");
  await page.waitForFunction(
    (selector) =>
      /^29%\s*left in the reservoir, refill due /.test(
        document.querySelector(selector)?.innerText ?? "",
      ),
    STAT,
  );
  assert.equal(await stat.getAttribute("data-soon"), null, "no reminder set yet");
  assert.doesNotMatch(await stat.innerText(), /°C|mS\/cm|\bpH\b|Not mapped/);
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await fitsWidth(page, `Overview: horizontal overflow at ${width}`);
    await axe(page, "[data-room-stats]", `the Overview's numbers at ${width} px`);
  }
  // Two screens at most on a laptop, however much the room has to say. A live Overview has no demo
  // banner: the room it takes here is not counted.
  await page.setViewportSize({ width: 1440, height: 800 });
  await fitsWidth(page, "Overview: horizontal overflow at 1440×800");
  const tall = await page.evaluate(() => {
    const banner = document.querySelector(".demo-banner");
    const demo = banner
      ? banner.nextElementSibling.getBoundingClientRect().top - banner.getBoundingClientRect().top
      : 0;
    return document.documentElement.scrollHeight - demo;
  });
  assert.ok(tall <= 2.1 * 800, `the Overview is ${tall}px tall in an 800px window`);
  await stat.getByRole("button", { name: "Open Feed", exact: true }).click();
  await page.waitForFunction(() => location.hash === "#/reservoir");
  await page.locator(CARD).waitFor();
  passed("the Overview's number for it, and the way from it to Feed");

  // A zone's events keep their timestamps: its last shot, on its own page.
  await go(page, "#/zone?zone=1");
  assert.ok(await page.locator('[data-last-irrigation="1"] time').getAttribute("datetime"));
  passed("zone event timestamps");

  const light = await open("light");
  await light.goto(`${origin}/dashboard.html?demo=1#/reservoir`);
  await light.locator(CHART).waitFor();
  await axe(light, CARD, "the level's card, light");
  await go(light, "#/overview");
  await light.locator(STAT).waitFor();
  await axe(light, "[data-room-stats]", "the Overview's numbers, light");
  await light.context().close();
  passed("accessibility in the light theme");

  // Without automatic refills, a reminder to refill the reservoir by hand comes at a level of its
  // own: set with the reservoir's level, a line on the chart, and said over the page and on the
  // Overview once it is down to it. While automatic refills keep it up, there is no reminder to set.
  await page.goto(`${origin}/dashboard.html?demo=1#/reservoir`);
  await page.locator(CHART).waitFor();
  const remind = page.getByLabel("Remind me at", { exact: true });
  assert.equal(await remind.count(), 0, "no reminder while automatic refills keep it up");
  await page.getByRole("switch", { name: "Automatic refills" }).click();
  await confirm(page, "Turn it off");
  await page.locator('[data-setup-group="Level"] > summary').click();
  assert.equal(await remind.inputValue(), "20");
  await remind.fill("4");
  await page.locator("[data-remind-note]").waitFor(); // at or under the 5% minimum: never reminds
  await remind.fill("30");
  assert.equal(await page.locator("[data-remind-note]").count(), 0);
  await saveBand(page).getByRole("button", { name: "Save", exact: true }).click();
  await page.getByText("Saved. The controller app takes it up within a minute").waitFor();
  await page.getByText(/^At this rate it needs refilling by hand /).waitFor();
  assert.equal(await fact(page, "Reminder"), "At 30%");
  await page.locator(`${CARD} [data-level="remind"]`).waitFor({ state: "attached" });
  assert.match(
    await page.locator(CHART).getAttribute("aria-label"),
    /A reminder to refill it comes at 30%\./,
  );
  await axe(page, CARD, "the level's card, with a reminder");
  await openSection(page, "Overview");
  // 29%, at or under 30%.
  await page.locator(`${STAT}[data-soon]`).waitFor();
  assert.match(await stat.innerText(), /refill it soon/);
  await axe(page, "[data-room-stats]", "the Overview's numbers, with a refill due soon");
  passed("without automatic refills, a reminder level: its setting, its line and the Overview");

  // Flower 1 has no reservoir, only a pump: no level to chart and no refill to report, and the way
  // to map one.
  await page.goto(`${origin}/dashboard.html?demo=1#/overview`);
  await chooseRoom(page, "Flower 1");
  await page.waitForFunction(
    (selector) => /Not mapped/.test(document.querySelector(selector)?.textContent ?? ""),
    STAT,
  );
  assert.equal(await stat.getAttribute("data-tank-level"), "unknown");
  assert.doesNotMatch(await stat.innerText(), /refill|left in the reservoir/);
  await stat.getByRole("button", { name: "Map the reservoir’s sensors", exact: true }).click();
  await page.waitForFunction(() => location.hash === "#/setup");
  await openSection(page, "Feed");
  await page.getByText("No reservoir is mapped", { exact: true }).waitFor();
  assert.equal(await page.locator(CARD).count(), 0);
  assert.equal(await page.locator("[data-batch-status]").count(), 0);
  passed("a room without a reservoir has none of it");
  assert.deepEqual(errors, []);
  assert.deepEqual(forbidden, []);
  await writeFile(
    new URL("tank-status-verification.json", out),
    JSON.stringify({ checks, errors, forbidden }, null, 2),
  );
} catch (error) {
  await page.screenshot({
    path: new URL("tank-status-failure.png", out).pathname,
    fullPage: true,
  });
  throw error;
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}
