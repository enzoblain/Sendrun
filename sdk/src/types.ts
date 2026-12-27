import type { rpc, Transaction } from "@stellar/stellar-sdk";
import type { Call } from "./call.ts";
import type { Finding, RefusalCode, UncheckedCode, WarningCode } from "./errors.ts";
import type { ContractInterface } from "./interface.ts";
import type { KnownToken } from "./network.ts";

/** Where a call stands, read from the factory. */
export interface CallState {
  readonly address: string;
  /**
   * `open`: waiting for money. `ready`: enough was received, anyone
   * with the full call can trigger it. `done`: the one-time call was made. `expired`: the date has passed.
   */
  readonly status: "open" | "ready" | "done" | "expired";
  readonly balance: bigint;
}

export interface Token extends KnownToken {
  /**
   * False for a token the SDK does not know: its symbol is whatever its author
   * chose, "USDC" included.
   */
  readonly known: boolean;
}

/** What to build a call from. */
export interface CallRequest {
  /** Contract to call, C... */
  readonly target: string;
  readonly func: string;
  /** By name. Use `PAYER` where the target expects the payer. */
  readonly args: Readonly<Record<string, unknown>>;
  readonly token: string;
  /**
   * In the token's smallest unit. One-time call: exactly what the target takes.
   * Permanent address: what each run takes, at least with `ALL`.
   */
  readonly amount: bigint;
  /** Last second at which the call can run, in Unix time; `NO_END` for never. */
  readonly until: bigint;
  /** Receives every refund: the payer's own address. */
  readonly refund: string;
  /** False for a permanent address. Default true. */
  readonly once?: boolean;
  /** Default random. `saltFromReference` makes a lost call possible to rebuild. */
  readonly salt?: Uint8Array;
}

/**
 * The answer about a call.
 *
 * - `accepted`: it was simulated and does what it announces.
 * - `refused`: do not pay, `problems` says why.
 * - `unchecked`: the SDK cannot tell, `problems` says why. Do not present it as
 *   dangerous, nor as safe.
 */
export type Verdict = "accepted" | "refused" | "unchecked";

/** What a check of a call concludes. */
export interface Review {
  readonly verdict: Verdict;
  /** Empty when accepted. */
  readonly problems: readonly Finding<RefusalCode | UncheckedCode>[];
  /** To show in every case. */
  readonly warnings: readonly Finding<WarningCode>[];
}

/** A call with its address. Save or share `encoded` before showing `address`. */
export interface PreparedCall {
  readonly call: Call;
  readonly address: string;
  /** The full call as text. Without it, the money can be neither used nor refunded. */
  readonly encoded: string;
  /** Open, or already funded for a permanent address. */
  readonly state: CallState;
}

/** The call is only there when accepted, so that no other address gets shown. */
export type Preparation =
  | (Review & { readonly verdict: "accepted" } & PreparedCall)
  | (Review & { readonly verdict: "refused" | "unchecked" });

/** The call is there, whatever the verdict, as soon as it could be read. */
export interface Verification extends Review {
  readonly call?: Call;
  readonly address?: string;
  readonly state?: CallState;
  /** Interface of the first step's contract, to name arguments. */
  readonly interface?: ContractInterface;
}

/** What the payer knows, for `verifyCall` to compare with the call. */
export interface VerifyOptions {
  /** Address shown to the payer, if there is one to compare with. */
  readonly address?: string;
  /** The payer's own address: the call is refused if refunds go elsewhere. */
  readonly refund?: string;
  /** Contracts the payer trusts. Any other gives the `UNKNOWN_TARGET` warning. */
  readonly knownTargets?: readonly string[];
}

/** A transaction ready to sign. */
export interface Prepared {
  readonly transaction: Transaction;
  /** The most it can cost to whoever sends it, in stroops. */
  readonly fee: bigint;
}

/** What triggering an address does: the call, or a refund. */
export type Outcome = "ran" | "refunded";

/** Settings of `Sendrun`: all have a default. */
export interface SendrunOptions {
  /** Your own RPC server. Default: the network's public one. */
  readonly server?: rpc.Server;
  /** Fee offered on top of the resources, in stroops. Default 1000. */
  readonly inclusionFee?: bigint;
  /** Current Unix time in seconds, for tests. */
  readonly now?: () => bigint;
}
