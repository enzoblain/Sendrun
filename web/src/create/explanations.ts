import { h, outside } from "../dom.ts";

/** Who needs an address that makes a call, by an example. */
export const lead = (): HTMLElement =>
  h(
    "div",
    { class: "lead stack" },
    h("p", {}, "An example: a small shop takes payments through an invoice contract. A client sends 25 XLM to that contract, from any wallet that can send to a contract address. The money arrives, but the invoice stays open: a contract does not learn of a transfer until someone calls it, and here only the shop's server may report it. If that server is down, the client has paid and the contract does not know."),
    h("p", {}, "With Sendrun, the address itself means \"pay invoice 42\". Once the money is there, anyone with the full call (payment link or announcement) can trigger it; otherwise the money can be refunded. It works with calls that anyone can make and that give nothing to the payer, such as paying an invoice. The target contract is not modified."),
  );

/** Where it stands next to what already exists: after the button to try it, which must show on the first screen of a phone. */
export const comparison = (): HTMLElement =>
  h(
    "div",
    { class: "lead stack" },
    h("p", {}, "Why not a \"Pay\" button? It is enough for a client connected to the shop's app. Sendrun is for the one who can only send money, from a wallet that accepts contract addresses."),
    h("p", {}, "Muxed addresses (W…) label a payment. A Sendrun address makes the call, once someone triggers it."),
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
      h("li", {}, h("strong", {}, "Trigger. "), "Once the money is there, anyone with the full call (payment link or announcement) can make it or, after the date, trigger the refund."),
    ),
    h("p", {}, "The contract that gets paid is not modified. ", outside("https://github.com/enzoblain/Sendrun#how-it-works", "Read how the contracts work")),
    h("h2", {}, "Limits"),
    h(
      "ul",
      { class: "plain-list" },
      h("li", {}, "The wallet must be able to send to a contract address (C…). One that only makes classic payments cannot. No real wallet was tried with this version. We tested no exchange: do not count on a withdrawal from one."),
      h("li", {}, "If the full call is lost, the money of its address is stuck: keep the payment link."),
      h("li", {}, "A contract can change its behavior after the check."),
    ),
  );
