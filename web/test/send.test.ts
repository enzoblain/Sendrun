import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { Account, Keypair, TransactionBuilder } from "@stellar/stellar-sdk";
import { SendrunError, TESTNET, type SendrunErrorCode } from "sendrun";
import { sendrun, server } from "../src/network.ts";
import { hashOf, lookUp, send, sentOf } from "../src/send.ts";
import { ResultUnknown } from "../src/text.ts";

const made = (seconds: number) =>
  new TransactionBuilder(new Account(Keypair.master("test").publicKey(), "1"), { fee: "100", networkPassphrase: TESTNET.passphrase }).setTimeout(seconds).build();

test("what became of a transaction is only said when the network tells", async (t) => {
  const expires = 10_000;
  const found = async (answer: object) => {
    t.mock.method(server, "getTransaction", async () => answer);
    return lookUp({ hash: "ab", expires });
  };
  assert.equal(await found({ status: "SUCCESS" }), "landed");
  assert.equal(await found({ status: "FAILED" }), "failed");
  const missing = (latest: number, oldest: number) => found({ status: "NOT_FOUND", latestLedgerCloseTime: String(latest), oldestLedgerCloseTime: String(oldest) });
  // It can still land in the last second: paying again could pay twice.
  assert.equal(await missing(expires, 1), "unknown");
  assert.equal(await missing(expires + 1, 1), "never");
  // The ledgers in which it could have landed are not all kept any more.
  assert.equal(await missing(expires + 1, expires - 601), "never");
  assert.equal(await missing(expires + 1, expires - 600), "forgotten");
  t.mock.method(server, "getTransaction", () => Promise.reject(new Error("timeout")));
  assert.equal(await lookUp({ hash: "ab", expires }), "unknown");
});

test("a transaction without a date is never said to be too late", () => {
  const limited = made(120);
  assert.deepEqual(sentOf(limited), { hash: hashOf(limited), expires: Number(limited.timeBounds!.maxTime) });
  assert.equal(sentOf(made(0)).expires, Number.MAX_SAFE_INTEGER);
});

test("no answer is not a failure: the transaction may have landed", async (t: TestContext) => {
  const transaction = made(120);
  const failing = (code: SendrunErrorCode) => t.mock.method(sendrun, "submit", () => Promise.reject(new SendrunError(code, "no")));
  for (const code of ["NETWORK", "TRANSACTION_PENDING"] as const) {
    failing(code);
    await assert.rejects(send(transaction), (error) => error instanceof ResultUnknown);
  }
  failing("TRANSACTION_FAILED");
  await assert.rejects(send(transaction), { code: "TRANSACTION_FAILED" });
});
