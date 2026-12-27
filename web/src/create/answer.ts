import type { Preparation, PreparedCall } from "sendrun";
import { announceCall } from "../announce.ts";
import { actionButton, copyButton, h } from "../dom.ts";
import { findings, notice } from "../notice.ts";
import { linkOf } from "../pay/call.ts";
import { saveCall, savedCalls } from "../store.ts";
import { dateText } from "../text.ts";

/** What the merchant does next: the link comes before the address. */
export function accepted({ call, address, warnings }: PreparedCall & Pick<Preparation, "warnings">, title: string): (HTMLElement | false)[] {
  const link = linkOf(call);
  const saved = saveCall({ link, address, title, savedAt: Date.now() });
  const box = h("textarea", { id: "payment-link", readonly: true, rows: 3, class: "mono" }, link);
  box.addEventListener("focus", () => box.select());

  const announcing = h("div", { role: "status" });
  const announceButton = actionButton(
    "Announce the call",
    async (say) => {
      announceButton.hidden = (await announceCall(call, address, say, announcing)) !== undefined;
    },
    "secondary",
  );

  return [
    h("h2", {}, "Accepted: keep the payment link"),
    h(
      "div",
      { class: "panel stack" },
      h("p", {}, "The contract does what this call announces: it was simulated with the payment, just now. Next, pay it yourself or send the link: whoever opens it says where their refunds go, and gets the address that matches."),
      h("p", {}, "The payment page only follows the address with your refund address: a payer with another refund address pays another address, which it does not show. Ask them for their own link: it shows you the payment and lets you trigger the call. Only your contract tells if you were paid: compare the contract, the invoice and the amount with yours."),
      h("div", { class: "actions" }, h("a", { class: "button primary", href: new URL(link).hash }, "Open the payment page"), copyButton("Copy payment link", link), downloadButton(link, address)),
      h("div", { class: "field" }, h("label", { for: "payment-link" }, "Payment link"), h("p", { class: "hint" }, "It holds the full call. Without it, money sent to the address can be neither used nor refunded."), box),
      !saved && notice("warn", "This browser cannot keep the link", "Copy it now: nothing else remembers it."),
      saved && h("p", { class: "hint" }, "A copy was saved in this browser."),
    ),
    warnings.length > 0 && notice("warn", "Before you share it", findings(warnings)),
    h(
      "div",
      { class: "panel stack" },
      h("h3", {}, "Optional: let others trigger it"),
      h("p", {}, "Announcing publishes the call on testnet, so that anyone who watches the network can trigger it once it is paid. It costs a small network fee, and only covers the address with your refund address: a payer with another one can announce theirs."),
      announcing,
      h("div", { class: "actions" }, announceButton),
    ),
  ];
}

/**
 * Why no address is given: the call was refused, or could not be checked.
 *
 * @param again checks the same call again
 */
export function rejected({ verdict, problems, warnings }: Exclude<Preparation, { verdict: "accepted" }>, again: () => void): (HTMLElement | false)[] {
  const refused = verdict === "refused";
  const network = problems.some(({ code }) => code === "NETWORK");
  return [
    h("h2", {}, refused ? "Refused: no address was made" : "Could not be checked: no address was made"),
    notice(
      refused ? "bad" : "warn",
      refused ? "Paying for this call would fail or lose money" : "Sendrun cannot tell what this call would do",
      findings(problems),
      refused
        ? "Change the call or choose another contract. Nothing was sent."
        : network
          ? "The testnet server did not give the answers needed. This says nothing about the contract."
          : "This does not mean that the contract is dangerous. It means that no simulation could confirm the call, so no address is given.",
      network && h("div", { class: "actions" }, h("button", { type: "button", class: "secondary", onclick: again }, "Check again")),
    ),
    warnings.length > 0 && notice("info", "Also noticed", findings(warnings)),
  ];
}

function downloadButton(link: string, address: string): HTMLElement {
  return h(
    "button",
    {
      type: "button",
      class: "secondary",
      onclick: () => {
        const url = URL.createObjectURL(new Blob([`${link}\n`], { type: "text/plain" }));
        h("a", { href: url, download: `sendrun-${address.slice(0, 8)}.txt` }).click();
        setTimeout(() => URL.revokeObjectURL(url), 1_000);
      },
    },
    "Download link",
  );
}

/** The calls made in this browser, to find their links again. */
export function savedList(): (HTMLElement | false)[] {
  const calls = savedCalls();
  if (calls.length === 0) return [];
  return [
    h("h2", {}, "Made in this browser"),
    h(
      "ul",
      { class: "panel rows" },
      ...calls.map(({ link, title, savedAt }) =>
        h("li", {}, h("a", { href: link.slice(link.indexOf("#")) }, title), savedAt > 0 && h("span", { class: "meta" }, dateText(BigInt(Math.floor(savedAt / 1_000))))),
      ),
    ),
  ];
}
