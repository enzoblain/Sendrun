import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";
import { RECORDING, World } from "./world.ts";

/** Makes the throwaway account from the header. */
export async function createTestAccount(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Connect an account" }).click();
  await page.getByRole("button", { name: "Create a test account" }).click();
  await expect(page.getByRole("button", { name: /^Test account G/ })).toBeVisible();
  await expect(page.getByRole("dialog")).toBeHidden();
}

/** Fills the date field with a minute, in the time zone of the tests. */
export async function setDate(page: Page, seconds: number): Promise<void> {
  await page.getByLabel("Last moment to pay").selectOption("custom");
  const local = new Date(seconds * 1_000).toLocaleString("sv-SE", { timeZone: "Europe/Paris" }).slice(0, 16).replace(" ", "T");
  await page.getByLabel("Date and time").fill(local);
}

/** Replays the recorded XLM order up to its payment page. */
export async function toPayment(page: Page, { announced } = { announced: true }): Promise<World> {
  const world = new World("invoice-xlm");
  await world.attach(page);
  await page.goto("./");
  await createTestAccount(page);
  await page.getByLabel("Invoice number").fill("42001");
  await setDate(page, Math.ceil((world.now + 7 * 86_400) / 60) * 60);
  await page.getByRole("button", { name: "Create the address" }).click();
  // The recorded payment comes after this transaction of the same account.
  if (announced) {
    await page.getByRole("button", { name: "Announce the call" }).click();
    await expect(page.getByRole("main").getByText("The call is announced")).toBeVisible();
  }
  await page.getByRole("link", { name: "Open the payment page" }).click();
  await expect(page.locator("#paid-address")).toBeVisible();
  return world;
}

/** Nothing "serious" or "critical", and nothing wider than the screen. */
export async function checkPage(page: Page): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  expect(violations.map(({ id, nodes }) => `${id}: ${nodes.map(({ html }) => html).join(" ")}`)).toEqual([]);
  const size = page.viewportSize()!;
  for (const width of [360, 1280]) {
    await page.setViewportSize({ width, height: size.height });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), `fits in ${width} px`).toBe(true);
  }
  await page.setViewportSize(size);
}

/** Prints the transactions of a recording, to check them on the network. */
export async function printTransactions(page: Page, title: string): Promise<void> {
  if (!RECORDING) return;
  for (const link of await page.locator('a[href*="/tx/"]').all()) console.log(`${title}: ${await link.textContent()} ${await link.getAttribute("href")}`);
}
