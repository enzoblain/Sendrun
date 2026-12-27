import { deriveAddress, type Call } from "sendrun";
import { account } from "../account.ts";
import { openAccount } from "../account-view.ts";
import { busy, copyButton, h } from "../dom.ts";
import { field, input } from "../field.ts";
import { errorOf, readAddress } from "../form.ts";
import { sendrun } from "../network.ts";
import { notice } from "../notice.ts";
import { saveCall, savedCall } from "../store.ts";
import { money, shorten } from "../text.ts";
import { linkOf } from "./call.ts";
import type { Reading } from "./reading.ts";

/**
 * The refund address that the payer wrote on this visit: another link that
 * refunds it needs no second question. Kept in memory only.
 */
let stated: string | undefined;
/** The address just made from a link that refunded someone else. */
let made: string | undefined;

/** True for the address that the payer was just taken to. */
export const isMade = (address: string | undefined): boolean => made !== undefined && made === address;

/** The refund address of the call, once the payer is known to own it. */
export function knownRefund(call: Call): string | undefined {
  return myRefund(call) ?? (stated === call.refund ? stated : undefined);
}

/** The account in use, when it is the one refunds go to. */
export function myRefund(call: Call): string | undefined {
  const me = account()?.address;
  return me === call.refund ? me : undefined;
}

/** This address was made for one payer. Any other can be a merchant's, whose payers pay elsewhere. */
export const isPayersOwn = (address: string): boolean => made === address || savedCall(address)?.replaces !== undefined;

/** False when the link of this address was made here: whoever asked for the payment has it. */
export function merchantMayLackIt(address: string): boolean {
  if (isPayersOwn(address)) return true;
  const saved = savedCall(address);
  return saved === undefined || saved.received === true;
}

/**
 * Money is at an address that the merchant may not follow. Its link is all
 * they need to see it and to trigger the call.
 */
export function sendLinkNotice(call: Call, address: string): HTMLElement {
  const own = isPayersOwn(address);
  return notice(
    "info",
    own ? "Send this link to the merchant" : "Did you pay here? Send this link to the merchant",
    `${own ? "The merchant follows another address, and" : "Unless they gave you this exact link, the merchant"} cannot see this payment without it. Whoever opens it can trigger the call, so sending it is enough: you need no wallet.`,
    h("div", { class: "actions" }, copyButton("Copy payment link", linkOf(call))),
  );
}

/**
 * Asks once where refunds go. The answer is the payer's own: showing them
 * someone else's address to approve proves nothing.
 *
 * @param title of the page, kept with the call
 * @param verify checks the call again, once the payer says that its address is theirs
 */
export function refundStep(reading: Reading, title: HTMLElement, verify: (refund: string) => Promise<void>): HTMLElement {
  const { balance } = reading.state!;
  const mine = field("Where should a refund go?", input("my-refund", { class: "mono", value: account()?.address ?? "" }), {
    hint: `Write an address of your own, not the deposit address of an exchange: it often needs a memo, which a refund does not carry. The money can go back there if the call fails${reading.call.once ? ", or if you pay too late, too much or twice" : ""}.`,
    check: () => errorOf(readAddress(mine.control.value)),
  });
  const submit = h("button", { type: "submit", class: "primary" }, "Show the address to pay");
  const form = h(
    "form",
    { class: "panel stack", novalidate: true },
    mine.root,
    !account() && h("div", { class: "actions" }, h("button", { type: "button", class: "secondary", onclick: () => openAccount() }, "Use a wallet or a test account")),
    balance > 0n && h("p", {}, `The address of this link already holds ${money(balance, reading.token!)}. With another refund address, you get a new address and pay the full amount there.`),
    h("div", { class: "actions" }, submit),
  );
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const read = readAddress(mine.control.value);
    if ("error" in read) {
      mine.fail(read.error);
      mine.control.focus();
      return;
    }
    const address = read.value;
    void busy(submit, async (say) => {
      stated = address;
      if (address !== reading.call.refund) return refundTo(address, reading, title);
      say("Checking again…");
      await verify(address);
    });
  });
  return form;
}

/**
 * The same call with the payer's refund address, which is another address.
 * Its page checks it again before it shows it.
 */
function refundTo(refund: string, reading: Reading, title: HTMLElement): void {
  const call: Call = { ...reading.call, refund };
  const link = linkOf(call);
  try {
    made = deriveAddress(call, sendrun.network);
    // Kept before anyone can pay it: without the call, the money is stuck.
    if (!savedCall(made)) saveCall({ link, address: made, title: title.textContent, savedAt: Date.now(), ...(reading.address !== undefined && { replaces: reading.address }) });
  } catch {
    // Its page says why it has no address.
  }
  location.hash = new URL(link).hash;
}

/** Two addresses now exist for one order: only this one refunds the payer. */
export function madeNotice(call: Call, address: string, announced: boolean): HTMLElement | false {
  const mine = savedCall(address);
  if (made !== address && mine?.replaces === undefined) return false;
  return notice(
    "info",
    "This address was made for you",
    `Same call as the link you received, with refunds to ${shorten(call.refund)}. Pay only this address: if both are paid, only the contract can refuse the second payment.`,
    h("p", {}, h("strong", {}, "Send its link to the merchant, now or once you have paid."), " They follow another address, and cannot see this payment without it. Whoever opens it can trigger the call, so you need no wallet."),
    h("div", { class: "actions" }, copyButton("Copy payment link", linkOf(call))),
    !announced && mine?.announced === undefined && "For a watcher to find it, announce the call before you pay, under \"Link and encoded call\".",
  );
}
