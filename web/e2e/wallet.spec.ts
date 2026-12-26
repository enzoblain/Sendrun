/** Paying with a wallet extension, which can be on another account or network, or lie. */
import { Account, Asset, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { expect, test } from "@playwright/test";
import { TESTNET } from "sendrun";
import { ACCOUNT } from "./invented.ts";
import { toPayment } from "./steps.ts";
import { moveToWallet } from "./wallet.ts";
import { RECORDING } from "./world.ts";

test.skip(RECORDING, "these tests replay recorded answers");

test("another transaction signed by the wallet is not sent", async ({ page }) => {
  const world = await toPayment(page);
  const wallet = await moveToWallet(page);
  let sent = 0;
  world.intercept = (method, answer) => {
    if (method === "sendTransaction") sent++;
    return answer;
  };
  // From the same account and as valid, but it pays someone else.
  wallet.replace = ({ source, sequence, fee }) =>
    new TransactionBuilder(new Account(source, String(BigInt(sequence) - 1n)), { fee, networkPassphrase: TESTNET.passphrase })
      .addOperation(Operation.payment({ destination: ACCOUNT, asset: Asset.native(), amount: "5" }))
      .setTimeout(120)
      .build();
  const pay = page.getByRole("button", { name: "Pay 5 XLM" });
  await pay.click();
  await expect(page.getByText("The wallet returned another transaction")).toBeVisible();
  expect([wallet.asked, sent]).toEqual([1, 0]);

  // The one that was asked for goes through.
  wallet.replace = undefined;
  await pay.click();
  await expect(page.getByRole("heading", { name: "Paid: the call can be made" })).toBeVisible();
  expect([wallet.asked, sent]).toEqual([2, 1]);
});

test("a new wallet is told to get test XLM, but not when the server is down", async ({ page }) => {
  const world = await toPayment(page, { announced: false });
  await moveToWallet(page);
  await page.locator("summary").getByText("Link and encoded call").click();
  let down = false;
  world.intercept = (method, answer) => {
    if (method !== "getLedgerEntries") return answer;
    return down ? undefined : { jsonrpc: "2.0", result: { entries: [], latestLedger: 20_000 } };
  };
  const main = page.getByRole("main");
  for (const name of ["Pay 5 XLM", "Announce the call"]) {
    down = false;
    await page.getByRole("button", { name }).click();
    await expect(main.getByText("Your account does not exist on testnet yet")).toBeVisible();
    await expect(main.getByText(/choose "Get test XLM"/)).toBeVisible();
    down = true;
    await page.getByRole("button", { name }).click();
    await expect(main.getByText("The testnet server did not answer as expected")).toBeVisible();
    await expect(main.getByText("Your account does not exist on testnet yet")).toHaveCount(0);
  }
});

test("a wallet that changed since the page was opened signs nothing", async ({ page }) => {
  await toPayment(page);
  const wallet = await moveToWallet(page);
  const pay = page.getByRole("button", { name: "Pay 5 XLM" });
  await page.evaluate("wallet.passphrase = 'Public Global Stellar Network ; September 2015'");
  await pay.click();
  await expect(page.getByText("The wallet is on another network")).toBeVisible();
  await page.evaluate("wallet.passphrase = ''");
  await pay.click();
  await expect(page.getByText("The wallet does not say which network it is on")).toBeVisible();
  await page.evaluate("wallet.passphrase = 'Test SDF Network ; September 2015'; wallet.declines = true");
  await pay.click();
  await expect(page.getByText("The request was declined in the wallet")).toBeVisible();
  await page.evaluate(`wallet.publicKey = '${ACCOUNT}'; wallet.declines = false`);
  await pay.click();
  await expect(page.getByText("The account changed")).toBeVisible();
  expect(wallet.asked).toBe(0);
});
