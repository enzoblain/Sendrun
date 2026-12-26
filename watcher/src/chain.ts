import { deriveAddress, type Call, type CallState, type Network, type Outcome } from "sendrun";

/** A payment seen in the events: some address received some token. */
export interface Payment {
  readonly address: string;
  readonly token: string;
}

export interface Received extends Payment {
  /** Ledger of the payment. */
  readonly ledger: number;
}

/** The payments of some ledgers. */
export interface PaymentPage {
  readonly payments: readonly Received[];
  /** Last ledger read entirely: where to resume is the next one. */
  readonly through: number;
}

/** What an address holds now. */
export interface Holding {
  /** Zero if it holds nothing, or if the token is not a classic asset. */
  readonly balance: bigint;
  /** Another contract than a Sendrun relay is there: it can never be ours. */
  readonly foreign: boolean;
  /** The call, when the relay is already deployed there and stores it. */
  readonly call?: Call;
}

/** A fee paid by the watcher's account. */
export interface PastFee {
  /** Unix time in milliseconds. */
  readonly time: number;
  /** In stroops. */
  readonly fee: bigint;
  /** What it paid for, if it was a `run`. A failed one does not tell its outcome. */
  readonly run?: { readonly address: string; readonly target: string; readonly outcome?: Outcome };
}

/** What became of a transaction. */
export type Receipt =
  /** Without `outcome`, the server did not give what the transaction returned. */
  | { readonly status: "done"; readonly hash: string; readonly fee: bigint; readonly outcome?: Outcome }
  /** It landed, failed, and still cost its fee. */
  | { readonly status: "failed"; readonly hash: string; readonly fee: bigint }
  /** It never landed and cost nothing. */
  | { readonly status: "dropped"; readonly hash: string; readonly reason: string }
  /** The server stopped answering: it may have landed. */
  | { readonly status: "unknown"; readonly hash: string };

/** A `run` that succeeds in simulation, ready to send. */
export interface Attempt {
  /** The most it can cost, in stroops. */
  readonly fee: bigint;
  readonly outcome: Outcome;
  /** Sends it and waits for its end. Never throws for the network. */
  send(): Promise<Receipt>;
}

/**
 * All the watcher needs from the network. Every method but `send` can throw a
 * `SendrunError`, with `NETWORK` when the server is at fault.
 */
export interface Chain {
  /**
   * The ledgers whose events the server still has, and when the latest one was
   * closed, in milliseconds.
   */
  range(): Promise<{ readonly oldest: number; readonly latest: number; readonly time: number }>;
  /**
   * Payments received by contract addresses, between two ledgers included. It
   * can stop earlier, but always reads one ledger at least.
   */
  payments(from: number, to: number): Promise<PaymentPage>;
  /** In the order of `payments`, which must hold at most `MAX_HOLDINGS`. */
  holdings(payments: readonly Payment[]): Promise<readonly Holding[]>;
  /**
   * Calls announced for these addresses, at most `MAX_LOOKUP`, between two
   * ledgers included. `null`: announced, but not readable as a call.
   */
  announced(addresses: readonly string[], from: number, to: number): Promise<ReadonlyMap<string, Call | null>>;
  /** Simulates `run`, and fails with the reason when it would fail. */
  prepare(call: Call): Promise<Attempt>;
  state(call: Call): Promise<CallState>;
  /** Fees paid by the watcher's account since a time in milliseconds. */
  fees(since: number): Promise<readonly PastFee[]>;
}

/** The network reads at most 200 entries at once, two per address. */
export const MAX_HOLDINGS = 100;
/** Five filters of five topics, the limit of an event request. */
export const MAX_LOOKUP = 25;
/** Ledgers that one event request can go through. */
export const LOOKUP_LEDGERS = 10_000;

/** Contracts that a call uses, as one name: the unit of the budget per target. */
export const targetOf = (call: Call): string => [...new Set(call.steps.map(({ to }) => to))].sort().join("+");

/**
 * The address of a call that exists already. Its date is not compared with a
 * clock: the local one can be wrong, and the wait only shrinks, so an address
 * given once stays valid.
 *
 * @throws SendrunError if the call is malformed
 */
export const addressOf = (call: Call, network: Network): string => deriveAddress(call, network, call.until);

/**
 * Wait before the server is asked again: 5 s, twice as long after each failure,
 * five minutes at most.
 *
 * @param failed failures in a row, one at least
 * @returns milliseconds
 */
export const waitAfter = (failed: number): number => Math.min(300_000, 5_000 * 2 ** (failed - 1));

/** Time, replaced in tests. */
export interface Clock {
  /** Unix time in milliseconds. */
  now(): number;
  /** Resolves after `ms`, or earlier when the watcher is asked to stop. */
  sleep(ms: number): Promise<void>;
}
