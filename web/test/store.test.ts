import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { readDraft, readSent, saveCall, savedCall, savedCalls, saveSent } from "../src/store.ts";

/** What the browser keeps, which anything on the same site can write. */
const kept = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", {
  value: {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  },
});
beforeEach(() => kept.clear());

const HASH = "ab".repeat(32);
const call = { link: "https://example.com/#pay", address: "C1", title: "Invoice 1", savedAt: 1_798_000_000_000 };

test("a saved call is given back whole", () => {
  const whole = { ...call, announced: HASH, replaces: "C2", received: true } as const;
  assert.equal(saveCall(whole), true);
  assert.deepEqual(savedCalls(), [whole]);
});

test("a damaged field of a saved call is left out, and its link is kept", () => {
  for (const savedAt of [undefined, null, "yesterday", {}, -1, 1e300]) {
    kept.set("sendrun.calls", JSON.stringify([{ ...call, savedAt, announced: 1, replaces: {}, received: "yes" }]));
    assert.deepEqual(savedCalls(), [{ ...call, savedAt: 0 }]);
  }
  kept.set("sendrun.calls", JSON.stringify([null, 1, "text", [], { ...call, link: 1 }, { ...call, address: null }, { ...call, title: {} }, call]));
  assert.deepEqual(savedCalls(), [call]);
  assert.deepEqual(savedCall("C1"), call);
});

test("a payment on its way is remembered only if it can be looked up", () => {
  for (const expires of [1_798_000_000, Number.MAX_SAFE_INTEGER]) {
    saveSent("C1", { hash: HASH, expires });
    assert.deepEqual(readSent("C1"), { hash: HASH, expires });
  }
  for (const damaged of [{ hash: "ab", expires: 1 }, { hash: `${HASH}0`, expires: 1 }, { hash: "z".repeat(64), expires: 1 }, { hash: HASH }, { hash: HASH, expires: 1.5 }, { hash: HASH, expires: 1e300 }, { hash: HASH, expires: "1" }, null, 1]) {
    kept.set("sendrun.sent.C1", JSON.stringify(damaged));
    assert.equal(readSent("C1"), undefined, JSON.stringify(damaged));
  }
});

test("only text comes back in the form", () => {
  kept.set("sendrun.draft", JSON.stringify({ amount: "5", invoice: 7, target: null, func: {} }));
  assert.deepEqual(readDraft(), { amount: "5" });
  for (const text of ["[]", "1", "null", "{"]) {
    kept.set("sendrun.draft", text);
    assert.equal(readDraft(), null, text);
  }
});
