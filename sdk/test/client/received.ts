import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { nativeToScVal, rpc, type Transaction, type xdr } from "@stellar/stellar-sdk";
import { ALL, callToLink, deriveAddress, describeSteps, NO_END, PAYER, Sendrun, TESTNET, type Arg, type Call, type Verification } from "../../src/index.ts";
import { USDC_ISSUER as ISSUER } from "../../src/network.ts";
import { accepted, AMOUNT, Answering, calledFunction, imitation, invoice, is, shop, till, verdictOf, withField, withStep, XLM } from "./requests.ts";
import { now, sendrun } from "../world.ts";

describe("a call received from a link", () => {
  test("is read, checked and described", async () => {
    const { call, address } = await accepted(invoice("xlm"));
    const verified = await sendrun.verifyCall(callToLink("https://example.com/pay", call), { address });
    assert.equal(verified.verdict, "accepted");
    assert.deepEqual(verified.call, call);
    assert.equal(verified.state?.status, "open");
    assert.deepEqual(verified.warnings.map(({ code }) => code), ["REFUND_NOT_CONFIRMED", "UNKNOWN_TARGET"]);
    const [step] = describeSteps(call, new Map([[shop, verified.interface!]]));
    assert.deepEqual(step!.args.map(({ name, type, value }) => `${name}: ${type} = ${value}`), [
      "from: Address = the paid address",
      `token: Address = ${XLM}`,
      "id: u64 = 42",
      "amount: i128 = 250000000",
    ]);
  });

  test("with look-alike types is refused, and the types are shown", async () => {
    const { call } = await accepted(invoice("xlm"));
    const [from, token, , amount] = call.steps[0]!.args as [Arg, Arg, Arg, Arg];
    const fake = withStep(call, { args: [from, token, is("42", "string"), amount] });
    assert.notEqual(deriveAddress(fake, TESTNET, now), deriveAddress(call, TESTNET, now));
    const verified = await sendrun.verifyCall(fake);
    assert.deepEqual([verified.verdict, verified.problems.map(({ code }) => code)], ["refused", ["CALL_FAILS"]]);
    const warning = verified.warnings.find(({ code }) => code === "TYPE_MISMATCH");
    assert.equal(warning?.message, 'Argument "id" of "pay" should be u64, but is String "42"');
    assert.equal(describeSteps(fake)[0]!.args[2]!.value, '"42"');
  });

  test("with an authorization too many or missing is refused", async () => {
    const { call } = await accepted(invoice("xlm"));
    const [transfer] = call.steps[0]!.auth;
    const more = { ...transfer!, args: [...transfer!.args.slice(0, 2), is(1n, "i128")] };
    assert.deepEqual(await verdictOf(withStep(call, { auth: [transfer!, more] })), ["refused", "UNUSED_AUTHORIZATION"]);
    assert.deepEqual(await verdictOf(withStep(call, { auth: [transfer!, transfer!] })), ["refused", "UNUSED_AUTHORIZATION"]);
    assert.deepEqual(await verdictOf(withStep(call, { auth: [] })), ["refused", "MISSING_AUTHORIZATION"]);
  });

  test("with the simulation account written in place of the payer is not accepted", async () => {
    const { call } = await accepted(invoice("xlm"));
    const args = [is(TESTNET.xlmHolders[0], "address"), ...call.steps[0]!.args.slice(1)];
    assert.deepEqual(await verdictOf(withStep(call, { args })), ["unchecked", "CHECKER_IN_CALL"]);
  });

  test("refunding someone else, or for another address, is refused", async () => {
    const { call } = await accepted(invoice("xlm"));
    assert.deepEqual(await verdictOf(call, { refund: ISSUER }), ["refused", "REFUND_MISMATCH"]);
    assert.deepEqual(await verdictOf(call, { address: till }), ["refused", "ADDRESS_MISMATCH"]);
  });

  test("without end and refunded to a contract is refused, as when it is made", async () => {
    const { call } = await accepted(invoice("xlm"));
    assert.deepEqual(await verdictOf({ ...call, once: false, until: NO_END, refund: till }), ["refused", "REFUND_LOCKED"]);
  });

  test("damaged or malformed is refused", async () => {
    const { call, encoded } = await accepted(invoice("xlm"));
    assert.deepEqual(await verdictOf(encoded.slice(0, -8)), ["refused", "MALFORMED"]);
    assert.deepEqual(await verdictOf("https://example.com/pay#"), ["refused", "MALFORMED"]);
    assert.deepEqual(await verdictOf({ ...call, amount: 0n }), ["refused", "BAD_AMOUNT"]);
  });
});

test("a permanent address that holds enough is checked like an empty one", async () => {
  const { call } = await accepted(invoice("xlm"));
  const half = { ...withStep(call, { func: "pay_half", args: call.steps[0]!.args.filter((_, index) => index !== 2) }), once: false };
  const state = { at: deriveAddress(half, TESTNET, now), balance: AMOUNT, status: 1 };
  const retval = nativeToScVal(state, { type: { at: ["symbol", "address"], balance: ["symbol", "i128"], status: ["symbol", "u32"] } });
  // Unlike `Answering`, it never asks for the state: no answer was recorded for this call.
  class Paid extends rpc.Server {
    override async simulateTransaction(...args: Parameters<rpc.Server["simulateTransaction"]>): Promise<rpc.Api.SimulateTransactionResponse> {
      if (calledFunction(args[0] as Transaction) !== "state") return super.simulateTransaction(...args);
      return { result: { auth: [], retval }, events: [] } as unknown as rpc.Api.SimulateTransactionResponse;
    }
  }
  const { verdict, problems } = await new Sendrun(TESTNET, { now: () => now, server: new Paid(TESTNET.rpcUrl) }).verifyCall(half);
  assert.deepEqual([verdict, problems.map(({ code }) => code)], ["refused", ["WRONG_AMOUNT", "UNUSED_AUTHORIZATION", "MISSING_AUTHORIZATION"]]);
});

test("an address that the factory does not confirm is never given", async () => {
  const { call, address } = await accepted(invoice("xlm"));
  const server = new Answering("state", (state) => withField(state, "at", nativeToScVal(till, { type: "address" })));
  const lied = new Sendrun(TESTNET, { now: () => now, server });
  const prepared = await lied.prepareCall(invoice("xlm"));
  assert.deepEqual([prepared.verdict, prepared.problems.map(({ code }) => code)], ["refused", ["ADDRESS_MISMATCH"]]);
  assert(!("address" in prepared));
  const verified = await lied.verifyCall(call);
  assert.deepEqual([verified.verdict, verified.problems.map(({ code }) => code)], ["refused", ["ADDRESS_MISMATCH"]]);
  // The one computed here, never the one of the server.
  assert.deepEqual([verified.address, verified.state], [address, undefined]);
});

describe("a server that stops answering does not hide what was already certain", () => {
  /** Answers as recorded, except where the address stands, until the call number `last` of a function. */
  class Fading extends rpc.Server {
    #left: number;
    readonly #func: string | undefined;
    readonly #state: xdr.ScVal;
    constructor(call: Call, last: number, func?: string) {
      super(TESTNET.rpcUrl);
      this.#left = last;
      this.#func = func;
      this.#state = nativeToScVal({ at: deriveAddress(call, TESTNET, now), balance: 0n, status: 0 }, { type: { at: ["symbol", "address"], balance: ["symbol", "i128"], status: ["symbol", "u32"] } });
    }
    override async simulateTransaction(...args: Parameters<rpc.Server["simulateTransaction"]>): Promise<rpc.Api.SimulateTransactionResponse> {
      const func = calledFunction(args[0] as Transaction);
      if ((this.#func === undefined || func === this.#func) && this.#left-- <= 0) throw new Error("timeout");
      if (func !== "state") return super.simulateTransaction(...args);
      return { result: { auth: [], retval: this.#state }, events: [] } as unknown as rpc.Api.SimulateTransactionResponse;
    }
  }
  const codes = ({ verdict, problems, warnings }: Pick<Verification, "verdict" | "problems" | "warnings">) => [verdict, problems.map(({ code }) => code), warnings.map(({ code }) => code)];

  test("a refund address that is not the payer's", async () => {
    const { call } = await accepted(invoice("xlm"));
    const down = new Sendrun(TESTNET, { now: () => now, server: new Fading(call, 0) });
    assert.deepEqual(codes(await down.verifyCall(call, { refund: ISSUER })), ["refused", ["REFUND_MISMATCH", "NETWORK"], ["UNKNOWN_TARGET"]]);
    assert.deepEqual(codes(await down.verifyCall(call, { refund: call.refund })), ["unchecked", ["NETWORK"], ["UNKNOWN_TARGET"]]);
  });

  test("an authorization too many, seen with the first of two amounts", async () => {
    const { call } = await accepted(invoice("open", { once: false, until: NO_END, args: { from: PAYER, token: XLM, id: 7n, amount: ALL } }));
    const [transfer] = call.steps[0]!.auth;
    const greedy = withStep(call, { auth: [transfer!, transfer!] });
    const fading = new Sendrun(TESTNET, { now: () => now, server: new Fading(greedy, 1, "pay") });
    const [verdict, problems] = codes(await fading.verifyCall(greedy));
    assert.deepEqual([verdict, problems], ["refused", ["NETWORK", "UNUSED_AUTHORIZATION"]]);
  });

  test("a failure met twice is told once", async () => {
    const { call } = await accepted(invoice("xlm"));
    // Only the balance of the paying account is read: the call, then the refund, get no answer.
    const fading = new Sendrun(TESTNET, { now: () => now, server: new Fading(call, 1) });
    assert.deepEqual(codes(await fading.prepareCall(invoice("xlm"))).slice(0, 2), ["unchecked", ["NETWORK"]]);
  });

  test("what was learnt about a call being prepared", async () => {
    const request = invoice("imitation", { token: imitation, refund: till });
    const { call } = await accepted(request);
    const fading = new Sendrun(TESTNET, { now: () => now, server: new Fading(call, 0, "play") });
    assert.deepEqual(codes(await fading.prepareCall(request)), ["unchecked", ["NETWORK"], ["UNKNOWN_TOKEN", "REFUND_IS_CONTRACT"]]);
  });
});
