/** A permanent address looks the same before a payment and after its call. */
import { expect, test } from "@playwright/test";
import { deriveAddress, TESTNET } from "sendrun";
import { ACCOUNT, call, expiredAt, happened, HEALTHY, linkTo, ONLY_CONTRACT, openCall, openFailing, pageOf, rememberPayment, showAddress, simulated, state, units, XLM } from "./invented.ts";
import { checkPage } from "./steps.ts";
import { RECORDING, World } from "./world.ts";

test.skip(RECORDING, "these tests invent answers");

test("a partly paid address without end date does not promise a refund", async ({ page }) => {
  await openCall(page, call({ token: XLM, once: false, until: 2n ** 64n - 1n }), { symbol: "", decimals: 7 }, { balance: 10_000_000n });
  await expect(page.getByRole("heading", { name: "Partly paid: 1 of 25 XLM" })).toBeVisible();
  await expect(page.getByText(/by never/)).toHaveCount(0);
  await expect(page.getByText(/no end date: only its refund address/)).toBeVisible();
});

test("a permanent address says that its call was made before it asks for another payment", async ({ page }) => {
  // It waits for the page to read the address again at each step.
  test.slow();
  const asked = call({ token: XLM, once: false });
  const address = deriveAddress(asked, TESTNET);
  const world = new World("invoice-xlm");
  await world.attach(page, { answers: false });
  let [balance, status] = [0n, 0];
  let events: object[] = [];
  world.intercept = (method, _answer, func) => {
    if (method === "getHealth") return HEALTHY;
    if (method === "getEvents") return { jsonrpc: "2.0", result: { events, latestLedger: 20_000, cursor: "" } };
    if (func === "balance") return units(0n);
    return func === "state" ? simulated(state(address, balance, status)) : undefined;
  };
  await page.goto(linkTo(asked));
  await showAddress(page);
  const pay = page.getByRole("button", { name: "Pay 25 XLM" });
  await expect(pay).toBeVisible();

  // Paid: the same button would be a second payment.
  [balance, status, events] = [250_000_000n, 1, [happened("transfer", "aa".repeat(32))]];
  await expect(page.getByRole("heading", { name: "Paid: the call can be made" })).toBeVisible();
  await expect(pay).toHaveCount(0);

  // Someone triggers it: the state is the one of an address never paid.
  [balance, status, events] = [0n, 0, [...events, happened("ran", "bb".repeat(32))]];
  await expect(page.getByRole("heading", { name: "Call made" })).toBeVisible();
  await expect(page.getByRole("link", { name: "View the transaction that made the call" })).toHaveAttribute("href", new RegExp(`${"bb".repeat(32)}$`));
  await expect(page.getByText("it is now ready for another payment")).toBeVisible();
  // The address is empty again: what stands next to it must not say otherwise.
  await expect(page.getByText("Already paid? You have nothing more to do.")).toBeVisible();
  await expect(page.getByText("This address has received enough for one call")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Waiting for payment" })).toHaveCount(0);
  await expect(pay).toHaveCount(0);
  await expect(page.locator("#paid-address")).toHaveCount(0);

  await page.reload();
  await expect(page.getByRole("heading", { name: "Call made" })).toBeVisible();
  await page.getByLabel("Where should a refund go?").fill(ACCOUNT);
  await page.getByRole("button", { name: "Show the address to pay" }).click();
  const again = page.getByRole("button", { name: "Prepare another payment" });
  await expect(again).toBeVisible({ timeout: 20_000 });
  await expect(pay).toHaveCount(0);
  await again.click();
  await page.getByRole("button", { name: "Show the address without a check" }).click();
  await expect(pay).toBeVisible();
  // That choice was for one payment.
  [balance, status] = [250_000_000n, 1];
  await expect(again).toBeVisible();
  await expect(pay).toHaveCount(0);
});

/** Payments and runs of a busy address, whose last event is a run. */
const busy = (runs: number): object[] =>
  Array.from({ length: runs * 2 }, (_, index) => happened(index % 2 ? "ran" : "transfer", index.toString(16).padStart(64, "0")));

for (const { title, events, complete } of [
  { title: "the last call of a busy permanent address is found after a reload", events: busy(80), complete: true },
  { title: "a permanent address with too many events to read is not said to be unpaid", events: busy(3_000), complete: false },
]) {
  test(title, async ({ page }) => {
    // Two visits, each with a check that this server does not answer.
    test.slow();
    const asked = call({ token: XLM, once: false });
    const address = deriveAddress(asked, TESTNET);
    const world = new World("invoice-xlm");
    await world.attach(page, { answers: false });
    world.intercept = (method, _answer, func, params) => {
      if (method === "getHealth") return HEALTHY;
      if (method === "getEvents") return pageOf(events, params);
      if (func === "balance") return units(0n);
      return func === "state" ? simulated(state(address, 0n, 0)) : undefined;
    };
    await page.goto(linkTo(asked));
    for (let visit = 0; visit < 2; visit++) {
      if (visit > 0) await page.reload();
      const unread = page.getByText("The most recent transactions of this address could not be read here: the explorer has them. Look there to know if the call was made before you pay.");
      if (complete) {
        await expect(page.getByRole("heading", { name: "Call made" })).toBeVisible();
        await expect(page.getByRole("link", { name: "View the transaction that made the call" })).toHaveAttribute("href", new RegExp(`${(events.length - 1).toString(16).padStart(64, "0")}$`));
        await expect(page.getByRole("link", { name: /^(Payment received|Call made)$/ })).toHaveCount(100);
        await expect(unread).toHaveCount(0);
      } else {
        await expect(unread).toBeVisible();
        await expect(page.getByRole("link", { name: "View the address in the explorer" })).toBeVisible();
        // Those that were read are the oldest ones: none is the last call.
        await expect(page.getByRole("link", { name: "View the transaction that made the call" })).toHaveCount(0);
      }
      await page.getByLabel("Where should a refund go?").fill(ACCOUNT);
      await page.getByRole("button", { name: "Show the address to pay" }).click();
      await expect(page.getByRole("button", { name: "Prepare another payment" })).toBeVisible({ timeout: 20_000 });
      await expect(page.getByRole("button", { name: "Pay 25 XLM" })).toHaveCount(0);
      await expect(page.locator("#paid-address")).toHaveCount(0);
    }
    if (!complete) await checkPage(page);
  });
}

test("a permanent address emptied without a trace does not ask for the same payment again", async ({ page }) => {
  const asked = call({ token: XLM, once: false });
  const address = deriveAddress(asked, TESTNET);
  const world = new World("invoice-xlm");
  await world.attach(page, { answers: false });
  let [balance, status] = [250_000_000n, 1];
  // The history cannot be read: only the balance tells that something happened.
  world.intercept = (_method, _answer, func) => {
    if (func === "balance") return units(0n);
    return func === "state" ? simulated(state(address, balance, status)) : undefined;
  };
  await page.goto(linkTo(asked));
  await page.getByLabel("Where should a refund go?").fill(ACCOUNT);
  await page.getByRole("button", { name: "Show the address to pay" }).click();
  await expect(page.getByText("This address has received enough for one call")).toBeVisible({ timeout: 20_000 });
  [balance, status] = [0n, 0];
  await expect(page.getByText("Already paid? You have nothing more to do.")).toBeVisible();
  await expect(page.locator("#paid-address")).toHaveCount(0);
});

test("a payment too old for the server is not said to have failed", async ({ page }) => {
  const asked = call({ token: XLM });
  const address = deriveAddress(asked, TESTNET);
  const world = new World("invoice-xlm");
  await world.attach(page, { answers: false });
  world.intercept = (method, _answer, func) => {
    if (method === "getTransaction") return expiredAt(world.now + 7_200, world.now + 3_600);
    if (func === "balance") return units(0n);
    return func === "state" ? simulated(state(address, 0n, 0)) : undefined;
  };
  await page.goto("./");
  await rememberPayment(page, address, world);
  await page.goto(linkTo(asked));
  await expect(page.getByText("The result is still unknown")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText("Look at it in the explorer before you send another one.")).toBeVisible();
  await expect(page.getByRole("link", { name: "View the transaction" })).toBeVisible();
});

test("a lost payment to a permanent address is remembered, even if the address holds enough", async ({ page }) => {
  const asked = call({ token: XLM, once: false });
  const address = deriveAddress(asked, TESTNET);
  const world = new World("invoice-xlm");
  await world.attach(page, { answers: false });
  let balance = 250_000_000n;
  let expired = false;
  world.intercept = (method, _answer, func) => {
    if (method === "getTransaction") return expired ? expiredAt(world.now + 3_601) : undefined;
    if (func === "balance") return units(0n);
    return func === "state" ? simulated(state(address, balance, 1)) : undefined;
  };
  await page.goto("./");
  await rememberPayment(page, address, world);
  await page.goto(linkTo(asked));

  // Ready before the lost payment, or paid by someone else since: no proof.
  const unknown = page.getByText("The result is unknown");
  const again = page.getByRole("button", { name: "Prepare another payment" });
  await expect(page.getByRole("heading", { name: "Paid: the call can be made" })).toBeVisible();
  await expect(unknown).toBeVisible({ timeout: 20_000 });
  balance = 500_000_000n;
  await expect(page.getByText("The address holds 50 XLM")).toBeVisible();
  await expect(unknown).toBeVisible();
  await expect(again).toHaveCount(0);
  await page.reload();
  await expect(unknown).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("button", { name: /^Pay / })).toHaveCount(0);

  // The network answers at last: it can no longer land, so paying again is safe.
  expired = true;
  await page.getByRole("button", { name: "Look it up now" }).click();
  await expect(page.getByText("The transaction was never made")).toBeVisible();
  await expect(unknown).toHaveCount(0);
  expect(await page.evaluate((key) => localStorage.getItem(key), `sendrun.sent.${address}`)).toBeNull();
});

test("a call cannot be triggered while a payment is unknown, and the page says why", async ({ page }) => {
  const asked = call({ token: XLM, once: false });
  const address = deriveAddress(asked, TESTNET);
  const world = new World("invoice-xlm");
  await world.attach(page, { answers: false });
  let expired = false;
  world.intercept = (method, _answer, func) => {
    if (method === "getTransaction") return expired ? expiredAt(world.now + 3_601) : undefined;
    if (func === "balance") return units(0n);
    return func === "state" ? simulated(state(address, 250_000_000n, 1)) : undefined;
  };
  await page.goto("./");
  await rememberPayment(page, address, world);
  await page.goto(linkTo(asked));

  const trigger = page.getByRole("button", { name: "Trigger the call" });
  const reason = "Wait for the result of your payment first: this page is still looking for it.";
  await expect(trigger).toHaveAttribute("aria-disabled", "true");
  await expect(trigger).toHaveAccessibleDescription(reason);
  await expect(page.getByText(reason).first()).toBeVisible();
  await expect(page.getByText("The result is unknown")).toBeVisible({ timeout: 20_000 });
  // An announcement by the same account could take the place of the payment.
  await page.locator("summary").getByText("Link and encoded call").click();
  const announcing = page.getByRole("button", { name: "Announce the call" });
  await expect(announcing).toHaveAttribute("aria-disabled", "true");
  await expect(announcing).toHaveAccessibleDescription(reason);
  await checkPage(page);
  // A click does not make it look ready.
  await trigger.click({ force: true });
  await expect(trigger).toHaveAttribute("aria-disabled", "true");
  await expect(page.getByRole("dialog")).toBeHidden();

  expired = true;
  await page.getByRole("button", { name: "Look it up now" }).click();
  await expect(page.getByText("The transaction was never made")).toBeVisible();
  await expect(page.getByText(reason)).toHaveCount(0);
  await expect(trigger).not.toHaveAttribute("aria-disabled", "true");
  await expect(announcing).not.toHaveAttribute("aria-disabled", "true");
  await trigger.click();
  await expect(page.getByRole("dialog")).toBeVisible();
});

test("a permanent address whose call fails is not ready for another payment", async ({ page }) => {
  const asked = call({ token: XLM, once: false });
  await openFailing(page, asked);
  await expect(page.getByRole("heading", { name: "Cannot be paid now" })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText("that invoice may already have been paid: this page cannot tell")).toBeVisible();

  // The same, while its call is in the recent events.
  const other = await page.context().newPage();
  await openFailing(other, asked, { events: [happened("ran", "bb".repeat(32))] });
  await expect(other.getByText("This address is permanent, but the call fails now.")).toBeVisible({ timeout: 20_000 });
  await expect(other.getByRole("heading", { name: "Call made" })).toBeVisible();
  await expect(other.getByText(/ready for another payment/)).toHaveCount(0);
});

test("the page of a permanent address is not offered as a trace, nor said to be unpaid after its date", async ({ page }) => {
  const asked = call({ token: XLM, once: false });
  await openFailing(page, asked, { events: [happened("ran", "bb".repeat(32))] });
  await page.getByRole("button", { name: "Copy the transaction link" }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(new RegExp(`/tx/${"bb".repeat(32)}$`));
  await expect(page.getByText(ONLY_CONTRACT)).toBeVisible();
  await expect(page.getByRole("button", { name: "Copy the link of this page" })).toHaveCount(0);

  const later = await page.context().newPage();
  await openCall(later, asked, { symbol: "", decimals: 7 }, { status: 3 });
  await expect(later.getByRole("heading", { name: "The date has passed" })).toBeVisible();
  await expect(later.getByText("The address holds nothing now. Look at its transactions to know if the call was made. Do not pay it.")).toBeVisible();
  await expect(later.getByText(/never paid/)).toHaveCount(0);
});
