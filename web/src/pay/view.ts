import type { Verification } from "sendrun";
import type { Reading } from "./reading.ts";
import type { Transactions } from "./transactions.ts";

/** What the panels of the page are drawn from. They read it, and only the page changes it. */
export interface View {
  readonly reading: Reading;
  readonly transactions: Transactions;
  /** Title of the page, kept with the call. */
  readonly title: HTMLElement;
  /** Where each kind of result is written, next to its button. */
  readonly messages: Readonly<Record<"status" | "pay" | "stray" | "announce", HTMLElement>>;
  /** Last check of the call, undefined while one runs. */
  readonly review: Verification | undefined;
  /** Last known answer: checking again, or a server that is down, does not change it. */
  readonly callFails: boolean;
  /** Refund address that the payer said is theirs. */
  readonly confirmed: string | undefined;
  /** The payer asked to go on without a complete check. */
  readonly accepted: boolean;
  /** The visitor asked to pay a permanent address once more. */
  readonly again: boolean;
  /** Announced from this page, even if the browser keeps nothing. */
  readonly announced: boolean;
}

/** A page that was just opened: nothing is checked, and the payer said nothing yet. */
export const OPENED = { review: undefined, callFails: false, confirmed: undefined, accepted: false, again: false, announced: false } as const;

/** A panel ready to be drawn. */
export interface Panel {
  /** What it shows: with the same key, it is left alone, with its focus and what is typed in it. */
  readonly key: string;
  readonly draw: () => void;
}

/** True when the call fails now and the address waits for money: nobody should send any. */
export const fails = ({ callFails, reading }: View): boolean => callFails && reading.state?.status === "open";

/**
 * True once a permanent address was paid or used, until the visitor asks to
 * pay it again: that must be a choice and not a mistake. The same when its
 * history is cut, since a call may be in the missing part. Before they said
 * where refunds go, there is no address to pay by mistake.
 */
export function isRepeat({ reading, again, confirmed }: View): boolean {
  if (reading.call.once || again || !reading.state || confirmed === undefined) return false;
  return reading.state.status === "ready" || (reading.state.status === "open" && (reading.lastRun() !== undefined || reading.emptied || reading.historyCut));
}
