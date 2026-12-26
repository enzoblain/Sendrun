import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Account, Address, Contract, Keypair, nativeToScVal, SorobanDataBuilder, TransactionBuilder, xdr, type rpc, type Transaction } from "@stellar/stellar-sdk";
import { callToScVal, TESTNET, type Call } from "sendrun";
import { addressOf, type Clock } from "../src/chain.ts";
import { StellarChain } from "../src/stellar.ts";
import { contractId, UNIT, USDC, XLM } from "./world.ts";

const keys = Keypair.random();
const RELAY = new Uint8Array(32).fill(7);
const now = () => BigInt(Math.floor(Date.now() / 1_000));
const b64 = (value: xdr.ScVal) => value.toXdr("base64");
const symbol = (name: string) => b64(xdr.ScVal.scvSymbol(name));
const address = (of: string) => b64(new Address(of).toScVal());
const amount = (value: bigint) => b64(nativeToScVal(value, { type: "i128" }));

function newCall(changes: Partial<Call> = {}): { call: Call; at: string } {
  const salt = crypto.getRandomValues(new Uint8Array(32));
  const step = { to: contractId(), func: "pay", args: [{ kind: "payer" }, { kind: "is", value: xdr.ScVal.scvString("order 42") }] as const, auth: [] };
  const call: Call = { token: XLM, amount: UNIT, steps: [step], once: true, until: now() + 3_600n, refund: keys.publicKey(), salt, ...changes };
  return { call, at: addressOf(call, TESTNET) };
}

/** Only the requests a test needs; any other one fails. */
function chainWith(server: Record<string, unknown>, clock: Clock = { now: Date.now, sleep: async () => {} }): StellarChain {
  return new StellarChain({ network: TESTNET, server: server as unknown as rpc.Server, keys, tokens: [XLM, USDC], clock });
}

type Request = Extract<rpc.Api.GetEventsRequest, { startLedger: number }>;
const transfer = (to: string, ledger: number) => ({ ledger, contractId: XLM, topic: [symbol("transfer"), address(keys.publicKey()), address(to), symbol("native")], value: amount(1n) });

describe("payments", () => {
  it("keeps transfers and mints to contracts, and resumes on a whole ledger", async () => {
    const [first, second, third] = [contractId(), contractId(), contractId()];
    const mint = { ledger: 11, contractId: USDC, topic: [symbol("mint"), address(second), symbol("USDC")], value: amount(1n) };
    const events = [transfer(first, 10), transfer(keys.publicKey(), 10), mint, transfer(third, 12)];
    // A full page, cut in ledger 12.
    const page = [...events, ...Array.from({ length: 10_000 - events.length }, () => transfer(third, 12))];
    const read = await chainWith({ _getEvents: async () => ({ events: page, cursor: "0-0", latestLedger: 99_999 }) }).payments(10, 500);
    assert.deepEqual(read, { through: 11, payments: [{ address: first, token: XLM, ledger: 10 }, { address: second, token: USDC, ledger: 11 }] });
  });

  it("reads one ledger entirely, however full", async () => {
    const last = contractId();
    const full = { events: Array.from({ length: 10_000 }, () => transfer(XLM, 10)), cursor: "1", latestLedger: 500 };
    const next = { events: [transfer(last, 10), transfer(contractId(), 11)], cursor: "2", latestLedger: 500 };
    const chain = chainWith({ _getEvents: async (request: { cursor?: string }) => (request.cursor ? next : full) });
    const { payments, through } = await chain.payments(10, 500);
    assert.equal(through, 10);
    assert.deepEqual([payments.length, payments.at(-1)!.address], [10_001, last]);
  });

  it("does not skip ledgers that the server answering does not have yet", async () => {
    const chain = chainWith({ _getEvents: async () => ({ events: [], cursor: "0-0", latestLedger: 98 }) });
    await assert.rejects(chain.payments(90, 100), { code: "NETWORK" });
    await assert.rejects(chain.announced([contractId()], 90, 100), { code: "NETWORK" });
    assert.equal((await chain.payments(90, 98)).through, 98);
  });

  it("asks for fewer ledgers when the server refuses the work", async () => {
    const spans: number[] = [];
    const chain = chainWith({
      _getEvents: async ({ startLedger, endLedger }: Request) => {
        spans.push(endLedger! - startLedger);
        if (endLedger! - startLedger > 100) throw { code: -32001, message: "request exceeded processing limit threshold" };
        return { events: [], cursor: "0-0", latestLedger: 99_999 };
      },
    });
    for (let index = 0; index < 2; index++) await assert.rejects(chain.payments(1, 9_999), { code: "NETWORK" });
    assert.equal((await chain.payments(1, 9_999)).through, 62);
    assert.deepEqual(spans, [1_000, 250, 62]);
  });
});

describe("announcements", () => {
  it("is not fooled by repeated, forged or unreadable ones", async () => {
    const [popular, honest, forged, broken] = [newCall(), newCall(), newCall(), newCall()];
    const opened = (at: string, value: string) => ({ topic: [symbol("opened"), address(at), address(XLM), address(XLM)], value });
    const events = [
      ...Array.from({ length: 250 }, () => opened(popular.at, b64(callToScVal(popular.call)))),
      opened(forged.at, b64(callToScVal(newCall().call))),
      opened(broken.at, "AAAA"),
      opened(honest.at, b64(callToScVal(honest.call))),
    ];
    let requests = 0;
    const chain = chainWith({
      _getEvents: async ({ filters, limit }: Request) => {
        requests++;
        const wanted = filters.flatMap(({ topics }) => topics!.map((topic) => topic[1]));
        return { events: events.filter(({ topic }) => wanted.includes(topic[1]!)).slice(0, limit), cursor: "0-0", latestLedger: 99_999 };
      },
    });
    const found = await chain.announced([popular.at, honest.at, forged.at, broken.at, contractId()], 1, 10_000);
    assert.deepEqual(found.get(honest.at), honest.call);
    assert.deepEqual(found.get(popular.at), popular.call);
    assert.deepEqual([found.get(forged.at), found.get(broken.at), found.size], [null, null, 4]);
    assert.equal(requests, 2);
  });
});

describe("a local clock that is behind", () => {
  it("does not make an announced call unreadable", async () => {
    // One year after the ledgers' time is 367 days after a clock 2 days late.
    const { call, at } = newCall({ until: now() + 367n * 86_400n });
    const event = { topic: [symbol("opened"), address(at), address(XLM), address(XLM)], value: b64(callToScVal(call)) };
    const chain = chainWith({ _getEvents: async () => ({ events: [event], cursor: "0-0", latestLedger: 99_999 }) });
    assert.deepEqual((await chain.announced([at], 1, 10_000)).get(at), call);
  });
});

describe("holdings", () => {
  const instance = (at: string, wasm: Uint8Array, storage: [string, xdr.ScVal][] = []) => ({
    key: new Contract(at).getFootprint().toXdr("base64"),
    xdr: xdr.LedgerEntryData.contractData(
      new xdr.ContractDataEntry({
        ext: xdr.ExtensionPoint.v0(),
        contract: new Address(at).toScAddress(),
        key: xdr.ScVal.scvLedgerKeyContractInstance(),
        durability: xdr.ContractDataDurability.persistent,
        val: xdr.ScVal.scvContractInstance(
          new xdr.ScContractInstance({
            executable: xdr.ContractExecutable.contractExecutableWasm(new xdr.Hash(wasm)),
            storage: storage.map(([name, val]) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(name), val })),
          }),
        ),
      }),
    ).toXdr("base64"),
  });

  it("recognizes other contracts, and only trusts a relay about its own call", async () => {
    const [paid, copy, other, empty] = [newCall(), newCall(), contractId(), newCall()];
    const entries = [
      instance(TESTNET.factory, RELAY, [["code", xdr.ScVal.scvBytes(RELAY)]]),
      instance(paid.at, RELAY, [["call", callToScVal(paid.call)]]),
      instance(copy.at, RELAY, [["call", callToScVal(paid.call)]]),
      instance(other, new Uint8Array(32)),
    ];
    const chain = chainWith({
      _getLedgerEntries: async (...wanted: xdr.LedgerKey[]) => {
        const texts = wanted.map((key) => key.toXdr("base64"));
        assert.equal(new Set(texts).size, texts.length, "the server refuses repeated keys");
        return { entries: entries.filter(({ key }) => texts.includes(key)) };
      },
    });
    const at = [paid.at, copy.at, other, empty.at, paid.at];
    const found = await chain.holdings(at.map((it) => ({ address: it, token: XLM })));
    assert.deepEqual(found.map(({ foreign }) => foreign), [false, false, true, false, false]);
    assert.deepEqual(found.map(({ call }) => call), [paid.call, undefined, undefined, undefined, paid.call]);
  });
});

describe("fees already spent", () => {
  const LATEST = 50_000;
  const TIME = 1_800_000_000_000;
  const at = (ledger: number) => TIME - (LATEST - ledger) * 5_000;
  const calls = [newCall(), newCall(), newCall()];
  const envelope = (func: string, ...args: xdr.ScVal[]) =>
    new TransactionBuilder(new Account(keys.publicKey(), "1"), { fee: "100", networkPassphrase: TESTNET.passphrase })
      .addOperation(new Contract(TESTNET.factory).call(func, ...args))
      .setTimeout(120)
      .build()
      .toEnvelope();
  const run = (index: number) => envelope("run", callToScVal(calls[index]!.call));
  /** Oldest first: a refund, an announcement, a run that failed, then a run. */
  const past = [
    { hash: "a", ledger: LATEST - 17_000, fee: 300_000n, back: 50_000n, envelopeXdr: run(0), status: "SUCCESS", returnValue: xdr.ScVal.scvU32(2) },
    { hash: "b", ledger: LATEST - 9_000, fee: 40_000n, back: 10_000n, envelopeXdr: envelope("announce", callToScVal(calls[0]!.call)), status: "SUCCESS", returnValue: xdr.ScVal.scvVoid() },
    { hash: "c", ledger: LATEST - 8_999, fee: 200_000n, back: 1_000n, envelopeXdr: run(1), status: "FAILED" },
    { hash: "d", ledger: LATEST, fee: 260_000n, back: 30_000n, envelopeXdr: run(2), status: "SUCCESS", returnValue: xdr.ScVal.scvU32(1) },
  ];
  /** A watcher that was just started: all it knows comes from these answers. */
  const restarted = () => {
    const events = past.flatMap(({ hash, ledger, fee, back }) => [fee, -back].map((value) => ({ txHash: hash, ledger, ledgerClosedAt: new Date(at(ledger)).toISOString(), value: amount(value) })));
    return chainWith({
      getHealth: async () => ({ oldestLedger: 1, latestLedger: LATEST, latestLedgerCloseTime: String(TIME / 1_000) }),
      _getEvents: async ({ startLedger, endLedger, filters }: Request) => {
        assert.deepEqual(filters[0]!.topics, [[symbol("fee"), address(keys.publicKey())]]);
        return { events: events.filter(({ ledger }) => ledger >= startLedger && ledger < endLedger!), cursor: "0-0", latestLedger: LATEST };
      },
      getTransaction: async (hash: string) => past.find((transaction) => transaction.hash === hash),
    });
  };
  const runOf = (index: number) => ({ address: calls[index]!.at, target: calls[index]!.call.steps[0]!.to });

  it("counts what each transaction really cost, and what it was for", async () => {
    assert.deepEqual(await restarted().fees(0), [
      { time: at(LATEST - 17_000), fee: 250_000n, run: { ...runOf(0), outcome: "refunded" } },
      { time: at(LATEST - 9_000), fee: 30_000n },
      { time: at(LATEST - 8_999), fee: 199_000n, run: runOf(1) },
      { time: at(LATEST), fee: 230_000n, run: { ...runOf(2), outcome: "ran" } },
    ]);
  });

  it("leaves out what is older than the time asked", async () => {
    assert.deepEqual((await restarted().fees(at(LATEST - 9_000))).map(({ fee }) => fee), [199_000n, 230_000n]);
    assert.deepEqual(await restarted().fees(at(LATEST)), []);
  });
});

describe("sending", () => {
  const result = (feeCharged: bigint) => ({ resultXdr: { feeCharged } });
  /** A server that takes a run, then gives these answers about it. */
  const server = (answers: unknown[], ...sent: unknown[]) => {
    if (sent.length === 0) sent.push({ status: "PENDING" });
    const next = async () => {
      const answer = answers.length > 1 ? answers.shift() : answers[0];
      if (answer instanceof Error) throw answer;
      return answer;
    };
    return {
      getAccount: async (id: string) => new Account(id, "1"),
      simulateTransaction: async () => ({ _parsed: true, latestLedger: 1, events: [], transactionData: new SorobanDataBuilder().setResourceFee(5_000), minResourceFee: "5000", result: { auth: [], retval: xdr.ScVal.scvU32(1) } }),
      sendTransaction: async () => {
        const answer = sent.length > 1 ? sent.shift() : sent[0];
        if (answer instanceof Error) throw answer;
        return answer;
      },
      getTransaction: next,
    };
  };
  const attempt = async (stub: Record<string, unknown>, clock?: Clock) => {
    const { fee, outcome, send } = await chainWith(stub, clock).prepare(newCall().call);
    assert.deepEqual([fee, outcome], [6_000n, "ran"]);
    const { hash, ...receipt } = await send();
    assert.match(hash, /^[0-9a-f]{64}$/);
    return receipt;
  };

  it("reads the outcome and the real fee", async () => {
    const done = { status: "SUCCESS", returnValue: xdr.ScVal.scvU32(2), ...result(5_500n) };
    assert.deepEqual(await attempt(server([done])), { status: "done", fee: 5_500n, outcome: "refunded" });
    assert.deepEqual(await attempt(server([{ status: "FAILED", ...result(5_400n) }])), { status: "failed", fee: 5_400n });
  });

  it("does not say that a call was made when the server does not give its outcome", async () => {
    for (const returnValue of [undefined, xdr.ScVal.scvVoid()]) {
      assert.deepEqual(await attempt(server([{ status: "SUCCESS", returnValue, ...result(5_500n) }])), { status: "done", fee: 5_500n });
    }
  });

  it("waits for the end of a transaction with no news before giving up", async () => {
    const pending = { status: "NOT_FOUND", latestLedgerCloseTime: Number(now()) };
    const later = { ...pending, latestLedgerCloseTime: Number(now()) + 200 };
    const done = { status: "SUCCESS", returnValue: xdr.ScVal.scvU32(1), ...result(5_500n) };
    assert.deepEqual(await attempt(server([pending, pending, done])), { status: "done", fee: 5_500n, outcome: "ran" });
    assert.equal((await attempt(server([pending, pending, later]))).status, "dropped");
  });

  it("gives a transaction its time by the ledgers, whatever the local clock says", async () => {
    const time = 1_800_000_000;
    for (const ahead of [3 * 3_600, -3_600]) {
      const sent: unknown[] = [];
      const clock = { now: () => (time + ahead) * 1_000, sleep: async () => {} };
      const stub = {
        ...server([{ status: "NOT_FOUND", latestLedgerCloseTime: time + 121 }]),
        getHealth: async () => ({ oldestLedger: 1, latestLedger: 100, latestLedgerCloseTime: String(time) }),
        sendTransaction: async ({ fee, timeBounds, sequence, tx }: Transaction) => {
          sent.push({ fee, sequence, resources: tx.ext.type, maxTime: Number(timeBounds!.maxTime) });
          return { status: "PENDING" };
        },
      };
      const chain = chainWith(stub, clock);
      await chain.range();
      const { send } = await chain.prepare(newCall().call);
      assert.equal((await send()).status, "dropped", "it does not wait for the local clock");
      assert.deepEqual(sent, [{ fee: "6000", sequence: "2", resources: "sorobanData", maxTime: time + 120 }]);
    }
  });

  const refusal = (type: string) => ({ status: "ERROR", errorResult: { result: { type } } });

  it("says at once when the network did not take it", async () => {
    const receipt = await attempt(server([new Error("not asked")], refusal("txInsufficientBalance")));
    assert.deepEqual(receipt, { status: "dropped", reason: "the network did not take it: txInsufficientBalance" });
  });

  it("hands it again to a network that is busy, five times at most", async () => {
    const busy = { status: "TRY_AGAIN_LATER" };
    const done = { status: "SUCCESS", returnValue: xdr.ScVal.scvU32(1), ...result(5_500n) };
    assert.equal((await attempt(server([done], busy, busy, { status: "PENDING" }))).status, "done");
    const always = server([done], busy);
    let sends = 0;
    const sendTransaction = () => (sends++, always.sendTransaction());
    assert.deepEqual(await attempt({ ...always, sendTransaction }), { status: "dropped", reason: "the network did not take it: TRY_AGAIN_LATER" });
    assert.equal(sends, 5);
    // Taken before, by an answer that was lost: it is followed like any other.
    assert.equal((await attempt(server([done], { status: "DUPLICATE" }))).status, "done");
  });

  it("does not take a charged transaction for a free one when a server is behind", async () => {
    const behind = { status: "NOT_FOUND", latestLedgerCloseTime: Number(now()) };
    const failed = { status: "FAILED", ...result(5_400n) };
    assert.deepEqual(await attempt(server([behind, failed])), { status: "failed", fee: 5_400n });
    // The first answer was lost: the refusal comes from its own success.
    const lost = server([behind, failed], new Error("timeout"), refusal("txBadSeq"));
    assert.deepEqual(await attempt(lost), { status: "failed", fee: 5_400n });
  });

  it("makes real pauses, even when the watcher is asked to stop", async () => {
    const pending = { status: "NOT_FOUND", latestLedgerCloseTime: Number(now()) };
    const done = { status: "SUCCESS", returnValue: xdr.ScVal.scvU32(1), ...result(5_500n) };
    const start = Date.now();
    const { send } = await new StellarChain({ network: TESTNET, server: server([pending, done]) as unknown as rpc.Server, keys, tokens: [XLM] }).prepare(newCall().call);
    assert.equal((await send()).status, "done");
    assert.ok(Date.now() - start >= 2_900);
  });

  it("does not wait forever for a server that is down", async () => {
    let time = Date.now();
    const clock = { now: () => time, sleep: async () => void (time += 60_000) };
    assert.deepEqual(await attempt(server([new Error("down")]), clock), { status: "unknown" });
  });
});
