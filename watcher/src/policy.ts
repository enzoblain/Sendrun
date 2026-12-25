import type { Limits } from "./budget.ts";
import type { Chain } from "./chain.ts";
import type { Journal } from "./journal.ts";
import type { Log } from "./log.ts";
import type { Queue } from "./queue.ts";

/** What the watcher accepts to do. Amounts are in stroops. */
export interface Policy {
  /**
   * Tokens followed, with what one unit is worth in XLM. It only serves to
   * compare a payment with a fee: keep it below the real price.
   */
  readonly tokens: ReadonlyMap<string, number>;
  /** If given, only calls whose every step uses these contracts are triggered. */
  readonly targets?: ReadonlySet<string>;
  /** Payments worth less are left to others. */
  readonly minWorth: number;
  /** Most that one transaction can cost. */
  readonly maxFee: bigint;
  /** Largest part of the money moved that its fee can be. */
  readonly maxShare: number;
  readonly limits: Limits;
  /** Addresses kept in memory. */
  readonly capacity: number;
}

/** What the parts of the watcher work with. */
export interface Shared {
  readonly chain: Chain;
  readonly log: Log;
  readonly policy: Policy;
  readonly queue: Queue;
  readonly journal: Journal;
  /** The time by the ledgers, in milliseconds. */
  readonly now: () => number;
  /** True once the watcher is asked to stop. */
  readonly stopped: () => boolean;
}
