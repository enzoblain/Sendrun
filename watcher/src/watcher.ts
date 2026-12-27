import type { Call } from "sendrun";
import { waitAfter, type Chain, type Clock } from "./chain.ts";
import { newEntry } from "./entry.ts";
import { Finder } from "./finder.ts";
import { Journal } from "./journal.ts";
import { plain, type Log } from "./log.ts";
import type { Policy } from "./policy.ts";
import { Queue, type Paid } from "./queue.ts";
import { Trigger } from "./trigger.ts";

/** What a watcher runs with: tests give their own chain and clock. */
export interface WatcherOptions {
  readonly chain: Chain;
  readonly clock: Clock;
  readonly log: Log;
  readonly policy: Policy;
  /** Calls given by the operator, with their address. */
  readonly calls?: readonly { readonly address: string; readonly call: Call }[];
  /** How far back to read payments, in milliseconds. Default: all there is. */
  readonly since?: number;
}

/** Between two rounds with nothing to do. */
const INTERVAL = 5_000;
/** Most that "one round then exit" waits in all for errors to pass. */
const PATIENCE = 300_000;

/**
 * Finds paid addresses and triggers them.
 *
 * It has no special right: anyone with the same calls can trigger them, and it only
 * spends its own fees. It keeps nothing on disk. Everything comes from the
 * chain: it starts from the money received, then looks for the call announced
 * for that address, so an announcement that nobody paid is never even read.
 */
export class Watcher {
  readonly #chain: Chain;
  readonly #clock: Clock;
  readonly #log: Log;
  readonly #queue: Queue;
  readonly #journal: Journal;
  readonly #finder: Finder;
  readonly #trigger: Trigger;
  /** The operator said which calls matter: others do not decide how it ends. */
  readonly #given: boolean;
  /** How far the local clock is ahead of the ledgers, in milliseconds. */
  #ahead = 0;
  #stopped = false;

  constructor(options: WatcherOptions) {
    this.#chain = options.chain;
    this.#clock = options.clock;
    this.#log = options.log;
    this.#given = (options.calls ?? []).length > 0;
    this.#queue = new Queue(options.policy.capacity);
    const now = () => this.#now();
    this.#journal = new Journal(options.log, now);
    const shared = { chain: options.chain, log: options.log, policy: options.policy, queue: this.#queue, journal: this.#journal, now, stopped: () => this.#stopped };
    this.#finder = new Finder(shared, options.since);
    this.#trigger = new Trigger(shared);
    this.#queue.add(
      (options.calls ?? []).map(({ address, call }) => ({ ...newEntry({ address, token: call.token, ledger: 0 }, 0n, options.policy, now()), call, pinned: true, due: 0 })),
    );
  }

  /** Addresses in memory. */
  get size(): number {
    return this.#queue.size;
  }

  /** Fees of the last 24 hours, in stroops. */
  get spent(): bigint {
    return this.#trigger.spent;
  }

  /** Finishes the transaction in progress, then returns from `run`. */
  stop(): void {
    this.#stopped = true;
  }

  /**
   * Runs until `stop`, or with `once` until there is nothing left to do now.
   * An error of the network never ends it: it waits longer and longer, five
   * minutes at most.
   *
   * @throws Error with `once`, when a payable address was left undone, or when
   * the network did not answer after waiting `PATIENCE` in all
   */
  async run({ once = false } = {}): Promise<void> {
    let failed = 0;
    let waited = 0;
    while (!this.#stopped) {
      let busy = false;
      try {
        busy = await this.round();
        failed = 0;
      } catch (error) {
        failed++;
        if (once && waited >= PATIENCE) {
          this.#listUndone();
          throw error;
        }
        const wait = waitAfter(failed);
        this.#log(`network trouble, next try in ${wait / 1_000} s: ${plain(error)}`);
        waited += wait;
        await this.#clock.sleep(wait);
        continue;
      }
      if (busy) continue;
      this.#journal.summarize();
      if (!once) {
        await this.#clock.sleep(INTERVAL);
        continue;
      }
      const retries = this.#undone().filter(({ undone }) => undone === "retry");
      if (retries.length === 0 || waited >= PATIENCE) return this.#conclude();
      const next = retries.reduce((least, { due }) => Math.min(least, due), Infinity);
      const wait = Math.min(PATIENCE - waited, Math.max(INTERVAL, next - this.#now()));
      this.#log(`${retries.length} addresses to try again in ${Math.ceil(wait / 1_000)} s`);
      waited += wait;
      await this.#clock.sleep(wait);
    }
  }

  /** What was given by the operator, if anything was, else all that is payable. */
  #undone(): Paid[] {
    return this.#queue.values().filter(({ undone, pinned }) => undone && (pinned || !this.#given));
  }

  #listUndone(): number {
    const left = this.#undone();
    for (const { address, undone } of left) this.#log(`left undone: ${address}, ${undone === "budget" ? "the budget is spent" : "errors did not stop in time"}`);
    return left.length;
  }

  /** @throws Error naming what could have been triggered and was not */
  #conclude(): void {
    const left = this.#listUndone();
    const unread = !this.#given && this.#finder.hasUnread;
    if (unread) this.#log("some payments were not read, for lack of room in memory");
    if (left > 0 || unread) throw new Error(`${left} payable addresses were left undone${unread ? ", and some payments unread" : ""}: see above`);
  }

  /**
   * One bounded amount of work. A step that fails does not prevent the next:
   * known addresses are triggered even if events cannot be read.
   *
   * @returns whether something is left to do now
   * @throws the first error of the network
   */
  async round(): Promise<boolean> {
    this.#journal.startRound();
    // Without it nothing is certain, not even the time.
    const { oldest, latest, time } = await this.#chain.range();
    this.#finder.setRange(oldest, latest);
    this.#ahead = this.#clock.now() - time;
    const errors: unknown[] = [];
    for (const step of [() => this.#trigger.restoreFees(), () => this.#finder.readLive(), () => this.#finder.readPast(), () => this.#finder.search(), () => this.#trigger.trigger()]) {
      try {
        if (!this.#stopped) await step();
      } catch (error) {
        errors.push(error);
      }
    }
    this.#journal.endRound();
    if (errors.length > 0) throw errors[0];
    return this.#busy();
  }

  #busy(): boolean {
    const now = this.#now();
    if (this.#queue.values().some(({ due }) => due <= now)) return true;
    // Without room, payments wait: reading on would only repeat requests.
    if (this.#queue.room() === 0) return false;
    return this.#finder.isBehind();
  }

  /**
   * The time, in milliseconds, by the ledgers: they decide of dates, and a local
   * clock that is wrong would give a new budget.
   */
  #now(): number {
    return this.#clock.now() - this.#ahead;
  }
}
