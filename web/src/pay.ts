import {
  callFromLink,
  callToLink,
  describeSteps,
  encodeCall,
  formatAmount,
  SendrunError,
  type Call,
  type CallState,
  type ContractInterface,
  type DescribedSub,
  type Token,
  type Verification,
} from "sendrun";
import { account, onAccount, sign } from "./account.ts";
import { openAccount } from "./account-view.ts";
import { announceCall } from "./create.ts";
import { actionButton, announce, busy, copyButton, fill, focusOn, h, outside } from "./dom.ts";
import { field, input } from "./field.ts";
import { isAddress } from "./form.ts";
import { readHistory, type Happening } from "./history.ts";
import { contractUrl, sendrun, server, transactionUrl } from "./network.ts";
import { findings, notice, showError, skeleton, slowNotice } from "./notice.ts";
import { SAMPLE_CONTRACT } from "./samples.ts";
import { isSettled, standing, type Move } from "./standing.ts";
import { saveCall, savedCall } from "./store.ts";
import { AccountError, dateText, money } from "./text.ts";

const POLL_MS = 5_000;
const pageUrl = (): string => location.href.split("#")[0]!;

/** The page of one address: read the call, pay it, trigger it, follow it. */
export function payPage(link: string, signal: AbortSignal): HTMLElement[] {
  const back = h("p", {}, h("a", { href: "#" }, "Create another address"));
  let call: Call;
  try {
    call = callFromLink(link);
  } catch (error) {
    const detail = error instanceof SendrunError ? error.message : String(error);
    return [
      h("h1", {}, "This payment link cannot be read"),
      notice("bad", "Do not pay from it", detail, "Links are long, and messaging apps can cut them. Ask for it again, or open the original."),
      back,
    ];
  }
  return new PaymentPage(call, signal).elements(back);
}

/** Everything on the page follows what the network last answered. */
class PaymentPage {
  readonly #call: Call;
  readonly #signal: AbortSignal;
  readonly #title = h("h1", {}, "Payment");
  readonly #status = h("section", { class: "panel stack", "aria-label": "Status" }, skeleton("Reading the address…", 2));
  readonly #statusError = h("div", { role: "status" });
  readonly #stale = h("p", { class: "hint", role: "status" });
  readonly #check = h("section", { class: "stack", "aria-label": "Check" });
  readonly #what = h("section", { class: "stack", "aria-label": "What this address does" });
  readonly #pay = h("section", { class: "stack", "aria-label": "How to pay" });
  #token: Token | undefined;
  #state: CallState | undefined;
  #review: Verification | undefined;
  #interfaces = new Map<string, ContractInterface>();
  #history: readonly Happening[] = [];
  /** Amount the sample contract has recorded for its invoice. */
  #recorded: bigint | undefined;
  /** Refund address that the payer said is theirs. */
  #confirmed: string | undefined;
  /** The payer asked to go on without a complete check. */
  #accepted = false;
  /** What the status panel shows, to leave it alone when nothing changed. */
  #shown = "";

  constructor(call: Call, signal: AbortSignal) {
    this.#call = call;
    this.#signal = signal;
  }

  elements(back: HTMLElement): HTMLElement[] {
    void this.#start();
    onAccountUntil(this.#signal, () => {
      this.#showStatus();
      const mine = this.#myRefund();
      if (this.#review && this.#confirmed === undefined && mine !== undefined) void this.#verify(mine);
      else this.#showPay();
    });
    const reading = h("div", { class: "stack" }, this.#status, this.#check, this.#what, this.#more(), back);
    return [this.#title, h("div", { class: "columns" }, reading, this.#pay)];
  }

  async #start(): Promise<void> {
    fill(this.#what, skeleton("Reading the call…", 4));
    const { token } = this.#call;
    try {
      this.#token = await sendrun.readToken(token);
    } catch {
      // Shown in raw units, as the token's own contract gives nothing better.
      this.#token = { address: token, symbol: "units of an unreadable token", decimals: 0, known: false };
    }
    this.#showTitle();
    this.#showCall();
    await Promise.all([this.#readState(), this.#verify(this.#myRefund())]);
    void this.#follow();
  }

  /** Only asks for money while the address can use it. */
  #showTitle(): void {
    const amount = money(this.#call.amount, this.#token!);
    const title = this.#state && this.#owed() === undefined ? `Payment of ${amount}` : `Pay ${amount}`;
    this.#title.textContent = title;
    document.title = `${title} · Sendrun`;
  }

  /** What is still to pay, undefined if more money would only come back. */
  #owed(): bigint | undefined {
    return standing(this.#call, this.#state!, this.#token!).toPay;
  }

  /** The account in use, when it is the one refunds go to. */
  #myRefund(): string | undefined {
    const me = account()?.address;
    return me === this.#call.refund ? me : undefined;
  }

  // ---- State of the address

  async #readState(): Promise<void> {
    try {
      this.#take(await sendrun.readState(this.#call));
      this.#stale.textContent = "";
    } catch (error) {
      if (this.#state) {
        this.#stale.textContent = "The testnet server is not answering, so this may be out of date. Trying again…";
      } else {
        showError(this.#status, error, actionButton("Read it again", () => this.#readState(), "secondary"));
      }
    }
  }

  /** Shows a new state, and only touches the page if something moved. */
  #take(state: CallState): void {
    const before = this.#state;
    this.#state = state;
    this.#showStatus();
    if (before?.balance === state.balance && before.status === state.status) return;
    if (before) announce(standing(this.#call, state, this.#token!).title);
    this.#showTitle();
    if (before && this.#review) this.#showReview(this.#review);
    this.#showPay();
    void this.#readTraces();
  }

  /** Reads again every few seconds, except while nobody looks. */
  async #follow(): Promise<void> {
    while (!this.#signal.aborted) {
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      if (this.#signal.aborted) return;
      if (!document.hidden) await this.#readState();
    }
  }

  /** Transactions to link to, and what the sample contract recorded. */
  async #readTraces(): Promise<void> {
    const [history, recorded] = await Promise.all([
      readHistory(this.#call, this.#state!.address).catch(() => undefined),
      this.#readRecord().catch(() => undefined),
    ]);
    if (history) this.#history = history;
    this.#recorded = recorded;
    this.#showStatus();
  }

  async #readRecord(): Promise<bigint | undefined> {
    const [step] = this.#call.steps;
    if (step?.to !== SAMPLE_CONTRACT || step.func !== "pay" || this.#state?.status !== "done") return undefined;
    const id = step.args[2];
    if (id?.kind !== "is" || id.value.type !== "scvU64") return undefined;
    const { result } = await server.queryContract<bigint>(SAMPLE_CONTRACT, "paid", { id: id.value.u64 }, sendrun.network.passphrase);
    return result;
  }

  #showStatus(): void {
    if (!this.#state || !this.#token) return;
    const me = account()?.address;
    const view = standing(this.#call, this.#state, this.#token, me);
    const saved = savedCall(this.#state.address);
    const shown = JSON.stringify([view.title, view.text, view.moves, this.#history, String(this.#recorded), saved?.announced, saved !== undefined]);
    if (shown === this.#shown) return;
    this.#shown = shown;
    // Read again behind a button that may have focus.
    const focused = this.#status.contains(document.activeElement);
    const heading = h("h2", {}, view.title);
    fill(
      this.#status,
      h("div", { class: `standing ${view.tone}` }, heading, h("p", {}, view.text)),
      this.#recorded !== undefined && h("p", {}, `The sample contract now records ${money(this.#recorded, this.#token)} for this invoice.`),
      view.moves.length > 0 && h("div", { class: "actions" }, ...view.moves.map((move, index) => this.#moveButton(move, index === 0))),
      this.#statusError,
      this.#history.length > 0 && this.#historyList(),
      (this.#history.length > 0 || this.#state.status !== "open" || this.#state.balance > 0n) &&
        h("p", {}, outside(contractUrl(this.#state.address), "View the address in the explorer")),
      saved !== undefined && saved.announced === undefined && (this.#state.status === "open" || this.#state.status === "ready") && this.#announceOffer(),
      this.#stale,
    );
    if (focused && !this.#status.contains(document.activeElement)) focusOn(heading);
  }

  #historyList(): HTMLElement {
    const names = { paid: "Payment received", ran: "Call made", refunded: "Money sent back" };
    return h(
      "ul",
      { class: "rows" },
      ...this.#history.map(({ kind, hash, at }) =>
        h("li", {}, h("a", { href: transactionUrl(hash), target: "_blank", rel: "noopener noreferrer" }, names[kind]), h("span", { class: "meta" }, dateText(BigInt(Math.floor(Date.parse(at) / 1_000))))),
      ),
    );
  }

  #moveButton({ kind, label, outcome }: Move, main: boolean): HTMLElement {
    return actionButton(
      label,
      async (say) => {
        await this.#act(this.#statusError, "This needs an account to pay the small network fee. It can be anyone's.", async (me) => {
          say("Preparing…");
          const prepared = kind === "run" ? await sendrun.buildRun(this.#call, me) : await sendrun.buildTake(this.#call);
          if (outcome !== undefined && "outcome" in prepared && prepared.outcome !== outcome) {
            throw new AccountError("The address changed in the meantime", "Nothing was sent. Read its new state above, then decide.");
          }
          say(account()?.kind === "wallet" ? "Waiting for the wallet…" : "Signing…");
          const signed = await sign(prepared.transaction, me);
          say("Sending…");
          await sendrun.submit(signed);
        });
      },
      main ? "primary" : "secondary",
    );
  }

  #announceOffer(): HTMLElement {
    return h(
      "div",
      { class: "actions between" },
      h("p", { class: "hint" }, "Not announced from this browser: a watcher only finds announced calls."),
      actionButton(
        "Announce the call",
        async (say) => {
          try {
            if ((await announceCall(this.#call, this.#state!.address, say)) !== undefined) this.#showStatus();
          } catch (error) {
            showError(this.#statusError, error);
          }
        },
        "secondary",
      ),
    );
  }

  /** Runs something that needs an account, then reads the address again. */
  async #act(region: HTMLElement, reason: string, action: (me: string) => Promise<void>): Promise<boolean> {
    const me = account();
    if (!me) {
      openAccount(reason);
      return false;
    }
    fill(region);
    try {
      await action(me.address);
      return true;
    } catch (error) {
      const before = this.#state;
      await this.#readState();
      // Whoever triggers first wins: losing that race is not a failure.
      const settled = before?.status === "ready" && this.#state?.status === "done" && !(error instanceof SendrunError && error.code === "TRANSACTION_PENDING");
      if (settled) fill(region, notice("info", "Someone else triggered it first", "The call was made. Nothing more to do."));
      else showError(region, error);
      return false;
    } finally {
      await this.#readState();
    }
  }

  // ---- What the call does

  #showCall(): void {
    const call = this.#call;
    const token = this.#token!;
    const steps = describeSteps(call, this.#interfaces);
    fill(
      this.#what,
      h("h2", {}, "What this address does"),
      h("p", {}, "Money sent to the address can only be used for this call, or go back to the refund address."),
      h(
        "div",
        { class: "panel stack" },
        ...steps.map((step, index) =>
          h(
            "div",
            { class: "stack" },
            steps.length > 1 && h("h3", {}, `Step ${index + 1} of ${steps.length}`),
            h("p", {}, "It calls ", h("strong", { class: "mono" }, step.func), " on ", this.#who(step.to), ", with:"),
            this.#argsTable(step),
            step.auth.length > 0 &&
              h(
                "div",
                { class: "stack" },
                h("p", {}, "The contract may also do this in the name of the paid address, and nothing else:"),
                ...step.auth.map((sub) => h("div", { class: "nested" }, h("p", {}, h("strong", { class: "mono" }, sub.func), " on ", this.#who(sub.to)), this.#argsTable(sub))),
              ),
          ),
        ),
        h(
          "dl",
          { class: "facts" },
          h("dt", {}, call.once ? "Amount" : "Least amount"),
          h("dd", {}, money(call.amount, token)),
          h("dt", {}, "Last moment"),
          h("dd", {}, dateText(call.until)),
          h("dt", {}, "Use"),
          h("dd", {}, call.once ? "Once: a second payment goes to the refund address" : "Permanent: the call can run again each time the address holds enough"),
          h("dt", {}, "Refunds go to"),
          h("dd", { class: "address" }, call.refund),
        ),
      ),
    );
  }

  #who(address: string): HTMLElement {
    const token = this.#token;
    const name = address === SAMPLE_CONTRACT ? "the sample contract of this page" : address === token?.address && token.known ? `the ${token.symbol} token contract` : "the contract";
    return h("span", {}, `${name} `, h("a", { class: "address", href: contractUrl(address), target: "_blank", rel: "noopener noreferrer" }, address));
  }

  #argsTable({ func, args }: DescribedSub): HTMLElement {
    if (args.length === 0) return h("p", {}, "No argument.");
    const token = this.#token!;
    return h(
      "div",
      { class: "table", tabindex: 0, role: "region", "aria-label": `Arguments of ${func}` },
      h(
        "table",
        {},
        h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "Argument"), h("th", { scope: "col" }, "Type"), h("th", { scope: "col" }, "Value"))),
        h(
          "tbody",
          {},
          ...args.map(({ name, type, value }, index) => {
            const amount = type === "i128" && value === String(this.#call.amount) ? ` (${money(this.#call.amount, token)})` : "";
            const known = value === token.address && token.known ? ` (${token.symbol})` : "";
            return h("tr", {}, h("th", { scope: "row" }, name ?? `#${index + 1}`), h("td", {}, h("code", { class: "type" }, type)), h("td", { class: "address" }, `${value}${amount}${known}`));
          }),
        ),
      ),
    );
  }

  // ---- The check

  /** Simulates the call again. `refund` is the address the payer calls theirs. */
  async #verify(refund: string | undefined): Promise<void> {
    fill(this.#check, skeleton("Checking the call: it is simulated again now…", 1));
    fill(this.#pay);
    const stop = slowNotice(this.#check);
    try {
      const review = await sendrun.verifyCall(this.#call, { ...(refund !== undefined && { refund }) });
      this.#review = review;
      this.#confirmed = refund !== undefined && !review.problems.some(({ code }) => code === "REFUND_MISMATCH") ? refund : undefined;
      await this.#nameArguments(review);
      this.#showCall();
      if (review.state) this.#take(review.state);
      this.#showReview(review);
      announce(this.#check.querySelector(".notice-title")!.textContent);
      this.#showPay();
    } catch (error) {
      showError(this.#check, error, actionButton("Check again", () => this.#verify(refund), "secondary"));
    } finally {
      stop();
    }
  }

  /** Reads the interfaces that give the arguments their names. */
  async #nameArguments(review: Verification): Promise<void> {
    const [first] = this.#call.steps;
    if (review.interface && first) this.#interfaces.set(first.to, review.interface);
    const others = this.#call.steps.flatMap((step) => [step.to, ...step.auth.map(({ to }) => to)]).filter((to) => !this.#interfaces.has(to));
    await Promise.all(
      [...new Set(others)].map(async (to) => {
        const found = await sendrun.readInterface(to).catch(() => undefined);
        if (found) this.#interfaces.set(to, found);
      }),
    );
  }

  #showReview({ verdict, problems, warnings }: Verification): void {
    // The refund address has its own step, and its own words.
    const others = problems.filter(({ code }) => code !== "REFUND_MISMATCH");
    const again = h("div", { class: "actions" }, actionButton("Check again", () => this.#verify(this.#confirmed), "secondary"));
    const parts: HTMLElement[] = [];
    const settled = isSettled(others) || (others.length === 0 && this.#state !== undefined && this.#owed() === undefined);
    if (settled) {
      parts.push(notice("info", "Do not pay: this address needs no more money", others.length > 0 ? findings(others) : "Another payment would only go to the refund address."));
    } else if (verdict === "refused" && others.length > 0) {
      parts.push(notice("bad", "Do not pay", findings(others)));
    } else if (verdict === "unchecked") {
      parts.push(notice("warn", "This call could not be checked", findings(others), "It is not known to be dangerous, and nothing says that it is safe. Pay only if you trust who sent you this link.", again));
    } else {
      parts.push(
        notice(
          "info",
          "The call works as described below",
          "It was simulated just now. This does not tell who made the link, or whether it is your invoice: compare the contract, the arguments and the amount with what you expect.",
        ),
      );
    }
    if (warnings.length > 0) parts.push(notice(settled ? "info" : "warn", settled ? "About this call" : "Before you pay", findings(warnings)));
    fill(this.#check, ...parts);
  }

  // ---- Paying

  #showPay(): void {
    const { verdict, problems } = this.#review ?? {};
    if (!verdict || !problems || !this.#state || !this.#token) return;
    const toPay = this.#owed();
    const danger = problems.some(({ code }) => code !== "REFUND_MISMATCH") && verdict === "refused";
    if (toPay === undefined || danger) {
      fill(this.#pay);
      return;
    }
    const heading = h("h2", {}, "How to pay");
    if (this.#confirmed === undefined) fill(this.#pay, heading, this.#refundStep());
    else if (verdict === "unchecked" && !this.#accepted) {
      const go = h("button", { type: "button", class: "secondary", onclick: () => ((this.#accepted = true), this.#showPay()) }, "Show the address without a check");
      fill(this.#pay, heading, h("div", { class: "panel stack" }, h("p", {}, "The call could not be checked. If it fails, the money only comes back after the date."), h("div", { class: "actions" }, go)));
    } else fill(this.#pay, heading, this.#paymentStep(toPay));
  }

  /** The payer writes their own address: reading someone else's proves nothing. */
  #refundStep(): HTMLElement {
    const mine = field("Your own address", input("my-refund", { class: "mono", value: account()?.address ?? "" }), {
      hint: "The address of your wallet, where a refund must arrive. It is compared with the one in this call.",
      check: () => (isAddress(mine.control.value.trim()) ? undefined : INVALID),
    });
    const outcome = h("div", { role: "status" });
    const submit = h("button", { type: "submit", class: "primary" }, "Compare and show the address");
    const form = h(
      "form",
      { class: "panel stack", novalidate: true },
      h("p", {}, "First, make sure that refunds come to you."),
      mine.root,
      !account() && h("div", { class: "actions" }, h("button", { type: "button", class: "secondary", onclick: () => openAccount() }, "Use a wallet or a test account")),
      outcome,
      h("div", { class: "actions" }, submit),
    );
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const address = mine.control.value.trim();
      if (!isAddress(address)) {
        mine.fail(INVALID);
        mine.control.focus();
        return;
      }
      void busy(submit, async (say) => {
        if (address === this.#call.refund) {
          say("Checking again…");
          await this.#verify(address);
          const heading = this.#pay.querySelector("h2");
          if (heading) focusOn(heading);
          return;
        }
        const change = h("button", { type: "button", class: "secondary", onclick: () => this.#refundTo(address) }, "Make an address that refunds me");
        fill(
          outcome,
          notice(
            "warn",
            "Refunds of this address would not come to you",
            `They go to ${this.#call.refund}. If that is not one of your addresses, do not pay this one.`,
            "You can make another address for the same call, with your refund address. Pay only one of the two: the contract alone can refuse a second payment.",
            h("div", { class: "actions" }, change),
          ),
        );
      });
    });
    return form;
  }

  /** The same call with another refund address, which is another address. */
  #refundTo(refund: string): void {
    const call: Call = { ...this.#call, refund };
    location.hash = new URL(callToLink(pageUrl(), call)).hash;
  }

  #paymentStep(toPay: bigint): HTMLElement {
    const token = this.#token!;
    const { address } = this.#state!;
    const amount = money(toPay, token);
    const region = h("div", { role: "status" });
    const me = account();
    // Whoever pays can lose this tab: the call is kept before the money leaves.
    if (!savedCall(address)) saveCall({ link: callToLink(pageUrl(), this.#call), address, title: this.#title.textContent, savedAt: Date.now() });
    const payButton = actionButton(`Pay ${amount}`, async (say) => {
      const paid = await this.#act(region, "Choose the account that pays.", async (from) => {
        say("Preparing…");
        // Someone may have paid since this was shown.
        const now = await sendrun.readState(this.#call);
        if (standing(this.#call, now, token).toPay !== toPay) throw new AccountError("The address changed in the meantime", "Nothing was sent. Read its new state above, then decide.");
        const { transaction } = await sendrun.buildPayment({ token: token.address, from, to: address, amount: toPay });
        say(account()?.kind === "wallet" ? "Waiting for the wallet…" : "Signing…");
        const signed = await sign(transaction, from);
        say("Sending…");
        await sendrun.submit(signed);
      });
      const title = this.#status.querySelector("h2");
      if (paid && title) focusOn(title);
    });
    return h(
      "div",
      { class: "panel stack" },
      h("p", {}, "Send exactly ", h("strong", {}, amount), " to this address, from any wallet that can send to a contract. No memo is needed."),
      h("p", { class: "address strong", id: "paid-address" }, address),
      h("div", { class: "actions" }, copyButton("Copy address", address), copyButton("Copy amount", formatAmount(toPay, token.decimals)), payButton),
      h("p", { class: "hint" }, me ? `Pays from your ${me.kind === "wallet" ? "wallet" : "test account"}. ` : "", "Keep this page open or keep its link: it is needed to trigger the call."),
      region,
    );
  }

  /** For watchers, and for whoever follows the call from somewhere else. */
  #more(): HTMLElement {
    const link = callToLink(pageUrl(), this.#call);
    return h(
      "details",
      {},
      h("summary", {}, "Link and encoded call"),
      h(
        "div",
        { class: "stack" },
        h("p", {}, "The link holds the full call. It works for as long as the address holds money, even when the network has forgotten the announcement."),
        h("div", { class: "actions" }, copyButton("Copy payment link", link), copyButton("Copy encoded call", encodeCall(this.#call))),
      ),
    );
  }
}

const INVALID = "Write a full address of 56 characters, starting with G or C";

/** Listens to account changes for as long as the page is shown. */
function onAccountUntil(signal: AbortSignal, listener: () => void): void {
  onAccount(() => !signal.aborted && listener());
}
