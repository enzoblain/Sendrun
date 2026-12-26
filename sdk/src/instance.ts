import type { xdr } from "@stellar/stellar-sdk";
import { hex, readSymbol } from "./values.ts";

/** What the network keeps of a contract itself, or undefined if the entry is missing or something else. */
export function readInstance(entry: xdr.LedgerEntryData | undefined): xdr.ScContractInstance | undefined {
  return entry?.type === "contractData" && entry.contractData.val.type === "scvContractInstance" ? entry.contractData.val.instance : undefined;
}

/** SHA-256 of a contract's code, or undefined for a contract without any, such as that of a classic asset. */
export function codeHash({ executable }: xdr.ScContractInstance): string | undefined {
  return executable.type === "contractExecutableWasm" ? hex(executable.wasmHash.value) : undefined;
}

/** SHA-256 of the relay's code, which the factory keeps forever in its instance; undefined if this is not a factory. */
export function relayCodeHash(factory: xdr.ScContractInstance | undefined): string | undefined {
  const code = factory?.storage?.find(({ key }) => readSymbol(key) === "code")?.val;
  return code?.type === "scvBytes" ? hex(code.bytes.value) : undefined;
}
