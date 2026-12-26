import { parseAmount, SendrunError, type CallRequest, type Preparation } from "sendrun";
import { account, createTestAccount, onAccount, useTestAccount } from "./account.ts";
import { openAccount } from "./account-view.ts";
import { accepted, rejected, savedList } from "./create/answer.ts";
import { howItWorks, lead } from "./create/explanations.ts";
import { ownContract, type Chosen, type Take } from "./create/own-contract.ts";
import { actionButton, busy, fill, focusOn, h } from "./dom.ts";
import { field, input, select, type Field } from "./field.ts";
import { errorOf, PERIODS, readAddress, readUntil, readValue, type Read } from "./form.ts";
import { sendrun, TOKENS, XLM } from "./network.ts";
import { notice, notKept, showError, slowNotice, slowSteps } from "./notice.ts";
import { SAMPLE_CONTRACT, SAMPLES } from "./samples.ts";
import { readDraft, saveDraft, type Draft } from "./store.ts";
import { money } from "./text.ts";

const nowSeconds = (): bigint => BigInt(Math.floor(Date.now() / 1_000));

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
    check: () => errorOf(readValue("u64", invoice.control.value)),
  });
  const samplePart = h("div", { class: "stack" }, sample.root, about, invoice.root);

  const contract = ownContract(draft);

  // The terms.
  const token = field("Token", select("token", TOKENS.map(({ address, symbol }) => [address, symbol] as const), initial("token", XLM.address)));
  const amount = field("Amount", input("amount", { inputmode: "decimal", value: initial("amount", "5") }), {
    check: () => errorOf(readAmount()),
  });
  const period = field("Last moment to pay", select("period", PERIODS, initial("period", "604800")), {
    hint: "After it, the call can no longer be made and anyone can trigger the refund.",
  });
  const zone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  const custom = field("Date and time", input("custom", { type: "datetime-local", value: initial("custom", "") }), {
    hint: `In your time zone, ${zone}`,
    check: () => errorOf(readUntil("custom", custom.control.value, nowSeconds())),
  });
  const refund = field("Refund address", input("refund", { class: "mono", value: initial("refund", account()?.address ?? "") }), {
    hint: "Where the money goes back if the call fails, or if the payment is late or made twice. Yours will do: a payer is asked for theirs, and gets an address that refunds them.",
    check: () => errorOf(readRefund()),
  });
  const refundHelp = h("div", { class: "actions" });

  const summary = h("div", { role: "alert" });
  const result = h("section", { class: "stack", "aria-label": "Answer" });
  const submit = h("button", { type: "submit", class: "primary" }, "Create the address");

  const readRefund = () => readAddress(refund.control.value);
  const readAmount = (): Read<bigint> => {
    try {
      return { value: parseAmount(amount.control.value, TOKENS.find(({ address }) => address === token.control.value)!.decimals) };
    } catch (error) {
      if (error instanceof SendrunError) return { error: error.message };
      throw error;
    }
  };

  /** Keeps what was typed, so that a reload loses nothing. */
  function keepDraft(): void {
    const values: Draft = { kind: own.checked ? "own" : "sample" };
    for (const element of form.querySelectorAll<HTMLInputElement | HTMLSelectElement>("input[id]:not([type=radio]), select[id], textarea[id]")) values[element.id] = element.value;
    saveDraft(values);
  }

  function refresh(): void {
    samplePart.hidden = own.checked;
    contract.root.hidden = !own.checked;
    const chosen = SAMPLES.find(({ id }) => id === sample.control.value) ?? SAMPLES[0]!;
    about.textContent = chosen.about;
    invoice.root.hidden = !chosen.numbered;
    custom.root.hidden = period.control.value !== "custom";
    contract.hideUnused();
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

  function chooseSample(take: Take): Chosen | undefined {
    const chosen = SAMPLES.find(({ id }) => id === sample.control.value)!;
    const number = chosen.numbered ? (take(invoice, readValue("u64", invoice.control.value)) as bigint | undefined) : 0n;
    return number === undefined ? undefined : { target: SAMPLE_CONTRACT, func: chosen.func, args: (order) => chosen.args({ ...order, invoice: number }) };
  }

  /** Reads the whole form, or shows what is missing next to each field. */
  function collect(): CallRequest | undefined {
    const wrong: Field[] = [];
    const take: Take = (from, read) => {
      if ("value" in read) {
        from.fail();
        return read.value;
      }
      from.fail(read.error);
      wrong.push(from);
      return undefined;
    };

    const call = own.checked ? contract.choose(take) : chooseSample(take);
    const order = { token: token.control.value, amount: take(amount, readAmount()) ?? 0n };
    const args = call?.args(order, take);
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
    if (wrong.length > 0 || !call || !args || until === undefined || back === undefined) return undefined;
    return { target: call.target, func: call.func, args, ...order, until, refund: back };
  }

  async function check(): Promise<void> {
    const request = collect();
    if (!request) return;
    await busy(submit, async (say) => {
      say("Checking the contract…");
      fill(result, h("p", {}, "The contract is simulated with this call, then with a payment. It takes a few seconds."));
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
      const { steps, amount: units, token: paid } = answer.call;
      const price = money(units, TOKENS.find(({ address }) => address === paid)!);
      const title = own.checked ? `${steps[0]!.func}, ${price}` : invoice.root.hidden ? sample.label : `Invoice ${invoice.control.value.trim()}, ${price}`;
      fill(result, ...accepted(answer, title));
      saveDraft(null);
      fill(list, ...savedList());
    } else {
      fill(result, ...rejected(answer, () => void check()));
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
          if (own.checked) contract.target.control.focus();
          else await check();
          if (!kept) (result.querySelector("h2") ?? trial).after(notKept());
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
    contract.root,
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
  onAccount(() => {
    if (!form.isConnected) return;
    refreshRefund();
    refreshTrial();
  });
  refresh();
  refreshRefund();
  refreshTrial();
  if (own.checked) void contract.read(false);

  const list = h("div", { class: "stack" }, ...savedList());
  return [
    h("h1", {}, "Turn a contract call into a Stellar address"),
    lead(),
    trial,
    h(
      "div",
      { class: "columns" },
      h("div", { class: "stack" }, h("h2", { id: "create-title" }, "Create an address"), h("div", { class: "panel" }, form), result, list),
      howItWorks(),
    ),
  ];
}
