/**
 * Deploys the sample contract of the web app, then keeps it and Sendrun's own
 * contracts alive on testnet for as long as the network allows, about six
 * months: without this, an idle contract is archived after a week. Anyone can
 * extend any contract, so the key is made for the occasion.
 *
 * With `--keep <contract>`, deploys nothing and extends that sample instead.
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { Contract, Operation, SorobanDataBuilder, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { TESTNET } from "../src/index.ts";
import { deployShops, newAccount, sendrun, server } from "./tools.ts";

const { values } = parseArgs({ options: { keep: { type: "string" } } });
const keys = await newAccount();
const sample = values.keep ?? (await deployShops(keys, 1))[0]!;
console.log(`Sample contract: ${sample}`);

const code = async (name: string): Promise<xdr.LedgerKey> => {
  const wasm = await readFile(new URL(`../../soroban/target/wasm32v1-none/release/sendrun_${name}.wasm`, import.meta.url));
  return xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: createHash("sha256").update(wasm).digest() }));
};
const entries = [
  ...[TESTNET.factory, TESTNET.rehearsal, sample].map((id) => new Contract(id).getFootprint()),
  ...(await Promise.all(["factory", "relay", "rehearsal", "shop"].map(code))),
];

const found = await server.getLedgerEntries(...entries);
if (found.entries.length !== entries.length) {
  throw new Error("Some contracts are not on testnet as built here: build them on the system they were deployed from, see docs/api.md");
}
const LONGEST = 3_110_399;
const transaction = await server.prepareTransaction(
  new TransactionBuilder(await server.getAccount(keys.publicKey()), { fee: "100000", networkPassphrase: TESTNET.passphrase })
    .addOperation(Operation.extendFootprintTtl({ extendTo: LONGEST }))
    .setSorobanData(new SorobanDataBuilder().setReadOnly(entries).build())
    .setTimeout(120)
    .build(),
);
transaction.sign(keys);
const { hash } = await sendrun.submit(transaction);
console.log(`Extended: https://stellar.expert/explorer/testnet/tx/${hash}`);

const kept = await server.getLedgerEntries(...entries);
const days = Math.min(...kept.entries.map((entry) => entry.liveUntilLedgerSeq! - kept.latestLedger)) / 17_280;
console.log(`The first one is archived in ${Math.floor(days)} days`);
