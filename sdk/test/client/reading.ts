import assert from "node:assert/strict";
import { test } from "node:test";
import { nativeToScVal, rpc, xdr } from "@stellar/stellar-sdk";
import { deriveAddress, Sendrun, TESTNET } from "../../src/index.ts";
import { accepted, admin, imitation, invoice, shop, till, USDC, withStep } from "./requests.ts";
import { now, sendrun } from "../world.ts";

test("the factory reads every map the SDK accepts, and no other", async () => {
  const { call } = await accepted(invoice("xlm"));
  const v = xdr.ScVal;
  const pairs: [xdr.ScVal, xdr.ScVal][] = [
    [v.scvU32(1), v.scvU32(256)],
    [v.scvI32(-1), v.scvI32(1)],
    [nativeToScVal(-5n, { type: "i128" }), nativeToScVal(3n, { type: "i128" })],
    [nativeToScVal("b", { type: "string" }), nativeToScVal("ba", { type: "string" })],
    [nativeToScVal("Zz", { type: "string" }), nativeToScVal("a", { type: "string" })],
    [v.scvBytes(new Uint8Array([1, 2])), v.scvBytes(new Uint8Array([2]))],
    [nativeToScVal(admin, { type: "address" }), nativeToScVal(shop, { type: "address" })],
    [v.scvBool(false), v.scvBool(true)],
  ];
  const withKeys = (...keys: xdr.ScVal[]) =>
    withStep(call, { args: [{ kind: "is", value: v.scvMap(keys.map((key) => new xdr.ScMapEntry({ key, val: v.scvVoid() }))) }] });
  for (const [low, high] of pairs) {
    const [sorted, unsorted] = [withKeys(low, high), withKeys(high, low)];
    assert.equal((await sendrun.readState(sorted)).address, deriveAddress(sorted, TESTNET, now));
    assert.throws(() => deriveAddress(unsorted, TESTNET, now), { code: "BAD_VALUE" });
    await assert.rejects(sendrun.readState(unsorted), { code: "TARGET_FAILED" });
  }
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
