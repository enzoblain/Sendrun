import { Address, nativeToScVal, scValToNative, StrKey, xdr } from "@stellar/stellar-sdk";

/** A name as contracts take it, 32 characters at most. */
export const symbol = (name: string): xdr.ScVal => xdr.ScVal.scvSymbol(name);
/**
 * An address as contracts take it.
 *
 * @throws Error if it is not an address
 */
export const addressValue = (address: string): xdr.ScVal => new Address(address).toScVal();
/** An amount as contracts take it, an `i128`. */
export const amountValue = (amount: bigint): xdr.ScVal => nativeToScVal(amount, { type: "i128" });
/** A list as contracts take it. */
export const vector = (items: xdr.ScVal[]): xdr.ScVal => xdr.ScVal.scvVec(items);

/** A structure as contracts encode it: a map sorted by field name. */
export function structure(fields: Record<string, xdr.ScVal>): xdr.ScVal {
  const names = Object.keys(fields).sort();
  return xdr.ScVal.scvMap(names.map((name) => new xdr.ScMapEntry({ key: symbol(name), val: fields[name]! })));
}

/** True for two values that a contract cannot tell apart, compared as they are encoded. */
export const sameValue = (a: xdr.ScVal, b: xdr.ScVal): boolean => a.toXdr("base64") === b.toXdr("base64");

/** A symbol as an event filter takes it, in base64: the name of an event. */
export const symbolTopic = (name: string): string => symbol(name).toXdr("base64");

/**
 * An address as an event filter takes it, in base64.
 *
 * @throws Error if it is not an address
 */
export const addressTopic = (address: string): string => addressValue(address).toXdr("base64");

/** The address in a value, or undefined if the value is something else. */
export function readAddress(value: xdr.ScVal | undefined): string | undefined {
  return value?.type === "scvAddress" ? Address.fromScVal(value).toString() : undefined;
}

/** The text of a symbol, or undefined for any other value. */
export function readSymbol(value: xdr.ScVal | undefined): string | undefined {
  return value?.type === "scvSymbol" ? value.sym.toString() : undefined;
}

/** What a symbol may hold, function names included. */
export const SYMBOL = /^[A-Za-z0-9_]{1,32}$/;

/**
 * Why the network could not read this value, or undefined if it can. XDR can
 * carry values that no contract accepts: an address computed from one could
 * never be used, not even for a refund.
 */
export function invalidValue(value: xdr.ScVal): string | undefined {
  switch (value.type) {
    case "scvError":
    case "scvContractInstance":
    case "scvLedgerKeyContractInstance":
    case "scvLedgerKeyNonce":
    case "scvExecutableTag":
      return `a value of type ${typeName(value)} cannot be an argument`;
    case "scvSymbol":
      return SYMBOL.test(value.sym.toString()) ? undefined : "a symbol holds characters that symbols do not allow";
    case "scvAddress":
      return value.address.type === "scAddressTypeClaimableBalance" || value.address.type === "scAddressTypeLiquidityPool"
        ? "claimable balances and liquidity pools cannot be arguments"
        : undefined;
    case "scvVec":
      if (!value.vec) return "a list is missing";
      for (const item of value.vec) {
        const reason = invalidValue(item);
        if (reason) return reason;
      }
      return undefined;
    case "scvMap": {
      if (!value.map) return "a map is missing";
      let last: xdr.ScVal | undefined;
      for (const { key, val } of value.map) {
        const reason = invalidValue(key) ?? invalidValue(val);
        if (reason) return reason;
        const order = last && compareKeys(last, key);
        if (last && order === undefined) return "the keys of a map are of a kind whose order cannot be checked";
        if (order !== undefined && order >= 0) return "the keys of a map are repeated or not sorted";
        last = key;
      }
      return undefined;
    }
    default:
      return undefined;
  }
}

/**
 * Order of two map keys on the network, which refuses a map out of order.
 * Undefined for keys of different types, or made of several values.
 */
function compareKeys(a: xdr.ScVal, b: xdr.ScVal): number | undefined {
  if (a.type !== b.type) return undefined;
  const compare = <T extends bigint | string>(left: T, right: T) => (left < right ? -1 : left > right ? 1 : 0);
  // The encoding starts with 4 bytes for the type.
  const [left, right] = [a.toXdr("hex").slice(8), b.toXdr("hex").slice(8)];
  switch (a.type) {
    case "scvBool":
    case "scvU32":
    case "scvU64":
    case "scvTimepoint":
    case "scvDuration":
    case "scvU128":
    case "scvU256":
    case "scvAddress":
      return compare(left, right);
    case "scvI32":
    case "scvI64":
    case "scvI128":
    case "scvI256":
      return compare(BigInt(scValToNative(a) as number | bigint), BigInt(scValToNative(b) as number | bigint));
    case "scvBytes":
    case "scvString":
    case "scvSymbol": {
      // Then 4 bytes of length, and padding after the content.
      const content = (encoded: string) => encoded.slice(8, 8 + 2 * Number.parseInt(encoded.slice(0, 8), 16));
      return compare(content(left), content(right));
    }
    default:
      return undefined;
  }
}

/** The same value with its maps in the order the network wants. */
export function sortMaps(value: xdr.ScVal): xdr.ScVal {
  if (value.type === "scvVec") return vector((value.vec ?? []).map(sortMaps));
  if (value.type !== "scvMap") return value;
  const entries = (value.map ?? []).map(({ key, val }) => new xdr.ScMapEntry({ key: sortMaps(key), val: sortMaps(val) }));
  return xdr.ScVal.scvMap(entries.sort((a, b) => compareKeys(a.key, b.key) ?? 0));
}

/** How many levels of lists and maps a value has, itself included. */
export function depthOf(value: xdr.ScVal): number {
  const inner = value.type === "scvVec" ? (value.vec ?? []) : value.type === "scvMap" ? (value.map ?? []).flatMap(({ key, val }) => [key, val]) : [];
  return 1 + inner.reduce((deepest, item) => Math.max(deepest, depthOf(item)), 0);
}

/** The type of a value in the words of the Soroban SDK: `u64`, `String`... */
export function typeName(value: xdr.ScVal): string {
  const names: Partial<Record<xdr.ScVal["type"], string>> = {
    scvBool: "bool",
    scvVoid: "nothing",
    scvBytes: "Bytes",
    scvString: "String",
    scvSymbol: "Symbol",
    scvVec: "Vec",
    scvMap: "Map",
    scvAddress: "Address",
  };
  return names[value.type] ?? value.type.slice(3).toLowerCase();
}

/**
 * Makes text chosen by a stranger safe to display: control, invisible and
 * direction-changing characters are written as `\u{202e}`.
 */
export function visibleText(text: string): string {
  return text.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, (char) => `\\u{${char.codePointAt(0)!.toString(16)}}`);
}

/** A value with its type, for display: `u64 42`. */
export const typedText = (value: xdr.ScVal): string => (value.type === "scvVoid" ? "nothing" : `${typeName(value)} ${valueText(value)}`);

/**
 * A value for display. Text is quoted, and whatever is inside a list or a map
 * comes with its type, so that `42` and `"42"` differ.
 */
export function valueText(value: xdr.ScVal): string {
  switch (value.type) {
    case "scvVoid":
      return "nothing";
    case "scvString":
      return `"${visibleText(value.str.toString()).replaceAll('"', '\\"')}"`;
    case "scvSymbol":
      return visibleText(value.sym.toString());
    case "scvBytes":
      return `0x${hex(value.bytes.value)}`;
    case "scvAddress":
      return Address.fromScVal(value).toString();
    case "scvVec":
      return `[${(value.vec ?? []).map(typedText).join(", ")}]`;
    case "scvMap":
      return `{${(value.map ?? []).map(({ key, val }) => `${typedText(key)}: ${typedText(val)}`).join(", ")}}`;
    default:
      return String(scValToNative(value));
  }
}

/** Whether an account or a contract appears anywhere in a value, muxed or as raw bytes included. */
export function mentions(value: xdr.ScVal, address: string): boolean {
  switch (value.type) {
    case "scvAddress": {
      const found = value.address;
      if (found.type === "scAddressTypeMuxedAccount") {
        return StrKey.encodeEd25519PublicKey(found.muxedAccount.ed25519.value) === address;
      }
      return Address.fromScVal(value).toString() === address;
    }
    case "scvBytes":
      return hex(value.bytes.value).includes(hex(StrKey.isValidContract(address) ? StrKey.decodeContract(address) : StrKey.decodeEd25519PublicKey(address)));
    case "scvString":
      return value.str.toString().includes(address);
    case "scvVec":
      return (value.vec ?? []).some((item) => mentions(item, address));
    case "scvMap":
      return (value.map ?? []).some(({ key, val }) => mentions(key, address) || mentions(val, address));
    default:
      return false;
  }
}

/** Bytes in lowercase hexadecimal, as explorers write the hash of a transaction. */
export function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
