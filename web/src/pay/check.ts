import type { Verification } from "sendrun";
import { findings, notice } from "../notice.ts";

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
export function checkResult(verdict: Verification["verdict"], others: Findings, warnings: Findings, settled: boolean, again: HTMLElement): HTMLElement[] {
  const parts: HTMLElement[] = [];
  if (settled) {
    parts.push(notice("info", "Do not pay: this address needs no more money", others.length > 0 ? findings(others) : "Another payment would only go to the refund address."));
  } else if (verdict === "refused" && others.length > 0) {
    parts.push(notice("bad", "Do not pay", findings(others), others.some(({ code }) => code === "CALL_FAILS") && again));
  } else if (verdict === "unchecked") {
    parts.push(notice("warn", "This call could not be checked", findings(others), "It is not known to be dangerous, and nothing says that it is safe. Pay only if you trust who sent you this link.", again));
  } else {
    parts.push(
      notice(
        "info",
        "The call works, simulated just now",
        "This does not tell who made the link, or whether it is your invoice: compare the contract and the amount with what you expect.",
      ),
    );
  }
  if (warnings.length > 0) parts.push(notice(settled ? "info" : "warn", settled || (verdict === "refused" && others.length > 0) ? "About this call" : "Before you pay", findings(warnings)));
  return parts;
}
