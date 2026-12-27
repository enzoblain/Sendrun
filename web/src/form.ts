import { StrKey } from "@stellar/stellar-sdk";
import { MAX_WAIT_SECONDS, PAYER, type FunctionInput } from "sendrun";

/** Where the value of an argument comes from. */
export type Source = "payer" | "token" | "amount" | "value" | "none";

/** How one argument of a contract function is asked for. */
export interface ArgField {
  readonly name: string;
  /** As declared by the contract. */
  readonly type: string;
  readonly sources: readonly Source[];
  /** Empty when the name does not tell: the visitor has to choose. */
  readonly source: Source | "";
}

/** What a field holds, or what is wrong with it, in words for the visitor. */
export type Read<T> = { readonly value: T } | { readonly error: string };

/** What is wrong in what was read, if anything. */
export const errorOf = (read: Read<unknown>): string | undefined => ("error" in read ? read.error : undefined);

const PAYER_NAMES = /^(from|payer|buyer|sender|customer|client)$/;
const TOKEN_NAMES = /^(token|asset|currency|payment_token|token_address)$/;

const inner = (type: string): string => /^Option<(.*)>$/.exec(type)?.[1] ?? type;

/**
 * Guesses only what a name leaves no doubt about. A wrong guess would send
 * money to the wrong place without a word, so everything else is asked.
 */
export function argField({ name, type }: FunctionInput): ArgField {
  const optional = type !== inner(type);
  const none: Source[] = optional ? ["none"] : [];
  switch (inner(type)) {
    case "Address":
    case "MuxedAddress": {
      const source = PAYER_NAMES.test(name) ? "payer" : TOKEN_NAMES.test(name) ? "token" : "";
      return { name, type, sources: ["payer", "token", "value", ...none], source };
    }
    case "i128":
      return { name, type, sources: ["amount", "value", ...none], source: name === "amount" ? "amount" : "" };
    default:
      return { name, type, sources: ["value", ...none], source: optional ? "" : "value" };
  }
}

/** What to write in the field of a type, or undefined when it is obvious. */
export function typeHint(type: string): string | undefined {
  const base = inner(type);
  if (base === "Address") return "An account (G…) or a contract (C…)";
  if (base === "MuxedAddress") return "An account (G…) or a contract (C…), or one of them with a number (M… or W…)";
  if (base === "i128") return "In the smallest unit: 1 XLM is 10000000";
  if (/^[iu]\d+$/.test(base)) return "A whole number";
  if (base === "Timepoint") return "A Unix time in seconds";
  if (base === "Duration") return "A number of seconds";
  if (base.startsWith("Bytes")) return "Hexadecimal, such as 0a1b2c";
  if (["String", "Symbol", "bool"].includes(base)) return undefined;
  return `JSON for ${base}, with large numbers in quotes`;
}

/** An account or a contract, without a number: what can receive a refund. */
export const isAddress = (text: string): boolean => StrKey.isValidEd25519PublicKey(text) || StrKey.isValidContract(text);
/** An account or a contract with a number, such as an invoice of OrbitPay. */
const isNumbered = (text: string): boolean => StrKey.isValidMed25519PublicKey(text) || StrKey.isValidMuxedContract(text);

/** Reads an address that can receive a refund. */
export function readAddress(typed: string): Read<string> {
  const text = typed.trim();
  return isAddress(text) ? { value: text } : { error: "Write a full address of 56 characters, starting with G or C" };
}

/** Reads what was typed for an argument. The SDK checks it again against the contract. */
export function readValue(type: string, typed: string): Read<unknown> {
  const base = inner(type);
  if (base === "String") return typed === "" ? { error: "Write the text the contract expects" } : { value: typed };
  const text = typed.trim();
  if (text === "") return { error: "Fill in this argument" };
  if (base === "Symbol") return /^\w{1,32}$/.test(text) ? { value: text } : { error: "Write up to 32 letters, digits or underscores" };
  if (base === "bool") return { value: text === "true" };
  if (/^([iu]\d+|Timepoint|Duration)$/.test(base)) {
    return /^-?\d+$/.test(text) ? { value: BigInt(text) } : { error: "Write a whole number, such as 42" };
  }
  if (base === "Address") return readAddress(text);
  if (base === "MuxedAddress") return isAddress(text) || isNumbered(text) ? { value: text } : { error: "Write a full address, starting with G, C, M or W" };
  if (base.startsWith("Bytes")) {
    const hex = text.replace(/^0x/i, "");
    const length = Number(/^BytesN<(\d+)>$/.exec(base)?.[1] ?? hex.length / 2);
    if (!/^([0-9a-f]{2})+$/i.test(hex)) return { error: "Write pairs of hexadecimal digits, such as 0a1b2c" };
    if (hex.length !== length * 2) return { error: `Write exactly ${length} bytes, which is ${length * 2} hexadecimal digits` };
    return { value: Uint8Array.from(hex.match(/../g)!, (pair) => Number.parseInt(pair, 16)) };
  }
  try {
    return { value: JSON.parse(text) as unknown };
  } catch {
    return { error: 'Write valid JSON, such as ["1", "2"] or {"id": "1"}' };
  }
}

/** What the payment is made of, for the arguments that repeat it. */
export interface Order {
  readonly token: string;
  readonly amount: bigint;
}

/** The value of an argument from its source and what was typed. */
export function readArg(field: ArgField, source: string, typed: string, order: Order): Read<unknown> {
  switch (source) {
    case "payer":
      return { value: PAYER };
    case "token":
      return { value: order.token };
    case "amount":
      return { value: order.amount };
    case "none":
      return { value: undefined };
    case "value":
      return readValue(field.type, typed);
    default:
      return { error: "Choose where this value comes from" };
  }
}

/** Seconds from now, as proposed in the form. */
export const PERIODS = [
  ["600", "10 minutes from now"],
  ["86400", "1 day from now"],
  ["604800", "7 days from now"],
  ["2592000", "30 days from now"],
  ["custom", "Choose a date and time"],
] as const;

/** Reads the last moment to pay. `typed` is a local date and time. */
export function readUntil(period: string, typed: string, now: bigint): Read<bigint> {
  if (period !== "custom") return { value: now + BigInt(period) };
  const time = new Date(typed).getTime();
  if (Number.isNaN(time)) return { error: "Choose a date and a time" };
  const until = BigInt(Math.floor(time / 1_000));
  if (until <= now) return { error: "Choose a moment in the future" };
  if (until - now > MAX_WAIT_SECONDS) return { error: "Choose a date at most 366 days away: until then, a failed payment would wait" };
  return { value: until };
}
