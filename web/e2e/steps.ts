import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";
import { RECORDING } from "./world.ts";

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
