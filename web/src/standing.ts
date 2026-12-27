import { formatAmount, type Call, type CallState, type Outcome } from "sendrun";
import { dateText, isEndless, money, type Unit } from "./text.ts";

/** What can be done with the money of an address right now. */
export interface Move {
  /** `run` is open to anyone with the full call, `take` to the refund account alone. */
  readonly kind: "run" | "take";
  /** For `take`, when it is not the token of the call. */
  readonly token?: string;
  readonly label: string;
  /** What `run` must do: anything else means that the address changed meanwhile. */
  readonly outcome?: Outcome;
}

/** Where an address stands, in words. */
export interface Standing {
  readonly tone: "waiting" | "ready" | "done" | "ended";
  readonly title: string;
  readonly text: string;
  readonly moves: readonly Move[];
  /** What to send now. Undefined when nobody should pay. */
  readonly toPay?: bigint;
}

/**
 * False for a state that the factory cannot give: it calls an address open
 * below the amount of the call, and ready from there on.
 */
export function isPossible(call: Call, { status, balance }: CallState): boolean {
  if (balance < 0n) return false;
  if (status === "open") return balance < call.amount;
  return status !== "ready" || balance >= call.amount;
}

/**
 * @param me the account in use, which may be the refund account
 * @param fails the call fails when it is simulated now
 * @param wentBack the money of a one-time call is known to have been refunded
 */
export function standing(call: Call, { status, balance }: CallState, token: Unit, me?: string, fails = false, wentBack = false): Standing {
  const held = money(balance, token);
  const take: Move[] = me === call.refund && balance > 0n ? [{ kind: "take", label: `Take back ${held}` }] : [];
  const refund = (label: string): Move[] => (balance > 0n ? [{ kind: "run", label, outcome: "refunded" }] : []);

  switch (status) {
    case "open": {
      const missing = call.amount - balance;
      const rule =
        isEndless(call.until)
          ? "This address has no end date: only its refund address can take the money back."
          : `If the call has not been made by ${dateText(call.until)}, anyone with this link can trigger the refund.`;
      if (balance === 0n) return { tone: "waiting", title: "Waiting for payment", text: rule, moves: [], toPay: call.amount };
      return {
        tone: "waiting",
        title: `Partly paid: ${formatAmount(balance, token.decimals)} of ${money(call.amount, token)}`,
        text: `${fails ? "The call fails now: do not send the rest." : `Send the missing ${money(missing, token)} to make the call possible.`} ${rule}`,
        moves: take,
        toPay: missing,
      };
    }
    case "ready":
      return {
        tone: "ready",
        title: "Paid: the call can be made",
        text: `The address holds ${held}. Someone now has to trigger the call. Whoever has the full call can, from this link or an announcement, for a small network fee.`,
        moves: [{ kind: "run", label: "Trigger the call", outcome: "ran" }, ...(call.once ? [] : take)],
        ...(!call.once && { toPay: call.amount }),
      };
    case "done":
      return balance === 0n
        ? { tone: "done", title: "Call made", text: `The contract was called with ${money(call.amount, token)}. This address is used: do not pay it again.`, moves: [] }
        : {
            tone: "done",
            title: "Call made, with money left over",
            text: `${held} arrived on top of the payment. Anyone with this link can trigger its return to the refund address. Do not pay this address again.`,
            moves: refund(`Send back ${held}`),
          };
    case "expired": {
      const empty = call.once
        ? `The address holds nothing: ${wentBack ? "its money went back to the refund address" : "it was never paid, or its money went back to the refund address"}.`
        : "The address holds nothing now. Look at its transactions to know if the call was made.";
      return balance === 0n
        ? { tone: "ended", title: "The date has passed", text: `${empty} Do not pay it.`, moves: [] }
        : {
            tone: "ready",
            title: "The date has passed: the money can go back",
            text: `The address still holds ${held}. Anyone with this link can trigger its return to the refund address. Do not pay this address.`,
            moves: refund(`Refund ${held}`),
          };
    }
  }
}

/** Reasons that only mean "too late to pay", as opposed to a danger. */
const SETTLED: ReadonlySet<string> = new Set(["ALREADY_PAID", "ALREADY_DONE", "EXPIRED"]);

/**
 * True when a refusal says that there is nothing left to pay, and no danger. A
 * server that then stopped answering takes nothing away from it.
 */
export const isSettled = (problems: readonly { readonly code: string }[]): boolean =>
  problems.some(({ code }) => SETTLED.has(code)) && problems.every(({ code }) => SETTLED.has(code) || code === "NETWORK");
