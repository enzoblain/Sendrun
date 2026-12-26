import { rpc, TransactionBuilder, type Keypair, type Transaction } from "@stellar/stellar-sdk";
import { hex, readOutcome } from "sendrun";
import { ask } from "./answers.ts";
import type { Clock, Receipt } from "./chain.ts";
import { plain } from "./log.ts";

/** Between two questions about a transaction. */
const POLL = 3_000;
/** Times a transaction is handed to a server that is busy or silent. */
const SENDS = 5;
/** Seconds a transaction has to land, by the time of the ledgers. */
const LIFETIME = 120;

/** What sending needs. */
interface Sender {
  readonly server: rpc.Server;
  /** The account that pays the fees. */
  readonly keys: Keypair;
  readonly clock: Clock;
  /** The time by the ledgers, in milliseconds. */
  readonly now: () => number;
}

/** Sends once: the engine simulates again before any other try. */
export async function send(built: Transaction, { server, keys, clock, now }: Sender): Promise<Receipt> {
  // The SDK's time limit follows the local clock: a wrong one would make
  // every transaction expired, or block the watcher until a far limit.
  const maxTime = Math.ceil(now() / 1_000) + LIFETIME;
  const { ext } = built.tx;
  // The library's copy leaves out the resources found by the simulation.
  const sorobanData = ext.type === "sorobanData" ? { sorobanData: ext.value } : {};
  const transaction = TransactionBuilder.cloneFrom(built, { ...sorobanData, timebounds: { minTime: 0, maxTime } }).build();
  transaction.sign(keys);
  const hash = hex(transaction.hash());
  let reason = "it was not included in time";
  // Not the SDK's `submit`: it gives one error for a transaction that was
  // refused, which costs nothing, and for one that landed and failed.
  let heard = true;
  for (let sends = 1; ; sends++) {
    try {
      const sent = await ask(() => server.sendTransaction(transaction));
      if (sent.status === "PENDING" || sent.status === "DUPLICATE") break;
      reason = `the network did not take it: ${sent.errorResult?.result.type ?? sent.status}`;
      // After a silence, the refusal may only mean that it already landed.
      if (heard && (sent.status === "ERROR" || sends === SENDS)) return { status: "dropped", hash, reason };
      if (sent.status === "ERROR") break;
    } catch (error) {
      heard = false;
      reason = plain(error);
    }
    if (sends === SENDS) break;
    await clock.sleep(POLL);
  }
  // Until its time limit it can still land, and sending another one for the
  // same account would only make them exclude each other.
  const deadline = maxTime * 1_000;
  for (;;) {
    try {
      const result = await ask(() => server.getTransaction(hash));
      if (result.status === rpc.Api.GetTransactionStatus.SUCCESS) {
        // Not guessed when it cannot be read: a refund succeeds too.
        const outcome = readOutcome(result.returnValue);
        return { status: "done", hash, fee: BigInt(result.resultXdr.feeCharged), ...(outcome && { outcome }) };
      }
      if (result.status === rpc.Api.GetTransactionStatus.FAILED) return { status: "failed", hash, fee: BigInt(result.resultXdr.feeCharged) };
      if (result.latestLedgerCloseTime * 1_000 > deadline) return { status: "dropped", hash, reason };
    } catch {
      if (now() > deadline + 60_000) return { status: "unknown", hash };
    }
    await clock.sleep(POLL);
  }
}
