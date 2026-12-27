import type { CallState } from "sendrun";

/** What decides if the page speaks of the link that the merchant may lack, and how. */
export interface LinkCase {
  readonly state: Pick<CallState, "status" | "balance">;
  /** The address was made for this payer. Otherwise the link was received, and the merchant may have it. */
  readonly own: boolean;
  /** The call fails when it is simulated. */
  readonly failing: boolean;
  /** A payment was sent from here, and the address does not show it yet. */
  readonly paying: boolean;
  /** Only the refund address can end a call without a date. */
  readonly endless: boolean;
  /** Nothing else gives the link before a payment. */
  readonly alone: boolean;
}

/**
 * What to do with the link of an address that the merchant may not follow.
 * Undefined when no money of the call is or may be there, and once the call was
 * made: the page then gives the link with the traces of the call. Money in
 * another token has its own notice.
 */
export function linkAdvice({ state: { status, balance }, own, failing, paying, endless, alone }: LinkCase): { readonly title: string; readonly text: string } | undefined {
  const held = balance > 0n;
  if (status === "done") return undefined;
  if (!held && !paying && !(own && alone && status === "open" && !failing)) return undefined;

  const unseen = `${own ? "The merchant follows another address, and" : "Unless they gave you this exact link, the merchant"} cannot see ${held ? "what was paid" : "a payment made"} here without it.`;
  const keep = held ? "Keep this link while the address holds money" : "Keep this link: your payment may still arrive";
  const back = endless ? "for the refund address to take the money back" : "to trigger the refund after the date";
  if (status === "expired") {
    return { title: keep, text: `The call can no longer be made. ${held ? "" : "If your payment arrives, it can only go back. "}Whoever opens this link can trigger the refund, and you can do it here.` };
  }
  if (failing) return { title: keep, text: `The call fails now. This link is needed to trigger it if it works again, and ${back}. ${unseen}` };

  const title = own ? "Send this link to the merchant" : "Did you pay here? Send this link to the merchant";
  if (status === "ready") return { title, text: `${unseen} Whoever opens it can trigger the call, so sending it is enough: you need no wallet.` };
  const rest = held ? "The call cannot be made until the rest is paid. Then," : "Once the address is paid in full,";
  return { title, text: `${unseen} ${rest} whoever opens it can trigger the call. It is also needed ${back}.` };
}
