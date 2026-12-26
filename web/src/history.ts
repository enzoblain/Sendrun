import { Address, xdr, type rpc } from "@stellar/stellar-sdk";
import { readSymbol, type Call } from "sendrun";
import { server } from "./network.ts";

/** Something that happened at an address, read from the network. */
export interface Happening {
  readonly kind: "paid" | "ran" | "refunded";
  readonly hash: string;
  /** ISO date of its ledger. */
  readonly at: string;
}

/** What was read of the recent events of an address, oldest first. */
export interface History {
  readonly happenings: readonly Happening[];
  /** The most recent ones are missing: these cannot tell what happened last. */
  readonly cut: boolean;
  /** It is cut because the server stopped answering: asking again can help. */
  readonly failed: boolean;
}

/**
 * Ledgers read back, about 14 hours. The server searches 10,000 at a time from
 * the oldest, so a page that is not full has reached the latest one.
 */
const SPAN = 9_900;
/** Events of the first page, enough for almost every address. */
const FIRST_PAGE = 100;
const NEXT_PAGE = 1_000;
/** Pages read after the first one: 5,100 events in all, about 3 MB. */
const MOST_PAGES = 5;
const symbol = (name: string): string => xdr.ScVal.scvSymbol(name).toXdr("base64");

/**
 * Recent payments, runs and refunds of an address. Older ones are only in the
 * explorer. The state comes from the factory: this only tells how a permanent
 * address got there.
 *
 * @returns `cut` if the address has too many events, or if the server stopped
 * answering after the first page
 * @throws if the first page cannot be read
 */
export async function readHistory(call: Call, address: string): Promise<History> {
  const { latestLedger } = await server.getHealth();
  const to = new Address(address).toScVal().toXdr("base64");
  const filters: rpc.Api.EventFilter[] = [
    { type: "contract", contractIds: [address], topics: [[symbol("ran")], [symbol("refunded"), "*", "*"]] },
    { type: "contract", contractIds: [call.token], topics: [[symbol("transfer"), "*", to, "*"], [symbol("transfer"), "*", to]] },
  ];
  let page = await server.getEvents({ startLedger: latestLedger - SPAN, filters, limit: FIRST_PAGE });
  const events = [...page.events];
  let cut = page.events.length >= FIRST_PAGE;
  let failed = false;
  for (let count = 0; cut && count < MOST_PAGES; count++) {
    try {
      page = await server.getEvents({ cursor: page.cursor, filters, limit: NEXT_PAGE });
    } catch {
      failed = true;
      break;
    }
    events.push(...page.events);
    cut = page.events.length >= NEXT_PAGE;
  }
  const happenings = events.map(({ topic, txHash, ledgerClosedAt }): Happening => {
    const text = readSymbol(topic[0]);
    return { kind: text === "ran" || text === "refunded" ? text : "paid", hash: txHash, at: ledgerClosedAt };
  });
  return { happenings, cut, failed };
}
