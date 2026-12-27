import { rpc, type Transaction } from "@stellar/stellar-sdk";
import { SendrunError } from "./errors.ts";
import { ask, isRun, readOutcome, type Access } from "./requests.ts";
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
  // Not `NETWORK`, which invites to try again: the transaction may have landed.
  const unknown = (cause: unknown): never => {
    throw new SendrunError("TRANSACTION_PENDING", "No answer tells what became of the transaction: look it up before sending another", { hash, cause });
  };
  for (let sends = 1; ; sends++) {
    const sent = await ask(send).catch(unknown);
    if (sent.status === "PENDING" || sent.status === "DUPLICATE") break;
    if (sent.status === "ERROR" || sends === SENDS) {
      // After a silence, the refusal may only mean that it already landed.
      if (!heard) break;
      const reason = sent.errorResult ? `: ${sent.errorResult.result.type}` : "";
      throw new SendrunError("TRANSACTION_FAILED", `The network did not take the transaction${reason}`, { hash });
    }
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
  const result = await ask(() => server.pollTransaction(hash, { attempts: 60 })).catch(unknown);
  if (result.status === rpc.Api.GetTransactionStatus.NOT_FOUND) {
    throw new SendrunError("TRANSACTION_PENDING", "The transaction has no result yet: look it up before sending another", { hash });
  }
  if (result.status === rpc.Api.GetTransactionStatus.FAILED) {
    throw new SendrunError("TRANSACTION_FAILED", "The transaction failed and moved nothing except its fee: build it again", { hash });
  }
  if (!isRun(transaction, network.factory)) return { hash };
  const outcome = readOutcome(result.returnValue);
  // Not a success, which would pass for a paid invoice, nor an invitation to send again.
  if (!outcome) throw new SendrunError("TRANSACTION_PENDING", "The transaction landed, but the server does not say if the call ran or was refunded: read the state of the address, do not send another", { hash });
  return { hash, outcome };
}
