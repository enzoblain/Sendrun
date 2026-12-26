/** Addresses that must not be paid, now or any more. */
import { expect, test } from "@playwright/test";
import { deriveAddress, TESTNET } from "sendrun";
import { SAMPLE_CONTRACT } from "../src/samples.ts";
import { call, linkTo, openCall, openFailing, simulated, state, units, XLM } from "./invented.ts";
import { checkPage } from "./steps.ts";
import { RECORDING, World } from "./world.ts";

test.skip(RECORDING, "these tests invent answers");

test("a paid link does not ask for a refund address, nor for another payment", async ({ page }) => {
  await openCall(page, call({ token: XLM }), { symbol: "", decimals: 7 }, { balance: 250_000_000n, status: 1 });
  await expect(page.locator(".notice.bad").getByText("This address was already paid in full").first()).toBeVisible({ timeout: 20_000 });
  await expect(page.getByLabel("Where should a refund go?")).toHaveCount(0);
  await expect(page.getByText(/give your own refund address/)).toHaveCount(0);
});

test("an error of the network is told in words, its text one click away", async ({ page }) => {
  const asked = call({ token: XLM });
  const address = deriveAddress(asked, TESTNET);
  const world = new World("invoice-xlm");
  await world.attach(page, { answers: false });
  world.intercept = (method, _answer, func) => {
    if (method !== "simulateTransaction") return undefined;
    if (func === "state") return simulated(state(address, 0n, 0));
    if (func === "balance") return units(10n ** 15n);
    return { jsonrpc: "2.0", result: { latestLedger: 1, error: "HostError: Error(Contract, #5)", events: [] } };
  };
  await page.goto(linkTo(asked));
  await expect(page.locator(".notice.bad").getByText("The call fails when it is simulated: the money would only come back after the date")).toBeVisible({ timeout: 20_000 });
  const raw = page.locator(".notice.bad").getByText(/HostError: Error\(Contract, #5\)/);
  await expect(raw).toBeHidden();
  await page.locator(".notice.bad").getByText("Show technical details").click();
  await expect(raw).toBeVisible();
  await expect(page.locator("#paid-address")).toHaveCount(0);
});

test("a call that fails before any payment is not said to wait for one", async ({ page }) => {
  const world = await openFailing(page, call({ token: XLM }));
  const status = page.getByRole("region", { name: "Status" });
  const heading = status.getByRole("heading", { name: "Cannot be paid now" });
  await expect(heading).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Payment of 25 XLM");
  await expect(status.getByText("that invoice may already have been paid at another address: this page cannot tell")).toBeVisible();
  await expect(status.getByRole("link", { name: /^View the contract / })).toHaveAttribute("href", new RegExp(`/contract/${SAMPLE_CONTRACT}$`));
  await checkPage(page);

  // The state is still read while a new check waits, then fails for want of a server.
  const answer = world.intercept!;
  let release = (): void => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  world.intercept = async (method, given, func) => {
    if (func === "state") return answer(method, given, func);
    await held;
    return undefined;
  };
  await page.getByRole("button", { name: "Check again" }).click();
  await page.waitForTimeout(6_000);
  await expect(heading).toBeVisible();
  release();
  await expect(page.getByRole("button", { name: "Check again" })).toBeVisible({ timeout: 20_000 });
  await expect(heading).toBeVisible();
  await expect(page.getByLabel("Where should a refund go?")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Show the address without a check" })).toHaveCount(0);
});

test("a partly paid address whose call fails does not ask for the rest", async ({ page }) => {
  await openFailing(page, call({ token: XLM }), { balance: 100_000_000n });
  await expect(page.getByText(/^The call fails now: do not send the rest/)).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("heading", { name: "Partly paid: 10 of 25 XLM" })).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Payment of 25 XLM");
  await expect(page.getByText(/Send the missing/)).toHaveCount(0);
});

test("a visitor learns that a payment at another address does not show", async ({ page }) => {
  await openCall(page, call({ token: XLM }), { symbol: "", decimals: 7 });
  const status = page.getByRole("region", { name: "Status" });
  await expect(status.getByRole("heading", { name: "Waiting for payment" })).toBeVisible();
  await expect(status.getByText(/Someone else may already have paid the same call at another address/)).toBeVisible();
  await expect(status.getByRole("link", { name: /^View the contract / })).toBeVisible();
});

test("a call that was made is shown with its details, and not as a proof of payment", async ({ page }) => {
  await openCall(page, call({ token: XLM }), { symbol: "", decimals: 7 }, { status: 2 });
  await page.getByRole("button", { name: "Copy the link of this page" }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(page.url());
  await expect(page.getByText("For the merchant: only your contract tells if you were paid. Compare the contract, the invoice and the amount with yours.")).toBeVisible();
  await expect(page.getByText("Money sent to the address can only be used for this call")).toBeVisible();
  // This server gives no history, as after 14 hours.
  await expect(page.getByRole("button", { name: "Copy the transaction link" })).toHaveCount(0);
  await checkPage(page);
});
