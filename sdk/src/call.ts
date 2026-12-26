import { Address, hash, scValToNative, StrKey, xdr } from "@stellar/stellar-sdk";
import { SendrunError, type Finding, type RefusalCode } from "./errors.ts";
import type { Network } from "./network.ts";
import { addressValue, amountValue, depthOf, invalidValue, readAddress, readSymbol, structure, SYMBOL, symbol, vector } from "./values.ts";

/** One argument of a call. See "The call" in docs/api.md. */
export type Arg =
  /** A fixed value. */
  | { readonly kind: "is"; readonly value: xdr.ScVal }
  /** The paid address, where the target expects the payer. */
  | { readonly kind: "payer" }
  /** Everything received; permanent addresses only. */
  | { readonly kind: "all" }
  /** What the address holds of another token. */
  | { readonly kind: "held"; readonly token: string }
  | { readonly kind: "list"; readonly items: readonly Arg[] };

/** A nested call the target makes in the name of the paid address. */
export interface Sub {
  readonly to: string;
  readonly func: string;
  readonly args: readonly Arg[];
}

/** One call made by the paid address, with the nested calls it authorizes. */
export interface Step extends Sub {
  readonly auth: readonly Sub[];
}

/** Everything an address stands for. Changing any field changes the address. */
export interface Call {
  readonly token: string;
  /** In the token's smallest unit. */
  readonly amount: bigint;
  readonly steps: readonly Step[];
  readonly once: boolean;
  /** Unix time in seconds. */
  readonly until: bigint;
  readonly refund: string;
  /** 32 bytes. */
  readonly salt: Uint8Array;
}

/** The factory's limit on an encoded call, in bytes. */
export const MAX_CALL_BYTES = 4_096;
/** The factory's limit on the wait before the date of a one-time call: 366 days. */
export const MAX_WAIT_SECONDS = 366n * 86_400n;
/** `until` of a permanent address that never ends. */
export const NO_END = 2n ** 64n - 1n;

/** Largest amount a token can move. */
export const MAX_AMOUNT = 2n ** 127n - 1n;
/**
 * Levels of lists and structures in an encoded call. The network reads 100, and
 * storing the call takes a few more than reading it: stay well below.
 */
const MAX_DEPTH = 64;

const argValue = (arg: Arg): xdr.ScVal => {
  switch (arg.kind) {
    case "is":
      return vector([symbol("Is"), vector([arg.value])]);
    case "payer":
      return vector([symbol("Payer")]);
    case "all":
      return vector([symbol("All")]);
    case "held":
      return vector([symbol("Held"), addressValue(arg.token)]);
    case "list":
      return vector([symbol("List"), vector(arg.items.map(argValue))]);
  }
};

const subFields = (sub: Sub) => ({
  to: addressValue(sub.to),
  func: symbol(sub.func),
  args: vector(sub.args.map(argValue)),
});

/** The call as the contract value that the factory's functions take. */
export function callToScVal(call: Call): xdr.ScVal {
  return structure({
    token: addressValue(call.token),
    amount: amountValue(call.amount),
    steps: vector(
      call.steps.map((step) => structure({ ...subFields(step), auth: vector(step.auth.map((sub) => structure(subFields(sub)))) })),
    ),
    once: xdr.ScVal.scvBool(call.once),
    until: xdr.ScVal.scvU64(call.until),
    refund: addressValue(call.refund),
    salt: xdr.ScVal.scvBytes(call.salt),
  });
}

const malformed = (what: string): SendrunError => new SendrunError("MALFORMED", `This is not a Sendrun call: ${what}`);

function fields(value: xdr.ScVal | undefined, what: string): Record<string, xdr.ScVal> {
  if (value?.type !== "scvMap" || !value.map) throw malformed(`${what} is not a structure`);
  return Object.fromEntries(value.map.map(({ key, val }) => [readSymbol(key) ?? "", val]));
}

function list(value: xdr.ScVal | undefined, what: string): xdr.ScVal[] {
  if (value?.type !== "scvVec" || !value.vec) throw malformed(`${what} is not a list`);
  return value.vec;
}

function present<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw malformed(`${what} is missing or of the wrong type`);
  return value;
}

function readArg(value: xdr.ScVal): Arg {
  const [name, content] = list(value, "an argument");
  switch (readSymbol(name)) {
    case "Is":
      return { kind: "is", value: present(list(content, "a fixed value")[0], "a fixed value") };
    case "Payer":
      return { kind: "payer" };
    case "All":
      return { kind: "all" };
    case "Held":
      return { kind: "held", token: present(readAddress(content), "the token of a held balance") };
    case "List":
      return { kind: "list", items: list(content, "a list of arguments").map(readArg) };
    default:
      throw malformed("an argument is of an unknown kind");
  }
}

const readSub = (value: xdr.ScVal, what: string): { sub: Sub; all: Record<string, xdr.ScVal> } => {
  const all = fields(value, what);
  return {
    all,
    sub: {
      to: present(readAddress(all.to), `the contract of ${what}`),
      func: present(readSymbol(all.func), `the function of ${what}`),
      args: list(all.args, `the arguments of ${what}`).map(readArg),
    },
  };
};

/**
 * Reads a call back from its contract value, such as the data of an `opened`
 * event.
 *
 * @throws SendrunError `MALFORMED` if it is not exactly what the factory would
 * encode: any difference would give another address.
 */
export function callFromScVal(value: xdr.ScVal): Call {
  const all = fields(value, "it");
  const { amount, once, until, salt } = all;
  const call: Call = {
    token: present(readAddress(all.token), "the token"),
    amount: present(amount?.type === "scvI128" ? scValToNative(amount) as bigint : undefined, "the amount"),
    steps: list(all.steps, "the list of steps").map((item) => {
      const { sub, all: step } = readSub(item, "a step");
      return { ...sub, auth: list(step.auth, "the authorizations").map((nested) => readSub(nested, "an authorization").sub) };
    }),
    once: present(once?.type === "scvBool" ? once.b : undefined, "the one-time mark"),
    until: present(until?.type === "scvU64" ? until.u64 : undefined, "the date"),
    refund: present(readAddress(all.refund), "the refund address"),
    salt: present(salt?.type === "scvBytes" ? salt.bytes.value : undefined, "the salt"),
  };
  if (callToScVal(call).toXdr("base64") !== value.toXdr("base64")) throw malformed("it holds unknown or misplaced fields");
  return call;
}

/** The call as text for a link or a database: base64url, without padding. */
export function encodeCall(call: Call): string {
  return callToScVal(call).toXdr("base64").replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

/**
 * Reads a call written by `encodeCall`. It comes from a stranger: pass it to
 * `verifyCall` before anyone pays.
 *
 * @throws SendrunError `MALFORMED` or `TOO_LARGE`
 */
export function decodeCall(text: string): Call {
  // Checked first, so that a huge link costs nothing.
  if (text.length > Math.ceil((MAX_CALL_BYTES * 4) / 3)) throw new SendrunError("TOO_LARGE", TOO_LARGE);
  if (!/^[A-Za-z0-9_-]+$/.test(text)) throw malformed("the text holds unexpected characters");
  let value: xdr.ScVal;
  try {
    const base64 = text.replaceAll("-", "+").replaceAll("_", "/");
    value = xdr.ScVal.fromXdr(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="), "base64");
  } catch (cause) {
    throw new SendrunError("MALFORMED", "This is not a Sendrun call: the text is damaged or cut", { cause });
  }
  return callFromScVal(value);
}

/**
 * A payment link carrying the full call, after the `#`: browsers do not send
 * that part to the server of the page.
 */
export function callToLink(page: string | URL, call: Call): string {
  const url = new URL(page);
  url.hash = `call=${encodeCall(call)}`;
  return url.toString();
}

/**
 * Reads the call of a payment link.
 *
 * @throws SendrunError `MALFORMED` or `TOO_LARGE`
 */
export function callFromLink(link: string | URL): Call {
  let url: URL;
  try {
    url = new URL(link);
  } catch (cause) {
    throw new SendrunError("MALFORMED", "This is not a link", { cause });
  }
  const text = new URLSearchParams(url.hash.slice(1)).get("call");
  if (!text) throw malformed("the link carries no call, it may have been cut");
  return decodeCall(text);
}

/**
 * The salt of an order, always the same for the same reference. If the call is
 * lost it can be rebuilt from the order, provided every other field is known
 * too, the date included. Anyone who guesses the reference can compute it: it is
 * not a secret.
 */
export function saltFromReference(reference: string): Uint8Array {
  if (!reference) throw new SendrunError("INVALID_ARGUMENT", "The order reference is empty");
  return hash(`sendrun order\n${reference}`);
}

/** A random salt. Without the saved call, the money of its address is lost. */
export function randomSalt(): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(32));
}

const TOO_LARGE = `The call is over the limit of ${MAX_CALL_BYTES} bytes`;

export const OPEN_AMOUNT: Finding<RefusalCode> = {
  code: "OPEN_AMOUNT",
  message: "A one-time call cannot use everything received as an amount: give it the exact amount",
};

/** Current time, in seconds. */
export const unixTime = (): bigint => BigInt(Math.floor(Date.now() / 1000));

/**
 * The checks the factory makes before it gives an address, and those the
 * network makes before it can read the call. Undefined when all pass.
 */
export function findInvalid(call: Call, now: bigint = unixTime()): Finding<RefusalCode> | undefined {
  const no = (code: RefusalCode, message: string) => ({ code, message });
  if (call.amount <= 0n || call.amount > MAX_AMOUNT) return no("BAD_AMOUNT", "The amount must be greater than zero");
  if (call.steps.length === 0) return no("NO_STEP", "The call does nothing: it has no step");
  if (call.until < 0n || call.until > NO_END) return no("MALFORMED", "The date is not a valid Unix time");
  if (call.salt.length !== 32) return no("MALFORMED", "The salt must be exactly 32 bytes");
  if (!StrKey.isValidContract(call.token)) return no("MALFORMED", "The token is not a contract address");
  if (!StrKey.isValidContract(call.refund) && !StrKey.isValidEd25519PublicKey(call.refund)) {
    return no("MALFORMED", "The refund address must be an account (G...) or a contract (C...)");
  }
  for (const { to, func } of call.steps.flatMap((step) => [step, ...step.auth])) {
    if (!StrKey.isValidContract(to)) return no("MALFORMED", "A step does not call a contract");
    if (!SYMBOL.test(func)) return no("MALFORMED", "A step calls a function whose name is not valid");
  }
  for (const arg of allArgs(call)) {
    if (arg.kind === "is") {
      const reason = invalidValue(arg.value);
      if (reason) return no("BAD_VALUE", `An argument cannot be sent to a contract: ${reason}`);
    } else if (arg.kind === "held" && !StrKey.isValidContract(arg.token)) {
      return no("MALFORMED", "The token of a held balance is not a contract address");
    } else if (call.once && (arg.kind === "all" || (arg.kind === "held" && arg.token === call.token))) {
      return OPEN_AMOUNT;
    }
  }
  if (depthOf(callToScVal(call)) > MAX_DEPTH) return no("BAD_VALUE", "The arguments hold too many lists inside one another for the network to read");
  if (callToScVal(call).toXdr().length > MAX_CALL_BYTES) return no("TOO_LARGE", TOO_LARGE);
  if (call.once && call.until - now > MAX_WAIT_SECONDS) {
    return no("TOO_FAR", "The date of a one-time call must be at most 366 days away, or a failed payment would be stuck");
  }
  return undefined;
}

/** Every argument of a call, those inside lists and authorizations included. */
export function allArgs(call: Call): Arg[] {
  const flat = (args: readonly Arg[]): Arg[] => args.flatMap((arg) => (arg.kind === "list" ? [arg, ...flat(arg.items)] : [arg]));
  return call.steps.flatMap((step) => [step, ...step.auth]).flatMap((sub) => flat(sub.args));
}

/** SHA-256 of the encoded call: the deployment salt of its address. */
export function callHash(call: Call): Uint8Array {
  return hash(callToScVal(call).toXdr());
}

/**
 * The address of a call, computed without the network and equal to the
 * factory's own `address`.
 *
 * It says nothing about what the call does: before a payer sees the address,
 * use `prepareCall` or `verifyCall`, which also ask the factory.
 *
 * @throws SendrunError with the factory's reason if it would give no address
 */
export function deriveAddress(call: Call, network: Pick<Network, "passphrase" | "factory">, now?: bigint): string {
  const invalid = findInvalid(call, now);
  if (invalid) throw new SendrunError(invalid.code, invalid.message);
  return computeAddress(call, network);
}

/** The address of any call, even one that must not be paid: it may hold money. */
export function computeAddress(call: Call, network: Pick<Network, "passphrase" | "factory">): string {
  const preimage = xdr.HashIdPreimage.envelopeTypeContractId(
    new xdr.HashIdPreimageContractId({
      networkId: hash(network.passphrase),
      contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
        new xdr.ContractIdPreimageFromAddress({
          address: new Address(network.factory).toScAddress(),
          salt: callHash(call),
        }),
      ),
    }),
  );
  return StrKey.encodeContract(hash(preimage.toXdr()));
}
