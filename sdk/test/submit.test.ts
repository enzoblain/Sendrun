import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { Account, Contract, Keypair, type rpc, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { Sendrun, TESTNET } from "../src/index.ts";

/** A transaction that calls a function of the factory. */
function calling(func: string) {
  const transaction = new TransactionBuilder(new Account(Keypair.master("test").publicKey(), "1"), { fee: "100", networkPassphrase: TESTNET.passphrase })
    .addOperation(new Contract(TESTNET.factory).call(func))
    .setTimeout(0)
    .build();
  return { transaction, hash: Buffer.from(transaction.hash()).toString("hex") };
}

/** No answer to a send, which the network may have received all the same. */
const SILENCE = "silence";

/** A server that takes a transaction after these answers, then gives its result, or fails to. */
function answering(t: TestContext, taken: readonly string[], result: object) {
  // Its real waits are of two seconds.
  t.mock.method(globalThis, "setTimeout", (next: () => void) => setImmediate(next));
  const asked: string[] = [];
  const server = {
    sendTransaction: async () => {
      asked.push("send");
      const status = taken[asked.length - 1] ?? taken.at(-1);
      if (status === SILENCE) throw new Error("timeout");
      return { status };
    },
    pollTransaction: async (hash: string) => {
      asked.push(hash);
      if (result instanceof Error) throw result;
      return result;
    },
  };
  return { asked, sendrun: new Sendrun(TESTNET, { server: server as unknown as rpc.Server }) };
}

test("a transaction that landed gives its hash, and what a run did", async (t) => {
  const result = { status: "SUCCESS", returnValue: xdr.ScVal.scvU32(2) };
  const run = calling("run");
  for (const status of ["PENDING", "DUPLICATE"]) {
    const { asked, sendrun } = answering(t, [status], result);
    assert.deepEqual(await sendrun.submit(run.transaction), { hash: run.hash, outcome: "refunded" });
    assert.deepEqual(asked, ["send", run.hash]);
  }
  // The same number returned by another function means something else.
  const other = calling("announce");
  assert.deepEqual(await answering(t, ["PENDING"], result).sendrun.submit(other.transaction), { hash: other.hash });
});

test("a run that landed without a readable outcome is neither a success nor to be sent again", async (t) => {
  const { transaction, hash } = calling("run");
  for (const returnValue of [undefined, xdr.ScVal.scvVoid(), xdr.ScVal.scvU32(9)]) {
    const { asked, sendrun } = answering(t, ["PENDING"], { status: "SUCCESS", ...(returnValue && { returnValue }) });
    await assert.rejects(sendrun.submit(transaction), { code: "TRANSACTION_PENDING", hash });
    assert.deepEqual(asked, ["send", hash]);
  }
});

test("a failure and a missing result are told apart: only one can be sent again", async (t) => {
  const { transaction, hash } = calling("run");
  await assert.rejects(answering(t, ["PENDING"], { status: "FAILED" }).sendrun.submit(transaction), { code: "TRANSACTION_FAILED", hash });
  await assert.rejects(answering(t, ["PENDING"], { status: "NOT_FOUND" }).sendrun.submit(transaction), { code: "TRANSACTION_PENDING", hash });
});

test("a transaction that the network refuses is not looked for", async (t) => {
  const { transaction, hash } = calling("run");
  const refused = answering(t, ["ERROR"], { status: "SUCCESS" });
  await assert.rejects(refused.sendrun.submit(transaction), { code: "TRANSACTION_FAILED", hash });
  assert.deepEqual(refused.asked, ["send"]);
});

test("a busy network is asked again, but not for ever", async (t) => {
  const { transaction, hash } = calling("announce");
  const busy = answering(t, ["TRY_AGAIN_LATER", "TRY_AGAIN_LATER", "PENDING"], { status: "SUCCESS" });
  assert.deepEqual(await busy.sendrun.submit(transaction), { hash });
  const full = answering(t, ["TRY_AGAIN_LATER"], { status: "SUCCESS" });
  await assert.rejects(full.sendrun.submit(transaction), { code: "TRANSACTION_FAILED", hash });
  assert.equal(full.asked.length, 6);
});

test("a refusal after a silence is not believed: the transaction may have landed", async (t) => {
  const { transaction, hash } = calling("run");
  const landed = { status: "SUCCESS", returnValue: xdr.ScVal.scvU32(1) };
  for (const [refusal, sends] of [["TRY_AGAIN_LATER", 7], ["ERROR", 2]] as const) {
    const { asked, sendrun } = answering(t, [SILENCE, refusal], landed);
    assert.deepEqual(await sendrun.submit(transaction), { hash, outcome: "ran" });
    assert.deepEqual(asked, [...Array.from({ length: sends }, () => "send"), hash]);
    await assert.rejects(answering(t, [SILENCE, refusal], { status: "FAILED" }).sendrun.submit(transaction), { code: "TRANSACTION_FAILED", hash });
    // Not found is not refused: sending another one could pay twice.
    await assert.rejects(answering(t, [SILENCE, refusal], { status: "NOT_FOUND" }).sendrun.submit(transaction), { code: "TRANSACTION_PENDING", hash });
  }
  // The silence can come after an answer.
  assert.deepEqual(await answering(t, ["TRY_AGAIN_LATER", SILENCE, "ERROR"], landed).sendrun.submit(transaction), { hash, outcome: "ran" });
});

test("a server that never answers a send leaves the result unknown, with the hash", async (t) => {
  const { transaction, hash } = calling("run");
  const silent = answering(t, [SILENCE], { status: "SUCCESS" });
  await assert.rejects(silent.sendrun.submit(transaction), { code: "TRANSACTION_PENDING", hash });
  assert.deepEqual(silent.asked, ["send", "send", "send"]);
});

test("a result that cannot be looked up is unknown, with the hash", async (t) => {
  const { transaction, hash } = calling("run");
  const { asked, sendrun } = answering(t, ["PENDING"], new Error("timeout"));
  await assert.rejects(sendrun.submit(transaction), { code: "TRANSACTION_PENDING", hash });
  assert.deepEqual(asked, ["send", hash, hash, hash]);
});
