/** A payer without an account, whose payment the merchant cannot see before they get its link. */
import { nativeToScVal, scValToNative } from "@stellar/stellar-sdk";
import { expect, test, type Page } from "@playwright/test";
import { callFromLink, deriveAddress, TESTNET, type Call } from "sendrun";
import { hashOf } from "../../sdk/test/codec.ts";
import { ACCOUNT, call, linkTo, showAddress, simulated, state, units, XLM } from "./invented.ts";
import { accountEntry, argumentsOf, connectOwner, landed, OWNER, prepared, taken } from "./signing.ts";
import { checkPage } from "./steps.ts";
import { RECORDING, World } from "./world.ts";

test.skip(RECORDING, "these tests invent answers");

const AMOUNT = 250_000_000n;

/** What the network holds, shared by the browsers of a test: status by address, and what is there if it is not the usual amount. */
type Paid = Map<string, 0 | 1 | 2 | 3>;

/** Connects a page to that network. Every call it asks about is one of `calls`. */
async function join(page: Page, calls: readonly Call[], paid: Paid, { held, fails = false }: { held?: bigint; fails?: boolean } = {}): Promise<void> {
  const world = new World("invoice-xlm");
  await world.attach(page, { answers: false });
  const envelopes = new Map<string, string>();
  const addressOf = (transaction: string): string => {
    const { refund } = scValToNative(argumentsOf(transaction)[0]!) as Call;
    // The refund address is all that differs between them.
    const found = calls.find((one) => one.refund === refund);
    return deriveAddress(found!, TESTNET);
  };
  world.intercept = (method, _answer, func, params) => {
    const transaction = String(params.transaction);
    if (method === "getLedgerEntries") return accountEntry(params, envelopes.size + 1);
    if (method === "sendTransaction") {
      const hash = hashOf(transaction);
      envelopes.set(hash, transaction);
      paid.set(addressOf(transaction), 2);
      return taken(hash, world.now);
    }
    if (method === "getTransaction") return landed(envelopes.get(String(params.hash))!, world.now);
    if (method !== "simulateTransaction") return undefined;
    if (func === "balance") return units(fails ? 10n ** 15n : 0n);
    if (func === "state") {
      const address = addressOf(transaction);
      const status = paid.get(address) ?? 0;
      return simulated(state(address, held ?? (status === 1 ? AMOUNT : 0n), status));
    }
    if (fails && func !== "run") return { jsonrpc: "2.0", result: { latestLedger: 1, error: "HostError: Error(Contract, #5)", events: [] } };
    if (func !== "run") return undefined;
    const answer = prepared({ to: TESTNET.factory, func, args: argumentsOf(transaction) }, nativeToScVal(1, { type: "u32" }));
    const result = answer.result as { results: { xdr: string }[] };
    // Triggering needs no authorization.
    return { ...answer, result: { ...result, results: [{ ...result.results[0], auth: [] }] } };
  };
}

test("a payer without an account sends the merchant a link that shows the payment and triggers the call", async ({ page, browser }) => {
  // Two visits, each with a check that this server does not answer.
  test.slow();
  const merchants = call({ token: XLM, refund: OWNER.publicKey() });
  const payers = { ...merchants, refund: ACCOUNT };
  const address = deriveAddress(payers, TESTNET);
  const paid: Paid = new Map();
  await join(page, [merchants, payers], paid);
  await page.goto(linkTo(merchants));
  await showAddress(page);
  await expect(page.locator("#paid-address")).toHaveText(address);

  // Before the payment: the link, and why the merchant needs it.
  const copy = page.getByRole("button", { name: "Copy payment link" });
  await expect(page.getByText(/They follow another address, and cannot see a payment made here without it/)).toBeVisible();
  await copy.click();
  const link = await page.evaluate(() => navigator.clipboard.readText());
  expect(callFromLink(link)).toEqual(payers);
  await checkPage(page);

  // Paid from a wallet that this page does not know.
  paid.set(address, 1);
  await expect(page.getByRole("heading", { name: "Paid: the call can be made" })).toBeVisible();
  await expect(page.getByText("Send this link to the merchant")).toBeVisible();
  await expect(page.getByText(/sending it is enough: you need no wallet/)).toBeVisible();
  await expect(page.getByText(/The test account that this page can make does it too/)).toBeVisible();
  await expect(page.getByText(/the merchant or a stranger/)).toHaveCount(0);
  await page.evaluate(() => navigator.clipboard.writeText(""));
  await copy.click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(link);
  await checkPage(page);

  // The merchant's own link never shows it, and says what to ask for.
  const context = await browser.newContext({ baseURL: new URL(page.url()).origin });
  const merchant = await context.newPage();
  await connectOwner(merchant);
  await join(merchant, [merchants, payers], paid);
  await merchant.goto(linkTo(merchants));
  await expect(merchant.getByRole("heading", { name: "Waiting for payment" })).toBeVisible();
  await expect(merchant.getByText(/a payer with another refund address pays another address, so ask them for their link/)).toBeVisible();

  // The payer's link does.
  await merchant.goto("about:blank");
  await merchant.goto(link);
  await expect(merchant.getByRole("heading", { name: "Paid: the call can be made" })).toBeVisible();
  await merchant.getByRole("button", { name: "Trigger the call" }).click();
  await expect(merchant.getByRole("heading", { name: "Call made" })).toBeVisible();
  expect(paid.get(address)).toBe(2);
  await expect(page.getByRole("heading", { name: "Call made" })).toBeVisible();
  await context.close();
});

test("a payer finds the link for the merchant again after a reload", async ({ page }) => {
  test.slow();
  const merchants = call({ token: XLM, refund: OWNER.publicKey() });
  const payers = { ...merchants, refund: ACCOUNT };
  const paid: Paid = new Map();
  await join(page, [merchants, payers], paid);
  await page.goto(linkTo(merchants));
  await showAddress(page);
  await expect(page.locator("#paid-address")).toBeVisible();
  await page.reload();
  // The page asks again where refunds go: the link does not wait for the answer.
  await expect(page.getByLabel("Where should a refund go?")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText("Send this link to the merchant")).toBeVisible();
  // Nothing was paid: no sentence says that something was.
  await expect(page.getByText(/cannot see a payment made here without it\. Once the address is paid in full, whoever opens it can trigger the call/)).toBeVisible();
  await expect(page.getByRole("region", { name: "Status" }).getByText(/this payment|what was paid|sending it is enough/)).toHaveCount(0);
  await page.getByRole("button", { name: "Copy payment link" }).click();
  expect(callFromLink(await page.evaluate(() => navigator.clipboard.readText()))).toEqual(payers);
});

const KEEP = "Keep this link while the address holds money";
for (const { title, status, held, fails, says, never } of [
  { title: "a late payment", status: 3, held: AMOUNT, fails: false, says: [KEEP, /^The call can no longer be made\. Whoever opens this link can trigger the refund/], never: /can trigger the call/ },
  { title: "a partial payment", status: 0, held: 50_000_000n, fails: false, says: ["Send this link to the merchant", /The call cannot be made until the rest is paid\. Then, whoever opens it can trigger the call/], never: /sending it is enough/ },
  { title: "a partial payment of a call that fails", status: 0, held: 50_000_000n, fails: true, says: [KEEP, /^The call fails now\. This link is needed to trigger it if it works again/], never: /sending it is enough/ },
  { title: "nothing at a call that fails", status: 0, held: 0n, fails: true, says: [], never: /Send this link|Keep this link/ },
  { title: "nothing after the date", status: 3, held: 0n, fails: false, says: [], never: /Send this link|Keep this link/ },
] as const) {
  test(`${title}, at the address made for a payer: the link comes with a true sentence, or not at all`, async ({ page }) => {
    const asked = call({ token: XLM });
    const address = deriveAddress(asked, TESTNET);
    // The address was made on an earlier visit.
    await page.addInitScript((saved) => localStorage.setItem("sendrun.calls", saved), JSON.stringify([{ link: linkTo(asked), address, title: "Pay 25 XLM", savedAt: 1, replaces: "C" }]));
    await join(page, [asked], new Map([[address, status]]), { held, fails });
    await page.goto(linkTo(asked));
    const region = page.getByRole("region", { name: "Status" });
    if (fails) await expect(page.getByText(/^The call fails when it is simulated: the money/).first()).toBeVisible({ timeout: 20_000 });
    await expect(region.getByRole("heading", { level: 2 })).toBeVisible();
    for (const text of says) await expect(region.getByText(text)).toBeVisible();
    await expect(region.getByRole("button", { name: "Copy payment link" })).toHaveCount(says.length > 0 ? 1 : 0);
    await expect(region.getByText(never)).toHaveCount(0);
  });
}

test("whoever paid a link as it is learns that the merchant may not have it", async ({ page }) => {
  const asked = call({ token: XLM });
  const paid: Paid = new Map();
  await join(page, [asked], paid);
  await page.goto(linkTo(asked));
  await showAddress(page);
  await expect(page.getByText(/Unless the merchant gave you this exact link, send it to them/)).toBeVisible();
  paid.set(deriveAddress(asked, TESTNET), 1);
  await expect(page.getByText("Did you pay here? Send this link to the merchant")).toBeVisible();
  await expect(page.getByRole("button", { name: "Copy payment link" })).toBeVisible();
});
