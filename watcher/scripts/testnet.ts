/**
 * Plays the watcher on testnet, as a separate process, with keys made for the
 * occasion and never written anywhere: it is killed after two payments, in XLM
 * and USDC, then a new one that knows nothing triggers them, and refunds a
 * partial payment after its date.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { PAYER, randomSalt, TESTNET, type Call } from "../../sdk/src/index.ts";
import { buyUsdc, deployShops, newAccount, pay, sendrun } from "../../sdk/scripts/tools.ts";

const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const link = (hash: string) => `https://stellar.expert/explorer/testnet/tx/${hash}`;
const { XLM, USDC } = TESTNET.tokens;

const [merchant, customer, operator] = [await newAccount(), await newAccount(), await newAccount()];
const [shop] = (await deployShops(merchant, 1)) as [string];
await buyUsdc(customer, "3");
console.log(`Sample target (soroban/shop): ${shop}`);

/** A watcher that only has its key and the chain. */
const start = (...args: string[]): ChildProcess =>
  spawn(process.execPath, [MAIN, "--since", "10m", ...args], { stdio: "inherit", env: { PATH: process.env.PATH, WATCHER_SECRET_KEY: operator.secret() } });
const ended = (child: ChildProcess) => new Promise<number | null>((resolve) => child.once("exit", resolve));

async function invoice(title: string, token: string, id: bigint, amount: bigint, seconds: bigint): Promise<{ call: Call; address: string }> {
  const until = BigInt(Math.floor(Date.now() / 1_000)) + seconds;
  const args = { from: PAYER, token, id, amount };
  const prepared = await sendrun.prepareCall({ target: shop, func: "pay", args, token, amount, until, refund: customer.publicKey(), salt: randomSalt() });
  if (prepared.verdict !== "accepted") throw new Error(`${title}: ${JSON.stringify(prepared.problems)}`);
  const { transaction } = await sendrun.buildAnnounce(prepared.call, customer.publicKey());
  transaction.sign(customer);
  console.log(`${title}: ${prepared.address}\n  announced ${link((await sendrun.submit(transaction)).hash)}`);
  return prepared;
}

const inXlm = await invoice("Invoice of 25 XLM", XLM.address, 1n, 250_000_000n, 86_400n);
const inUsdc = await invoice("Invoice of 1 USDC", USDC.address, 2n, 10_000_000n, 86_400n);
const partial = await invoice("Invoice of 10 XLM, of which 4 will be paid", XLM.address, 3n, 100_000_000n, 90n);

const first = start();
await wait(8_000);
console.log(`  paid ${link(await pay(customer, XLM.address, inXlm.address, 250_000_000n))}`);
first.kill("SIGKILL");
await ended(first);
console.log("Watcher killed right after the payment");
console.log(`  paid ${link(await pay(customer, USDC.address, inUsdc.address, 10_000_000n))}`);
console.log(`  paid in part ${link(await pay(customer, XLM.address, partial.address, 40_000_000n))}`);

console.log("New watcher, one round then exit");
const second = start("--once");
if ((await ended(second)) !== 0) throw new Error("The watcher failed");
for (const { call } of [inXlm, inUsdc]) {
  const { status, balance } = await sendrun.readState(call);
  if (status !== "done" || balance !== 0n) throw new Error(`Not triggered: ${status}`);
}

console.log("New watcher, left running until the date of the partial payment");
const third = start();
for (let left = 40; (await sendrun.readState(partial.call)).balance !== 0n; left--) {
  if (left === 0) throw new Error("Not refunded");
  await wait(5_000);
}
await wait(3_000);
third.kill("SIGTERM");
if ((await ended(third)) !== 0) throw new Error("The watcher did not stop properly");
console.log("Everything was triggered or refunded");
