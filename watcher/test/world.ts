/** A chain and a clock that only exist in memory, to replay days in a second. */
import { hash, StrKey } from "@stellar/stellar-sdk";
import { SendrunError, TESTNET, type Call, type CallState, type Outcome } from "sendrun";
import { MAX_HOLDINGS, MAX_LOOKUP, LOOKUP_LEDGERS, targetOf, type Attempt, type Chain, type Clock, type Holding, type PastFee, type Payment, type Receipt } from "../src/chain.ts";
import type { Policy } from "../src/policy.ts";
import { Watcher, type WatcherOptions } from "../src/watcher.ts";

export const XLM = TESTNET.tokens.XLM.address;
export const USDC = TESTNET.tokens.USDC.address;
export const UNIT = 10_000_000n;
export const MINUTE = 60_000;
export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
/** Seven days of ledgers, like the public server. */
const RETENTION = 120_960;
const LEDGER = 5_000;
const START = Date.UTC(2027, 0, 1);

let count = 0;
export const contractId = (): string => StrKey.encodeContract(hash(`contract ${count++}`));
const network = (message: string) => new SendrunError("NETWORK", message);

/** How a target behaves: `trap` passes the simulation and fails on the chain. */
type Behaviour = "ok" | "fail" | "trap" | "breaks the server";

interface Account {
  readonly call: Call;
  balance: bigint;
  done: boolean;
}

export class World implements Chain, Clock {
  /** Time of the ledgers, in milliseconds. */
  time = START;
  /** The server does not answer. */
  down = false;
  /** Fee of a run, in stroops, for the calls it returns something for. */
  feeOf: (call: Call) => bigint = () => 250_000n;
  readonly shop = contractId();
  readonly behaviours = new Map<string, Behaviour>();
  readonly requests = { range: 0, payments: 0, holdings: 0, announced: 0, prepare: 0, state: 0, fees: 0 };
  readonly runs: { address: string; outcome: Outcome | "failed"; time: number }[] = [];
  /** Called once, between the next simulation and its transaction. */
  meanwhile: (() => void) | undefined;
  /** What the next transactions become, when it is not decided by the call. */
  readonly fates: ("dropped" | "unknown")[] = [];
  readonly #accounts = new Map<string, Account>();
  readonly #foreign = new Set<string>();
  readonly #opened = new Map<string, number[]>();
  readonly #payments: (Payment & { ledger: number })[] = [];
  readonly #fees: PastFee[] = [];
  /** Ledgers are closed once read: what comes next is in a later one. */
  #closed = 0;

  /** How far the local clock is ahead of the ledgers. */
  ahead = 0;
  /** No ledger closes any more. */
  halted = false;

  now = (): number => this.time + this.ahead;
  sleep = async (ms: number): Promise<void> => {
    if (this.halted) this.ahead += ms;
    else this.time += ms;
  };

  get ledger(): number {
    return RETENTION * 2 + Math.floor((this.time - START) / LEDGER);
  }
  get seconds(): bigint {
    return BigInt(Math.floor(this.time / 1_000));
  }
  get #next(): number {
    return Math.max(this.ledger, this.#closed + 1);
  }
  get #oldest(): number {
    return this.ledger - RETENTION + 1;
  }

  /** A one-time XLM call of 25 to the shop, due in a day, unless said otherwise. */
  call(changes: Partial<Call> = {}, target = this.shop): { address: string; call: Call } {
    const step = { to: target, func: "pay", args: [{ kind: "payer" }] as const, auth: [] };
    const call: Call = { token: XLM, amount: 25n * UNIT, steps: [step], once: true, until: this.seconds + 86_400n, refund: TESTNET.xlmHolders[0], salt: new Uint8Array(32), ...changes };
    const address = contractId();
    this.#accounts.set(address, { call, balance: 0n, done: false });
    return { address, call };
  }

  announce({ address }: { address: string }): void {
    this.#opened.set(address, [...(this.#opened.get(address) ?? []), this.#next]);
  }

  pay({ address }: { address: string }, amount?: bigint): void {
    const account = this.#accounts.get(address)!;
    account.balance += amount ?? account.call.amount;
    this.#payments.push({ address, token: account.call.token, ledger: this.#next });
  }

  /** Money sent to an ordinary contract. */
  payForeign(): void {
    const address = contractId();
    this.#foreign.add(address);
    this.#payments.push({ address, token: XLM, ledger: this.#next });
  }

  /** An announced and paid address. */
  paid(changes?: Partial<Call>, target?: string): { address: string; call: Call } {
    const it = this.call(changes, target);
    this.announce(it);
    this.pay(it);
    return it;
  }

  balance({ address }: { address: string }): bigint {
    return this.#accounts.get(address)!.balance;
  }
  done({ address }: { address: string }): boolean {
    return this.#accounts.get(address)!.done;
  }
  runsOf({ address }: { address: string }) {
    return this.runs.filter((run) => run.address === address).map(({ outcome }) => outcome);
  }

  /** What the relay does; anyone can call it. */
  run(address: string): Outcome {
    const account = this.#accounts.get(address)!;
    const outcome = this.#expect(account);
    if (outcome === "refunded" || account.call.once) account.balance = 0n;
    else account.balance -= account.call.amount;
    if (outcome === "ran" && account.call.once) account.done = true;
    return outcome;
  }

  #expect({ call, balance, done }: Account): Outcome {
    if (balance === 0n) throw new SendrunError("NOTHING_RECEIVED", "nothing");
    if (done || this.seconds > call.until) return "refunded";
    if (balance < call.amount) throw new SendrunError("NOT_ENOUGH", "not enough");
    const behaviour = this.behaviours.get(call.steps[0]!.to) ?? "ok";
    if (behaviour === "breaks the server") throw network("timeout");
    if (behaviour === "fail") throw new SendrunError("TARGET_FAILED", "invoice cancelled\n\u001b[31mby the shop");
    return "ran";
  }

  async #answer(name: keyof World["requests"]): Promise<void> {
    this.requests[name]++;
    if (this.down) throw network("the server is down");
  }

  async range() {
    await this.#answer("range");
    this.#closed = Math.max(this.#closed, this.ledger);
    return { oldest: this.#oldest, latest: this.ledger, time: this.time };
  }

  async payments(from: number, to: number) {
    await this.#answer("payments");
    if (from < this.#oldest) throw network("startLedger must be within the ledger range");
    const through = Math.min(to, from + 3_999);
    return { payments: this.#payments.filter(({ ledger }) => ledger >= from && ledger <= through), through };
  }

  async holdings(payments: readonly Payment[]): Promise<Holding[]> {
    await this.#answer("holdings");
    if (payments.length > MAX_HOLDINGS) throw network("too many entries");
    return payments.map(({ address, token }) => {
      if (this.#foreign.has(address)) return { balance: UNIT * 100n, foreign: true };
      const { balance, done, call } = this.#accounts.get(address)!;
      return { balance: token === call.token ? balance : 0n, foreign: false, ...(done && { call }) };
    });
  }

  async announced(addresses: readonly string[], from: number, to: number) {
    await this.#answer("announced");
    if (addresses.length > MAX_LOOKUP || to - from >= LOOKUP_LEDGERS || from < this.#oldest) throw network("invalid request");
    const seen = addresses.filter((address) => this.#opened.get(address)?.some((ledger) => ledger >= from && ledger <= to));
    return new Map(seen.map((address) => [address, this.#accounts.get(address)!.call]));
  }

  async state(call: Call): Promise<CallState> {
    await this.#answer("state");
    const [address, { balance, done }] = this.#find(call);
    const status = done ? "done" : this.seconds > call.until ? "expired" : balance >= call.amount ? "ready" : "open";
    return { address, status, balance };
  }

  async prepare(call: Call): Promise<Attempt> {
    await this.#answer("prepare");
    const [address, account] = this.#find(call);
    const outcome = this.#expect(account);
    return { fee: this.feeOf(call), outcome, send: () => this.#send(address, account, outcome) };
  }

  async fees(since: number) {
    await this.#answer("fees");
    return this.#fees.filter(({ time }) => time > since);
  }

  async #send(address: string, { call }: Account, expected: Outcome): Promise<Receipt> {
    const { meanwhile } = this;
    this.meanwhile = undefined;
    meanwhile?.();
    this.time += LEDGER;
    const id = `tx${this.runs.length}`;
    const fate = this.fates.shift();
    if (fate === "dropped") return { status: "dropped", hash: id, reason: "txTooLate" };
    const fee = (this.feeOf(call) * 4n) / 5n;
    let outcome: Outcome | "failed" = "failed";
    if (expected === "refunded" || this.behaviours.get(call.steps[0]!.to) !== "trap") {
      try {
        outcome = this.run(address);
      } catch {
        // Someone else was faster.
      }
    }
    this.runs.push({ address, outcome, time: this.time });
    this.#fees.push({ time: this.time, fee, run: { address, target: targetOf(call), ...(outcome !== "failed" && { outcome }) } });
    if (fate) return { status: fate, hash: id };
    return outcome === "failed" ? { status: "failed", hash: id, fee } : { status: "done", hash: id, fee, outcome };
  }

  #find(call: Call): [string, Account] {
    return [...this.#accounts].find(([, account]) => account.call === call)!;
  }

  /** Everything the watcher's account ever paid. */
  get feesPaid(): bigint {
    return this.#fees.reduce((sum, { fee }) => sum + fee, 0n);
  }
}

const POLICY: Policy = {
  tokens: new Map([
    [XLM, 1],
    [USDC, 2],
  ]),
  minWorth: Number(UNIT),
  maxFee: 2_000_000n,
  maxShare: 0.1,
  limits: { total: 10n * UNIT, refunds: 5n * UNIT, perTarget: 2n * UNIT, perAddress: UNIT / 2n },
  capacity: 5_000,
};

/** A new watcher, which knows nothing but the chain; also its log. */
export function watch(world: World, options: Partial<Omit<WatcherOptions, "policy">> & { policy?: Partial<Policy> } = {}) {
  const lines: string[] = [];
  const { policy, ...rest } = options;
  const watcher = new Watcher({ chain: world, clock: world, log: (line) => lines.push(line), ...rest, policy: { ...POLICY, ...policy } });
  return { watcher, lines };
}

/** Lets it work until some time has passed, then stops it for good. */
export async function runFor(world: World, watcher: Watcher, ms: number): Promise<void> {
  const end = world.time + ms;
  const { sleep } = world;
  world.sleep = async (wait) => {
    await sleep(Math.min(wait, Math.max(0, end - world.time)));
    if (world.time >= end) watcher.stop();
  };
  await watcher.run();
  world.sleep = sleep;
}

/** A watcher that was stopped cannot start again: this one is new each time. */
export const work = async (world: World, ms: number, options?: Parameters<typeof watch>[1]) => {
  const { watcher, lines } = watch(world, options);
  await runFor(world, watcher, ms);
  return { watcher, lines };
};

/** Lets a watcher work until some time has passed, without stopping it. */
export const keep = async (world: World, watcher: Watcher, ms: number) => {
  for (const end = world.time + ms; world.time < end; ) if (!(await watcher.round())) await world.sleep(5_000);
};
