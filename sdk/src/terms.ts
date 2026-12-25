import { rpc, StrKey } from "@stellar/stellar-sdk";
import { findInvalid, MAX_WAIT_SECONDS, type Arg, type Call } from "./call.ts";
import type { Finding, RefusalCode, WarningCode } from "./errors.ts";
import { readFailure } from "./inspect.ts";
import type { ContractInterface } from "./interface.ts";
import { issuerOf, xlmHolder } from "./reads.ts";
import { simulate, type Access } from "./requests.ts";
import type { CallState } from "./types.ts";
import { addressValue, amountValue } from "./values.ts";

/** The date has passed. */
export const EXPIRED: Finding<RefusalCode> = { code: "EXPIRED", message: "The date has passed: money would only go to the refund address" };

/** Checks made without the network, `REFUND_LOCKED` included. */
export function checkTerms(call: Call, now: bigint): Finding<RefusalCode> | undefined {
  const invalid = findInvalid(call, now);
  if (invalid) return invalid;
  if (call.until <= now) return EXPIRED;
  if (!call.once && StrKey.isValidContract(call.refund) && call.until - now > MAX_WAIT_SECONDS) {
    return {
      code: "REFUND_LOCKED",
      message:
        "The refund address of this permanent address is a contract. If it cannot sign and the call keeps failing, the money comes back only after the date: set one at most 366 days away, or refund to an account",
    };
  }
  return undefined;
}

/** What to know about the token and the refund address. */
export async function termWarnings(access: Access, call: Call): Promise<Finding<WarningCode>[]> {
  const warnings: Finding<WarningCode>[] = [];
  if (!Object.values(access.network.tokens).some(({ address }) => address === call.token)) {
    warnings.push({ code: "UNKNOWN_TOKEN", message: `${call.token} is not a token the SDK knows: its name may imitate another one` });
  }
  if (StrKey.isValidContract(call.refund)) {
    warnings.push({ code: "REFUND_IS_CONTRACT", message: "The refund address is a contract: make sure that it can use the money it receives" });
  }
  const issuer = await issuerOf(access, call.token);
  const holder = issuer ?? (await xlmHolder(access, call.token, call.amount));
  if (holder && holder !== call.refund) {
    const transfer = { to: call.token, func: "transfer", args: [addressValue(holder), addressValue(call.refund), amountValue(call.amount)] };
    const simulation = await simulate(access, holder, transfer);
    if (rpc.Api.isSimulationError(simulation)) {
      warnings.push({
        code: "REFUND_CANNOT_RECEIVE",
        message: `The refund address cannot receive this token now, so refunds would wait: it may need a trustline (${readFailure(simulation).text})`,
      });
    }
  }
  return warnings;
}

/** Why an address must not be paid, from where it stands. */
export function stateProblem(call: Call, { status }: CallState): Finding<RefusalCode> | undefined {
  if (status === "done") return { code: "ALREADY_DONE", message: "This call was already made: more money would only go to the refund address" };
  if (status === "expired") return EXPIRED;
  if (status === "ready" && call.once) return { code: "ALREADY_PAID", message: "This address was already paid in full: anyone can trigger it" };
  return undefined;
}

/** Arguments whose type is not the one that the contract declares. */
export const typeWarnings = (target: ContractInterface, func: string, args: readonly Arg[]): Finding<WarningCode>[] =>
  target.mismatches(func, args).map((message) => ({ code: "TYPE_MISMATCH", message }));
