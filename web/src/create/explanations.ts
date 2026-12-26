import { h, outside } from "../dom.ts";

/** Who needs an address that makes a call, by an example. */
export const lead = (): HTMLElement =>
  h(
    "div",
    { class: "lead stack" },
    h("p", {}, "An example: a small shop takes payments through an invoice contract. A client sends 25 XLM to that contract from the Send screen of a wallet. The money arrives, but the invoice stays open: a contract does not learn of a transfer until someone calls it, and here only the shop's server may report it. If that server is down, the client has paid and the contract does not know."),
    h("p", {}, "With Sendrun, the address itself means \"pay invoice 42\". Once the money is there, anyone can trigger the call; otherwise the money can be refunded. It works with calls that anyone can make and that give nothing to the payer, such as paying an invoice. The target contract is not modified."),
    h("p", {}, "Why not a \"Pay\" button? It is enough for a client connected to the shop's app. Sendrun is for the one who only has a Send screen that accepts contract addresses."),
  );

/** The three steps, and what can go wrong. */
export const howItWorks = (): HTMLElement =>
  h(
    "aside",
    { class: "stack" },
    h("h2", {}, "How it works"),
    h(
      "ol",
      { class: "steps" },
      h("li", {}, h("strong", {}, "Create. "), "The address is computed from the whole call: contract, function, arguments, amount, date and refund address."),
      h("li", {}, h("strong", {}, "Pay. "), "The payer opens your link, says where a refund should go, and sends the money like any transfer."),
      h("li", {}, h("strong", {}, "Trigger. "), "Anyone can make the call once the money is there. After the date, anyone can trigger the refund."),
    ),
    h("p", {}, "The contract that gets paid is not modified. ", outside("https://github.com/enzoblain/Sendrun#how-it-works", "Read how the contracts work")),
    h("h2", {}, "Limits"),
    h(
      "ul",
      { class: "plain-list" },
      h("li", {}, "The wallet must be able to send to a contract address (C…). One that only makes classic payments cannot. We tested no exchange."),
      h("li", {}, "If the full call is lost, the money of its address is stuck: keep the payment link."),
      h("li", {}, "A contract can change its behavior after the check."),
    ),
  );
