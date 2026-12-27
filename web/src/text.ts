import { formatAmount, SendrunError, TESTNET, type KnownToken, type SendrunErrorCode } from "sendrun";

/** `GABC…WXYZ`, only where the full address is one click away. */
export const shorten = (address: string): string => `${address.slice(0, 4)}…${address.slice(-4)}`;

/** What amounts are counted in. */
export interface Unit extends KnownToken {
  /** The token does not say how to write its amounts: they are given as stored. */
  readonly raw?: boolean;
}

/** True for the real XLM and USDC: their contracts decide, never their names. */
export const isKnownToken = (address: string): boolean => Object.values(TESTNET.tokens).some((token) => token.address === address);

/**
 * An amount in words. Anyone can make a token called "USDC", so an unknown one
 * is shown by its contract and never by its name.
 */
export function money(amount: bigint, token: Unit): string {
  const number = formatAmount(amount, token.decimals);
  if (isKnownToken(token.address)) return `${number} ${token.symbol}`;
  return `${number} ${token.raw ? "raw units " : ""}of an unknown token (${shorten(token.address)})`;
}

/** True for `NO_END` and other dates that no calendar can write. */
export const isEndless = (seconds: bigint): boolean => seconds > 8_640_000_000_000n;

/** A date in English, like the rest of the page, and in the visitor's time zone, which is named. */
export function dateText(seconds: bigint, timeZone?: string): string {
  if (isEndless(seconds)) return "never";
  return new Intl.DateTimeFormat("en-GB", {
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZoneName: "short",
    ...(timeZone && { timeZone }),
  }).format(new Date(Number(seconds) * 1_000));
}

/** Removes what a stranger could use to disguise a text, such as reversed writing. */
export const plain = (text: string): string => text.replace(/[\p{Cc}\p{Cf}]+/gu, " ").trim();

const NAME_LENGTH = 12;

/** A name chosen by a stranger: cleaned, and too short to hold a sentence. */
export function strangerName(text: string): string {
  const letters = Array.from(plain(text).replace(/["“”]/g, ""));
  return letters.length > NAME_LENGTH ? `${letters.slice(0, NAME_LENGTH).join("")}…` : letters.join("");
}

/** Short sentences for reasons that the SDK gives with a raw error or a long address. */
const SENTENCES: Readonly<Record<string, string>> = {
  CALL_FAILS: "The call fails when it is simulated: the money would only come back after the date",
  CHECKER_REJECTED: "The token refuses the call from the account that simulations are made with. It may accept it from an address",
  REFUND_CANNOT_RECEIVE: "The refund address cannot receive this token now, so refunds would wait. It may have to accept the token first (a trustline)",
  PAYER_RECORDED: "The contract records the paid address as the payer, not yours. If that gives a right, such as a refund, it is lost",
  UNKNOWN_TOKEN: "This token is not known: its name may imitate another one",
  UNKNOWN_TARGET: "Nothing tells who is behind the contract %, who made the link, or whether it is your invoice: compare the contract and the amount with what you expect",
  REFUND_NOT_CONFIRMED: "This link refunds %. If that is not you, do not pay its address: give your own refund address, and you get another address to pay",
  PERMANENT: "The call can run again each time the address holds enough, and the refund address can empty it at any time",
  TYPES_UNKNOWN: "The interface of % cannot be read: the types of the arguments were not compared",
};

/**
 * A reason or a warning of the SDK in one plain sentence. The page keeps the
 * exact text next to it, one click away.
 */
export function sentence({ code, message }: { readonly code: string; readonly message: string }): string {
  const known = SENTENCES[code];
  const [address] = /\b[GC][A-Z2-7]{55}\b/.exec(message) ?? [];
  if (known && (address || !known.includes("%"))) return known.replace("%", address ? shorten(address) : "");
  // Whatever the reason, what the network said is for the details.
  return plain(message).replace(/[\s:(]*HostError.*$/s, "") || "The contract refused, without a reason in plain words";
}

/** What went wrong and what to do, in words for the visitor. */
export interface Explained {
  readonly title: string;
  readonly advice: string;
  /** What the SDK or the contract said, for whoever wants to know more. */
  readonly detail?: string;
  readonly hash?: string;
}

const ADVICE: Partial<Record<SendrunErrorCode, readonly [title: string, advice: string]>> = {
  NOTHING_RECEIVED: ["The address holds nothing yet", "Pay it first, or wait a few seconds if the payment was just sent."],
  NOT_ENOUGH: ["The address has not received enough", "Send what is missing. After the date, anyone with this link can trigger the refund."],
  READY_TO_RUN: ["The full amount was received", "Trigger the call instead. If the call keeps failing, the money comes back after the date."],
  WRONG_SPEND: ["The contract no longer takes the announced amount", "Nothing moved. After the date, anyone with this link can trigger the refund."],
  TARGET_FAILED: ["The contract refused the call", "Nothing moved. Try again later. After the date, anyone with this link can trigger the refund."],
  UNEXPECTED_AUTHORIZATION: ["This transaction was not signed", "It would have allowed more than what it is for, which may be a theft. Do not use this contract or token."],
  NETWORK: ["The testnet server did not answer as expected", "Wait a moment, then try again."],
  TRANSACTION_FAILED: ["The transaction failed", "Nothing moved except a small fee. Try again."],
};

/** Raised by the wallet or the test account, with a text ready to show. */
export class AccountError extends Error {
  readonly advice: string;
  /** What the network said, for whoever wants to know more. */
  readonly detail?: string;
  constructor(title: string, advice: string, detail?: string) {
    super(title);
    this.name = "AccountError";
    this.advice = advice;
    if (detail !== undefined) this.detail = plain(detail);
  }
}

/** A transaction was sent, and no answer tells what became of it. */
export class ResultUnknown extends Error {
  readonly hash: string;
  constructor(hash: string, options?: ErrorOptions) {
    super("no answer after sending", options);
    this.name = "ResultUnknown";
    this.hash = hash;
  }
}

/**
 * Turns anything thrown on the page into words. An error of the SDK keeps its code and
 * exact text in `detail`, and an unknown one says that the link still holds everything.
 */
export function explain(error: unknown): Explained {
  if (error instanceof ResultUnknown) {
    return { title: "The result is unknown", advice: "The transaction may have been sent. Look it up before sending another one.", hash: error.hash };
  }
  if (error instanceof AccountError) return { title: error.message, advice: error.advice, ...(error.detail !== undefined && { detail: error.detail }) };
  if (error instanceof SendrunError) {
    const [title, advice] = ADVICE[error.code] ?? ["This could not be done", "Check the details below, then try again."];
    return { title, advice, detail: `${error.code}: ${plain(error.message)}`, ...(error.hash && { hash: error.hash }) };
  }
  return {
    title: "Something went wrong on this page",
    advice: "Reload it and try again. The payment link still holds everything.",
    detail: plain(error instanceof Error ? `${error.name}: ${error.message}` : String(error)),
  };
}
