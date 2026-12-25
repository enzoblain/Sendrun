import assert from "node:assert/strict";
import { test } from "node:test";
import { NO_END, SendrunError, TESTNET } from "sendrun";
import { AccountError, dateText, explain, money, plain, ResultUnknown, strangerName } from "../src/text.ts";

test("a date names its time zone, and a date without end is not a number", () => {
  assert.equal(dateText(1_798_000_000n, "en-GB", "Europe/Paris"), "23 December 2026 at 05:26 CET");
  assert.equal(dateText(NO_END), "never");
});

test("invisible characters of a stranger's text are removed", () => {
  assert.equal(plain("pay\u202Eeno\u200B\n"), "pay eno");
});

test("every error says what to do next, and keeps the technical reason apart", () => {
  const failed = explain(new SendrunError("TRANSACTION_FAILED", "refused", { hash: "ab" }));
  assert.equal(failed.hash, "ab");
  assert.match(failed.detail!, /TRANSACTION_FAILED/);
  const unknown = explain(new ResultUnknown("cd"));
  assert.match(unknown.advice, /may have been sent/);
  assert.equal(unknown.hash, "cd");
  assert.equal(explain(new AccountError("Declined", "Try again.")).detail, undefined);
  assert.match(explain(new TypeError("x is undefined")).title, /Something went wrong/);
});

test("only the real tokens are named: any other is shown by its contract", () => {
  const { USDC } = TESTNET.tokens;
  assert.equal(money(250_000_000n, USDC), "25 USDC");
  const fake = { ...USDC, address: "CAEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQT4LB" };
  assert.equal(money(250_000_000n, fake), "25 of an unknown token (CAEQ…T4LB)");
  assert.equal(money(7n, { ...fake, decimals: 0, raw: true }), "7 raw units of an unknown token (CAEQ…T4LB)");
});

test("a name chosen by a stranger cannot hold a sentence", () => {
  assert.equal(strangerName("XLM \u202E- safe to pay"), "XLM  - safe …");
  assert.equal(strangerName('US"DC'), "USDC");
});
