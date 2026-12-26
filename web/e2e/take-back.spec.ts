/** The refund account takes its money back before any call is made. */
import { Address, Keypair, nativeToScVal, TransactionBuilder, xdr, type Transaction } from "@stellar/stellar-sdk";
import { expect, test, type Page } from "@playwright/test";
import { deriveAddress, TESTNET } from "sendrun";
import { hashOf } from "../../sdk/test/codec.ts";
import { call, linkTo, simulated, state, units, XLM } from "./invented.ts";
import { RECORDING, World, type Answer } from "./world.ts";

test.skip(RECORDING, "these tests invent answers");

const USDC = TESTNET.tokens.USDC.address;
/** Public on purpose: it only exists in these tests. */
const OWNER = Keypair.fromRawEd25519Seed(new Uint8Array(32).fill(19));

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

/** Arguments of the `take` that a transaction asks for: the call, then the token. */
function argumentsOf(transaction: string): xdr.ScVal[] {
  const [operation] = (TransactionBuilder.fromXdr(transaction, TESTNET.passphrase) as Transaction).operations;
  if (operation?.type !== "invokeHostFunction" || operation.func.type !== "hostFunctionTypeInvokeContract") throw new Error("not a contract call");
  return [...operation.func.invokeContract.args];
}

const tokenOf = (transaction: string): string => Address.fromScVal(argumentsOf(transaction)[1]!).toString();

const ACCOUNT_KEY = xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId: OWNER.xdrPublicKey() })).toXdr("base64");

const accountEntry = (sequence: number): Answer => {
  const entry = xdr.LedgerEntryData.account(
    new xdr.AccountEntry({
      accountId: OWNER.xdrPublicKey(),
      balance: 10n ** 11n,
      seqNum: BigInt(sequence),
      numSubEntries: 0,
      inflationDest: null,
      flags: 0,
      homeDomain: "",
      thresholds: new Uint8Array([1, 0, 0, 0]),
      signers: [],
      ext: xdr.AccountEntryExt.v0(),
    }),
  );
  return { jsonrpc: "2.0", result: { latestLedger: 20_000, entries: [{ key: ACCOUNT_KEY, xdr: entry.toXdr("base64"), lastModifiedLedgerSeq: 1 }] } };
};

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
    const invocation = (contract: string, args: xdr.ScVal[], inside: xdr.SorobanAuthorizedInvocation[]) =>
      new xdr.SorobanAuthorizedInvocation({
        function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(new xdr.InvokeContractArgs({ contractAddress: new Address(contract).toScAddress(), functionName: "take", args })),
        subInvocations: inside,
      });
    const entry = new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
      rootInvocation: invocation(TESTNET.factory, argumentsOf(transaction), [invocation(address, [new Address(token).toScVal()], [])]),
    });
    const { result } = simulated(nativeToScVal(ledger.held.get(token) ?? 0n, { type: "i128" }).toXdr("base64")) as { result: { results: object[] } };
    const resources = new xdr.SorobanResources({ footprint: new xdr.LedgerFootprint({ readOnly: [], readWrite: [] }), instructions: 1, diskReadBytes: 0, writeBytes: 0 });
    const transactionData = new xdr.SorobanTransactionData({ ext: xdr.SorobanTransactionDataExt.v0(), resources, resourceFee: 1n }).toXdr("base64");
    return { jsonrpc: "2.0", result: { ...result, transactionData, results: [{ ...result.results[0], auth: [entry.toXdr("base64")] }] } };
  };

  world.intercept = async (method, _answer, func, params) => {
    if (method === "getLedgerEntries" && JSON.stringify(params).includes(ACCOUNT_KEY)) return accountEntry(envelopes.size + 1);
    if (method === "sendTransaction") {
      const transaction = String(params.transaction);
      const hash = hashOf(transaction);
      ledger.sent.push(hash);
      envelopes.set(hash, transaction);
      ledger.held.set(tokenOf(transaction), 0n);
      return ledger.silent ? undefined : { jsonrpc: "2.0", result: { status: "PENDING", hash, latestLedger: 20_000, latestLedgerCloseTime: String(world.now) } };
    }
    if (method === "getTransaction") {
      const envelopeXdr = envelopes.get(String(params.hash));
      if (ledger.silent || envelopeXdr === undefined) return undefined;
      await ledger.hold;
      const resultXdr = xdr.TransactionResult.fromJson({ fee_charged: "100", result: { tx_success: [] }, ext: "v0" }).toXdr("base64");
      const resultMetaXdr = xdr.TransactionMeta.fromJson({ v0: [] }).toXdr("base64");
      return { jsonrpc: "2.0", result: { status: "SUCCESS", latestLedger: 20_000, latestLedgerCloseTime: String(world.now), oldestLedger: 1, oldestLedgerCloseTime: "1", ledger: 20_000, createdAt: String(world.now), applicationOrder: 1, feeBump: false, envelopeXdr, resultXdr, resultMetaXdr } };
    }
    if (method !== "simulateTransaction") return undefined;
    if (func === "take") return take(String(params.transaction));
    if (!ledger.silent) shown = new Map(ledger.held);
    if (func === "state") return simulated(state(address, shown.get(XLM) ?? 0n, 0));
    return func === "balance" ? units(shown.get(USDC) ?? 0n) : undefined;
  };
  await page.addInitScript((secret) => {
    localStorage.setItem("sendrun.test-key", secret);
    localStorage.setItem("sendrun.account", "test");
  }, OWNER.secret());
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
