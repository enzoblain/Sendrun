import { Address, nativeToScVal, scValToNative, StrKey, xdr } from "@stellar/stellar-sdk";

export const symbol = (name: string): xdr.ScVal => xdr.ScVal.scvSymbol(name);
export const addressValue = (address: string): xdr.ScVal => new Address(address).toScVal();
/** An amount as contracts take it, an `i128`. */
export const amountValue = (amount: bigint): xdr.ScVal => nativeToScVal(amount, { type: "i128" });
export const vector = (items: xdr.ScVal[]): xdr.ScVal => xdr.ScVal.scvVec(items);

/** A structure as contracts encode it: a map sorted by field name. */
export function structure(fields: Record<string, xdr.ScVal>): xdr.ScVal {
  const names = Object.keys(fields).sort();
  return xdr.ScVal.scvMap(names.map((name) => new xdr.ScMapEntry({ key: symbol(name), val: fields[name]! })));
}

export const sameValue = (a: xdr.ScVal, b: xdr.ScVal): boolean => a.toXdr("base64") === b.toXdr("base64");

/** The address in a value, or undefined if the value is something else. */
export function readAddress(value: xdr.ScVal | undefined): string | undefined {
  return value?.type === "scvAddress" ? Address.fromScVal(value).toString() : undefined;
}

export function readSymbol(value: xdr.ScVal | undefined): string | undefined {
  return value?.type === "scvSymbol" ? value.sym.toString() : undefined;
}

const SYMBOL = /^[A-Za-z0-9_]{1,32}$/;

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
      const seen = new Set<string>();
      let last = "";
      for (const { key, val } of value.map) {
        const reason = invalidValue(key) ?? invalidValue(val);
        if (reason) return reason;
        const encoded = key.toXdr("base64");
        const name = readSymbol(key);
        if (seen.has(encoded) || (name !== undefined && name <= last)) return "the keys of a map are repeated or not sorted";
        seen.add(encoded);
        if (name !== undefined) last = name;
      }
      return undefined;
    }
    default:
      return undefined;
  }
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

/** A value for display. Text is quoted, so that `42` and `"42"` differ. */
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
      return `[${(value.vec ?? []).map(valueText).join(", ")}]`;
    case "scvMap":
      return `{${(value.map ?? []).map(({ key, val }) => `${valueText(key)}: ${valueText(val)}`).join(", ")}}`;
    default:
      return String(scValToNative(value));
  }
}

/** Whether an address appears anywhere in a value, muxed or as raw bytes included. */
export function mentions(value: xdr.ScVal, account: string): boolean {
  switch (value.type) {
    case "scvAddress": {
      const address = value.address;
      if (address.type === "scAddressTypeMuxedAccount") {
        return StrKey.encodeEd25519PublicKey(address.muxedAccount.ed25519.value) === account;
      }
      return Address.fromScVal(value).toString() === account;
    }
    case "scvBytes":
      return hex(value.bytes.value).includes(hex(StrKey.decodeEd25519PublicKey(account)));
    case "scvString":
      return value.str.toString().includes(account);
    case "scvVec":
      return (value.vec ?? []).some((item) => mentions(item, account));
    case "scvMap":
      return (value.map ?? []).some(({ key, val }) => mentions(key, account) || mentions(val, account));
    default:
      return false;
  }
}

export function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
