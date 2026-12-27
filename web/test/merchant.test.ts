import assert from "node:assert/strict";
import { test } from "node:test";
import { linkAdvice, type LinkCase } from "../src/pay/merchant.ts";

const usual: LinkCase = { state: { status: "open", balance: 0n }, own: true, failing: false, paying: false, endless: false, alone: true };
const at = (status: LinkCase["state"]["status"], balance: bigint, changes: Partial<LinkCase> = {}) => linkAdvice({ ...usual, state: { status, balance }, ...changes });
const text = (...args: Parameters<typeof at>): string => at(...args)?.text ?? "";

test("the link is given wherever money is or may be, and nowhere else", () => {
  for (const own of [true, false]) {
    for (const failing of [true, false]) {
      for (const status of ["open", "ready", "expired"] as const) {
        assert.ok(at(status, 1n, { own, failing }), status);
        assert.ok(at(status, 0n, { own, failing, paying: true }), status);
      }
      assert.equal(at("expired", 0n, { own, failing }), undefined);
      // The traces of the call give it.
      for (const balance of [0n, 1n]) assert.equal(at("done", balance, { own, failing }), undefined);
    }
    assert.equal(at("open", 0n, { own, failing: true }), undefined);
  }
  assert.ok(at("open", 0n));
  assert.equal(at("open", 0n, { own: false }), undefined);
  assert.equal(at("open", 0n, { alone: false }), undefined);
});

test("only a full payment in time lets whoever opens the link trigger the call at once", () => {
  assert.match(text("ready", 1n), /sending it is enough/);
  for (const own of [true, false]) {
    for (const [status, balance, changes] of [["open", 0n, { paying: true }], ["open", 1n, {}], ["open", 1n, { failing: true }], ["ready", 1n, { failing: true }], ["expired", 1n, {}], ["expired", 0n, { paying: true }]] as const) {
      assert.doesNotMatch(text(status, balance, { own, ...changes }), /enough/, status);
    }
    assert.doesNotMatch(text("expired", 1n, { own }), /trigger the call/);
  }
});

test("no payment is said to be there when none was seen, and no refund by date is promised without a date", () => {
  assert.doesNotMatch(text("open", 0n), /what was paid|this payment/);
  assert.match(text("expired", 0n, { paying: true }), /If your payment arrives/);
  for (const failing of [true, false]) {
    assert.match(text("open", 1n, { failing }), /refund after the date/);
    assert.doesNotMatch(text("open", 1n, { failing, endless: true }), /date/);
  }
});
