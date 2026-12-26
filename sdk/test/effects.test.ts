import assert from "node:assert/strict";
import { test } from "node:test";
import { Keypair, nativeToScVal, type rpc, StrKey, xdr } from "@stellar/stellar-sdk";
import { generalize } from "../src/authorization.ts";
import { readMoves, readTraces } from "../src/effects.ts";

/** What simulations can show, and what the recorded targets do not do. */
const contractId = (byte: number) => StrKey.encodeContract(new Uint8Array(32).fill(byte));
const [token, other, target] = [contractId(1), contractId(2), contractId(3)];
const [payer, shop] = [Keypair.master("payer").publicKey(), Keypair.master("shop").publicKey()];
const party = { token, payer };
const address = (of: string) => nativeToScVal(of, { type: "address" });
const symbol = (name: string) => xdr.ScVal.scvSymbol(name);
const map = (entries: Record<string, xdr.ScVal>) => xdr.ScVal.scvMap(Object.entries(entries).map(([key, val]) => new xdr.ScMapEntry({ key: symbol(key), val })));

const transfer = (at: string, from: string, to: string, data: xdr.ScVal, succeeded = true) =>
  new xdr.DiagnosticEvent({
    inSuccessfulContractCall: succeeded,
    event: xdr.ContractEvent.fromJson({
      ext: "v0",
      contract_id: at,
      type_: "contract",
      body: { v0: { topics: [symbol("transfer"), address(from), address(to)].map((topic) => topic.toJson()), data: data.toJson() } },
    } as Parameters<typeof xdr.ContractEvent.fromJson>[0]) as xdr.ContractEvent,
  });
const amount = (value: bigint) => nativeToScVal(value, { type: "i128" });

test("only the transfers that hold are counted, with a payment label or not", () => {
  const { spent, contractEvents, otherSpent, credited } = readMoves(
    [
      transfer(token, payer, shop, amount(5n)),
      transfer(token, payer, shop, map({ amount: amount(7n), to_muxed_id: nativeToScVal(1n, { type: "u64" }) })),
      transfer(token, payer, shop, amount(100n), false),
      transfer(other, payer, shop, amount(100n), false),
      transfer(other, payer, shop, amount(0n)),
      transfer(other, payer, payer, amount(3n)),
      transfer(other, shop, target, amount(3n)),
    ],
    party,
  );
  assert.deepEqual({ spent, contractEvents, otherSpent: [...otherSpent], credited: [...credited] }, { spent: 12n, contractEvents: 5, otherSpent: [], credited: [] });
});

const change = (after: object | null, before: object | null = null) => {
  const entry = (data: object | null) => data && xdr.LedgerEntry.fromJson({ last_modified_ledger_seq: 1, ext: "v0", data } as Parameters<typeof xdr.LedgerEntry.fromJson>[0]);
  return { type: 1, key: undefined, before: entry(before), after: entry(after) } as unknown as rpc.Api.LedgerEntryChange;
};
const trustline = (of: string, balance: bigint) => ({
  trustline: { account_id: of, asset: { credit_alphanum4: { asset_code: "USDC", issuer: shop } }, balance: String(balance), limit: "1000", flags: 1, ext: "v0" },
});

test("an asset that reaches the payer's account is seen without any event", () => {
  const credited = (...changes: rpc.Api.LedgerEntryChange[]) => readTraces(changes, party).credited;
  assert.deepEqual(credited(change(trustline(payer, 5n))), ["another asset"]);
  assert.deepEqual(credited(change(trustline(payer, 5n), trustline(payer, 4n))), ["another asset"]);
  for (const nothing of [change(trustline(payer, 4n), trustline(payer, 5n)), change(trustline(payer, 5n), trustline(payer, 5n)), change(trustline(shop, 5n)), change(null, trustline(payer, 5n))]) {
    assert.deepEqual(credited(nothing), []);
  }
});

const stored = (key: xdr.ScVal, val: xdr.ScVal, at = target) =>
  change({ contract_data: { ext: "v0", contract: at, key: key.toJson(), durability: "persistent", val: val.toJson() } });

test("the payer is found wherever a contract writes it", () => {
  const read = (key: xdr.ScVal, val: xdr.ScVal, at?: string) => readTraces([stored(key, val, at)], party);
  const own = { credited: [target], recorded: [] };
  assert.deepEqual(read(xdr.ScVal.scvVec([symbol("Balance"), address(payer)]), amount(5n)), own);
  assert.deepEqual(read(symbol("Order"), map({ id: amount(1n), owner: address(payer) })), own);
  assert.deepEqual(read(symbol("Owners"), xdr.ScVal.scvVec([address(shop), address(payer)])), own);
  assert.deepEqual(read(symbol("LastOrders"), xdr.ScVal.scvVec([map({ owner: address(payer) })])), own);
  assert.deepEqual(read(symbol("Shares"), xdr.ScVal.scvMap([new xdr.ScMapEntry({ key: address(payer), val: amount(1n) })])), own);
  // Alone under a key that says it is a mere trace, or beside other values.
  assert.deepEqual(read(symbol("LastPayer"), address(payer)), { credited: [], recorded: [`LastPayer in ${target}`] });
  assert.deepEqual(read(symbol("Order"), map({ from: address(payer) })), { credited: [], recorded: [`from in ${target}`] });
  assert.deepEqual(read(symbol("Order"), map({ from: address(shop) })), { credited: [], recorded: [] });
  // The balance in the token of the call is what is expected.
  assert.deepEqual(read(xdr.ScVal.scvVec([symbol("Balance"), address(payer)]), amount(5n), token), { credited: [], recorded: [] });
});

test("an authorization is only written in an address if it can be filled in there", () => {
  const trial = (received: bigint, ...args: xdr.ScVal[]) => ({ received, auth: [{ to: token, func: "transfer", args }] });
  const list = (...items: xdr.ScVal[]) => xdr.ScVal.scvVec(items);
  const argsOf = (...trials: ReturnType<typeof trial>[]) => generalize(trials, payer)?.[0]?.args;
  const fixed = { kind: "is", value: amount(9n) };
  assert.deepEqual(argsOf(trial(5n, address(payer), amount(5n), amount(9n)), trial(11n, address(payer), amount(11n), amount(9n))), [{ kind: "payer" }, { kind: "all" }, fixed]);
  assert.deepEqual(argsOf(trial(5n, list(address(payer), amount(5n))), trial(11n, list(address(payer), amount(11n)))), [{ kind: "list", items: [{ kind: "payer" }, { kind: "all" }] }]);
  // With one amount, an equal value is a fixed one.
  assert.deepEqual(argsOf(trial(9n, amount(9n))), [fixed]);
  const impossible = [
    [trial(5n, amount(6n)), trial(11n, amount(12n))],
    [trial(5n, map({ from: address(payer) })), trial(11n, map({ from: address(payer) }))],
    [trial(5n, list(amount(1n))), trial(11n, list(amount(1n), amount(1n)))],
    [trial(5n, amount(9n)), trial(11n, amount(9n), amount(9n))],
    [trial(5n, amount(9n)), { received: 11n, auth: [] }],
    [trial(5n, amount(9n)), { received: 11n, auth: [{ to: other, func: "transfer", args: [amount(9n)] }] }],
  ];
  for (const trials of impossible) assert.equal(generalize(trials, payer), undefined);
});
