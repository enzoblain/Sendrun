import { SendrunError, type ContractFunction, type ContractInterface } from "sendrun";
import { actionButton, fill, h } from "../dom.ts";
import { field, input, select, type Field } from "../field.ts";
import { argField, errorOf, isAddress, readArg, readValue, typeHint, type ArgField, type Order, type Read, type Source } from "../form.ts";
import { sendrun } from "../network.ts";
import { notice, showError } from "../notice.ts";
import type { Draft } from "../store.ts";
import { plain } from "../text.ts";

const SOURCES: Record<Source, string> = {
  payer: "The paid address, as the payer",
  token: "The token used to pay",
  amount: "The amount to pay",
  value: "Another value",
  none: "Nothing (optional)",
};

const NOT_A_CONTRACT = "Write a full contract ID of 56 characters, starting with C";
const isContract = (text: string): boolean => text.trim().startsWith("C") && isAddress(text.trim());

interface Known {
  readonly target: string;
  readonly contract: ContractInterface;
}

interface ArgInputs {
  readonly field: ArgField;
  readonly source: Field | undefined;
  readonly typed: Field;
}

/** Keeps a value that was read, or shows its error next to the field. */
export type Take = <T>(from: Field, read: Read<T>) => T | undefined;

/** The function to call. Its arguments are read last: some are the amount or the token. */
export interface Chosen {
  readonly target: string;
  readonly func: string;
  readonly args: (order: Order, take: Take) => Record<string, unknown>;
}

/** The part of the form for any contract, whose functions are read from its interface. */
export interface OwnContract {
  readonly root: HTMLElement;
  /** The contract ID. */
  readonly target: Field;
  /** @param asked the visitor clicked: a wrong ID is then an error */
  read(asked: boolean): Promise<void>;
  /** Hides the fields of the values that come from somewhere else. */
  hideUnused(): void;
  choose(take: Take): Chosen | undefined;
}

/** @param draft what was typed on an earlier visit */
export function ownContract(draft: Draft | null): OwnContract {
  const initial = (name: string, fallback: string): string => draft?.[name] ?? fallback;
  const target = field("Contract ID", input("target", { class: "mono", value: initial("target", "") }), {
    hint: "A contract on testnet, starting with C. Its functions are read from the contract itself.",
    check: () => (isContract(target.control.value) ? undefined : NOT_A_CONTRACT),
  });
  const functionPart = h("div", { class: "stack", role: "status" });
  const root = h("div", { class: "stack" }, target.root, h("div", { class: "actions" }, actionButton("Read its functions", () => read(true), "secondary")), functionPart);
  target.control.addEventListener("change", () => void read(false));

  let known: Known | undefined;
  let func: Field | undefined;
  let args: ArgInputs[] = [];

  function hideUnused(): void {
    for (const { source, typed } of args) typed.root.hidden = source !== undefined && source.control.value !== "value";
  }

  /** Reads the functions of the contract, then shows its fields. */
  async function read(asked: boolean): Promise<void> {
    const id = target.control.value.trim();
    if (!isContract(id)) {
      if (asked) target.fail(NOT_A_CONTRACT);
      return;
    }
    if (known?.target === id) return;
    known = undefined;
    func = undefined;
    args = [];
    fill(functionPart, h("p", {}, "Reading the contract…"));
    try {
      const contract = await sendrun.readInterface(id);
      // Leaving the field and the button both ask: the second answer would erase a choice.
      const shown = known as Known | undefined;
      if (target.control.value.trim() !== id || shown?.target === id) return;
      known = { target: id, contract };
      showFunctions(contract.functions);
    } catch (error) {
      if (error instanceof SendrunError && error.code === "NO_CONTRACT") {
        fill(functionPart);
        target.fail("There is no contract with this ID on testnet: check the ID and the network it was deployed to");
      } else {
        showError(functionPart, error, actionButton("Read it again", () => read(true), "secondary"));
      }
    }
  }

  function showFunctions(functions: readonly ContractFunction[]): void {
    if (functions.length === 0) {
      fill(functionPart, notice("warn", "This contract declares no function", "Choose another contract."));
      return;
    }
    const wanted = initial("func", "");
    const chooser = select("func", [["", "Choose a function"], ...functions.map(({ name }) => [name, name] as const)], "");
    if (functions.some(({ name }) => name === wanted)) chooser.value = wanted;
    func = field("Function to call", chooser);
    const doc = h("p", { class: "hint" });
    const inputs = h("div", { class: "stack" });
    const show = (): void => {
      const chosen = functions.find(({ name }) => name === chooser.value);
      doc.textContent = plain(chosen?.doc ?? "").slice(0, 400);
      args = (chosen?.inputs ?? []).map((declared, index) => argInputs(argField(declared), index));
      fill(
        inputs,
        ...args.map(({ field: { name, type }, source, typed }) =>
          h("fieldset", {}, h("legend", {}, name, " ", h("code", { class: "type" }, type)), source?.root, typed.root),
        ),
        chosen !== undefined && args.length === 0 && h("p", {}, "This function takes no argument."),
      );
      hideUnused();
    };
    chooser.addEventListener("change", show);
    fill(functionPart, func.root, doc, inputs);
    show();
  }

  function argInputs(arg: ArgField, index: number): ArgInputs {
    const id = `arg-${index}`;
    // A remembered value only fits the argument it was typed for.
    const same = draft?.func === func?.control.value && draft?.target === target.control.value;
    const past = (name: string, fallback: string) => (same ? initial(name, fallback) : fallback);
    const options = arg.sources.map((source) => [source, SOURCES[source]] as const);
    const source =
      arg.sources.length > 1
        ? field("Comes from", select(`${id}-source`, arg.source === "" ? [["", "Choose"], ...options] : options, past(`${id}-source`, arg.source)))
        : undefined;
    const hint = typeHint(arg.type);
    const isBool = arg.type === "bool" || arg.type === "Option<bool>";
    const control = isBool ? select(id, [["true", "true"], ["false", "false"]], past(id, "true")) : input(id, { value: past(id, "") });
    const typed: Field = field("Value", control, { ...(hint !== undefined && { hint }), check: () => errorOf(readValue(arg.type, control.value)) });
    return { field: arg, source, typed };
  }

  function choose(take: Take): Chosen | undefined {
    const id = target.control.value.trim();
    if (!isContract(id)) take(target, { error: NOT_A_CONTRACT });
    else if (!known || known.target !== id || !func) take(target, { error: "Read the functions of this contract first" });
    else if (func.control.value === "") take(func, { error: "Choose the function to call" });
    else return { target: id, func: func.control.value, args: readArgs };
    return undefined;
  }

  function readArgs(order: Order, take: Take): Record<string, unknown> {
    const values: Record<string, unknown> = {};
    for (const { field: arg, source, typed } of args) {
      const from = source?.control.value ?? "value";
      const value = take(from === "" ? source! : typed, readArg(arg, from, typed.control.value, order));
      if (value !== undefined) values[arg.name] = value;
    }
    return values;
  }

  return { root, target, read, hideUnused, choose };
}
