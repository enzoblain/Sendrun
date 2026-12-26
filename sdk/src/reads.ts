import { Asset, contract, scValToNative, StrKey } from "@stellar/stellar-sdk";
import { deriveAddress } from "./address.ts";
import type { Call } from "./call.ts";
import { callToScVal } from "./encoding.ts";
import { SendrunError, type Finding, type WarningCode } from "./errors.ts";
import { ContractInterface } from "./interface.ts";
import type { KnownToken } from "./network.ts";
import { ask, isMissing, view, type Access } from "./requests.ts";
import type { CallState, Token } from "./types.ts";
import { addressValue, visibleText } from "./values.ts";

const STATUS = ["open", "ready", "done", "expired"] as const;

/** See `Sendrun.readInterface`. */
export async function readInterface(access: Access, target: string): Promise<ContractInterface> {
  if (!StrKey.isValidContract(target)) throw new SendrunError("NO_CONTRACT", `"${target}" is not a contract address (C...)`);
  const { passphrase: networkPassphrase, rpcUrl } = access.network;
  try {
    const client = await ask(() => contract.Client.from({ contractId: target, networkPassphrase, rpcUrl, server: access.server }));
    return new ContractInterface(client.spec);
  } catch (error) {
    if (!(error instanceof SendrunError && isMissing(error.cause))) throw error;
    throw new SendrunError("NO_CONTRACT", `There is no contract at ${target} on this network`, { cause: error.cause });
  }
}

/** See `Sendrun.readState`. */
export async function readState(access: Access, call: Call): Promise<CallState> {
  const value = await view(access, access.network.factory, "state", [callToScVal(call)]);
  const { at, status, balance } = scValToNative(value) as { at: string; status: number; balance: bigint };
  const name = STATUS[status];
  if (!name) throw new SendrunError("NETWORK", `The factory answered an unknown status: ${status}`);
  return { address: at, status: name, balance };
}

/** A token of the network's own list: its address decides, never its name. */
export const knownToken = (access: Access, address: string): KnownToken | undefined =>
  Object.values(access.network.tokens).find((token) => token.address === address);

/** See `Sendrun.readToken`. */
export async function readToken(access: Access, address: string): Promise<Token> {
  const known = knownToken(access, address);
  if (known) return { ...known, known: true };
  const [symbol, decimals] = await Promise.all([view(access, address, "symbol"), view(access, address, "decimals")]);
  return { address, symbol: visibleText(String(scValToNative(symbol))), decimals: Number(scValToNative(decimals)), known: false };
}

/** See `Sendrun.readBalance`. */
export async function readBalance(access: Access, token: string, address: string): Promise<bigint> {
  return scValToNative(await view(access, token, "balance", [addressValue(address)])) as bigint;
}

/** Contract of XLM on this network. */
export function xlmOf(access: Access): string {
  return Asset.native().contractId(access.network.passphrase);
}

/**
 * Issuer of a classic asset, which can always pay in it. The name of the
 * token is only trusted if it leads back to the token's own address.
 */
export async function issuerOf(access: Access, token: string): Promise<string | undefined> {
  if (token === xlmOf(access)) return undefined;
  let name: string;
  try {
    name = String(scValToNative(await view(access, token, "name")));
  } catch (error) {
    if (error instanceof SendrunError && error.code === "TARGET_FAILED") return undefined;
    throw error;
  }
  const [code, issuer, ...rest] = name.split(":");
  if (!code || !issuer || rest.length > 0 || !/^[A-Za-z0-9]{1,12}$/.test(code) || !StrKey.isValidEd25519PublicKey(issuer)) return undefined;
  return new Asset(code, issuer).contractId(access.network.passphrase) === token ? issuer : undefined;
}

/** A public account that holds this much XLM, if the token is XLM. */
export async function xlmHolder(access: Access, token: string, amount: bigint): Promise<string | undefined> {
  if (token !== xlmOf(access)) return undefined;
  for (const holder of access.network.xlmHolders) {
    // Accounts must keep a few XLM of their own.
    if ((await readBalance(access, token, holder)) >= amount + 1_000_000_000n) return holder;
  }
  return undefined;
}

/** The factory's own answer, which must give the address computed here. */
export async function confirmedState(access: Access, call: Call, now: () => bigint): Promise<CallState> {
  const state = await readState(access, call);
  const address = deriveAddress(call, access.network, now());
  if (state.address !== address) {
    throw new SendrunError("ADDRESS_MISMATCH", `The factory gives ${state.address} for this call, the SDK ${address}: do not pay either`);
  }
  return state;
}

/** The interface of a contract, or a warning if it cannot be read. */
export async function interfaceOrWarning(access: Access, target: string, warnings: Finding<WarningCode>[]): Promise<ContractInterface | undefined> {
  try {
    return await readInterface(access, target);
  } catch (error) {
    if (!(error instanceof SendrunError)) throw error;
    if (error.code === "NO_CONTRACT") throw error;
    warnings.push({ code: "TYPES_UNKNOWN", message: `The interface of ${target} cannot be read: the types of the arguments were not compared` });
    return undefined;
  }
}
