/** A server whose answers are made up, for what testnet cannot be asked to do. */
import { Address, nativeToScVal, StrKey } from "@stellar/stellar-sdk";
import type { Page } from "@playwright/test";
import { callToLink, deriveAddress, TESTNET, type Call } from "sendrun";
import { SAMPLE_CONTRACT } from "../src/samples.ts";
import { World, type Answer } from "./world.ts";

export const ACCOUNT = "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H";
export const TOKEN = StrKey.encodeContract(new Uint8Array(32).fill(9));
export const XLM = TESTNET.tokens.XLM.address;

/** What the page says next to the traces of a call: they prove no payment. */
export const ONLY_CONTRACT = "For the merchant: only your contract tells if you were paid. Compare the contract, the invoice and the amount with yours.";

export const state = (at: string, balance: bigint, status: number): string =>
  nativeToScVal({ at: Address.fromString(at), balance, status }, { type: { at: ["symbol", "address"], balance: ["symbol", "i128"], status: ["symbol", "u32"] } }).toXdr("base64");
export const simulated = (value: string): Answer => ({ jsonrpc: "2.0", result: { latestLedger: 1, transactionData: "", minResourceFee: "1", events: [], results: [{ auth: [], xdr: value }] } });
/** A balance, in raw units. */
export const units = (balance: bigint): Answer => simulated(nativeToScVal(balance, { type: "i128" }).toXdr("base64"));
export const HEALTHY: Answer = { jsonrpc: "2.0", result: { status: "healthy", latestLedger: 20_000, oldestLedger: 1, ledgerRetentionWindow: 20_000 } };
/** No trace of a transaction, on a network that has reached this time and keeps what followed `oldest`. */
export const expiredAt = (time: number, oldest = 1): Answer => ({ jsonrpc: "2.0", result: { status: "NOT_FOUND", latestLedger: 20_000, latestLedgerCloseTime: String(time), oldestLedger: 1, oldestLedgerCloseTime: String(oldest) } });

export const call = (terms: Partial<Call> = {}): Call => ({
  token: TOKEN,
  amount: 250_000_000n,
  steps: [{ to: SAMPLE_CONTRACT, func: "pay_plain", args: [], auth: [] }],
  once: true,
  until: BigInt(Math.floor(Date.now() / 1_000) + 86_400),
  refund: ACCOUNT,
  salt: new Uint8Array(32),
  ...terms,
});

export const linkTo = (asked: Call): string => callToLink("http://localhost:4173/Sendrun/", asked);

/** A server that knows a token and an address, and nothing else. */
export async function openCall(page: Page, asked: Call, token: { symbol: string; decimals: number }, held: { balance?: bigint; usdc?: bigint; status?: number } = {}): Promise<string> {
  const address = deriveAddress(asked, TESTNET);
  const world = new World("invoice-xlm");
  await world.attach(page, { answers: false });
  world.intercept = (method, _answer, func) => {
    if (method !== "simulateTransaction") return undefined;
    if (func === "symbol") return simulated(nativeToScVal(token.symbol).toXdr("base64"));
    if (func === "decimals") return simulated(nativeToScVal(token.decimals, { type: "u32" }).toXdr("base64"));
    if (func === "balance") return units(held.usdc ?? 0n);
    return func === "state" ? simulated(state(address, held.balance ?? 0n, held.status ?? 0)) : undefined;
  };
  await page.goto(linkTo(asked));
  return address;
}

/** Gives the refund address, then goes on without a check: this server cannot make one. */
export async function showAddress(page: Page): Promise<void> {
  await page.getByLabel("Where should a refund go?").fill(ACCOUNT);
  await page.getByRole("button", { name: "Show the address to pay" }).click();
  await page.getByRole("button", { name: "Show the address without a check" }).click();
}

/** An event of the history: `ran` or `refunded` of the address, or a transfer to it. */
export const happened = (name: "ran" | "refunded" | "transfer", hash: string) => ({
  type: "contract", ledger: 1, ledgerClosedAt: "2026-12-25T12:00:00Z", contractId: TOKEN, id: hash, operationIndex: 0, transactionIndex: 0,
  inSuccessfulContractCall: true, txHash: hash, topic: [nativeToScVal(name, { type: "symbol" }).toXdr("base64")], value: nativeToScVal(1).toXdr("base64"),
});

/** Answers `getEvents` page by page, oldest first, like the real server. */
export function pageOf(events: readonly object[], params: Record<string, unknown>): Answer {
  const { limit, cursor } = params.pagination as { limit: number; cursor?: string };
  const start = Number(cursor ?? 0);
  const page = events.slice(start, start + limit);
  return { jsonrpc: "2.0", result: { events: page, latestLedger: 20_000, cursor: String(start + page.length) } };
}

const FAILURE: Answer = { jsonrpc: "2.0", result: { latestLedger: 1, error: "HostError: Error(Contract, #5)", events: [] } };

/** A server on which the call fails, as once its invoice was paid elsewhere. */
export async function openFailing(page: Page, asked: Call, held: { balance?: bigint; events?: object[] } = {}): Promise<World> {
  const address = deriveAddress(asked, TESTNET);
  const world = new World("invoice-xlm");
  await world.attach(page, { answers: false });
  world.intercept = (method, _answer, func) => {
    if (method === "getHealth") return HEALTHY;
    if (method === "getEvents") return { jsonrpc: "2.0", result: { events: held.events ?? [], latestLedger: 20_000, cursor: "" } };
    if (method !== "simulateTransaction") return undefined;
    if (func === "state") return simulated(state(address, held.balance ?? 0n, 0));
    if (func === "balance") return units(10n ** 15n);
    return FAILURE;
  };
  await page.goto(linkTo(asked));
  return world;
}

/** A payment sent from this browser, whose answer never came. */
export async function rememberPayment(page: Page, address: string, world: World): Promise<void> {
  const record = JSON.stringify({ hash: "ab".repeat(32), expires: world.now + 3_600 });
  await page.evaluate(([key, value]) => localStorage.setItem(key!, value!), [`sendrun.sent.${address}`, record]);
}

/** Runs in the page: a browser that refuses to store anything. */
export function keepNothing(): void {
  Storage.prototype.setItem = () => {
    throw new DOMException("full", "QuotaExceededError");
  };
}
