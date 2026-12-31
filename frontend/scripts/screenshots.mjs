/** Takes the pictures the README and the docs show, into img/: the built dashboard on its demo, in the
 * light theme, at one moment of one day, so they come out the same whenever it runs.
 *
 *   npm run build --prefix frontend && node frontend/scripts/screenshots.mjs [NAME ...]
 */
import { createServer } from "node:http";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { settled } from "./settled.mjs";
import { confirm, openView, runRoom, saveBand } from "./shell.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const root = path.join(repo, "custom_components/crop_steering/www");
const out = path.join(repo, "img");
const PHONE = { width: 390, height: 844, scale: 2 };
/** Twenty past four, with the lights on from ten: the ramp done, the evening and the night to come. */
const AT = new Date("2026-12-30T16:20:00+13:00");

/** What each picture is: where it starts, what is done there first, and the part of it that is taken
 * (the whole screen unless it says). */
const shots = {
  "operator-dashboard": { route: "overview" },
  "zone-day": { route: "overview", height: 1240, before: openZone },
  "plan-graph": { route: "strategy", height: 1180 },
  "manual-setpoints": {
    route: "strategy",
    height: 1500,
    before: async (page) => {
      const setting = (key) =>
        page.locator(`input[id="setting-number.crop_steering_zone_1_${key}"]`);
      await setting("p1_initial_shot_size").fill("2");
      await setting("p2_shot_size").fill("3.5");
      await saveBand(page).waitFor();
      await page.evaluate(() => window.scrollTo(0, 0));
    },
  },
  "sensor-history": { route: "strategy", part: ".sensor-context" },
  "grow-plan": { route: "grow-plan", height: 1240 },
  "recipe-library": {
    route: "grow-plan",
    before: (page) => page.getByRole("button", { name: "Library", exact: true }).click(),
    part: '[role="dialog"]',
  },
  "water-use": { route: "water", height: 1100 },
  "run-comparison": { route: "compare", height: 1240 },
  reservoir: { route: "reservoir", height: 1100 },
  "tank-status": { route: "reservoir", part: "[data-reservoir]" },
  "stock-tanks": { route: "reservoir", part: ".stock" },
  "feed-recipes": { route: "recipes", height: 1100 },
  "rooms-setup": { route: "setup", height: 1240 },
  "room-off": {
    route: "overview",
    height: 760,
    before: (page) => runRoom(page, "Room off"),
  },
  "mobile-overview": { route: "overview", ...PHONE },
  "mobile-plan": { route: "strategy", ...PHONE },
  "mobile-reservoir": { route: "reservoir", ...PHONE },
};
async function openZone(page) {
  await page.locator("[data-zone-row]").first().getByRole("button").first().click();
  await page.locator("[data-zone-page]").waitFor();
}

const server = createServer(async (req, res) => {
  try {
    const name = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
    const file = path.join(root, path.normalize(name));
    if (!file.startsWith(root)) throw new Error("outside the dashboard");
    res.writeHead(200, { "content-type": file.endsWith(".html") ? "text/html" : "text/plain" });
    res.end(await readFile(file));
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({
  headless: true,
  // A date field follows the browser's own language, not the page's.
  args: ["--lang=en-NZ"],
  env: { ...process.env, LANGUAGE: "en_NZ" },
  ...(process.env.PLAYWRIGHT_CHANNEL || process.platform === "win32"
    ? { channel: process.env.PLAYWRIGHT_CHANNEL || "chrome" }
    : {}),
});
await mkdir(out, { recursive: true });

async function take(name) {
  const { route, before, part, width = 1440, scale = 1 } = shots[name];
  // A part is taken with the whole page on screen, so the bar at its top never lies over it.
  const height = part ? 5000 : (shots[name].height ?? 1000);
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: scale,
    locale: "en-NZ",
    timezoneId: "Pacific/Auckland",
    colorScheme: "light",
    reducedMotion: "reduce",
  });
  await context.clock.install({ time: AT });
  // The demo loads nothing from elsewhere.
  await context.route("**/*", (item) =>
    new URL(item.request().url()).origin === base ? item.continue() : item.abort(),
  );
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  await page.goto(`${base}/dashboard.html?demo&room=room:#/${route}`, { waitUntil: "networkidle" });
  await before?.(page);
  await page.evaluate(() => document.fonts.ready);
  await settled(page);
  const target = part ? page.locator(part).first() : page;
  await target.screenshot({ path: path.join(out, `${name}.png`) });
  await context.close();
  console.log(`img/${name}.png`);
}

const wanted = process.argv.slice(2);
const unknown = wanted.filter((name) => !shots[name]);
if (unknown.length) throw new Error(`No picture called ${unknown.join(", ")}`);
const queue = wanted.length ? wanted : Object.keys(shots);
try {
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      for (let name = queue.shift(); name; name = queue.shift()) await take(name);
    }),
  );
} finally {
  await browser.close();
  server.close();
}
