import {
  account,
  buyTestUsdc,
  connectWallet,
  createTestAccount,
  deleteTestAccount,
  disconnect,
  fund,
  onAccount,
  readHoldings,
  refreshWallet,
  useTestAccount,
} from "./account.ts";
import { actionButton, copyButton, fill, h, outside } from "./dom.ts";
import { USDC, XLM } from "./network.ts";
import { notice, showError, slowSteps, WALLET } from "./notice.ts";
import { readTestKey } from "./store.ts";
import { money, shorten, strangerName } from "./text.ts";

const heading = h("h2", { id: "account-title" });
const body = h("div", { class: "stack" });
const message = h("div", { role: "status" });
const dialog = h(
  "dialog",
  { "aria-labelledby": "account-title" },
  h("div", { class: "dialog-head" }, heading, h("button", { type: "button", class: "quiet", onclick: () => dialog.close() }, "Close")),
  message,
  body,
);

/** Opens the panel to choose, read or leave the account. Focus comes back after. */
export function openAccount(reason?: string): void {
  fill(message, reason !== undefined && notice("info", reason));
  render();
  dialog.showModal();
}

/** Puts the account button in the header. */
export function mountAccount(place: HTMLElement): void {
  document.body.append(dialog);
  const button = h("button", { type: "button", class: "secondary", "aria-haspopup": "dialog", onclick: () => openAccount() });
  const label = () => {
    const me = account();
    button.textContent = me ? `${me.kind === "wallet" ? "Wallet" : "Test account"} ${shorten(me.address)}` : "Connect an account";
  };
  label();
  onAccount(() => {
    label();
    if (dialog.open) render();
  });
  fill(place, button);
}

/** A button of the panel, with its error right below. */
function attempt(label: string, doing: string, action: () => Promise<void>, kind = "primary"): HTMLElement {
  const outcome = h("div", { role: "status" });
  const button = actionButton(
    label,
    async (say) => {
      fill(message);
      fill(outcome);
      const steps = slowSteps(outcome, say);
      steps.say(doing);
      try {
        await action();
      } catch (error) {
        showError(outcome, error);
      } finally {
        steps.stop();
      }
    },
    kind,
  );
  return h("div", { class: "stack" }, h("div", { class: "actions" }, button), outcome);
}

function render(): void {
  const me = account();
  heading.textContent = me ? (me.kind === "wallet" ? "Your wallet" : "Your test account") : "Choose an account";
  fill(body, ...(me ? connected(me.address) : choices()));
}

function choices(): HTMLElement[] {
  const known = readTestKey() !== null;
  return [
    h(
      "section",
      {},
      h("h3", {}, "Browser wallet"),
      h("p", {}, "Varial (formerly Freighter), set to Test Net. ", outside("https://varialwallet.com/", "Get the extension")),
      attempt("Connect wallet", WALLET, async () => {
        await connectWallet();
        const me = account();
        if (!me?.wrongNetwork && !me?.networkUnread) dialog.close();
      }),
    ),
    h(
      "section",
      {},
      h("h3", {}, "No wallet? Use a test account"),
      h(
        "p",
        {},
        "A throwaway key made in this browser and kept only here, with free test money from the public faucet. It is not a wallet: never send it anything of value.",
      ),
      known
        ? h("button", { type: "button", class: "secondary", onclick: () => (useTestAccount() ? dialog.close() : (deleteTestAccount(), render())) }, "Use my test account")
        : attempt(
            "Create a test account",
            "Asking the faucet…",
            async () => {
              const { kept } = await createTestAccount();
              if (kept) dialog.close();
              else fill(message, notice("warn", "This browser does not keep data", "The test account disappears when you close or reload this page."));
            },
            "secondary",
          ),
    ),
  ];
}

function connected(address: string): (HTMLElement | false)[] {
  const me = account()!;
  const holdings = h("div", { "aria-live": "polite" }, h("p", {}, "Reading the balances…"));
  const readAgain = async (): Promise<void> => {
    try {
      const { exists, xlm, usdc } = await readHoldings(address);
      if (account()?.address !== address) return;
      const faucet = attempt(
        "Get test XLM",
        "Asking the faucet…",
        async () => {
          await fund(address);
          await readAgain();
        },
        "secondary",
      );
      const usdcOffer =
        me.kind === "test"
          ? attempt(
              "Buy 5 test USDC",
              "Buying…",
              async () => {
                await buyTestUsdc();
                await readAgain();
              },
              "secondary",
            )
          : h("p", {}, "To pay in USDC, accept the asset in your wallet, then use ", outside("https://faucet.circle.com/", "Circle's faucet"), ".");
      fill(
        holdings,
        exists
          ? h("dl", { class: "facts" }, h("dt", {}, "XLM"), h("dd", {}, money(xlm, XLM)), h("dt", {}, "USDC"), h("dd", {}, usdc === undefined ? "Not accepted by this account yet" : money(usdc, USDC)))
          : notice("info", "This account does not exist on testnet yet", "It needs test XLM first. They are free."),
        h("div", { class: "actions" }, !exists && faucet, exists && usdcOffer),
      );
    } catch (error) {
      showError(holdings, error, attempt("Try again", "Reading…", readAgain, "secondary"));
    }
  };
  const elsewhere = me.wrongNetwork !== undefined || me.networkUnread === true;
  if (!elsewhere) void readAgain();

  return [
    h("p", { class: "address" }, address),
    h("div", { class: "actions" }, copyButton("Copy address", address)),
    elsewhere
      ? notice(
          "warn",
          me.networkUnread ? "The network of your wallet could not be read" : `Your wallet is on ${strangerName(me.wrongNetwork!)}`,
          "This page only works on testnet. Open the extension, choose Test Net in its network menu, then check again.",
          h("div", { class: "actions" }, attempt("Check the network again", "Checking…", refreshWallet, "secondary")),
        )
      : holdings,
    h("hr", {}),
    me.kind === "wallet"
      ? h("div", { class: "actions" }, h("button", { type: "button", class: "secondary", onclick: disconnect }, "Disconnect wallet"))
      : testAccountEnd(address),
  ];
}

/** Leaving keeps the key; deleting it asks first, in place. */
function testAccountEnd(address: string): HTMLElement {
  const place = h("div", {});
  const remove = h("button", { type: "button", class: "danger", onclick: () => ask() }, "Delete test account…");
  const first = () => fill(place, h("div", { class: "actions" }, h("button", { type: "button", class: "secondary", onclick: disconnect }, "Stop using it"), remove));
  const ask = () => {
    const cancel = h("button", { type: "button", class: "secondary", onclick: () => (first(), remove.focus()) }, "Keep it");
    fill(
      place,
      notice(
        "warn",
        `Delete test account ${shorten(address)}?`,
        "Its key exists only in this browser. Refunds sent to it later could not be used by anyone.",
        h("div", { class: "actions" }, cancel, h("button", { type: "button", class: "danger", onclick: deleteTestAccount }, "Delete test account")),
      ),
    );
    cancel.focus();
  };
  first();
  return place;
}
