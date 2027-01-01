/** HA shell contract fixture: temporary kiosk state, recovery, no preference writes. The dashboard is
 * a custom panel (setup_panel.py): Home Assistant loads its module (www/panel.js) and puts its element
 * in the page, which holds the dashboard in a frame; Home Assistant draws no title bar above it. Its
 * old address is a second panel, which goes on to it. */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { chromium } from "playwright";
import { fitsWidth } from "./fits-width.mjs";
import { openTab } from "./shell.mjs";
const html = await readFile(
  new URL("../../addons/f2_control/www/public/dashboard.html", import.meta.url),
);
const panelJs = await readFile(
  new URL("../../custom_components/crop_steering/www/panel.js", import.meta.url),
);
const shell = `<!doctype html><html><body style="margin:0"><home-assistant></home-assistant><script>
window.events=[];const host=document.querySelector('home-assistant');
host.hass={kioskMode:new URLSearchParams(location.search).has('existing')};
const shadow=host.attachShadow({mode:'open'});shadow.innerHTML='<home-assistant-main></home-assistant-main><slot></slot>';
const main=shadow.querySelector('home-assistant-main');
window.addEventListener('hass-kiosk-mode',e=>{host.hass.kioskMode=e.detail.enable;events.push(['kiosk',e.detail.enable]);});
main.addEventListener('hass-toggle-menu',()=>events.push(['menu']));
</script><script type="module">
await import('/crop_steering/panel.js');
const url='/dashboard.html?demo=1';
const panels={'/phase-control':{url},'/crop-steering':{url,moved_to:'/phase-control'}};
const host=document.querySelector('home-assistant');
let open;
const route=()=>{
  const config=panels[location.pathname];
  if(!config||open===location.pathname)return;
  open=location.pathname;
  document.querySelector('ha-panel-custom')?.remove();
  const panel=document.createElement('ha-panel-custom');
  const element=document.createElement('crop-steering-panel');
  element.panel={config};
  element.hass=host.hass;
  panel.append(element);
  host.append(panel);
};
window.addEventListener('location-changed',route);
route();
</script></body></html>`;
const server = createServer((req, res) => {
  if (req.url.startsWith("/crop_steering/panel.js")) {
    res.writeHead(200, { "Content-Type": "text/javascript" });
    return res.end(panelJs);
  }
  res.writeHead(200, { "Content-Type": "text/html" });
  res.end(/^\/(phase-control|crop-steering)\b/.test(req.url) ? shell : html);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({
  headless: true,
  ...(process.platform === "win32" ? { channel: "chrome" } : {}),
});
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
await context.route("**/*", (route) =>
  new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
);
try {
  await page.goto(origin + "/phase-control");
  const frame = page.frameLocator("crop-steering-panel iframe");
  // The panel's element holds the dashboard in a frame filling the panel: no title bar above it.
  // The Overview's heading says what the room is doing.
  const heading = frame.getByRole("heading", { name: /^Flower 2 /, level: 1 });
  await heading.waitFor();
  const box = await page.locator("crop-steering-panel iframe").boundingBox();
  assert.ok(box.y === 0 && box.height === 1000 && box.width === 1440, JSON.stringify(box));
  // Home Assistant's menu opens from the start of the dashboard's top bar, before its name, where
  // Home Assistant has its own, and only there: nothing else on the page is a second button for it.
  const haButton = frame.getByRole("button", { name: "Home Assistant’s menu", exact: true });
  assert.equal(await frame.getByRole("button", { name: /Home Assistant/ }).count(), 1);
  const beforeTheName = async (size) => {
    const menu = await haButton.boundingBox();
    const brand = await frame.locator(".app-bar .app-brand").boundingBox();
    assert.ok(menu.x + menu.width <= brand.x, `${size}: ${JSON.stringify({ menu, brand })}`);
    assert.ok(menu.y >= 0 && menu.y + menu.height <= brand.y + brand.height + 8, size);
    return menu;
  };
  await beforeTheName("desktop");
  await haButton.click();
  assert.equal(
    await page.evaluate(() => document.querySelector("home-assistant").hass.kioskMode),
    true,
  );
  assert.ok(await page.evaluate(() => events.some((e) => e[0] === "menu")));
  // On a phone it is at the top left, as Home Assistant has its own on one, and nowhere else (not on
  // More).
  await page.setViewportSize({ width: 390, height: 844 });
  await frame.locator("nav.phone-tabs").waitFor();
  assert.equal(await frame.getByRole("button", { name: /Home Assistant/ }).count(), 1);
  const corner = await beforeTheName("phone");
  assert.ok(corner.x < 24 && corner.y < 24, `the button is at ${corner.x},${corner.y}`);
  await haButton.click();
  assert.equal(await page.evaluate(() => events.filter((e) => e[0] === "menu").length), 2);
  await openTab(frame, "More");
  await frame.getByRole("button", { name: /^Take the tour/ }).waitFor();
  assert.equal(await haButton.count(), 1);
  const panel = await page.locator("crop-steering-panel iframe").elementHandle();
  await fitsWidth(await panel.contentFrame(), "More has horizontal overflow at 390 px");
  await openTab(frame, "Overview");
  await heading.waitFor();
  await fitsWidth(await panel.contentFrame(), "the Overview has horizontal overflow at 390 px");
  await page.evaluate(() => {
    history.pushState({}, "", "/lovelace");
    dispatchEvent(new Event("location-changed"));
  });
  assert.equal(
    await page.evaluate(() => document.querySelector("home-assistant").hass.kioskMode),
    false,
  );
  await page.goto(origin + "/phase-control?existing=1");
  // The menu's button comes once the dashboard has reached Home Assistant.
  await haButton.waitFor();
  await page.evaluate(() => {
    history.pushState({}, "", "/lovelace");
    dispatchEvent(new Event("location-changed"));
  });
  assert.equal(
    await page.evaluate(() => document.querySelector("home-assistant").hass.kioskMode),
    true,
  );
  await page.goto(origin + "/dashboard.html?demo=1");
  await page.getByRole("heading", { name: /^Flower 2 /, level: 1 }).waitFor();
  // The old address opens the dashboard at its own, with whatever followed it, and takes no place of
  // its own in the history: Back goes to the page before.
  await page.goto(origin + "/crop-steering?kiosk=1#now");
  await heading.waitFor();
  assert.equal(page.url(), origin + "/phase-control?kiosk=1#now");
  assert.equal(await page.locator("crop-steering-panel iframe").count(), 1);
  await page.goBack();
  assert.equal(page.url(), origin + "/dashboard.html?demo=1");
  await page.getByRole("heading", { name: /^Flower 2 /, level: 1 }).waitFor();
  // On its own, the dashboard has no way to Home Assistant's menu: not in the top bar, not on More.
  assert.equal(await page.getByRole("button", { name: /Home Assistant’s menu/ }).count(), 0);
  await openTab(page, "More");
  await page.getByRole("button", { name: /^Take the tour/ }).waitFor();
  assert.equal(await page.getByRole("button", { name: /Home Assistant’s menu/ }).count(), 0);
  assert.deepEqual(errors, []);
  const out = new URL("../../output/playwright/", import.meta.url);
  await mkdir(out, { recursive: true });
  await writeFile(
    new URL("ha-shell-verification.json", out),
    JSON.stringify(
      {
        checks: [
          "the custom panel's element holds the dashboard, filling the panel",
          "temporary kiosk enabled",
          "desktop/mobile recovery button: before the dashboard's name in its top bar",
          "leaving restores previous state",
          "preexisting kiosk preserved",
          "standalone unchanged",
          "the old address goes on to the dashboard's own, and Back never returns to it",
        ],
        errors,
      },
      null,
      2,
    ),
  );
  console.log("7 HA shell browser checks passed.");
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}
