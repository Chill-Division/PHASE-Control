/** Getting round the dashboard the way a person does: the rooms' chips under the top bar, the
 * sections in it (tabs at the foot on a phone), and how the room runs. `page` may be a frame. */
const CHIPS = 'nav.room-chips[aria-label="Rooms"] button.room-chip';
/** The name of the room on show, as its chip marks it; "" with one room, which has no chips. */
export async function currentRoom(page) {
  const current = page.locator(`${CHIPS}[aria-current="page"] > span`);
  return (await current.count()) ? current.innerText() : "";
}
export async function chooseRoom(page, name) {
  const chip = page.locator(CHIPS).filter({ has: page.getByText(name, { exact: true }) });
  await chip.click();
  await page
    .locator(`${CHIPS}[aria-current="page"]`)
    .filter({ has: page.getByText(name, { exact: true }) })
    .waitFor();
}
/** A section, from the top bar of a tablet or a desktop. */
export const openSection = (page, name) =>
  page.locator('nav.app-nav[aria-label="Sections"]').getByRole("button", { name }).click();
/** A section, from the tabs at a phone's foot; `More` has the rest. */
export const openTab = (page, name) =>
  page.locator('nav.phone-tabs[aria-label="Sections"]').getByRole("button", { name }).click();
/** One of a section's views, "Schedule" beside "Today", from the page's heading. */
export const openView = (page, name) =>
  page.locator("nav.section-tabs").getByRole("button", { name, exact: true }).click();
/** What isn't saved yet, at the foot of the screen, with Discard and Save. */
export const saveBand = (page) =>
  page.getByRole("region", { name: "Unsaved changes", exact: true });
/** Presses a dialog's button and waits for the dialog to go, as it does once its change is made. */
export async function confirm(page, action) {
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: action, exact: true }).click();
  await dialog.waitFor({ state: "detached" });
}
/** How the room runs, "Steering", "Watching only" or "Room off": from the band's Change, and
 * reviewed first. */
export async function runRoom(page, mode) {
  await page.locator("[data-change-mode]").click();
  await page
    .getByRole("dialog")
    .getByRole("radio", { name: new RegExp(`^${mode}`) })
    .click();
  await confirm(
    page,
    { Steering: "Start steering", "Watching only": "Watch only", "Room off": "Switch it off" }[
      mode
    ],
  );
}
