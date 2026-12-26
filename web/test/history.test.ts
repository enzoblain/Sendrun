import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { Keypair, xdr } from "@stellar/stellar-sdk";
import { TESTNET, type Call } from "sendrun";
import { readHistory } from "../src/history.ts";
import { server } from "../src/network.ts";

const token = TESTNET.tokens.XLM.address;
const address = TESTNET.factory;
const call: Call = { token, amount: 1n, steps: [], once: false, until: 0n, refund: Keypair.master("test").publicKey(), salt: new Uint8Array(32) };

interface Request {
  readonly startLedger?: number;
  readonly cursor?: string;
  readonly limit: number;
  readonly filters: unknown;
}

/** A server that holds `count` payments then one run, and gives the oldest first. */
function serve(t: TestContext, count: number, failsAt = Infinity): Request[] {
  const requests: Request[] = [];
  const names = [...Array.from({ length: count }, () => "transfer"), "ran"];
  t.mock.method(server, "getHealth", async () => ({ latestLedger: 20_000 }));
  t.mock.method(server, "getEvents", async (request: Request) => {
    requests.push(request);
    if (requests.length === failsAt) throw new Error("timeout");
    const start = Number(request.cursor ?? 0);
    const page = names.slice(start, start + request.limit);
    const events = page.map((name, index) => ({ topic: [xdr.ScVal.scvSymbol(name)], txHash: String(start + index), ledgerClosedAt: "2026-12-26T12:00:00Z" }));
    return { events, cursor: String(start + page.length), latestLedger: 20_000 };
  });
  return requests;
}

test("a quiet address takes one request", async (t) => {
  const requests = serve(t, 98);
  const { happenings, cut } = await readHistory(call, address);
  assert.deepEqual([happenings.length, happenings.at(-1)?.kind, cut], [99, "ran", false]);
  assert.deepEqual(requests.map(({ startLedger, cursor, limit }) => ({ startLedger, cursor, limit })), [{ startLedger: 10_100, cursor: undefined, limit: 100 }]);
});

test("the most recent events are read, however many come before", async (t) => {
  // The last page can be exactly full, and the one after it empty.
  for (const count of [99, 100, 250, 1_099, 5_098]) {
    const requests = serve(t, count);
    const { happenings, cut } = await readHistory(call, address);
    assert.deepEqual(happenings.map(({ hash }) => hash), Array.from({ length: count + 1 }, (_, index) => String(index)));
    assert.deepEqual([happenings.at(-1)?.kind, cut], ["ran", false], `${count} payments`);
    // The server refuses a first ledger next to a cursor.
    assert.ok(requests.slice(1).every(({ startLedger, cursor, filters }) => startLedger === undefined && cursor !== undefined && filters === requests[0]!.filters));
  }
});

test("a history that is not whole says so", async (t) => {
  const requests = serve(t, 20_000);
  const { happenings, cut, failed } = await readHistory(call, address);
  assert.deepEqual([happenings.length, cut, failed, requests.length], [5_100, true, false, 6]);
  serve(t, 2_000, 3);
  const { happenings: read, cut: lost, failed: down } = await readHistory(call, address);
  assert.deepEqual([read.length, lost, down], [1_100, true, true]);
  serve(t, 10, 1);
  await assert.rejects(readHistory(call, address));
});
