import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { nativeToScVal, rpc, scValToNative, xdr, type Transaction } from "@stellar/stellar-sdk";
import { deriveAddress, encodeCall, PAYER, saltFromReference, Sendrun, SendrunError, TESTNET, type Call, type CallRequest } from "../../src/index.ts";
import { accepted, admin, AMOUNT, Answering, calledFunction, invoice, rejected, shop, till, verdictOf, withField, XLM } from "./requests.ts";
import { live, now, sendrun, world } from "../world.ts";

/**
 * The call of a request, without asking where it stands: a request has a single
 * recorded answer, and these tests need the one that follows the payment.
 */
async function unread(request: CallRequest): Promise<{ call: Call; address: string }> {
  const { call: other } = await accepted({ ...request, salt: saltFromReference(`${world.run} unread`) });
  const call = { ...other, salt: request.salt! };
  return { call, address: deriveAddress(call, TESTNET, now) };
}

describe("the life of an address", () => {
  test("paid in part: it cannot run, and can be taken back", async () => {
    const { call, address } = await accepted(invoice("partial"));
    await assert.rejects(sendrun.buildRun(call, admin), { code: "NOTHING_RECEIVED" });
    const half = await accepted(invoice("half"));
    await live((tools, keys) => tools.pay(keys, XLM, half.address, AMOUNT / 2n));
    assert.deepEqual(await sendrun.readState(half.call), { address: half.address, status: "open", balance: AMOUNT / 2n });
    await assert.rejects(sendrun.buildRun(half.call, admin), { code: "NOT_ENOUGH" });
    assert.equal((await sendrun.buildTake(half.call)).amount, AMOUNT / 2n);
    assert.notEqual(address, half.address);
  });

  test("paid in part: what is missing is rehearsed, since more would be refunded", async () => {
    const paid = AMOUNT / 5n;
    const { call } = await accepted(invoice("xlm"));
    const rehearsed: unknown[] = [];
    /** Notes the amount of each rehearsal, then fails it: no answer was recorded for this one. */
    class Noting extends Answering {
      override async simulateTransaction(...args: Parameters<Answering["simulateTransaction"]>): ReturnType<Answering["simulateTransaction"]> {
        const [operation] = (args[0] as Transaction).operations;
        if (calledFunction(args[0] as Transaction) !== "play") return super.simulateTransaction(...args);
        assert(operation?.type === "invokeHostFunction" && operation.func.type === "hostFunctionTypeInvokeContract");
        rehearsed.push(scValToNative(operation.func.invokeContract.args[4]!));
        return { error: "HostError: Error(Contract, #1)", events: [] } as unknown as rpc.Api.SimulateTransactionErrorResponse;
      }
    }
    const server = new Noting("state", (state) => withField(state, "balance", nativeToScVal(paid, { type: "i128" })));
    const { state } = await new Sendrun(TESTNET, { now: () => now, server }).verifyCall(call);
    assert.deepEqual([state?.status, state?.balance], ["open", paid]);
    assert.deepEqual(rehearsed, [AMOUNT - paid]);
  });

  test("paid in full: whoever has the call can trigger it, nobody should pay again", async () => {
    const { call, address } = await unread(invoice("full"));
    await live((tools, keys) => tools.pay(keys, XLM, address, AMOUNT));
    const { outcome, fee, transaction } = await sendrun.buildRun(call, admin);
    assert.equal(outcome, "ran");
    assert.equal(transaction.signatures.length, 0);
    assert(fee > 0n);
    await assert.rejects(sendrun.buildTake(call), { code: "READY_TO_RUN" });
    assert.deepEqual(await verdictOf(call), ["refused", "ALREADY_PAID"]);
    await rejected(invoice("full"), "refused", "ALREADY_PAID");
  });

  test("already used: more money would be refunded", async () => {
    const request = invoice("done", { args: { from: PAYER, token: XLM, id: 43n, amount: AMOUNT } });
    const { call, address } = await unread(request);
    await live(async (tools, keys) => {
      await tools.pay(keys, XLM, address, AMOUNT);
      const { transaction } = await tools.sendrun.buildRun(call, keys.publicKey());
      transaction.sign(keys);
      assert.equal((await tools.sendrun.submit(transaction)).outcome, "ran");
      await tools.pay(keys, XLM, address, 5n);
    });
    assert.equal((await sendrun.readState(call)).status, "done");
    assert.deepEqual(await verdictOf(encodeCall(call)), ["refused", "ALREADY_DONE"]);
    assert.equal((await sendrun.buildRun(call, admin)).outcome, "refunded");
    await rejected(request, "refused", "ALREADY_DONE");
  });

  test("the date passed between the request and the answer", async () => {
    const server = new Answering("state", (state) => withField(state, "status", xdr.ScVal.scvU32(3)));
    const late = new Sendrun(TESTNET, { now: () => now, server });
    const { verdict, problems } = await late.prepareCall(invoice("xlm"));
    assert.deepEqual([verdict, problems.map(({ code }) => code)], ["refused", ["EXPIRED"]]);
  });

  test("the date passed between the request and the rehearsal", async () => {
    const late = new Sendrun(TESTNET, { now: () => now, server: new Answering("play", () => xdr.ScVal.scvU32(2)) });
    const { verdict, problems } = await late.prepareCall(invoice("xlm"));
    assert.deepEqual([verdict, problems.map(({ code }) => code)], ["refused", ["EXPIRED"]]);
  });

  test("a status that this SDK does not know is not taken for an open address", async () => {
    const server = new Answering("state", (state) => withField(state, "status", xdr.ScVal.scvU32(4)));
    const { verdict, problems } = await new Sendrun(TESTNET, { now: () => now, server }).prepareCall(invoice("xlm"));
    assert.deepEqual([verdict, problems.map(({ code }) => code)], ["unchecked", ["NETWORK"]]);
  });

  test("a target's own error is not mistaken for one of Sendrun", async () => {
    const { call } = await accepted(invoice("xlm"));
    // The token's own error 10, a balance too low, is also Sendrun's NO_STEP.
    await assert.rejects(sendrun.buildPayment({ token: XLM, from: admin, to: shop, amount: 10n ** 17n }), (error: SendrunError) => {
      assert.equal(error.code, "TARGET_FAILED");
      assert.match(error.message, /#10/);
      return true;
    });
    await assert.rejects(sendrun.buildTake({ ...call, refund: till }), { code: "INVALID_ARGUMENT" });
  });

  test("it can be announced and paid", async () => {
    const { call, address } = await accepted(invoice("xlm"));
    assert((await sendrun.buildAnnounce(call, admin)).fee > 0n);
    assert((await sendrun.buildPayment({ token: XLM, from: admin, to: address, amount: AMOUNT })).fee > 0n);
  });
});
