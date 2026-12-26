import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { ALL, NO_END, PAYER } from "../../src/index.ts";
import { accepted, admin, AMOUNT, invoice, is, shop, simple, till, USDC, verdictOf, XLM } from "./requests.ts";
import { sendrun } from "../world.ts";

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
