import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { Address, rpc, xdr } from "@stellar/stellar-sdk";
import { ALL, NO_END, PAYER, Sendrun, TESTNET, type Arg } from "../../src/index.ts";
import { accepted, admin, AMOUNT, Hostile, imitation, invoice, is, points, rejected, shop, simple, till, USDC, verdictOf, withStep, XLM } from "./requests.ts";
import { now, sendrun } from "../world.ts";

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

describe("the account used for simulations has rights that an address does not have", () => {
  // `admin` issues `imitation` and `points`, and administers the shop.
  const issued = { token: imitation, refund: till };

  test("its signature is not taken for the payer's", () => rejected(simple("pay_approved", issued), "refused", "OTHER_SIGNATURE"));
  test("a second token of the same issuer is seen leaving", () =>
    rejected(invoice("both", { ...issued, func: "pay_both", args: { from: PAYER, token: imitation, other: points, amount: AMOUNT } }), "refused", "OTHER_TOKEN_SPENT"));
  test("a second token of the same issuer is seen arriving", () =>
    rejected(invoice("swap issued", { ...issued, func: "pay_swap", args: { from: PAYER, token: imitation, other: points, amount: AMOUNT } }), "refused", "CREDITS_PAYER"));

  test("a target that treats contracts differently is caught by the real relay", async () => {
    for (const changes of [{}, { token: USDC }, issued]) await rejected(simple("pay_two_faced", changes), "refused", "OTHER_SIGNATURE");
    await rejected(simple("deposit_two_faced"), "refused", "CREDITS_PAYER");
    // The same in a call received from someone else.
    const { call } = await accepted(simple("pay_plain"));
    const step = call.steps[0]!;
    assert.deepEqual(await verdictOf(withStep(call, { func: "pay_two_faced", auth: step.auth })), ["refused", "OTHER_SIGNATURE"]);
  });

  test("above a limit too, when the amount is left open", async () => {
    const limited = (limit: bigint) =>
      invoice(`limit ${limit}`, { ...issued, func: "pay_limited", once: false, args: { from: PAYER, token: imitation, amount: ALL, limit } });
    await rejected(limited(AMOUNT), "refused", "OTHER_SIGNATURE");
    const { call } = await accepted(limited(AMOUNT * 3n));
    const [from, token, amount] = call.steps[0]!.args as [Arg, Arg, Arg];
    assert.deepEqual(await verdictOf(withStep(call, { args: [from, token, amount, is(AMOUNT, "i128")] })), ["refused", "OTHER_SIGNATURE"]);
  });

  test("burning, which an issuer cannot do, is still checked", async () => {
    const burn = invoice("burn", { target: USDC, func: "burn", token: USDC, args: { from: PAYER, amount: AMOUNT } });
    const { call } = await accepted(burn);
    assert.deepEqual(await verdictOf(call), ["accepted"]);
    await rejected({ ...burn, amount: AMOUNT * 2n }, "refused", "WRONG_AMOUNT");
    const transfer = { to: USDC, func: "transfer", args: [{ kind: "payer" }, is(shop, "address"), is(AMOUNT, "i128")] } as const;
    assert.deepEqual(await verdictOf(withStep(call, { auth: [transfer] })), ["refused", "UNUSED_AUTHORIZATION"]);
  });
  test("burning through another contract cannot be told", () =>
    rejected(simple("pay_burned", { token: USDC }), "unchecked", "CHECKER_REJECTED"));
});

describe("incompatible targets are refused", () => {
  test("the signature of someone else is needed", () => rejected(simple("pay_approved"), "refused", "OTHER_SIGNATURE"));

  test("the target takes less than announced", async () => {
    await rejected(simple("pay_half"), "refused", "WRONG_AMOUNT");
    const { problems } = await sendrun.prepareCall(simple("pay_half"));
    assert.match(problems[0]!.message, /spends 12\.5 XLM, not the 25 XLM announced/);
  });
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
  test("the target deploys a contract in the payer's name", async () => {
    const server = new Hostile(TESTNET.rpcUrl);
    const origin = new xdr.ContractIdPreimageFromAddress({ address: new Address(admin).toScAddress(), salt: new Uint8Array(32) });
    const deployment = new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeCreateContractHostFn(
        new xdr.CreateContractArgs({
          contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(origin),
          executable: xdr.ContractExecutable.contractExecutableStellarAsset(),
        }),
      ),
      subInvocations: [],
    });
    const credentials = xdr.SorobanCredentials.sorobanCredentialsSourceAccount();
    server.alter = (auth) => [...auth, new xdr.SorobanAuthorizationEntry({ credentials, rootInvocation: deployment })];
    const { verdict, problems } = await new Sendrun(TESTNET, { now: () => now, server }).prepareCall(invoice("xlm"));
    assert.deepEqual([verdict, problems.map(({ code }) => code)], ["refused", ["INEXPRESSIBLE"]]);
  });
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

  test("the merchant cannot receive the token", async () => {
    const { verdict, problems } = await sendrun.prepareCall(simple("pay_treasury", { token: USDC }));
    assert.deepEqual([verdict, problems.map(({ code }) => code)], ["refused", ["CALL_FAILS"]]);
    assert.match(problems[0]!.message, new RegExp(`trustline entry is missing for account ${admin}`));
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
