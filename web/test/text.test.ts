import assert from "node:assert/strict";
import { test } from "node:test";
import { NO_END, SendrunError, TESTNET } from "sendrun";
import { AccountError, dateText, explain, money, plain, ResultUnknown, sentence, strangerName } from "../src/text.ts";

test("a date is in English whatever the browser's language, and names its time zone", (t) => {
  // What a browser in French does when no language is asked for.
  const { DateTimeFormat } = Intl;
  t.mock.method(Intl, "DateTimeFormat", function (locale?: string, options?: Intl.DateTimeFormatOptions) {
    return new DateTimeFormat(locale ?? "fr-FR", options);
  });
  assert.equal(dateText(1_798_000_000n, "Europe/Paris"), "23 December 2026 at 05:26 CET");
});

test("a date without end is not a number", () => {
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

test("a raw error of the network never reaches a sentence", () => {
  const raw = "HostError: Error(Contract, #5) in CC6QNCFMTSBRP7MANJ6YBEHHHWWYKBMBCI5BYRPDC27E3NAF2LOAK5PN";
  for (const code of ["CALL_FAILS", "CHECKER_REJECTED", "REFUND_CANNOT_RECEIVE", "A_LATER_CODE"]) {
    for (const message of [raw, `It fails: ${raw}`, `It fails (${raw})`]) assert.doesNotMatch(sentence({ code, message }), /HostError|#5|^$/, `${code} ${message}`);
  }
  assert.equal(sentence({ code: "A_LATER_CODE", message: `It fails: ${raw}` }), "It fails");
  assert.equal(sentence({ code: "EXPIRED", message: "The date has passed" }), "The date has passed");
});

test("a shorter warning still names the address it is about", () => {
  const G = "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H";
  assert.equal(sentence({ code: "REFUND_NOT_CONFIRMED", message: `If the call fails, the money goes to ${G}. Pay` }), "This link refunds GBRP…OX2H. If that is not you, do not pay its address: give your own refund address, and you get another address to pay");
  // Without the address, the SDK's own words are better than a hole.
  assert.equal(sentence({ code: "UNKNOWN_TARGET", message: "Check it" }), "Check it");
  // Both dangers of a permanent address stay in its short sentence.
  assert.match(sentence({ code: "PERMANENT", message: "" }), /run again each time .* refund address can empty it at any time/);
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
