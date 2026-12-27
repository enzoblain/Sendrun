/** What a payer must be protected from: servers and browsers that lie, lose or forget. */
import { Keypair, nativeToScVal, SorobanDataBuilder, StrKey } from "@stellar/stellar-sdk";
import { expect, test } from "@playwright/test";
import { NO_END } from "sendrun";
import { call, keepNothing, openCall, rememberPayment, showAddress, simulated, state, XLM } from "./invented.ts";
import { OWNER } from "./signing.ts";
import { createTestAccount, setDate, toPayment } from "./steps.ts";
import { RECORDING, World } from "./world.ts";

test.skip(RECORDING, "these tests replay or invent answers");

const OTHER = StrKey.encodeContract(new Uint8Array(32).fill(7));

test("an address given by the server is never shown nor paid", async ({ page }) => {
  const world = await toPayment(page);
  const address = await page.locator("#paid-address").textContent();
  let sent = 0;
  world.intercept = (method, answer, func) => {
    if (method === "sendTransaction") sent++;
    return func === "state" ? simulated(state(OTHER, 1n, 0)) : answer;
  };
  // Paying reads the state again: the lie is seen before anything is signed.
  await page.getByRole("button", { name: "Pay 5 XLM" }).click();
  await expect(page.getByRole("heading", { name: "Do not pay: the server gave a wrong address" })).toBeVisible();
  await expect(page.locator("#paid-address")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Pay / })).toHaveCount(0);
  expect(sent).toBe(0);
  // An honest answer does not bring the trust back.
  world.intercept = undefined;
  await page.waitForTimeout(6_000);
  await expect(page.locator("#paid-address")).toHaveCount(0);
  expect(address).not.toBe(OTHER);
});

test("a call that the check refuses is not offered for payment", async ({ page }) => {
  // Without end and refunded to a contract: its money could be stuck for ever.
  await openCall(page, call({ token: XLM, once: false, until: NO_END, refund: OTHER }), { symbol: "", decimals: 7 });
  await expect(page.locator(".notice.bad .notice-title")).toContainText("Do not pay");
  await expect(page.getByText("Waiting for payment")).toBeVisible();
  await expect(page.getByLabel("Where should a refund go?")).toHaveCount(0);
  await expect(page.locator("#paid-address")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Pay / })).toHaveCount(0);
});

test("an address that changes while the page waits stops the payment", async ({ page }) => {
  const world = await toPayment(page);
  world.intercept = (_method, answer, func) => (func === "state" ? simulated(state(OTHER, 1n, 0)) : answer);
  await expect(page.getByRole("heading", { name: "Do not pay: the server gave a wrong address" })).toBeVisible();
  await expect(page.locator("#paid-address")).toHaveCount(0);
});

test("a false balance never raises what is paid", async ({ page }) => {
  const world = await toPayment(page);
  const address = (await page.locator("#paid-address").textContent())!;
  let sent = 0;
  world.intercept = (method, answer, func) => {
    if (method === "sendTransaction") sent++;
    return func === "state" ? simulated(state(address, -9_950_000_000n, 0)) : answer;
  };
  await page.getByRole("button", { name: "Pay 5 XLM" }).click();
  await expect(page.getByRole("heading", { name: "Do not pay: the server gave an impossible balance" })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Pay / })).toHaveCount(0);
  await expect(page.getByText(/1000 XLM/)).toHaveCount(0);
  expect(sent).toBe(0);
});

test("what someone else paid since the page was drawn is not paid again", async ({ page }) => {
  const world = await toPayment(page);
  const address = (await page.locator("#paid-address").textContent())!;
  let sent = 0;
  world.intercept = (method, answer, func) => {
    if (method === "sendTransaction") sent++;
    return func === "state" ? simulated(state(address, 20_000_000n, 0)) : answer;
  };
  await page.getByRole("button", { name: "Pay 5 XLM" }).click();
  await expect(page.getByText("The address changed in the meantime")).toBeVisible();
  await expect(page.getByRole("button", { name: "Pay 3 XLM" })).toBeVisible();
  expect(sent).toBe(0);
});

test("an absurd network fee is not signed", async ({ page }) => {
  const world = await toPayment(page);
  let sent = 0;
  world.intercept = (method, answer, func) => {
    if (method === "sendTransaction") sent++;
    if (func !== "transfer") return answer;
    const result = answer.result as { transactionData: string };
    return { ...answer, result: { ...result, transactionData: new SorobanDataBuilder(result.transactionData).setResourceFee(4_000_000_000n).build().toXdr("base64") } };
  };
  await page.getByRole("button", { name: "Pay 5 XLM" }).click();
  await expect(page.getByText("The network fee is far too high")).toBeVisible();
  expect(sent).toBe(0);
});

test("a payment that landed is not offered again while the server is late", async ({ page }) => {
  // It waits for several readings of the state.
  test.slow();
  const world = await toPayment(page);
  const address = (await page.locator("#paid-address").textContent())!;
  // As if it was announced from another browser.
  await page.evaluate(() => localStorage.setItem("sendrun.calls", "[]"));
  let readings = 0;
  world.intercept = (_method, answer, func) => {
    if (func !== "state") return answer;
    readings++;
    return simulated(state(address, 0n, 0));
  };
  const pay = page.getByRole("button", { name: "Pay 5 XLM" });
  await pay.click();
  await expect(page.locator(".notice-title").getByText("Your payment landed")).toBeVisible({ timeout: 20_000 });
  await page.locator("summary").getByText("Link and encoded call").click();
  await expect(page.getByRole("button", { name: "Announce the call" })).toHaveAccessibleDescription("Your payment landed: wait until the address shows it.");
  await expect(page.getByRole("link", { name: "View the transaction" })).toBeVisible();
  // However many times the server is asked again.
  const before = readings;
  await expect.poll(() => readings, { timeout: 20_000 }).toBeGreaterThan(before + 3);
  await expect(pay).toHaveCount(0);
  world.intercept = undefined;
  await expect(page.getByRole("heading", { name: "Paid: the call can be made" })).toBeVisible();
  await expect(page.getByText("Your payment landed")).toHaveCount(0);
});

test("the answer to an announcement is next to its button", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const world = await toPayment(page, { announced: false });
  await page.getByText("Link and encoded call").click();
  const button = page.getByRole("button", { name: "Announce the call" });
  world.intercept = (_method, answer, func) => (func === "announce" ? undefined : answer);
  await button.click();
  await expect(page.locator(".notice.bad")).toBeInViewport();
  await expect(button).toBeInViewport();
  world.intercept = undefined;
  await button.click();
  await expect(page.getByText("The call is announced")).toBeInViewport();
  await expect(page.locator(".notice.bad")).toHaveCount(0);
  await expect(button).toHaveCount(0);
});

test("a tab opened earlier does not pay what another tab has sent", async ({ page }) => {
  const world = await toPayment(page);
  const address = (await page.locator("#paid-address").textContent())!;
  let sent = 0;
  world.intercept = (method, answer) => {
    if (method === "sendTransaction") sent++;
    return answer;
  };
  await rememberPayment(page, address, world);
  const pay = page.getByRole("button", { name: "Pay 5 XLM" });
  await pay.click();
  await expect(page.getByText("The result is unknown")).toBeVisible();
  await expect(pay).toHaveCount(0);
  expect(sent).toBe(0);
});

test("a payment sent by another tab while this one signs is not sent twice", async ({ page }) => {
  const world = await toPayment(page);
  const address = (await page.locator("#paid-address").textContent())!;
  let sent = 0;
  world.intercept = async (method, answer, func) => {
    if (method === "sendTransaction") sent++;
    if (method === "getTransaction") return undefined;
    if (func === "transfer") await rememberPayment(page, address, world);
    return func === "state" ? simulated(state(address, 0n, 0)) : answer;
  };
  await page.getByRole("button", { name: "Pay 5 XLM" }).click();
  await expect(page.getByText("Another payment was sent from this browser")).toBeVisible();
  await expect(page.getByRole("link", { name: "View the transaction" })).toHaveAttribute("href", new RegExp(`${"ab".repeat(32)}$`));
  await expect(page.getByRole("button", { name: "Pay 5 XLM" })).toHaveCount(0);
  expect(sent).toBe(0);
  expect(await page.evaluate((key) => localStorage.getItem(key), `sendrun.sent.${address}`)).toContain("ab".repeat(32));
});

for (const { title, paid } of [
  { title: "was made by another tab", paid: true },
  { title: "can no longer be known to be needed", paid: false },
]) {
  test(`a payment that ${title} while this one signs is not sent`, async ({ page }) => {
    const world = await toPayment(page);
    const address = (await page.locator("#paid-address").textContent())!;
    let [signing, sent] = [false, 0];
    world.intercept = (method, answer, func) => {
      if (method === "sendTransaction") sent++;
      // The last answer before the signature.
      if (func === "transfer") signing = true;
      if (func !== "state" || !signing) return answer;
      return paid ? simulated(state(address, 50_000_000n, 1)) : undefined;
    };
    await page.getByRole("button", { name: "Pay 5 XLM" }).click();
    await expect(page.getByText(paid ? "Already done" : "The testnet server did not answer as expected")).toBeVisible({ timeout: 20_000 });
    expect(sent).toBe(0);
  });
}

test("one click sends one transaction, and its button stays busy", async ({ page }) => {
  const world = await toPayment(page);
  await page.getByRole("button", { name: "Pay 5 XLM" }).click();
  const trigger = page.getByRole("button", { name: "Trigger the call" });
  await expect(trigger).toBeVisible();
  let sent = 0;
  let release = (): void => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  world.intercept = async (method, answer) => {
    if (method === "sendTransaction") sent++;
    // Long enough for the page to read the state and the history meanwhile.
    if (sent > 0 && method === "getTransaction") await held;
    return answer;
  };
  await trigger.click();
  const busy = page.getByRole("button", { name: "Sending…" });
  await expect(busy).toBeVisible();
  for (let second = 0; second < 7; second++) {
    await expect(busy).toHaveAttribute("aria-busy", "true");
    await expect(trigger).toHaveCount(0);
    await busy.click({ force: true });
    await page.waitForTimeout(1_000);
  }
  release();
  await expect(page.getByRole("heading", { name: "Invoice 42001 is paid" })).toBeVisible();
  await expect(page.locator(".notice.bad")).toHaveCount(0);
  expect(sent).toBe(1);
});

test("a call that would now be a refund is not triggered as a call", async ({ page }) => {
  const world = await toPayment(page);
  await page.getByRole("button", { name: "Pay 5 XLM" }).click();
  const trigger = page.getByRole("button", { name: "Trigger the call" });
  await expect(trigger).toBeVisible();
  let sent = 0;
  world.intercept = (method, answer, func) => {
    if (method === "sendTransaction") sent++;
    if (func !== "run" || method !== "simulateTransaction") return answer;
    const result = answer.result as { results: object[] };
    // The date passed: the money would go back.
    return { ...answer, result: { ...result, results: [{ ...result.results[0], xdr: nativeToScVal(2, { type: "u32" }).toXdr("base64") }] } };
  };
  await trigger.click();
  await expect(page.getByText("The address changed in the meantime")).toBeVisible();
  await expect(trigger).toBeVisible();
  expect(sent).toBe(0);
});

test("a call that someone else made meanwhile is not an error", async ({ page }) => {
  const world = await toPayment(page);
  const address = (await page.locator("#paid-address").textContent())!;
  await page.getByRole("button", { name: "Pay 5 XLM" }).click();
  const trigger = page.getByRole("button", { name: "Trigger the call" });
  await expect(trigger).toBeVisible();
  world.intercept = (_method, answer, func) => {
    if (func === "state") return simulated(state(address, 0n, 2));
    return func === "run" ? { jsonrpc: "2.0", result: { latestLedger: 1, error: "HostError: Error(Contract, #1)" } } : answer;
  };
  await trigger.click();
  await expect(page.getByRole("heading", { name: "Invoice 42001 is paid" })).toBeVisible();
  await expect(page.getByText("Already done")).toBeVisible();
  await expect(page.locator(".notice.bad")).toHaveCount(0);
});

test("a lost answer is looked up before any other payment", async ({ page }) => {
  const world = await toPayment(page);
  const address = (await page.locator("#paid-address").textContent())!;
  const pay = page.getByRole("button", { name: "Pay 5 XLM" });
  world.intercept = (method, answer, func) => {
    if (method === "sendTransaction" || method === "getTransaction") return undefined;
    return func === "state" ? simulated(state(address, 0n, 0)) : answer;
  };
  await pay.click();
  await expect(page.getByText("The result is unknown")).toBeVisible();
  await expect(page.getByRole("link", { name: "View the transaction" })).toBeVisible();
  await expect(page.getByText(/Nothing was lost/)).toHaveCount(0);
  await expect(pay).toHaveCount(0);
  // Closing the page does not forget it.
  await page.reload();
  await expect(page.getByText("The result is unknown")).toBeVisible();
  await expect(pay).toHaveCount(0);
  world.intercept = undefined;
  await page.getByRole("button", { name: "Look it up now" }).click();
  await expect(page.getByRole("heading", { name: "Paid: the call can be made" })).toBeVisible();
  await expect(page.getByText("The result is unknown")).toHaveCount(0);
});

for (const lost of [false, true]) {
  test(`a payment that failed can be made again${lost ? ", once its lost answer is found" : ""}`, async ({ page }) => {
    const world = await toPayment(page);
    const address = (await page.locator("#paid-address").textContent())!;
    const pay = page.getByRole("button", { name: "Pay 5 XLM" });
    let found = !lost;
    world.intercept = (method, answer, func) => {
      if (method === "getTransaction") return found ? { ...answer, result: { ...(answer.result as object), status: "FAILED" } } : undefined;
      return func === "state" ? simulated(state(address, 0n, 0)) : answer;
    };
    await pay.click();
    if (lost) {
      await expect(page.getByText("The result is unknown")).toBeVisible();
      await expect(pay).toHaveCount(0);
      found = true;
      await page.getByRole("button", { name: "Look it up now" }).click();
    }
    await expect(page.locator(".notice.bad")).toContainText("The transaction failed");
    await expect(pay).toBeVisible();
    // Nothing is left to look for on the next visit.
    expect(await page.evaluate((key) => localStorage.getItem(key), `sendrun.sent.${address}`)).toBeNull();
  });
}

test("a link is kept under the invoice that was checked, not the one typed during the check", async ({ page }) => {
  const world = new World("invoice-xlm");
  await world.attach(page);
  await page.goto("./");
  await createTestAccount(page);
  await page.getByLabel("Invoice number").fill("42001");
  await setDate(page, Math.ceil((world.now + 7 * 86_400) / 60) * 60);
  let answer = (): void => undefined;
  const typed = new Promise<void>((resolve) => (answer = resolve));
  world.intercept = async (_method, honest) => (await typed, honest);
  await page.getByRole("button", { name: "Create the address" }).click();
  await expect(page.getByRole("button", { name: "Checking the contract…" })).toBeVisible();
  await page.getByLabel("Invoice number").fill("42002");
  answer();
  await expect(page.getByRole("heading", { name: "Accepted: keep the payment link" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Invoice 42001, 5 XLM" })).toBeVisible();
  await expect(page.getByText("Invoice 42002")).toHaveCount(0);
});

test("a test account made in another tab is used, and its key is never lost", async ({ page }) => {
  const world = new World("trial");
  await world.attach(page);
  await page.goto("./");
  const key = () => page.evaluate(() => localStorage.getItem("sendrun.test-key"));
  // The other tab makes its account while the faucet answers this one.
  await page.route("https://friendbot.stellar.org/**", async (route) => {
    await page.evaluate((secret) => localStorage.setItem("sendrun.test-key", secret), OWNER.secret());
    await route.fallback();
  });
  await createTestAccount(page);
  expect(await key()).toBe(OWNER.secret());
  const mine = page.getByRole("button", { name: `Test account ${OWNER.publicKey().slice(0, 4)}` });
  await expect(mine).toBeVisible();

  // It deleted that one and made another: this tab only deletes its own.
  const other = Keypair.fromRawEd25519Seed(new Uint8Array(32).fill(20)).secret();
  await page.evaluate((secret) => localStorage.setItem("sendrun.test-key", secret), other);
  await mine.click();
  await page.getByRole("button", { name: "Delete test account…" }).click();
  await page.getByRole("button", { name: "Delete test account", exact: true }).click();
  expect(await key()).toBe(other);
});

test("a browser that cannot keep the link says so before the payment", async ({ page }) => {
  await page.addInitScript(keepNothing);
  await openCall(page, call({ token: XLM }), { symbol: "", decimals: 7 });
  await showAddress(page);
  await expect(page.getByRole("region", { name: "How to pay" }).getByText("This browser cannot keep the link")).toBeVisible({ timeout: 20_000 });
});

test("the trial says when the browser does not keep its key", async ({ page }) => {
  await page.addInitScript(keepNothing);
  await new World("trial").attach(page);
  await page.goto("./");
  await page.getByLabel("Invoice number").fill("");
  await page.getByRole("button", { name: "Try it with a test account" }).click();
  await expect(page.getByText("This browser does not keep data")).toBeVisible();
});
