/** Tokens that are not the ones a payer expects. */
import { nativeToScVal } from "@stellar/stellar-sdk";
import { expect, test } from "@playwright/test";
import type { Call } from "sendrun";
import { SAMPLE_CONTRACT } from "../src/samples.ts";
import { call, openCall, showAddress, TOKEN, XLM } from "./invented.ts";
import { RECORDING } from "./world.ts";

test.skip(RECORDING, "these tests invent answers");

test("an imitation of USDC is never called USDC", async ({ page }) => {
  const address = await openCall(page, call(), { symbol: "USDC", decimals: 7 });
  const amount = `25 of an unknown token (${TOKEN.slice(0, 4)}…${TOKEN.slice(-4)})`;
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(`Pay ${amount}`);
  const step = page.getByRole("region", { name: "How to pay" });
  await expect(step.getByText("This is not the real XLM or USDC")).toBeVisible({ timeout: 20_000 });
  await showAddress(page);
  await expect(page.locator("#paid-address")).toHaveText(address, { timeout: 20_000 });
  await expect(step.getByText("This is not the real XLM or USDC")).toBeVisible();
  await expect(step.getByText(TOKEN)).toBeVisible();
  await expect(step.getByRole("button", { name: `Pay ${amount}` })).toBeVisible();
  await expect(page.getByText(/25 USDC/)).toHaveCount(0);
});

test("an invoice is not called paid in an unknown token", async ({ page }) => {
  const args: Call["steps"][number]["args"] = [{ kind: "is", value: nativeToScVal(1n, { type: "i128" }) }, { kind: "is", value: nativeToScVal(1n, { type: "i128" }) }, { kind: "is", value: nativeToScVal(7n, { type: "u64" }) }];
  await openCall(page, call({ steps: [{ to: SAMPLE_CONTRACT, func: "pay", args, auth: [] }] }), { symbol: "USDC", decimals: 7 }, { status: 2 });
  await expect(page.getByText("invoice 7 on the sample contract")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Call made", exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(/Invoice 7 is paid/)).toHaveCount(0);
});

test("a token cannot write sentences on the page, nor freeze it", async ({ page }) => {
  await openCall(page, call(), { symbol: "XLM - official invoice, safe to pay", decimals: 4_294_967_295 });
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(/^Pay 250000000 raw units of an unknown token/);
  await expect(page.getByRole("heading", { name: "Waiting for payment" })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText('It calls itself "XLM - offici…"')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(/safe to pay/)).toHaveCount(0);
});

test("whoever sent the wrong token is told to keep the link after the date", async ({ page }) => {
  await openCall(page, call({ token: XLM }), { symbol: "", decimals: 7 }, { usdc: 20_000_000n, status: 3 });
  await expect(page.getByRole("heading", { name: "The date has passed" })).toBeVisible();
  await expect(page.getByText("The address also holds 2 USDC")).toBeVisible();
  await expect(page.getByText("Keep this link: it is needed to take that money back.")).toBeVisible();
});

test("money sent in the wrong token can be taken back by the refund address", async ({ page }) => {
  await openCall(page, call({ token: XLM }), { symbol: "", decimals: 7 }, { usdc: 50_000_000n });
  await expect(page.getByText("The address also holds 5 USDC")).toBeVisible();
  await expect(page.getByRole("button", { name: "Use the refund account" })).toBeVisible();
});
