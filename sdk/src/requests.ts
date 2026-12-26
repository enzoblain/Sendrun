import { Account, Contract, rpc, scValToNative, StrKey, TransactionBuilder, xdr, type Transaction } from "@stellar/stellar-sdk";
import { authorizesOnly, type AuthorizedCall, type PlainCall } from "./authorization.ts";
import { computeAddress } from "./address.ts";
import type { Call } from "./call.ts";
import { CONTRACT_ERRORS, SendrunError } from "./errors.ts";
import { readFailure } from "./failure.ts";
import type { Network } from "./network.ts";
import type { Outcome } from "./types.ts";

/** The network, the server that answers for it, and the fee offered to it. */
export interface Access {
  readonly network: Network;
  readonly server: rpc.Server;
  /** On top of the resources, in stroops. */
  readonly fee: string;
}

/** Source of read-only simulations: the account whose key is all zeros. */
export const NOBODY = StrKey.encodeEd25519PublicKey(new Uint8Array(32));

/** What a function that changes nothing returns. */
export async function view(access: Access, target: string, func: string, args: xdr.ScVal[] = []): Promise<xdr.ScVal> {
  const simulation = await simulate(access, NOBODY, { to: target, func, args });
  if (rpc.Api.isSimulationError(simulation)) throw failureOf(access, simulation, target);
  return simulation.result?.retval ?? xdr.ScVal.scvVoid();
}

/** Plays a call without a signature. */
export async function simulate(access: Access, source: string, { to, func, args }: PlainCall): Promise<rpc.Api.SimulateTransactionResponse> {
  const transaction = transactionOf(access, new Account(source, "0"), to, func, args, 0);
  // Some targets let the token alone ask for the authorization, which only
  // this mode records; the relay can give it.
  return ask(() => access.server.simulateTransaction(transaction, undefined, "record_allow_nonroot"));
}

/**
 * A transaction ready to sign, and what it returns.
 *
 * @param allowed the only thing that signing may authorize, if anything
 */
export async function build(access: Access, source: string, target: string, func: string, args: xdr.ScVal[], allowed: AuthorizedCall | undefined, call?: Call) {
  if (!StrKey.isValidEd25519PublicKey(source)) throw new SendrunError("INVALID_ARGUMENT", "Transactions are sent by an account (G...)");
  let account: Account;
  try {
    account = await access.server.getAccount(source);
  } catch (cause) {
    throw new SendrunError("NETWORK", `The account ${source} cannot be read: it may not exist yet`, { cause });
  }
  const transaction = transactionOf(access, account, target, func, args, 120);
  // Records every authorization, so that an unexpected one can be named.
  const simulation = await ask(() => access.server.simulateTransaction(transaction, undefined, "record_allow_nonroot"));
  if (rpc.Api.isSimulationError(simulation)) throw failureOf(access, simulation, target, call);
  const ready = rpc.assembleTransaction(transaction, simulation).build();
  const [operation] = ready.operations;
  if (operation?.type !== "invokeHostFunction" || !authorizesOnly(operation.auth ?? [], allowed)) {
    throw new SendrunError(
      "UNEXPECTED_AUTHORIZATION",
      `Signing this transaction would authorize something else than ${allowed ? `"${func}"` : "sending it"}: a contract it calls may be trying to take money`,
    );
  }
  return { transaction: ready, fee: BigInt(ready.fee), result: simulation.result?.retval ?? xdr.ScVal.scvVoid() };
}

function transactionOf(access: Access, account: Account, target: string, func: string, args: readonly xdr.ScVal[], timeout: number): Transaction {
  return new TransactionBuilder(account, { fee: access.fee, networkPassphrase: access.network.passphrase })
    .addOperation(new Contract(target).call(func, ...args))
    .setTimeout(timeout)
    .build();
}

/** Names an error of Sendrun's own contracts, and only theirs. */
function failureOf(access: Access, simulation: rpc.Api.SimulateTransactionErrorResponse, target: string, call?: Call): SendrunError {
  const { contract: from, code, text } = readFailure(simulation);
  const factory = access.network.factory;
  const relay = call && target === factory ? addressOf(call, access.network) : undefined;
  const name = code !== undefined && from !== undefined && (from === factory || from === relay) ? CONTRACT_ERRORS[code] : undefined;
  return new SendrunError(name ?? "TARGET_FAILED", name ? `${name}: ${text}` : text);
}

/** The address of a call that may be malformed, to recognize its relay. */
function addressOf(call: Call, network: Network): string | undefined {
  try {
    return computeAddress(call, network);
  } catch {
    return undefined;
  }
}

/**
 * What a `run` did, from the value that the factory returned. Never throws.
 *
 * @returns undefined if it is not the value of a `run`
 */
export function readOutcome(value: xdr.ScVal | undefined): Outcome | undefined {
  return value?.type === "scvU32" ? ([undefined, "ran", "refunded"] as const)[value.u32] : undefined;
}

/**
 * The same, for a value that must be the one of a `run`.
 *
 * @throws SendrunError `NETWORK` if it is not
 */
export function requireOutcome(value: xdr.ScVal | undefined): Outcome {
  const outcome = readOutcome(value);
  if (!outcome) throw new SendrunError("NETWORK", "The factory answered an unknown outcome");
  return outcome;
}

/** True for a transaction that calls `run` of the factory. */
export function isRun(transaction: Transaction, factory: string): boolean {
  const [operation] = transaction.operations;
  if (operation?.type !== "invokeHostFunction" || operation.func.type !== "hostFunctionTypeInvokeContract") return false;
  const { contractAddress, functionName } = operation.func.invokeContract;
  return functionName.toString() === "run" && scValToNative(xdr.ScVal.scvAddress(contractAddress)) === factory;
}

const networkError = (cause: unknown): SendrunError =>
  new SendrunError("NETWORK", "The RPC server did not answer as expected. This says nothing about the call: try again", { cause });

/**
 * Sends a request that is safe to repeat. Public servers often answer that they
 * are busy: twice more is enough to spare most callers a false "cannot check".
 */
export async function ask<T>(request: () => Promise<T>): Promise<T> {
  for (const wait of [500, 1_500, undefined]) {
    try {
      return await request();
    } catch (cause) {
      if (wait === undefined || isMissing(cause)) throw networkError(cause);
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
  throw networkError(undefined);
}

/** The Stellar SDK rejects with `{ code: 404 }` for an entry that does not exist. */
export const isMissing = (cause: unknown): boolean => (cause as { code?: unknown } | undefined)?.code === 404;
