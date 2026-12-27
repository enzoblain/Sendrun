import type { Transaction } from "@stellar/stellar-sdk";
import { transactionUrl } from "sendrun";
import { account, sign } from "../account.ts";
import { openAccount } from "../account-view.ts";
import { actionButton, fill, h, outside } from "../dom.ts";
import { notice, showError, slowSteps, WALLET } from "../notice.ts";
import { buildFrom, lookUp, send, sentOf, type Sent } from "../send.ts";
import { readSent, saveSent } from "../store.ts";
import { AccountError, ResultUnknown } from "../text.ts";
import type { Reading } from "./reading.ts";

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
  /** Asked again once signed, which can take minutes: throws if it must not be sent any more, or if that cannot be read. */
  readonly recheck?: () => Promise<void>;
  /** True once the address shows the result, whoever got it there. */
  readonly reached: () => boolean;
}

/** A transaction sent from here whose result does not show yet. */
export interface Pending {
  /** The network made it: only the state is late. */
  readonly landed?: true;
  /** Another tab sent it while this one was signing. */
  readonly rival?: true;
  readonly message: HTMLElement;
  readonly sent: Sent;
  readonly kind: Action["kind"];
  readonly reached: () => boolean;
}

/** What transactions need from the page. */
interface Page {
  /** Where results are written: emptied when another action starts. */
  readonly messages: readonly HTMLElement[];
  readState(): Promise<void>;
  draw(): void;
  /** Draws again even what did not change. */
  redraw(): void;
}

const RIVAL = "Another payment was sent from this browser";

/** The transactions sent from the page, one at a time. */
export class Transactions {
  readonly #reading: Reading;
  readonly #page: Page;
  /** A transaction is on its way: its button must not come back meanwhile. */
  acting = false;
  pending: Pending | undefined;

  constructor(reading: Reading, page: Page) {
    this.#reading = reading;
    this.#page = page;
  }

  /** Nothing else can start, and no button is drawn again, until `unlock`. */
  lock(): void {
    this.acting = true;
    for (const button of document.querySelectorAll("main [data-key]")) button.setAttribute("aria-disabled", "true");
  }

  /** Ends `lock`, and draws what changed meanwhile. */
  unlock(): void {
    this.acting = false;
    this.#page.redraw();
  }

  /**
   * Builds, signs and sends one transaction. The buttons stay as they are until
   * its result is known, and nothing else can start meanwhile.
   */
  async act(tell: (text: string) => void, { kind, reason, message, done, runs, build, recheck, reached }: Action): Promise<void> {
    if (this.acting || this.pending) return;
    const me = account();
    if (!me) {
      openAccount(reason);
      return;
    }
    // Another tab may have paid since this one was opened.
    const earlier = kind === "pay" ? readSent(this.#reading.address!) : undefined;
    if (earlier) {
      this.pending = { sent: earlier, kind, message, reached };
      this.#page.draw();
      return;
    }
    this.lock();
    for (const region of this.#page.messages) fill(region);
    const address = this.#reading.address!;
    const { say, stop } = slowSteps(message, tell);
    try {
      say("Preparing…");
      const { transaction } = await buildFrom(me.address, build);
      say(me.kind === "wallet" ? WALLET : "Signing…");
      const signed = await sign(transaction, me.address);
      const sent = sentOf(signed);
      await recheck?.();
      // Read last, with nothing to wait for before this one is saved: that payment must be neither forgotten nor made twice.
      const rival = kind === "pay" ? readSent(address) : undefined;
      if (rival) {
        this.pending = { sent: rival, kind, message, reached, rival: true };
        throw new AccountError(RIVAL, "Nothing was sent from this tab.");
      }
      say("Sending…");
      // Remembered before it leaves: this page can be closed at any moment.
      if (kind === "pay") saveSent(address, sent);
      try {
        await send(signed);
      } catch (error) {
        if (error instanceof ResultUnknown) this.pending = { sent, kind, message, reached };
        else if (kind === "pay") saveSent(address, null);
        throw error;
      }
      stop();
      if (runs) this.#reading.ranHere = sent.hash;
      await this.#settle(reached);
      if (!this.#reading.state) return;
      if (!reached()) {
        // The network has it, this server does not show it yet.
        this.pending = { sent, kind, message, reached, landed: true };
        return;
      }
      if (kind === "pay") saveSent(address, null);
      if (done !== undefined) fill(message, notice("good", done, outside(transactionUrl(sent.hash), "View the transaction")));
    } catch (error) {
      stop();
      await this.#settle(reached, 1);
      // Whoever comes first wins: losing that race is not a failure.
      if (this.#reading.state && this.isOver(this.pending ?? { kind, reached })) {
        this.forget();
        fill(message, notice("info", "Already done", kind === "pay" ? "The address has received the full amount. Nothing more to pay." : "The result is shown above. Nothing more to do."));
      } else if (!this.pending) showError(message, error);
    } finally {
      this.unlock();
    }
  }

  /** Reads the state until it shows a result: a server can be a little behind. */
  async #settle(reached: () => boolean, tries = 5): Promise<void> {
    for (let attempt = 0; attempt < tries; attempt++) {
      if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 1_500));
      this.#reading.readStraysNext();
      await this.#page.readState();
      if (this.#reading.state && reached()) return;
    }
  }

  /**
   * True when nothing is left to look up. A one-time address needs the money
   * once, whoever sent it. A permanent one may hold the money of someone else:
   * there, only the transaction itself tells that a payment was made.
   */
  isOver({ kind, landed, reached }: Pick<Pending, "kind" | "landed" | "reached">): boolean {
    return (kind !== "pay" || this.#reading.call.once || landed === true) && reached();
  }

  /** Stops waiting for a transaction, and says why. */
  forget(...content: HTMLElement[]): void {
    if (!this.pending) return;
    if (this.pending.kind === "pay") saveSent(this.#reading.address!, null);
    fill(this.pending.message, ...content);
    this.pending = undefined;
  }

  /** Learns from the chain what became of a transaction without an answer. */
  async resolve(): Promise<void> {
    const pending = this.pending;
    if (!pending || this.acting) return;
    const { sent, kind, reached } = pending;
    const link = outside(transactionUrl(sent.hash), "View the transaction");
    const result = pending.landed ? "landed" : await lookUp(sent);
    if (this.pending !== pending || this.acting) return;
    if (result === "landed") {
      if (!pending.landed) this.pending = { ...pending, landed: true };
      await this.#settle(reached, 2);
      // Not for ever: money that landed can have been used or taken back since.
      const expired = Date.now() / 1_000 > sent.expires;
      if (this.pending && expired) {
        const what = kind === "pay" ? "payment" : "transaction";
        this.forget(notice("info", `Your ${what} was made`, "If the address does not show it, look at the transaction before you send another one.", link));
      }
    } else if (result === "failed") {
      this.forget(notice("bad", "The transaction failed", "Nothing moved except a small fee. You can try again.", link));
    } else if (result === "never") {
      this.forget(notice("info", "The transaction was never made", "The network did not receive it in time, and can no longer accept it. You can try again."));
    } else if (result === "forgotten") {
      this.forget(notice("warn", "The result is still unknown", "It is too old for this server, which cannot tell if it was made. Look at it in the explorer before you send another one.", link));
    } else {
      return;
    }
    this.#page.draw();
  }

  /** Says what is known of the transaction without a result. */
  pendingNotice(): HTMLElement {
    const { sent, kind, landed, rival } = this.pending!;
    const what = kind === "pay" ? "payment" : "transaction";
    if (landed) {
      return notice("info", `Your ${what} landed`, "The server does not show it at the address yet. This page keeps reading: do not send it again.", h("p", {}, outside(transactionUrl(sent.hash), "View the transaction")));
    }
    const button = actionButton(
      "Look it up now",
      async (say) => {
        say("Looking it up…");
        await Promise.all([this.resolve(), new Promise((resolve) => setTimeout(resolve, 500))]);
      },
      "secondary",
    );
    button.dataset.key = "look";
    return notice(
      "warn",
      rival ? RIVAL : "The result is unknown",
      `${rival ? "Nothing was sent from this tab. " : ""}The ${rival ? "other " : ""}${what} may have been sent, but the server gave no answer. This page keeps looking for it on the network${kind === "pay" ? ", and does not offer to pay again until it knows" : ""}.`,
      h("p", {}, outside(transactionUrl(sent.hash), "View the transaction")),
      h("div", { class: "actions" }, button),
    );
  }
}
