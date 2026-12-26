import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { Address, Keypair, xdr } from "@stellar/stellar-sdk";
import { codeHash, hex, NOBODY, readInstance, readSymbol, relayCodeHash, TESTNET, transactionUrl, unixTime } from "../src/index.ts";

const WASM = new Uint8Array(32).fill(0xab);
const RELAY = new Uint8Array(32).fill(0x0c);
const symbol = (name: string) => xdr.ScVal.scvSymbol(name);

function entryOf(val: xdr.ScVal): xdr.LedgerEntryData {
  return xdr.LedgerEntryData.contractData(
    new xdr.ContractDataEntry({
      ext: xdr.ExtensionPoint.v0(),
      contract: new Address(TESTNET.factory).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent,
      val,
    }),
  );
}

function instanceOf(executable: xdr.ContractExecutable, storage: [string, xdr.ScVal][] = []): xdr.ScContractInstance {
  return new xdr.ScContractInstance({ executable, storage: storage.map(([name, val]) => new xdr.ScMapEntry({ key: symbol(name), val })) });
}

describe("what the network keeps of a contract", () => {
  const wasm = xdr.ContractExecutable.contractExecutableWasm(new xdr.Hash(WASM));

  test("the instance is read, and nothing else is taken for one", () => {
    const instance = instanceOf(wasm);
    assert.equal(readInstance(entryOf(xdr.ScVal.scvContractInstance(instance))), instance);
    assert.equal(readInstance(entryOf(symbol("other"))), undefined);
    assert.equal(readInstance(undefined), undefined);
  });

  test("the hash of its code, which a classic asset does not have", () => {
    assert.equal(codeHash(instanceOf(wasm)), "ab".repeat(32));
    assert.equal(codeHash(instanceOf(xdr.ContractExecutable.contractExecutableStellarAsset())), undefined);
  });

  test("the hash of the relay's code, only from a factory", () => {
    const code = xdr.ScVal.scvBytes(RELAY);
    assert.equal(relayCodeHash(instanceOf(wasm, [["other", symbol("x")], ["code", code]])), "0c".repeat(32));
    assert.equal(relayCodeHash(instanceOf(wasm, [["other", code]])), undefined);
    assert.equal(relayCodeHash(instanceOf(wasm, [["code", symbol("x")]])), undefined);
    assert.equal(relayCodeHash(undefined), undefined);
  });
});

test("only a symbol is read as one", () => {
  assert.equal(readSymbol(symbol("ran")), "ran");
  assert.equal(readSymbol(xdr.ScVal.scvString("ran")), undefined);
  assert.equal(readSymbol(undefined), undefined);
});

test("bytes are written in lowercase hexadecimal, two digits each", () => {
  assert.equal(hex(Uint8Array.of(0, 10, 171, 255)), "000aabff");
  assert.equal(hex(new Uint8Array()), "");
});

test("the account of read-only simulations has a key of zeros", () => {
  assert.deepEqual([...Keypair.fromPublicKey(NOBODY).rawPublicKey()], Array(32).fill(0));
});

test("the current time is in seconds", () => {
  const before = BigInt(Math.floor(Date.now() / 1_000));
  const now = unixTime();
  assert.ok(now >= before && now <= before + 5n);
});

test("a transaction links to its page on testnet", () => {
  assert.equal(transactionUrl("ab12"), "https://stellar.expert/explorer/testnet/tx/ab12");
});
