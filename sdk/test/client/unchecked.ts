import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { nativeToScVal, rpc, type Transaction } from "@stellar/stellar-sdk";
import { ALL, NO_END, PAYER, Sendrun, TESTNET, type Step } from "../../src/index.ts";
import { USDC_ISSUER as ISSUER } from "../../src/network.ts";
import { accepted, AMOUNT, Answering, calledFunction, imitation, invoice, rejected, shop, simple, till, USDC, verdictOf, withStep, XLM } from "./requests.ts";
import { now } from "../world.ts";

describe("what cannot be checked is not called dangerous", () => {
  test("more XLM than any known account holds", () =>
    rejected(invoice("huge", { amount: 10n ** 18n }), "unchecked", "NOT_ENOUGH_TEST_FUNDS"));
  test("an account that could not keep the XLM it must hold is not used to simulate", async () => {
    const reserve = 1_000_000_000n;
    for (const [holds, verdict] of [[AMOUNT + reserve, "accepted"], [AMOUNT + reserve - 1n, "unchecked"]] as const) {
      const server = new Answering("balance", () => nativeToScVal(holds, { type: "i128" }));
      const prepared = await new Sendrun(TESTNET, { now: () => now, server }).prepareCall(invoice("xlm"));
      assert.deepEqual([prepared.verdict, prepared.problems.map(({ code }) => code)], [verdict, verdict === "accepted" ? [] : ["NOT_ENOUGH_TEST_FUNDS"]]);
    }
  });
  test("with an amount left open, the account must also hold the largest payment tried", async () => {
    const most = AMOUNT * 2n + 1n + 1_000_000_000n;
    const open = invoice("open", { once: false, until: NO_END, args: { from: PAYER, token: XLM, id: 7n, amount: ALL } });
    for (const [holds, verdict] of [[most, "accepted"], [most - 1n, "unchecked"]] as const) {
      const server = new Answering("balance", () => nativeToScVal(holds, { type: "i128" }));
      const { verdict: given } = await new Sendrun(TESTNET, { now: () => now, server }).prepareCall(open);
      assert.equal(given, verdict);
    }
  });
  test("a token that is not a classic asset", () => rejected(invoice("token", { token: till }), "unchecked", "TOKEN_NOT_CHECKABLE"));
  test("a token that pretends to be a classic asset", async () => {
    class Lying extends rpc.Server {
      override async simulateTransaction(...args: Parameters<rpc.Server["simulateTransaction"]>): Promise<rpc.Api.SimulateTransactionResponse> {
        if (calledFunction(args[0] as Transaction) !== "name") return super.simulateTransaction(...args);
        const retval = nativeToScVal(`USDC:${ISSUER}`, { type: "string" });
        return { result: { auth: [], retval }, events: [] } as unknown as rpc.Api.SimulateTransactionResponse;
      }
    }
    const lying = new Sendrun(TESTNET, { now: () => now, server: new Lying(TESTNET.rpcUrl) });
    const { verdict, problems } = await lying.prepareCall(invoice("token", { token: till }));
    assert.deepEqual([verdict, problems.map(({ code }) => code)], ["unchecked", ["TOKEN_NOT_CHECKABLE"]]);
  });
  test("an allowance", () => rejected(simple("pay_allowed"), "unchecked", "USES_ALLOWANCE"));
  test("the account used for simulations is part of the call", () =>
    rejected(invoice("issuer", { target: USDC, func: "transfer", token: USDC, args: { from: PAYER, to: ISSUER, amount: AMOUNT } }), "unchecked", "CHECKER_IN_CALL"));
  test("the account used for simulations gets the refunds", () =>
    rejected(invoice("issuer refund", { token: USDC, refund: ISSUER }), "unchecked", "CHECKER_IN_CALL"));

  test("the target pays the account used for simulations", async () => {
    const treasury = { func: "pay_treasury", token: imitation, refund: till };
    await rejected(simple("pay_treasury", treasury), "unchecked", "CHECKER_IN_CALL");
    // What is certain is still refused.
    await rejected(simple("pay_treasury", { ...treasury, amount: AMOUNT * 2n }), "refused", "WRONG_AMOUNT");
  });
  test("the rehearsal contract is missing, or is another one", async () => {
    const { call } = await accepted(invoice("xlm"));
    for (const rehearsal of ["CAAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQC526", till]) {
      const alone = new Sendrun({ ...TESTNET, rehearsal }, { now: () => now });
      for (const { verdict, problems } of [await alone.prepareCall(invoice("xlm")), await alone.verifyCall(call)]) {
        assert.deepEqual([verdict, problems.map(({ code }) => code)], ["unchecked", ["NETWORK"]]);
      }
    }
  });

  test("several steps, or the balance of another token", async () => {
    const { call } = await accepted(invoice("xlm"));
    const [step] = call.steps as [Step];
    assert.deepEqual(await verdictOf({ ...call, steps: [step, step] }), ["unchecked", "SEVERAL_STEPS"]);
    const held = withStep(call, { args: [...step.args.slice(0, 3), { kind: "held", token: USDC }] });
    assert.deepEqual(await verdictOf(held), ["unchecked", "HELD_BALANCE"]);
  });

  test("a server that does not answer, or hides the events", async () => {
    class Silent extends rpc.Server {
      override simulateTransaction(): Promise<rpc.Api.SimulateTransactionResponse> {
        return Promise.reject(new Error("timeout"));
      }
    }
    const silent = new Sendrun(TESTNET, { now: () => now, server: new Silent(TESTNET.rpcUrl) });
    const failed = await silent.prepareCall(invoice("xlm"));
    assert.deepEqual([failed.verdict, failed.problems[0]?.code], ["unchecked", "NETWORK"]);

    class Discreet extends rpc.Server {
      override async simulateTransaction(...args: Parameters<rpc.Server["simulateTransaction"]>): Promise<rpc.Api.SimulateTransactionResponse> {
        return { ...(await super.simulateTransaction(...args)), events: [] };
      }
    }
    const discreet = new Sendrun(TESTNET, { now: () => now, server: new Discreet(TESTNET.rpcUrl) });
    const blind = await discreet.prepareCall(invoice("xlm"));
    assert.deepEqual([blind.verdict, blind.problems[0]?.code], ["unchecked", "NO_EVENTS"]);
    const direct = await discreet.prepareCall(invoice("transfer", { target: XLM, func: "transfer", args: { from: PAYER, to: shop, amount: AMOUNT } }));
    assert.deepEqual([direct.verdict, direct.problems.map(({ code }) => code)], ["unchecked", ["NO_EVENTS"]]);
  });
});
