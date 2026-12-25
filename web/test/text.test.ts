import assert from "node:assert/strict";
import { test } from "node:test";
import { NO_END, SendrunError } from "sendrun";
import { AccountError, dateText, explain, plain } from "../src/text.ts";

test("a date names its time zone, and a date without end is not a number", () => {
  assert.equal(dateText(1_798_000_000n, "en-GB", "Europe/Paris"), "23 December 2026 at 05:26 CET");
  assert.equal(dateText(NO_END), "never");
});

test("invisible characters of a stranger's text are removed", () => {
  assert.equal(plain("pay\u202Eeno\u200B\n"), "pay eno");
});

test("every error says what to do next, and keeps the technical reason apart", () => {
  const failed = explain(new SendrunError("TRANSACTION_PENDING", "no result", { hash: "ab" }));
  assert.match(failed.advice, /before sending another/);
  assert.equal(failed.hash, "ab");
  assert.match(failed.detail!, /TRANSACTION_PENDING/);
  assert.equal(explain(new AccountError("Declined", "Try again.")).detail, undefined);
  assert.match(explain(new TypeError("x is undefined")).title, /Something went wrong/);
});
