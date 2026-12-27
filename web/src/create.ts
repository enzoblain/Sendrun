import type { CallRequest, Preparation } from "sendrun";
import { onAccount } from "./account.ts";
import { accepted, rejected, savedList } from "./create/answer.ts";
import { comparison, howItWorks, lead } from "./create/explanations.ts";
import { ownContract, type Chosen, type Take } from "./create/own-contract.ts";
import { terms } from "./create/terms.ts";
import { trial } from "./create/trial.ts";
import { busy, fill, focusOn, h } from "./dom.ts";
import { field, input, select, type Field } from "./field.ts";
import { errorOf, readValue } from "./form.ts";
import { sendrun, TOKENS } from "./network.ts";
import { notice, showError, slowNotice } from "./notice.ts";
import { SAMPLE_CONTRACT, SAMPLES } from "./samples.ts";
import { readDraft, saveDraft, type Draft } from "./store.ts";
import { money } from "./text.ts";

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
  const asked = terms(draft, keepDraft);

  const summary = h("div", { role: "alert" });
  const result = h("section", { class: "stack", "aria-label": "Answer" });
  const submit = h("button", { type: "submit", class: "primary" }, "Create the address");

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
    asked.hideUnused();
    contract.hideUnused();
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
    const order = asked.readOrder(take);
    const args = call?.args(order, take);
    const until = asked.readUntil(take);
    const back = asked.readRefund(take);

    fill(
      summary,
      wrong.length > 0 &&
        notice(
          "bad",
          wrong.length === 1 ? "One field needs attention" : `${wrong.length} fields need attention`,
          h(
            "ul",
            {},
            ...wrong.map(({ control, label }) => {
              const name = label[0]!.toLowerCase() + label.slice(1);
              return h("li", {}, h("button", { type: "button", class: "link", onclick: () => control.focus() }, `Go to ${name}`));
            }),
          ),
        ),
    );
    wrong[0]?.control.focus();
    if (wrong.length > 0 || !call || !args || until === undefined || back === undefined) return undefined;
    return { target: call.target, func: call.func, args, ...order, until, refund: back };
  }

  async function check(): Promise<void> {
    const request = collect();
    if (!request) return;
    // The form can change during the check: the title is the one of what was checked.
    const title = titleOf(request);
    await busy(submit, async (say) => {
      say("Checking the contract…");
      fill(result, h("p", {}, "The contract is simulated with this call, then with a payment. It takes a few seconds."));
      const stop = slowNotice(result);
      try {
        const answer = await sendrun.prepareCall(request);
        stop();
        showAnswer(answer, title);
      } catch (error) {
        stop();
        showError(result, error);
      }
    });
  }

  /** Name under which this browser keeps the call that the form describes now. */
  function titleOf({ func, amount, token }: CallRequest): string {
    const price = money(amount, TOKENS.find(({ address }) => address === token)!);
    return own.checked ? `${func}, ${price}` : invoice.root.hidden ? sample.label : `Invoice ${invoice.control.value.trim()}, ${price}`;
  }

  function showAnswer(answer: Preparation, title: string): void {
    if (answer.verdict === "accepted") {
      fill(result, ...accepted(answer, title));
      saveDraft(null);
      fill(list, ...savedList());
    } else {
      fill(result, ...rejected(answer, () => void check()));
    }
    focusOn(result.querySelector("h2")!, "start");
  }

  const attempt = trial(submit, async (address) => {
    // An address left from an earlier visit would refund someone else.
    asked.refundTo(address);
    if (own.checked) contract.target.control.focus();
    else await check();
    return result.querySelector("h2");
  });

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
    ...asked.parts,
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
  onAccount(() => {
    if (!form.isConnected) return;
    asked.refreshRefund();
    attempt.refresh();
  });
  refresh();
  asked.refreshRefund();
  attempt.refresh();
  if (own.checked) void contract.read(false);

  const list = h("div", { class: "stack" }, ...savedList());
  return [
    h("h1", {}, "Turn a contract call into a Stellar address"),
    lead(),
    attempt.root,
    comparison(),
    h(
      "div",
      { class: "columns" },
      h("div", { class: "stack" }, h("h2", { id: "create-title" }, "Create an address"), h("div", { class: "panel" }, form), result, list),
      howItWorks(),
    ),
  ];
}
