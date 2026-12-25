import type { Transaction } from "@stellar/stellar-sdk";
import {
  callFromLink,
  callToLink,
  describeSteps,
  deriveAddress,
  encodeCall,
  formatAmount,
  SendrunError,
  type Call,
  type CallState,
  type ContractInterface,
  type DescribedSub,
  type Verification,
} from "sendrun";
import { account, onAccount, sign } from "./account.ts";
import { openAccount } from "./account-view.ts";
import { announceCall, ELSEWHERE } from "./create.ts";
import { actionButton, announce, busy, copyButton, fill, focusOn, h, outside } from "./dom.ts";
import { field, input } from "./field.ts";
import { isAddress } from "./form.ts";
import { readHistory, type Happening } from "./history.ts";
import { contractUrl, sendrun, TOKENS, transactionUrl } from "./network.ts";
import { findings, notice, showError, skeleton, slowNotice, slowSteps, WALLET } from "./notice.ts";
import { SAMPLE_CONTRACT } from "./samples.ts";
import { lookUp, send, sentOf, type Sent } from "./send.ts";
import { isPossible, isSettled, standing, type Move, type Standing } from "./standing.ts";
import { readSent, saveCall, savedCall, saveSent } from "./store.ts";
import { AccountError, dateText, isKnownToken, money, ResultUnknown, shorten, strangerName, type Unit } from "./text.ts";

const POLL_MS = 5_000;
/** Money in another token is looked for once in so many readings. */
const STRAY_EVERY = 4;
/** More digits than any amount of the network has: such a token is not honest. */
const MOST_DECIMALS = 38;

/** What a button starts. Only one runs at a time on the page. */
interface Action {
  readonly kind: "pay" | "move";
  readonly reason: string;
  /** Where its result is written, next to its button. */
  readonly message: HTMLElement;
  /** Said once it is made, when nothing else on the page would show it. */
  readonly done?: string;
  /** This is the call itself, not a refund. */
  readonly runs?: true;
  /** Makes the transaction to sign. */
  readonly build: (me: string) => Promise<{ readonly transaction: Transaction }>;
  /** True once the address shows the result, whoever got it there. */
  readonly reached: () => boolean;
}

/** A transaction sent from here whose result does not show yet. */
interface Pending {
  /** The network made it: only the state is late. */
  readonly landed?: true;
  readonly message: HTMLElement;
  readonly sent: Sent;
  readonly kind: Action["kind"];
  readonly reached: () => boolean;
}

interface Stray {
  readonly token: Unit;
  readonly balance: bigint;
}

/** Links the buttons that wait for a payment to the reason. */
const WAIT_ID = "waits-for-payment";

const pageUrl = (): string => location.href.split("#")[0]!;

/**
 * The refund address that the payer wrote on this visit: another link that
 * refunds it needs no second question. Kept in memory only.
 */
let stated: string | undefined;
/** The address just made from a link that refunded someone else. */
let made: string | undefined;

/** The page of one address: read the call, pay it, trigger it, follow it. */
export function payPage(link: string, signal: AbortSignal): HTMLElement[] {
  const back = h("p", { class: "solo" }, h("a", { href: "#" }, "Create another address"));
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

/**
 * Everything on the page follows what the network last answered, except the
 * address: it is computed here from the call, and no server can change it.
 */
class PaymentPage {
  readonly #call: Call;
  readonly #signal: AbortSignal;
  /** Undefined for a call that the factory refuses: it must not be paid. */
  readonly #address: string | undefined;
  readonly #title = h("h1", {}, "Payment");
  readonly #purpose = h("p", { class: "lead" });
  readonly #status = h("div", { class: "stack" }, skeleton("Reading the address…", 2));
  readonly #terms = h("div", {});
  readonly #statusMessage = h("div", { role: "status" });
  readonly #payMessage = h("div", { role: "status" });
  readonly #strayMessage = h("div", { role: "status" });
  readonly #announceMessage = h("div", { role: "status" });
  readonly #stale = h("p", { class: "hint", role: "status" });
  readonly #check = h("section", { class: "stack", "aria-label": "Check" });
  readonly #what = h("div", { class: "stack" });
  readonly #details = h("details", {}, h("summary", {}, "Show details of the call"), this.#what);
  readonly #pay = h("section", { class: "stack", "aria-label": "How to pay" });
  readonly #announcing = h("div", { class: "stack" });
  #token: Unit | undefined;
  /** Name that an unknown token gives itself. */
  #claimed = "";
  #state: CallState | undefined;
  /** The server gave an answer that cannot be true: nothing it says counts. */
  #distrusted = false;
  #stopSlow = (): void => undefined;
  /** Announced from this page, even if the browser keeps nothing. */
  #announced = false;
  #strays: readonly Stray[] = [];
  #readings = 0;
  #review: Verification | undefined;
  #interfaces = new Map<string, ContractInterface>();
  #history: readonly Happening[] = [];
  /** Refund address that the payer said is theirs. */
  #confirmed: string | undefined;
  /** The payer asked to go on without a complete check. */
  #accepted = false;
  /** A transaction is on its way: its button must not come back meanwhile. */
  #acting = false;
  #pending: Pending | undefined;
  /** Transaction that made the call of a permanent address from this page. */
  #ranHere: string | undefined;
  /**
   * A permanent address looks the same before a payment and after the call:
   * only its history tells, and nothing is offered before it is read.
   */
  #unexplained: boolean;
  /** Money left a permanent address, for a reason the history may not give. */
  #emptied = false;
  /** The payer was taken to the address they asked for. */
  #led = false;
  /** The visitor asked to pay a permanent address once more. */
  #again = false;
  /** What the panels show, to leave them alone when nothing changed. */
  #shownStatus = "";
  #shownCheck = "";
  #shownPay = "";

  constructor(call: Call, signal: AbortSignal) {
    this.#call = call;
    this.#signal = signal;
    this.#unexplained = !call.once;
    try {
      this.#address = deriveAddress(call, sendrun.network);
    } catch {
      // The check says why.
    }
    const sent = this.#address === undefined ? undefined : readSent(this.#address);
    if (sent) this.#pending = { sent, kind: "pay", message: this.#payMessage, reached: () => this.#owed() === undefined || this.#state!.status === "ready" };
  }

  elements(back: HTMLElement): HTMLElement[] {
    void this.#start();
    onAccountUntil(this.#signal, () => this.#accountChanged());
    const summary = h("div", { class: "stack" }, h("section", { class: "panel stack", "aria-label": "Status" }, this.#status, this.#terms), this.#check);
    const more = h("div", { class: "stack" }, this.#details, this.#more(), back);
    return [this.#title, this.#purpose, h("div", { class: "columns payment" }, summary, this.#pay, more)];
  }

  async #start(): Promise<void> {
    fill(this.#what, skeleton("Reading the call…", 4));
    this.#token = await this.#readUnit(this.#call.token);
    this.#showTitle();
    this.#showTerms();
    this.#showCall();
    await Promise.all([this.#readState(), this.#verify(this.#knownRefund())]);
    void this.#follow();
  }

  /** How to count a token. One that does not say so honestly is counted raw. */
  async #readUnit(address: string): Promise<Unit> {
    const known = TOKENS.find((token) => token.address === address);
    if (known) return known;
    try {
      const { symbol, decimals } = await sendrun.readToken(address);
      this.#claimed = strangerName(symbol);
      if (Number.isInteger(decimals) && decimals >= 0 && decimals <= MOST_DECIMALS) return { address, symbol: this.#claimed, decimals };
    } catch {
      // Raw units are still exact.
    }
    return { address, symbol: this.#claimed, decimals: 0, raw: true };
  }

  /** Says in one sentence what the link is for, and what happens otherwise. */
  #showTitle(): void {
    const call = this.#call;
    const amount = money(call.amount, this.#token!);
    const owed = !this.#state || (this.#owed() !== undefined && !this.#isRepeat());
    const title = owed ? `Pay ${amount}` : `Payment of ${amount}`;
    if (this.#title.textContent === title) return;
    this.#title.textContent = title;
    document.title = `${title} · Sendrun`;
    const invoice = this.#invoice();
    const aim =
      invoice !== undefined
        ? `to pay invoice ${invoice} on the sample contract`
        : `to call ${call.steps.map(({ func, to }) => `${func} on ${to === SAMPLE_CONTRACT ? "the sample contract" : `contract ${shorten(to)}`}`).join(", then ")}`;
    const otherwise =
      dateText(call.until) === "never"
        ? `It has no end date: only the refund address, ${shorten(call.refund)}, can take the money back.`
        : `If the call has not been made by ${dateText(call.until)}, anyone can send the money back to ${shorten(call.refund)}.`;
    fill(this.#purpose, owed ? "This link asks for " : "This link was made to send ", h("strong", {}, amount), ` ${aim}. `, owed && otherwise);
  }

  /** Invoice number, for the sample contract alone: its meaning is known. */
  #invoice(): bigint | undefined {
    const [step, ...others] = this.#call.steps;
    const id = step?.args[2];
    if (others.length > 0 || step?.to !== SAMPLE_CONTRACT || step.func !== "pay") return undefined;
    return id?.kind === "is" && id.value.type === "scvU64" ? id.value.u64 : undefined;
  }

  /** What must stay in view, whatever is folded. */
  #showTerms(): void {
    const call = this.#call;
    const token = this.#token!;
    const contracts = [...new Set(call.steps.map(({ to }) => to))];
    const link = (address: string) => h("a", { class: "address", href: contractUrl(address), target: "_blank", rel: "noopener noreferrer" }, address);
    fill(
      this.#terms,
      h(
        "dl",
        { class: "facts" },
        h("dt", {}, call.once ? "Amount" : "Least amount"),
        h("dd", {}, money(call.amount, token)),
        !isKnownToken(token.address) && h("dt", {}, "Unknown token"),
        !isKnownToken(token.address) && h("dd", {}, link(token.address)),
        h("dt", {}, contracts.length === 1 ? "Contract" : "Contracts"),
        h("dd", {}, ...contracts.map((to) => h("div", {}, link(to)))),
        h("dt", {}, "Last moment"),
        h("dd", {}, dateText(call.until)),
        h("dt", {}, "Use"),
        h("dd", {}, call.once ? "Once: a second payment goes to the refund address" : "Permanent: the call can run again each time the address holds enough"),
        h("dt", {}, "Refunds go to"),
        h("dd", { class: "address" }, call.refund),
      ),
    );
  }

  /** What is still to pay, undefined if more money would only come back. */
  #owed(): bigint | undefined {
    return this.#state && standing(this.#call, this.#state, this.#token!).toPay;
  }

  /**
   * True once a permanent address was paid or used, until the visitor asks to
   * pay it again: that must be a choice and not a mistake. Before they said
   * where refunds go, there is no address to pay by mistake.
   */
  #isRepeat(): boolean {
    if (this.#call.once || this.#again || !this.#state || this.#confirmed === undefined) return false;
    return this.#state.status === "ready" || (this.#state.status === "open" && (this.#lastRun() !== undefined || this.#emptied));
  }

  /** Transaction of the last call, unless a payment came after it. */
  #lastRun(): string | undefined {
    const last = this.#history.findLast(({ kind }) => kind !== "refunded");
    if (last?.kind === "ran") return last.hash;
    return this.#history.some(({ hash }) => hash === this.#ranHere) ? undefined : this.#ranHere;
  }

  /** The refund address of the call, once the payer is known to own it. */
  #knownRefund(): string | undefined {
    return this.#myRefund() ?? (stated === this.#call.refund ? stated : undefined);
  }

  /** The account in use, when it is the one refunds go to. */
  #myRefund(): string | undefined {
    const me = account()?.address;
    return me === this.#call.refund ? me : undefined;
  }

  #accountChanged(): void {
    // Signing can change the account: what is on its way comes first.
    if (this.#acting) return;
    this.#showStatus();
    const mine = this.#myRefund();
    if (this.#review && this.#confirmed === undefined && mine !== undefined) void this.#verify(mine);
    else this.#showPay();
  }

  // ---- State of the address

  /** @throws SendrunError `NETWORK` if the answer cannot be true: the page then stops */
  async #fetchState(): Promise<CallState> {
    const state = await sendrun.readState(this.#call);
    if (this.#isFalse(state)) throw new SendrunError("NETWORK", "The server gave an impossible answer");
    return state;
  }

  /** What is paid depends on this state: the link alone tells if it can be true. */
  #isFalse(state: CallState): boolean {
    if (state.address !== this.#address) {
      this.#distrust("a wrong address", `It gives ${state.address} for this call instead of ${this.#address}, computed on this page from the link.`);
    } else if (!isPossible(this.#call, state)) {
      this.#distrust("an impossible balance", `It says that the address is "${state.status}" and holds ${state.balance} raw units, for a call of ${this.#call.amount}.`);
    } else return false;
    return true;
  }

  async #readState(): Promise<void> {
    if (this.#distrusted) return;
    try {
      const [state] = await Promise.all([this.#fetchState(), this.#readStrays()]);
      this.#stale.textContent = "";
      this.#take(state);
    } catch (error) {
      if (this.#distrusted) return;
      if (this.#state) this.#stale.textContent = "The testnet server is not answering, so this may be out of date. Trying again…";
      else showError(this.#status, error, actionButton("Read it again", () => this.#readState(), "secondary"));
    }
  }

  /** Such a server lies or is broken: stop everything. */
  #distrust(what: string, reason: string): void {
    const title = `Do not pay: the server gave ${what}`;
    this.#distrusted = true;
    this.#stopSlow();
    this.#state = undefined;
    fill(this.#pay);
    fill(this.#check);
    fill(
      this.#status,
      h("h2", {}, title),
      notice("bad", "Its answers cannot be trusted", reason, "Reload the page later, or use another network connection."),
    );
    announce(title);
  }

  /** Looks for XLM or USDC sent by mistake to an address that expects another token. */
  async #readStrays(): Promise<void> {
    if (this.#address === undefined || this.#readings++ % STRAY_EVERY !== 0) return;
    const others = TOKENS.filter(({ address }) => address !== this.#call.token);
    const found = await Promise.all(others.map(async (token) => ({ token, balance: await sendrun.readBalance(token.address, this.#address!).catch(() => this.#strays.find((stray) => stray.token === token)?.balance ?? 0n) })));
    this.#strays = found.filter(({ balance }) => balance > 0n);
  }

  /** Shows a new state, and only touches the page if something moved. */
  #take(state: CallState): void {
    const before = this.#state;
    this.#state = state;
    if (this.#pending && this.#isOver(this.#pending)) this.#forget();
    if (before && (before.balance !== state.balance || before.status !== state.status)) {
      this.#again = false;
      if (!this.#call.once) {
        this.#emptied = state.balance < before.balance && !this.#acting;
        this.#unexplained = this.#emptied;
      }
      if (!this.#unexplained) announce(this.#headline(standing(this.#call, state, this.#token!)));
      // An earlier failure says nothing about the new state.
      if (!this.#acting) fill(this.#statusMessage);
      if (!this.#acting) fill(this.#payMessage);
      this.#draw();
      void this.#readTraces();
    } else {
      this.#draw();
      if (!before) void this.#readTraces();
    }
  }

  /** Draws all that depends on the state, unless a transaction is on its way. */
  #draw(): void {
    if (this.#acting || this.#distrusted || this.#unexplained || !this.#state) return;
    this.#showTitle();
    this.#showStatus();
    if (this.#review) this.#showReview(this.#review);
    this.#showPay();
  }

  /** Reads again every few seconds, except while nobody looks. */
  async #follow(): Promise<void> {
    while (!this.#signal.aborted && !this.#distrusted) {
      if (this.#pending && !this.#acting) await this.#resolve();
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      if (this.#signal.aborted) return;
      if (!document.hidden && !this.#acting) await this.#readState();
    }
  }

  /** Transactions to link to. */
  async #readTraces(): Promise<void> {
    const history = await readHistory(this.#call, this.#address!).catch(() => undefined);
    if (history) this.#history = history;
    const explained = this.#unexplained;
    this.#unexplained = false;
    if (explained && this.#emptied && this.#state && !this.#acting) announce(this.#headline(standing(this.#call, this.#state, this.#token!)));
    this.#draw();
  }

  /** What the visitor came for. The sample contract takes any token: only real money pays an invoice. */
  #headline({ tone, title }: Standing): string {
    if (this.#state!.status === "open" && this.#lastRun() !== undefined) return "Call made";
    const invoice = this.#invoice();
    return tone === "done" && this.#state!.balance === 0n && invoice !== undefined && isKnownToken(this.#call.token) ? `Invoice ${invoice} is paid` : title;
  }

  #showStatus(): void {
    if (!this.#state || !this.#token || this.#acting || this.#distrusted || this.#unexplained) return;
    const me = account()?.address;
    const view = standing(this.#call, this.#state, this.#token, me);
    const last = this.#lastRun();
    const waiting = this.#pending?.kind === "move";
    const announced = this.#announced || savedCall(this.#address!)?.announced !== undefined;
    const strays = this.#strays.map(({ token, balance }) => [token.address, String(balance)]);
    const elsewhere = this.#state.status === "open" && this.#isShared();
    const blocked = this.#pending !== undefined && !waiting && (view.moves.length > 0 || (strays.length > 0 && this.#myRefund() !== undefined));
    const shown = JSON.stringify([view.title, view.text, view.moves, last, this.#history, announced, strays, me, waiting, this.#pending?.landed, elsewhere, blocked]);
    if (shown === this.#shownStatus) return;
    this.#shownStatus = shown;
    const heading = h("h2", {}, this.#headline(view));
    const reopened = last !== undefined && this.#state.status === "open";
    const proof = this.#state.status === "done" ? this.#history.findLast(({ kind }) => kind === "ran")?.hash : reopened ? last : undefined;
    const moves = waiting ? [] : view.moves;
    refill(
      this.#status,
      heading,
      h(
        "div",
        { class: `standing ${reopened ? "done" : view.tone}` },
        heading,
        proof !== undefined && h("p", { class: "solo" }, outside(transactionUrl(proof), "View the transaction that made the call")),
        reopened && h("p", {}, "This address is permanent: it is now ready for another payment."),
        // The sentence at the top already says what happens without a payment.
        (this.#state.status !== "open" || this.#state.balance > 0n) && h("p", {}, reopened && `${view.title}. `, view.text),
      ),
      elsewhere && h("p", { class: "hint" }, `If you sent this link to someone: ${ELSEWHERE}`),
      waiting && this.#pendingNotice(),
      moves.length > 0 && h("div", { class: "actions" }, ...moves.map((move, index) => this.#moveButton(move, index === 0))),
      blocked && h("p", { class: "hint", id: WAIT_ID }, "Wait for the result of your payment first: this page is still looking for it."),
      this.#statusMessage,
      ...(waiting ? [] : this.#strays.map((stray) => this.#strayNotice(stray))),
      this.#strayMessage,
      this.#history.length > 0 && this.#historyList(),
      (this.#history.length > 0 || this.#state.status !== "open" || this.#state.balance > 0n) && h("p", { class: "solo" }, outside(contractUrl(this.#address!), "View the address in the explorer")),
      this.#stale,
    );
    const useful = this.#state.status === "open" || this.#state.status === "ready";
    refill(this.#announcing, this.#announceMessage, useful && !announced && this.#announceOffer(), this.#announceMessage);
  }

  /** This may be the link of a merchant, whose payers pay other addresses. */
  #isShared(): boolean {
    const saved = savedCall(this.#address!);
    return (saved !== undefined || this.#myRefund() !== undefined) && saved?.replaces === undefined && made !== this.#address;
  }

  /** Money in another token than the payment: its refund address can take it back. */
  #strayNotice({ token, balance }: Stray): HTMLElement {
    const { refund } = this.#call;
    const held = money(balance, token);
    const mine = this.#myRefund() !== undefined;
    const isContract = refund.startsWith("C");
    return notice(
      "warn",
      `The address also holds ${held}`,
      isContract
        ? "This is not what the link asks for, so it does not count as the payment. The refund address is a contract: it has to take this money back itself."
        : `This is not what the link asks for, so it does not count as the payment. Only the refund address, ${shorten(refund)}, can take it back.`,
      !isContract &&
        h(
          "div",
          { class: "actions" },
          mine
            ? this.#moveButton({ kind: "take", label: `Take back ${held}`, token: token.address }, false)
            : h("button", { type: "button", class: "secondary", onclick: () => openAccount(`Use the account ${shorten(refund)} to take this money back.`) }, "Use the refund account"),
        ),
    );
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

  #moveButton({ kind, label, outcome, token }: Move, main: boolean): HTMLElement {
    const before = this.#state!.balance;
    if (this.#pending) {
      // One transaction at a time: a second one could take its place on the network.
      return h("button", { type: "button", class: main ? "primary" : "secondary", "data-key": `${kind} ${token ?? ""}`, "aria-disabled": "true", "aria-describedby": WAIT_ID }, label);
    }
    const button = actionButton(
      label,
      (say) =>
        this.#act(say, {
          kind: "move",
          message: token === undefined ? this.#statusMessage : this.#strayMessage,
          ...(token !== undefined && { done: "The money was taken back" }),
          ...(outcome === "ran" && { runs: true }),
          reason: "This needs an account to pay the small network fee. It can be anyone's.",
          build: async (me) => {
            if (kind === "take") return sendrun.buildTake(this.#call, token);
            const prepared = await sendrun.buildRun(this.#call, me);
            if (prepared.outcome !== outcome) throw new AccountError("The address changed in the meantime", "Nothing was sent. Read its new state above, then decide.");
            return prepared;
          },
          reached: () =>
            token !== undefined ? !this.#strays.some((stray) => stray.token.address === token) : this.#state!.balance < before || (outcome === "ran" && this.#state!.status === "done"),
        }),
      main ? "primary" : "secondary",
    );
    button.dataset.key = `${kind} ${token ?? ""}`;
    return button;
  }

  #announceOffer(): HTMLElement {
    const button = actionButton(
      "Announce the call",
      async (say) => {
        if (this.#acting) return;
        this.#lock();
        try {
          if ((await announceCall(this.#call, this.#address!, say, this.#announceMessage)) !== undefined) this.#announced = true;
        } finally {
          this.#unlock();
        }
      },
      "secondary",
    );
    button.dataset.key = "announce";
    return h("div", { class: "actions between" }, h("p", { class: "hint" }, "Not announced from this browser: a watcher only finds announced calls."), button);
  }

  /** Nothing else can start, and no button is drawn again, until `#unlock`. */
  #lock(): void {
    this.#acting = true;
    for (const button of document.querySelectorAll("main [data-key]")) button.setAttribute("aria-disabled", "true");
  }

  #unlock(): void {
    this.#acting = false;
    this.#shownStatus = "";
    this.#shownPay = "";
    this.#draw();
  }

  /**
   * Builds, signs and sends one transaction. The buttons stay as they are until
   * its result is known, and nothing else can start meanwhile.
   */
  async #act(tell: (text: string) => void, { kind, reason, message, done, runs, build, reached }: Action): Promise<void> {
    if (this.#acting || this.#pending) return;
    const me = account();
    if (!me) {
      openAccount(reason);
      return;
    }
    // Another tab may have paid since this one was opened.
    const earlier = kind === "pay" ? readSent(this.#address!) : undefined;
    if (earlier) {
      this.#pending = { sent: earlier, kind, message, reached };
      this.#draw();
      return;
    }
    this.#lock();
    for (const region of [this.#statusMessage, this.#payMessage, this.#strayMessage]) fill(region);
    const address = this.#address!;
    const { say, stop } = slowSteps(message, tell);
    try {
      say("Preparing…");
      const { transaction } = await build(me.address);
      say(me.kind === "wallet" ? WALLET : "Signing…");
      const signed = await sign(transaction, me.address);
      const sent = sentOf(signed);
      say("Sending…");
      // Remembered before it leaves: this page can be closed at any moment.
      if (kind === "pay") saveSent(address, sent);
      try {
        await send(signed);
      } catch (error) {
        if (error instanceof ResultUnknown) this.#pending = { sent, kind, message, reached };
        else if (kind === "pay") saveSent(address, null);
        throw error;
      }
      stop();
      if (runs) this.#ranHere = sent.hash;
      await this.#settle(reached);
      if (!this.#state) return;
      if (!reached()) {
        // The network has it, this server does not show it yet.
        this.#pending = { sent, kind, message, reached, landed: true };
        return;
      }
      if (kind === "pay") saveSent(address, null);
      if (done !== undefined) fill(message, notice("good", done, outside(transactionUrl(sent.hash), "View the transaction")));
    } catch (error) {
      stop();
      await this.#settle(reached, 1);
      // Whoever comes first wins: losing that race is not a failure.
      if (this.#state && (this.#pending ? this.#isOver(this.#pending) : reached())) {
        this.#forget();
        fill(message, notice("info", "Already done", kind === "pay" ? "The address has received the full amount. Nothing more to pay." : "The result is shown above. Nothing more to do."));
      } else if (!this.#pending) showError(message, error);
    } finally {
      this.#unlock();
    }
  }

  /** Reads the state until it shows a result: a server can be a little behind. */
  async #settle(reached: () => boolean, tries = 5): Promise<void> {
    for (let attempt = 0; attempt < tries; attempt++) {
      if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 1_500));
      this.#readings = 0;
      await this.#readState();
      if (this.#state && reached()) return;
    }
  }

  /**
   * True when nothing is left to look up. A one-time address needs the money
   * once, whoever sent it. A permanent one may hold the money of someone else:
   * there, only the transaction itself tells that a payment was made.
   */
  #isOver({ kind, landed, reached }: Pending): boolean {
    return (kind !== "pay" || this.#call.once || landed === true) && reached();
  }

  /** Stops waiting for a transaction, and says why. */
  #forget(...content: HTMLElement[]): void {
    if (!this.#pending) return;
    if (this.#pending.kind === "pay") saveSent(this.#address!, null);
    fill(this.#pending.message, ...content);
    this.#pending = undefined;
  }

  /** Learns from the chain what became of a transaction without an answer. */
  async #resolve(): Promise<void> {
    const pending = this.#pending;
    if (!pending || this.#acting) return;
    const { sent, kind, reached } = pending;
    const link = outside(transactionUrl(sent.hash), "View the transaction");
    const result = pending.landed ? "landed" : await lookUp(sent);
    if (this.#pending !== pending || this.#acting) return;
    if (result === "landed") {
      if (!pending.landed) this.#pending = { ...pending, landed: true };
      await this.#settle(reached, 2);
      // Not for ever: money that landed can have been used or taken back since.
      if (this.#pending && Date.now() / 1_000 > sent.expires) this.#forget(notice("info", `Your ${kind === "pay" ? "payment" : "transaction"} was made`, "If the address does not show it, look at the transaction before you send another one.", link));
    } else if (result === "failed") {
      this.#forget(notice("bad", "The transaction failed", "Nothing moved except a small fee. You can try again.", link));
    } else if (result === "never") {
      this.#forget(notice("info", "The transaction was never made", "The network did not receive it in time, and can no longer accept it. You can try again."));
    } else if (result === "forgotten") {
      this.#forget(notice("warn", "The result is still unknown", "It is too old for this server, which cannot tell if it was made. Look at it in the explorer before you send another one.", link));
    } else {
      return;
    }
    this.#draw();
  }

  #pendingNotice(): HTMLElement {
    const { sent, kind, landed } = this.#pending!;
    const what = kind === "pay" ? "payment" : "transaction";
    if (landed) {
      return notice("info", `Your ${what} landed`, "The server does not show it at the address yet. This page keeps reading: do not send it again.", h("p", {}, outside(transactionUrl(sent.hash), "View the transaction")));
    }
    const button = actionButton(
      "Look it up now",
      async (say) => {
        say("Looking it up…");
        await Promise.all([this.#resolve(), new Promise((resolve) => setTimeout(resolve, 500))]);
      },
      "secondary",
    );
    button.dataset.key = "look";
    return notice(
      "warn",
      "The result is unknown",
      `The ${what} may have been sent, but the server gave no answer. This page keeps looking for it on the network${kind === "pay" ? ", and does not offer to pay again until it knows" : ""}.`,
      h("p", {}, outside(transactionUrl(sent.hash), "View the transaction")),
      h("div", { class: "actions" }, button),
    );
  }

  // ---- What the call does

  #showCall(): void {
    const steps = describeSteps(this.#call, this.#interfaces);
    fill(
      this.#what,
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
      ),
    );
  }

  #who(address: string): HTMLElement {
    const known = TOKENS.find((token) => token.address === address);
    const name = address === SAMPLE_CONTRACT ? "the sample contract of this page" : known ? `the ${known.symbol} token contract` : "the contract";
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
            const known = TOKENS.find(({ address }) => address === value);
            return h("tr", {}, h("th", { scope: "row" }, name ?? `#${index + 1}`), h("td", {}, h("code", { class: "type" }, type)), h("td", { class: "address" }, `${value}${amount}${known ? ` (${known.symbol})` : ""}`));
          }),
        ),
      ),
    );
  }

  // ---- The check

  /** Simulates the call again. `refund` is the address the payer calls theirs. */
  async #verify(refund: string | undefined): Promise<void> {
    if (this.#distrusted) return;
    fill(this.#check, skeleton("Checking the call: it is simulated again now…", 1));
    fill(this.#pay);
    this.#review = undefined;
    this.#shownCheck = "";
    this.#shownPay = "";
    this.#stopSlow = slowNotice(this.#check);
    try {
      const review = await sendrun.verifyCall(this.#call, { ...(refund !== undefined && { refund }) });
      this.#review = review;
      this.#confirmed = refund !== undefined && !review.problems.some(({ code }) => code === "REFUND_MISMATCH") ? refund : undefined;
      await this.#nameArguments(review);
      this.#showCall();
      // Folded for whoever trusts the check: without one, it is all there is.
      if (review.verdict !== "accepted" && !isSettled(review.problems) && !review.problems.every(({ code }) => code === "REFUND_MISMATCH")) this.#details.open = true;
      const mismatch = review.problems.find(({ code }) => code === "ADDRESS_MISMATCH");
      if (mismatch) this.#distrust("a wrong address", mismatch.message);
      if (this.#distrusted || (review.state && this.#isFalse(review.state))) return;
      if (review.state) this.#take(review.state);
      this.#showReview(review);
      const result = this.#check.querySelector(".notice-title");
      if (result) announce(result.textContent);
      this.#showPay();
    } catch (error) {
      if (!this.#distrusted) showError(this.#check, error, actionButton("Check again", () => this.#verify(refund), "secondary"));
    } finally {
      this.#stopSlow();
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

  /** True when the payer is asked where refunds go, before they see an address. */
  #asksRefund({ verdict, problems }: Verification): boolean {
    return this.#confirmed === undefined && this.#pending?.kind !== "pay" && this.#address !== undefined && this.#owed() !== undefined && !isDanger(verdict, problems);
  }

  #showReview(review: Verification): void {
    const { verdict, problems } = review;
    // It says to answer that question: without it, there is nothing to pay or to answer.
    const warnings = review.warnings.filter(({ code }) => code !== "REFUND_NOT_CONFIRMED" || this.#asksRefund(review));
    // The refund address has its own step, and its own words.
    const others = problems.filter(({ code }) => code !== "REFUND_MISMATCH");
    const settled = isSettled(others) || (others.length === 0 && this.#state !== undefined && this.#owed() === undefined);
    const made = this.#state?.status === "done";
    const shown = JSON.stringify([verdict, others, warnings, settled, made]);
    if (shown === this.#shownCheck) return;
    this.#shownCheck = shown;
    if (made) {
      // The call is over, and the status says not to pay again.
      fill(this.#check, h("details", {}, h("summary", {}, "Show the checks of the call"), findings([...others, ...warnings])));
      return;
    }
    const again = h("div", { class: "actions" }, actionButton("Check again", () => this.#verify(this.#confirmed), "secondary"));
    const parts: HTMLElement[] = [];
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
          "The call works, simulated just now",
          "This does not tell who made the link, or whether it is your invoice: compare the contract and the amount with what you expect.",
        ),
      );
    }
    if (warnings.length > 0) parts.push(notice(settled ? "info" : "warn", settled ? "About this call" : "Before you pay", findings(warnings)));
    fill(this.#check, ...parts);
  }

  // ---- Paying

  #showPay(): void {
    const { verdict, problems } = this.#review ?? {};
    if (!verdict || !problems || !this.#state || !this.#token || this.#acting || this.#distrusted || this.#unexplained) return;
    const toPay = this.#owed();
    const danger = isDanger(verdict, problems);
    const pending = this.#pending?.kind === "pay";
    // Drawing again would lose what is being typed.
    const repeat = this.#isRepeat();
    // What is said before another payment depends on whether the call was made.
    const shown = JSON.stringify([verdict, String(toPay), danger, pending, this.#pending?.landed, this.#confirmed, this.#accepted, repeat && this.#state.status, account()]);
    if (shown === this.#shownPay) return;
    this.#shownPay = shown;
    const heading = h("h2", {}, "How to pay");
    if (pending) refill(this.#pay, heading, heading, this.#pendingNotice());
    else if (toPay === undefined || danger || this.#address === undefined) fill(this.#pay, this.#payMessage);
    else if (repeat) {
      const title = h("h2", {}, "Another payment");
      refill(this.#pay, title, title, this.#repeatStep(), this.#payMessage);
    }
    else if (this.#confirmed === undefined) refill(this.#pay, heading, heading, this.#tokenWarning(), this.#refundStep(), this.#payMessage);
    else if (verdict === "unchecked" && !this.#accepted) {
      const go = h("button", { type: "button", class: "secondary", onclick: () => ((this.#accepted = true), this.#showPay()) }, "Show the address without a check");
      refill(
        this.#pay,
        heading,
        heading,
        this.#tokenWarning(),
        h("div", { class: "panel stack" }, h("p", {}, "The call could not be checked. If it fails, the money only comes back after the date."), h("div", { class: "actions" }, go)),
        this.#payMessage,
      );
    } else refill(this.#pay, heading, heading, this.#tokenWarning(), this.#paymentStep(toPay), this.#payMessage);
    // The payer asked for this address: take them to it once, unless they moved on.
    const step = this.#pay.querySelector("h2");
    if (made !== undefined && made === this.#address && step && !this.#led) {
      this.#led = true;
      if (document.activeElement === this.#title || document.activeElement === document.body) focusOn(step, "start");
    }
  }

  /** Right where the money leaves: a familiar name would cost real money. */
  #tokenWarning(): HTMLElement | false {
    const token = this.#token!;
    if (isKnownToken(token.address)) return false;
    return notice(
      "warn",
      "This is not the real XLM or USDC",
      h("p", {}, "The link asks for an unknown token, whose contract is ", h("span", { class: "address" }, token.address), "."),
      this.#claimed !== "" && `It calls itself "${this.#claimed}", but anyone can choose any name.`,
      "XLM or USDC sent to this address does not pay the call: only the refund address could take it back.",
    );
  }

  /** Whoever just paid must not find the same button again. */
  #repeatStep(): HTMLElement {
    const show = (): void => {
      this.#again = true;
      this.#showTitle();
      this.#showPay();
      const heading = this.#pay.querySelector("h2");
      if (heading) focusOn(heading);
    };
    return h(
      "div",
      { class: "panel stack" },
      h("p", {}, this.#state!.status === "ready" ? "This address has received enough for one call. Another payment is for one more call." : "Already paid? You have nothing more to do. Another payment is for one more call."),
      h("div", { class: "actions" }, h("button", { type: "button", class: "secondary", onclick: show }, "Prepare another payment")),
    );
  }

  /**
   * Asks once where refunds go. The answer is the payer's own: showing them
   * someone else's address to approve proves nothing.
   */
  #refundStep(): HTMLElement {
    const { balance } = this.#state!;
    const mine = field("Where should a refund go?", input("my-refund", { class: "mono", value: account()?.address ?? "" }), {
      hint: `Write an address of your own, not the deposit address of an exchange: it often needs a memo, which a refund does not carry. The money can go back there if the call fails${this.#call.once ? ", or if you pay too late, too much or twice" : ""}.`,
      check: () => (isAddress(mine.control.value.trim()) ? undefined : INVALID),
    });
    const submit = h("button", { type: "submit", class: "primary" }, "Show the address to pay");
    const form = h(
      "form",
      { class: "panel stack", novalidate: true },
      mine.root,
      !account() && h("div", { class: "actions" }, h("button", { type: "button", class: "secondary", onclick: () => openAccount() }, "Use a wallet or a test account")),
      balance > 0n && h("p", {}, `The address of this link already holds ${money(balance, this.#token!)}. With another refund address, you get a new address and pay the full amount there.`),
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
        stated = address;
        if (address !== this.#call.refund) return this.#refundTo(address);
        say("Checking again…");
        await this.#verify(address);
        const heading = this.#pay.querySelector("h2");
        if (heading) focusOn(heading);
      });
    });
    return form;
  }

  /**
   * The same call with the payer's refund address, which is another address.
   * Its page checks it again before it shows it.
   */
  #refundTo(refund: string): void {
    const call: Call = { ...this.#call, refund };
    const link = callToLink(pageUrl(), call);
    try {
      made = deriveAddress(call, sendrun.network);
      // Kept before anyone can pay it: without the call, the money is stuck.
      if (!savedCall(made)) saveCall({ link, address: made, title: this.#title.textContent, savedAt: Date.now(), ...(this.#address !== undefined && { replaces: this.#address }) });
    } catch {
      // Its page says why it has no address.
    }
    location.hash = new URL(link).hash;
  }

  /** Two addresses now exist for one order: only this one refunds the payer. */
  #madeNotice(): HTMLElement | false {
    const mine = savedCall(this.#address!);
    if (made !== this.#address && mine?.replaces === undefined) return false;
    return notice(
      "info",
      "This address was made for you",
      `Same call as the link you received, with refunds to ${shorten(this.#call.refund)}. Pay only this address: if both are paid, only the contract can refuse the second payment.`,
      !this.#announced && mine?.announced === undefined && "After you pay, trigger the call here. For a watcher to find it, announce it first, under \"Link and encoded call\".",
    );
  }

  #paymentStep(toPay: bigint): HTMLElement {
    const token = this.#token!;
    const address = this.#address!;
    const amount = money(toPay, token);
    const me = account();
    // Whoever pays can lose this tab: the call is kept before the money leaves.
    const kept = savedCall(address) !== undefined || saveCall({ link: callToLink(pageUrl(), this.#call), address, title: this.#title.textContent, savedAt: Date.now() });
    const before = this.#state!.balance;
    const payButton = actionButton(`Pay ${amount}`, async (say) => {
      await this.#act(say, {
        kind: "pay",
        message: this.#payMessage,
        reason: "Choose the account that pays.",
        build: async (from) => {
          // Someone may have paid since this was shown.
          const now = await this.#fetchState();
          if (standing(this.#call, now, token).toPay !== toPay) throw new AccountError("The address changed in the meantime", "Nothing was sent. Read its new state, then decide.");
          try {
            return await sendrun.buildPayment({ token: token.address, from, to: address, amount: toPay });
          } catch (error) {
            if (!(error instanceof SendrunError) || error.code !== "TARGET_FAILED") throw error;
            throw new AccountError("The token refused this payment", `Nothing was sent. Check that your account holds more than ${amount}, then try again.`, error.message);
          }
        },
        reached: () => this.#owed() === undefined || this.#state!.balance >= before + toPay,
      });
      const title = this.#status.querySelector("h2");
      if (title && this.#state && (this.#owed() === undefined || this.#isRepeat())) focusOn(title);
    });
    payButton.dataset.key = "pay";
    return h(
      "div",
      { class: "panel stack" },
      this.#madeNotice(),
      h("p", {}, "Send exactly ", h("strong", {}, amount), " to this address, from any wallet that can send to a contract. No memo is needed."),
      h("p", { class: "address strong", id: "paid-address" }, address),
      h("div", { class: "actions" }, payButton, copyButton("Copy address", address), copyButton("Copy amount", formatAmount(toPay, token.decimals))),
      h("p", { class: "hint" }, me ? `Pays from your ${me.kind === "wallet" ? "wallet" : "test account"}. ` : "", "Keep this page open or keep its link: it is needed to trigger the call."),
      !kept && notice("warn", "This browser cannot keep the link", "Copy it before you pay, under \"Link and encoded call\": it is needed to trigger the call or the refund."),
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
        this.#announcing,
      ),
    );
  }
}

/** The refund address alone is no danger: the payer can give their own. */
const isDanger = (verdict: Verification["verdict"], problems: Verification["problems"]): boolean =>
  verdict === "refused" && problems.some(({ code }) => code !== "REFUND_MISMATCH");

/**
 * Replaces the content of a panel that may have focus, and gives it to the
 * same button in the new content, or else to its title.
 */
function refill(panel: HTMLElement, heading: HTMLElement, ...children: Parameters<typeof fill>[1][]): void {
  const active = document.activeElement;
  const key = panel.contains(active) && active instanceof HTMLElement ? (active.dataset.key ?? "") : undefined;
  fill(panel, ...children);
  if (key === undefined || panel.contains(document.activeElement)) return;
  const same = key === "" ? undefined : [...panel.querySelectorAll<HTMLElement>("[data-key]")].find((element) => element.dataset.key === key);
  if (same) same.focus({ preventScroll: true });
  else focusOn(heading);
}

const INVALID = "Write a full address of 56 characters, starting with G or C";

/** Listens to account changes for as long as the page is shown. */
function onAccountUntil(signal: AbortSignal, listener: () => void): void {
  onAccount(() => !signal.aborted && listener());
}
