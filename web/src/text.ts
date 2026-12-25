import { formatAmount, SendrunError, type SendrunErrorCode } from "sendrun";

/** `GABC…WXYZ`, only where the full address is one click away. */
export const shorten = (address: string): string => `${address.slice(0, 4)}…${address.slice(-4)}`;

export const money = (amount: bigint, token: { symbol: string; decimals: number }): string => `${formatAmount(amount, token.decimals)} ${token.symbol}`;

/** `NO_END` and other dates that no calendar can write. */
const LAST_DATE = 8_640_000_000_000n;

/** A date in the visitor's language and time zone, which is named. */
export function dateText(seconds: bigint, locale?: string, timeZone?: string): string {
  if (seconds > LAST_DATE) return "never";
  return new Intl.DateTimeFormat(locale, {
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
  NOT_ENOUGH: ["The address has not received enough", "Send what is missing. After the date, anyone can trigger the refund."],
  READY_TO_RUN: ["The full amount was received", "Trigger the call instead. If the call keeps failing, the money comes back after the date."],
  WRONG_SPEND: ["The contract no longer takes the announced amount", "Nothing moved. After the date, anyone can trigger the refund."],
  TARGET_FAILED: ["The contract refused the call", "Nothing moved. Try again later. After the date, anyone can trigger the refund."],
  UNEXPECTED_AUTHORIZATION: ["This transaction was not signed", "It would have allowed more than what it is for, which may be a theft. Do not use this contract or token."],
  NETWORK: ["The testnet server did not answer as expected", "Nothing was lost. Wait a moment, then try again."],
  TRANSACTION_FAILED: ["The transaction failed", "Nothing moved except a small fee. Try again."],
  TRANSACTION_PENDING: ["The transaction has no result yet", "Look it up before sending another one, so that nothing is paid twice."],
};

/** Raised by the wallet or the test account, with a text ready to show. */
export class AccountError extends Error {
  readonly advice: string;
  constructor(title: string, advice: string) {
    super(title);
    this.name = "AccountError";
    this.advice = advice;
  }
}

export function explain(error: unknown): Explained {
  if (error instanceof AccountError) return { title: error.message, advice: error.advice };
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
