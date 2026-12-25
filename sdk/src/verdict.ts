import { SendrunError, type Finding, type RefusalCode, type UncheckedCode, type WarningCode } from "./errors.ts";
import type { Review } from "./types.ts";

/** Turns the SDK's own errors into a verdict; anything else is a bug. */
export async function guard<R extends Review>(work: () => Promise<R>): Promise<R | (Review & { verdict: "refused" | "unchecked" })> {
  try {
    return await work();
  } catch (error) {
    if (!(error instanceof SendrunError)) throw error;
    const { code, message } = error;
    if (code === "NETWORK") return { verdict: "unchecked", problems: [{ code, message }], warnings: [] };
    // Only reached when the token or the factory itself fails.
    const reason = code === "TARGET_FAILED" ? "CALL_FAILS" : (code as RefusalCode);
    return { verdict: "refused", problems: [{ code: reason, message }], warnings: [] };
  }
}

/** The answer for one certain danger. */
export const refused = (problem: Finding<RefusalCode>, warnings: Finding<WarningCode>[] = []) => ({
  verdict: "refused" as const,
  problems: [problem],
  warnings,
});

const UNCHECKED: ReadonlySet<string> = new Set<UncheckedCode>([
  "SEVERAL_STEPS",
  "HELD_BALANCE",
  "TOKEN_NOT_CHECKABLE",
  "NOT_ENOUGH_TEST_FUNDS",
  "USES_ALLOWANCE",
  "CHECKER_IN_CALL",
  "CHECKER_REJECTED",
  "NO_EVENTS",
  "NETWORK",
]);

/** One certain danger is enough to refuse, whatever could not be checked. */
export function conclude(problems: readonly Finding<RefusalCode | UncheckedCode>[], warnings: readonly Finding<WarningCode>[]) {
  const verdict = problems.some(({ code }) => !UNCHECKED.has(code)) ? "refused" : problems.length > 0 ? "unchecked" : "accepted";
  return { verdict, problems, warnings } as Review & { verdict: "refused" | "unchecked" };
}

/** Adds the warnings whose code is not there yet. */
export function addNew(warnings: Finding<WarningCode>[], more: readonly Finding<WarningCode>[]): void {
  warnings.push(...more.filter(({ code }) => !warnings.some((warning) => warning.code === code)));
}
