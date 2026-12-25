/**
 * Real testnet answers, recorded once and replayed offline.
 *
 * `npm run test:record` deploys new sample targets, plays the tests against
 * testnet and rewrites `recordings.json`. Any request that was not recorded
 * fails the test: nothing here is invented. Binary values are kept as readable
 * JSON, so that the recordings can be reviewed and scanned like any text.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { after } from "node:test";
import { Asset, type Keypair, Operation, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { Sendrun, TESTNET } from "../src/index.ts";

const FILE = new URL("./recordings.json", import.meta.url);
export const RECORDING = process.env.SENDRUN_RECORD === "1";

interface World {
  /** Unix time of the recording, taken as the current time. */
  now: number;
  /** Makes the orders of each recording new. */
  run: string;
  shop: string;
  till: string;
  /** An asset also named USDC, issued by `admin`. */
  imitation: string;
  /** Another asset of `admin`, of which the shop holds some. */
  points: string;
  /** Merchant, administrator and refund address. */
  admin: string;
  answers: Record<string, unknown>;
}

let keys: Keypair | undefined;

async function create(): Promise<World> {
  const { deployShops, newAccount, pay, send } = await import("../scripts/tools.ts");
  keys = await newAccount();
  const [shop, till] = (await deployShops(keys, 2)) as [string, string];
  const usdc = new Asset("USDC", keys.publicKey());
  await send(keys, Operation.createStellarAssetContract({ asset: usdc }));
  // The shop gives one unit of XLM back in one of the tests.
  await pay(keys, TESTNET.tokens.XLM.address, shop, 10n);
  const points = new Asset("POINTS", keys.publicKey());
  await send(keys, Operation.createStellarAssetContract({ asset: points }));
  await pay(keys, points.contractId(TESTNET.passphrase), shop, 10n);
  const now = Math.floor(Date.now() / 1000);
  const imitation = usdc.contractId(TESTNET.passphrase);
  return { now, run: String(now), shop, till, imitation, points: points.contractId(TESTNET.passphrase), admin: keys.publicKey(), answers: {} };
}

export const world: World = RECORDING ? await create() : (JSON.parse(readFileSync(FILE, "utf8")) as World);
export const now = BigInt(world.now);
export const until = now + 30n * 86_400n;

type Json = Parameters<typeof xdr.ScVal.fromJson>[0];
interface Codec {
  fromXdr(input: string, format: "base64"): { toJson(): Json };
  fromJson(json: Json): { toXdr(format: "base64"): string };
}

/** Which fields of the answers hold XDR, by request. `[]` stands for a list. */
const BINARY: Record<string, Record<string, Codec>> = {
  simulateTransaction: {
    transactionData: xdr.SorobanTransactionData,
    "events[]": xdr.DiagnosticEvent,
    "results[].auth[]": xdr.SorobanAuthorizationEntry,
    "results[].xdr": xdr.ScVal,
    "stateChanges[].key": xdr.LedgerKey,
    "stateChanges[].before": xdr.LedgerEntry,
    "stateChanges[].after": xdr.LedgerEntry,
  },
  getLedgerEntries: { "entries[].key": xdr.LedgerKey, "entries[].xdr": xdr.LedgerEntryData },
};

/** Applies `change` to every binary field of an answer, in a copy. */
function convert(key: string, answer: unknown, change: (codec: Codec, value: never) => unknown): unknown {
  const [method] = JSON.parse(key) as [string];
  const visit = (value: unknown, path: string): unknown => {
    const codec = BINARY[method]?.[path];
    if (codec) return value === null || value === "" ? value : change(codec, value as never);
    if (Array.isArray(value)) return value.map((item) => visit(item, `${path}[]`));
    if (typeof value !== "object" || value === null) return value;
    return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, visit(item, path ? `${path}.${name}` : name)]));
  };
  const { result, ...rest } = answer as { result: unknown };
  return { ...rest, result: visit(result, "") };
}

const toText = (key: string, answer: unknown) => convert(key, answer, (codec, value: string) => codec.fromXdr(value, "base64").toJson());
const toBinary = (key: string, answer: unknown) => convert(key, answer, (codec, value: Json) => codec.fromJson(value).toXdr("base64"));

/** Identifies a request by what it asks, not by its sequence number or time. */
function requestKey(body: { method: string; params?: Record<string, unknown> }): string {
  const { transaction, ...params } = body.params ?? {};
  if (body.method === "getLedgerEntries") {
    return JSON.stringify([body.method, (params.keys as string[]).map((key) => xdr.LedgerKey.fromXdr(key, "base64").toJson())]);
  }
  if (typeof transaction !== "string") return JSON.stringify([body.method, params]);
  const parsed = TransactionBuilder.fromXdr(transaction, TESTNET.passphrase);
  if ("innerTransaction" in parsed) throw new Error("unexpected fee bump");
  const operations = parsed.toEnvelope().value.tx;
  if (!("operations" in operations)) throw new Error("unexpected transaction");
  return JSON.stringify([body.method, params, parsed.source, operations.operations.map((operation) => operation.toJson())]);
}

const realFetch = globalThis.fetch;
let paused = false;

globalThis.fetch = async (input, init) => {
  const body = typeof init?.body === "string" ? init.body : input instanceof Request ? await input.clone().text() : "";
  if (paused) return realFetch(input, init);
  const request = JSON.parse(body) as { id: unknown; method: string };
  const key = requestKey(request);
  if (RECORDING) {
    const response = await realFetch(input, init);
    const { id: _, ...answer } = (await response.clone().json()) as Record<string, unknown>;
    // A busy server is asked again by the SDK: only keep its real answers.
    if (!("error" in answer)) world.answers[key] = toText(key, answer);
    return response;
  }
  const answer = world.answers[key];
  if (!answer) throw new Error(`Not recorded, run "npm run test:record": ${key.slice(0, 300)}`);
  return Response.json({ ...(toBinary(key, answer) as object), id: request.id });
};

/** Does something for real when recording, and nothing when replaying. */
export async function live(action: (tools: typeof import("../scripts/tools.ts"), keys: Keypair) => Promise<unknown>): Promise<void> {
  if (!RECORDING) return;
  paused = true;
  try {
    await action(await import("../scripts/tools.ts"), keys!);
  } finally {
    paused = false;
  }
}

after(() => {
  if (!RECORDING) return;
  const { answers, ...rest } = world;
  // One request per line, to keep the file small and its changes readable.
  const lines = Object.entries(answers).map(([key, answer]) => `${JSON.stringify(key)}: ${JSON.stringify(answer)}`);
  writeFileSync(FILE, `${JSON.stringify(rest).slice(0, -1)}, "answers": {\n${lines.join(",\n")}\n}}\n`);
});

export const sendrun = new Sendrun(TESTNET, { now: () => now });
