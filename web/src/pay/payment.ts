import { formatAmount, SendrunError, type CallState } from "sendrun";
import { account } from "../account.ts";
import { actionButton, copyButton, fill, h, refill } from "../dom.ts";
import { sendrun } from "../network.ts";
import { notice } from "../notice.ts";
import { standing } from "../standing.ts";
import { saveCall, savedCall } from "../store.ts";
import { AccountError, isKnownToken, money, type Unit } from "../text.ts";
import { linkOf } from "./call.ts";
import { isDanger } from "./check.ts";
import { isPayersOwn, madeNotice, merchantMayLackIt, refundStep } from "./refund.ts";
import { fails, isRepeat, type Panel, type View } from "./view.ts";

/** Right where the money leaves: a familiar name would cost real money. */
function tokenWarning(token: Unit, claimed: string): HTMLElement | false {
  if (isKnownToken(token.address)) return false;
  return notice(
    "warn",
    "This is not the real XLM or USDC",
    h("p", {}, "The link asks for an unknown token, whose contract is ", h("span", { class: "address" }, token.address), "."),
    claimed !== "" && `It calls itself "${claimed}", but anyone can choose any name.`,
    "XLM or USDC sent to this address does not pay the call: only the refund address could take it back.",
  );
}

/** Whoever just paid must not find the same button again. */
function repeatStep(status: CallState["status"], show: () => void): HTMLElement {
  return h(
    "div",
    { class: "panel stack" },
    h("p", {}, status === "ready" ? "This address has received enough for one call. Another payment is for one more call." : "Already paid? You have nothing more to do. Another payment is for one more call."),
    h("div", { class: "actions" }, h("button", { type: "button", class: "secondary", onclick: show }, "Prepare another payment")),
  );
}

/**
 * The amount and the address to pay, and the button that pays from here.
 *
 * @param steps `onDone` is called after an attempt, whatever its result
 */
function paymentStep(toPay: bigint, view: View, { hasNews, onDone }: Pick<Steps, "hasNews" | "onDone">): HTMLElement {
  const { reading, transactions, messages, title, announced } = view;
  const { call } = reading;
  const token = reading.token!;
  const address = reading.address!;
  const amount = money(toPay, token);
  const me = account();
  // Whoever pays can lose this tab: the call is kept before the money leaves.
  const kept = savedCall(address) !== undefined || saveCall({ link: linkOf(call), address, title: title.textContent, savedAt: Date.now(), received: true });
  const before = reading.state!.balance;
  /** @throws if the address does not need this money any more, or if the server does not tell */
  const stillOwed = async (): Promise<void> => {
    const now = await reading.fetchState();
    if (standing(call, now, token).toPay !== toPay) throw new AccountError("The address changed in the meantime", "Nothing was sent. Read its new state, then decide.");
  };
  /** Paid then used between two readings, a permanent address has the same state as before. */
  const notUsed = async (): Promise<void> => {
    if (call.once || !((await hasNews()) || isRepeat(view))) return;
    throw reading.historyCut
      ? new AccountError("The recent transactions could not be read", "Nothing was sent. Look at the address in the explorer, then decide.")
      : new AccountError("The address changed in the meantime", "Nothing was sent. Read its new state, then decide.");
  };
  const payButton = actionButton(`Pay ${amount}`, async (say) => {
    await transactions.act(say, {
      kind: "pay",
      message: messages.pay,
      reason: "Choose the account that pays.",
      build: async (from) => {
        // Someone may have paid since this was shown.
        await stillOwed();
        let payment;
        try {
          payment = await sendrun.buildPayment({ token: token.address, from, to: address, amount: toPay });
        } catch (error) {
          if (!(error instanceof SendrunError) || error.code !== "TARGET_FAILED") throw error;
          throw new AccountError("The token refused this payment", `Nothing was sent. Check that your account holds more than ${amount}, then try again.`, error.message);
        }
        await notUsed();
        return payment;
      },
      recheck: async () => {
        await stillOwed();
        await notUsed();
      },
      reached: () => reading.owed() === undefined || reading.state!.balance >= before + toPay,
    });
    onDone();
  });
  payButton.dataset.key = "pay";
  // The notice of an address made for the payer already says it.
  const unsure = merchantMayLackIt(address) && !isPayersOwn(address);
  return h(
    "div",
    { class: "panel stack" },
    madeNotice(call, address, announced),
    h("p", {}, "Send exactly ", h("strong", {}, amount), " to this address, from any wallet that can send to a contract. No memo is needed."),
    h("p", { class: "address strong", id: "paid-address" }, address),
    h("div", { class: "actions" }, payButton, copyButton("Copy address", address), copyButton("Copy amount", formatAmount(toPay, token.decimals))),
    h("p", { class: "hint" }, me ? `Pays from your ${me.kind === "wallet" ? "wallet" : "test account"}. ` : "", "Keep this page open or keep its link: it is needed to trigger the call.", unsure && " Unless the merchant gave you this exact link, send it to them: they cannot see a payment made here without it."),
    unsure && h("div", { class: "actions" }, copyButton("Copy payment link", linkOf(call))),
    !kept && notice("warn", "This browser cannot keep the link", "Copy it before you pay, under \"Link and encoded call\": it is needed to trigger the call or the refund."),
  );
}

/** What the payer can do in the payment panel. */
interface Steps {
  /** They gave their refund address: checks the call again with it. */
  readonly verify: (refund: string) => Promise<void>;
  /** They want the address of a call that could not be checked. */
  readonly accept: () => void;
  /** Reads the history again before they sign: true if it holds something that they did not know. */
  readonly hasNews: () => Promise<boolean>;
  /** They want to pay a permanent address once more. */
  readonly prepareAnother: () => void;
  /** They tried to pay, whatever the result. */
  readonly onDone: () => void;
}

/** The next step of the payment, in `place`. Undefined while too little is known to show one. */
export function payPanel(view: View, place: HTMLElement, { verify, accept, hasNews, prepareAnother, onDone }: Steps): Panel | undefined {
  const { reading, transactions, messages, title, confirmed, accepted } = view;
  const { state, token } = reading;
  if (!view.review || !state || !token) return undefined;
  const { verdict, problems } = view.review;
  const toPay = reading.owed();
  const danger = isDanger(verdict, problems) || fails(view);
  const pending = transactions.pending?.kind === "pay";
  const repeat = isRepeat(view);
  return {
    // What is said before another payment depends on whether the call was made.
    key: JSON.stringify([verdict, String(toPay), danger, pending, transactions.pending?.landed, confirmed, accepted, repeat && state.status, account()]),
    draw: () => {
      const show = (heading: string, ...content: (HTMLElement | false)[]): void => {
        const element = h("h2", {}, heading);
        refill(place, element, element, ...content);
      };
      if (pending) show("How to pay", transactions.pendingNotice());
      else if (toPay === undefined || danger || reading.address === undefined) fill(place, messages.pay);
      else if (repeat) show("Another payment", repeatStep(state.status, prepareAnother), messages.pay);
      else show("How to pay", tokenWarning(token, reading.claimed), nextStep(toPay), messages.pay);
    },
  };

  function nextStep(toPay: bigint): HTMLElement {
    if (confirmed === undefined) return refundStep(reading, title, verify);
    if (verdict !== "unchecked" || accepted) return paymentStep(toPay, view, { hasNews, onDone });
    return h(
      "div",
      { class: "panel stack" },
      h("p", {}, "The call could not be checked. If it fails, the money only comes back after the date."),
      h("div", { class: "actions" }, h("button", { type: "button", class: "secondary", onclick: accept }, "Show the address without a check")),
    );
  }
}
