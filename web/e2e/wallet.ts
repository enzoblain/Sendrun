/** A wallet extension, played by the tests. */
import type { Page } from "@playwright/test";
import { Keypair, TransactionBuilder, type Transaction } from "@stellar/stellar-sdk";
import { TESTNET } from "sendrun";

/** Runs in the page: answers like the extension, which talks through window messages. */
export function fakeWallet(options: { publicKey: string; passphrase: string; declines: boolean }): void {
  const wallet = { network: "PUBLIC", ...options };
  Object.assign(window, { wallet });
  addEventListener("message", async ({ data }) => {
    if (data?.source !== "FREIGHTER_EXTERNAL_MSG_REQUEST") return;
    const { publicKey } = wallet;
    const declined = { publicKey: "", apiError: { code: -4, message: "The user rejected this request." } };
    const signature = async () => ({ signedTransaction: await (window as unknown as { walletSigns(xdr: string): Promise<string> }).walletSigns(data.transactionXdr), signerAddress: publicKey });
    const answers: Record<string, () => object | Promise<object>> = {
      REQUEST_CONNECTION_STATUS: () => ({ isConnected: true }),
      REQUEST_ALLOWED_STATUS: () => ({ isAllowed: true }),
      REQUEST_ACCESS: () => (wallet.declines ? declined : { publicKey }),
      REQUEST_PUBLIC_KEY: () => ({ publicKey }),
      REQUEST_NETWORK_DETAILS: () => ({ networkDetails: { network: wallet.network, networkPassphrase: wallet.passphrase, networkUrl: "" } }),
      SUBMIT_TRANSACTION: () => (wallet.declines ? declined : signature()),
    };
    postMessage({ source: "FREIGHTER_EXTERNAL_MSG_RESPONSE", messagedId: data.messageId, ...(await answers[data.type]?.()) }, location.origin);
  });
}

/**
 * Hands the key of the test account to a wallet extension, and connects it:
 * the recorded answers stay those of the same account.
 */
export async function moveToWallet(page: Page): Promise<{
  /** Changes what the wallet signs. */
  replace?: ((asked: Transaction) => Transaction) | undefined;
  /** How many signatures were asked for. */
  asked: number;
}> {
  const wallet: Awaited<ReturnType<typeof moveToWallet>> = { asked: 0 };
  const keys = Keypair.fromSecret((await page.evaluate(() => localStorage.getItem("sendrun.test-key")))!);
  await page.exposeFunction("walletSigns", (xdr: string) => {
    wallet.asked++;
    const asked = TransactionBuilder.fromXdr(xdr, TESTNET.passphrase) as Transaction;
    const signed = wallet.replace?.(asked) ?? asked;
    signed.sign(keys);
    return signed.toXdr();
  });
  await page.evaluate(fakeWallet, { publicKey: keys.publicKey(), passphrase: TESTNET.passphrase, declines: false });
  const panel = page.getByRole("dialog");
  await page.getByRole("button", { name: /^Test account G/ }).click();
  await panel.getByRole("button", { name: "Stop using it" }).click();
  await panel.getByRole("button", { name: "Connect wallet" }).click();
  await panel.waitFor({ state: "hidden" });
  return wallet;
}
