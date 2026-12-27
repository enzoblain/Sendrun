import { Keypair, xdr, type Transaction } from "@stellar/stellar-sdk";
import { hex, SendrunError } from "sendrun";
import { sendrun, server } from "./network.ts";
import { AccountError, ResultUnknown } from "./text.ts";

/** A signed transaction, with what it takes to learn later what became of it. */
export interface Sent {
  readonly hash: string;
  /** Unix time after which the network can no longer accept it. */
  readonly expires: number;
}

/** The hash of a transaction, as explorers write it. */
export const hashOf = (transaction: Transaction): string => hex(transaction.hash());

/** What to remember of a transaction to look it up later. */
export const sentOf = (transaction: Transaction): Sent => ({
  hash: hashOf(transaction),
  expires: Number(transaction.timeBounds?.maxTime ?? 0) || Number.MAX_SAFE_INTEGER,
});

/**
 * Whether an account is on testnet. Undefined when the server does not tell:
 * its `getAccount` says "not found" for that too.
 */
export async function exists(address: string): Promise<boolean | undefined> {
  const accountId = Keypair.fromPublicKey(address).xdrPublicKey();
  try {
    const { entries } = await server.getLedgerEntries(xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId })));
    return entries.length > 0;
  } catch {
    return undefined;
  }
}

/**
 * Builds a transaction that `address` will send. A new wallet has no account
 * yet, which the SDK reports like a server that is down: this tells them apart.
 *
 * @throws AccountError if the account does not exist, else what `build` throws
 */
export async function buildFrom<T>(address: string, build: (address: string) => Promise<T>): Promise<T> {
  try {
    return await build(address);
  } catch (error) {
    if (!(error instanceof SendrunError) || error.code !== "NETWORK" || (await exists(address)) !== false) throw error;
    throw new AccountError("Your account does not exist on testnet yet", 'Open the account panel with the button at the top, choose "Get test XLM" (free), then try again.');
  }
}

/**
 * Sends a signed transaction and waits for its result.
 *
 * @throws ResultUnknown if no answer came: it may have landed all the same
 * @throws SendrunError `TRANSACTION_FAILED`
 */
export async function send(transaction: Transaction): Promise<string> {
  try {
    return (await sendrun.submit(transaction)).hash;
  } catch (error) {
    if (error instanceof SendrunError && (error.code === "NETWORK" || error.code === "TRANSACTION_PENDING")) {
      throw new ResultUnknown(hashOf(transaction), { cause: error });
    }
    throw error;
  }
}

/** Seconds during which a transaction can land, at the very most: they are made for two minutes. */
const LIFETIME = 600;

/**
 * Asks the chain what became of a transaction. `never` is certain: it is not
 * there, and the time during which it could land has passed. `forgotten` is
 * not: the server no longer keeps the ledgers of that time.
 */
export async function lookUp({ hash, expires }: Sent): Promise<"landed" | "failed" | "never" | "forgotten" | "unknown"> {
  try {
    const answer = await server.getTransaction(hash);
    if (answer.status === "SUCCESS") return "landed";
    if (answer.status === "FAILED") return "failed";
    if (Number(answer.latestLedgerCloseTime) <= expires) return "unknown";
    return Number(answer.oldestLedgerCloseTime) < expires - LIFETIME ? "never" : "forgotten";
  } catch {
    return "unknown";
  }
}
