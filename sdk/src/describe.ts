import type { Arg, Call, Sub } from "./call.ts";
import type { ContractInterface } from "./interface.ts";
import { typedText, typeName, valueText } from "./values.ts";

/** An argument for display. Always show `type`: `42` and `"42"` differ. */
export interface DescribedArg {
  /** Name declared by the contract, if its interface was given. */
  readonly name?: string;
  readonly type: string;
  /** Safe to display: invisible characters are written out. */
  readonly value: string;
}

export interface DescribedSub {
  readonly to: string;
  readonly func: string;
  readonly args: readonly DescribedArg[];
}

export interface DescribedStep extends DescribedSub {
  /** What the target may do in the name of the paid address. */
  readonly auth: readonly DescribedSub[];
}

/**
 * What a call does, step by step, ready to be shown to a payer.
 *
 * @param interfaces the interfaces of the contracts called, by address, to name
 * the arguments
 */
export function describeSteps(call: Call, interfaces: ReadonlyMap<string, ContractInterface> = new Map()): DescribedStep[] {
  const describe = (sub: Sub): DescribedSub => {
    const inputs = interfaces.get(sub.to)?.inputs(sub.func);
    return {
      to: sub.to,
      func: sub.func,
      args: sub.args.map((arg, index) => {
        const name = inputs?.[index]?.name.toString();
        return { ...(name !== undefined && { name }), ...describeArg(arg) };
      }),
    };
  };
  return call.steps.map((step) => ({ ...describe(step), auth: step.auth.map(describe) }));
}

function describeArg(arg: Arg): { type: string; value: string } {
  switch (arg.kind) {
    case "is":
      return { type: typeName(arg.value), value: valueText(arg.value) };
    case "payer":
      return { type: "Address", value: "the paid address" };
    case "all":
      return { type: "i128", value: "everything received" };
    case "held":
      return { type: "i128", value: `the balance of ${arg.token}` };
    case "list":
      return { type: "Vec", value: `[${arg.items.map(itemText).join(", ")}]` };
  }
}

function itemText(item: Arg): string {
  if (item.kind === "is") return typedText(item.value);
  const { type, value } = describeArg(item);
  return `${type} ${value}`;
}
