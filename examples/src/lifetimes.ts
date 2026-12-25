/**
 * `npm run lifetimes`: how long the network keeps what the demo and the
 * examples need, and with `-- --extend`, as long as it allows. Anyone can extend
 * any entry, so the key is made for the occasion. See docs/testnet.md.
 */
import { parseArgs } from "node:util";
import { Address, Contract, Operation, SorobanDataBuilder, TransactionBuilder, xdr, type Keypair } from "@stellar/stellar-sdk";
import { callToScVal, decodeCall, SendrunError, TESTNET } from "sendrun";
import { Unusable, txLink } from "./report.ts";
import { readShowcase } from "./showcase.ts";
import { INLET, ORBITPAY, SAMPLE } from "./targets.ts";
import { Testnet } from "./testnet.ts";

/** A ledger closes every 5 seconds or so. */
const LEDGERS_PER_DAY = 17_280;
/** Entries handled by one transaction, well below what the network takes. */
const BATCH = 15;

interface Entry {
  readonly name: string;
  readonly key: xdr.LedgerKey;
  /** Ledgers left before it is archived; negative once it is. */
  readonly left: number;
}

const { values } = parseArgs({ options: { extend: { type: "boolean", default: false } } });
const net = new Testnet(console.log);
/** What each key belongs to, by its encoding. */
const wanted = new Map<string, { name: string; key: xdr.LedgerKey }>();
const missing: string[] = [];

function want(name: string, key: xdr.LedgerKey): void {
  if (key.type === "contractCode" || (key.type === "contractData" && key.contractData.durability.name === "persistent")) {
    const id = key.toXdr("base64");
    if (!wanted.has(id)) wanted.set(id, { name, key });
  }
}

async function contract(name: string, id: string): Promise<void> {
  const code = await net.codeOf(id);
  if (!code) return void missing.push(`${name} (${id})`);
  want(`${name}: contract`, new Contract(id).getFootprint());
  want(`${name}: code`, codeKey(code));
}

const codeKey = (hash: string): xdr.LedgerKey => xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: new xdr.Hash(Buffer.from(hash, "hex")) }));

/** Everything that a call touches, as its simulation lists it. */
async function touched(name: string, target: string, func: string, args: xdr.ScVal[]): Promise<void> {
  const { transactionData } = await net.simulate(target, func, args);
  for (const key of [...transactionData.getReadOnly(), ...transactionData.getReadWrite()]) {
    const own = key.type === "contractData" ? Address.fromScAddress(key.contractData.contract).toString() : undefined;
    const part = key.type === "contractCode" ? "code" : key.type === "contractData" && key.contractData.key.type === "scvLedgerKeyContractInstance" ? "contract" : "data";
    want(`${name}: ${part}${own ? ` of ${own.slice(0, 6)}...` : ""}`, key);
  }
}

async function collect(): Promise<void> {
  await contract("Sendrun factory", TESTNET.factory);
  await contract("Sendrun rehearsal", TESTNET.rehearsal);
  await contract("Sample shop", SAMPLE.contract);
  await contract("Inlet factory", INLET.contract);
  await contract("OrbitPay", ORBITPAY.contract);
  want("Inlet vault: code", codeKey(INLET.vaultCode));
  want("Sendrun relay: code", codeKey(await relayCode()));
  for (const { title, contract: target, reading, call } of readShowcase().examples) {
    try {
      const request = (await net.sendrun.readInterface(target)).toArgs(reading.func, reading.args);
      await touched(title, target, reading.func, request.map((arg) => (arg.kind === "is" ? arg.value : xdr.ScVal.scvVoid())));
      await touched(title, TESTNET.factory, "state", [callToScVal(decodeCall(call))]);
    } catch (error) {
      if (!(error instanceof Unusable || error instanceof SendrunError)) throw error;
      missing.push(`${title}: ${error.message}`);
    }
  }
}

/** Hash of the relay's code, which the factory keeps in its instance. */
async function relayCode(): Promise<string> {
  const { entries } = await net.ask("reading the factory", () => net.server.getLedgerEntries(new Contract(TESTNET.factory).getFootprint()));
  const data = entries[0]?.val;
  const instance = data?.type === "contractData" && data.contractData.val.type === "scvContractInstance" ? data.contractData.val.instance : undefined;
  const code = instance?.storage?.find(({ key }) => key.type === "scvSymbol" && key.sym.toString() === "code")?.val;
  if (code?.type !== "scvBytes") throw new Error(`Sendrun's factory, ${TESTNET.factory}, is not on testnet: it may have been reset, see docs/testnet.md`);
  return Buffer.from(code.bytes.value).toString("hex");
}

/** The longest life that the network gives, less the ledger of the transaction. */
async function longest(): Promise<number> {
  const key = xdr.LedgerKey.configSetting(new xdr.LedgerKeyConfigSetting({ configSettingId: xdr.ConfigSettingId.configSettingStateArchival }));
  const { entries } = await net.ask("reading the network's settings", () => net.server.getLedgerEntries(key));
  const setting = entries[0]?.val;
  if (setting?.type !== "configSetting" || setting.configSetting.type !== "configSettingStateArchival") throw new Error("the server does not give the network's settings");
  return setting.configSetting.stateArchivalSettings.maxEntryTtl - 1;
}

async function measure(): Promise<Entry[]> {
  const all = [...wanted.values()];
  const entries: Entry[] = [];
  for (let index = 0; index < all.length; index += 100) {
    const part = all.slice(index, index + 100);
    const found = await net.ask("reading lifetimes", () => net.server.getLedgerEntries(...part.map(({ key }) => key)));
    const until = new Map(found.entries.map(({ key, liveUntilLedgerSeq }) => [key.toXdr("base64"), liveUntilLedgerSeq]));
    for (const { name, key } of part) {
      const last = until.get(key.toXdr("base64"));
      // An address that nobody triggered has no contract yet.
      if (last !== undefined) entries.push({ name, key, left: last - found.latestLedger });
    }
  }
  return entries.sort((a, b) => a.left - b.left);
}

function show(entries: readonly Entry[]): void {
  for (const { name, left } of entries) {
    const date = new Date(Date.now() + (left / LEDGERS_PER_DAY) * 86_400_000).toISOString().slice(0, 10);
    console.log(`  ${left < 0 ? "ARCHIVED" : `${Math.floor(left / LEDGERS_PER_DAY)} days`.padStart(8)}  ${left < 0 ? "since" : "until"} ${date}  ${name}`);
  }
}

/** One transaction that restores or extends some entries. */
async function renew(keys: Keypair, doing: string, operation: xdr.Operation, data: SorobanDataBuilder): Promise<void> {
  const { hash } = await net.send(keys, doing, async () =>
    net.server.prepareTransaction(
      new TransactionBuilder(await net.server.getAccount(keys.publicKey()), { fee: "100000", networkPassphrase: TESTNET.passphrase })
        .addOperation(operation)
        .setSorobanData(data.build())
        .setTimeout(120)
        .build(),
    ),
  );
  console.log(`  ${doing}: ${txLink(hash)}`);
}

async function extend(entries: readonly Entry[]): Promise<void> {
  const [keys] = (await net.accounts(1)) as [Keypair];
  const most = await longest();
  const batches = (list: readonly Entry[]) => Array.from({ length: Math.ceil(list.length / BATCH) }, (_, index) => list.slice(index * BATCH, (index + 1) * BATCH).map(({ key }) => key));
  for (const batch of batches(entries.filter(({ left }) => left < 0))) {
    await renew(keys, `restoring ${batch.length} archived entries`, Operation.restoreFootprint({}), new SorobanDataBuilder().setReadWrite(batch));
  }
  for (const batch of batches(entries.filter(({ left }) => left < most - LEDGERS_PER_DAY))) {
    await renew(keys, `extending ${batch.length} entries`, Operation.extendFootprintTtl({ extendTo: most }), new SorobanDataBuilder().setReadOnly(batch));
  }
}

try {
  await net.check();
  await collect();
  const before = await measure();
  console.log(`${before.length} entries, the first to expire first:`);
  show(before);
  if (values.extend) {
    console.log("\nExtending as long as the network allows:");
    await extend(before);
    const after = await measure();
    console.log("\nNow:");
    show(after);
  }
  for (const name of missing) console.log(`MISSING: ${name}`);
  if (missing.length > 0) process.exitCode = 1;
} catch (error) {
  console.error(`FAIL: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
