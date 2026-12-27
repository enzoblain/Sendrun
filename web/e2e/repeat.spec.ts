/** A permanent address is never paid twice because its history was late or missing. */
import { nativeToScVal } from "@stellar/stellar-sdk";
import { expect, test, type Page } from "@playwright/test";
import { deriveAddress, TESTNET } from "sendrun";
import { hashOf } from "../../sdk/test/codec.ts";
import { call, happened, HEALTHY, linkTo, pageOf, simulated, state, units, XLM } from "./invented.ts";
import { accountEntry, argumentsOf, connectOwner, landed, OWNER, prepared, taken } from "./signing.ts";
import { checkPage } from "./steps.ts";
import { RECORDING, World } from "./world.ts";

test.skip(RECORDING, "these tests invent answers");

/** An address of 25 XLM, and what the server knows of it. */
interface Address {
  balance: bigint;
  events: object[];
  /** Requests for events answered before the server fails. */
  answers: number;
  /** Requests for events made by the page. */
  asked: number;
  sent: number;
  /** The payment sent from the page fails, while someone else pays. */
  overtaken: boolean;
}

const paidAndUsed = (name: string): object[] => [happened("transfer", `${name}0`.repeat(32)), happened("ran", `${name}1`.repeat(32))];

/** Opens it, permanent unless said otherwise, as the account that pays and is refunded. */
async function openAddress(page: Page, known: Partial<Address> = {}, once = false): Promise<Address> {
  const asked = call({ token: XLM, once, refund: OWNER.publicKey() });
  const address = deriveAddress(asked, TESTNET);
  const it: Address = { balance: 0n, events: [], answers: Infinity, asked: 0, sent: 0, overtaken: false, ...known };
  const envelopes = new Map<string, string>();
  const world = new World("invoice-xlm");
  await world.attach(page, { answers: false });
  world.intercept = (method, _answer, func, params) => {
    if (method === "getHealth") return HEALTHY;
    if (method === "getEvents") return it.asked++ < it.answers ? pageOf(it.events, params) : undefined;
    if (method === "getLedgerEntries") return accountEntry(params, 1);
    if (method === "sendTransaction") {
      const transaction = String(params.transaction);
      envelopes.set(hashOf(transaction), transaction);
      it.sent++;
      it.balance += 250_000_000n;
      it.events = [...it.events, happened("transfer", it.overtaken ? "d0".repeat(32) : hashOf(transaction))];
      return taken(hashOf(transaction), world.now);
    }
    if (method === "getTransaction") {
      const made = landed(envelopes.get(String(params.hash))!, world.now);
      return it.overtaken ? { ...made, result: { ...(made.result as object), status: "FAILED" } } : made;
    }
    if (func === "transfer") return prepared({ to: XLM, func, args: argumentsOf(String(params.transaction)) }, nativeToScVal(null));
    if (func === "balance") return units(0n);
    return func === "state" ? simulated(state(address, it.balance, it.balance < asked.amount ? 0 : 1)) : undefined;
  };
  await connectOwner(page);
  await page.goto(linkTo(asked));
  return it;
}

const payButton = (page: Page) => page.getByRole("button", { name: "Pay 25 XLM" });
const again = (page: Page) => page.getByRole("button", { name: "Prepare another payment" });
const unread = (page: Page) => page.getByText("The most recent transactions of this address could not be read here");
const accept = (page: Page) => page.getByRole("button", { name: "Show the address without a check" }).click({ timeout: 20_000 });

test("a history that cannot be read is not taken for an address never paid, until it can", async ({ page }) => {
  test.slow();
  const it = await openAddress(page, { events: paidAndUsed("a"), answers: 0 });
  await expect(unread(page)).toBeVisible();
  await expect(page.getByRole("link", { name: "View the address in the explorer" })).toBeVisible();
  await expect(again(page)).toBeVisible({ timeout: 20_000 });
  await expect(payButton(page)).toHaveCount(0);
  await checkPage(page);

  // The next normal reading tries again, and what it finds needs its own choice.
  await again(page).click();
  await accept(page);
  await expect(payButton(page)).toBeVisible();
  it.answers = Infinity;
  await expect(page.getByRole("heading", { name: "Call made" })).toBeVisible();
  await expect(unread(page)).toHaveCount(0);
  await expect(again(page)).toBeVisible();
  await expect(payButton(page)).toHaveCount(0);
  // Once read, it is not asked for at each reading of the state.
  const { asked } = it;
  await page.waitForTimeout(11_000);
  expect(it.asked).toBe(asked);
});

test("too many events are not asked for again and again", async ({ page }) => {
  const it = await openAddress(page, { events: Array.from({ length: 3_000 }, () => paidAndUsed("a")).flat() });
  await expect(unread(page)).toBeVisible();
  await page.waitForTimeout(11_000);
  expect(it.asked).toBe(6);
});

test("an address paid and used between two readings is not paid again by mistake", async ({ page }) => {
  test.slow();
  const it = await openAddress(page);
  await accept(page);
  // Another tab pays, then triggers: the balance is the same as before.
  it.events = paidAndUsed("a");
  await payButton(page).click();
  await expect(page.getByText("The address changed in the meantime")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Call made" })).toBeVisible();
  await expect(payButton(page)).toHaveCount(0);
  expect(it.sent).toBe(0);

  // The choice to pay again only covers what was known then.
  await again(page).click();
  it.events = [...it.events, ...paidAndUsed("b")];
  await payButton(page).click();
  await expect(page.getByText("The address changed in the meantime")).toBeVisible();
  expect(it.sent).toBe(0);
  await again(page).click();
  await payButton(page).click();
  await expect(page.getByRole("heading", { name: "Paid: the call can be made" })).toBeVisible();
  expect(it.sent).toBe(1);
});

test("one unit sent by a stranger does not hide that a permanent address was paid", async ({ page }) => {
  test.slow();
  const it = await openAddress(page, { balance: 1n, events: [...paidAndUsed("a"), happened("transfer", "c0".repeat(32))] });
  await expect(page.getByRole("heading", { name: "Call made" })).toBeVisible();
  await expect(page.getByText("Partly paid: 0.0000001 of 25 XLM.")).toBeVisible();
  await expect(again(page)).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("button", { name: /^Pay / })).toHaveCount(0);

  // The same when no event tells why the money left.
  [it.balance, it.events] = [250_000_000n, []];
  await page.reload();
  await expect(page.getByRole("heading", { name: "Paid: the call can be made" })).toBeVisible();
  it.balance = 0n;
  await expect(page.getByText("Already paid? You have nothing more to do.")).toBeVisible({ timeout: 20_000 });
  it.balance = 1n;
  await expect(page.getByRole("heading", { name: "Partly paid: 0.0000001 of 25 XLM" })).toBeVisible();
  await expect(again(page)).toBeVisible();
  await expect(page.getByRole("button", { name: /^Pay / })).toHaveCount(0);
});

test("a payment that failed is said to have failed, even if someone else pays the permanent address", async ({ page }) => {
  const it = await openAddress(page, { overtaken: true });
  await accept(page);
  await payButton(page).click();
  await expect(page.getByRole("heading", { name: "Paid: the call can be made" })).toBeVisible();
  await expect(page.locator(".notice.bad")).toContainText("The transaction failed");
  await expect(page.getByText("Already done")).toHaveCount(0);
  expect(it.sent).toBe(1);
});

test("a history that fails just before the payment takes one more click, not more", async ({ page }) => {
  test.slow();
  const it = await openAddress(page);
  await accept(page);
  it.answers = 0;
  await payButton(page).click();
  await expect(page.getByText("The recent transactions could not be read")).toBeVisible();
  await expect(payButton(page)).toHaveCount(0);
  expect(it.sent).toBe(0);
  await again(page).click();
  await payButton(page).click();
  await expect(page.getByRole("heading", { name: "Paid: the call can be made" })).toBeVisible();
  expect(it.sent).toBe(1);
});

test("a one-time address works without its history", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", ({ message }) => errors.push(message));
  const it = await openAddress(page, { answers: 0 }, true);
  await accept(page);
  await expect(payButton(page)).toBeVisible();
  await expect(unread(page)).toHaveCount(0);
  await page.waitForTimeout(6_000);
  expect(it.asked).toBe(1);
  expect(errors).toEqual([]);
});

test("the missing part of a payment is sent once", async ({ page }) => {
  const it = await openAddress(page, { balance: 100_000_000n }, true);
  await accept(page);
  await page.getByRole("button", { name: "Pay 15 XLM" }).click();
  await expect(page.getByRole("heading", { name: "Paid: the call can be made" })).toBeVisible();
  expect(it.sent).toBe(1);
});
