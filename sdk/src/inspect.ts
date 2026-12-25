import { Address, scValToNative, StrKey, xdr, type rpc } from "@stellar/stellar-sdk";
import type { Arg } from "./call.ts";
import type { Finding, RefusalCode, UncheckedCode, WarningCode } from "./errors.ts";
import { mentions, readAddress, readSymbol, sameValue, visibleText } from "./values.ts";

/** A contract call with every value filled in. */
export interface PlainCall {
  readonly to: string;
  readonly func: string;
  readonly args: readonly xdr.ScVal[];
}

/** What a successful simulation says about a target. */
export interface Inspection {
  /** Nested calls the payer must authorize, listed flat. */
  readonly auth: readonly PlainCall[];
  readonly refusals: Finding<RefusalCode>[];
  readonly unchecked: Finding<UncheckedCode>[];
  readonly warnings: Finding<WarningCode>[];
}

/** The context of a simulation made in the name of `payer`. */
export interface Trial {
  readonly call: PlainCall;
  readonly token: string;
  /** Account standing in for the paid address. */
  readonly payer: string;
  /** What the call must spend. */
  readonly expected: bigint;
  /** Writes an amount for people. */
  readonly show: (amount: bigint) => string;
}

export const callKey = (call: PlainCall): string =>
  JSON.stringify([call.to, call.func, ...call.args.map((arg) => arg.toXdr("base64"))]);

/** A call that a transaction makes its signer authorize, with the one inside it. */
export interface AuthorizedCall extends PlainCall {
  readonly inside?: AuthorizedCall;
}

/**
 * Whether signing a transaction authorizes `expected` and nothing else, or
 * nothing at all without `expected`. Signing covers every nested call: a token
 * could slip the transfer of another one into its own.
 */
export function authorizesOnly(entries: readonly xdr.SorobanAuthorizationEntry[], expected?: AuthorizedCall): boolean {
  const same = (invocation: xdr.SorobanAuthorizedInvocation, wanted: AuthorizedCall): boolean => {
    const made = plainCall(invocation);
    if (!made || callKey(made) !== callKey(wanted)) return false;
    const [nested, ...others] = invocation.subInvocations;
    if (others.length > 0) return false;
    return wanted.inside ? nested !== undefined && same(nested, wanted.inside) : nested === undefined;
  };
  const [entry, ...others] = entries;
  if (!expected) return entry === undefined;
  // Without an address, the signer is the account that sends the transaction.
  return entry !== undefined && others.length === 0 && signerOf(entry.credentials) === undefined && same(entry.rootInvocation, expected);
}

/** The contract call of an authorization, or undefined for a deployment. */
function plainCall({ function: made }: xdr.SorobanAuthorizedInvocation): PlainCall | undefined {
  if (made.type !== "sorobanAuthorizedFunctionTypeContractFn") return undefined;
  const { contractAddress, functionName, args } = made.contractFn;
  return { to: Address.fromScAddress(contractAddress).toString(), func: functionName.toString(), args };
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

type Party = Pick<Trial, "token" | "payer">;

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

function readAuth(entries: readonly xdr.SorobanAuthorizationEntry[], { call, payer }: Trial) {
  const auth: PlainCall[] = [];
  const others = new Set<string>();
  let creates = false;
  const own = callKey(call);

  const visit = (invocation: xdr.SorobanAuthorizedInvocation, root: boolean): void => {
    const plain = plainCall(invocation);
    if (plain) {
      // The relay calls the target itself, which already counts as its
      // authorization: only what lies deeper has to be listed.
      if (!(root && callKey(plain) === own)) auth.push(plain);
    } else {
      creates = true;
    }
    for (const nested of invocation.subInvocations) visit(nested, false);
  };

  for (const { credentials, rootInvocation } of entries) {
    const signer = signerOf(credentials);
    // The simulated transaction comes from the payer, so its own
    // authorizations carry no address.
    if (signer === undefined || signer === payer) visit(rootInvocation, true);
    else others.add(signer);
  }
  return { auth, others: [...others], creates };
}

function signerOf(credentials: xdr.SorobanCredentials): string | undefined {
  switch (credentials.type) {
    case "sorobanCredentialsSourceAccount":
      return undefined;
    case "sorobanCredentialsAddress":
    case "sorobanCredentialsAddressV2":
      return Address.fromScAddress(credentials.value.address).toString();
    case "sorobanCredentialsAddressWithDelegates":
      return Address.fromScAddress(credentials.value.addressCredentials.address).toString();
  }
}

/**
 * Reads the token events: what left the payer, and what it received.
 * `circular` is what it sent to itself, which another payer would have spent.
 */
function readMoves(events: readonly xdr.DiagnosticEvent[], { token, payer }: Party) {
  let spent = 0n;
  let circular = 0n;
  let contractEvents = 0;
  const otherSpent = new Set<string>();
  const credited = new Set<string>();

  for (const { event, inSuccessfulContractCall } of events) {
    if (event.type.name !== "contract" || !inSuccessfulContractCall || !event.contractId) continue;
    contractEvents += 1;
    const from = StrKey.encodeContract(event.contractId.value);
    const { topics, data } = event.body.value;
    const amount = eventAmount(data);
    if (amount === undefined || amount <= 0n) continue;
    const [first, second] = [readAddress(topics[1]), readAddress(topics[2])];

    // An asset sent by its issuer is created, not moved, and destroyed when it
    // comes back. Its events end with its name, "CODE:ISSUER".
    const asset = topics.at(-1);
    const issued = asset?.type === "scvString" && asset.str.toString().endsWith(`:${payer}`);

    let out = false;
    let into = false;
    switch (readSymbol(topics[0])) {
      case "transfer":
        out = first === payer;
        into = second === payer;
        break;
      case "mint":
        // Some tokens name the administrator before the receiver.
        out = issued;
        into = first === payer || second === payer;
        break;
      case "burn":
        out = first === payer;
        into = issued;
        break;
    }
    if (from === token) {
      spent += (out ? amount : 0n) - (into ? amount : 0n);
      if (out && into) circular += amount;
    } else if (out && !into) otherSpent.add(from);
    else if (into && !out) credited.add(from);
  }
  return { spent, circular, contractEvents, otherSpent, credited };
}

/** The amount of a token event: alone, or in a map beside a payment label. */
function eventAmount(data: xdr.ScVal): bigint | undefined {
  const value = data.type === "scvMap" ? data.map?.find(({ key }) => readSymbol(key) === "amount")?.val : data;
  return value?.type === "scvI128" ? (scValToNative(value) as bigint) : undefined;
}

/** Names under which a contract keeps the owner of something, not a mere payer. */
const OWNER = /owner|holder|deposit|beneficiar|recipient|receiver|creditor|claimant|staker|lender|investor|buyer|member/i;
const TRACE = /payer|paid|receipt|last/i;

/** Finds the payer in what the call wrote. */
function readTraces(changes: readonly rpc.Api.LedgerEntryChange[], { token, payer }: Party) {
  const credited = new Set<string>();
  const recorded = new Set<string>();

  const readEntry = (at: string, key: xdr.ScVal, value: xdr.ScVal): void => {
    if (mentions(key, payer)) {
      credited.add(at);
      return;
    }
    const visit = (item: xdr.ScVal, name: string, alone: boolean): void => {
      if (item.type === "scvMap") {
        for (const { key: field, val } of item.map ?? []) {
          if (mentions(field, payer)) credited.add(at);
          else visit(val, readSymbol(field) ?? "", false);
        }
      } else if (item.type === "scvVec") {
        for (const inner of item.vec ?? []) visit(inner, name, false);
      } else if (mentions(item, payer)) {
        // An entry holding nothing but an address usually says who owns the
        // thing named by its key.
        if (OWNER.test(name) || (alone && !TRACE.test(name))) credited.add(at);
        else recorded.add(`${visibleText(name) || "unnamed"} in ${at}`);
      }
    };
    visit(value, entryName(key), true);
  };

  for (const { before, after } of changes) {
    if (!after) continue;
    const [old, now] = [before?.data, after.data];
    if (now.type === "account" || now.type === "trustline") {
      const { accountId } = now.value;
      // Spending the call's own token is what is expected; see readMoves.
      const gained = now.value.balance - (old?.type === now.type ? old.value.balance : 0n);
      if (gained > 0n && StrKey.encodeEd25519PublicKey(accountId.value.value) === payer) credited.add("another asset");
    } else if (now.type === "contractData") {
      const at = Address.fromScAddress(now.contractData.contract).toString();
      const { key, val } = now.contractData;
      if (at === token || key.type === "scvLedgerKeyNonce") continue;
      if (val.type !== "scvContractInstance") {
        readEntry(at, key, val);
        continue;
      }
      // Everything kept in the instance is rewritten together: compare.
      const previous = old?.type === "contractData" && old.contractData.val.type === "scvContractInstance" ? old.contractData.val.instance.storage : [];
      for (const entry of val.instance.storage ?? []) {
        const same = previous?.some((item) => sameValue(item.key, entry.key) && sameValue(item.val, entry.val));
        if (!same) readEntry(at, entry.key, entry.val);
      }
    }
  }
  return { credited: [...credited], recorded: [...recorded] };
}

const entryName = (key: xdr.ScVal): string => readSymbol(key) ?? (key.type === "scvVec" ? (readSymbol(key.vec?.[0]) ?? "") : "");

/**
 * Turns the nested calls of simulations back into arguments an address can
 * fill in: the payer, and the amount received when it was made to vary.
 *
 * @param trials the same calls, in the same order, for each amount received
 * @returns undefined for a value that cannot be expressed, such as a fee
 * computed from what was received
 */
export function generalize(trials: readonly { auth: readonly PlainCall[]; received: bigint }[], payer: string, open: boolean) {
  const [first, ...rest] = trials;
  if (!first || rest.some(({ auth }) => auth.length !== first.auth.length)) return undefined;

  const toArg = (values: readonly xdr.ScVal[]): Arg | undefined => {
    const value = values[0]!;
    if (readAddress(value) === payer) return { kind: "payer" };
    const same = values.every((other) => sameValue(other, value));
    if (same && !mentions(value, payer)) return { kind: "is", value };
    if (open && values.every((item, index) => item.type === "scvI128" && scValToNative(item) === trials[index]!.received)) return { kind: "all" };
    if (values.every((item) => item.type === "scvVec")) {
      const lists = values.map((item) => (item.type === "scvVec" ? (item.vec ?? []) : []));
      if (lists.some(({ length }) => length !== lists[0]!.length)) return undefined;
      const items = lists[0]!.map((_, index) => toArg(lists.map((list) => list[index]!)));
      return items.includes(undefined) ? undefined : { kind: "list", items: items as Arg[] };
    }
    return undefined;
  };

  const subs = first.auth.map((sub, index) => {
    const versions = trials.map(({ auth }) => auth[index]!);
    if (versions.some(({ to, func, args }) => to !== sub.to || func !== sub.func || args.length !== sub.args.length)) return undefined;
    const args = sub.args.map((_, position) => toArg(versions.map((version) => version.args[position]!)));
    return args.includes(undefined) ? undefined : { to: sub.to, func: sub.func, args: args as Arg[] };
  });
  return subs.includes(undefined) ? undefined : (subs as { to: string; func: string; args: Arg[] }[]);
}

/** Whether a simulation got as far as `contract` calling another one. */
export const called = ({ events }: rpc.Api.SimulateTransactionErrorResponse, contract: string): boolean =>
  events.some(
    ({ event }) =>
      event.contractId && StrKey.encodeContract(event.contractId.value) === contract && readSymbol(event.body.value.topics[0]) === "fn_call",
  );

/** Why a simulation failed. */
export interface Failure {
  /** Contract that raised the error first. */
  readonly contract?: string;
  /** Its own error code, if it gave one. */
  readonly code?: number;
  /** One line for people. */
  readonly text: string;
}

/**
 * Finds the contract where a failure started. The code alone is ambiguous: an
 * error 2 of the target and an error 2 of the relay come out the same.
 */
export function readFailure(simulation: rpc.Api.SimulateTransactionErrorResponse): Failure {
  const text = visibleText(simulation.error.split("\n")[0]!.trim());
  for (const { event } of simulation.events) {
    const { topics, data } = event.body.value;
    if (readSymbol(topics[0]) !== "error" || !event.contractId) continue;
    const error = topics[1];
    const contract = StrKey.encodeContract(event.contractId.value);
    const code = error?.type === "scvError" && error.error.type === "sceContract" ? error.error.contractCode : undefined;
    const [detail, about] = data.type === "scvVec" ? (data.vec ?? []) : [data];
    // Such as "trustline entry is missing for account", then the account.
    const who = readAddress(about);
    const said = detail?.type === "scvString" ? `: ${visibleText(detail.str.toString())}${who ? ` ${who}` : ""}` : "";
    return { contract, ...(code !== undefined && { code }), text: `${text} in ${contract}${said}` };
  }
  return { text };
}
