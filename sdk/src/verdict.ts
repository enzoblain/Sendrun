import { SendrunError, type Finding, type RefusalCode, type UncheckedCode, type WarningCode } from "./errors.ts";
import type { Review } from "./types.ts";

/** What a check has found so far. */
interface Found {
  readonly problems: Finding<RefusalCode | UncheckedCode>[];
  readonly warnings: Finding<WarningCode>[];
}

/**
 * Turns the SDK's own errors into a verdict; anything else is a bug.
 *
 * @param work writes what it finds as it goes: an error does not erase it, so a
 * danger that is certain is still told when the server stops answering
 */
export async function guard<R extends Review>(work: (found: Found) => Promise<R>): Promise<R | (Review & { verdict: "refused" | "unchecked" })> {
  const found: Found = { problems: [], warnings: [] };
  try {
    return await work(found);
  } catch (error) {
    if (!(error instanceof SendrunError)) throw error;
    const { code, message } = error;
    // The token or the factory itself fails.
    const reason = code === "TARGET_FAILED" ? "CALL_FAILS" : (code as RefusalCode | "NETWORK");
    const known = found.problems.some(({ code }) => code === reason);
    return conclude(known ? found.problems : [...found.problems, { code: reason, message }], found.warnings);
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
