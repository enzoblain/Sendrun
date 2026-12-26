import { Address, Asset, Contract, rpc, StrKey, TransactionBuilder, xdr, type Keypair } from "@stellar/stellar-sdk";
import { callFromScVal, readOutcome, Sendrun, SendrunError, type Call, type CallState, type Network } from "sendrun";
import { amountOf, ask, balanceKey, codeOf, parse, parseEntry, readAddress, readBalance, readInstance, readSymbol } from "./answers.ts";
import {
  addressOf,
  targetOf,
  type Attempt,
  type Chain,
  type Clock,
  type Holding,
  type PastFee,
  type Payment,
  type Received,
  type PaymentPage,
} from "./chain.ts";
import { send } from "./sending.ts";

/** Payments read at once: the server's own maximum. */
const PAGE = 10_000;
/** Ledgers whose payments are read at once, adjusted to what the server takes. */
const MAX_SPAN = 4_000;
const MIN_SPAN = 10;
/** Announcements read at once. An address can be announced any number of times. */
const LOOKUP_PAGE = 100;
/** Past transactions opened at start to know what their fee paid for. */
const MAX_HISTORY = 1_000;
/** Ledgers in 24 hours, with a margin in case they close faster than every 5 s. */
const LEDGERS_PER_DAY = 25_000;
/** Ledgers searched at once for fees: every transaction has one, so more than a few thousand is refused. */
const FEE_LEDGERS = 2_000;
/** The oldest ledgers can leave the server between two requests. */
const EDGE = 20;

/**
 * Not the watcher's clock, whose waits end at once when it is asked to stop: the
 * transaction in progress must still be followed without hammering the server.
 */
const STEADY: Clock = { now: Date.now, sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) };

const text = (value: string): string => xdr.ScVal.scvSymbol(value).toXdr("base64");
const addressText = (value: string): string => new Address(value).toScVal().toXdr("base64");

/** The network, through the SDK and one RPC server. */
export class StellarChain implements Chain {
  readonly #sendrun: Sendrun;
  readonly #server: rpc.Server;
  readonly #network: Network;
  readonly #keys: Keypair;
  readonly #tokens: readonly string[];
  readonly #clock: Clock;
  #relay: string | undefined;
  #span = 1_000;
  /** How far the local clock is ahead of the ledgers, in milliseconds. */
  #ahead = 0;

  /**
   * @param keys the account that pays the fees
   * @param tokens contracts whose payments are followed, five at most
   */
  constructor(options: { network: Network; server: rpc.Server; keys: Keypair; tokens: readonly string[]; clock?: Clock }) {
    this.#network = options.network;
    this.#server = options.server;
    this.#sendrun = new Sendrun(options.network, { server: options.server });
    this.#keys = options.keys;
    this.#tokens = options.tokens;
    this.#clock = options.clock ?? STEADY;
  }

  async range(): Promise<{ oldest: number; latest: number; time: number }> {
    const health = await ask(() => this.#server.getHealth());
    const { oldestLedger, latestLedger } = health;
    // Given by the server, but missing from the library's types.
    const { latestLedgerCloseTime } = health as { latestLedgerCloseTime?: string };
    const time = Number(latestLedgerCloseTime) * 1_000;
    if (!Number.isFinite(time)) throw new SendrunError("NETWORK", "The RPC server does not give the time of its latest ledger");
    this.#ahead = this.#clock.now() - time;
    return { oldest: Math.min(oldestLedger + EDGE, latestLedger), latest: latestLedger, time };
  }

  async payments(from: number, to: number): Promise<PaymentPage> {
    const filters: rpc.Api.EventFilter[] = [
      { type: "contract", contractIds: [...this.#tokens], topics: [[text("transfer"), "*", "*", "*"], [text("mint"), "*", "*"]] },
    ];
    let end = Math.min(to, from + this.#span - 1);
    let page: rpc.Api.RawGetEventsResponse;
    try {
      page = await this.#events({ filters, startLedger: from, endLedger: end + 1, limit: PAGE });
      this.#span = Math.min(MAX_SPAN, this.#span * 2);
    } catch (error) {
      // The server limits the work of a request, which depends on how busy the
      // ledgers are: the same request would fail forever.
      this.#span = Math.max(MIN_SPAN, Math.floor(this.#span / 4));
      throw error;
    }
    const events = [...page.events];
    if (events.length === PAGE) {
      // The last ledger may be cut: it is read again next time, unless it is
      // the only one.
      end = events.at(-1)!.ledger - 1;
      while (end < from && page.events.length === PAGE) {
        const { cursor } = page;
        page = await ask(() => this.#server._getEvents({ filters, cursor, limit: PAGE }));
        events.push(...page.events.filter(({ ledger }) => ledger === from));
        if (page.events.some(({ ledger }) => ledger > from)) break;
      }
      end = Math.max(end, from);
    }
    const payments: Received[] = [];
    for (const { topic = [], contractId, ledger } of events) {
      if (ledger > end) continue;
      const to = readAddress(parse(topic[topic[0] === text("mint") ? 1 : 2]));
      if (to && StrKey.isValidContract(to)) payments.push({ address: to, token: contractId, ledger });
    }
    return { payments, through: end };
  }

  async holdings(payments: readonly Payment[]): Promise<readonly Holding[]> {
    const relay = await this.#relayCode();
    const keys = payments.flatMap(({ address, token }) => [new Contract(address).getFootprint(), balanceKey(token, address)]);
    if (keys.length === 0) return [];
    const { entries = [] } = await ask(() => this.#server._getLedgerEntries(...new Map(keys.map((key) => [key.toXdr("base64"), key])).values()));
    const found = new Map(entries.map(({ key, xdr: value }) => [key, parseEntry(value)]));
    return payments.map(({ address }, index) => {
      const balance = readBalance(found.get(keys[index * 2 + 1]!.toXdr("base64")));
      const instance = readInstance(found.get(keys[index * 2]!.toXdr("base64")));
      if (!instance) return { balance, foreign: false };
      if (codeOf(instance) !== relay) return { balance, foreign: true };
      // Anyone can deploy the relay's code elsewhere with any call inside.
      const call = this.#readCall(address, instance.storage?.find(({ key }) => readSymbol(key) === "call")?.val);
      return { balance, foreign: false, ...(call && { call }) };
    });
  }

  async announced(addresses: readonly string[], from: number, to: number): Promise<ReadonlyMap<string, Call | null>> {
    const found = new Map<string, Call | null>();
    // A full page repeats at least one address, removed before asking again:
    // announcing one address thousands of times cannot hide the others.
    for (let wanted = [...addresses]; wanted.length > 0; wanted = wanted.filter((address) => !found.has(address))) {
      const filters: rpc.Api.EventFilter[] = [];
      for (let index = 0; index < wanted.length; index += 5) {
        const topics = wanted.slice(index, index + 5).map((address) => [text("opened"), addressText(address), "*", "*"]);
        filters.push({ type: "contract", contractIds: [this.#network.factory], topics });
      }
      const { events } = await this.#events({ filters, startLedger: from, endLedger: to + 1, limit: LOOKUP_PAGE });
      const before = found.size;
      for (const { topic = [], value } of events) {
        const address = readAddress(parse(topic[1]));
        if (address && !found.has(address)) found.set(address, this.#readCall(address, parse(value)) ?? null);
      }
      if (events.length < LOOKUP_PAGE || found.size === before) break;
    }
    return found;
  }

  async prepare(call: Call): Promise<Attempt> {
    const { transaction, fee, outcome } = await this.#sendrun.buildRun(call, this.#keys.publicKey());
    return { fee, outcome, send: () => send(transaction, { server: this.#server, keys: this.#keys, clock: this.#clock, now: () => this.#now() }) };
  }

  async state(call: Call): Promise<CallState> {
    return this.#sendrun.readState(call);
  }

  async fees(since: number): Promise<readonly PastFee[]> {
    const { oldest, latest } = await this.range();
    const filters: rpc.Api.EventFilter[] = [
      {
        type: "contract",
        contractIds: [Asset.native().contractId(this.#network.passphrase)],
        topics: [[text("fee"), addressText(this.#keys.publicKey())]],
      },
    ];
    // One transaction has two events: the fee taken, then the part given back.
    const fees = new Map<string, { time: number; fee: bigint }>();
    for (let from = Math.max(oldest, latest - LEDGERS_PER_DAY); from <= latest; from += FEE_LEDGERS) {
      const end = Math.min(latest, from + FEE_LEDGERS - 1);
      // One page is enough: an account hardly lands a transaction per ledger.
      const { events } = await this.#events({ filters, startLedger: from, endLedger: end + 1, limit: PAGE });
      for (const { txHash, ledgerClosedAt, value } of events) {
        const time = Date.parse(ledgerClosedAt);
        if (time > since) fees.set(txHash, { time, fee: (fees.get(txHash)?.fee ?? 0n) + amountOf(value) });
      }
    }

    const past = [...fees].map(([hash, fee]) => ({ hash, ...fee }));
    const opened = past.slice(-MAX_HISTORY);
    const runs = await inTurns(opened, 5, ({ hash }) => this.#readRun(hash));
    return past.map(({ time, fee }, index) => {
      const run = runs[index - (past.length - opened.length)];
      return { time, fee, ...(run && { run }) };
    });
  }

  #now(): number {
    return this.#clock.now() - this.#ahead;
  }

  /** What a past transaction of the account triggered, if anything. */
  async #readRun(hash: string): Promise<PastFee["run"]> {
    const result = await ask(() => this.#server.getTransaction(hash));
    if (result.status === rpc.Api.GetTransactionStatus.NOT_FOUND) return undefined;
    try {
      const transaction = TransactionBuilder.fromXdr(result.envelopeXdr.toXdr("base64"), this.#network.passphrase);
      const [operation] = transaction.operations;
      if (operation?.type !== "invokeHostFunction" || operation.func.type !== "hostFunctionTypeInvokeContract") return undefined;
      const { functionName, args } = operation.func.invokeContract;
      if (functionName.toString() !== "run" || !args[0]) return undefined;
      const call = callFromScVal(args[0]);
      const outcome = result.status === rpc.Api.GetTransactionStatus.SUCCESS ? readOutcome(result.returnValue) : undefined;
      return { address: addressOf(call, this.#network), target: targetOf(call), ...(outcome && { outcome }) };
    } catch {
      // Not a trigger: its fee only counts in the total.
      return undefined;
    }
  }

  /**
   * Events between two ledgers. Behind one address can be several servers: one
   * that does not have the last ledger yet must not make it look empty.
   */
  async #events(request: { filters: rpc.Api.EventFilter[]; startLedger: number; endLedger: number; limit: number }): Promise<rpc.Api.RawGetEventsResponse> {
    const page = await ask(() => this.#server._getEvents(request));
    if (page.latestLedger < request.endLedger - 1) throw new SendrunError("NETWORK", "The RPC server is behind the ledger it announced");
    return page;
  }

  /** The call, only if this address is really its own. */
  #readCall(address: string, value: xdr.ScVal | undefined): Call | undefined {
    if (!value) return undefined;
    try {
      const call = callFromScVal(value);
      return addressOf(call, this.#network) === address ? call : undefined;
    } catch {
      return undefined;
    }
  }

  /** Hash of the relay's code, which the factory keeps forever. */
  async #relayCode(): Promise<string> {
    if (this.#relay) return this.#relay;
    const key = new Contract(this.#network.factory).getFootprint();
    const { entries = [] } = await ask(() => this.#server._getLedgerEntries(key));
    const code = readInstance(entries[0] && parseEntry(entries[0].xdr))?.storage?.find(({ key: name }) => readSymbol(name) === "code")?.val;
    if (code?.type !== "scvBytes") throw new SendrunError("NETWORK", `There is no Sendrun factory at ${this.#network.factory} on this network`);
    this.#relay = Buffer.from(code.bytes.value).toString("hex");
    return this.#relay;
  }
}

/**
 * Applies `work` to every item, `width` at a time, and keeps their order.
 */
async function inTurns<T, R>(items: readonly T[], width: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  for (let index = 0; index < items.length; index += width) {
    results.push(...(await Promise.all(items.slice(index, index + width).map(work))));
  }
  return results;
}
