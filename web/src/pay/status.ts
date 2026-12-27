import { transactionUrl, type Call } from "sendrun";
import { account } from "../account.ts";
import { openAccount } from "../account-view.ts";
import { announceCall } from "../announce.ts";
import { actionButton, copyButton, h, outside, refill } from "../dom.ts";
import type { Happening } from "../history.ts";
import { contractUrl, sendrun } from "../network.ts";
import { notice } from "../notice.ts";
import { standing, type Move } from "../standing.ts";
import { savedCall } from "../store.ts";
import { AccountError, dateText, isEndless, money, shorten } from "../text.ts";
import { contractLinks, linkOf } from "./call.ts";
import type { Stray } from "./reading.ts";
import { linkAdvice } from "./merchant.ts";
import { isPayersOwn, knownRefund, merchantMayLackIt, myRefund } from "./refund.ts";
import type { Pending } from "./transactions.ts";
import { fails, type Panel, type View } from "./view.ts";

/** Links the buttons that wait for a payment to the reason. */
const WAIT_ID = "waits-for-payment";
const ANNOUNCE_WAIT_ID = "announcement-waits";
/** Transactions listed at most, the most recent ones: the explorer has all of them. */
const MOST_LISTED = 100;

/** Why nothing else can be sent while a transaction has no result. */
function waitReason({ kind, landed }: Pick<Pending, "kind" | "landed">): string {
  const what = kind === "pay" ? "payment" : "transaction";
  return landed ? `Your ${what} landed: wait until the address shows it.` : `Wait for the result of your ${what} first: this page is still looking for it.`;
}

/**
 * What the payer can send to the merchant once the call is made. It proves no
 * payment: whoever pays picks the call. A permanent address forgets its calls,
 * so its page is not offered.
 *
 * @param proof transaction of the call, while it is known
 */
function traces(call: Call, proof: string | undefined): HTMLElement {
  return h(
    "div",
    { class: "stack" },
    h("div", { class: "actions" }, proof !== undefined && copyButton("Copy the transaction link", transactionUrl(proof)), call.once && copyButton("Copy the link of this page", linkOf(call))),
    h("p", { class: "hint" }, "For the merchant: only your contract tells if you were paid. Compare the contract, the invoice and the amount with yours."),
  );
}

/**
 * Money in another token than the payment: its refund address can take it back.
 *
 * @param alone the date has passed, and nothing else on the page says to keep the link
 */
function strayNotice({ token, balance }: Stray, call: Call, alone: boolean, moveButton: (move: Move) => HTMLElement): HTMLElement {
  const { refund } = call;
  const held = money(balance, token);
  const mine = myRefund(call) !== undefined;
  const isContract = refund.startsWith("C");
  return notice(
    "warn",
    `The address also holds ${held}`,
    isContract
      ? "This is not what the link asks for, so it does not count as the payment. The refund address is a contract: it has to take this money back itself."
      : `This is not what the link asks for, so it does not count as the payment. Only the refund address, ${shorten(refund)}, can take it back.`,
    alone && h("p", {}, "Keep this link: it is needed to take that money back."),
    !isContract &&
      h(
        "div",
        { class: "actions" },
        mine
          ? moveButton({ kind: "take", label: `Take back ${held}`, token: token.address })
          : h("button", { type: "button", class: "secondary", onclick: () => openAccount(`Use the account ${shorten(refund)} to take this money back.`) }, "Use the refund account"),
      ),
  );
}

/** What happened at the address, each with its transaction. */
function historyList(history: readonly Happening[]): HTMLElement {
  const names = { paid: "Payment received", ran: "Call made", refunded: "Money sent back" };
  return h(
    "ul",
    { class: "rows" },
    ...history.map(({ kind, hash, at }) =>
      h("li", {}, outside(transactionUrl(hash), names[kind]), h("span", { class: "meta" }, dateText(BigInt(Math.floor(Date.parse(at) / 1_000))))),
    ),
  );
}

/**
 * A button that moves the money of the address.
 *
 * @param message where its result is written
 */
function moveButton({ kind, label, outcome, token }: Move, main: boolean, message: HTMLElement, { reading, transactions }: View): HTMLElement {
  const before = reading.state!.balance;
  if (transactions.pending) {
    // One transaction at a time: a second one could take its place on the network.
    return h("button", { type: "button", class: main ? "primary" : "secondary", "data-key": `${kind} ${token ?? ""}`, "aria-disabled": "true", "aria-describedby": WAIT_ID }, label);
  }
  const button = actionButton(
    label,
    (say) =>
      transactions.act(say, {
        kind: "move",
        message,
        ...(token !== undefined && { done: "The money was taken back" }),
        ...(outcome === "ran" && { runs: true }),
        reason: "This needs an account to pay the small network fee. It can be anyone's.",
        build: async (me) => {
          if (kind === "take") return sendrun.buildTake(reading.call, token);
          const prepared = await sendrun.buildRun(reading.call, me);
          if (prepared.outcome !== outcome) throw new AccountError("The address changed in the meantime", "Nothing was sent. Read its new state above, then decide.");
          return prepared;
        },
        reached: () =>
          token !== undefined ? !reading.strays.some((stray) => stray.token.address === token) : reading.state!.balance < before || (outcome === "ran" && reading.state!.status === "done"),
      }),
    main ? "primary" : "secondary",
  );
  button.dataset.key = `${kind} ${token ?? ""}`;
  return button;
}

/** Offers to publish the call. */
function announceOffer({ reading, transactions, messages }: View, onAnnounced: () => void): HTMLElement {
  const { pending } = transactions;
  if (pending) {
    // It could take the place of a payment that has not landed yet.
    return h(
      "div",
      { class: "stack" },
      h("div", { class: "actions" }, h("button", { type: "button", class: "secondary", "data-key": "announce", "aria-disabled": "true", "aria-describedby": ANNOUNCE_WAIT_ID }, "Announce the call")),
      h("p", { class: "hint", id: ANNOUNCE_WAIT_ID }, waitReason(pending)),
    );
  }
  const button = actionButton(
    "Announce the call",
    async (say) => {
      if (transactions.acting || transactions.pending) return;
      transactions.lock();
      try {
        if ((await announceCall(reading.call, reading.address!, say, messages.announce)) !== undefined) onAnnounced();
      } finally {
        transactions.unlock();
      }
    },
    "secondary",
  );
  button.dataset.key = "announce";
  return h("div", { class: "actions between" }, h("p", { class: "hint" }, "Not announced from this browser: a watcher only finds announced calls."), button);
}

/** Where the status is drawn, and what goes with it. */
interface Places {
  readonly status: HTMLElement;
  /** Offers to publish the call, under its link. */
  readonly announcing: HTMLElement;
  /** Details of the call: opened once it is made, since which invoice was paid is only told there. */
  readonly details: HTMLDetailsElement;
  /** Says that what is shown may be out of date. */
  readonly stale: HTMLElement;
}

/** Where the address stands, and what anyone can do about it. Undefined before it is read. */
export function statusPanel(view: View, places: Places, onAnnounced: () => void): Panel | undefined {
  const { reading, transactions, messages } = view;
  const { call, state, token, history, historyCut } = reading;
  if (!state || !token) return undefined;
  const { pending } = transactions;
  const me = account()?.address;
  const now = standing(call, state, token, me, view.callFails, reading.wentBack);
  const last = reading.lastRun();
  const waiting = pending?.kind === "move";
  const announced = view.announced || savedCall(reading.address!)?.announced !== undefined;
  const strays = reading.strays.map(({ token: { address }, balance }) => [address, String(balance)]);
  const failing = fails(view);
  const done = state.status === "done";
  const reopened = last !== undefined && state.status === "open";
  // An invoice paid at the address of someone else ends up here.
  const unpaid = failing && !reopened && state.balance === 0n;
  const elsewhere = !unpaid && state.status === "open" && !isPayersOwn(reading.address!);
  const blocked = pending !== undefined && !waiting && (now.moves.length > 0 || (strays.length > 0 && myRefund(call) !== undefined));

  const advice = merchantMayLackIt(reading.address!)
    ? linkAdvice({
        state,
        own: isPayersOwn(reading.address!),
        failing: view.callFails,
        paying: pending?.kind === "pay",
        endless: isEndless(call.until),
        // The payment step gives the link too. After a reload, it first asks for the refund address again.
        alone: knownRefund(call) === undefined && !reopened,
      })
    : undefined;
  const needsAccount = me === undefined && now.moves.some(({ kind }) => kind === "run");

  const draw = (): void => {
    const heading = h("h2", {}, unpaid ? "Cannot be paid now" : reading.headline(now));
    const proof = done ? (history.findLast(({ kind }) => kind === "ran")?.hash ?? reading.ranHere) : reopened ? last : undefined;
    const moves = waiting ? [] : now.moves;
    // Only then can a call that was not read here change what to do.
    const lookFirst = !reopened && !call.once && state.status === "open" && " Look there to know if the call was made before you pay.";
    const untouched = state.status === "open" && state.balance === 0n;
    if (done || reopened) places.details.open = true;
    refill(
      places.status,
      heading,
      h(
        "div",
        { class: `standing ${reopened ? "done" : unpaid ? "ended" : now.tone}` },
        heading,
        proof !== undefined && h("p", { class: "solo" }, outside(transactionUrl(proof), "View the transaction that made the call")),
        reopened && h("p", {}, `This address is permanent${failing ? ", but the call fails now" : ": it is now ready for another payment"}.`),
        // The sentence at the top already says what happens without a payment.
        !untouched && h("p", {}, reopened && `${now.title}. `, now.text),
      ),
      unpaid && h("p", {}, `The call fails when it is simulated. If it pays an invoice, that invoice may already have been paid${call.once ? " at another address" : ""}: this page cannot tell. Check the contract, or ask the person who sent the link.`),
      elsewhere && h("p", { class: "hint" }, "This page only follows its own address. If you are the merchant: a payer with another refund address pays another address, so ask them for their link to see it. If you are the payer: someone else may already have paid the same call at another address, and the contract may accept a second payment, so check the contract."),
      (unpaid || elsewhere) && contractLinks(call),
      (done || reopened) && traces(call, proof),
      waiting && transactions.pendingNotice(),
      moves.length > 0 && h("div", { class: "actions" }, ...moves.map((move, index) => moveButton(move, index === 0, messages.status, view))),
      blocked && h("p", { class: "hint", id: WAIT_ID }, waitReason(pending)),
      needsAccount && !waiting && h("p", { class: "hint" }, "No wallet? The test account that this page can make does it too."),
      messages.status,
      advice && notice("info", advice.title, advice.text, h("div", { class: "actions" }, copyButton("Copy payment link", linkOf(call)))),
      ...(waiting ? [] : reading.strays.map((stray) => strayNotice(stray, call, state.status === "expired" && advice === undefined, (move) => moveButton(move, false, messages.stray, view)))),
      messages.stray,
      historyCut && h("p", { class: "hint" }, "The most recent transactions of this address could not be read here: the explorer has them.", lookFirst),
      !historyCut && history.length > 0 && historyList(history.slice(-MOST_LISTED)),
      (historyCut || history.length > 0 || !untouched) && h("p", { class: "solo" }, outside(contractUrl(reading.address!), "View the address in the explorer")),
      places.stale,
    );
    const useful = state.status === "open" || state.status === "ready";
    refill(places.announcing, messages.announce, useful && !announced && announceOffer(view, onAnnounced), messages.announce);
  };
  // All that `draw` shows: it is only drawn again when one of these changes.
  const standingShown = [now.title, now.text, now.moves, strays];
  const past = [last, history, historyCut, announced];
  const sending = [me, waiting, pending !== undefined, pending?.landed, blocked];
  return { key: JSON.stringify([standingShown, past, sending, failing, unpaid, elsewhere, advice, needsAccount]), draw };
}
