import type { Block } from "./budget.ts";
import { HOUR } from "./entry.ts";
import type { Log } from "./log.ts";

/** Lines of the same kind in a round, so that a flood cannot fill the logs. */
const MAX_LINES = 5;

/** What the watcher says, without letting a flood fill the logs. */
export class Journal {
  readonly #log: Log;
  readonly #now: () => number;
  /** Limits already reported, until they free up. */
  readonly #reported = new Map<string, number>();
  #lines = new Map<string, number>();
  /**
   * Paid addresses without a known call. Most have nothing to do with Sendrun,
   * so they are counted rather than listed.
   */
  unknown = { small: 0, silent: 0 };
  #nextSummary = 0;

  constructor(log: Log, now: () => number) {
    this.#log = log;
    this.#now = now;
  }

  /** Each kind of line is limited per round: the count starts again. */
  startRound(): void {
    this.#lines = new Map();
  }

  /** Says how many lines the limit left out. */
  endRound(): void {
    for (const [kind, count] of this.#lines) if (count > MAX_LINES) this.#log(`${count - MAX_LINES} more: ${kind}`);
  }

  /** Once all is read, then every hour if there is something new. */
  summarize(): void {
    const { small, silent } = this.unknown;
    const now = this.#now();
    if (small + silent === 0 || now < this.#nextSummary) return;
    this.#log(`other paid addresses, mostly unrelated to Sendrun: ${silent} without an announced call, ${small} worth too little. If one is yours, give its call with --call`);
    this.unknown = { small: 0, silent: 0 };
    this.#nextSummary = now + HOUR;
  }

  /** Tells once that a limit is reached. */
  report({ limit, subject, until }: Block): void {
    const key = `${limit} ${subject ?? ""}`;
    const now = this.#now();
    for (const [name, end] of this.#reported) if (end <= now) this.#reported.delete(name);
    if (this.#reported.has(key)) return;
    this.#reported.set(key, until);
    const what = { total: "the budget", refunds: "the budget for refunds", target: `the budget of target ${subject}`, address: `the budget of address ${subject}` }[limit];
    this.#log(`${what} is spent for now: still watching, spending again from ${new Date(until).toISOString()}. Anyone else can trigger meanwhile`);
  }

  /** Repeated messages are counted beyond the first ones of a round. */
  say(kind: string, line: string): void {
    const count = (this.#lines.get(kind) ?? 0) + 1;
    this.#lines.set(kind, count);
    if (count <= MAX_LINES) this.#log(`${kind}: ${line}`);
  }
}
