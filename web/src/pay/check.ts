import type { Verification } from "sendrun";
import { actionButton, fill, h } from "../dom.ts";
import { findings, notice } from "../notice.ts";
import { isSettled } from "../standing.ts";
import { fails, type Panel, type View } from "./view.ts";

/** The refund address alone is no danger: the payer can give their own. */
export const isDanger = (verdict: Verification["verdict"], problems: Verification["problems"]): boolean =>
  verdict === "refused" && problems.some(({ code }) => code !== "REFUND_MISMATCH");

type Findings = Parameters<typeof findings>[0];

/**
 * What the simulation of the call says, in words.
 *
 * @param settled there is nothing left to pay, and no other problem
 * @param again the button that checks again
 */
function checkResult(verdict: Verification["verdict"], others: Findings, warnings: Findings, settled: boolean, again: HTMLElement): HTMLElement[] {
  const parts: HTMLElement[] = [];
  if (settled) {
    parts.push(notice("info", "Do not pay: this address needs no more money", others.length > 0 ? findings(others) : "Another payment would only go to the refund address."));
  } else if (verdict === "refused" && others.length > 0) {
    parts.push(notice("bad", "Do not pay", findings(others), others.some(({ code }) => code === "CALL_FAILS") && again));
  } else if (verdict === "unchecked") {
    // One block, as below: on a phone, each more pushes the payment further down.
    return [notice("warn", "This call could not be checked", findings([...others, ...warnings]), "It is not known to be dangerous, and nothing says that it is safe. Pay only if you trust who sent you this link.", again)];
  } else {
    const checked = "The call works, simulated just now";
    return [warnings.length > 0 ? notice("warn", `${checked}. Before you pay:`, findings(warnings)) : notice("info", checked, "This does not tell who made the link, or whether it is your invoice: compare the contract and the amount with what you expect.")];
  }
  if (warnings.length > 0) parts.push(notice(settled ? "info" : "warn", settled || (verdict === "refused" && others.length > 0) ? "About this call" : "Before you pay", findings(warnings)));
  return parts;
}

/** True when the payer is asked where refunds go, before they see an address. */
function asksRefund(view: View, { verdict, problems }: Verification): boolean {
  const { reading, transactions, confirmed } = view;
  return confirmed === undefined && transactions.pending?.kind !== "pay" && reading.address !== undefined && reading.owed() !== undefined && !isDanger(verdict, problems) && !fails(view);
}

/**
 * The result of the check, in `place`.
 *
 * @param verify checks the call again
 */
export function checkPanel(view: View, review: Verification, place: HTMLElement, verify: () => Promise<void>): Panel {
  const { reading } = view;
  const { verdict, problems } = review;
  // It says to answer that question: without it, there is nothing to pay or to answer.
  const warnings = review.warnings.filter(({ code }) => code !== "REFUND_NOT_CONFIRMED" || asksRefund(view, review));
  // The refund address has its own step, and its own words.
  const others = problems.filter(({ code }) => code !== "REFUND_MISMATCH");
  const settled = isSettled(others) || (others.length === 0 && reading.state !== undefined && reading.owed() === undefined);
  const made = reading.state?.status === "done";
  return {
    key: JSON.stringify([verdict, others, warnings, settled, made]),
    draw: () => {
      // The call is over, and the status says not to pay again.
      if (made) fill(place, h("details", {}, h("summary", {}, "Show the checks of the call"), findings([...others, ...warnings])));
      else fill(place, ...checkResult(verdict, others, warnings, settled, h("div", { class: "actions" }, actionButton("Check again", verify, "secondary"))));
    },
  };
}
