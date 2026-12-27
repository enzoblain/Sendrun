import { transactionUrl } from "sendrun";
import { copyButton, fill, h, outside } from "./dom.ts";
import { SAMPLE_CONTRACT } from "./samples.ts";
import { explain, plain, sentence } from "./text.ts";

/** How serious a message is. */
export type Tone = "info" | "good" | "warn" | "bad";

const MARKS: Record<Tone, string> = { info: "Note", good: "Checked", warn: "Attention", bad: "Problem" };

/** A framed message. The tone is written too, never given by the color alone. */
export function notice(tone: Tone, title: string, ...content: (Node | string | false | undefined)[]): HTMLElement {
  return h(
    "div",
    { class: `notice ${tone}` },
    h("p", { class: "notice-title" }, h("span", { class: "visually-hidden" }, `${MARKS[tone]}: `), title),
    ...content.map((item) => (typeof item === "string" ? h("p", {}, item) : item)),
  );
}

/**
 * Reasons and warnings of the SDK, each in one sentence, with its exact text
 * and code one click away. The one contract this page knows is named.
 */
export function findings(list: readonly { readonly code: string; readonly message: string }[]): HTMLElement {
  return h(
    "div",
    { class: "stack" },
    h(
      "ul",
      { class: "findings" },
      ...list.map((item) => {
        const isSample = item.code === "UNKNOWN_TARGET" && item.message.includes(SAMPLE_CONTRACT);
        return h("li", {}, sentence(item), isSample && ". This one is the sample contract of this page");
      }),
    ),
    list.length > 0 &&
      h(
        "details",
        {},
        h("summary", {}, "Show technical details"),
        h("ul", { class: "findings" }, ...list.map(({ code, message }) => h("li", { class: "detail" }, h("code", {}, code), `: ${plain(message)}`))),
      ),
  );
}

/** Shows an error in `region`, which is a live region, with a way out. */
export function showError(region: HTMLElement, error: unknown, retry?: HTMLElement): void {
  const { title, advice, detail, hash } = explain(error);
  const report = JSON.stringify({ title, detail, hash, at: new Date().toISOString() });
  fill(
    region,
    notice(
      "bad",
      title,
      advice,
      detail !== undefined && h("details", {}, h("summary", {}, "Show details"), h("p", { class: "detail" }, detail), copyButton("Copy error details", report)),
      hash !== undefined && h("p", {}, outside(transactionUrl(hash), "View the transaction")),
      retry && h("div", { class: "actions" }, retry),
    ),
  );
}

/** Said once, when a new test account will not outlive the page. */
export const notKept = (): HTMLElement => notice("warn", "This browser does not keep data", "The test account disappears when you close or reload this page.");

/** Grey shapes where content will come, with words for screen readers. */
export const skeleton = (text: string, lines: number): HTMLElement =>
  h("div", { "aria-busy": "true" }, h("p", {}, text), ...Array.from({ length: lines }, () => h("div", { class: "bone", "aria-hidden": "true" })));

/** Tells that a wait is longer than usual. Stop it when the wait ends. */
export function slowNotice(region: HTMLElement, after = 8_000): () => void {
  const text = h("p", { class: "slow" }, "The public testnet server is slow. Still trying…");
  const timer = setTimeout(() => region.append(text), after);
  return () => {
    clearTimeout(timer);
    text.remove();
  };
}

/** What a button says while it waits for a person, not for the server. */
export const WALLET = "Waiting for the wallet…";

/**
 * Follows an action step by step: `region` says when the server is slow to
 * finish one. Stop it when the action ends.
 */
export function slowSteps(region: HTMLElement, say: (text: string) => void): { say: (text: string) => void; stop: () => void } {
  let stop = (): void => undefined;
  return {
    say: (text) => {
      stop();
      stop = text === WALLET ? () => undefined : slowNotice(region);
      say(text);
    },
    stop: () => stop(),
  };
}
