import { StrKey, type rpc } from "@stellar/stellar-sdk";
import { readAddress, readSymbol, visibleText } from "./values.ts";

/** Whether a simulation got as far as `contract` calling another one. */
export const called = ({ events }: rpc.Api.SimulateTransactionErrorResponse, contract: string): boolean =>
  events.some(
    ({ event }) =>
      event.contractId && StrKey.encodeContract(event.contractId.value) === contract && readSymbol(event.body.value.topics[0]) === "fn_call",
  );

/** Why a simulation failed. */
export interface Failure {
  /** Contract that raised the error first. */
  readonly contract?: string;
  /** Its own error code, if it gave one. */
  readonly code?: number;
  /** One line for people. */
  readonly text: string;
}

/**
 * Finds the contract where a failure started. The code alone is ambiguous: an
 * error 2 of the target and an error 2 of the relay come out the same.
 */
export function readFailure(simulation: rpc.Api.SimulateTransactionErrorResponse): Failure {
  const text = visibleText(simulation.error.split("\n")[0]!.trim());
  for (const { event } of simulation.events) {
    const { topics, data } = event.body.value;
    if (readSymbol(topics[0]) !== "error" || !event.contractId) continue;
    const error = topics[1];
    const contract = StrKey.encodeContract(event.contractId.value);
    const code = error?.type === "scvError" && error.error.type === "sceContract" ? error.error.contractCode : undefined;
    const [detail, about] = data.type === "scvVec" ? (data.vec ?? []) : [data];
    // Such as "trustline entry is missing for account", then the account.
    const who = readAddress(about);
    const said = detail?.type === "scvString" ? `: ${visibleText(detail.str.toString())}${who ? ` ${who}` : ""}` : "";
    return { contract, ...(code !== undefined && { code }), text: `${text} in ${contract}${said}` };
  }
  return { text };
}
