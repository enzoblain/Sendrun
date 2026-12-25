/**
 * How recorded answers are written: their binary values become readable JSON,
 * and a request is known by what it asks. Shared with the browser tests of
 * `web/`.
 */
import { TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { TESTNET } from "../src/index.ts";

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
  getTransaction: {
    envelopeXdr: xdr.TransactionEnvelope,
    resultXdr: xdr.TransactionResult,
    resultMetaXdr: xdr.TransactionMeta,
    "diagnosticEventsXdr[]": xdr.DiagnosticEvent,
    "events.transactionEventsXdr[]": xdr.TransactionEvent,
    "events.contractEventsXdr[][]": xdr.ContractEvent,
  },
  getEvents: { "events[].topic[]": xdr.ScVal, "events[].value": xdr.ScVal },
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

export const toText = (key: string, answer: unknown) => convert(key, answer, (codec, value: string) => codec.fromXdr(value, "base64").toJson());
export const toBinary = (key: string, answer: unknown) => convert(key, answer, (codec, value: Json) => codec.fromJson(value).toXdr("base64"));

/** Identifies a request by what it asks, not by its sequence number or time. */
export function requestKey(body: { method: string; params?: Record<string, unknown> }): string {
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

/** Hash of an encoded transaction, as the network names it. */
export const hashOf = (transaction: string): string =>
  Array.from(TransactionBuilder.fromXdr(transaction, TESTNET.passphrase).hash(), (byte) => byte.toString(16).padStart(2, "0")).join("");
