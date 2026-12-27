import { rpc } from "@stellar/stellar-sdk";
import { formatAmount } from "./amounts.ts";
import { callKey, generalize, type PlainCall } from "./authorization.ts";
import { allArgs, type Call, type Step } from "./call.ts";
import { callToScVal } from "./encoding.ts";
import { CONTRACT_ERRORS, SendrunError, type Finding, type RefusalCode, type UncheckedCode, type WarningCode } from "./errors.ts";
import { called, readFailure } from "./failure.ts";
import { inspect, inspectRehearsal, type Inspection } from "./inspect.ts";
import { fillArgs } from "./interface.ts";
import { issuerOf, readToken, xlmHolder, xlmOf } from "./reads.ts";
import { requireOutcome, simulate, type Access } from "./requests.ts";
import { EXPIRED } from "./terms.ts";
import type { CallState } from "./types.ts";
import { addressValue, amountValue, mentions } from "./values.ts";
import { addNew } from "./verdict.ts";

/** What playing the whole call once shows. */
interface Rehearsal {
  readonly problems: readonly Finding<RefusalCode | UncheckedCode>[];
  readonly warnings: readonly Finding<WarningCode>[];
}

/** Error of a classic asset's contract: "operation invalid on issuer". */
const INVALID_ON_ISSUER = 2;

/** Payments to simulate: two different ones when the amount is left open. */
const amountsToTry = (call: Call): bigint[] =>
  allArgs(call).some(({ kind }) => kind === "all") ? [call.amount, call.amount * 2n + 1n] : [call.amount];

const failing = (reason: string) => `The call fails, so the money would only come back after the date: ${reason}`;

/**
 * Plays the single step of a call in the name of a public account that has
 * the funds, and compares what it needs with what the call declares.
 *
 * `auth` is undefined if what it needs cannot be written in an address. That
 * account can have rights of its own, above all when it issues the token:
 * nothing is accepted before `rehearse`.
 */
export async function studyCall(access: Access, call: Call): Promise<{
  auth?: Step["auth"];
  /** The account that paid in the simulation. */
  payer?: string;
  problems: Finding<RefusalCode | UncheckedCode>[];
  authProblems: Finding<RefusalCode>[];
  warnings: Finding<WarningCode>[];
}> {
  const cannot = (code: UncheckedCode, message: string) => ({ problems: [{ code, message }], authProblems: [], warnings: [] });
  const [step, ...others] = call.steps;
  if (!step || others.length > 0) return cannot("SEVERAL_STEPS", "The call has several steps, which cannot be simulated together before the address is paid");
  const args = allArgs(call);
  if (args.some(({ kind }) => kind === "held")) return cannot("HELD_BALANCE", "The call uses the balance of another token, unknown before it runs");

  // With an amount left open, two different amounts show which values follow it.
  const amounts = amountsToTry(call);
  const issuer = await issuerOf(access, call.token);
  const payer = issuer ?? (await xlmHolder(access, call.token, amounts.at(-1)!));
  if (!payer) {
    return call.token === xlmOf(access)
      ? cannot("NOT_ENOUGH_TEST_FUNDS", "No public account holds enough XLM to simulate this payment")
      : cannot("TOKEN_NOT_CHECKABLE", "This token is not a classic Stellar asset: the SDK has no account to simulate the payment with");
  }
  if (call.refund === payer || args.some((arg) => arg.kind === "is" && mentions(arg.value, payer))) {
    return cannot("CHECKER_IN_CALL", `The call involves ${payer}, the account that simulations are made with, so they would prove nothing`);
  }

  const { symbol, decimals } = await readToken(access, call.token);
  const problems = new Map<string, Finding<RefusalCode | UncheckedCode>>();
  const authProblems = new Map<string, Finding<RefusalCode>>();
  const warnings = new Map<string, Finding<WarningCode>>();
  const found = () => ({ problems: [...problems.values()], authProblems: [...authProblems.values()], warnings: [...warnings.values()] });
  const trials: { auth: Inspection["auth"]; received: bigint }[] = [];
  for (const received of amounts) {
    const plain = { to: step.to, func: step.func, args: fillArgs(step.args, payer, received) };
    const declared = step.auth.map((sub) => ({ to: sub.to, func: sub.func, args: fillArgs(sub.args, payer, received) }));
    let simulation: rpc.Api.SimulateTransactionResponse;
    try {
      simulation = await simulate(access, payer, plain);
    } catch (error) {
      if (!(error instanceof SendrunError) || error.code !== "NETWORK") throw error;
      // What an earlier amount showed stays true.
      problems.set(error.code, { code: error.code, message: error.message });
      return { payer, ...found() };
    }
    if (rpc.Api.isSimulationError(simulation)) {
      const failure = readFailure(simulation);
      if (payer === issuer && failure.contract === call.token && failure.code === INVALID_ON_ISSUER) {
        // Issuers cannot do everything a holder can, such as burning. Without
        // a contract in between, the rehearsal is enough to tell.
        if (step.to === call.token) return { auth: [], payer, problems: [], authProblems: compareAuth(declared, []), warnings: [] };
        return cannot("CHECKER_REJECTED", `The token refuses the call from its own issuer, the account that simulations are made with; it may accept it from an address: ${failure.text}`);
      }
      const message = failing(failure.text);
      return { problems: [{ code: "CALL_FAILS", message }], authProblems: [], warnings: [] };
    }
    const result = inspect(simulation, {
      call: plain,
      token: call.token,
      payer,
      expected: received,
      show: (amount) => `${formatAmount(amount, decimals)} ${symbol}`,
    });
    for (const problem of [...result.refusals, ...result.unchecked]) problems.set(problem.code, problem);
    for (const warning of result.warnings) warnings.set(warning.code, warning);
    for (const problem of compareAuth(declared, result.auth)) authProblems.set(problem.code, problem);
    trials.push({ auth: result.auth, received });
  }
  const auth = generalize(trials, payer);
  return { ...(auth && { auth }), payer, ...found() };
}

/**
 * Plays the whole call with the real relay as its payer: one simulation in
 * which `funder` pays the address, then the factory triggers it. Whatever the
 * rights of the account used in `studyCall`, the relay does not have them.
 *
 * With an amount left open, a larger payment is played too: the target may
 * ask for more above a limit.
 *
 * @param warnings receives those that are not there yet
 * @returns the problems
 */
export async function rehearse(access: Access, call: Call, state: CallState, funder: string, warnings: Finding<WarningCode>[]): Promise<Rehearsal["problems"]> {
  // What is missing from a one-time address: more would be refunded.
  const amounts = call.once ? [call.amount - state.balance] : amountsToTry(call);
  for (const amount of amounts) {
    const played = await play(access, call, state.address, funder, amount);
    addNew(warnings, played.warnings);
    if (played.problems.length > 0) return played.problems;
  }
  return [];
}

/** One simulation of `rehearse`, in which `relay` is paid `amount`. */
async function play(access: Access, call: Call, relay: string, funder: string, amount: bigint): Promise<Rehearsal> {
  const problem = (code: RefusalCode | UncheckedCode, message: string) => ({ problems: [{ code, message }], warnings: [] });
  const args = [addressValue(access.network.factory), callToScVal(call), addressValue(relay), addressValue(funder), amountValue(amount)];
  const simulation = await simulate(access, funder, { to: access.network.rehearsal, func: "play", args });
  if (rpc.Api.isSimulationError(simulation)) {
    // The payment comes first: without it, the call was not even tried.
    if (!called(simulation, access.network.rehearsal)) {
      return problem("NETWORK", `The contract that rehearses calls, ${access.network.rehearsal}, does not work on this network: this says nothing about the call`);
    }
    const { contract: from, code, text } = readFailure(simulation);
    return from === relay && code !== undefined && CONTRACT_ERRORS[code] === "WRONG_SPEND"
      ? problem("WRONG_AMOUNT", "The call does not spend what it announces when an address makes it: it would never run")
      : problem("CALL_FAILS", failing(text));
  }
  if (requireOutcome(simulation.result?.retval) !== "ran") return problem("EXPIRED", EXPIRED.message);
  const funding = { to: call.token, func: "transfer", args: [addressValue(funder), addressValue(relay), amountValue(amount)] };
  const { refusals, warnings } = inspectRehearsal(simulation, { relay, token: call.token, funder, funding });
  return { problems: refusals, warnings };
}

/** Compares two lists of nested calls, whatever their order. */
function compareAuth(declared: readonly PlainCall[], needed: readonly PlainCall[]): Finding<RefusalCode>[] {
  const left = needed.map(callKey);
  const unused = declared.filter((call) => {
    const index = left.indexOf(callKey(call));
    if (index >= 0) left.splice(index, 1);
    return index < 0;
  });
  const problems: Finding<RefusalCode>[] = [];
  if (unused.length > 0) {
    const names = unused.map(({ to, func }) => `"${func}" of ${to}`).join(", ");
    problems.push({ code: "UNUSED_AUTHORIZATION", message: `The call authorizes more than it needs: ${names}. The target could use it to take money` });
  }
  if (left.length > 0) {
    problems.push({ code: "MISSING_AUTHORIZATION", message: "The call lacks an authorization that the target needs: it would never run" });
  }
  return problems;
}
