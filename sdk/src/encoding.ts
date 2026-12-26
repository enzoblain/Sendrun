import { scValToNative, xdr } from "@stellar/stellar-sdk";
import { MAX_CALL_BYTES, TOO_LARGE, type Arg, type Call, type Sub } from "./call.ts";
import { SendrunError } from "./errors.ts";
import { addressValue, amountValue, readAddress, readSymbol, structure, symbol, vector } from "./values.ts";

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
