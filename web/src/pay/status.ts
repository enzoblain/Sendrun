import type { Call } from "sendrun";
import { openAccount } from "../account-view.ts";
import { announceCall } from "../create.ts";
import { actionButton, copyButton, h } from "../dom.ts";
import type { Happening } from "../history.ts";
import { sendrun, transactionUrl } from "../network.ts";
import { notice } from "../notice.ts";
import type { Move } from "../standing.ts";
import { AccountError, dateText, money, shorten } from "../text.ts";
import { linkOf } from "./call.ts";
import type { Reading, Stray } from "./reading.ts";
import { myRefund } from "./refund.ts";
import type { Pending, Transactions } from "./transactions.ts";

/** Links the buttons that wait for a payment to the reason. */
export const WAIT_ID = "waits-for-payment";
const ANNOUNCE_WAIT_ID = "announcement-waits";

/** Why nothing else can be sent while a transaction has no result. */
export function waitReason({ kind, landed }: Pick<Pending, "kind" | "landed">): string {
  const what = kind === "pay" ? "payment" : "transaction";
  return landed ? `Your ${what} landed: wait until the address shows it.` : `Wait for the result of your ${what} first: this page is still looking for it.`;
}

/**
 * What the payer can send to the merchant once the call is made.
 *
 * @param proof transaction of the call, while the recent history has it
 */
export function receipt(call: Call, proof: string | undefined): HTMLElement {
  const after = proof === undefined ? "The transaction is not in the recent history: look for it in the explorer." : call.once ? "It lists the transaction for about 14 hours only, so send the transaction link too." : "After about 14 hours it says \"Waiting for payment\" again, so send the transaction link too.";
  return h(
    "div",
    { class: "stack" },
    h("div", { class: "actions" }, copyButton("Copy the receipt link", linkOf(call)), proof !== undefined && copyButton("Copy the transaction link", transactionUrl(proof))),
    h("p", { class: "hint" }, `For the merchant: the receipt link opens this page, which shows that the call was made. ${after}`),
  );
}

/** Money in another token than the payment: its refund address can take it back. */
export function strayNotice({ token, balance }: Stray, call: Call, moveButton: (move: Move) => HTMLElement): HTMLElement {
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
export function historyList(history: readonly Happening[]): HTMLElement {
  const names = { paid: "Payment received", ran: "Call made", refunded: "Money sent back" };
  return h(
    "ul",
    { class: "rows" },
    ...history.map(({ kind, hash, at }) =>
      h("li", {}, h("a", { href: transactionUrl(hash), target: "_blank", rel: "noopener noreferrer" }, names[kind]), h("span", { class: "meta" }, dateText(BigInt(Math.floor(Date.parse(at) / 1_000))))),
    ),
  );
}

/**
 * A button that moves the money of the address.
 *
 * @param message where its result is written
 */
export function moveButton({ kind, label, outcome, token }: Move, main: boolean, message: HTMLElement, reading: Reading, transactions: Transactions): HTMLElement {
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

/** Offers to publish the call. `message` is where the answer is written. */
export function announceOffer(reading: Reading, transactions: Transactions, message: HTMLElement, onAnnounced: () => void): HTMLElement {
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
        if ((await announceCall(reading.call, reading.address!, say, message)) !== undefined) onAnnounced();
      } finally {
        transactions.unlock();
      }
    },
    "secondary",
  );
  button.dataset.key = "announce";
  return h("div", { class: "actions between" }, h("p", { class: "hint" }, "Not announced from this browser: a watcher only finds announced calls."), button);
}
