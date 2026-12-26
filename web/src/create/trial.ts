import { account, createTestAccount, useTestAccount } from "../account.ts";
import { actionButton, fill, h } from "../dom.ts";
import { notKept, showError, slowSteps } from "../notice.ts";

/** For a visitor without a wallet: from nothing to an address in one click. */
export interface Trial {
  readonly root: HTMLElement;
  /** Shows it only to a visitor without an account. */
  refresh(): void;
}

/**
 * @param submit the button of the form, the main one once this part is hidden
 * @param create fills the form with the address of the test account and goes
 * on; gives the title of the answer, if there is one
 */
export function trial(submit: HTMLElement, create: (address: string) => Promise<HTMLElement | null>): Trial {
  const message = h("div", { role: "status" });
  const root = h(
    "div",
    { class: "stack" },
    h("div", { class: "actions" }, actionButton("Try it with a test account", start)),
    h("p", { class: "hint" }, "No wallet needed: a throwaway key kept in this browser, with free test money. It fills in the refund address, then creates the address."),
    message,
  );

  async function start(say: (text: string) => void): Promise<void> {
    fill(message);
    const steps = slowSteps(message, say);
    steps.say("Asking the faucet…");
    let kept = true;
    try {
      if (!useTestAccount()) ({ kept } = await createTestAccount());
    } catch (error) {
      showError(message, error);
      return;
    } finally {
      steps.stop();
    }
    const title = await create(account()!.address);
    if (!kept) (title ?? root).after(notKept());
    setTimeout(refresh);
  }

  function refresh(): void {
    // Not while it runs: its button says what is going on.
    root.hidden = account() !== undefined && root.querySelector("[aria-busy=true]") === null;
    // One main button at a time.
    submit.className = root.hidden ? "primary" : "secondary";
  }

  return { root, refresh };
}
