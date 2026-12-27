import { SendrunError, transactionUrl, type Call, type Outcome } from "sendrun";
import { Budget } from "./budget.ts";
import { targetOf, type Attempt, type Chain } from "./chain.ts";
import { beforeDate, byDue, byWorth, hold, HOUR, later, retry, spendsAll, waitForDate, worthOf } from "./entry.ts";
import type { Journal } from "./journal.ts";
import { plain, units, type Log } from "./log.ts";
import type { Policy, Shared } from "./policy.ts";
import { pick, type Paid, type Queue } from "./queue.ts";

/** Least wait for a budget to free up. */
const INTERVAL = 5_000;
/** Addresses simulated in a round, `WIDTH` at a time. */
const TRIES = 12;
const WIDTH = 6;
/** Failures in a row before checking that the server still answers. */
const MAX_TROUBLE = 3;

/** Triggers the addresses of the queue whose call is known, within the budget. */
export class Trigger {
  readonly #chain: Chain;
  readonly #log: Log;
  readonly #policy: Policy;
  readonly #queue: Queue;
  readonly #journal: Journal;
  readonly #now: () => number;
  readonly #stopped: () => boolean;
  readonly #budget: Budget;
  #feesKnown = false;

  constructor(shared: Shared) {
    this.#chain = shared.chain;
    this.#log = shared.log;
    this.#policy = shared.policy;
    this.#queue = shared.queue;
    this.#journal = shared.journal;
    this.#now = shared.now;
    this.#stopped = shared.stopped;
    this.#budget = new Budget(shared.policy.limits, shared.now);
  }

  /** Fees of the last 24 hours, in stroops. */
  get spent(): bigint {
    return this.#budget.spent;
  }

  /** Spends nothing before it knows what was already spent today. */
  async restoreFees(): Promise<void> {
    if (this.#feesKnown) return;
    this.#budget.restore(await this.#chain.fees(this.#budget.since));
    this.#feesKnown = true;
    this.#log(`fees of the last 24 h, read from the chain: ${units(this.#budget.spent)} of ${units(this.#budget.limits.total)} XLM`);
  }

  /** Triggers those that are due, a few at a time. */
  async trigger(): Promise<void> {
    if (!this.#feesKnown) return;
    const now = this.#now();
    const due = this.#queue.values().filter((entry): entry is Paid & { call: Call } => !!entry.call && entry.due <= now);
    if (due.length === 0) return;
    const fresh = due.filter(({ tried }) => !tried);
    // The best paid, the oldest and the retries each have their share.
    const picked = pick([byWorth(fresh), byDue(fresh), byDue(due.filter(({ tried }) => tried))], TRIES) as typeof due;
    const holdings = await this.#chain.holdings(picked);
    const funded = picked.filter((entry, index) => this.#refresh(entry, holdings[index]!.balance));

    const ready: { entry: Paid & { call: Call }; attempt: Attempt }[] = [];
    let trouble = 0;
    for (let index = 0; index < funded.length; index += WIDTH) {
      const group = funded.slice(index, index + WIDTH);
      const attempts = await Promise.all(group.map((entry) => this.#prepare(entry)));
      attempts.forEach((attempt, position) => {
        if (attempt === "trouble") trouble++;
        else if (attempt) {
          trouble = 0;
          ready.push({ entry: group[position]!, attempt });
        }
      });
      if (trouble >= MAX_TROUBLE) trouble = await this.#checkServer();
    }

    for (const [index, { entry, attempt }] of ready.entries()) {
      if (this.#stopped()) return;
      // Every transaction uses the account's next number, and the chain may
      // have moved: only the first simulation is still good.
      const current = index === 0 ? attempt : await this.#prepare(entry);
      if (current === "trouble") trouble++;
      else if (current && !(await this.#send(entry, current))) trouble++;
      if (trouble >= MAX_TROUBLE) trouble = await this.#checkServer();
    }
  }

  /**
   * After several failures in a row, tells a server that is down, which ends
   * the round, from addresses that make it fail, which must not stop the others.
   *
   * @returns the new count of failures
   * @throws SendrunError `NETWORK`
   */
  async #checkServer(): Promise<number> {
    await this.#chain.range();
    return 0;
  }

  /** @returns false when there is nothing to do at this address now */
  #refresh(entry: Paid, balance: bigint): boolean {
    hold(entry, balance, this.#policy);
    if (balance === 0n) return this.#release(entry);
    if (entry.worth >= this.#policy.minWorth) return true;
    this.#journal.say("payment too small to be worth a fee", `${entry.address} holds ${units(balance)}`);
    return this.#release(entry);
  }

  /** Nothing left to do: a new payment brings the address back. */
  #release(entry: Paid): false {
    delete entry.undone;
    if (entry.pinned) Object.assign(entry, { due: this.#now() + HOUR, waiting: true, tried: true });
    else this.#queue.remove(entry);
    return false;
  }

  /** Simulates, and decides what to do of a call that cannot run now. */
  async #prepare(entry: Paid & { call: Call }): Promise<Attempt | "trouble" | undefined> {
    delete entry.undone;
    delete entry.enough;
    try {
      const attempt = await this.#chain.prepare(entry.call);
      return this.#affordable(entry, attempt) ? attempt : undefined;
    } catch (error) {
      const code = error instanceof SendrunError ? error.code : undefined;
      if (code === "NOTHING_RECEIVED") {
        this.#release(entry);
      } else if (code === "NOT_ENOUGH") {
        this.#journal.say("partial payment", `${entry.address} holds ${units(entry.balance)} of ${units(entry.call.amount)}: waits for the rest, or for the date`);
        waitForDate(entry, this.#queue, this.#now());
      } else if (code === "NETWORK" || code === undefined) {
        // Probably the server, but a call can also be made to break it.
        this.#journal.say("no answer", `${entry.address}: ${plain(error)}`);
        retry(entry, this.#now());
        return "trouble";
      } else {
        this.#journal.say("cannot run now", `${entry.address}: ${plain(error)}`);
        later(entry, this.#now());
      }
      return undefined;
    }
  }

  /** Compares a fee with the money it moves, then with the budgets. */
  #affordable(entry: Paid & { call: Call }, { fee, outcome }: Attempt): boolean {
    const { maxFee, maxShare } = this.#policy;
    // A permanent address can run many times on one payment: only what each run
    // is sure to spend counts.
    const movesAll = outcome === "refunded" || spendsAll(entry.call);
    const moved = movesAll ? entry.worth : Math.min(entry.worth, worthOf(entry.token, entry.call.amount, this.#policy));
    if (fee > maxFee || Number(fee) > moved * maxShare) {
      this.#journal.say("fee too high for what it moves", `${entry.address}: ${units(fee)} XLM; anyone else can trigger it`);
      later(entry, this.#now());
      // A target chooses its fee: each new look must cost a payment that would
      // be worth one by itself.
      if (movesAll && fee <= maxFee) entry.enough = Math.max(Number(fee) / maxShare, entry.worth + this.#policy.minWorth);
      return false;
    }
    const block = this.#budget.blocked(this.#expense(entry, fee, outcome));
    if (!block) return true;
    this.#journal.report(block);
    entry.due = beforeDate(entry, this.#now(), Math.max(block.until, this.#now() + INTERVAL));
    entry.undone = "budget";
    // Nobody is to blame for the total: the address keeps its place.
    entry.tried ||= block.limit !== "total";
    return false;
  }

  #expense(entry: Paid & { call: Call }, fee: bigint, outcome: Attempt["outcome"]) {
    return { fee, outcome, address: entry.address, target: targetOf(entry.call) };
  }

  /** @returns false when the network did not take the transaction */
  async #send(entry: Paid & { call: Call }, attempt: Attempt): Promise<boolean> {
    const before = entry.worth;
    // Booked at its highest before anything is sent.
    const settle = this.#budget.book(this.#expense(entry, attempt.fee, attempt.outcome));
    const receipt = await attempt.send();
    entry.tried = true;
    if (receipt.status === "dropped") {
      settle(0n);
      this.#journal.say("not taken by the network", `${entry.address}: ${receipt.reason}`);
      retry(entry, this.#now());
      return false;
    }
    if (receipt.status === "unknown") {
      this.#log(`no news of a transaction for ${entry.address}, its state will tell: ${transactionUrl(receipt.hash)}`);
      retry(entry, this.#now());
      return false;
    }
    settle(receipt.fee);

    if (receipt.status === "done") {
      const what = receipt.outcome === undefined ? "call made or refunded, the server did not say which" : receipt.outcome === "ran" ? "call made" : "refunded";
      this.#log(`${what}: ${entry.address}, fee ${units(receipt.fee)} XLM, ${transactionUrl(receipt.hash)}`);
    }
    await this.#followUp(entry, attempt.outcome, receipt, before);
    return true;
  }

  /** Reads where the address stands after a transaction, ours or another's. */
  async #followUp(entry: Paid & { call: Call }, expected: Outcome, receipt: { status: "done" | "failed"; hash: string; fee: bigint }, before: number): Promise<void> {
    const failed = receipt.status === "failed";
    try {
      const { status, balance } = await this.#chain.state(entry.call);
      hold(entry, balance, this.#policy);
      if (failed) {
        const raced = (status === "done" && expected === "ran") || entry.worth < before;
        this.#log(
          raced
            ? `someone else triggered ${entry.address} first, fee ${units(receipt.fee)} XLM: ${transactionUrl(receipt.hash)}`
            : `failed on the network, to be simulated again: ${entry.address}, fee ${units(receipt.fee)} XLM, ${transactionUrl(receipt.hash)}`,
        );
      }
      if (balance === 0n) return void this.#release(entry);
      // An address whose runs move next to nothing would cost forever.
      const useful = !failed && Number(receipt.fee) <= (before - entry.worth) * this.#policy.maxShare;
      if (!useful) return retry(entry, this.#now(), HOUR);
      entry.failures = 0;
      if (status === "open") waitForDate(entry, this.#queue, this.#now());
      // An excess that could not be delivered with the call.
      else if (status === "done") later(entry, this.#now());
      // Ready again, after those not tried yet.
      else entry.due = this.#now();
    } catch (error) {
      this.#journal.say("no answer", `${entry.address}: ${plain(error)}`);
      retry(entry, this.#now());
    }
  }
}
