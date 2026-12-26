import { rpc, type Transaction } from "@stellar/stellar-sdk";
import { SendrunError } from "./errors.ts";
import { ask, isRun, requireOutcome, type Access } from "./requests.ts";
import type { Outcome } from "./types.ts";
import { hex } from "./values.ts";

/** Times a transaction is handed to a network that is busy. */
const SENDS = 6;

/** See `Sendrun.submit`. */
export async function submit({ server, network }: Access, transaction: Transaction): Promise<{ readonly hash: string; readonly outcome?: Outcome }> {
  const hash = hex(transaction.hash());
  // `ask` sends again after a silence: only this tells that there was one.
  let heard = true;
  const send = () =>
    server.sendTransaction(transaction).catch((cause: unknown) => {
      heard = false;
      throw cause;
    });
  for (let sends = 1; ; sends++) {
    const sent = await ask(send);
    if (sent.status === "PENDING" || sent.status === "DUPLICATE") break;
    if (sent.status === "ERROR" || sends === SENDS) {
      // After a silence, the refusal may only mean that it already landed.
      if (!heard) break;
      const reason = sent.errorResult ? `: ${sent.errorResult.result.type}` : "";
      throw new SendrunError("TRANSACTION_FAILED", `The network did not take the transaction${reason}`, { hash });
    }
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
  const result = await ask(() => server.pollTransaction(hash, { attempts: 60 }));
  if (result.status === rpc.Api.GetTransactionStatus.NOT_FOUND) {
    throw new SendrunError("TRANSACTION_PENDING", "The transaction has no result yet: look it up before sending another", { hash });
  }
  if (result.status === rpc.Api.GetTransactionStatus.FAILED) {
    throw new SendrunError("TRANSACTION_FAILED", "The transaction failed and moved nothing: build it again", { hash });
  }
  const outcome = isRun(transaction, network.factory) && result.returnValue ? requireOutcome(result.returnValue) : undefined;
  return { hash, ...(outcome && { outcome }) };
}
