import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { Keypair, StrKey, xdr } from "@stellar/stellar-sdk";
import { decodeCall, deriveAddress, TESTNET } from "sendrun";
import { decodeFunctionData, encodeFunctionData, parseAbi, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { Arc, arcAccount, MESSENGER } from "../src/cctp/arc.ts";
import { ARC_USDC, contractBytes, decodeHook, encodeBurn, encodeHook, FORWARDER, readBurn, toStellar, toUnits } from "../src/cctp/burn.ts";
import { checkFee, checkMessage, MINTER, waitForAttestation, type Get } from "../src/cctp/circle.ts";
import { finish, FORWARDER_CODE, prepareCctp, resumeCommand, TRANSMITTER } from "../src/cctp/payment.ts";
import { readCctpOptions } from "../src/options.ts";
import { Story, Unusable } from "../src/report.ts";
import { readShowcase } from "../src/showcase.ts";
import type { Testnet } from "../src/testnet.ts";
import { FakeArc } from "./arc.fake.ts";

/** A real call of 3 USDC, for invoice 3 of an Inlet vault. */
const example = readShowcase().examples.find(({ title }) => title.includes("USDC"))!;
const call = decodeCall(example.call);
const { address } = example;
const UNITS = 3_000_000n;
const input = encodeBurn(call, address);
const burn = readBurn(input);
const HASH: Hex = `0x${"ab".repeat(32)}`;
const silent = () => {};

const ABI = parseAbi(["function depositForBurnWithHook(uint256, uint32, bytes32, address, bytes32, uint256, uint32, bytes)"]);
type Args = [bigint, number, Hex, Hex, Hex, bigint, number, Hex];
const fields = () => [...decodeFunctionData({ abi: ABI, data: input }).args] as Args;
/** The same burn with one field changed. */
function changed(index: number, value: unknown): Hex {
  const args = fields();
  (args as unknown[])[index] = value;
  return encodeFunctionData({ abi: ABI, args });
}

/** A message as Circle signs it, built from the offsets of its documentation. */
function messageOf(change: { fee?: bigint; hook?: Hex } = {}): Buffer {
  const u32 = (value: number) => Buffer.from(value.toString(16).padStart(8, "0"), "hex");
  const u256 = (value: bigint) => Buffer.from(value.toString(16).padStart(64, "0"), "hex");
  const bytes = (value: Hex) => Buffer.from(value.slice(2), "hex");
  const forwarder = bytes(contractBytes(FORWARDER));
  const header = [u32(1), u32(26), u32(27), Buffer.alloc(32, 9), Buffer.alloc(32), bytes(contractBytes(MINTER)), forwarder, u32(2_000), u32(2_000)];
  const body = [u32(1), Buffer.alloc(32), forwarder, u256(UNITS), Buffer.alloc(32), u256(0n), u256(change.fee ?? 0n), u256(0n), bytes(change.hook ?? burn.hook)];
  return Buffer.concat([...header, ...body]);
}
const answer = (body: unknown, status = 200): Awaited<ReturnType<Get>> => ({ ok: status < 400, status, json: async () => body });
const signed = (message = messageOf()) => answer({ messages: [{ status: "complete", message: `0x${message.toString("hex")}`, attestation: "0x0102" }] });

describe("the hook data", () => {
  const bytes = Buffer.from(encodeHook(address, call).slice(2), "hex");

  it("follows the layout that Circle documents", () => {
    assert.deepEqual(bytes.subarray(0, 24), Buffer.alloc(24));
    assert.equal(bytes.readUInt32BE(24), 0);
    assert.equal(bytes.readUInt32BE(28), 56);
    assert.equal(bytes.subarray(32, 88).toString("utf8"), address);
  });

  it("carries the whole call after the address", () => {
    assert.equal(bytes.subarray(88).toString("base64url"), example.call);
    assert.deepEqual(decodeHook(burn.hook), { address, call });
  });

  it("is refused with another version, a cut address or no call", () => {
    const versioned = Buffer.from(bytes);
    versioned.writeUInt32BE(1, 24);
    for (const wrong of [versioned, bytes.subarray(0, 60), bytes.subarray(0, 88), bytes.subarray(0, 20)]) assert.throws(() => decodeHook(`0x${wrong.toString("hex")}`), /hook data/);
  });
});

describe("the burn", () => {
  it("gives the money to the forwarder, and lets only the forwarder finish it", () => {
    const [amount, domain, mintRecipient, token, destinationCaller, maxFee, finality] = fields();
    const forwarder = `0x${Buffer.from(StrKey.decodeContract(FORWARDER)).toString("hex")}`;
    assert.deepEqual([mintRecipient, destinationCaller], [forwarder, forwarder]);
    assert.deepEqual([amount, domain, token.toLowerCase(), maxFee, finality], [UNITS, 27, ARC_USDC, 0n, 2_000]);
    assert.deepEqual([burn.address, burn.units], [address, UNITS]);
  });

  it("is refused when any field could lose the money", () => {
    const other = contractBytes(MINTER);
    const stranger = StrKey.encodeContract(Buffer.alloc(32, 5));
    const wrong: [number, unknown, RegExp][] = [
      [0, UNITS - 1n, /amount/],
      [1, 26, /domain 26/],
      [2, other, /does not receive/],
      [3, `0x${"1".repeat(40)}`, /USDC/],
      [4, other, /allowed to finish/],
      [5, 1n, /fee/],
      [6, 1_000, /final block/],
      [7, encodeHook(stranger, call), /not the one of the call/],
    ];
    for (const [index, value, reason] of wrong) assert.throws(() => readBurn(changed(index, value)), reason);
  });

  it("is refused for a call that waits for another token than USDC", () => {
    const other = { ...call, token: TESTNET.tokens.XLM.address };
    // Its own address: nothing else is wrong.
    assert.throws(() => readBurn(encodeBurn(other, deriveAddress(other, TESTNET, other.until - 1n))), /not paid in USDC/);
  });

  it("converts 6 decimals to 7 and back, and refuses what CCTP cannot carry", () => {
    assert.equal(toStellar(123_456n), 1_234_560n);
    assert.equal(toUnits(10_000_000n), 1_000_000n);
    for (const amount of [1n, 10_000_001n, 0n, -10n]) assert.throws(() => toUnits(amount), /6 decimals/);
  });
});

describe("Circle's service", () => {
  it("must take no fee for a final burn", async () => {
    const fees = (minimumFee: number): Get => async () => answer([{ finalityThreshold: 1_000, minimumFee: 1 }, { finalityThreshold: 2_000, minimumFee }]);
    await checkFee(fees(0));
    await assert.rejects(checkFee(fees(1)), /fee is 1 instead of 0/);
    for (const body of [[], [null], null]) await assert.rejects(checkFee(async () => answer(body)), /unknown/);
    await assert.rejects(checkFee(async () => answer({}, 500)), /HTTP 500/);
  });

  it("is asked until it signs, through the errors that pass", async () => {
    const answers = [answer({}, 404), answer({}, 503), answer(null), answer({ messages: [{ status: "complete", message: 1, attestation: {} }] }), answer({ messages: [{ status: "pending_confirmations", attestation: "PENDING" }] }), signed()];
    const lines: string[] = [];
    const urls: string[] = [];
    const ask: Get = async (url) => (urls.push(url), answers.shift()!);
    const { nonce, attestation } = await waitForAttestation(HASH, burn, { log: (line) => lines.push(line), ask, pause: 1 });
    assert.deepEqual([nonce, attestation], [Buffer.alloc(32, 9), Buffer.from([1, 2])]);
    assert.match(urls[0]!, new RegExp(`/v2/messages/26\\?transactionHash=${HASH}$`));
    assert.equal(lines.length, 5);
    assert.match(lines[2]!, /no message/);
    assert.match(lines[4]!, /pending_confirmations/);
  });

  it("is given up after the time limit, with the last state", async () => {
    const ask: Get = async () => answer({ messages: [{ status: "pending_confirmations", delayReason: "insufficient_fee" }] });
    await assert.rejects(waitForAttestation(HASH, burn, { log: silent, ask, limit: 20, pause: 5 }), /did not sign.*pending_confirmations, insufficient_fee.*not lost: resume later/);
  });

  it("is not believed about another burn, nor with a fee", async () => {
    const wait = (message: Buffer) => waitForAttestation(HASH, burn, { log: silent, ask: async () => signed(message), pause: 1 });
    await assert.rejects(wait(messageOf({ hook: `0x${"00".repeat(100)}` })), /not the one of this burn/);
    await assert.rejects(wait(messageOf({ fee: 100n })), /kept a fee of 100/);
  });

  // Last byte of each field, by its place in the message.
  for (const [what, at] of [["source network", 7], ["destination network", 11], ["minter", 107], ["contract allowed to finish it", 139], ["recipient", 148 + 67], ["amount", 148 + 99]] as const) {
    it(`is not believed when it signs another ${what}`, () => {
      const message = messageOf();
      checkMessage(message, burn);
      message[at]! ^= 1;
      assert.throws(() => checkMessage(message, burn), /not the one of this burn/);
    });
  }
});

describe("the account on Arc", () => {
  it("comes from the environment, and its value is never repeated", () => {
    for (const missing of [undefined, "", "  "]) assert.throws(() => arcAccount(missing), /ARC_PRIVATE_KEY is not set.*faucet\.circle\.com/);
    const key = generatePrivateKey();
    assert.equal(arcAccount(key.slice(2)).address, arcAccount(key).address);
    for (const wrong of [`${key}0`, `0x${"f".repeat(64)}`]) assert.throws(() => arcAccount(wrong), (error: Error) => /not a private key/.test(error.message) && !error.message.includes(wrong.slice(2, 12)));
  });

  const payer = privateKeyToAccount(generatePrivateKey());
  const check = (change: Partial<FakeArc>) => {
    const fake = Object.assign(new FakeArc(), change);
    return new Arc(fake.transport, 1_000).check(payer.address, UNITS);
  };

  it("is refused on another chain, domain or contract, with a fee, no money or a transaction under way", async () => {
    await check({});
    await assert.rejects(check({ chain: 1 }), /chain 1, not on Arc Testnet/);
    await assert.rejects(check({ domain: 0 }), /domain 0/);
    await assert.rejects(check({ minter: contractBytes(FORWARDER) }), /does not lead/);
    await assert.rejects(check({ fee: 5n }), /fee of 0\.000005 USDC/);
    await assert.rejects(check({ balance: 0n }), /holds 0 USDC.*faucet\.circle\.com/);
    // Enough for the payment, not for the fees.
    await assert.rejects(check({ balance: 3n * 10n ** 18n }), /fees included/);
    await assert.rejects(check({ pending: 1 }), /not final yet/);
  });

  it("allows the exact amount, then burns once", async () => {
    const fake = Object.assign(new FakeArc(), { allowance: 10n ** 12n });
    const arc = new Arc(fake.transport, 1_000);
    assert.ok(await arc.approve(payer, UNITS));
    assert.equal(fake.allowance, UNITS);
    assert.equal(await arc.approve(payer, UNITS), undefined);
    let announced: Hex | undefined;
    const hash = await arc.burn(payer, input, (value) => {
      announced = value;
      assert.equal(fake.sent.length, 1, "the hash must be known before anything is sent");
    });
    assert.equal(announced, hash);
    assert.deepEqual(fake.sent.map(({ to, chainId }) => [to.toLowerCase(), chainId]), [[ARC_USDC, 5_042_002], [MESSENGER.toLowerCase(), 5_042_002]]);
    assert.equal(await arc.burnOf(hash), input);
  });

  it("signs nothing that was not read back", async () => {
    const fake = new FakeArc();
    assert.throws(() => new Arc(fake.transport, 1_000).burn(payer, changed(4, contractBytes(MINTER)), silent), /allowed to finish/);
    assert.equal(fake.sent.length, 0);
  });

  it("does not burn again when the answer is lost", async () => {
    const fake = Object.assign(new FakeArc(), { fault: "answer lost" as const });
    await new Arc(fake.transport, 1_000).burn(payer, input, silent);
    assert.equal(fake.sent.length, 1);
  });

  for (const [what, fault] of [["is never seen", "never lands"], ["lost its number to another transaction", "replaced"]] as const) {
    it(`says that the result is unknown when the burn ${what}, and sends nothing else`, async () => {
      const fake = Object.assign(new FakeArc(), { fault });
      let announced: Hex | undefined;
      await assert.rejects(
        new Arc(fake.transport, 1_000).burn(payer, input, (hash) => (announced = hash)),
        (error: Error) => error.message.includes(announced!) && /is unknown.*Do not start another payment/.test(error.message),
      );
      assert.equal(fake.sent.length, 1);
    });
  }

  it("says that a burn refused by the chain moved nothing, and does not try again", async () => {
    const fake = Object.assign(new FakeArc(), { status: "0x0" as const });
    await assert.rejects(new Arc(fake.transport, 1_000).burn(payer, input, silent), /failed: it moved nothing/);
    assert.equal(fake.sent.length, 1);
  });

  it("refuses to resume from what is not a finished burn", async () => {
    const fake = new FakeArc();
    const arc = new Arc(fake.transport, 1_000);
    await assert.rejects(arc.burnOf(HASH), /Arc does not know.*before starting another payment/);
    const approval = await arc.approve(payer, UNITS);
    await assert.rejects(arc.burnOf(approval!), /not a burn/);
    const hash = await arc.burn(payer, input, silent);
    fake.status = "0x0";
    await assert.rejects(arc.burnOf(hash), /nothing was burned/);
    fake.chain = 1;
    await assert.rejects(arc.burnOf(hash), /not on Arc Testnet/);
  });
});

/** Stellar once the money was burned, with what each step changes. */
class FakeStellar {
  minted = false;
  done = false;
  /** The date of the call has passed. */
  late = false;
  refunded = false;
  /** Readings of the address before the server sees the money. */
  behind = 0;
  received = toStellar(UNITS);
  /** Someone else brings the money first. */
  overtaken = false;
  readonly calls: string[] = [];
  readonly sendrun = {
    readState: async () => ({
      address,
      status: this.done ? "done" : this.late ? "expired" : this.minted ? "ready" : "open",
      balance: this.minted && !this.done && !this.refunded && this.behind-- <= 0 ? call.amount : 0n,
    }),
  };
  ask = <T>(_: string, work: () => Promise<T>) => work();
  check = async () => {};
  accounts = async (count: number) => Array.from({ length: count }, () => Keypair.random());
  async read(_: string, func: string): Promise<unknown> {
    return func === "is_nonce_used" ? this.minted : { status: [this.done ? "Paid" : "Open"] };
  }
  async invoke(_: Keypair, target: string, func: string) {
    this.calls.push(`${func} ${target}`);
    this.minted = true;
    if (this.overtaken) throw new Unusable("nonce already used");
    return { hash: "c".repeat(64), moved: (from: string, to: string) => (from === FORWARDER && to === address ? this.received : 0n) };
  }
  async send() {
    this.calls.push("run");
    if (this.late) this.refunded = true;
    else this.done = true;
    return { hash: "d".repeat(64), value: xdr.ScVal.scvU32(this.late ? 2 : 1), moved: () => 0n };
  }
}

describe("a new payment", () => {
  const REFUND = Keypair.random().publicKey();
  /** What Circle's contracts and the USDC of Stellar answer when all is well. */
  const good = (): Record<string, unknown> => ({
    [`${FORWARDER} paused`]: false,
    [`${TRANSMITTER} paused`]: false,
    [`${MINTER} paused`]: false,
    [`${FORWARDER} get_token_messenger_minter`]: MINTER,
    [`${FORWARDER} get_message_transmitter`]: TRANSMITTER,
    [`${TRANSMITTER} get_local_domain`]: 27,
    [`${MINTER} get_local_token`]: TESTNET.tokens.USDC.address,
    [`${TESTNET.tokens.USDC.address} balance`]: 0n,
  });

  /** Prepares it, and tells whether anything was sent or created. */
  async function prepare(change: { answers?: Record<string, unknown>; code?: string; arc?: Partial<FakeArc>; fee?: number } = {}) {
    const fake = Object.assign(new FakeArc(), change.arc);
    const answers = { ...good(), ...change.answers };
    let accounts = 0;
    const net = {
      check: async () => {},
      codeOf: async () => change.code ?? FORWARDER_CODE,
      read: async (target: string, func: string) => {
        const value = answers[`${target} ${func}`];
        if (value === undefined) throw new Unusable(`"${func}" fails`);
        return value;
      },
      accounts: async (count: number) => Array.from({ length: (accounts = count) }, () => Keypair.random()),
    };
    const ask: Get = async () => answer([{ finalityThreshold: 2_000, minimumFee: change.fee ?? 0 }]);
    const before = process.env.ARC_PRIVATE_KEY;
    process.env.ARC_PRIVATE_KEY = generatePrivateKey();
    try {
      const cases = await prepareCctp({ amount: "1", refund: REFUND }, { net: net as unknown as Testnet, arc: new Arc(fake.transport, 1_000), log: silent, ask });
      return { cases: cases.length, accounts };
    } catch (error) {
      assert.deepEqual([fake.sent.length, accounts], [0, 0], "something was sent or created before the refusal");
      throw error;
    } finally {
      if (before === undefined) delete process.env.ARC_PRIVATE_KEY;
      else process.env.ARC_PRIVATE_KEY = before;
    }
  }

  it("is prepared when every check passes", async () => {
    assert.deepEqual(await prepare(), { cases: 1, accounts: 4 });
  });

  it("is refused when Circle's contracts on Stellar are not as expected", async () => {
    await assert.rejects(prepare({ code: "0".repeat(64) }), /another code/);
    for (const contract of [FORWARDER, TRANSMITTER, MINTER]) await assert.rejects(prepare({ answers: { [`${contract} paused`]: true } }), /is paused/);
    await assert.rejects(prepare({ answers: { [`${FORWARDER} get_message_transmitter`]: MINTER } }), /contracts known here/);
    await assert.rejects(prepare({ answers: { [`${TRANSMITTER} get_local_domain`]: 26 } }), /domain 26/);
    await assert.rejects(prepare({ answers: { [`${MINTER} get_local_token`]: TESTNET.tokens.XLM.address } }), /USDC of Stellar/);
  });

  it("is refused when the refund address cannot receive USDC", async () => {
    await assert.rejects(prepare({ answers: { [`${TESTNET.tokens.USDC.address} balance`]: undefined } }), /USDC trustline/);
  });

  it("is refused by the checks on Arc, and by Circle's fee", async () => {
    await assert.rejects(prepare({ arc: { balance: 0n } }), /holds 0 USDC/);
    await assert.rejects(prepare({ fee: 1 }), /fee is 1 instead of 0/);
  });
});

describe("from the burn to the paid invoice", () => {
  const mintCall = `mint_and_forward ${FORWARDER}`;
  async function play(change: Partial<FakeStellar> = {}) {
    const stellar = Object.assign(new FakeStellar(), change);
    const story = new Story("case", silent);
    const world = { net: stellar as unknown as Testnet, arc: new Arc(new FakeArc().transport, 1_000), log: silent, ask: async () => signed() };
    const [courier, stranger] = [Keypair.random(), Keypair.random()];
    await finish(story, world, { input, hash: HASH, courier, stranger });
    return { calls: stellar.calls, text: story.lines.map((line) => line.text).join("\n") };
  }

  it("brings the money, triggers the address and reads the invoice", async () => {
    const { calls, text } = await play();
    assert.deepEqual(calls, [mintCall, "run"]);
    assert.match(text, /3 USDC reached the address/);
    assert.match(text, /invoice 3 of an Inlet vault, read from its contract: "Paid"/);
  });

  it("skips what was already done", async () => {
    assert.deepEqual((await play({ minted: true })).calls, ["run"]);
    assert.deepEqual((await play({ minted: true, done: true })).calls, []);
    const { calls, text } = await play({ overtaken: true });
    assert.deepEqual(calls, [mintCall, "run"]);
    assert.match(text, /someone else brought the money/);
  });

  it("sends the money to the refund address after the date, and says so", async () => {
    for (const change of [{}, { behind: 1 }]) {
      const { calls, text } = await play({ late: true, ...change });
      assert.deepEqual(calls, [mintCall, "run"]);
      assert.ok(text.includes(`the date of the call has passed: it can no longer be made, and the money goes to the refund address, ${call.refund}`));
      assert.match(text, /everything went back.*\n.*invoice 3 of an Inlet vault, read from its contract: "Open"/);
    }
    assert.deepEqual((await play({ late: true, minted: true })).calls, ["run"]);
    const again = await play({ late: true, minted: true, refunded: true });
    assert.deepEqual(again.calls, []);
    assert.match(again.text, /the money had already gone back/);
  });

  it("stops if the exact amount did not arrive", async () => {
    await assert.rejects(play({ received: call.amount - 10n }), /received 2\.999999 USDC instead of 3/);
  });

  it("resumes from the hash alone, without a key and without burning", async () => {
    const fake = new FakeArc();
    const arc = new Arc(fake.transport, 1_000);
    const hash = await arc.burn(privateKeyToAccount(generatePrivateKey()), input, silent);
    const net = new FakeStellar();
    const command = resumeCommand(hash);
    assert.equal(command, `npm run demo:cctp -- --resume ${hash}`);
    const [resumed] = await prepareCctp(readCctpOptions(command.split(" -- ")[1]!.split(" ")), { net: net as unknown as Testnet, arc, log: silent, ask: async () => signed() });
    await resumed!.play(new Story("case", silent));
    assert.equal(fake.sent.length, 1);
    assert.deepEqual([net.minted, net.done], [true, true]);
  });
});

describe("the command", () => {
  it("reads its options, and refuses what it cannot do", () => {
    assert.deepEqual(readCctpOptions([]), { amount: "1" });
    assert.deepEqual(readCctpOptions(["--amount", "2.5", "--refund", FORWARDER]), { amount: "2.5", refund: FORWARDER });
    for (const wrong of [["--amount", "0"], ["--amount", "1.0000001"], ["--refund", `0x${"1".repeat(40)}`], ["--resume", "0x12"], ["--resume", HASH, "--amount", "1"], ["--bogus"]]) assert.throws(() => readCctpOptions(wrong));
  });

  it("stops before any request when there is no key", () => {
    const { status, stdout } = spawnSync(process.execPath, [fileURLToPath(new URL("../src/cctp.ts", import.meta.url))], { encoding: "utf8", env: { ...process.env, ARC_PRIVATE_KEY: "" } });
    assert.equal(status, 1);
    assert.match(stdout, /FAIL: no case could be played in 0 s; ARC_PRIVATE_KEY is not set/);
  });

  it("answers an unknown option with the usage", () => {
    const { status, stderr } = spawnSync(process.execPath, [fileURLToPath(new URL("../src/cctp.ts", import.meta.url)), "--bogus"], { encoding: "utf8" });
    assert.equal(status, 1);
    assert.match(stderr, /^Usage: npm run demo:cctp .*\n.*--resume 0x\.\.\.\n\nFAIL: [^\n]*--bogus[^\n]*\n$/);
  });
});
