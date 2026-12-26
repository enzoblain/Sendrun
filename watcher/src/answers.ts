/** Asks the RPC server, and decodes the values it answers one by one. */
import { Address, scValToNative, xdr } from "@stellar/stellar-sdk";
import { SendrunError } from "sendrun";
import { plain } from "./log.ts";

/** One try: the watcher does its own waiting, longer than the SDK's. */
export async function ask<T>(request: () => Promise<T>): Promise<T> {
  try {
    return await request();
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : (cause as { message?: unknown } | undefined)?.message;
    throw new SendrunError("NETWORK", `The RPC server did not answer as expected: ${plain(reason ?? "no reason given")}`, { cause });
  }
}

/**
 * Requests are read raw and each value is decoded alone: one that cannot be
 * read, sent by a stranger, must not make the others of the same page fail.
 *
 * @returns undefined for such a value
 */
export function parse(value: string | undefined): xdr.ScVal | undefined {
  try {
    return value === undefined ? undefined : xdr.ScVal.fromXdr(value, "base64");
  } catch {
    return undefined;
  }
}

/** The same for a ledger entry: undefined if it cannot be read. */
export function parseEntry(value: string): xdr.LedgerEntryData | undefined {
  try {
    return xdr.LedgerEntryData.fromXdr(value, "base64");
  } catch {
    return undefined;
  }
}

/** The amount in an encoded value; zero if there is none that can be read. */
export function amountOf(value: string): bigint {
  const amount = scValToNative(parse(value) ?? xdr.ScVal.scvVoid()) as unknown;
  return typeof amount === "bigint" ? amount : 0n;
}

/** Where the contract of a classic asset keeps the balance of an address. */
export const balanceKey = (token: string, address: string): xdr.LedgerKey =>
  xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(token).toScAddress(),
      key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Balance"), new Address(address).toScVal()]),
      durability: xdr.ContractDataDurability.persistent,
    }),
  );

/** The balance kept by the contract of a classic asset; zero for any other. */
export function readBalance(entry: xdr.LedgerEntryData | undefined): bigint {
  if (entry?.type !== "contractData" || entry.contractData.val.type !== "scvMap") return 0n;
  const { amount } = scValToNative(entry.contractData.val) as { amount?: unknown };
  return typeof amount === "bigint" ? amount : 0n;
}

/** A contract itself, or undefined if the entry is missing or something else. */
export function readInstance(entry: xdr.LedgerEntryData | undefined): xdr.ScContractInstance | undefined {
  return entry?.type === "contractData" && entry.contractData.val.type === "scvContractInstance" ? entry.contractData.val.instance : undefined;
}

/** Hash of the code, or undefined for a contract without any, such as that of a classic asset. */
export const codeOf = ({ executable }: xdr.ScContractInstance): string | undefined =>
  executable.type === "contractExecutableWasm" ? Buffer.from(executable.wasmHash.value).toString("hex") : undefined;

/** The text of a symbol, or undefined for any other value. */
export const readSymbol = (value: xdr.ScVal | undefined): string | undefined => (value?.type === "scvSymbol" ? value.sym.toString() : undefined);

/** The address in a value, or undefined if there is none that can be read. */
export function readAddress(value: xdr.ScVal | undefined): string | undefined {
  try {
    return value?.type === "scvAddress" ? Address.fromScVal(value).toString() : undefined;
  } catch {
    return undefined;
  }
}
