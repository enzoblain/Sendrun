import { Address, xdr } from "@stellar/stellar-sdk";
import type { Call } from "sendrun";
import { server } from "./network.ts";

/** Something that happened at an address, read from the network. */
export interface Happening {
  readonly kind: "paid" | "ran" | "refunded";
  readonly hash: string;
  /** ISO date of its ledger. */
  readonly at: string;
}

/** Ledgers read back, about 14 hours: what one request can cover. */
const SPAN = 9_900;
const symbol = (name: string): string => xdr.ScVal.scvSymbol(name).toXdr("base64");

/**
 * Recent payments, runs and refunds of an address. Older ones are only in the
 * explorer: this is for display, the state comes from the factory.
 */
export async function readHistory(call: Call, address: string): Promise<Happening[]> {
  const { latestLedger } = await server.getHealth();
  const to = new Address(address).toScVal().toXdr("base64");
  const { events } = await server.getEvents({
    startLedger: latestLedger - SPAN,
    filters: [
      { type: "contract", contractIds: [address], topics: [[symbol("ran")], [symbol("refunded"), "*", "*"]] },
      { type: "contract", contractIds: [call.token], topics: [[symbol("transfer"), "*", to, "*"], [symbol("transfer"), "*", to]] },
    ],
    limit: 100,
  });
  return events.map(({ topic, txHash, ledgerClosedAt }) => {
    const [name] = topic;
    const text = name?.type === "scvSymbol" ? name.sym.toString() : "";
    return { kind: text === "ran" || text === "refunded" ? text : "paid", hash: txHash, at: ledgerClosedAt };
  });
}
