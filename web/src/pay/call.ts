import { callToLink, describeSteps, encodeCall, type Call, type ContractInterface, type DescribedSub } from "sendrun";
import { copyButton, h, outside } from "../dom.ts";
import { contractUrl, TOKENS } from "../network.ts";
import { SAMPLE_CONTRACT } from "../samples.ts";
import { dateText, isEndless, isKnownToken, money, shorten, type Unit } from "../text.ts";

/** The payment link of a call, on this page. */
export const linkOf = (call: Call): string => callToLink(location.href.split("#")[0]!, call);

/** Invoice number, for the sample contract alone: its meaning is known. */
export function invoiceOf(call: Call): bigint | undefined {
  const [step, ...others] = call.steps;
  const id = step?.args[2];
  if (others.length > 0 || step?.to !== SAMPLE_CONTRACT || step.func !== "pay") return undefined;
  return id?.kind === "is" && id.value.type === "scvU64" ? id.value.u64 : undefined;
}

/** One sentence: what the link is for, and what happens without a payment. */
export function purposeOf(call: Call, amount: string, owed: boolean): (Node | string | false)[] {
  const invoice = invoiceOf(call);
  const aim =
    invoice !== undefined
      ? `to pay invoice ${invoice} on the sample contract`
      : `to call ${call.steps.map(({ func, to }) => `${func} on ${to === SAMPLE_CONTRACT ? "the sample contract" : `contract ${shorten(to)}`}`).join(", then ")}`;
  const otherwise =
    isEndless(call.until)
      ? `It has no end date: only the refund address, ${shorten(call.refund)}, can take the money back.`
      : `If the call has not been made by ${dateText(call.until)}, anyone with this link can send the money back to ${shorten(call.refund)}.`;
  return [owed ? "This link asks for " : "This link was made to send ", h("strong", {}, amount), ` ${aim}. `, owed && otherwise];
}

/** The contracts of the call, each once. */
const contractsOf = (call: Call): string[] => [...new Set(call.steps.map(({ to }) => to))];

/** A full address that opens the explorer. */
const addressLink = (address: string): HTMLElement => h("a", { class: "address", href: contractUrl(address), target: "_blank", rel: "noopener noreferrer" }, address);

/** Where to see what the contracts of the call received, whoever paid. */
export const contractLinks = (call: Call): HTMLElement =>
  h("p", { class: "solo" }, ...contractsOf(call).flatMap((to) => [outside(contractUrl(to), `View the contract ${shorten(to)} in the explorer`), " "]));

/** What must stay in view, whatever is folded. */
export function callTerms(call: Call, token: Unit): HTMLElement {
  const contracts = contractsOf(call);
  return h(
    "dl",
    { class: "facts" },
    h("dt", {}, call.once ? "Amount" : "Least amount"),
    h("dd", {}, money(call.amount, token)),
    !isKnownToken(token.address) && h("dt", {}, "Unknown token"),
    !isKnownToken(token.address) && h("dd", {}, addressLink(token.address)),
    h("dt", {}, contracts.length === 1 ? "Contract" : "Contracts"),
    h("dd", {}, ...contracts.map((to) => h("div", {}, addressLink(to)))),
    h("dt", {}, "Last moment"),
    h("dd", {}, dateText(call.until)),
    h("dt", {}, "Use"),
    h("dd", {}, call.once ? "Once: a second payment goes to the refund address" : "Permanent: the call can run again each time the address holds enough"),
    h("dt", {}, "Refunds go to"),
    h("dd", { class: "address" }, call.refund),
  );
}

/** What the call does, step by step. */
export function callDetails(call: Call, interfaces: ReadonlyMap<string, ContractInterface>, token: Unit): HTMLElement[] {
  const steps = describeSteps(call, interfaces);
  return [
    h("p", {}, "Money sent to the address can only be used for this call, or go back to the refund address."),
    h(
      "div",
      { class: "panel stack" },
      ...steps.map((step, index) =>
        h(
          "div",
          { class: "stack" },
          steps.length > 1 && h("h3", {}, `Step ${index + 1} of ${steps.length}`),
          h("p", {}, "It calls ", h("strong", { class: "mono" }, step.func), " on ", who(step.to), ", with:"),
          argsTable(step, call, token),
          step.auth.length > 0 &&
            h(
              "div",
              { class: "stack" },
              h("p", {}, "The contract may also do this in the name of the paid address, and nothing else:"),
              ...step.auth.map((sub) => h("div", { class: "nested" }, h("p", {}, h("strong", { class: "mono" }, sub.func), " on ", who(sub.to)), argsTable(sub, call, token))),
            ),
        ),
      ),
    ),
  ];
}

function who(address: string): HTMLElement {
  const known = TOKENS.find((token) => token.address === address);
  const name = address === SAMPLE_CONTRACT ? "the sample contract of this page" : known ? `the ${known.symbol} token contract` : "the contract";
  return h("span", {}, `${name} `, addressLink(address));
}

function argsTable({ func, args }: DescribedSub, call: Call, token: Unit): HTMLElement {
  if (args.length === 0) return h("p", {}, "No argument.");
  return h(
    "div",
    { class: "table", tabindex: 0, role: "region", "aria-label": `Arguments of ${func}` },
    h(
      "table",
      {},
      h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "Argument"), h("th", { scope: "col" }, "Type"), h("th", { scope: "col" }, "Value"))),
      h(
        "tbody",
        {},
        ...args.map(({ name, type, value }, index) => {
          const amount = type === "i128" && value === String(call.amount) ? ` (${money(call.amount, token)})` : "";
          const known = TOKENS.find(({ address }) => address === value);
          const symbol = known ? ` (${known.symbol})` : "";
          return h(
            "tr",
            {},
            h("th", { scope: "row" }, name ?? `#${index + 1}`),
            h("td", {}, h("code", { class: "type" }, type)),
            h("td", { class: "address" }, `${value}${amount}${symbol}`),
          );
        }),
      ),
    ),
  );
}

/** For watchers, and for whoever follows the call from somewhere else. */
export function linkDetails(call: Call, announcing: HTMLElement): HTMLElement {
  const link = linkOf(call);
  return h(
    "details",
    {},
    h("summary", {}, "Link and encoded call"),
    h(
      "div",
      { class: "stack" },
      h("p", {}, "The link holds the full call. It works for as long as the address holds money, even when the network has forgotten the announcement."),
      h("div", { class: "actions" }, copyButton("Copy payment link", link), copyButton("Copy encoded call", encodeCall(call))),
      announcing,
    ),
  );
}
