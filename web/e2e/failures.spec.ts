import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { checkPage } from "./steps.ts";

const RPC = "https://soroban-testnet.stellar.org/**";

/** A payment link for a call that the contracts and the SDK also test. */
function paymentLink(): string {
  const { vectors } = JSON.parse(readFileSync(new URL("../../contracts/addresses.json", import.meta.url), "utf8")) as { vectors: { call_xdr: string }[] };
  return `./#call=${vectors[0]!.call_xdr.replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "")}`;
}

async function fillOrder(page: Page): Promise<void> {
  await page.getByLabel("Refund address").fill("GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H");
}

test("a server that is down is neither a danger nor a green light", async ({ page }) => {
  await page.route(RPC, (route) => route.abort());
  await page.goto("./");
  await fillOrder(page);
  await page.getByRole("button", { name: "Create the address" }).click();
  await expect(page.getByRole("heading", { name: "Could not be checked: no address was made" })).toBeFocused({ timeout: 20_000 });
  await expect(page.getByText("This says nothing about the contract.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Check again" })).toBeVisible();
  // The answer was about the call as it was.
  await page.getByLabel("Amount").fill("6");
  await expect(page.getByRole("button", { name: "Check again" })).toHaveCount(0);

  await page.goto(paymentLink());
  await expect(page.getByRole("main").getByText("This call could not be checked")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("button", { name: "Read it again" })).toBeVisible();
  // The call is in the link: it is readable all the same.
  await expect(page.getByRole("main").getByText("Refunds go to", { exact: true })).toBeVisible();
  await expect(page.locator("#paid-address")).toHaveCount(0);
  await checkPage(page);
});

test("a slow server is said to be slow", async ({ page }) => {
  await page.route(RPC, () => new Promise(() => {}));
  await page.goto("./");
  await fillOrder(page);
  await page.getByRole("button", { name: "Create the address" }).click();
  await expect(page.getByRole("button", { name: "Checking the contract…" })).toHaveAttribute("aria-busy", "true");
  await expect(page.getByText("The public testnet server is slow. Still trying…")).toBeVisible({ timeout: 12_000 });
});

test("a damaged link is refused", async ({ page }) => {
  await page.goto(paymentLink().slice(0, -20));
  await expect(page.getByRole("heading", { name: "This payment link cannot be read" })).toBeVisible();
  await checkPage(page);
});

test("the form says what is missing, and keeps what was typed", async ({ page }) => {
  await page.goto("./");
  await page.getByLabel("Amount").fill("1,000");
  await page.getByLabel("Invoice number").fill("INV-1");
  await expect(page.getByText("can be read in two ways")).toBeVisible();
  await page.getByRole("button", { name: "Create the address" }).click();
  await expect(page.getByText("3 fields need attention")).toBeVisible();
  await expect(page.getByLabel("Invoice number")).toBeFocused();
  await expect(page.getByLabel("Refund address")).toHaveAttribute("aria-invalid", "true");
  await checkPage(page);

  await page.getByLabel("Invoice number").fill("77");
  await page.reload();
  await expect(page.getByLabel("Invoice number")).toHaveValue("77");
  await page.getByRole("button", { name: "Clear the form" }).click();
  await expect(page.getByLabel("Amount")).toHaveValue("5");
});

/** Answers like the wallet extension, which talks through window messages. */
function fakeWallet(): void {
  const wallet = { passphrase: "Public Global Stellar Network ; September 2015", network: "PUBLIC", declines: true };
  Object.assign(window, { wallet });
  addEventListener("message", ({ data }) => {
    if (data?.source !== "FREIGHTER_EXTERNAL_MSG_REQUEST") return;
    const publicKey = "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H";
    const declined = { publicKey: "", apiError: { code: -4, message: "The user rejected this request." } };
    const answers: Record<string, object> = {
      REQUEST_CONNECTION_STATUS: { isConnected: true },
      REQUEST_ALLOWED_STATUS: { isAllowed: true },
      REQUEST_ACCESS: wallet.declines ? declined : { publicKey },
      REQUEST_PUBLIC_KEY: { publicKey },
      REQUEST_NETWORK_DETAILS: { networkDetails: { network: wallet.network, networkPassphrase: wallet.passphrase, networkUrl: "" } },
    };
    postMessage({ source: "FREIGHTER_EXTERNAL_MSG_RESPONSE", messagedId: data.messageId, ...answers[data.type] }, location.origin);
  });
}

test("no wallet, a refusal, then a wallet on another network", async ({ page }) => {
  await page.route(RPC, (route) => route.abort());
  await page.goto("./");
  const opener = page.getByRole("button", { name: "Connect an account" });
  const panel = page.getByRole("dialog");
  await opener.click();
  await panel.getByRole("button", { name: "Connect wallet" }).click();
  await expect(panel.getByText("No wallet extension was found in this browser")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(opener).toBeFocused();

  await page.addInitScript(fakeWallet);
  await page.reload();
  await opener.click();
  await panel.getByRole("button", { name: "Connect wallet" }).click();
  await expect(panel.getByText("The request was declined in the wallet")).toBeVisible();
  await page.evaluate("wallet.declines = false");
  await panel.getByRole("button", { name: "Connect wallet" }).click();
  await expect(panel.getByText("Your wallet is on PUBLIC")).toBeVisible();
  await checkPage(page);
  await page.evaluate("wallet.passphrase = ''");
  await panel.getByRole("button", { name: "Check the network again" }).click();
  await expect(panel.getByText("The network of your wallet could not be read")).toBeVisible();
  await page.evaluate("wallet.passphrase = 'Test SDF Network ; September 2015'");
  await panel.getByRole("button", { name: "Check the network again" }).click();
  await expect(panel.getByRole("button", { name: "Check the network again" })).toBeHidden();
  await panel.getByRole("button", { name: "Close" }).click();
  await expect(page.getByLabel("Refund address")).toHaveValue(/^GBRPY/);
  await page.getByRole("button", { name: /^Wallet GBRP/ }).click();
  await panel.getByRole("button", { name: "Disconnect wallet" }).click();
  await expect(panel.getByRole("button", { name: "Connect wallet" })).toBeVisible();
});
