/** The refund account takes its money back before any call is made. */
import { Address, nativeToScVal } from "@stellar/stellar-sdk";
import { expect, test, type Page } from "@playwright/test";
import { deriveAddress, TESTNET } from "sendrun";
import { hashOf } from "../../sdk/test/codec.ts";
import { call, linkTo, simulated, state, units, XLM } from "./invented.ts";
import { accountEntry, argumentsOf, connectOwner, landed, OWNER, prepared, taken } from "./signing.ts";
import { RECORDING, World, type Answer } from "./world.ts";

test.skip(RECORDING, "these tests invent answers");

const USDC = TESTNET.tokens.USDC.address;
/** An address and the factory's `take`, as far as the page can tell. */
interface Ledger {
  /** What the address holds, by token. */
  readonly held: Map<string, bigint>;
  /** Tokens asked to `take`, one for each transaction that was prepared. */
  readonly prepared: string[];
  /** Hash of each transaction handed to the network, repeats included. */
  readonly sent: string[];
  /** The network works, but its answers about transactions and balances are lost or late. */
  silent: boolean;
  /** Keeps the result of transactions from the page until it resolves. */
  hold: Promise<void>;
}

const tokenOf = (transaction: string): string => Address.fromScVal(argumentsOf(transaction)[1]!).toString();

/** Opens the page of an XLM call as its refund account, with this money at the address. */
async function openAsOwner(page: Page, money: Record<string, bigint>): Promise<Ledger> {
  const asked = call({ token: XLM, refund: OWNER.publicKey() });
  const address = deriveAddress(asked, TESTNET);
  const ledger: Ledger = { held: new Map(Object.entries(money)), prepared: [], sent: [], silent: false, hold: Promise.resolve() };
  /** What the server shows: late while it is silent. */
  let shown = new Map(ledger.held);
  const envelopes = new Map<string, string>();
  const world = new World("invoice-xlm");
  await world.attach(page, { answers: false });

  /** What the factory answers to `take`: all of the token asked, to the refund address. */
  const take = (transaction: string): Answer => {
    const token = tokenOf(transaction);
    ledger.prepared.push(token);
    const inside = { to: address, func: "take", args: [new Address(token).toScVal()] };
    return prepared({ to: TESTNET.factory, func: "take", args: argumentsOf(transaction), inside }, nativeToScVal(ledger.held.get(token) ?? 0n, { type: "i128" }));
  };

  world.intercept = async (method, _answer, func, params) => {
    if (method === "getLedgerEntries") return accountEntry(params, envelopes.size + 1);
    if (method === "sendTransaction") {
      const transaction = String(params.transaction);
      const hash = hashOf(transaction);
      ledger.sent.push(hash);
      envelopes.set(hash, transaction);
      ledger.held.set(tokenOf(transaction), 0n);
      return ledger.silent ? undefined : taken(hash, world.now);
    }
    if (method === "getTransaction") {
      const envelopeXdr = envelopes.get(String(params.hash));
      if (ledger.silent || envelopeXdr === undefined) return undefined;
      await ledger.hold;
      return landed(envelopeXdr, world.now);
    }
    if (method !== "simulateTransaction") return undefined;
    if (func === "take") return take(String(params.transaction));
    if (!ledger.silent) shown = new Map(ledger.held);
    if (func === "state") return simulated(state(address, shown.get(XLM) ?? 0n, 0));
    return func === "balance" ? units(shown.get(USDC) ?? 0n) : undefined;
  };
  await connectOwner(page);
  await page.goto(linkTo(asked));
  return ledger;
}

test("a partial payment is taken back by the refund account", async ({ page }) => {
  const ledger = await openAsOwner(page, { [XLM]: 100_000_000n });
  await expect(page.getByRole("heading", { name: "Partly paid: 10 of 25 XLM" })).toBeVisible();
  await page.getByRole("button", { name: "Take back 10 XLM" }).click();
  await expect(page.getByRole("heading", { name: "Waiting for payment" })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Take back/ })).toHaveCount(0);
  await expect(page.locator(".notice.bad")).toHaveCount(0);
  expect(ledger.prepared).toEqual([XLM]);
  expect(ledger.sent).toHaveLength(1);
});

test("a wrong token is taken back, and the payment stays", async ({ page }) => {
  // Both at once: the token of the call is the one taken if none is named.
  const ledger = await openAsOwner(page, { [XLM]: 100_000_000n, [USDC]: 50_000_000n });
  await expect(page.getByText("The address also holds 5 USDC")).toBeVisible();
  await page.getByRole("button", { name: "Take back 5 USDC" }).click();
  await expect(page.getByText("The money was taken back")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("link", { name: "View the transaction" })).toHaveAttribute("href", new RegExp(`${ledger.sent[0]}$`));
  await expect(page.getByText("The address also holds")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Partly paid: 10 of 25 XLM" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Take back 10 XLM" })).toBeVisible();
  expect(ledger.prepared).toEqual([USDC]);
  expect(Object.fromEntries(ledger.held)).toEqual({ [XLM]: 100_000_000n, [USDC]: 0n });
});

for (const { label, token } of [
  { label: "Take back 10 XLM", token: XLM },
  { label: "Take back 5 USDC", token: USDC },
]) {
  test(`${label}: a double click sends one transaction`, async ({ page }) => {
    const ledger = await openAsOwner(page, { [XLM]: 100_000_000n, [USDC]: 50_000_000n });
    let release = (): void => {};
    ledger.hold = new Promise((resolve) => (release = resolve));
    const button = page.getByRole("button", { name: label });
    await button.dblclick();
    const busy = page.getByRole("button", { name: "Sending…" });
    await expect(busy).toHaveAttribute("aria-busy", "true");
    await busy.click({ force: true });
    // The other one cannot start meanwhile either.
    const other = page.getByRole("button", { name: /^Take back/ });
    await expect(other).toHaveAttribute("aria-disabled", "true");
    await other.click({ force: true });
    release();
    await expect(button).toHaveCount(0);
    await expect(other).not.toHaveAttribute("aria-disabled", "true");
    expect(ledger.prepared).toEqual([token]);
    expect(ledger.sent).toHaveLength(1);
  });

  test(`${label}: a lost answer is looked up, not sent again`, async ({ page }) => {
    // It waits for several readings of the state.
    test.slow();
    const ledger = await openAsOwner(page, { [XLM]: 100_000_000n, [USDC]: 50_000_000n });
    await expect(page.getByRole("button", { name: label })).toBeVisible();
    ledger.silent = true;
    await page.getByRole("button", { name: label }).click();
    const unknown = page.getByText("The result is unknown");
    await expect(unknown).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole("link", { name: "View the transaction" })).toBeVisible();
    // The balance shown is an old one: nothing may be sent because of it.
    await page.waitForTimeout(7_000);
    await expect(unknown).toBeVisible();
    await expect(page.getByRole("button", { name: /^Take back/ })).toHaveCount(0);

    ledger.silent = false;
    await page.getByRole("button", { name: "Look it up now" }).click();
    await expect(unknown).toHaveCount(0, { timeout: 20_000 });
    await expect(page.getByRole("button", { name: /^Take back/ })).toHaveCount(1);
    await expect(page.getByRole("button", { name: label })).toHaveCount(0);
    // The SDK may hand the same signed transaction again: it can only land once.
    expect(ledger.prepared).toEqual([token]);
    expect(new Set(ledger.sent).size).toBe(1);
  });
}
