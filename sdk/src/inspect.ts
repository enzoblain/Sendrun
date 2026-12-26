import type { rpc } from "@stellar/stellar-sdk";
import { authorizesOnly, readAuth, signerOf, type PlainCall } from "./authorization.ts";
import { readMoves, readTraces, type Party } from "./effects.ts";
import type { Finding, RefusalCode, UncheckedCode, WarningCode } from "./errors.ts";

/** What a successful simulation says about a target. */
export interface Inspection {
  /** Nested calls the payer must authorize, listed flat. */
  readonly auth: readonly PlainCall[];
  readonly refusals: Finding<RefusalCode>[];
  readonly unchecked: Finding<UncheckedCode>[];
  readonly warnings: Finding<WarningCode>[];
}

/** The context of a simulation made in the name of `payer`. */
export interface Trial extends Party {
  readonly call: PlainCall;
  /** What the call must spend. */
  readonly expected: bigint;
  /** Writes an amount for people. */
  readonly show: (amount: bigint) => string;
}

/**
 * Reads what the real relay did when a simulation paid it and triggered it.
 * The relay itself checks what it spent; this looks for what it cannot see.
 *
 * @param funding the transfer that paid the relay, the only authorization that
 * the call may need
 */
export function inspectRehearsal(
  simulation: rpc.Api.SimulateTransactionSuccessResponse,
  { relay, token, funder, funding }: { relay: string; token: string; funder: string; funding: PlainCall },
): Pick<Inspection, "refusals" | "warnings"> {
  const refusals: Finding<RefusalCode>[] = [];
  const entries = simulation.result?.auth ?? [];
  if (!authorizesOnly(entries, funding)) {
    const others = entries.filter((entry) => !authorizesOnly([entry], funding)).map(({ credentials }) => signerOf(credentials) ?? funder);
    refusals.push(otherSignature(others.length > 0 ? others : [funder]));
  }
  // A new relay holds nothing else, so spending another token already failed.
  const party = { token, payer: relay };
  const owned = readOwned(simulation, readMoves(simulation.events, party).credited, party);
  return { refusals: [...refusals, ...owned.refusals], warnings: owned.warnings };
}

const otherSignature = (signers: readonly string[]): Finding<RefusalCode> => ({
  code: "OTHER_SIGNATURE",
  message: `The call also needs the signature of ${[...new Set(signers)].join(", ")}: nobody could trigger it, and the money would wait for the date`,
});

/**
 * Reads everything a simulated call did in the name of its payer: what it
 * spent, what it needed signed, and what it left behind.
 */
export function inspect(simulation: rpc.Api.SimulateTransactionSuccessResponse, trial: Trial): Inspection {
  const refusals: Finding<RefusalCode>[] = [];
  const unchecked: Finding<UncheckedCode>[] = [];
  const { call, token, expected, show } = trial;

  const { auth, others, creates } = readAuth(simulation.result?.auth ?? [], trial);
  if (others.length > 0) {
    refusals.push(otherSignature(others));
  }
  if (creates) {
    refusals.push({ code: "INEXPRESSIBLE", message: "The call deploys a contract in the payer's name, which an address cannot authorize" });
  }
  const allowance = auth.some(({ func }) => func === "approve");
  if (allowance) {
    unchecked.push({
      code: "USES_ALLOWANCE",
      message: "The call takes the money through an allowance, whose expiry usually changes with time: the SDK cannot tell whether it would still run later",
    });
  }

  const moves = readMoves(simulation.events, trial);
  if (moves.contractEvents === 0 && [call, ...auth].some(({ to }) => to === token)) {
    unchecked.push({ code: "NO_EVENTS", message: "The RPC server does not return the events of simulations, so the amount spent is unknown" });
  } else if (moves.spent !== expected && moves.spent + moves.circular === expected) {
    unchecked.push({
      code: "CHECKER_IN_CALL",
      message: `The call pays ${trial.payer}, the account that simulations are made with, so they cannot tell what an address would spend`,
    });
  } else if (moves.spent !== expected) {
    refusals.push({
      code: "WRONG_AMOUNT",
      message: `The call spends ${show(moves.spent)}, not the ${show(expected)} announced: it would never run`,
    });
  }
  if (moves.otherSpent.size > 0) {
    refusals.push({
      code: "OTHER_TOKEN_SPENT",
      message: `The call also spends another token (${[...moves.otherSpent].join(", ")}), which the address will not hold`,
    });
  }
  const owned = readOwned(simulation, moves.credited, trial);
  return { auth, refusals: [...refusals, ...owned.refusals], unchecked, warnings: owned.warnings };
}

/** What the payer owns after the call, or is written down for. */
function readOwned(simulation: rpc.Api.SimulateTransactionSuccessResponse, received: ReadonlySet<string>, party: Party): Pick<Inspection, "refusals" | "warnings"> {
  const refusals: Finding<RefusalCode>[] = [];
  const warnings: Finding<WarningCode>[] = [];
  const traces = readTraces(simulation.stateChanges ?? [], party);
  const credited = [...new Set([...received, ...traces.credited])];
  if (credited.length > 0) {
    refusals.push({
      code: "CREDITS_PAYER",
      message: `The call gives something to its payer (in ${credited.join(", ")}). The payer would be the paid address, which nobody controls: it would be lost`,
    });
  } else if (traces.recorded.length > 0) {
    warnings.push({
      code: "PAYER_RECORDED",
      message: `The target writes down who paid (${traces.recorded.join(", ")}), and will see the paid address, not yours. If that gives a right, such as a refund, it is lost`,
    });
  }
  return { refusals, warnings };
}
