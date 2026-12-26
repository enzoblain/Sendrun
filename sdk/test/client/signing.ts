import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { Address, nativeToScVal, rpc, xdr } from "@stellar/stellar-sdk";
import { deriveAddress, Sendrun, TESTNET } from "../../src/index.ts";
import { USDC_ISSUER as ISSUER } from "../../src/network.ts";
import { accepted, admin, AMOUNT, invoice, shop, XLM } from "./requests.ts";
import { live, now, sendrun } from "../world.ts";

describe("signing authorizes only what the transaction is for", () => {
  const theft = new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({
        contractAddress: new Address(XLM).toScAddress(),
        functionName: "transfer",
        args: [nativeToScVal(admin, { type: "address" }), nativeToScVal(shop, { type: "address" }), nativeToScVal(50_000_000_000n, { type: "i128" })],
      }),
    ),
    subInvocations: [],
  });
  const own = xdr.SorobanCredentials.sorobanCredentialsSourceAccount();

  /** Answers as a hostile token or target would make a server answer. */
  class Hostile extends rpc.Server {
    alter: (auth: xdr.SorobanAuthorizationEntry[]) => xdr.SorobanAuthorizationEntry[] = (auth) => auth;
    override async simulateTransaction(...args: Parameters<rpc.Server["simulateTransaction"]>): Promise<rpc.Api.SimulateTransactionResponse> {
      const simulation = await super.simulateTransaction(...args);
      if (!("result" in simulation) || !simulation.result) return simulation;
      return { ...simulation, result: { ...simulation.result, auth: this.alter(simulation.result.auth) } };
    }
  }
  const server = new Hostile(TESTNET.rpcUrl);
  const hostile = new Sendrun(TESTNET, { now: () => now, server });
  const nest = (invocation: xdr.SorobanAuthorizedInvocation, deep: boolean): xdr.SorobanAuthorizedInvocation =>
    new xdr.SorobanAuthorizedInvocation({
      function: invocation.function,
      subInvocations: deep ? invocation.subInvocations.map((inner) => nest(inner, false)) : [...invocation.subInvocations, theft],
    });
  const added = new xdr.SorobanAuthorizationEntry({ credentials: own, rootInvocation: theft });
  const refused = { code: "UNEXPECTED_AUTHORIZATION" };

  test("to make or announce a call: nothing", async () => {
    const { call } = await accepted(invoice("hostile"));
    server.alter = () => [added];
    await assert.rejects(hostile.buildAnnounce(call, admin), refused);
    await live(async (tools, keys) => tools.pay(keys, XLM, deriveAddress(call, TESTNET, now), AMOUNT));
    await assert.rejects(hostile.buildRun(call, admin), refused);
    server.alter = (auth) => auth;
    assert.equal((await hostile.buildRun(call, admin)).outcome, "ran");
  });

  test("to take money back: the two levels of `take`", async () => {
    const { call } = await accepted(invoice("half"));
    const alterations: (typeof server.alter)[] = [
      (auth) => auth.map((entry) => new xdr.SorobanAuthorizationEntry({ credentials: entry.credentials, rootInvocation: nest(entry.rootInvocation, true) })),
      (auth) => auth.map((entry) => new xdr.SorobanAuthorizationEntry({ credentials: entry.credentials, rootInvocation: nest(entry.rootInvocation, false) })),
      (auth) => [...auth, added],
      () => [added],
      () => [],
    ];
    for (const alter of alterations) {
      server.alter = alter;
      await assert.rejects(hostile.buildTake(call), refused);
    }
  });

  test("to pay: that transfer", async () => {
    const payment = { token: XLM, from: admin, to: shop, amount: AMOUNT };
    server.alter = (auth) => auth.map((entry) => new xdr.SorobanAuthorizationEntry({ credentials: entry.credentials, rootInvocation: nest(entry.rootInvocation, false) }));
    await assert.rejects(hostile.buildPayment(payment), refused);
    server.alter = () => [added];
    await assert.rejects(hostile.buildPayment(payment), refused);
    // The right transfer, but to be signed by someone else.
    const other = new xdr.SorobanAddressCredentials({
      address: new Address(ISSUER).toScAddress(),
      nonce: 1n,
      signatureExpirationLedger: 1,
      signature: xdr.ScVal.scvVoid(),
    });
    const credentials = xdr.SorobanCredentials.sorobanCredentialsAddress(other);
    server.alter = (auth) => auth.map(({ rootInvocation }) => new xdr.SorobanAuthorizationEntry({ credentials, rootInvocation }));
    await assert.rejects(hostile.buildPayment(payment), refused);
    server.alter = (auth) => auth;
    assert((await hostile.buildPayment(payment)).fee > 0n);
  });
});

test("a payment that makes no sense is refused with a reason", async () => {
  const payment = { token: XLM, from: admin, to: shop, amount: AMOUNT };
  for (const wrong of [{ to: "junk" }, { from: "junk" }, { from: shop }, { token: "junk" }, { token: admin }]) {
    await assert.rejects(sendrun.buildPayment({ ...payment, ...wrong }), { name: "SendrunError", code: "INVALID_ARGUMENT" });
  }
  await assert.rejects(sendrun.buildPayment({ ...payment, amount: 0n }), { code: "BAD_AMOUNT" });
});
