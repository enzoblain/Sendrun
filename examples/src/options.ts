import { parseArgs } from "node:util";
import { StrKey } from "@stellar/stellar-sdk";
import { parseAmount } from "sendrun";
import type { Hex } from "viem";

/**
 * Reads the only option of a command. Anything else ends the program with the
 * usage, and with `FAIL` on the last line as for any failure.
 */
export function flag(command: string, name: string): boolean {
  try {
    return parseArgs({ options: { [name]: { type: "boolean" } } }).values[name] === true;
  } catch (error) {
    console.error(`Usage: npm run ${command} [-- --${name}]\n\nFAIL: ${(error as Error).message}`);
    process.exit(1);
  }
}

/** What `npm run demo:cctp` is asked: a new payment, or the end of one already burned. */
export type CctpOptions = { readonly resume: Hex } | { readonly amount: string; readonly refund?: string };

/** @throws an error that says what is wrong with the options */
export function readCctpOptions(args: string[]): CctpOptions {
  const { amount, refund, resume } = parseArgs({ args, options: { amount: { type: "string" }, refund: { type: "string" }, resume: { type: "string" } } }).values;
  if (resume !== undefined) {
    if (amount !== undefined || refund !== undefined) throw new Error("--resume goes alone: the amount and the refund address are read from the burn");
    if (!/^0x[0-9a-fA-F]{64}$/.test(resume)) throw new Error("--resume takes the hash of the burn on Arc: 0x, then 64 hexadecimal digits");
    return { resume: resume as Hex };
  }
  if (refund !== undefined && !StrKey.isValidEd25519PublicKey(refund) && !StrKey.isValidContract(refund)) {
    throw new Error("--refund takes a Stellar address (G... or C...): refunds cannot go back to another chain");
  }
  // CCTP carries 6 decimals: a seventh is refused here.
  parseAmount(amount ?? "1", 6);
  return { amount: amount ?? "1", ...(refund && { refund }) };
}
