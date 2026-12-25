import { callFromLink, deriveAddress, SendrunError, type Call, type CallState, type Verification } from "sendrun";
import { account, onAccount } from "./account.ts";
import { actionButton, announce, fill, focusOn, h, outside, refill } from "./dom.ts";
import { contractUrl, sendrun, transactionUrl } from "./network.ts";
import { findings, notice, showError, skeleton, slowNotice } from "./notice.ts";
import { callDetails, callTerms, contractLinks, linkDetails, purposeOf } from "./pay/call.ts";
import { checkResult, isDanger } from "./pay/check.ts";
import { Reading } from "./pay/reading.ts";
import { isMade, isPayersOwn, knownRefund, myRefund, refundStep } from "./pay/refund.ts";
import { paymentStep, repeatStep, tokenWarning } from "./pay/payment.ts";
import { announceOffer, historyList, moveButton, strayNotice, traces, WAIT_ID, waitReason } from "./pay/status.ts";
import { Transactions } from "./pay/transactions.ts";
import { isSettled, standing, type Move } from "./standing.ts";
import { readSent, savedCall } from "./store.ts";
import { money } from "./text.ts";

const POLL_MS = 5_000;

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
  readonly #reading: Reading;
  readonly #transactions: Transactions;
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
  #stopSlow = (): void => undefined;
  /** Announced from this page, even if the browser keeps nothing. */
  #announced = false;
  #review: Verification | undefined;
  /** Last known answer: checking again, or a server that is down, does not change it. */
  #callFails = false;
  /** Refund address that the payer said is theirs. */
  #confirmed: string | undefined;
  /** The payer asked to go on without a complete check. */
  #accepted = false;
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
    let address: string | undefined;
    try {
      address = deriveAddress(call, sendrun.network);
    } catch {
      // The check says why.
    }
    this.#reading = new Reading(call, address, (what, reason) => this.#distrust(what, reason));
    this.#transactions = new Transactions(this.#reading, {
      messages: [this.#statusMessage, this.#payMessage, this.#strayMessage],
      readState: () => this.#readState(),
      draw: () => this.#draw(),
      redraw: () => this.#redraw(),
    });
    const sent = address === undefined ? undefined : readSent(address);
    if (sent) this.#transactions.pending = { sent, kind: "pay", message: this.#payMessage, reached: () => this.#reading.owed() === undefined || this.#reading.state!.status === "ready" };
  }

  elements(back: HTMLElement): HTMLElement[] {
    void this.#start();
    onAccountUntil(this.#signal, () => this.#accountChanged());
    const summary = h("div", { class: "stack" }, h("section", { class: "panel stack", "aria-label": "Status" }, this.#status, this.#terms), this.#check);
    const more = h("div", { class: "stack" }, this.#details, linkDetails(this.#call, this.#announcing), back);
    return [this.#title, this.#purpose, h("div", { class: "columns payment" }, summary, this.#pay, more)];
  }

  async #start(): Promise<void> {
    fill(this.#what, skeleton("Reading the call…", 4));
    this.#reading.token = await this.#reading.readUnit(this.#call.token);
    this.#showTitle();
    fill(this.#terms, callTerms(this.#call, this.#reading.token));
    this.#showCall();
    await Promise.all([this.#readState(), this.#verify(knownRefund(this.#call))]);
    void this.#follow();
  }

  /** Says in one sentence what the link is for, and what happens otherwise. */
  #showTitle(): void {
    const call = this.#call;
    const amount = money(call.amount, this.#reading.token!);
    const owed = !this.#reading.state || (this.#reading.owed() !== undefined && !this.#isRepeat() && !this.#fails());
    const title = owed ? `Pay ${amount}` : `Payment of ${amount}`;
    if (this.#title.textContent === title) return;
    this.#title.textContent = title;
    document.title = `${title} · Sendrun`;
    fill(this.#purpose, ...purposeOf(call, amount, owed));
  }

  /**
   * True once a permanent address was paid or used, until the visitor asks to
   * pay it again: that must be a choice and not a mistake. Before they said
   * where refunds go, there is no address to pay by mistake.
   */
  #isRepeat(): boolean {
    if (this.#call.once || this.#again || !this.#reading.state || this.#confirmed === undefined) return false;
    return this.#reading.state.status === "ready" || (this.#reading.state.status === "open" && (this.#reading.lastRun() !== undefined || this.#reading.emptied));
  }

  /** True when the call fails now and the address waits for money: nobody should send any. */
  #fails(): boolean {
    return this.#callFails && this.#reading.state?.status === "open";
  }

  #accountChanged(): void {
    // Signing can change the account: what is on its way comes first.
    if (this.#transactions.acting) return;
    this.#showStatus();
    const mine = myRefund(this.#call);
    if (this.#review && this.#confirmed === undefined && mine !== undefined) void this.#verify(mine);
    else this.#showPay();
  }

  // ---- State of the address

  async #readState(): Promise<void> {
    if (this.#reading.distrusted) return;
    try {
      const [state] = await Promise.all([this.#reading.fetchState(), this.#reading.readStrays()]);
      this.#stale.textContent = "";
      this.#take(state);
    } catch (error) {
      if (this.#reading.distrusted) return;
      if (this.#reading.state) this.#stale.textContent = "The testnet server is not answering, so this may be out of date. Trying again…";
      else showError(this.#status, error, actionButton("Read it again", () => this.#readState(), "secondary"));
    }
  }

  /** Such a server lies or is broken: stop everything. */
  #distrust(what: string, reason: string): void {
    const title = `Do not pay: the server gave ${what}`;
    this.#stopSlow();
    this.#reading.distrust();
    fill(this.#pay);
    fill(this.#check);
    fill(
      this.#status,
      h("h2", {}, title),
      notice("bad", "Its answers cannot be trusted", reason, "Reload the page later, or use another network connection."),
    );
    announce(title);
  }

  /** Shows a new state, and only touches the page if something moved. */
  #take(state: CallState): void {
    const before = this.#reading.state;
    const moved = this.#reading.take(state, this.#transactions.acting);
    if (this.#transactions.pending && this.#transactions.isOver(this.#transactions.pending)) this.#transactions.forget();
    if (moved) {
      this.#again = false;
      if (!this.#reading.unexplained) announce(this.#reading.headline(standing(this.#call, state, this.#reading.token!)));
      // An earlier failure says nothing about the new state.
      if (!this.#transactions.acting) fill(this.#statusMessage);
      if (!this.#transactions.acting) fill(this.#payMessage);
      this.#draw();
      void this.#readTraces();
    } else {
      this.#draw();
      if (!before) void this.#readTraces();
    }
  }

  /** Draws all that depends on the state, unless a transaction is on its way. */
  #draw(): void {
    if (this.#transactions.acting || this.#reading.distrusted || this.#reading.unexplained || !this.#reading.state) return;
    this.#showTitle();
    this.#showStatus();
    if (this.#review) this.#showReview(this.#review);
    this.#showPay();
  }

  /** Reads again every few seconds, except while nobody looks. */
  async #follow(): Promise<void> {
    while (!this.#signal.aborted && !this.#reading.distrusted) {
      if (this.#transactions.pending && !this.#transactions.acting) await this.#transactions.resolve();
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      if (this.#signal.aborted) return;
      if (!document.hidden && !this.#transactions.acting) await this.#readState();
    }
  }

  /** Transactions to link to. */
  async #readTraces(): Promise<void> {
    const explained = await this.#reading.readTraces();
    if (explained && this.#reading.emptied && this.#reading.state && !this.#transactions.acting) announce(this.#reading.headline(standing(this.#call, this.#reading.state, this.#reading.token!)));
    this.#draw();
  }

  #showStatus(): void {
    if (!this.#reading.state || !this.#reading.token || this.#transactions.acting || this.#reading.distrusted || this.#reading.unexplained) return;
    const me = account()?.address;
    const view = standing(this.#call, this.#reading.state, this.#reading.token, me, this.#callFails);
    const last = this.#reading.lastRun();
    const waiting = this.#transactions.pending?.kind === "move";
    const announced = this.#announced || savedCall(this.#reading.address!)?.announced !== undefined;
    const strays = this.#reading.strays.map(({ token, balance }) => [token.address, String(balance)]);
    const reopened = last !== undefined && this.#reading.state.status === "open";
    const fails = this.#fails();
    // An invoice paid at the address of someone else ends up here.
    const unpaid = fails && !reopened && this.#reading.state.balance === 0n;
    const elsewhere = !unpaid && this.#reading.state.status === "open" && !isPayersOwn(this.#reading.address!);
    const blocked = this.#transactions.pending !== undefined && !waiting && (view.moves.length > 0 || (strays.length > 0 && myRefund(this.#call) !== undefined));
    const shown = JSON.stringify([view.title, view.text, view.moves, last, this.#reading.history, announced, strays, me, waiting, this.#transactions.pending !== undefined, this.#transactions.pending?.landed, fails, unpaid, elsewhere, blocked]);
    if (shown === this.#shownStatus) return;
    this.#shownStatus = shown;
    const heading = h("h2", {}, unpaid ? "Cannot be paid now" : this.#reading.headline(view));
    const done = this.#reading.state.status === "done";
    const proof = done ? (this.#reading.history.findLast(({ kind }) => kind === "ran")?.hash ?? this.#reading.ranHere) : reopened ? last : undefined;
    // Which invoice was paid is only told there.
    if (done || reopened) this.#details.open = true;
    const moves = waiting ? [] : view.moves;
    refill(
      this.#status,
      heading,
      h(
        "div",
        { class: `standing ${reopened ? "done" : unpaid ? "ended" : view.tone}` },
        heading,
        proof !== undefined && h("p", { class: "solo" }, outside(transactionUrl(proof), "View the transaction that made the call")),
        reopened && h("p", {}, `This address is permanent${fails ? ", but the call fails now" : ": it is now ready for another payment"}.`),
        // The sentence at the top already says what happens without a payment.
        (this.#reading.state.status !== "open" || this.#reading.state.balance > 0n) && h("p", {}, reopened && `${view.title}. `, view.text),
      ),
      unpaid && h("p", {}, `The call fails when it is simulated. If it pays an invoice, that invoice may already have been paid${this.#call.once ? " at another address" : ""}: this page cannot tell. Check the contract, or ask the person who sent the link.`),
      elsewhere && h("p", { class: "hint" }, "This page only follows its own address. Someone else may already have paid the same call at another address, and the contract may accept a second payment. Check the contract to know."),
      (unpaid || elsewhere) && contractLinks(this.#call),
      (done || reopened) && traces(this.#call, proof),
      waiting && this.#transactions.pendingNotice(),
      moves.length > 0 && h("div", { class: "actions" }, ...moves.map((move, index) => this.#moveButton(move, index === 0))),
      blocked && h("p", { class: "hint", id: WAIT_ID }, waitReason(this.#transactions.pending!)),
      this.#statusMessage,
      ...(waiting ? [] : this.#reading.strays.map((stray) => strayNotice(stray, this.#call, (move) => this.#moveButton(move, false)))),
      this.#strayMessage,
      this.#reading.history.length > 0 && historyList(this.#reading.history),
      (this.#reading.history.length > 0 || this.#reading.state.status !== "open" || this.#reading.state.balance > 0n) && h("p", { class: "solo" }, outside(contractUrl(this.#reading.address!), "View the address in the explorer")),
      this.#stale,
    );
    const useful = this.#reading.state.status === "open" || this.#reading.state.status === "ready";
    refill(this.#announcing, this.#announceMessage, useful && !announced && announceOffer(this.#reading, this.#transactions, this.#announceMessage, () => (this.#announced = true)), this.#announceMessage);
  }

  #moveButton(move: Move, main: boolean): HTMLElement {
    return moveButton(move, main, move.token === undefined ? this.#statusMessage : this.#strayMessage, this.#reading, this.#transactions);
  }

  /** Draws again even what did not change, once a transaction ends. */
  #redraw(): void {
    this.#shownStatus = "";
    this.#shownPay = "";
    this.#draw();
  }

  #showCall(): void {
    fill(this.#what, ...callDetails(this.#call, this.#reading.interfaces, this.#reading.token!));
  }

  // ---- The check

  /** Simulates the call again. `refund` is the address the payer calls theirs. */
  async #verify(refund: string | undefined): Promise<void> {
    if (this.#reading.distrusted) return;
    fill(this.#check, skeleton("Checking the call: it is simulated again now…", 1));
    fill(this.#pay);
    this.#review = undefined;
    this.#shownCheck = "";
    this.#shownPay = "";
    this.#stopSlow = slowNotice(this.#check);
    try {
      const review = await sendrun.verifyCall(this.#call, { ...(refund !== undefined && { refund }) });
      this.#review = review;
      if (!review.problems.some(({ code }) => code === "NETWORK")) this.#callFails = review.problems.some(({ code }) => code === "CALL_FAILS");
      this.#confirmed = refund !== undefined && !review.problems.some(({ code }) => code === "REFUND_MISMATCH") ? refund : undefined;
      await this.#reading.nameArguments(review);
      this.#showCall();
      // Folded for whoever trusts the check: without one, it is all there is.
      if (review.verdict !== "accepted" && !isSettled(review.problems) && !review.problems.every(({ code }) => code === "REFUND_MISMATCH")) this.#details.open = true;
      const mismatch = review.problems.find(({ code }) => code === "ADDRESS_MISMATCH");
      if (mismatch) this.#distrust("a wrong address", mismatch.message);
      if (this.#reading.distrusted || (review.state && this.#reading.isFalse(review.state))) return;
      if (review.state) this.#take(review.state);
      this.#showTitle();
      this.#showStatus();
      this.#showReview(review);
      const result = this.#check.querySelector(".notice-title");
      if (result) announce(result.textContent);
      this.#showPay();
    } catch (error) {
      if (!this.#reading.distrusted) showError(this.#check, error, actionButton("Check again", () => this.#verify(refund), "secondary"));
    } finally {
      this.#stopSlow();
    }
  }

  /** True when the payer is asked where refunds go, before they see an address. */
  #asksRefund({ verdict, problems }: Verification): boolean {
    return this.#confirmed === undefined && this.#transactions.pending?.kind !== "pay" && this.#reading.address !== undefined && this.#reading.owed() !== undefined && !isDanger(verdict, problems) && !this.#fails();
  }

  #showReview(review: Verification): void {
    const { verdict, problems } = review;
    // It says to answer that question: without it, there is nothing to pay or to answer.
    const warnings = review.warnings.filter(({ code }) => code !== "REFUND_NOT_CONFIRMED" || this.#asksRefund(review));
    // The refund address has its own step, and its own words.
    const others = problems.filter(({ code }) => code !== "REFUND_MISMATCH");
    const settled = isSettled(others) || (others.length === 0 && this.#reading.state !== undefined && this.#reading.owed() === undefined);
    const made = this.#reading.state?.status === "done";
    const shown = JSON.stringify([verdict, others, warnings, settled, made]);
    if (shown === this.#shownCheck) return;
    this.#shownCheck = shown;
    if (made) {
      // The call is over, and the status says not to pay again.
      fill(this.#check, h("details", {}, h("summary", {}, "Show the checks of the call"), findings([...others, ...warnings])));
      return;
    }
    const again = h("div", { class: "actions" }, actionButton("Check again", () => this.#verify(this.#confirmed), "secondary"));
    fill(this.#check, ...checkResult(verdict, others, warnings, settled, again));
  }

  // ---- Paying

  #showPay(): void {
    const { verdict, problems } = this.#review ?? {};
    if (!verdict || !problems || !this.#reading.state || !this.#reading.token || this.#transactions.acting || this.#reading.distrusted || this.#reading.unexplained) return;
    const toPay = this.#reading.owed();
    const danger = isDanger(verdict, problems) || this.#fails();
    const pending = this.#transactions.pending?.kind === "pay";
    // Drawing again would lose what is being typed.
    const repeat = this.#isRepeat();
    // What is said before another payment depends on whether the call was made.
    const shown = JSON.stringify([verdict, String(toPay), danger, pending, this.#transactions.pending?.landed, this.#confirmed, this.#accepted, repeat && this.#reading.state.status, account()]);
    if (shown === this.#shownPay) return;
    this.#shownPay = shown;
    const heading = h("h2", {}, "How to pay");
    if (pending) refill(this.#pay, heading, heading, this.#transactions.pendingNotice());
    else if (toPay === undefined || danger || this.#reading.address === undefined) fill(this.#pay, this.#payMessage);
    else if (repeat) {
      const title = h("h2", {}, "Another payment");
      refill(this.#pay, title, title, repeatStep(this.#reading.state.status, () => this.#prepareAnother()), this.#payMessage);
    }
    else if (this.#confirmed === undefined) refill(this.#pay, heading, heading, tokenWarning(this.#reading.token, this.#reading.claimed), this.#refundStep(), this.#payMessage);
    else if (verdict === "unchecked" && !this.#accepted) {
      const go = h("button", { type: "button", class: "secondary", onclick: () => ((this.#accepted = true), this.#showPay()) }, "Show the address without a check");
      refill(
        this.#pay,
        heading,
        heading,
        tokenWarning(this.#reading.token, this.#reading.claimed),
        h("div", { class: "panel stack" }, h("p", {}, "The call could not be checked. If it fails, the money only comes back after the date."), h("div", { class: "actions" }, go)),
        this.#payMessage,
      );
    } else refill(this.#pay, heading, heading, tokenWarning(this.#reading.token, this.#reading.claimed), this.#paymentStep(toPay), this.#payMessage);
    // The payer asked for this address: take them to it once, unless they moved on.
    const step = this.#pay.querySelector("h2");
    if (isMade(this.#reading.address) && step && !this.#led) {
      this.#led = true;
      if (document.activeElement === this.#title || document.activeElement === document.body) focusOn(step, "start");
    }
  }

  #refundStep(): HTMLElement {
    return refundStep(this.#reading, this.#title, async (refund) => {
      await this.#verify(refund);
      const heading = this.#pay.querySelector("h2");
      if (heading) focusOn(heading);
    });
  }

  #paymentStep(toPay: bigint): HTMLElement {
    return paymentStep(toPay, {
      reading: this.#reading,
      transactions: this.#transactions,
      message: this.#payMessage,
      title: this.#title,
      announced: this.#announced,
      onDone: () => {
        const title = this.#status.querySelector("h2");
        if (title && this.#reading.state && (this.#reading.owed() === undefined || this.#isRepeat())) focusOn(title);
      },
    });
  }

  /** The payer wants to pay a permanent address once more. */
  #prepareAnother(): void {
    this.#again = true;
    this.#showTitle();
    this.#showPay();
    const heading = this.#pay.querySelector("h2");
    if (heading) focusOn(heading);
  }
}

/** Listens to account changes for as long as the page is shown. */
function onAccountUntil(signal: AbortSignal, listener: () => void): void {
  onAccount(() => !signal.aborted && listener());
}
