import { Address, scValToNative, type xdr } from "@stellar/stellar-sdk";
import type { Arg } from "./call.ts";
import { mentions, readAddress, sameValue } from "./values.ts";

/** A contract call with every value filled in. */
export interface PlainCall {
  readonly to: string;
  readonly func: string;
  readonly args: readonly xdr.ScVal[];
}

/** Two calls with the same contract, function and arguments have the same key. */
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

/** The nested calls that `payer` must authorize for `call`, and who else must sign. */
export function readAuth(entries: readonly xdr.SorobanAuthorizationEntry[], { call, payer }: { readonly call: PlainCall; readonly payer: string }) {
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

/** Who must sign, or undefined for the account that sends the transaction. */
export function signerOf(credentials: xdr.SorobanCredentials): string | undefined {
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
 * Turns the nested calls of simulations back into arguments an address can
 * fill in: the payer, and the amount received when it was made to vary.
 *
 * @param trials the same calls, in the same order, for each amount received.
 * With a single one nothing varies, so an equal amount is taken as fixed
 * @returns undefined for a value that cannot be expressed, such as a fee
 * computed from what was received
 */
export function generalize(trials: readonly { auth: readonly PlainCall[]; received: bigint }[], payer: string) {
  const [first, ...rest] = trials;
  if (!first || rest.some(({ auth }) => auth.length !== first.auth.length)) return undefined;

  const toArg = (values: readonly xdr.ScVal[]): Arg | undefined => {
    const value = values[0]!;
    if (readAddress(value) === payer) return { kind: "payer" };
    const same = values.every((other) => sameValue(other, value));
    if (same && !mentions(value, payer)) return { kind: "is", value };
    if (rest.length > 0 && values.every((item, index) => item.type === "scvI128" && scValToNative(item) === trials[index]!.received)) return { kind: "all" };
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
