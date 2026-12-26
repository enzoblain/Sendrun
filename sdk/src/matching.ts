import type { contract, xdr } from "@stellar/stellar-sdk";
import type { Arg } from "./call.ts";
import { readSymbol, typedText } from "./values.ts";

type Type = xdr.ScSpecTypeDef;

/** What an argument is, when it is not of the declared type. */
export function argMismatch(spec: contract.Spec, arg: Arg, type: Type): string | undefined {
  if (type.type === "scSpecTypeOption" && !(arg.kind === "is" && arg.value.type === "scvVoid")) {
    return argMismatch(spec, arg, type.option.valueType);
  }
  if (type.type === "scSpecTypeVal") return undefined;
  switch (arg.kind) {
    case "is":
      return fits(spec, arg.value, type) ? undefined : typedText(arg.value);
    case "payer":
      return type.type === "scSpecTypeAddress" || type.type === "scSpecTypeMuxedAddress" ? undefined : "the paid address";
    case "all":
    case "held":
      return type.type === "scSpecTypeI128" ? undefined : "an amount (i128)";
    case "list": {
      const types =
        type.type === "scSpecTypeVec" ? arg.items.map(() => type.vec.elementType) : type.type === "scSpecTypeTuple" ? type.tuple.valueTypes : [];
      if (types.length !== arg.items.length) return `a list of ${arg.items.length} element(s)`;
      const wrong = arg.items.map((item, index) => argMismatch(spec, item, types[index]!)).find(Boolean);
      return wrong && `a list holding ${wrong}`;
    }
  }
}

function fits(spec: contract.Spec, value: xdr.ScVal, type: Type): boolean {
  switch (type.type) {
    case "scSpecTypeVal":
      return true;
    case "scSpecTypeOption":
      return value.type === "scvVoid" || fits(spec, value, type.option.valueType);
    case "scSpecTypeResult":
      return fits(spec, value, type.result.okType);
    case "scSpecTypeAddress":
      return value.type === "scvAddress" && ["scAddressTypeAccount", "scAddressTypeContract"].includes(value.address.type);
    case "scSpecTypeMuxedAddress":
      return value.type === "scvAddress";
    case "scSpecTypeBytesN":
      return value.type === "scvBytes" && value.bytes.value.length === type.bytesN.n;
    case "scSpecTypeVec":
      return value.type === "scvVec" && (value.vec ?? []).every((item) => fits(spec, item, type.vec.elementType));
    case "scSpecTypeTuple": {
      const types = type.tuple.valueTypes;
      return value.type === "scvVec" && value.vec?.length === types.length && value.vec.every((item, index) => fits(spec, item, types[index]!));
    }
    case "scSpecTypeMap":
      return (
        value.type === "scvMap" &&
        (value.map ?? []).every(({ key, val }) => fits(spec, key, type.map.keyType) && fits(spec, val, type.map.valueType))
      );
    case "scSpecTypeUdt":
      return fitsEntry(spec, value, entryOf(spec, type));
    default:
      // The remaining types have the same name on both sides.
      return value.type.slice("scv".length) === type.type.slice("scSpecType".length);
  }
}

function fitsEntry(spec: contract.Spec, value: xdr.ScVal, entry: xdr.ScSpecEntry | undefined): boolean {
  switch (entry?.type) {
    case "scSpecEntryUdtStructV0": {
      const fields = entry.udtStructV0.fields;
      const tuple = fields.every((field, index) => field.name.toString() === String(index));
      if (tuple) {
        return value.type === "scvVec" && value.vec?.length === fields.length && value.vec.every((item, index) => fits(spec, item, fields[index]!.type));
      }
      if (value.type !== "scvMap" || value.map?.length !== fields.length) return false;
      return fields.every((field) => {
        const found = value.map!.find(({ key }) => readSymbol(key) === field.name.toString());
        return found !== undefined && fits(spec, found.val, field.type);
      });
    }
    case "scSpecEntryUdtUnionV0": {
      if (value.type !== "scvVec" || !value.vec) return false;
      const [name, ...values] = value.vec;
      return entry.udtUnionV0.cases.some((variant) => {
        const types = variant.type === "scSpecUdtUnionCaseTupleV0" ? variant.tupleCase.type : [];
        return variant.value.name.toString() === readSymbol(name) && types.length === values.length && values.every((item, index) => fits(spec, item, types[index]!));
      });
    }
    case "scSpecEntryUdtEnumV0":
      return value.type === "scvU32" && entry.udtEnumV0.cases.some((item) => item.value === value.u32);
    default:
      return false;
  }
}

/** The declaration of a type that the contract names. */
export function entryOf(spec: contract.Spec, type: Type): xdr.ScSpecEntry | undefined {
  if (type.type !== "scSpecTypeUdt") return undefined;
  try {
    return spec.findEntry(type.udt.name.toString());
  } catch {
    return undefined;
  }
}
