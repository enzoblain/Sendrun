/**
 * Every reason the SDK can give. Codes are stable: test them, show `message`.
 *
 * "refused": paying would fail, lose the money or do something else than
 * announced. "unchecked": the SDK cannot tell; it does not mean danger.
 */
export type RefusalCode =
  // The call itself; the first seven are the factory's own checks.
  | "NO_STEP"
  | "BAD_AMOUNT"
  | "OPEN_AMOUNT"
  | "BAD_VALUE"
  | "TOO_LARGE"
  | "TOO_FAR"
  | "EXPIRED"
  | "MALFORMED"
  | "INVALID_ARGUMENT"
  | "NO_CONTRACT"
  | "NO_FUNCTION"
  // What the target does.
  | "CALL_FAILS"
  | "OTHER_SIGNATURE"
  | "UNUSED_AUTHORIZATION"
  | "MISSING_AUTHORIZATION"
  | "WRONG_AMOUNT"
  | "OTHER_TOKEN_SPENT"
  | "CREDITS_PAYER"
  | "INEXPRESSIBLE"
  // Where the money goes, and where the address stands.
  | "REFUND_LOCKED"
  | "REFUND_MISMATCH"
  | "ADDRESS_MISMATCH"
  | "ALREADY_PAID"
  | "ALREADY_DONE";

/** Reasons for not being able to tell. */
export type UncheckedCode =
  | "SEVERAL_STEPS"
  | "HELD_BALANCE"
  | "TOKEN_NOT_CHECKABLE"
  | "NOT_ENOUGH_TEST_FUNDS"
  | "USES_ALLOWANCE"
  | "CHECKER_IN_CALL"
  | "CHECKER_REJECTED"
  | "NO_EVENTS"
  | "NETWORK";

/** Things to show to whoever decides, which do not block the call. */
export type WarningCode =
  | "TYPE_MISMATCH"
  | "TYPES_UNKNOWN"
  | "PAYER_RECORDED"
  | "UNKNOWN_TARGET"
  | "UNKNOWN_TOKEN"
  | "REFUND_NOT_CONFIRMED"
  | "REFUND_CANNOT_RECEIVE"
  | "REFUND_IS_CONTRACT"
  | "PERMANENT";

/** One reason or warning, in English, with a code to act on. */
export interface Finding<Code extends string = string> {
  readonly code: Code;
  readonly message: string;
}

/** Errors of `run` and `take` raised by the factory or the relay. */
export type RunErrorCode = "NOTHING_RECEIVED" | "NOT_ENOUGH" | "READY_TO_RUN" | "WRONG_SPEND";

/** Every `code` of a `SendrunError`. */
export type SendrunErrorCode =
  | RefusalCode
  | RunErrorCode
  /** The target, or a contract it calls, failed. */
  | "TARGET_FAILED"
  /**
   * The transaction asks its signer to authorize something else than what it
   * is for, which may be a theft. Do not sign it.
   */
  | "UNEXPECTED_AUTHORIZATION"
  /**
   * The RPC server did not answer, or not as expected. Try again, except after
   * `submit`: the `run` landed, only its outcome could not be read.
   */
  | "NETWORK"
  /** The transaction was refused or failed on the network. */
  | "TRANSACTION_FAILED"
  /** No result in time, or no answer: look the hash up before sending anything again. */
  | "TRANSACTION_PENDING";

/** The only error class the SDK throws on purpose. */
export class SendrunError extends Error {
  readonly code: SendrunErrorCode;
  /** Hash of the transaction, for `TRANSACTION_FAILED` and `TRANSACTION_PENDING`. */
  readonly hash?: string;

  constructor(code: SendrunErrorCode, message: string, options: { cause?: unknown; hash?: string } = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "SendrunError";
    this.code = code;
    if (options.hash !== undefined) this.hash = options.hash;
  }
}

/** Error codes shared by the factory and the relay, see docs/api.md. */
export const CONTRACT_ERRORS: Readonly<Record<number, RunErrorCode | RefusalCode>> = {
  1: "NOTHING_RECEIVED",
  2: "NOT_ENOUGH",
  3: "READY_TO_RUN",
  4: "WRONG_SPEND",
  10: "NO_STEP",
  11: "BAD_AMOUNT",
  12: "OPEN_AMOUNT",
  13: "BAD_VALUE",
  14: "TOO_LARGE",
  15: "EXPIRED",
  16: "TOO_FAR",
};
