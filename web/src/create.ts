import { callToLink, parseAmount, SendrunError, type Call, type CallRequest, type ContractFunction, type ContractInterface, type PreparedCall, type Preparation } from "sendrun";
import { account, createTestAccount, onAccount, sign, useTestAccount } from "./account.ts";
import { openAccount } from "./account-view.ts";
import { actionButton, busy, copyButton, fill, focusOn, h, outside } from "./dom.ts";
import { field, input, select, type Field } from "./field.ts";
import { argField, isAddress, PERIODS, readArg, readUntil, readValue, typeHint, type ArgField, type Source } from "./form.ts";
import { sendrun, TOKENS, transactionUrl, XLM } from "./network.ts";
import { findings, notice, showError, slowNotice, slowSteps, WALLET } from "./notice.ts";
import { send } from "./send.ts";
import { SAMPLE_CONTRACT, SAMPLES } from "./samples.ts";
import { readDraft, saveCall, savedCall, savedCalls, saveDraft, type Draft } from "./store.ts";
import { dateText, money, plain } from "./text.ts";

const SOURCES: Record<Source, string> = {
  payer: "The paid address, as the payer",
  token: "The token used to pay",
  amount: "The amount to pay",
  value: "Another value",
  none: "Nothing (optional)",
};

const nowSeconds = (): bigint => BigInt(Math.floor(Date.now() / 1_000));
/** The address of the page, without any call. */
const pageUrl = (): string => location.href.split("#")[0]!;

interface Known {
  readonly target: string;
  readonly contract: ContractInterface;
}

interface ArgInputs {
  readonly field: ArgField;
  readonly source: Field | undefined;
  readonly typed: Field;
}

/** The page where a merchant turns a call into an address. */
export function createPage(): HTMLElement[] {
  const draft = readDraft();
  const initial = (name: string, fallback: string): string => draft?.[name] ?? fallback;

  // Which contract.
  const own = h("input", { type: "radio", name: "contract-kind", id: "kind-own", value: "own" });
  const sampled = h("input", { type: "radio", name: "contract-kind", id: "kind-sample", value: "sample" });
  (initial("kind", "sample") === "own" ? own : sampled).checked = true;

  const sample = field("What the contract does", select("sample", SAMPLES.map(({ id, title }) => [id, title] as const), initial("sample", "invoice")));
  const about = h("p", { class: "hint" });
  const invoice = field("Invoice number", input("invoice", { inputmode: "numeric", value: initial("invoice", String(1_000 + Math.floor(Math.random() * 999_000))) }), {
    check: () => message(readValue("u64", invoice.control.value)),
  });
  const samplePart = h("div", { class: "stack" }, sample.root, about, invoice.root);

  const target = field("Contract ID", input("target", { class: "mono", value: initial("target", "") }), {
    hint: "A contract on testnet, starting with C. Its functions are read from the contract itself.",
    check: () => (isContract(target.control.value) ? undefined : "Write a full contract ID of 56 characters, starting with C"),
  });
  const functionPart = h("div", { class: "stack", role: "status" });
  const ownPart = h("div", { class: "stack" }, target.root, h("div", { class: "actions" }, actionButton("Read its functions", () => readTarget(true), "secondary")), functionPart);

  let known: Known | undefined;
  let func: Field | undefined;
  let args: ArgInputs[] = [];

  // The terms.
  const token = field("Token", select("token", TOKENS.map(({ address, symbol }) => [address, symbol] as const), initial("token", XLM.address)));
  const amount = field("Amount", input("amount", { inputmode: "decimal", value: initial("amount", "5") }), {
    check: () => message(readAmount()),
  });
  const period = field("Last moment to pay", select("period", PERIODS, initial("period", "604800")), {
    hint: "After it, the call can no longer be made and anyone can trigger the refund.",
  });
  const zone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  const custom = field("Date and time", input("custom", { type: "datetime-local", value: initial("custom", "") }), {
    hint: `In your time zone, ${zone}`,
    check: () => message(readUntil("custom", custom.control.value, nowSeconds())),
  });
  const refund = field("Refund address", input("refund", { class: "mono", value: initial("refund", account()?.address ?? "") }), {
    hint: "Where the money goes back if the call fails, or if the payment is late or made twice. Yours will do: a payer is asked for theirs, and gets an address that refunds them.",
    check: () => message(readRefund()),
  });
  const refundHelp = h("div", { class: "actions" });

  const summary = h("div", { role: "alert" });
  const result = h("section", { class: "stack", "aria-label": "Answer" });
  const submit = h("button", { type: "submit", class: "primary" }, "Create the address");

  const readAmount = () => attempt(() => parseAmount(amount.control.value, TOKENS.find(({ address }) => address === token.control.value)!.decimals));
  const readRefund = () => {
    const text = refund.control.value.trim();
    return isAddress(text) ? { value: text } : { error: "Write a full address of 56 characters, starting with G or C" };
  };

  /** Keeps what was typed, so that a reload loses nothing. */
  function keepDraft(): void {
    const values: Draft = { kind: own.checked ? "own" : "sample" };
    for (const element of form.querySelectorAll<HTMLInputElement | HTMLSelectElement>("input[id]:not([type=radio]), select[id], textarea[id]")) values[element.id] = element.value;
    saveDraft(values);
  }

  function refresh(): void {
    samplePart.hidden = own.checked;
    ownPart.hidden = !own.checked;
    const chosen = SAMPLES.find(({ id }) => id === sample.control.value) ?? SAMPLES[0]!;
    about.textContent = chosen.about;
    invoice.root.hidden = !chosen.numbered;
    custom.root.hidden = period.control.value !== "custom";
    for (const { source, typed } of args) typed.root.hidden = source !== undefined && source.control.value !== "value";
  }

  function refreshRefund(): void {
    const me = account();
    if (me && refund.control.value.trim() === "") {
      refund.control.value = me.address;
      refund.fail();
      keepDraft();
    }
    fill(
      refundHelp,
      me
        ? refund.control.value.trim() !== me.address &&
            h("button", { type: "button", class: "secondary", onclick: () => ((refund.control.value = me.address), refund.fail(), keepDraft(), refreshRefund()) }, "Use my account")
        : h("button", { type: "button", class: "secondary", onclick: () => openAccount() }, "Use a wallet or a test account"),
    );
  }

  /** Reads the functions of the contract, then shows its fields. */
  async function readTarget(asked: boolean): Promise<void> {
    const id = target.control.value.trim();
    if (!isContract(id)) {
      if (asked) target.fail("Write a full contract ID of 56 characters, starting with C");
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
        showError(functionPart, error, actionButton("Read it again", () => readTarget(true), "secondary"));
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
      refresh();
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
    const typed: Field = field("Value", control, { ...(hint !== undefined && { hint }), check: () => message(readValue(arg.type, control.value)) });
    return { field: arg, source, typed };
  }

  /** Reads the whole form, or shows what is missing next to each field. */
  function collect(): CallRequest | undefined {
    const wrong: Field[] = [];
    const take = <T>(from: Field, read: { value: T } | { error: string }): T | undefined => {
      if ("value" in read) {
        from.fail();
        return read.value;
      }
      from.fail(read.error);
      wrong.push(from);
      return undefined;
    };

    let call: { target: string; func: string; args: (order: { token: string; amount: bigint }) => Record<string, unknown> } | undefined;
    if (own.checked) {
      const id = target.control.value.trim();
      if (!isContract(id)) take(target, { error: "Write a full contract ID of 56 characters, starting with C" });
      else if (!known || known.target !== id || !func) take(target, { error: "Read the functions of this contract first" });
      else if (func.control.value === "") take(func, { error: "Choose the function to call" });
      else call = { target: id, func: func.control.value, args: () => ({}) };
    } else {
      const chosen = SAMPLES.find(({ id }) => id === sample.control.value)!;
      const number = chosen.numbered ? (take(invoice, readValue("u64", invoice.control.value)) as bigint | undefined) : 0n;
      if (number !== undefined) call = { target: SAMPLE_CONTRACT, func: chosen.func, args: (order) => chosen.args({ ...order, invoice: number }) };
    }

    const units = take(amount, readAmount());
    const order = { token: token.control.value, amount: units ?? 0n };
    const values: Record<string, unknown> = {};
    if (own.checked && call) {
      for (const { field: arg, source, typed } of args) {
        const from = source?.control.value ?? "value";
        const value = take(from === "" ? source! : typed, readArg(arg, from, typed.control.value, order));
        if (value !== undefined) values[arg.name] = value;
      }
    }
    const until = take(period.control.value === "custom" ? custom : period, readUntil(period.control.value, custom.control.value, nowSeconds()));
    const back = take(refund, readRefund());

    fill(
      summary,
      wrong.length > 0 &&
        notice(
          "bad",
          wrong.length === 1 ? "One field needs attention" : `${wrong.length} fields need attention`,
          h("ul", {}, ...wrong.map((item) => h("li", {}, h("button", { type: "button", class: "link", onclick: () => item.control.focus() }, `Go to ${item.label[0]!.toLowerCase()}${item.label.slice(1)}`)))),
        ),
    );
    wrong[0]?.control.focus();
    if (wrong.length > 0 || !call || until === undefined || back === undefined) return undefined;
    return { target: call.target, func: call.func, args: own.checked ? values : call.args(order), token: order.token, amount: order.amount, until, refund: back };
  }

  async function check(): Promise<void> {
    const request = collect();
    if (!request) return;
    await busy(submit, async (say) => {
      say("Checking the contract…");
      fill(result, h("p", { class: "progress" }, "The contract is simulated with this call, then with a payment. It takes a few seconds."));
      const stop = slowNotice(result);
      try {
        const answer = await sendrun.prepareCall(request);
        stop();
        showAnswer(answer);
      } catch (error) {
        stop();
        showError(result, error);
      }
    });
  }

  function showAnswer(answer: Preparation): void {
    if (answer.verdict === "accepted") {
      const symbol = TOKENS.find(({ address }) => address === answer.call.token)!;
      const title = own.checked ? `${answer.call.steps[0]!.func}, ${money(answer.call.amount, symbol)}` : invoice.root.hidden ? sample.label : `Invoice ${invoice.control.value.trim()}, ${money(answer.call.amount, symbol)}`;
      fill(result, ...accepted(answer, title));
      saveDraft(null);
      fill(list, ...savedList());
    } else {
      const refused = answer.verdict === "refused";
      const heading = h("h2", {}, refused ? "Refused: no address was made" : "Could not be checked: no address was made");
      const network = answer.problems.some(({ code }) => code === "NETWORK");
      fill(
        result,
        heading,
        notice(
          refused ? "bad" : "warn",
          refused ? "Paying for this call would fail or lose money" : "Sendrun cannot tell what this call would do",
          findings(answer.problems),
          refused
            ? "Change the call or choose another contract. Nothing was sent."
            : network
              ? "The testnet server did not give the answers needed. This says nothing about the contract."
              : "This does not mean that the contract is dangerous. It means that no simulation could confirm the call, so no address is given.",
          network && h("div", { class: "actions" }, h("button", { type: "button", class: "secondary", onclick: () => void check() }, "Check again")),
        ),
        answer.warnings.length > 0 && notice("info", "Also noticed", findings(answer.warnings)),
      );
    }
    focusOn(result.querySelector("h2")!, "start");
  }

  /** For a visitor without a wallet: from nothing to an address in one click. */
  const trialMessage = h("div", { role: "status" });
  const trial = h(
    "div",
    { class: "stack" },
    h(
      "div",
      { class: "actions" },
      actionButton(
        "Try it with a test account",
        async (say) => {
          fill(trialMessage);
          const steps = slowSteps(trialMessage, say);
          steps.say("Asking the faucet…");
          let kept = true;
          try {
            if (!useTestAccount()) ({ kept } = await createTestAccount());
          } catch (error) {
            showError(trialMessage, error);
            return;
          } finally {
            steps.stop();
          }
          // An address left from an earlier visit would refund someone else.
          refund.control.value = account()!.address;
          refund.fail();
          keepDraft();
          refreshRefund();
          if (own.checked) target.control.focus();
          else await check();
          if (!kept) (result.querySelector("h2") ?? trial).after(notice("warn", "This browser does not keep data", "The test account disappears when you close or reload this page."));
          setTimeout(refreshTrial);
        },
      ),
    ),
    h("p", { class: "hint" }, "No wallet needed: a throwaway key kept in this browser, with free test money. It fills in the refund address, then creates the address."),
    trialMessage,
  );
  const refreshTrial = (): void => {
    // Not while it runs: its button says what is going on.
    trial.hidden = account() !== undefined && trial.querySelector("[aria-busy=true]") === null;
    // One main button at a time.
    submit.className = trial.hidden ? "primary" : "secondary";
  };

  const discard = notice(
    "info",
    "Your last entries were restored",
    h("div", { class: "actions" }, h("button", { type: "button", class: "secondary", onclick: () => (saveDraft(null), dispatchEvent(new HashChangeEvent("hashchange"))) }, "Clear the form")),
  );

  const form = h(
    "form",
    { class: "stack", novalidate: true, "aria-labelledby": "create-title" },
    draft !== null && discard,
    h(
      "fieldset",
      { class: "choice" },
      h("legend", {}, "Contract"),
      h("label", { class: "radio" }, sampled, "A sample contract"),
      h("label", { class: "radio" }, own, "My own contract"),
    ),
    samplePart,
    ownPart,
    h("div", { class: "pair" }, amount.root, token.root),
    period.root,
    custom.root,
    refund.root,
    refundHelp,
    summary,
    h("div", { class: "actions" }, submit),
  );
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void check();
  });
  form.addEventListener("input", keepDraft);
  // A refusal or an error is about the call that was checked, not the one being
  // written. A payment link stays: its call is still valid.
  form.addEventListener("input", () => {
    if (submit.getAttribute("aria-busy") !== "true" && result.querySelector("#payment-link") === null) fill(result);
  });
  form.addEventListener("change", refresh);
  refund.control.addEventListener("input", refreshRefund);
  target.control.addEventListener("change", () => void readTarget(false));
  onAccount(() => {
    if (!form.isConnected) return;
    refreshRefund();
    refreshTrial();
  });
  refresh();
  refreshRefund();
  refreshTrial();
  if (own.checked) void readTarget(false);

  const list = h("div", { class: "stack" }, ...savedList());
  return [
    h("h1", {}, "Turn a contract call into a Stellar address"),
    h(
      "div",
      { class: "lead stack" },
      h("p", {}, "An example: a small shop takes payments through an invoice contract. A client sends 25 XLM to that contract from the Send screen of a wallet. The money arrives, but the invoice stays open: a contract does not learn of a transfer until someone calls it, and here only the shop's server may report it. If that server is down, the client has paid and the contract does not know."),
      h("p", {}, "With Sendrun, the address itself means \"pay invoice 42\". Once the money is there, anyone can trigger the call; otherwise the money can be refunded. It works with calls that anyone can make and that give nothing to the payer, such as paying an invoice. The target contract is not modified."),
      h("p", {}, "Why not a \"Pay\" button? It is enough for a client connected to the shop's app. Sendrun is for the one who only has a Send screen that accepts contract addresses."),
    ),
    trial,
    h(
      "div",
      { class: "columns" },
      h("div", { class: "stack" }, h("h2", { id: "create-title" }, "Create an address"), h("div", { class: "panel" }, form), result, list),
      h(
        "aside",
        { class: "stack" },
        h("h2", {}, "How it works"),
        h(
          "ol",
          { class: "steps" },
          h("li", {}, h("strong", {}, "Create. "), "The address is computed from the whole call: contract, function, arguments, amount, date and refund address."),
          h("li", {}, h("strong", {}, "Pay. "), "The payer opens your link, says where a refund should go, and sends the money like any transfer."),
          h("li", {}, h("strong", {}, "Trigger. "), "Anyone can make the call once the money is there. After the date, anyone can trigger the refund."),
        ),
        h("p", {}, "The contract that gets paid is not modified. ", outside("https://github.com/enzoblain/Sendrun#how-it-works", "Read how the contracts work")),
        h("h2", {}, "Limits"),
        h(
          "ul",
          { class: "plain-list" },
          h("li", {}, "The wallet must be able to send to a contract address (C…). One that only makes classic payments cannot. We tested no exchange."),
          h("li", {}, "If the full call is lost, the money of its address is stuck: keep the payment link."),
          h("li", {}, "A contract can change its behavior after the check."),
        ),
      ),
    ),
  ];
}

/** What the merchant does next: the link comes before the address. */
function accepted({ call, address, warnings }: PreparedCall & Pick<Preparation, "warnings">, title: string): (HTMLElement | false)[] {
  const link = callToLink(pageUrl(), call);
  const saved = saveCall({ link, address, title, savedAt: Date.now() });
  const box = h("textarea", { id: "payment-link", readonly: true, rows: 3, class: "mono" }, link);
  box.addEventListener("focus", () => box.select());

  const announcing = h("div", { role: "status" });
  const announceButton = actionButton(
    "Announce the call",
    async (say) => {
      announceButton.hidden = (await announceCall(call, address, say, announcing)) !== undefined;
    },
    "secondary",
  );

  return [
    h("h2", {}, "Accepted: keep the payment link"),
    h(
      "div",
      { class: "panel stack" },
      h("p", {}, "The contract does what this call announces: it was simulated with the payment, just now. Next, pay it yourself or send the link: whoever opens it says where their refunds go, and gets the address that matches."),
      h("p", {}, "The payment page only follows the address with your refund address: a payer with another refund address pays another address. Only your contract tells if you were paid. A payer can send you a transaction link: compare the contract, the invoice and the amount with yours."),
      h("div", { class: "actions" }, h("a", { class: "button primary", href: new URL(link).hash }, "Open the payment page"), copyButton("Copy payment link", link), downloadButton(link, address)),
      h("div", { class: "field" }, h("label", { for: "payment-link" }, "Payment link"), h("p", { class: "hint" }, "It holds the full call. Without it, money sent to the address can be neither used nor refunded."), box),
      !saved && notice("warn", "This browser cannot keep the link", "Copy it now: nothing else remembers it."),
      saved && h("p", { class: "hint" }, "A copy was saved in this browser."),
    ),
    warnings.length > 0 && notice("warn", "Before you share it", findings(warnings)),
    h(
      "div",
      { class: "panel stack" },
      h("h3", {}, "Optional: let others trigger it"),
      h("p", {}, "Announcing publishes the call on testnet, so that anyone who watches the network can trigger it once it is paid. It costs a small network fee, and only covers the address with your refund address: a payer with another one can announce theirs."),
      announcing,
      h("div", { class: "actions" }, announceButton),
    ),
  ];
}

/**
 * Publishes a call, for watchers, and writes the result in `region`. Undefined
 * if it failed, or if there is no account yet: the panel to choose one is open.
 */
export async function announceCall(call: Call, address: string, say: (text: string) => void, region: HTMLElement): Promise<string | undefined> {
  const me = account();
  if (!me) {
    openAccount("Announcing needs an account to pay the network fee.");
    return undefined;
  }
  fill(region);
  const steps = slowSteps(region, say);
  try {
    steps.say("Preparing…");
    const { transaction } = await sendrun.buildAnnounce(call, me.address);
    steps.say(me.kind === "wallet" ? WALLET : "Signing…");
    const signed = await sign(transaction, me.address);
    steps.say("Sending…");
    const hash = await send(signed);
    const known = savedCall(address);
    if (known) saveCall({ ...known, announced: hash });
    steps.stop();
    fill(region, notice("good", "The call is announced", outside(transactionUrl(hash), "View the transaction")));
    return hash;
  } catch (error) {
    steps.stop();
    showError(region, error);
    return undefined;
  }
}

function downloadButton(link: string, address: string): HTMLElement {
  return h(
    "button",
    {
      type: "button",
      class: "secondary",
      onclick: () => {
        const url = URL.createObjectURL(new Blob([`${link}\n`], { type: "text/plain" }));
        h("a", { href: url, download: `sendrun-${address.slice(0, 8)}.txt` }).click();
        setTimeout(() => URL.revokeObjectURL(url), 1_000);
      },
    },
    "Download link",
  );
}

function savedList(): (HTMLElement | false)[] {
  const calls = savedCalls();
  if (calls.length === 0) return [];
  return [
    h("h2", {}, "Made in this browser"),
    h(
      "ul",
      { class: "panel rows" },
      ...calls.map(({ link, title, savedAt }) =>
        h("li", {}, h("a", { href: link.slice(link.indexOf("#")) }, title), h("span", { class: "meta" }, dateText(BigInt(Math.floor(savedAt / 1_000))))),
      ),
    ),
  ];
}

const isContract = (text: string): boolean => text.trim().startsWith("C") && isAddress(text.trim());
const message = (read: object): string | undefined => ("error" in read ? String(read.error) : undefined);

function attempt<T>(read: () => T): { value: T } | { error: string } {
  try {
    return { value: read() };
  } catch (error) {
    if (error instanceof SendrunError) return { error: error.message };
    throw error;
  }
}
