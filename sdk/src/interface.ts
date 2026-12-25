import { type contract, xdr } from "@stellar/stellar-sdk";
import type { Arg } from "./call.ts";
import { SendrunError } from "./errors.ts";
import { addressValue, amountValue, readSymbol, sortMaps, typedText } from "./values.ts";

type Type = xdr.ScSpecTypeDef;

/** Marks where the target expects the payer. */
export const PAYER = Symbol("payer");
/** Marks an amount that is everything received; permanent addresses only. */
export const ALL = Symbol("all");

export interface FunctionInput {
  readonly name: string;
  /** Declared type, in the words of the Soroban SDK: `u64`, `Option<Address>`... */
  readonly type: string;
}

export interface ContractFunction {
  readonly name: string;
  readonly doc: string;
  readonly inputs: readonly FunctionInput[];
}

/** What a contract declares about itself: the functions it can be called with. */
export class ContractInterface {
  readonly functions: readonly ContractFunction[];
  readonly #spec: contract.Spec;

  constructor(spec: contract.Spec) {
    this.#spec = spec;
    this.functions = spec
      .funcs()
      .filter((func) => !func.name.toString().startsWith("__"))
      .map((func) => ({
        name: func.name.toString(),
        doc: func.doc.toString(),
        inputs: func.inputs.map((input) => ({ name: input.name.toString(), type: declaredType(input.type) })),
      }));
  }

  /** Inputs of a function, or undefined if the contract does not have it. */
  inputs(func: string): readonly xdr.ScSpecFunctionInputV0[] | undefined {
    if (!this.functions.some(({ name }) => name === func)) return undefined;
    return this.#spec.getFunc(func).inputs;
  }

  /**
   * Turns named values into the arguments of a function, converted to its
   * declared types.
   *
   * Values are those of the Stellar SDK (`bigint`, `string`, `Uint8Array`,
   * objects...), an `xdr.ScVal` used as it is, or the marks `PAYER` and `ALL`.
   *
   * @throws SendrunError `NO_FUNCTION`, `INVALID_ARGUMENT`, or `INEXPRESSIBLE`
   * for a mark inside a structure
   */
  toArgs(func: string, values: Readonly<Record<string, unknown>>): Arg[] {
    const inputs = this.inputs(func);
    if (!inputs) throw new SendrunError("NO_FUNCTION", `The contract has no function named "${func}"`);
    const names = inputs.map((input) => input.name.toString());
    const unknown = Object.keys(values).find((name) => !names.includes(name));
    if (unknown !== undefined) {
      throw new SendrunError("INVALID_ARGUMENT", `"${func}" has no argument named "${unknown}"; it takes ${names.join(", ") || "none"}`);
    }
    return inputs.map((input, index) => this.#toArg(values[names[index]!], input.type, names[index]!));
  }

  #toArg(value: unknown, type: Type, name: string): Arg {
    if (value === PAYER || value === ALL) {
      const wanted = type.type === "scSpecTypeOption" ? type.option.valueType : type;
      const fits = value === PAYER ? ["scSpecTypeAddress", "scSpecTypeMuxedAddress"] : ["scSpecTypeI128"];
      if (!fits.includes(wanted.type) && wanted.type !== "scSpecTypeVal") {
        throw invalid(name, `it takes ${declaredType(type)}, not ${value === PAYER ? "the payer" : "the amount received"}`);
      }
      return { kind: value === PAYER ? "payer" : "all" };
    }
    if (Array.isArray(value) && (type.type === "scSpecTypeVec" || type.type === "scSpecTypeTuple") && value.some(holdsMark)) {
      const types = type.type === "scSpecTypeVec" ? value.map(() => type.vec.elementType) : type.tuple.valueTypes;
      if (types.length !== value.length) throw invalid(name, `it takes ${types.length} elements`);
      return { kind: "list", items: value.map((item, index) => this.#toArg(item, types[index]!, `${name}[${index}]`)) };
    }
    if (holdsMark(value)) {
      throw new SendrunError("INEXPRESSIBLE", `"${name}" holds the payer or the amount inside a structure, which an address cannot fill in`);
    }
    if (xdr.ScVal.is(value)) return { kind: "is", value };
    this.#checkNative(value, type, name);
    try {
      return { kind: "is", value: sortMaps(this.#spec.nativeToScVal(value, type)) };
    } catch (cause) {
      throw new SendrunError("INVALID_ARGUMENT", `"${name}" cannot be read as ${declaredType(type)}`, { cause });
    }
  }

  /** Refuses what the conversion would silently turn into another value: "" is 0 for `BigInt`. */
  #checkNative(value: unknown, type: Type, name: string): void {
    const items = (values: unknown[], types: readonly Type[]) =>
      values.forEach((item, index) => this.#checkNative(item, types[index]!, `${name}[${index}]`));
    if (type.type === "scSpecTypeOption") {
      if (value !== undefined && value !== null) this.#checkNative(value, type.option.valueType, name);
      return;
    }
    if (type.type === "scSpecTypeVal" || type.type === "scSpecTypeVoid") return;
    if (value === undefined || value === null) throw invalid(name, "it is missing");
    if (/^scSpecType([UI]\d+|Timepoint|Duration)$/.test(type.type)) {
      const whole =
        typeof value === "bigint" ||
        (typeof value === "number" && Number.isSafeInteger(value)) ||
        (typeof value === "string" && /^-?\d+$/.test(value));
      if (!whole) throw invalid(name, "it must be a whole number");
    } else if (type.type === "scSpecTypeBytes" || type.type === "scSpecTypeBytesN") {
      if (!(value instanceof Uint8Array)) throw invalid(name, "it must be bytes (Uint8Array)");
    } else if (type.type === "scSpecTypeBool") {
      if (typeof value !== "boolean") throw invalid(name, "it must be true or false");
    } else if (type.type === "scSpecTypeVec" && Array.isArray(value)) {
      items(value, value.map(() => type.vec.elementType));
    } else if (type.type === "scSpecTypeTuple" && Array.isArray(value)) {
      if (value.length !== type.tuple.valueTypes.length) throw invalid(name, `it takes ${type.tuple.valueTypes.length} elements`);
      items(value, type.tuple.valueTypes);
    } else if (type.type === "scSpecTypeMap" && (value instanceof Map || Array.isArray(value))) {
      for (const entry of value as Iterable<unknown>) {
        if (!Array.isArray(entry) || entry.length !== 2) throw invalid(name, "a map takes pairs of a key and a value");
        this.#checkNative(entry[0], type.map.keyType, `${name} (key)`);
        this.#checkNative(entry[1], type.map.valueType, `${name}[${String(entry[0])}]`);
      }
    } else if (type.type === "scSpecTypeUdt" && typeof value === "object") {
      const entry = this.#entry(type);
      if (entry?.type === "scSpecEntryUdtUnionV0") {
        const { tag, values } = value as { tag?: unknown; values?: unknown };
        const variant = entry.udtUnionV0.cases.find((item) => item.value.name.toString() === tag);
        const types = variant?.type === "scSpecUdtUnionCaseTupleV0" ? variant.tupleCase.type : [];
        if (Array.isArray(values)) {
          if (values.length !== types.length) throw invalid(name, `"${String(tag)}" takes ${types.length} values`);
          items(values, types);
        }
        return;
      }
      if (entry?.type !== "scSpecEntryUdtStructV0") return;
      for (const field of entry.udtStructV0.fields) {
        const key = field.name.toString();
        this.#checkNative((value as Record<string, unknown>)[key], field.type, `${name}.${key}`);
      }
    }
  }

  #entry(type: Type): xdr.ScSpecEntry | undefined {
    if (type.type !== "scSpecTypeUdt") return undefined;
    try {
      return this.#spec.findEntry(type.udt.name.toString());
    } catch {
      return undefined;
    }
  }

  /**
   * Compares the arguments of a call with the declared types. `42` and `"42"`
   * look the same on a page but give two addresses, and the wrong one never
   * runs.
   *
   * @returns one sentence per difference
   */
  mismatches(func: string, args: readonly Arg[]): string[] {
    const inputs = this.inputs(func);
    if (!inputs) return [`The contract has no function named "${func}"`];
    const found: string[] = [];
    if (inputs.length !== args.length) {
      found.push(`"${func}" takes ${inputs.length} argument(s), the call gives ${args.length}`);
    }
    inputs.slice(0, args.length).forEach((input, index) => {
      const problem = this.#argMismatch(args[index]!, input.type);
      if (problem) found.push(`Argument "${input.name.toString()}" of "${func}" should be ${declaredType(input.type)}, but is ${problem}`);
    });
    return found;
  }

  #argMismatch(arg: Arg, type: Type): string | undefined {
    if (type.type === "scSpecTypeOption" && !(arg.kind === "is" && arg.value.type === "scvVoid")) {
      return this.#argMismatch(arg, type.option.valueType);
    }
    if (type.type === "scSpecTypeVal") return undefined;
    switch (arg.kind) {
      case "is":
        return this.#fits(arg.value, type) ? undefined : typedText(arg.value);
      case "payer":
        return type.type === "scSpecTypeAddress" || type.type === "scSpecTypeMuxedAddress" ? undefined : "the paid address";
      case "all":
      case "held":
        return type.type === "scSpecTypeI128" ? undefined : "an amount (i128)";
      case "list": {
        const types =
          type.type === "scSpecTypeVec" ? arg.items.map(() => type.vec.elementType) : type.type === "scSpecTypeTuple" ? type.tuple.valueTypes : [];
        if (types.length !== arg.items.length) return `a list of ${arg.items.length} element(s)`;
        const wrong = arg.items.map((item, index) => this.#argMismatch(item, types[index]!)).find(Boolean);
        return wrong && `a list holding ${wrong}`;
      }
    }
  }

  #fits(value: xdr.ScVal, type: Type): boolean {
    switch (type.type) {
      case "scSpecTypeVal":
        return true;
      case "scSpecTypeOption":
        return value.type === "scvVoid" || this.#fits(value, type.option.valueType);
      case "scSpecTypeResult":
        return this.#fits(value, type.result.okType);
      case "scSpecTypeAddress":
        return value.type === "scvAddress" && ["scAddressTypeAccount", "scAddressTypeContract"].includes(value.address.type);
      case "scSpecTypeMuxedAddress":
        return value.type === "scvAddress";
      case "scSpecTypeBytesN":
        return value.type === "scvBytes" && value.bytes.value.length === type.bytesN.n;
      case "scSpecTypeVec":
        return value.type === "scvVec" && (value.vec ?? []).every((item) => this.#fits(item, type.vec.elementType));
      case "scSpecTypeTuple": {
        const types = type.tuple.valueTypes;
        return value.type === "scvVec" && value.vec?.length === types.length && value.vec.every((item, index) => this.#fits(item, types[index]!));
      }
      case "scSpecTypeMap":
        return (
          value.type === "scvMap" &&
          (value.map ?? []).every(({ key, val }) => this.#fits(key, type.map.keyType) && this.#fits(val, type.map.valueType))
        );
      case "scSpecTypeUdt":
        return this.#fitsEntry(value, this.#entry(type));
      default:
        // The remaining types have the same name on both sides.
        return value.type.slice("scv".length) === type.type.slice("scSpecType".length);
    }
  }

  #fitsEntry(value: xdr.ScVal, entry: xdr.ScSpecEntry | undefined): boolean {
    switch (entry?.type) {
      case "scSpecEntryUdtStructV0": {
        const fields = entry.udtStructV0.fields;
        const tuple = fields.every((field, index) => field.name.toString() === String(index));
        if (tuple) {
          return value.type === "scvVec" && value.vec?.length === fields.length && value.vec.every((item, index) => this.#fits(item, fields[index]!.type));
        }
        if (value.type !== "scvMap" || value.map?.length !== fields.length) return false;
        return fields.every((field) => {
          const found = value.map!.find(({ key }) => readSymbol(key) === field.name.toString());
          return found !== undefined && this.#fits(found.val, field.type);
        });
      }
      case "scSpecEntryUdtUnionV0": {
        if (value.type !== "scvVec" || !value.vec) return false;
        const [name, ...values] = value.vec;
        return entry.udtUnionV0.cases.some((variant) => {
          const types = variant.type === "scSpecUdtUnionCaseTupleV0" ? variant.tupleCase.type : [];
          return variant.value.name.toString() === readSymbol(name) && types.length === values.length && values.every((item, index) => this.#fits(item, types[index]!));
        });
      }
      case "scSpecEntryUdtEnumV0":
        return value.type === "scvU32" && entry.udtEnumV0.cases.some((item) => item.value === value.u32);
      default:
        return false;
    }
  }
}

const invalid = (name: string, reason: string): SendrunError =>
  new SendrunError("INVALID_ARGUMENT", `Argument "${name}" is not valid: ${reason}`);

function holdsMark(value: unknown): boolean {
  if (value === PAYER || value === ALL) return true;
  if (typeof value !== "object" || value === null || value instanceof Uint8Array || xdr.ScVal.is(value)) return false;
  const inner = value instanceof Map ? [...value.keys(), ...value.values()] : Object.values(value);
  return inner.some(holdsMark);
}

/** A declared type as its author wrote it. */
function declaredType(type: Type): string {
  switch (type.type) {
    case "scSpecTypeOption":
      return `Option<${declaredType(type.option.valueType)}>`;
    case "scSpecTypeResult":
      return `Result<${declaredType(type.result.okType)}, ${declaredType(type.result.errorType)}>`;
    case "scSpecTypeVec":
      return `Vec<${declaredType(type.vec.elementType)}>`;
    case "scSpecTypeMap":
      return `Map<${declaredType(type.map.keyType)}, ${declaredType(type.map.valueType)}>`;
    case "scSpecTypeTuple":
      return `(${type.tuple.valueTypes.map(declaredType).join(", ")})`;
    case "scSpecTypeBytesN":
      return `BytesN<${type.bytesN.n}>`;
    case "scSpecTypeUdt":
      return type.udt.name.toString();
    default: {
      const name = type.type.slice("scSpecType".length);
      return /^([UI]\d+|Bool)$/.test(name) ? name.toLowerCase() : name;
    }
  }
}

/** Fills the placeholders in, as the relay does when it makes the call. */
export function fillArgs(args: readonly Arg[], payer: string, received: bigint): xdr.ScVal[] {
  return args.map((arg) => {
    switch (arg.kind) {
      case "is":
        return arg.value;
      case "payer":
        return addressValue(payer);
      case "all":
        return amountValue(received);
      case "held":
        throw new Error("held balances are only known once the address exists");
      case "list":
        return xdr.ScVal.scvVec(fillArgs(arg.items, payer, received));
    }
  });
}
