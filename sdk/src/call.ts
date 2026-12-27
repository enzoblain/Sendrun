import { hash, type xdr } from "@stellar/stellar-sdk";
import { SendrunError } from "./errors.ts";

/** One argument of a call. See "The call" in docs/api.md. */
export type Arg =
  /** A fixed value. */
  | { readonly kind: "is"; readonly value: xdr.ScVal }
  /** The paid address, where the target expects the payer. */
  | { readonly kind: "payer" }
  /** Everything received; permanent addresses only. */
  | { readonly kind: "all" }
  /** What the address holds of another token. */
  | { readonly kind: "held"; readonly token: string }
  | { readonly kind: "list"; readonly items: readonly Arg[] };

/** A nested call the target makes in the name of the paid address. */
export interface Sub {
  readonly to: string;
  readonly func: string;
  readonly args: readonly Arg[];
}

/** One call made by the paid address, with the nested calls it authorizes. */
export interface Step extends Sub {
  readonly auth: readonly Sub[];
}

/** Everything an address stands for. Changing any field changes the address. */
export interface Call {
  readonly token: string;
  /** In the token's smallest unit. */
  readonly amount: bigint;
  readonly steps: readonly Step[];
  readonly once: boolean;
  /** Unix time in seconds. */
  readonly until: bigint;
  readonly refund: string;
  /** 32 bytes. */
  readonly salt: Uint8Array;
}

/** The factory's limit on an encoded call, in bytes. */
export const MAX_CALL_BYTES = 4_096;
/** The one message for a call that is too long, whichever check finds it. */
export const TOO_LARGE = `The call is over the limit of ${MAX_CALL_BYTES} bytes`;
/** The factory's limit on the wait before the date of a one-time call: 366 days. */
export const MAX_WAIT_SECONDS = 366n * 86_400n;
/** `until` of a permanent address that never ends. */
export const NO_END = 2n ** 64n - 1n;

/** Largest amount a token can move. */
const MAX_AMOUNT = 2n ** 127n - 1n;

/** Why a token cannot move this amount. Undefined when it can. */
export function amountProblem(amount: bigint): string | undefined {
  if (amount <= 0n) return "The amount must be greater than zero";
  return amount > MAX_AMOUNT ? `The amount is above ${MAX_AMOUNT}, the most that a token can move` : undefined;
}

/**
 * The salt of an order, always the same for the same reference. If the call is
 * lost it can be rebuilt from the order, provided every other field is known
 * too, the date included. Anyone who guesses the reference can compute it: it is
 * not a secret.
 */
export function saltFromReference(reference: string): Uint8Array {
  if (!reference) throw new SendrunError("INVALID_ARGUMENT", "The order reference is empty");
  return hash(`sendrun order\n${reference}`);
}

/** A random salt. Without the saved call, the money of its address is lost. */
export function randomSalt(): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(32));
}

/** Current time, in seconds. */
export const unixTime = (): bigint => BigInt(Math.floor(Date.now() / 1000));

/** Every argument of a call, those inside lists and authorizations included. */
export function allArgs(call: Call): Arg[] {
  const flat = (args: readonly Arg[]): Arg[] => args.flatMap((arg) => (arg.kind === "list" ? [arg, ...flat(arg.items)] : [arg]));
  return call.steps.flatMap((step) => [step, ...step.auth]).flatMap((sub) => flat(sub.args));
}
