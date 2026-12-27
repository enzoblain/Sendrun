import type { Call } from "sendrun";
import type { Payment, Received } from "./chain.ts";

/** A paid address the watcher still has something to do for. */
export interface Paid extends Received {
  /** Its last payment, to know whether it can still be read again. */
  ledger: number;
  /** Unknown until its announcement is found. */
  call?: Call;
  /** Given by the operator: never dropped. */
  readonly pinned: boolean;
  /** What it held when last read. */
  balance: bigint;
  /** The same in stroops of XLM, by the configured rates. */
  worth: number;
  /** Not to be looked at before, in milliseconds. */
  due: number;
  /** Has had its chance: only such an address can make room for a new one. */
  tried: boolean;
  /** Waits for more money or for the date: a payment changes that. */
  waiting: boolean;
  /**
   * Could be paid for, but was not: after an error that may pass, or for lack of
   * budget.
   */
  undone?: "retry" | "budget";
  /**
   * Set aside because the fee was too high for what it moves: the worth from
   * which to look at it again, when more money can change that.
   */
  enough?: number;
  /** Failures in a row, for the delay before the next try. */
  failures: number;
  /** Events left to search for the announcement. */
  search?: Search;
}

/** Announcements are searched from the newest ledgers to the oldest. */
export interface Search {
  /** Nothing older is left to read. */
  floor: number;
  /** Newest ledger when it began; undefined between two searches. */
  top?: number;
  /** Block of ledgers to read next. */
  block?: number;
}

/** Only the newest ledgers were searched: its call may be in older ones. */
export const isUnfinished = ({ tried, search }: Paid): boolean => tried && search?.floor === 0;

const keyOf = ({ address, token }: Payment): string => `${address}:${token}`;

/**
 * Paid addresses, in bounded number.
 *
 * An address that was never tried is never dropped: when there is no room, the
 * watcher stops reading payments, which wait on the chain. Only addresses that
 * were tried in vain make room: first those without an announced call, then those
 * whose search only began, the least advanced first, then those whose payment can
 * be read again; among equals, the least paid.
 */
export class Queue {
  readonly #entries = new Map<string, Paid>();
  readonly #capacity: number;

  /** @param capacity does not count the addresses given by the operator */
  constructor(capacity: number) {
    this.#capacity = capacity;
  }

  get size(): number {
    return this.#entries.size;
  }

  get(payment: Payment): Paid | undefined {
    return this.#entries.get(keyOf(payment));
  }

  remove(payment: Payment): void {
    this.#entries.delete(keyOf(payment));
  }

  values(): Paid[] {
    return [...this.#entries.values()];
  }

  /**
   * How many new addresses can enter, by making others leave if needed.
   *
   * Those without an announced call always give their place. Those with one only
   * do when memory holds nearly nothing else: anything else leaves soon by
   * itself, and new payments can wait for that on the chain.
   *
   * @param patient waits for the searches that began to end
   */
  room(patient = false): number {
    const others = this.values().filter(({ pinned }) => !pinned);
    const untried = others.filter((entry) => !entry.tried || (patient && isUnfinished(entry))).length;
    const known = others.filter(({ tried, call }) => tried && call).length;
    const free = Math.max(0, this.#capacity - untried - known);
    return untried === 0 && free < this.#capacity / 20 ? free + known : free;
  }

  /**
   * Adds new addresses, at most `room()`.
   *
   * @param readable payments since this ledger can be read again later
   * @returns the addresses that had to leave
   */
  add(entries: readonly Paid[], readable = 0): Paid[] {
    const others = this.values().filter(({ pinned }) => !pinned);
    const excess = others.length + entries.filter(({ pinned }) => !pinned).length - this.#capacity;
    const rank = (entry: Paid) => (entry.call ? (entry.ledger >= readable ? 2 : 3) : isUnfinished(entry) ? 1 : 0);
    const reached = ({ search }: Paid) => search?.block ?? 0;
    const leaving = excess > 0 ? others.filter(({ tried }) => tried).sort((a, b) => rank(a) - rank(b) || reached(b) - reached(a) || a.worth - b.worth).slice(0, excess) : [];
    for (const entry of leaving) this.remove(entry);
    for (const entry of entries) this.#entries.set(keyOf(entry), entry);
    return leaving;
  }
}

/**
 * Takes up to `count` entries, one from each line in turn, so that no line can
 * keep the others waiting.
 */
export function pick(lines: readonly (readonly Paid[])[], count: number): Paid[] {
  const picked = new Set<Paid>();
  const next = lines.map((line) => line[Symbol.iterator]());
  for (let open = next.length; picked.size < count && open > 0; ) {
    open = 0;
    for (const line of next) {
      if (picked.size === count) break;
      let step = line.next();
      while (!step.done && picked.has(step.value)) step = line.next();
      if (step.done) continue;
      picked.add(step.value);
      open++;
    }
  }
  return [...picked];
}
