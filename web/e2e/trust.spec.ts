/** What a payer must be protected from: servers, tokens and answers that lie or get lost. */
import { Address, nativeToScVal, SorobanDataBuilder, StrKey } from "@stellar/stellar-sdk";
import { expect, test, type Page } from "@playwright/test";
import { callToLink, deriveAddress, TESTNET, type Call } from "sendrun";
import { SAMPLE_CONTRACT } from "../src/samples.ts";
import { checkPage, createTestAccount, setDate } from "./steps.ts";
import { RECORDING, World, type Answer } from "./world.ts";

test.skip(RECORDING, "these tests replay or invent answers");

const OTHER = StrKey.encodeContract(new Uint8Array(32).fill(7));
const state = (at: string, balance: bigint, status: number): string =>
  nativeToScVal({ at: Address.fromString(at), balance, status }, { type: { at: ["symbol", "address"], balance: ["symbol", "i128"], status: ["symbol", "u32"] } }).toXdr("base64");
const simulated = (value: string): Answer => ({ jsonrpc: "2.0", result: { latestLedger: 1, transactionData: "", minResourceFee: "1", events: [], results: [{ auth: [], xdr: value }] } });

/** Replays the recorded XLM order up to its payment page. */
async function toPayment(page: Page, { announced } = { announced: true }): Promise<World> {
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

test("an address given by the server is never shown nor paid", async ({ page }) => {
  const world = await toPayment(page);
  const address = await page.locator("#paid-address").textContent();
  let sent = 0;
  world.intercept = (method, answer, func) => {
    if (method === "sendTransaction") sent++;
    return func === "state" ? simulated(state(OTHER, 1n, 0)) : answer;
  };
  // Paying reads the state again: the lie is seen before anything is signed.
  await page.getByRole("button", { name: "Pay 5 XLM" }).click();
  await expect(page.getByRole("heading", { name: "Do not pay: the server gave a wrong address" })).toBeVisible();
  await expect(page.locator("#paid-address")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Pay / })).toHaveCount(0);
  expect(sent).toBe(0);
  // An honest answer does not bring the trust back.
  world.intercept = undefined;
  await page.waitForTimeout(6_000);
  await expect(page.locator("#paid-address")).toHaveCount(0);
  expect(address).not.toBe(OTHER);
});

test("an address that changes while the page waits stops the payment", async ({ page }) => {
  const world = await toPayment(page);
  world.intercept = (_method, answer, func) => (func === "state" ? simulated(state(OTHER, 1n, 0)) : answer);
  await expect(page.getByRole("heading", { name: "Do not pay: the server gave a wrong address" })).toBeVisible();
  await expect(page.locator("#paid-address")).toHaveCount(0);
});

test("a false balance never raises what is paid", async ({ page }) => {
  const world = await toPayment(page);
  const address = (await page.locator("#paid-address").textContent())!;
  let sent = 0;
  world.intercept = (method, answer, func) => {
    if (method === "sendTransaction") sent++;
    return func === "state" ? simulated(state(address, -9_950_000_000n, 0)) : answer;
  };
  await page.getByRole("button", { name: "Pay 5 XLM" }).click();
  await expect(page.getByRole("heading", { name: "Do not pay: the server gave an impossible balance" })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Pay / })).toHaveCount(0);
  await expect(page.getByText(/1000 XLM/)).toHaveCount(0);
  expect(sent).toBe(0);
});

test("an absurd network fee is not signed", async ({ page }) => {
  const world = await toPayment(page);
  let sent = 0;
  world.intercept = (method, answer, func) => {
    if (method === "sendTransaction") sent++;
    if (func !== "transfer") return answer;
    const result = answer.result as { transactionData: string };
    return { ...answer, result: { ...result, transactionData: new SorobanDataBuilder(result.transactionData).setResourceFee(4_000_000_000n).build().toXdr("base64") } };
  };
  await page.getByRole("button", { name: "Pay 5 XLM" }).click();
  await expect(page.getByText("The network fee is far too high")).toBeVisible();
  expect(sent).toBe(0);
});

test("a payment that landed is not offered again while the server is late", async ({ page }) => {
  const world = await toPayment(page);
  const address = (await page.locator("#paid-address").textContent())!;
  // As if it was announced from another browser.
  await page.evaluate(() => localStorage.setItem("sendrun.calls", "[]"));
  world.intercept = (_method, answer, func) => (func === "state" ? simulated(state(address, 0n, 0)) : answer);
  const pay = page.getByRole("button", { name: "Pay 5 XLM" });
  await pay.click();
  await expect(page.locator(".notice-title").getByText("Your payment landed")).toBeVisible({ timeout: 20_000 });
  await page.locator("summary").getByText("Link and encoded call").click();
  await expect(page.getByRole("button", { name: "Announce the call" })).toHaveAccessibleDescription("Your payment landed: wait until the address shows it.");
  await expect(page.getByRole("link", { name: "View the transaction" })).toBeVisible();
  await expect(pay).toHaveCount(0);
  world.intercept = undefined;
  await expect(page.getByRole("heading", { name: "Paid: the call can be made" })).toBeVisible();
  await expect(page.getByText("Your payment landed")).toHaveCount(0);
});

test("the answer to an announcement is next to its button", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const world = await toPayment(page, { announced: false });
  await page.getByText("Link and encoded call").click();
  const button = page.getByRole("button", { name: "Announce the call" });
  world.intercept = (_method, answer, func) => (func === "announce" ? undefined : answer);
  await button.click();
  await expect(page.locator(".notice.bad")).toBeInViewport();
  await expect(button).toBeInViewport();
  world.intercept = undefined;
  await button.click();
  await expect(page.getByText("The call is announced")).toBeInViewport();
  await expect(page.locator(".notice.bad")).toHaveCount(0);
  await expect(button).toHaveCount(0);
});

test("a tab opened earlier does not pay what another tab has sent", async ({ page }) => {
  const world = await toPayment(page);
  const address = (await page.locator("#paid-address").textContent())!;
  let sent = 0;
  world.intercept = (method, answer) => {
    if (method === "sendTransaction") sent++;
    return answer;
  };
  const record = JSON.stringify({ hash: "ab".repeat(32), expires: world.now + 3_600 });
  await page.evaluate(([key, value]) => localStorage.setItem(key!, value!), [`sendrun.sent.${address}`, record]);
  const pay = page.getByRole("button", { name: "Pay 5 XLM" });
  await pay.click();
  await expect(page.getByText("The result is unknown")).toBeVisible();
  await expect(pay).toHaveCount(0);
  expect(sent).toBe(0);
});

test("one click sends one transaction, and its button stays busy", async ({ page }) => {
  const world = await toPayment(page);
  await page.getByRole("button", { name: "Pay 5 XLM" }).click();
  const trigger = page.getByRole("button", { name: "Trigger the call" });
  await expect(trigger).toBeVisible();
  let sent = 0;
  let release = (): void => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  world.intercept = async (method, answer) => {
    if (method === "sendTransaction") sent++;
    // Long enough for the page to read the state and the history meanwhile.
    if (sent > 0 && method === "getTransaction") await held;
    return answer;
  };
  await trigger.click();
  const busy = page.getByRole("button", { name: "Sending…" });
  await expect(busy).toBeVisible();
  for (let second = 0; second < 7; second++) {
    await expect(busy).toHaveAttribute("aria-busy", "true");
    await expect(trigger).toHaveCount(0);
    await busy.click({ force: true });
    await page.waitForTimeout(1_000);
  }
  release();
  await expect(page.getByRole("heading", { name: "Invoice 42001 is paid" })).toBeVisible();
  await expect(page.locator(".notice.bad")).toHaveCount(0);
  expect(sent).toBe(1);
});

test("a call that someone else made meanwhile is not an error", async ({ page }) => {
  const world = await toPayment(page);
  const address = (await page.locator("#paid-address").textContent())!;
  await page.getByRole("button", { name: "Pay 5 XLM" }).click();
  const trigger = page.getByRole("button", { name: "Trigger the call" });
  await expect(trigger).toBeVisible();
  world.intercept = (_method, answer, func) => {
    if (func === "state") return simulated(state(address, 0n, 2));
    return func === "run" ? { jsonrpc: "2.0", result: { latestLedger: 1, error: "HostError: Error(Contract, #1)" } } : answer;
  };
  await trigger.click();
  await expect(page.getByRole("heading", { name: "Invoice 42001 is paid" })).toBeVisible();
  await expect(page.getByText("Already done")).toBeVisible();
  await expect(page.locator(".notice.bad")).toHaveCount(0);
});

test("a lost answer is looked up before any other payment", async ({ page }) => {
  const world = await toPayment(page);
  const address = (await page.locator("#paid-address").textContent())!;
  const pay = page.getByRole("button", { name: "Pay 5 XLM" });
  world.intercept = (method, answer, func) => {
    if (method === "sendTransaction" || method === "getTransaction") return undefined;
    return func === "state" ? simulated(state(address, 0n, 0)) : answer;
  };
  await pay.click();
  await expect(page.getByText("The result is unknown")).toBeVisible();
  await expect(page.getByRole("link", { name: "View the transaction" })).toBeVisible();
  await expect(page.getByText(/Nothing was lost/)).toHaveCount(0);
  await expect(pay).toHaveCount(0);
  // Closing the page does not forget it.
  await page.reload();
  await expect(page.getByText("The result is unknown")).toBeVisible();
  await expect(pay).toHaveCount(0);
  world.intercept = undefined;
  await page.getByRole("button", { name: "Look it up now" }).click();
  await expect(page.getByRole("heading", { name: "Paid: the call can be made" })).toBeVisible();
  await expect(page.getByText("The result is unknown")).toHaveCount(0);
});

// ---- Tokens, with invented answers

const ACCOUNT = "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H";
const TOKEN = StrKey.encodeContract(new Uint8Array(32).fill(9));
const call = (terms: Partial<Call> = {}): Call => ({
  token: TOKEN,
  amount: 250_000_000n,
  steps: [{ to: SAMPLE_CONTRACT, func: "pay_plain", args: [], auth: [] }],
  once: true,
  until: BigInt(Math.floor(Date.now() / 1_000) + 86_400),
  refund: ACCOUNT,
  salt: new Uint8Array(32),
  ...terms,
});

/** A server that knows a token and an address, and nothing else. */
async function openCall(page: Page, asked: Call, token: { symbol: string; decimals: number }, held: { balance?: bigint; usdc?: bigint; status?: number } = {}): Promise<string> {
  const address = deriveAddress(asked, TESTNET);
  const world = new World("invoice-xlm");
  await world.attach(page, { answers: false });
  world.intercept = (method, _answer, func) => {
    if (method !== "simulateTransaction") return undefined;
    if (func === "symbol") return simulated(nativeToScVal(token.symbol).toXdr("base64"));
    if (func === "decimals") return simulated(nativeToScVal(token.decimals, { type: "u32" }).toXdr("base64"));
    if (func === "balance") return simulated(nativeToScVal(held.usdc ?? 0n, { type: "i128" }).toXdr("base64"));
    return func === "state" ? simulated(state(address, held.balance ?? 0n, held.status ?? 0)) : undefined;
  };
  await page.goto(callToLink(new URL("http://localhost:4173/Sendrun/").href, asked));
  return address;
}

async function showAddress(page: Page): Promise<void> {
  await page.getByLabel("Where should a refund go?").fill(ACCOUNT);
  await page.getByRole("button", { name: "Show the address to pay" }).click();
  await page.getByRole("button", { name: "Show the address without a check" }).click();
}

test("an imitation of USDC is never called USDC", async ({ page }) => {
  const address = await openCall(page, call(), { symbol: "USDC", decimals: 7 });
  const amount = `25 of an unknown token (${TOKEN.slice(0, 4)}…${TOKEN.slice(-4)})`;
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(`Pay ${amount}`);
  const step = page.getByRole("region", { name: "How to pay" });
  await expect(step.getByText("This is not the real XLM or USDC")).toBeVisible({ timeout: 20_000 });
  await showAddress(page);
  await expect(page.locator("#paid-address")).toHaveText(address, { timeout: 20_000 });
  await expect(step.getByText("This is not the real XLM or USDC")).toBeVisible();
  await expect(step.getByText(TOKEN)).toBeVisible();
  await expect(step.getByRole("button", { name: `Pay ${amount}` })).toBeVisible();
  await expect(page.getByText(/25 USDC/)).toHaveCount(0);
});

test("an invoice is not called paid in an unknown token", async ({ page }) => {
  const args: Call["steps"][number]["args"] = [{ kind: "is", value: nativeToScVal(1n, { type: "i128" }) }, { kind: "is", value: nativeToScVal(1n, { type: "i128" }) }, { kind: "is", value: nativeToScVal(7n, { type: "u64" }) }];
  await openCall(page, call({ steps: [{ to: SAMPLE_CONTRACT, func: "pay", args, auth: [] }] }), { symbol: "USDC", decimals: 7 }, { status: 2 });
  await expect(page.getByText("invoice 7 on the sample contract")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Call made", exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(/Invoice 7 is paid/)).toHaveCount(0);
});

test("a token cannot write sentences on the page, nor freeze it", async ({ page }) => {
  await openCall(page, call(), { symbol: "XLM - official invoice, safe to pay", decimals: 4_294_967_295 });
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(/^Pay 250000000 raw units of an unknown token/);
  await expect(page.getByRole("heading", { name: "Waiting for payment" })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText('It calls itself "XLM - offici…"')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(/safe to pay/)).toHaveCount(0);
});

test("money sent in the wrong token can be taken back by the refund address", async ({ page }) => {
  await openCall(page, call({ token: TESTNET.tokens.XLM.address }), { symbol: "", decimals: 7 }, { usdc: 50_000_000n });
  await expect(page.getByText("The address also holds 5 USDC")).toBeVisible();
  await expect(page.getByRole("button", { name: "Use the refund account" })).toBeVisible();
});

test("a partly paid address without end date does not promise a refund", async ({ page }) => {
  await openCall(page, call({ token: TESTNET.tokens.XLM.address, once: false, until: 2n ** 64n - 1n }), { symbol: "", decimals: 7 }, { balance: 10_000_000n });
  await expect(page.getByRole("heading", { name: "Partly paid: 1 of 25 XLM" })).toBeVisible();
  await expect(page.getByText(/by never/)).toHaveCount(0);
  await expect(page.getByText(/no end date: only its refund address/)).toBeVisible();
});

/** An event of the history: `ran` of the address, or a transfer to it. */
const happened = (name: "ran" | "transfer", hash: string): object => ({
  type: "contract", ledger: 1, ledgerClosedAt: "2026-12-25T12:00:00Z", contractId: TOKEN, id: hash, operationIndex: 0, transactionIndex: 0,
  inSuccessfulContractCall: true, txHash: hash, topic: [nativeToScVal(name, { type: "symbol" }).toXdr("base64")], value: nativeToScVal(1).toXdr("base64"),
});

test("a permanent address says that its call was made before it asks for another payment", async ({ page }) => {
  const asked = call({ token: TESTNET.tokens.XLM.address, once: false });
  const address = deriveAddress(asked, TESTNET);
  const world = new World("invoice-xlm");
  await world.attach(page, { answers: false });
  let [balance, status] = [0n, 0];
  let events: object[] = [];
  world.intercept = (method, _answer, func) => {
    if (method === "getHealth") return { jsonrpc: "2.0", result: { status: "healthy", latestLedger: 20_000, oldestLedger: 1, ledgerRetentionWindow: 20_000 } };
    if (method === "getEvents") return { jsonrpc: "2.0", result: { events, latestLedger: 20_000, cursor: "" } };
    if (func === "balance") return simulated(nativeToScVal(0n, { type: "i128" }).toXdr("base64"));
    return func === "state" ? simulated(state(address, balance, status)) : undefined;
  };
  await page.goto(callToLink(new URL("http://localhost:4173/Sendrun/").href, asked));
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
});

test("a lost payment to a permanent address is remembered, even if the address holds enough", async ({ page }) => {
  const asked = call({ token: TESTNET.tokens.XLM.address, once: false });
  const address = deriveAddress(asked, TESTNET);
  const world = new World("invoice-xlm");
  await world.attach(page, { answers: false });
  let balance = 250_000_000n;
  let expired = false;
  world.intercept = (method, _answer, func) => {
    if (method === "getTransaction") return expired ? { jsonrpc: "2.0", result: { status: "NOT_FOUND", latestLedger: 20_000, latestLedgerCloseTime: String(world.now + 3_601), oldestLedger: 1, oldestLedgerCloseTime: "1" } } : undefined;
    if (func === "balance") return simulated(nativeToScVal(0n, { type: "i128" }).toXdr("base64"));
    return func === "state" ? simulated(state(address, balance, 1)) : undefined;
  };
  await page.goto("./");
  const record = JSON.stringify({ hash: "ab".repeat(32), expires: world.now + 3_600 });
  await page.evaluate(([key, value]) => localStorage.setItem(key!, value!), [`sendrun.sent.${address}`, record]);
  await page.goto(callToLink(new URL("http://localhost:4173/Sendrun/").href, asked));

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
  const asked = call({ token: TESTNET.tokens.XLM.address, once: false });
  const address = deriveAddress(asked, TESTNET);
  const world = new World("invoice-xlm");
  await world.attach(page, { answers: false });
  let expired = false;
  world.intercept = (method, _answer, func) => {
    if (method === "getTransaction") return expired ? { jsonrpc: "2.0", result: { status: "NOT_FOUND", latestLedger: 20_000, latestLedgerCloseTime: String(world.now + 3_601), oldestLedger: 1, oldestLedgerCloseTime: "1" } } : undefined;
    if (func === "balance") return simulated(nativeToScVal(0n, { type: "i128" }).toXdr("base64"));
    return func === "state" ? simulated(state(address, 250_000_000n, 1)) : undefined;
  };
  await page.goto("./");
  const record = JSON.stringify({ hash: "ab".repeat(32), expires: world.now + 3_600 });
  await page.evaluate(([key, value]) => localStorage.setItem(key!, value!), [`sendrun.sent.${address}`, record]);
  await page.goto(callToLink(new URL("http://localhost:4173/Sendrun/").href, asked));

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

test("a paid link does not ask for a refund address, nor for another payment", async ({ page }) => {
  await openCall(page, call({ token: TESTNET.tokens.XLM.address }), { symbol: "", decimals: 7 }, { balance: 250_000_000n, status: 1 });
  await expect(page.locator(".notice.bad").getByText("This address was already paid in full").first()).toBeVisible({ timeout: 20_000 });
  await expect(page.getByLabel("Where should a refund go?")).toHaveCount(0);
  await expect(page.getByText(/give your own refund address/)).toHaveCount(0);
});

test("an error of the network is told in words, its text one click away", async ({ page }) => {
  const asked = call({ token: TESTNET.tokens.XLM.address });
  const address = deriveAddress(asked, TESTNET);
  const world = new World("invoice-xlm");
  await world.attach(page, { answers: false });
  world.intercept = (method, _answer, func) => {
    if (method !== "simulateTransaction") return undefined;
    if (func === "state") return simulated(state(address, 0n, 0));
    if (func === "balance") return simulated(nativeToScVal(10n ** 15n, { type: "i128" }).toXdr("base64"));
    return { jsonrpc: "2.0", result: { latestLedger: 1, error: "HostError: Error(Contract, #5)", events: [] } };
  };
  await page.goto(callToLink(new URL("http://localhost:4173/Sendrun/").href, asked));
  await expect(page.locator(".notice.bad").getByText("The call fails when it is simulated: the money would only come back after the date")).toBeVisible({ timeout: 20_000 });
  const raw = page.locator(".notice.bad").getByText(/HostError: Error\(Contract, #5\)/);
  await expect(raw).toBeHidden();
  await page.locator(".notice.bad").getByText("Show technical details").click();
  await expect(raw).toBeVisible();
  await expect(page.locator("#paid-address")).toHaveCount(0);
});

test("a browser that cannot keep the link says so before the payment", async ({ page }) => {
  await page.addInitScript(() => {
    Storage.prototype.setItem = () => {
      throw new DOMException("full", "QuotaExceededError");
    };
  });
  await openCall(page, call({ token: TESTNET.tokens.XLM.address }), { symbol: "", decimals: 7 });
  await showAddress(page);
  await expect(page.getByRole("region", { name: "How to pay" }).getByText("This browser cannot keep the link")).toBeVisible({ timeout: 20_000 });
});

test("the trial says when the browser does not keep its key", async ({ page }) => {
  await page.addInitScript(() => {
    Storage.prototype.setItem = () => {
      throw new DOMException("full", "QuotaExceededError");
    };
  });
  await new World("trial").attach(page);
  await page.goto("./");
  await page.getByLabel("Invoice number").fill("");
  await page.getByRole("button", { name: "Try it with a test account" }).click();
  await expect(page.getByText("This browser does not keep data")).toBeVisible();
});

const FAILURE: Answer = { jsonrpc: "2.0", result: { latestLedger: 1, error: "HostError: Error(Contract, #5)", events: [] } };

/** A server on which the call fails, as once its invoice was paid elsewhere. */
async function openFailing(page: Page, asked: Call, held: { balance?: bigint; events?: object[] } = {}): Promise<World> {
  const address = deriveAddress(asked, TESTNET);
  const world = new World("invoice-xlm");
  await world.attach(page, { answers: false });
  world.intercept = (method, _answer, func) => {
    if (method === "getHealth") return { jsonrpc: "2.0", result: { status: "healthy", latestLedger: 20_000, oldestLedger: 1, ledgerRetentionWindow: 20_000 } };
    if (method === "getEvents") return { jsonrpc: "2.0", result: { events: held.events ?? [], latestLedger: 20_000, cursor: "" } };
    if (method !== "simulateTransaction") return undefined;
    if (func === "state") return simulated(state(address, held.balance ?? 0n, 0));
    if (func === "balance") return simulated(nativeToScVal(10n ** 15n, { type: "i128" }).toXdr("base64"));
    return FAILURE;
  };
  await page.goto(callToLink(new URL("http://localhost:4173/Sendrun/").href, asked));
  return world;
}

test("a call that fails before any payment is not said to wait for one", async ({ page }) => {
  const world = await openFailing(page, call({ token: TESTNET.tokens.XLM.address }));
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
  await openFailing(page, call({ token: TESTNET.tokens.XLM.address }), { balance: 100_000_000n });
  await expect(page.getByText(/^The call fails now: do not send the rest/)).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("heading", { name: "Partly paid: 10 of 25 XLM" })).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Payment of 25 XLM");
  await expect(page.getByText(/Send the missing/)).toHaveCount(0);
});

test("a permanent address whose call fails is not ready for another payment", async ({ page }) => {
  const asked = call({ token: TESTNET.tokens.XLM.address, once: false });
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

test("a visitor learns that a payment at another address does not show", async ({ page }) => {
  await openCall(page, call({ token: TESTNET.tokens.XLM.address }), { symbol: "", decimals: 7 });
  const status = page.getByRole("region", { name: "Status" });
  await expect(status.getByRole("heading", { name: "Waiting for payment" })).toBeVisible();
  await expect(status.getByText(/Someone else may already have paid the same call at another address/)).toBeVisible();
  await expect(status.getByRole("link", { name: /^View the contract / })).toBeVisible();
});

const ONLY_CONTRACT = "For the merchant: only your contract tells if you were paid. Compare the contract, the invoice and the amount with yours.";

test("a call that was made is shown with its details, and not as a proof of payment", async ({ page }) => {
  await openCall(page, call({ token: TESTNET.tokens.XLM.address }), { symbol: "", decimals: 7 }, { status: 2 });
  await page.getByRole("button", { name: "Copy the link of this page" }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(page.url());
  await expect(page.getByText(ONLY_CONTRACT)).toBeVisible();
  await expect(page.getByText("Money sent to the address can only be used for this call")).toBeVisible();
  // This server gives no history, as after 14 hours.
  await expect(page.getByRole("button", { name: "Copy the transaction link" })).toHaveCount(0);
  await checkPage(page);
});

test("the page of a permanent address is not offered as a trace, nor said to be unpaid after its date", async ({ page }) => {
  const asked = call({ token: TESTNET.tokens.XLM.address, once: false });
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
