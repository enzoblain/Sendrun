import { expect, test, type Page } from "@playwright/test";
import { callFromLink, deriveAddress, TESTNET } from "sendrun";
import { SAMPLE_CONTRACT } from "../src/samples.ts";
import { checkPage, createTestAccount, printTransactions, setDate } from "./steps.ts";
import { World } from "./world.ts";

const DAY = 86_400;
/** Payment link 100035 of OrbitPay: 5 XLM, any number of times. */
const ORBITPAY_LINK = "WC6QNCFMTSBRP7MANJ6YBEHHHWWYKBMBCI5BYRPDC27E3NAF2LOAKAAAAAAAAAMGYMKSC";
/** The next whole minute, plus some: dates are typed to the minute. */
const minute = (seconds: number): number => Math.ceil(seconds / 60) * 60;
/** Room for a refund to be waited for while recording. */
const SOON = 120;

async function open(page: Page, name: string): Promise<World> {
  const world = new World(name);
  await world.attach(page);
  await page.goto("./");
  return world;
}

const submit = (page: Page) => page.getByRole("button", { name: "Create the address" }).click();

for (const { symbol, invoice, amount } of [
  { symbol: "XLM", invoice: "42001", amount: "5" },
  { symbol: "USDC", invoice: "42002", amount: "1.5" },
]) {
  test(`create, announce, pay and trigger in ${symbol}`, async ({ page }) => {
    const world = await open(page, `invoice-${symbol.toLowerCase()}`);
    await createTestAccount(page);
    if (symbol === "USDC") {
      await page.getByRole("button", { name: /^Test account G/ }).click();
      await page.getByRole("button", { name: "Buy 5 test USDC" }).click();
      await expect(page.getByRole("dialog").getByText("5 USDC", { exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Close" }).click();
    }
    await page.getByLabel("Invoice number").fill(invoice);
    await page.getByLabel("Amount").fill(amount);
    await page.getByLabel("Token").selectOption(symbol);
    await setDate(page, minute(world.now + 7 * DAY));
    await expect(page.getByLabel("Refund address")).toHaveValue(/^G/);
    await submit(page);

    // The link comes first: the address is not on the page yet.
    await expect(page.getByRole("heading", { name: "Accepted: keep the payment link" })).toBeFocused();
    await expect(page.getByRole("link", { name: "Open the payment page" })).toBeInViewport({ ratio: 1 });
    const link = await page.getByLabel("Payment link").inputValue();
    expect(link).toMatch(/\/Sendrun\/#call=/);
    await expect(page.locator("#paid-address")).toHaveCount(0);
    await page.getByRole("button", { name: "Copy payment link" }).click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(link);
    await page.getByRole("button", { name: "Announce the call" }).click();
    await expect(page.getByRole("main").getByText("The call is announced")).toBeVisible();
    await printTransactions(page, `${symbol} announced`);
    await checkPage(page);

    await page.getByRole("link", { name: "Open the payment page" }).click();
    await expect(page.getByRole("heading", { level: 1, name: `Pay ${amount} ${symbol}` })).toBeVisible();
    await expect(page.getByRole("main").getByText("The call works, simulated just now")).toBeVisible();
    // The warning is in words, its code one click away.
    await expect(page.getByText(/Nothing tells who is behind the contract CDVT…LY3V/)).toBeVisible();
    await expect(page.getByText("UNKNOWN_TARGET")).toBeHidden();
    await page.getByText("Show technical details").click();
    await expect(page.getByText("UNKNOWN_TARGET")).toBeVisible();
    await expect(page.getByText(`to pay invoice ${invoice} on the sample contract`)).toBeVisible();
    await page.getByText("Show details of the call").click();
    await expect(page.getByRole("row", { name: `id u64 ${invoice}` })).toBeVisible();
    const address = await page.locator("#paid-address").textContent();
    expect(address).toMatch(/^C[A-Z2-7]{55}$/);
    await checkPage(page);

    await page.getByRole("button", { name: `Pay ${amount} ${symbol}` }).click();
    await expect(page.getByRole("heading", { name: "Paid: the call can be made" })).toBeVisible();
    // Nothing invites a second payment.
    await expect(page.locator("#paid-address")).toHaveCount(0);
    await page.getByRole("button", { name: "Trigger the call" }).click();
    await expect(page.getByRole("heading", { name: `Invoice ${invoice} is paid` })).toBeVisible();
    await expect(page.getByRole("link", { name: "Payment received" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Call made" })).toBeVisible();
    await page.getByRole("button", { name: "Copy the transaction link" }).click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(await page.getByRole("link", { name: "Call made" }).getAttribute("href"));
    await printTransactions(page, symbol);

    // Everything needed is in the link: a reload finds the same address.
    await page.reload();
    await expect(page.getByRole("heading", { name: `Invoice ${invoice} is paid` })).toBeVisible();
    await expect(page.getByRole("link", { name: "View the transaction that made the call" })).toBeVisible();
    // The warnings are kept, folded: the call is over.
    const warning = page.getByText(/Nothing tells who is behind the contract/).first();
    await expect(warning).toBeHidden();
    await page.getByText("Show the checks of the call").click();
    await expect(warning).toBeVisible();
    await expect(page.locator("#paid-address")).toHaveCount(0);
    await checkPage(page);
    await world.finish(page);
  });
}

test("a visitor without a wallet gets an address in one click", async ({ page }) => {
  const world = await open(page, "trial");
  await page.getByLabel("Invoice number").fill("42004");
  await setDate(page, minute(world.now + 7 * DAY));
  // Left from an earlier visit: the trial must not refund a stranger.
  await page.getByLabel("Refund address").fill("GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H");
  await page.getByRole("button", { name: "Try it with a test account" }).click();
  await expect(page.getByRole("heading", { name: "Accepted: keep the payment link" })).toBeFocused();
  await expect(page.locator(".notice.bad")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Open the payment page" })).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("button", { name: "Try it with a test account" })).toBeHidden();
  await expect(page.getByLabel("Refund address")).not.toHaveValue(/^GBRPY/);
  await world.finish(page);
});

for (const [width, height] of [[375, 812], [360, 800]] as const) {
  test(`the button to try it shows on the first screen at ${width} x ${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto("./");
    await expect(page.getByRole("button", { name: "Try it with a test account" })).toBeInViewport({ ratio: 1 });
  });
}

test("a payment left alone is refunded after the date", async ({ page }) => {
  const world = await open(page, "refund");
  await createTestAccount(page);
  const until = minute(world.now + SOON);
  await page.getByLabel("Invoice number").fill("42003");
  await setDate(page, until);
  await submit(page);
  await page.getByRole("link", { name: "Open the payment page" }).click();
  await page.getByRole("button", { name: "Pay 5 XLM" }).click();
  await expect(page.getByRole("button", { name: "Trigger the call" })).toBeVisible();
  // The network answers with its own time, a few seconds behind.
  await world.pass(until + 10);
  await page.getByRole("button", { name: "Refund 5 XLM" }).click();
  await expect(page.getByRole("heading", { name: "The date has passed", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Money sent back" })).toBeVisible();
  await expect(page.getByText("its money went back to the refund address")).toBeVisible();
  await expect(page.getByText(/it was never paid/)).toHaveCount(0);
  await expect(page.locator("#paid-address")).toHaveCount(0);
  await printTransactions(page, "Refund");
  await world.finish(page);
});

test("a refusal and a call that cannot be checked look different", async ({ page }) => {
  const world = await open(page, "answers");
  await createTestAccount(page);
  await setDate(page, minute(world.now + 7 * DAY));
  await page.getByLabel("What the contract does").selectOption("vault");
  await submit(page);
  await expect(page.getByRole("heading", { name: "Refused: no address was made" })).toBeFocused();
  await expect(page.getByText(/The call gives something to its payer/).first()).toBeVisible();
  await page.getByText("Show technical details").click();
  await expect(page.getByText("CREDITS_PAYER")).toBeVisible();
  await expect(page.locator(".notice.bad")).toBeVisible();
  await checkPage(page);

  await page.getByLabel("What the contract does").selectOption("allowance");
  // The answer was about the other call.
  await expect(page.getByRole("heading", { name: "Refused: no address was made" })).toHaveCount(0);
  await submit(page);
  await expect(page.getByRole("heading", { name: "Could not be checked: no address was made" })).toBeFocused();
  await expect(page.getByText(/takes the money through an allowance/).first()).toBeVisible();
  await expect(page.locator(".notice.bad")).toHaveCount(0);
  await expect(page.locator(".notice.warn")).toBeVisible();
  await expect(page.getByLabel("Payment link")).toHaveCount(0);
  await world.finish(page);
});

test("a merchant's link is paid by another account, at an address that refunds it", async ({ page }) => {
  const world = await open(page, "own-contract");
  await createTestAccount(page);
  await page.getByLabel("My own contract").check();
  await page.getByLabel("Contract ID").fill(SAMPLE_CONTRACT);
  await page.getByRole("button", { name: "Read its functions" }).click();
  await page.getByLabel("Function to call").selectOption("pay_ref");
  // Names leave no doubt for three of the arguments; the last one is asked.
  const reference = page.getByRole("group", { name: /^reference/ });
  await expect(page.getByRole("group", { name: /^from/ }).getByLabel("Comes from")).toHaveValue("payer");
  await submit(page);
  await expect(reference.getByText("Write the text the contract expects")).toBeVisible();
  await reference.getByLabel("Value").fill("INV-42");
  await setDate(page, minute(world.now + 7 * DAY));

  // The merchant wrote their own address: the payer must not accept it.
  await page.getByLabel("Refund address").fill("GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H");
  await checkPage(page);
  await submit(page);
  await page.getByRole("link", { name: "Open the payment page" }).click();
  await expect(page.getByText("This link refunds GBRP…OX2H. If that is not you, do not pay its address: give your own refund address, and you get another address to pay")).toBeVisible();
  // One block, whose title gives the result: the payment stays near on a phone.
  const checks = page.getByRole("region", { name: "Check" }).locator(".notice");
  await expect(checks).toHaveCount(1);
  await expect(checks).toContainText("The call works, simulated just now. Before you pay:");
  await expect(checks).toContainText("Nothing tells who is behind the contract CDVT…LY3V, who made the link, or whether it is your invoice: compare the contract and the amount with what you expect");
  // This page would wait for ever if the payer gets another address.
  await expect(page.getByText(/^This page only follows its own address/)).toBeVisible();
  await page.getByText("Show details of the call").click();
  await expect(page.getByRole("row", { name: 'reference String "INV-42"' })).toBeVisible();
  await expect(page.locator("#paid-address")).toHaveCount(0);
  // One question, already answered by the account in use.
  const mine = await page.getByLabel("Where should a refund go?").inputValue();
  expect(mine).toMatch(/^G[A-Z2-7]{55}$/);
  await checkPage(page);
  const before = page.url();
  await page.getByRole("button", { name: "Show the address to pay" }).click();
  await expect(page.locator("#paid-address")).toBeVisible();
  await expect(page.getByRole("heading", { name: "How to pay" })).toBeFocused();
  // Same call, except for the refund address; kept before it could be paid.
  const [asked, given] = [before, page.url()].map((link) => callFromLink(link));
  expect(given).toEqual({ ...asked!, refund: mine });
  const address = (await page.locator("#paid-address").textContent())!;
  expect(address).toBe(deriveAddress(given!, TESTNET, BigInt(world.now)));
  const saved = await page.evaluate(() => localStorage.getItem("sendrun.calls"));
  expect((JSON.parse(saved!) as { address: string }[]).map((call) => call.address)).toContain(address);
  await expect(page.getByText("This address was made for you")).toBeVisible();
  await expect(page.getByText(/^This page only follows its own address/)).toHaveCount(0);
  await expect(page.getByText(/Nothing tells who is behind the contract/).first()).toBeVisible();
  await expect(page.getByText(/This link refunds/)).toHaveCount(0);
  await checkPage(page);

  await page.locator("summary").getByText("Link and encoded call").click();
  await page.getByRole("button", { name: "Announce the call" }).click();
  await expect(page.getByRole("main").getByText("The call is announced")).toBeVisible();
  await expect(page.getByText(/For a watcher to find it/)).toHaveCount(0);
  await page.getByRole("button", { name: "Pay 5 XLM" }).click();
  await page.getByRole("button", { name: "Trigger the call" }).click();
  await expect(page.getByRole("heading", { name: "Call made" })).toBeVisible();
  await expect(page.getByRole("link", { name: "View the transaction that made the call" })).toBeVisible();
  await printTransactions(page, "Merchant's link");
  await world.finish(page);
});

test("a payment link of OrbitPay is paid from the form", async ({ page }) => {
  const world = await open(page, "orbitpay");
  await createTestAccount(page);
  await page.getByLabel("My own contract").check();
  await page.getByLabel("Contract ID").fill("CC6QNCFMTSBRP7MANJ6YBEHHHWWYKBMBCI5BYRPDC27E3NAF2LOAK5PN");
  await page.getByRole("button", { name: "Read its functions" }).click();
  await page.getByLabel("Function to call").selectOption("pay_muxed");
  const link = page.getByRole("group", { name: /^to_muxed/ });
  await link.getByLabel("Comes from").selectOption({ label: "Another value" });
  await link.getByLabel("Value").fill(ORBITPAY_LINK);
  await setDate(page, minute(world.now + 7 * DAY));
  // The same address cannot receive a refund.
  const refund = page.getByLabel("Refund address");
  const mine = await refund.inputValue();
  await refund.fill(ORBITPAY_LINK);
  await submit(page);
  await expect(page.getByText("Write a full address of 56 characters, starting with G or C")).toBeVisible();
  await refund.fill(mine);
  await submit(page);
  await page.getByRole("link", { name: "Open the payment page" }).click();
  await page.getByText("Show details of the call").click();
  await expect(page.getByRole("cell", { name: ORBITPAY_LINK }).first()).toBeVisible();
  await checkPage(page);
  await page.getByRole("button", { name: "Pay 5 XLM" }).click();
  await page.getByRole("button", { name: "Trigger the call" }).click();
  await expect(page.getByRole("heading", { name: "Call made" })).toBeVisible();
  await expect(page.getByRole("link", { name: "View the transaction that made the call" })).toBeVisible();
  await printTransactions(page, "OrbitPay");
  await world.finish(page);
});
