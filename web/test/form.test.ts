import assert from "node:assert/strict";
import { test } from "node:test";
import { PAYER, TESTNET } from "sendrun";
import { argField, isAddress, readArg, readUntil, readValue, typeHint } from "../src/form.ts";

const G = "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H";
const order = { token: TESTNET.tokens.XLM.address, amount: 25n };
const errorOf = (read: object) => ("error" in read ? String(read.error) : undefined);

test("only names that leave no doubt are filled in", () => {
  assert.equal(argField({ name: "from", type: "Address" }).source, "payer");
  assert.equal(argField({ name: "token", type: "Address" }).source, "token");
  assert.equal(argField({ name: "amount", type: "i128" }).source, "amount");
  for (const name of ["to", "owner", "depositor", "beneficiary"]) assert.equal(argField({ name, type: "Address" }).source, "", name);
  for (const name of ["min_amount", "fee", "amount_out"]) assert.equal(argField({ name, type: "i128" }).source, "", name);
});

test("a value left to choose is an error, not a guess", () => {
  const field = argField({ name: "to", type: "Address" });
  assert.match(errorOf(readArg(field, "", "", order))!, /Choose/);
  assert.deepEqual(readArg(field, "payer", "", order), { value: PAYER });
  assert.deepEqual(readArg(field, "token", "", order), { value: order.token });
  assert.deepEqual(readArg(field, "value", ` ${G} `, order), { value: G });
  assert.deepEqual(readArg(argField({ name: "amount", type: "i128" }), "amount", "", order), { value: 25n });
});

test("an optional argument can be left out", () => {
  const field = argField({ name: "note", type: "Option<String>" });
  assert.deepEqual(field.sources, ["value", "none"]);
  assert.deepEqual(readArg(field, "none", "", order), { value: undefined });
  assert.deepEqual(readArg(field, "value", "hi", order), { value: "hi" });
});

test("an empty or wrong value is never turned into another one", () => {
  assert.ok(errorOf(readValue("u64", "")));
  assert.ok(errorOf(readValue("u64", "0x10")));
  assert.ok(errorOf(readValue("u64", "1.5")));
  assert.ok(errorOf(readValue("Address", G.slice(0, -1))));
  assert.ok(errorOf(readValue("String", "")));
  assert.ok(errorOf(readValue("Vec<u64>", "[1,")));
  assert.deepEqual(readValue("u64", " 18446744073709551615 "), { value: 18446744073709551615n });
  // A text keeps its spaces: they change the address.
  assert.deepEqual(readValue("String", " a "), { value: " a " });
  assert.deepEqual(readValue("Vec<u64>", '["1", "2"]'), { value: ["1", "2"] });
});

test("an address with a number is only read where the contract takes one", () => {
  // Payment link 100035 of OrbitPay, on testnet.
  const W = "WC6QNCFMTSBRP7MANJ6YBEHHHWWYKBMBCI5BYRPDC27E3NAF2LOAKAAAAAAAAAMGYMKSC";
  assert.deepEqual(readValue("MuxedAddress", ` ${W} `), { value: W });
  assert.deepEqual(readValue("Option<MuxedAddress>", W), { value: W });
  assert.deepEqual(readValue("MuxedAddress", G), { value: G });
  assert.match(errorOf(readValue("MuxedAddress", W.slice(0, -1)))!, /G, C, M or W/);
  assert.match(typeHint("MuxedAddress")!, /W…/);
  assert.ok(errorOf(readValue("Address", W)));
  assert.doesNotMatch(typeHint("Address")!, /W…/);
  // A refund must reach an account or a contract, never a number inside it.
  assert.equal(isAddress(W), false);
});

test("bytes must have the declared length", () => {
  assert.deepEqual(readValue("BytesN<2>", "0x0aFF"), { value: new Uint8Array([10, 255]) });
  assert.match(errorOf(readValue("BytesN<2>", "0a"))!, /exactly 2 bytes/);
  assert.ok(errorOf(readValue("Bytes", "abc")));
  assert.deepEqual(readValue("Bytes", "abcd"), { value: new Uint8Array([171, 205]) });
});

test("dates are in the future and at most 366 days away", () => {
  const now = 1_798_000_000n;
  const typed = (seconds: bigint) => new Date(Number(seconds) * 1_000).toISOString();
  assert.deepEqual(readUntil("600", "", now), { value: now + 600n });
  assert.deepEqual(readUntil("custom", typed(now + 3_600n), now), { value: now + 3_600n });
  assert.match(errorOf(readUntil("custom", "", now))!, /Choose a date/);
  assert.match(errorOf(readUntil("custom", typed(now - 1n), now))!, /future/);
  assert.match(errorOf(readUntil("custom", typed(now + 367n * 86_400n), now))!, /366 days/);
});
