import type { Outcome } from "sendrun";
import type { PastFee } from "./chain.ts";

/** Limits on what the watcher spends in fees, in stroops, over 24 hours. */
export interface Limits {
  readonly total: bigint;
  /** Part of the total that refunds can use: they bring nothing to a target. */
  readonly refunds: bigint;
  readonly perTarget: bigint;
  readonly perAddress: bigint;
}

export type LimitName = "total" | "refunds" | "target" | "address";

/** What a fee is about to pay for. */
export interface Expense {
  readonly fee: bigint;
  readonly address: string;
  readonly target: string;
  readonly outcome: Outcome;
}

/** Why a fee cannot be paid now. */
export interface Block {
  readonly limit: LimitName;
  /** What the limit is about, when it is not the whole watcher. */
  readonly subject?: string;
  /** When enough will have left the window, in milliseconds. */
  readonly until: number;
}

interface Entry {
  readonly time: number;
  fee: bigint;
  readonly address?: string;
  readonly target?: string;
  readonly outcome?: Outcome;
}

const WINDOW = 86_400_000;

/**
 * Fees over a sliding window of 24 hours. It lives in memory and is rebuilt from
 * the chain at each start, so that restarting does not give a new budget.
 */
export class Budget {
  readonly limits: Limits;
  readonly #now: () => number;
  #entries: Entry[] = [];

  constructor(limits: Limits, now: () => number) {
    this.limits = limits;
    this.#now = now;
  }

  /** Start of the window, in milliseconds. */
  get since(): number {
    return this.#now() - WINDOW;
  }

  /** Fees of the window, in stroops. */
  get spent(): bigint {
    return sum(this.#recent());
  }

  /** Takes over the fees found on the chain. */
  restore(fees: readonly PastFee[]): void {
    this.#entries = fees.map(({ time, fee, run }) => ({ time, fee, ...run })).sort((a, b) => a.time - b.time);
  }

  /**
   * The first limit that this expense would exceed.
   *
   * A target used by a refund and by a run is counted apart: otherwise anyone
   * could use up the budget of an honest shop with refunds to themselves, which
   * cost them almost nothing. A past failure, whose outcome is unknown, counts
   * in both.
   */
  blocked({ fee, address, target, outcome }: Expense): Block | undefined {
    const recent = this.#recent();
    const { total, refunds, perTarget, perAddress } = this.limits;
    const checks: [LimitName, string | undefined, bigint, Entry[]][] = [
      ["address", address, perAddress, recent.filter((entry) => entry.address === address)],
      ["target", target, perTarget, recent.filter((entry) => entry.target === target && (entry.outcome ?? outcome) === outcome)],
      ...(outcome === "refunded" ? [["refunds", undefined, refunds, recent.filter((entry) => entry.address && entry.outcome !== "ran")] as [LimitName, undefined, bigint, Entry[]]] : []),
      ["total", undefined, total, recent],
    ];
    for (const [limit, subject, most, entries] of checks) {
      let left = sum(entries) + fee;
      if (left <= most) continue;
      let until = this.#now() + WINDOW;
      for (const entry of entries) {
        left -= entry.fee;
        if (left <= most) {
          until = entry.time + WINDOW;
          break;
        }
      }
      return { limit, ...(subject !== undefined && { subject }), until };
    }
    return undefined;
  }

  /**
   * Books the most an expense can cost before it is sent.
   *
   * @returns sets the real cost, once known
   */
  book(expense: Expense): (fee: bigint) => void {
    const entry: Entry = { ...expense, time: this.#now() };
    this.#entries.push(entry);
    return (fee) => {
      entry.fee = fee;
    };
  }

  #recent(): Entry[] {
    const { since } = this;
    this.#entries = this.#entries.filter(({ time, fee }) => time > since && fee !== 0n);
    return this.#entries;
  }
}

const sum = (entries: readonly Entry[]): bigint => entries.reduce((total, { fee }) => total + fee, 0n);
