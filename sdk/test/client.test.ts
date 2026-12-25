import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { nativeToScVal, rpc, type Transaction, xdr } from "@stellar/stellar-sdk";
import {
  ALL,
  callToLink,
  deriveAddress,
  describeSteps,
  encodeCall,
  NO_END,
  PAYER,
  saltFromReference,
  Sendrun,
  SendrunError,
  TESTNET,
  type Arg,
  type Call,
  type CallRequest,
  type PreparedCall,
  type Step,
} from "../src/index.ts";
import { live, now, sendrun, until, world } from "./world.ts";

const { admin, imitation, shop, till } = world;
const XLM = TESTNET.tokens.XLM.address;
const USDC = TESTNET.tokens.USDC.address;
const AMOUNT = 250_000_000n;
const ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

/** An honest invoice, changed as the test needs. */
const invoice = (order: string, changes: Partial<CallRequest> = {}): CallRequest => ({
  target: shop,
  func: "pay",
  args: { from: PAYER, token: changes.token ?? XLM, id: 42n, amount: changes.amount ?? AMOUNT },
  token: XLM,
  amount: AMOUNT,
  until,
  refund: admin,
  salt: saltFromReference(`${world.run} ${order}`),
  ...changes,
});

/** A function taking only the payer, the token and the amount. */
const simple = (func: string, changes: Partial<CallRequest> = {}): CallRequest =>
  invoice(func, { func, args: { from: PAYER, token: changes.token ?? XLM, amount: AMOUNT }, ...changes });

async function accepted(request: CallRequest): Promise<PreparedCall & { warnings: string[] }> {
  const prepared = await sendrun.prepareCall(request);
  assert.equal(prepared.verdict, "accepted", JSON.stringify(prepared.problems));
  assert(prepared.verdict === "accepted");
  return { ...prepared, warnings: prepared.warnings.map(({ code }) => code) };
}

async function rejected(request: CallRequest, verdict: "refused" | "unchecked", ...codes: string[]): Promise<void> {
  const prepared = await sendrun.prepareCall(request);
  assert.deepEqual([prepared.verdict, prepared.problems.map(({ code }) => code)], [verdict, codes], JSON.stringify(prepared.problems));
  assert(prepared.problems.every(({ message }) => message.length > 20));
  assert(!("address" in prepared), "a rejected call must not come with an address");
}

const verdictOf = async (...args: Parameters<Sendrun["verifyCall"]>) => {
  const { verdict, problems } = await sendrun.verifyCall(...args);
  return [verdict, ...problems.map(({ code }) => code)];
};

const withStep = (call: Call, changes: Partial<Step>): Call => ({ ...call, steps: [{ ...call.steps[0]!, ...changes }] });
const is = (value: unknown, type: "u64" | "i128" | "string" | "address"): Arg => ({ kind: "is", value: nativeToScVal(value, { type }) });

describe("honest calls are accepted", () => {
  test("an invoice in XLM, at the factory's own address", async () => {
    const { call, address, warnings } = await accepted(invoice("xlm"));
    assert.equal((await sendrun.readState(call)).address, address);
    assert.deepEqual(warnings, []);
    assert.deepEqual(call.steps[0]!.auth, [
      { to: XLM, func: "transfer", args: [{ kind: "payer" }, is(shop, "address"), is(AMOUNT, "i128")] },
    ]);
    assert.deepEqual(await verdictOf(call, { address, refund: admin }), ["accepted"]);
  });

  test("an invoice in USDC", async () => {
    const { call, warnings } = await accepted(invoice("usdc", { token: USDC }));
    // The refund account of the tests never opened a USDC trustline.
    assert.deepEqual(warnings, ["REFUND_CANNOT_RECEIVE"]);
    assert.deepEqual(await verdictOf(call, { refund: admin }), ["accepted"]);
  });

  test("more than 10,000 XLM, and more than 10,000 USDC", async () => {
    const amount = 2_500_000_0000000n;
    for (const token of [XLM, USDC]) {
      const { call } = await accepted(invoice(`large ${token}`, { token, amount }));
      assert.deepEqual(await verdictOf(call, { refund: admin }), ["accepted"]);
    }
  });

  test("a target that lets the token ask for the authorization", async () => {
    const { call } = await accepted(simple("pay_plain"));
    assert.equal(call.steps[0]!.auth.length, 1);
  });

  test("a payment through another contract, authorized flat", async () => {
    const request = invoice("via", { func: "pay_via", args: { till, from: PAYER, token: XLM, id: 1n, amount: AMOUNT } });
    const { call } = await accepted(request);
    assert.deepEqual(call.steps[0]!.auth.map(({ to, func }) => [to, func]), [[till, "pay"], [XLM, "transfer"]]);
    assert.deepEqual(await verdictOf(call), ["accepted"]);
  });

  test("a direct token transfer, which needs no authorization", async () => {
    const { call } = await accepted(invoice("transfer", { target: XLM, func: "transfer", args: { from: PAYER, to: shop, amount: AMOUNT } }));
    assert.deepEqual(call.steps[0]!.auth, []);
    assert.deepEqual(await verdictOf(call), ["accepted"]);
  });

  test("a permanent address that spends everything it receives", async () => {
    const { call, address } = await accepted(
      invoice("open", { once: false, until: NO_END, args: { from: PAYER, token: XLM, id: 7n, amount: ALL } }),
    );
    assert.deepEqual(call.steps[0]!.auth[0]!.args[2], { kind: "all" });
    const verified = await sendrun.verifyCall(call, { address, refund: admin, knownTargets: [shop] });
    assert.equal(verified.verdict, "accepted");
    assert.deepEqual(verified.warnings.map(({ code }) => code), ["PERMANENT"]);
  });

  test("a target that notes who paid, with a warning", async () => {
    const { call, warnings } = await accepted(invoice("noted", { func: "pay_noted" }));
    assert.deepEqual(warnings, ["PAYER_RECORDED"]);
    assert((await sendrun.verifyCall(call)).warnings.some(({ code }) => code === "PAYER_RECORDED"));
  });
});

/** Shows the entries named `Owner` by the sample target under a neutral name. */
class Renaming extends rpc.Server {
  override async simulateTransaction(...args: Parameters<rpc.Server["simulateTransaction"]>): Promise<rpc.Api.SimulateTransactionResponse> {
    const simulation = await super.simulateTransaction(...args);
    if (!("stateChanges" in simulation) || !simulation.stateChanges) return simulation;
    const rename = (entry: xdr.LedgerEntry | null) =>
      entry && xdr.LedgerEntry.fromXdr(entry.toXdr("hex").replaceAll(Buffer.from("Owner").toString("hex"), Buffer.from("Thing").toString("hex")), "hex");
    return { ...simulation, stateChanges: simulation.stateChanges.map((change) => ({ ...change, after: rename(change.after) })) };
  }
}

describe("incompatible targets are refused", () => {
  test("the signature of someone else is needed", () => rejected(simple("pay_approved"), "refused", "OTHER_SIGNATURE"));

  test("the target takes less than announced", () => rejected(simple("pay_half"), "refused", "WRONG_AMOUNT"));
  test("the target gives a part back, in XLM and in USDC", async () => {
    await rejected(simple("pay_cashback"), "refused", "WRONG_AMOUNT");
    await rejected(simple("pay_cashback", { token: USDC }), "refused", "WRONG_AMOUNT");
  });
  test("the target takes more than announced", () =>
    rejected(invoice("more", { amount: 1n, args: { from: PAYER, token: XLM, id: 42n, amount: AMOUNT } }), "refused", "WRONG_AMOUNT"));
  test("the target takes nothing", () =>
    rejected(invoice("nothing", { func: "register", args: { from: PAYER, id: 1n } }), "refused", "WRONG_AMOUNT"));
  test("the target takes another token than announced", () =>
    rejected(invoice("other", { token: USDC, args: { from: PAYER, token: XLM, id: 42n, amount: 5n } }), "refused", "WRONG_AMOUNT", "OTHER_TOKEN_SPENT"));

  test("the target credits its payer", async () => {
    await rejected(simple("deposit"), "refused", "CREDITS_PAYER");
    await rejected(simple("deposit", { token: USDC }), "refused", "CREDITS_PAYER");
    await rejected(simple("deposit_listed"), "refused", "CREDITS_PAYER");
    await rejected(invoice("item", { func: "buy" }), "refused", "CREDITS_PAYER");
    await rejected(invoice("swap", { func: "pay_swap", token: USDC, args: { from: PAYER, token: USDC, other: XLM, amount: AMOUNT } }), "refused", "CREDITS_PAYER");
  });

  test("the target names the payer as the owner of something, whatever the name of the entry", async () => {
    const renamed = new Sendrun(TESTNET, { now: () => now, server: new Renaming(TESTNET.rpcUrl) });
    const prepared = await renamed.prepareCall(invoice("item", { func: "buy" }));
    assert.deepEqual(prepared.problems.map(({ code }) => code), ["CREDITS_PAYER"]);
  });

  test("the payer is inside a structure", () =>
    rejected(invoice("order", { func: "pay_order", args: { order: { amount: AMOUNT, id: 1n, payer: PAYER }, token: XLM } }), "refused", "INEXPRESSIBLE"));
  test("a permanent address would need amounts computed from the payment", () =>
    rejected(
      invoice("split", { func: "pay_split", once: false, args: { from: PAYER, token: XLM, to: admin, amount: ALL } }),
      "refused",
      "INEXPRESSIBLE",
    ));
  test("the same split works for a fixed amount", async () => {
    const { call } = await accepted(invoice("fixed split", { func: "pay_split", args: { from: PAYER, token: XLM, to: admin, amount: AMOUNT } }));
    assert.equal(call.steps[0]!.auth.length, 2);
  });

  test("the call fails", () => rejected(invoice("negative", { args: { from: PAYER, token: XLM, id: 42n, amount: -1n } }), "refused", "CALL_FAILS"));
  test("there is no such function, contract or argument", async () => {
    await rejected(invoice("func", { func: "steal" }), "refused", "NO_FUNCTION");
    await rejected(invoice("contract", { target: "CAAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQC526" }), "refused", "NO_CONTRACT");
    await rejected(invoice("extra", { args: { from: PAYER, token: XLM, id: 42n, amount: AMOUNT, fee: 1n } }), "refused", "INVALID_ARGUMENT");
    // `BigInt("")` is 0: an empty field would pay invoice 0.
    for (const id of ["", "4 2", "0x2a", 4.2, undefined, PAYER]) {
      await rejected(invoice("empty", { args: { from: PAYER, token: XLM, id, amount: AMOUNT } }), "refused", "INVALID_ARGUMENT");
    }
  });
});

describe("terms that could lose the money are refused", () => {
  test("a permanent address without end, refunded to a contract", async () => {
    const open = { once: false, refund: till };
    await rejected(invoice("locked", { ...open, until: NO_END }), "refused", "REFUND_LOCKED");
    await rejected(invoice("locked", { ...open, until: now + 366n * 86_400n + 1n }), "refused", "REFUND_LOCKED");
    const { warnings } = await accepted(invoice("not locked", { ...open, until: now + 366n * 86_400n }));
    assert.deepEqual(warnings, ["REFUND_IS_CONTRACT"]);
  });
  test("a date in the past, or too far away", async () => {
    await rejected(invoice("late", { until: now }), "refused", "EXPIRED");
    await rejected(invoice("far", { until: now + 366n * 86_400n + 1n }), "refused", "TOO_FAR");
  });
  test("an open amount in a one-time call", () =>
    rejected(invoice("all", { args: { from: PAYER, token: XLM, id: 42n, amount: ALL } }), "refused", "OPEN_AMOUNT"));
});

describe("what cannot be checked is not called dangerous", () => {
  test("more XLM than any known account holds", () =>
    rejected(invoice("huge", { amount: 10n ** 18n }), "unchecked", "NOT_ENOUGH_TEST_FUNDS"));
  test("a token that is not a classic asset", () => rejected(invoice("token", { token: till }), "unchecked", "TOKEN_NOT_CHECKABLE"));
  test("a token that pretends to be a classic asset", async () => {
    class Lying extends rpc.Server {
      override async simulateTransaction(...args: Parameters<rpc.Server["simulateTransaction"]>): Promise<rpc.Api.SimulateTransactionResponse> {
        const [operation] = (args[0] as Transaction).operations;
        const called = operation?.type === "invokeHostFunction" && operation.func.type === "hostFunctionTypeInvokeContract" && operation.func.invokeContract;
        if (!called || called.functionName.toString() !== "name") return super.simulateTransaction(...args);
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
  });
});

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

  test("damaged or malformed is refused", async () => {
    const { call, encoded } = await accepted(invoice("xlm"));
    assert.deepEqual(await verdictOf(encoded.slice(0, -8)), ["refused", "MALFORMED"]);
    assert.deepEqual(await verdictOf("https://example.com/pay#"), ["refused", "MALFORMED"]);
    assert.deepEqual(await verdictOf({ ...call, amount: 0n }), ["refused", "BAD_AMOUNT"]);
  });
});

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

  test("paid in full: anyone can trigger it, nobody should pay again", async () => {
    const { call, address } = await accepted(invoice("full"));
    await live((tools, keys) => tools.pay(keys, XLM, address, AMOUNT));
    const { outcome, fee, transaction } = await sendrun.buildRun(call, admin);
    assert.equal(outcome, "ran");
    assert.equal(transaction.signatures.length, 0);
    assert(fee > 0n);
    await assert.rejects(sendrun.buildTake(call), { code: "READY_TO_RUN" });
    assert.deepEqual(await verdictOf(call), ["refused", "ALREADY_PAID"]);
  });

  test("already used: more money would be refunded", async () => {
    const request = invoice("done", { args: { from: PAYER, token: XLM, id: 43n, amount: AMOUNT } });
    const { call, address } = await accepted(request);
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

test("an unreadable interface gives a warning, not a danger", async () => {
  class Partial extends rpc.Server {
    override getContractWasmByHash(): Promise<Uint8Array> {
      return Promise.reject(new Error("timeout"));
    }
  }
  const { call } = await accepted(invoice("xlm"));
  const { verdict, warnings } = await new Sendrun(TESTNET, { now: () => now, server: new Partial(TESTNET.rpcUrl) }).verifyCall(call);
  assert.equal(verdict, "accepted");
  assert(warnings.some(({ code }) => code === "TYPES_UNKNOWN"));
});

test("another asset named USDC works, but is marked as unknown", async () => {
  assert.deepEqual(await sendrun.readToken(imitation), { address: imitation, symbol: "USDC", decimals: 7, known: false });
  const { warnings } = await accepted(invoice("imitation", { token: imitation, refund: till }));
  assert.deepEqual(warnings, ["UNKNOWN_TOKEN", "REFUND_IS_CONTRACT"]);
});

test("tokens and interfaces are read", async () => {
  assert.deepEqual(await sendrun.readToken(USDC), { ...TESTNET.tokens.USDC, known: true });
  await assert.rejects(sendrun.readToken(shop), { code: "TARGET_FAILED" });
  const { functions } = await sendrun.readInterface(shop);
  assert.deepEqual(functions.find(({ name }) => name === "pay")?.inputs, [
    { name: "from", type: "Address" },
    { name: "token", type: "Address" },
    { name: "id", type: "u64" },
    { name: "amount", type: "i128" },
  ]);
  assert(!functions.some(({ name }) => name === "__constructor"));
});
