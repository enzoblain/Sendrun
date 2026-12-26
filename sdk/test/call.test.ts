import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { contract, Keypair, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import {
  addressTopic,
  callFromLink,
  callFromScVal,
  callToLink,
  callToScVal,
  decodeCall,
  describeSteps,
  deriveAddress,
  encodeCall,
  findInvalid,
  formatAmount,
  NO_END,
  parseAmount,
  randomSalt,
  readOutcome,
  saltFromReference,
  symbolTopic,
  type Arg,
  type Call,
} from "../src/index.ts";
import { callHash } from "../src/address.ts";
import { ContractInterface } from "../src/interface.ts";
import { requireOutcome } from "../src/requests.ts";
import { hex, valueText } from "../src/values.ts";

const file = JSON.parse(readFileSync(new URL("../../contracts/addresses.json", import.meta.url), "utf8")) as {
  network_passphrase: string;
  factory: string;
  vectors: { name: string; call: Parameters<typeof xdr.ScVal.fromJson>[0]; call_xdr: string; call_hash: string; address: string }[];
};
const network = { passphrase: file.network_passphrase, factory: file.factory };
/** A few days before the date of the vectors, as in the contract's own test. */
const NOW = 1_798_200_000n;

describe("the vectors shared with the contracts", () => {
  assert(file.vectors.length > 0);
  for (const vector of file.vectors) {
    test(vector.name, () => {
      const value = xdr.ScVal.fromXdr(vector.call_xdr, "base64");
      assert.equal((xdr.ScVal.fromJson(vector.call) as xdr.ScVal).toXdr("base64"), vector.call_xdr);
      const call = callFromScVal(value);
      assert.equal(callToScVal(call).toXdr("base64"), vector.call_xdr);
      assert.equal(hex(callHash(call)), vector.call_hash);
      assert.equal(deriveAddress(call, network, NOW), vector.address);
      assert.deepEqual(decodeCall(encodeCall(call)), call);
    });
  }
});

const base = callFromScVal(xdr.ScVal.fromXdr(file.vectors[0]!.call_xdr, "base64"));
const withArg = (arg: Arg, changes: Partial<Call> = {}): Call => ({
  ...base,
  ...changes,
  steps: [{ ...base.steps[0]!, args: [arg] }],
});
const fixed = (value: xdr.ScVal): Arg => ({ kind: "is", value });

test("the checks of the factory are made before giving an address", () => {
  const cases: [string, Call][] = [
    ["BAD_AMOUNT", { ...base, amount: 0n }],
    ["BAD_AMOUNT", { ...base, amount: -1n }],
    ["NO_STEP", { ...base, steps: [] }],
    ["TOO_FAR", { ...base, until: NOW + 366n * 86_400n + 1n }],
    ["TOO_LARGE", withArg(fixed(xdr.ScVal.scvBytes(new Uint8Array(4_096))))],
    ["OPEN_AMOUNT", withArg({ kind: "all" })],
    ["OPEN_AMOUNT", withArg({ kind: "list", items: [{ kind: "all" }] })],
    ["OPEN_AMOUNT", withArg({ kind: "held", token: base.token })],
    // Values the network cannot read: money sent there could never come back.
    ["BAD_VALUE", withArg(fixed(xdr.ScVal.scvLedgerKeyContractInstance()))],
    ["BAD_VALUE", withArg(fixed(xdr.ScVal.scvSymbol("not a symbol")))],
    ["BAD_VALUE", withArg(fixed(xdr.ScVal.scvVec(null)))],
    ["BAD_VALUE", withArg(fixed(xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("not a symbol")])))],
    ["BAD_VALUE", withArg(fixed(xdr.ScVal.scvMap(null)))],
    ["BAD_VALUE", withArg(fixed(xdr.ScVal.scvMap([new xdr.ScMapEntry({ key: xdr.ScVal.scvVoid(), val: xdr.ScVal.scvSymbol("not a symbol") })])))],
    ["MALFORMED", { ...base, salt: new Uint8Array(31) }],
    ["MALFORMED", { ...base, refund: "someone" }],
    ["MALFORMED", { ...base, token: base.refund }],
    ["MALFORMED", { ...base, until: NO_END + 1n }],
    ["MALFORMED", { ...base, until: -1n }],
    ["MALFORMED", { ...base, steps: [{ ...base.steps[0]!, to: base.refund }] }],
    ["MALFORMED", { ...base, steps: [{ ...base.steps[0]!, func: "not a name" }] }],
    ["MALFORMED", withArg({ kind: "held", token: base.refund })],
  ];
  for (const [code, call] of cases) {
    assert.equal(findInvalid(call, NOW)?.code, code);
    assert.throws(() => deriveAddress(call, network, NOW), { code });
  }
  const allowed: Call[] = [
    { ...base, until: NOW + 366n * 86_400n },
    { ...base, once: false, until: NO_END },
    withArg({ kind: "all" }, { once: false }),
    withArg({ kind: "held", token: base.steps[0]!.to }),
  ];
  for (const call of allowed) assert.equal(findInvalid(call, NOW), undefined);
});

test("a call of exactly the largest size gets an address, as from the factory", () => {
  const filled = (size: number) => withArg(fixed(xdr.ScVal.scvBytes(new Uint8Array(size))));
  const size = 4_096 - callToScVal(filled(0)).toXdr().length;
  assert.equal(callToScVal(filled(size)).toXdr().length, 4_096);
  assert.equal(findInvalid(filled(size), NOW), undefined);
  assert.equal(findInvalid(filled(size + 1), NOW)?.code, "TOO_LARGE");
});

test("an amount out of range is refused for its true reason", () => {
  assert.match(findInvalid({ ...base, amount: 0n }, NOW)!.message, /greater than zero/);
  const { code, message } = findInvalid({ ...base, amount: 2n ** 127n }, NOW)!;
  assert.deepEqual([code, message], ["BAD_AMOUNT", `The amount is above ${2n ** 127n - 1n}, the most that a token can move`]);
  assert.equal(findInvalid({ ...base, amount: 2n ** 127n - 1n }, NOW), undefined);
});

test("a map with keys out of order is refused", () => {
  const entry = (name: string) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(name), val: xdr.ScVal.scvVoid() });
  assert.equal(findInvalid(withArg(fixed(xdr.ScVal.scvMap([entry("b"), entry("a")]))), NOW)?.code, "BAD_VALUE");
  assert.equal(findInvalid(withArg(fixed(xdr.ScVal.scvMap([entry("a"), entry("a")]))), NOW)?.code, "BAD_VALUE");
  assert.equal(findInvalid(withArg(fixed(xdr.ScVal.scvMap([entry("a"), entry("b")]))), NOW), undefined);
});

test("a map with other keys out of order is refused too", () => {
  const map = (...keys: xdr.ScVal[]) => fixed(xdr.ScVal.scvMap(keys.map((key) => new xdr.ScMapEntry({ key, val: xdr.ScVal.scvVoid() }))));
  const number = (value: number) => xdr.ScVal.scvU32(value);
  assert.equal(findInvalid(withArg(map(number(1), number(2))), NOW), undefined);
  assert.equal(findInvalid(withArg(map(number(2), number(1))), NOW)?.code, "BAD_VALUE");
  assert.equal(findInvalid(withArg(map(number(1), number(1))), NOW)?.code, "BAD_VALUE");
  // Their order on the network is not known here.
  assert.equal(findInvalid(withArg(map(number(1), xdr.ScVal.scvBool(true))), NOW)?.code, "BAD_VALUE");
});

test("values nested too deep for the network are refused", () => {
  const nested = (levels: number) => Array.from({ length: levels }).reduce<xdr.ScVal>((inner) => xdr.ScVal.scvVec([inner]), xdr.ScVal.scvVoid());
  const lists = (levels: number) => Array.from({ length: levels }).reduce<Arg>((inner) => ({ kind: "list", items: [inner] }), { kind: "payer" });
  assert.equal(findInvalid(withArg(fixed(nested(20))), NOW), undefined);
  assert.equal(findInvalid(withArg(lists(20)), NOW), undefined);
  for (const arg of [fixed(nested(94)), lists(47)]) assert.equal(findInvalid(withArg(arg), NOW)?.code, "BAD_VALUE");
});

describe("arguments given as plain values", () => {
  const type = xdr.ScSpecTypeDef;
  const input = (name: string, of: xdr.ScSpecTypeDef) => new xdr.ScSpecFunctionInputV0({ doc: "", name, type: of });
  const pair = xdr.ScSpecUdtUnionCaseV0.scSpecUdtUnionCaseTupleV0(new xdr.ScSpecUdtUnionCaseTupleV0({ doc: "", name: "Order", type: [type.scSpecTypeU64()] }));
  const target = new ContractInterface(
    new contract.Spec([
      xdr.ScSpecEntry.scSpecEntryUdtUnionV0(new xdr.ScSpecUdtUnionV0({ doc: "", lib: "", name: "Reason", cases: [pair] })),
      xdr.ScSpecEntry.scSpecEntryFunctionV0(
        new xdr.ScSpecFunctionV0({
          doc: "",
          name: "pay",
          inputs: [
            input("shares", type.scSpecTypeMap(new xdr.ScSpecTypeMap({ keyType: type.scSpecTypeU64(), valueType: type.scSpecTypeU64() }))),
            input("reason", type.scSpecTypeUdt(new xdr.ScSpecTypeUdt({ name: "Reason" }))),
          ],
          outputs: [],
        }),
      ),
    ]),
  );
  const order = { tag: "Order", values: [1n] };

  test("are checked inside maps and unions: an empty text is not zero", () => {
    for (const shares of [new Map([["", ""]]), new Map([[1n, ""]]), [["", 1n]], [1n]]) {
      assert.throws(() => target.toArgs("pay", { shares, reason: order }), { code: "INVALID_ARGUMENT" });
    }
    for (const values of [[""], [], [1n, 2n], undefined]) {
      assert.throws(() => target.toArgs("pay", { shares: new Map(), reason: { tag: "Order", values } }), { code: "INVALID_ARGUMENT" });
    }
    assert.throws(() => target.toArgs("pay", { shares: new Map(), reason: { tag: "Other", values: [1n] } }), { code: "INVALID_ARGUMENT" });
  });

  test("are sorted as the network wants", () => {
    const args = target.toArgs("pay", { shares: new Map([[10n, 1n], [9n, 2n]]), reason: order });
    const call: Call = { ...base, steps: [{ ...base.steps[0]!, args }] };
    assert.equal(findInvalid(call, NOW), undefined);
    assert.deepEqual(describeSteps(call)[0]!.args.map(({ value }) => value), ["{u64 9: u64 2, u64 10: u64 1}", "[Symbol Order, u64 1]"]);
  });
});

test("types are shown inside lists too", () => {
  const shown = (arg: Arg) => describeSteps(withArg(arg))[0]!.args[0]!.value;
  const text = nativeToScVal("42", { type: "string" });
  const number = nativeToScVal(42n, { type: "u64" });
  assert.equal(shown(fixed(xdr.ScVal.scvVec([number, text, xdr.ScVal.scvVoid()]))), '[u64 42, String "42", nothing]');
  assert.equal(shown({ kind: "list", items: [{ kind: "payer" }, fixed(number), { kind: "list", items: [fixed(text)] }] }), '[Address the paid address, u64 42, Vec [String "42"]]');
});

test("types count: 42 and \"42\" give two addresses", () => {
  const addresses = [nativeToScVal(42n, { type: "u64" }), nativeToScVal(42n, { type: "i128" }), nativeToScVal("42", { type: "string" }), nativeToScVal("42", { type: "symbol" })].map(
    (value) => deriveAddress(withArg(fixed(value)), network, NOW),
  );
  assert.equal(new Set(addresses).size, 4);
});

describe("links", () => {
  test("carry the full call, out of what is sent to the server", () => {
    const link = callToLink("https://example.com/pay?lang=en", base);
    const url = new URL(link);
    assert.equal(url.search, "?lang=en");
    assert(url.hash.startsWith("#call="));
    assert.deepEqual(callFromLink(link), base);
  });

  test("are refused when damaged, incomplete or altered", () => {
    const text = encodeCall(base);
    for (const damaged of ["", "%%%", text.slice(0, -4), `${text}AAAA`]) assert.throws(() => decodeCall(damaged), { code: "MALFORMED" });
    assert.throws(() => decodeCall("A".repeat(100_000)), { code: "TOO_LARGE" });
    assert.throws(() => callFromLink("https://example.com/pay"), { code: "MALFORMED" });
    assert.throws(() => callFromLink("nonsense"), { code: "MALFORMED" });
    assert.throws(() => decodeCall(encodeValue(xdr.ScVal.scvU32(1))), { code: "MALFORMED" });
    // A field more would be ignored on screen, but would change the address.
    const value = callToScVal(base);
    assert(value.type === "scvMap");
    const extra = new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("zzz"), val: xdr.ScVal.scvVoid() });
    assert.throws(() => decodeCall(encodeValue(xdr.ScVal.scvMap([...value.map!, extra]))), { code: "MALFORMED" });
  });
});

const encodeValue = (value: xdr.ScVal) => value.toXdr("base64").replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");

test("an order reference always gives the same salt", () => {
  assert.equal(hex(saltFromReference("order-42")), "14e51573fa7f4633c63bfe287d4c09f0f0c46a29f9cbf0a9a5a1294ecd8c0ca1");
  assert.notDeepEqual(saltFromReference("order-42"), saltFromReference("order-43"));
  assert.throws(() => saltFromReference(""), { code: "INVALID_ARGUMENT" });
  assert.notDeepEqual(randomSalt(), randomSalt());
  assert.equal(randomSalt().length, 32);
});

test("amounts are exact", () => {
  assert.equal(formatAmount(250_000_000n, 7), "25");
  assert.equal(formatAmount(1n, 7), "0.0000001");
  assert.equal(formatAmount(-15_000_000n, 7), "-1.5");
  assert.equal(formatAmount(12n, 0), "12");
  assert.equal(formatAmount(2n ** 126n, 18), "85070591730234615865.843651857942052864");
  assert.equal(parseAmount("25,5", 7), 255_000_000n);
  assert.equal(parseAmount("0.0000001", 7), 1n);
  assert.equal(parseAmount("1.50", 1), 15n);
  assert.equal(parseAmount("0,125", 7), 1_250_000n);
  assert.equal(parseAmount("1.000", 7), 10_000_000n);
  // One thousand for some, one for others.
  for (const text of ["1,000", "25,500"]) assert.throws(() => parseAmount(text, 7), { code: "BAD_AMOUNT" });
  for (const text of ["", "0", "-1", "1e3", "1.23", ".5", "1 000", "abc"]) assert.throws(() => parseAmount(text, 1), { code: "BAD_AMOUNT" });
});

test("text chosen by a stranger cannot disguise itself", () => {
  assert.equal(valueText(nativeToScVal("a\u202eb\u200b\n", { type: "string" })), '"a\\u{202e}b\\u{200b}\\u{a}"');
  assert.equal(valueText(xdr.ScVal.scvBytes(new Uint8Array([171, 205]))), "0xabcd");
  assert.equal(valueText(nativeToScVal(Keypair.master("x").publicKey(), { type: "address" })).length, 56);
});

test("event filters take the exact value of a symbol and of an address", () => {
  const account = Keypair.master("x").publicKey();
  assert.deepEqual(xdr.ScVal.fromXdr(symbolTopic("transfer"), "base64"), xdr.ScVal.scvSymbol("transfer"));
  assert.deepEqual(xdr.ScVal.fromXdr(addressTopic(account), "base64"), nativeToScVal(account, { type: "address" }));
  assert.throws(() => addressTopic("G"));
});

test("an outcome is only read from a value that the factory gives", () => {
  for (const [value, outcome] of [[1, "ran"], [2, "refunded"]] as const) {
    assert.equal(readOutcome(xdr.ScVal.scvU32(value)), outcome);
    assert.equal(requireOutcome(xdr.ScVal.scvU32(value)), outcome);
  }
  for (const unknown of [xdr.ScVal.scvU32(0), xdr.ScVal.scvU32(3), xdr.ScVal.scvVoid(), undefined]) {
    assert.equal(readOutcome(unknown), undefined);
    assert.throws(() => requireOutcome(unknown), { code: "NETWORK" });
  }
});
