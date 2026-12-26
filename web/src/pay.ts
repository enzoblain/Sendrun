import { callFromLink, SendrunError, type Call, type CallState, type Verification } from "sendrun";
import { onAccount } from "./account.ts";
import { actionButton, announce, fill, focusOn, h } from "./dom.ts";
import { sendrun } from "./network.ts";
import { notice, showError, skeleton, slowNotice } from "./notice.ts";
import { callDetails, callTerms, linkDetails, purposeOf } from "./pay/call.ts";
import { checkPanel } from "./pay/check.ts";
import { payPanel } from "./pay/payment.ts";
import { Reading } from "./pay/reading.ts";
import { isMade, knownRefund, myRefund } from "./pay/refund.ts";
import { statusPanel } from "./pay/status.ts";
import { Transactions } from "./pay/transactions.ts";
import { fails, isRepeat, OPENED, type Panel, type View } from "./pay/view.ts";
import { isSettled, standing } from "./standing.ts";
import { readSent } from "./store.ts";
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
    const advice = "Links are long, and messaging apps can cut them. Ask for it again, or open the original.";
    return [h("h1", {}, "This payment link cannot be read"), notice("bad", "Do not pay from it", detail, advice), back];
  }
  return new PaymentPage(call, signal).elements(back);
}

/**
 * Everything on the page follows what the network last answered, except the
 * address: it is computed here from the call, and no server can change it.
 */
class PaymentPage {
  readonly #signal: AbortSignal;
  readonly #reading: Reading;
  readonly #transactions: Transactions;
  readonly #title = h("h1", {}, "Payment");
  readonly #purpose = h("p", { class: "lead" });
  readonly #status = h("div", { class: "stack" }, skeleton("Reading the address…", 2));
  readonly #terms = h("div", {});
  readonly #stale = h("p", { class: "hint", role: "status" });
  readonly #check = h("section", { class: "stack", "aria-label": "Check" });
  readonly #what = h("div", { class: "stack" });
  readonly #details = h("details", {}, h("summary", {}, "Show details of the call"), this.#what);
  readonly #pay = h("section", { class: "stack", "aria-label": "How to pay" });
  readonly #announcing = h("div", { class: "stack" });
  #stopSlow = (): void => undefined;
  /** The payer was taken to the address they asked for. */
  #led = false;
  /** What the panels show, to leave them alone when nothing changed. */
  readonly #shown = { status: "", check: "", pay: "" };
  /** What the panels are drawn from. */
  readonly #view: { -readonly [Key in keyof View]: View[Key] };

  constructor(call: Call, signal: AbortSignal) {
    this.#signal = signal;
    this.#reading = new Reading(call, (what, reason) => this.#distrust(what, reason));
    const region = () => h("div", { role: "status" });
    const messages = { status: region(), pay: region(), stray: region(), announce: region() };
    this.#transactions = new Transactions(this.#reading, {
      messages: [messages.status, messages.pay, messages.stray],
      readState: () => this.#readState(),
      draw: () => this.#draw(),
      redraw: () => this.#redraw(),
    });
    const { address } = this.#reading;
    const sent = address === undefined ? undefined : readSent(address);
    if (sent) this.#transactions.pending = { sent, kind: "pay", message: messages.pay, reached: () => this.#reading.owed() === undefined || this.#reading.state!.status === "ready" };
    this.#view = { ...OPENED, reading: this.#reading, transactions: this.#transactions, title: this.#title, messages };
  }

  elements(back: HTMLElement): HTMLElement[] {
    void this.#start();
    onAccount(() => !this.#signal.aborted && this.#accountChanged());
    const summary = h("div", { class: "stack" }, h("section", { class: "panel stack", "aria-label": "Status" }, this.#status, this.#terms), this.#check);
    const more = h("div", { class: "stack" }, this.#details, linkDetails(this.#reading.call, this.#announcing), back);
    return [this.#title, this.#purpose, h("div", { class: "columns payment" }, summary, this.#pay, more)];
  }

  async #start(): Promise<void> {
    fill(this.#what, skeleton("Reading the call…", 4));
    this.#reading.token = await this.#reading.readUnit(this.#reading.call.token);
    this.#showTitle();
    fill(this.#terms, callTerms(this.#reading.call, this.#reading.token));
    this.#showCall();
    await Promise.all([this.#readState(), this.#verify(knownRefund(this.#reading.call))]);
    void this.#follow();
  }

  /** Says in one sentence what the link is for, and what happens otherwise. */
  #showTitle(): void {
    const { call } = this.#reading;
    const amount = money(call.amount, this.#reading.token!);
    const owed = !this.#reading.state || (this.#reading.owed() !== undefined && !isRepeat(this.#view) && !fails(this.#view));
    const title = owed ? `Pay ${amount}` : `Payment of ${amount}`;
    if (this.#title.textContent === title) return;
    this.#title.textContent = title;
    document.title = `${title} · Sendrun`;
    fill(this.#purpose, ...purposeOf(call, amount, owed));
  }

  #accountChanged(): void {
    // Signing can change the account: what is on its way comes first.
    if (this.#transactions.acting) return;
    this.#showStatus();
    const mine = myRefund(this.#reading.call);
    if (this.#view.review && this.#view.confirmed === undefined && mine !== undefined) void this.#verify(mine);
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
    fill(this.#status, h("h2", {}, title), notice("bad", "Its answers cannot be trusted", reason, "Reload the page later, or use another network connection."));
    announce(title);
  }

  /** Shows a new state, and only touches the page if something moved. */
  #take(state: CallState): void {
    const before = this.#reading.state;
    const moved = this.#reading.take(state, this.#transactions.acting);
    if (this.#transactions.pending && this.#transactions.isOver(this.#transactions.pending)) this.#transactions.forget();
    if (moved) {
      this.#view.again = false;
      if (!this.#reading.unexplained) this.#announceHeadline(state);
      // An earlier failure says nothing about the new state.
      if (!this.#transactions.acting) {
        fill(this.#view.messages.status);
        fill(this.#view.messages.pay);
      }
    }
    this.#draw();
    if (moved || !before || (this.#reading.canRetryTraces && !this.#transactions.acting)) void this.#readTraces();
  }

  #announceHeadline(state: CallState): void {
    announce(this.#reading.headline(standing(this.#reading.call, state, this.#reading.token!)));
  }

  /** False while a transaction is on its way, or while what was read must not be shown. */
  #canDraw(): boolean {
    return !this.#transactions.acting && !this.#reading.distrusted && !this.#reading.unexplained;
  }

  /** Draws a panel if it changed. */
  #show(name: "status" | "check" | "pay", panel: Panel | undefined): boolean {
    if (!panel || panel.key === this.#shown[name]) return false;
    this.#shown[name] = panel.key;
    panel.draw();
    return true;
  }

  /** Draws all that depends on the state, unless a transaction is on its way. */
  #draw(): void {
    if (!this.#canDraw() || !this.#reading.state) return;
    this.#showTitle();
    this.#showStatus();
    if (this.#view.review) this.#showCheck(this.#view.review);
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

  /** Transactions to link to. True if they hold something new: a choice to pay again was made without it. */
  async #readTraces(): Promise<boolean> {
    const { explained, news } = await this.#reading.readTraces();
    if (news) this.#view.again = false;
    if (explained && this.#reading.emptied && this.#reading.state && !this.#transactions.acting) this.#announceHeadline(this.#reading.state);
    this.#draw();
    return news;
  }

  #showStatus(): void {
    if (!this.#canDraw()) return;
    const places = { status: this.#status, announcing: this.#announcing, details: this.#details, stale: this.#stale };
    this.#show("status", statusPanel(this.#view, places, () => (this.#view.announced = true)));
  }

  /** Draws again even what did not change, once a transaction ends. */
  #redraw(): void {
    this.#shown.status = "";
    this.#shown.pay = "";
    this.#draw();
  }

  #showCall(): void {
    fill(this.#what, ...callDetails(this.#reading.call, this.#reading.interfaces, this.#reading.token!));
  }

  // ---- The check

  /** Simulates the call again. `refund` is the address the payer calls theirs. */
  async #verify(refund: string | undefined): Promise<void> {
    if (this.#reading.distrusted) return;
    fill(this.#check, skeleton("Checking the call: it is simulated again now…", 1));
    fill(this.#pay);
    this.#view.review = undefined;
    this.#shown.check = "";
    this.#shown.pay = "";
    this.#stopSlow = slowNotice(this.#check);
    try {
      const review = await sendrun.verifyCall(this.#reading.call, { ...(refund !== undefined && { refund }) });
      this.#view.review = review;
      if (!review.problems.some(({ code }) => code === "NETWORK")) this.#view.callFails = review.problems.some(({ code }) => code === "CALL_FAILS");
      this.#view.confirmed = refund !== undefined && !review.problems.some(({ code }) => code === "REFUND_MISMATCH") ? refund : undefined;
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
      this.#showCheck(review);
      const result = this.#check.querySelector(".notice-title");
      if (result) announce(result.textContent);
      this.#showPay();
    } catch (error) {
      if (!this.#reading.distrusted) showError(this.#check, error, actionButton("Check again", () => this.#verify(refund), "secondary"));
    } finally {
      this.#stopSlow();
    }
  }

  #showCheck(review: Verification): void {
    this.#show("check", checkPanel(this.#view, review, this.#check, () => this.#verify(this.#view.confirmed)));
  }

  // ---- Paying

  #showPay(): void {
    if (!this.#canDraw()) return;
    const drawn = this.#show(
      "pay",
      payPanel(this.#view, this.#pay, {
        verify: async (refund) => {
          await this.#verify(refund);
          this.#focusOnPay();
        },
        accept: () => ((this.#view.accepted = true), this.#showPay()),
        hasNews: () => this.#readTraces(),
        prepareAnother: () => {
          this.#view.again = true;
          this.#showTitle();
          this.#showPay();
          this.#focusOnPay();
        },
        onDone: () => {
          const title = this.#status.querySelector("h2");
          if (title && this.#reading.state && (this.#reading.owed() === undefined || isRepeat(this.#view))) focusOn(title);
        },
      }),
    );
    // The payer asked for this address: take them to it once, unless they moved on.
    const step = this.#pay.querySelector("h2");
    if (drawn && isMade(this.#reading.address) && step && !this.#led) {
      this.#led = true;
      if (document.activeElement === this.#title || document.activeElement === document.body) focusOn(step, "start");
    }
  }

  #focusOnPay(): void {
    const heading = this.#pay.querySelector("h2");
    if (heading) focusOn(heading);
  }
}
