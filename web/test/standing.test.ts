import assert from "node:assert/strict";
import { test } from "node:test";
import { NO_END, TESTNET, type Call, type CallState } from "sendrun";
import { isPossible, isSettled, standing } from "../src/standing.ts";

const { XLM } = TESTNET.tokens;
const refund = "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H";
const call: Call = { token: "C", amount: 50_000_000n, steps: [], once: true, until: 1_798_000_000n, refund, salt: new Uint8Array(32) };
const state = (status: CallState["status"], balance: bigint): CallState => ({ address: "C", status, balance });
const moves = (view: ReturnType<typeof standing>) => view.moves.map(({ kind, outcome }) => [kind, outcome]);

test("only an open address, or a permanent one, asks for money", () => {
  assert.equal(standing(call, state("open", 0n), XLM).toPay, 50_000_000n);
  assert.equal(standing(call, state("open", 20_000_000n), XLM).toPay, 30_000_000n);
  for (const status of ["ready", "done", "expired"] as const) {
    for (const balance of [0n, 50_000_000n]) assert.equal(standing(call, state(status, balance), XLM).toPay, undefined, `${status} ${balance}`);
  }
  assert.equal(standing({ ...call, once: false }, state("ready", 50_000_000n), XLM).toPay, 50_000_000n);
});

test("a balance that the factory cannot give is not a state to pay from", () => {
  assert.equal(isPossible(call, state("open", 0n)), true);
  assert.equal(isPossible(call, state("open", 49_999_999n)), true);
  assert.equal(isPossible(call, state("ready", 60_000_000n)), true);
  assert.equal(isPossible(call, state("open", 50_000_000n)), false);
  assert.equal(isPossible(call, state("ready", 49_999_999n)), false);
  for (const status of ["open", "ready", "done", "expired"] as const) assert.equal(isPossible(call, state(status, -1n)), false, status);
});

test("whoever has the link can trigger the call or the refund, whatever their account", () => {
  assert.deepEqual(moves(standing(call, state("ready", 50_000_000n), XLM)), [["run", "ran"]]);
  assert.deepEqual(moves(standing(call, state("expired", 1n), XLM)), [["run", "refunded"]]);
  assert.deepEqual(moves(standing(call, state("done", 1n), XLM)), [["run", "refunded"]]);
  for (const status of ["open", "done", "expired"] as const) assert.deepEqual(moves(standing(call, state(status, 0n), XLM)), []);
  // Without the full call, nobody can: the address does not give it back.
  assert.match(standing(call, state("ready", 50_000_000n), XLM).text, /Whoever has the full call can/);
});

test("the page only doubts a refund that it does not know of", () => {
  const past = state("expired", 0n);
  assert.match(standing(call, past, XLM).text, /it was never paid, or its money went back/);
  const { text } = standing(call, past, XLM, undefined, false, true);
  assert.match(text, /nothing: its money went back to the refund address/);
  assert.doesNotMatch(text, /never paid/);
});

test("only the refund account can take a partial payment back before the date", () => {
  assert.deepEqual(moves(standing(call, state("open", 1n), XLM, refund)), [["take", undefined]]);
  assert.deepEqual(moves(standing(call, state("open", 1n), XLM, "GOTHER")), []);
  // The contract refuses it once the call can run.
  assert.deepEqual(moves(standing(call, state("ready", 50_000_000n), XLM, refund)), [["run", "ran"]]);
  assert.deepEqual(moves(standing({ ...call, once: false }, state("ready", 50_000_000n), XLM, refund)), [["run", "ran"], ["take", undefined]]);
});

test("amounts are written with their decimals, and no date is invented", () => {
  assert.match(standing(call, state("open", 20_000_000n), XLM).title, /2 of 5 XLM/);
  assert.match(standing({ ...call, once: false, until: NO_END }, state("open", 0n), XLM).text, /no end date/);
});

test("already paid is not shown as a danger, unless something else is wrong", () => {
  assert.equal(isSettled([{ code: "ALREADY_DONE" }]), true);
  assert.equal(isSettled([{ code: "ALREADY_PAID" }, { code: "CALL_FAILS" }]), false);
  assert.equal(isSettled([]), false);
  // The server stopped answering after it said where the address stands.
  assert.equal(isSettled([{ code: "ALREADY_DONE" }, { code: "NETWORK" }]), true);
  assert.equal(isSettled([{ code: "NETWORK" }]), false);
});
