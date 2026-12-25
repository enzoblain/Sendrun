/**
 * Plays real payments on testnet, with keys made for the occasion and never
 * written anywhere: a call is accepted, its address is paid with a plain
 * transfer, a stranger triggers it, and the target is read before and after.
 */
import { ALL, formatAmount, NO_END, PAYER, saltFromReference, TESTNET, type CallRequest } from "../src/index.ts";
import { buyUsdc, deployShops, newAccount, pay, sendrun, server } from "./tools.ts";

const link = (hash: string) => `https://stellar.expert/explorer/testnet/tx/${hash}`;
const { XLM, USDC } = TESTNET.tokens;

const [merchant, customer, stranger] = [await newAccount(), await newAccount(), await newAccount()];
const [shop, till] = (await deployShops(merchant, 2)) as [string, string];
console.log(`Sample targets (soroban/shop): ${shop} and ${till}`);
console.log(`Test USDC of Circle, bought on the testnet exchange: ${link(await buyUsdc(customer, "3"))}`);

const tomorrow = BigInt(Math.floor(Date.now() / 1000)) + 86_400n;
const common = { until: tomorrow, refund: customer.publicKey() };
const paid = async (at: string, id: bigint): Promise<bigint> => {
  const { result } = await server.queryContract<bigint>(at, "paid", { id }, TESTNET.passphrase);
  return result;
};

async function play(title: string, request: CallRequest, at: string, id: bigint | undefined, sent = request.amount): Promise<void> {
  const prepared = await sendrun.prepareCall({ ...common, salt: saltFromReference(title), ...request });
  if (prepared.verdict !== "accepted") throw new Error(`${title}: ${JSON.stringify(prepared.problems)}`);
  const { call, address, encoded } = prepared;
  const verified = await sendrun.verifyCall(encoded, { address, refund: call.refund });
  if (verified.verdict !== "accepted") throw new Error(`${title}: ${JSON.stringify(verified.problems)}`);

  const before = id === undefined ? await sendrun.readBalance(request.token, at) : await paid(at, id);
  console.log(`\n${title}\n  accepted, address ${address}`);
  console.log(`  paid      ${link(await pay(customer, request.token, address, sent))}`);
  const { transaction, outcome } = await sendrun.buildRun(call, stranger.publicKey());
  transaction.sign(stranger);
  const run = await sendrun.submit(transaction);
  const after = id === undefined ? await sendrun.readBalance(request.token, at) : await paid(at, id);
  console.log(`  triggered ${link(run.hash)} by a stranger: ${run.outcome} (simulated: ${outcome})`);
  console.log(`  target    ${formatAmount(before, 7)} -> ${formatAmount(after, 7)}, state: ${(await sendrun.readState(call)).status}`);
  if (run.outcome !== "ran" || after - before < request.amount) throw new Error(`${title}: the call did not land`);
}

const invoice = { target: shop, func: "pay", ...common };
await play("One-time invoice in XLM", { ...invoice, token: XLM.address, amount: 250_000_000n, args: { from: PAYER, token: XLM.address, id: 1n, amount: 250_000_000n } }, shop, 1n);
await play("One-time invoice in USDC", { ...invoice, token: USDC.address, amount: 10_000_000n, args: { from: PAYER, token: USDC.address, id: 2n, amount: 10_000_000n } }, shop, 2n);
await play(
  "Payment through another contract",
  { ...invoice, func: "pay_via", token: XLM.address, amount: 30_000_000n, args: { till, from: PAYER, token: XLM.address, id: 3n, amount: 30_000_000n } },
  till,
  3n,
);
await play(
  "Target that lets the token ask for the authorization",
  { ...invoice, func: "pay_plain", token: XLM.address, amount: 20_000_000n, args: { from: PAYER, token: XLM.address, amount: 20_000_000n } },
  shop,
  undefined,
);
await play(
  "Permanent address, everything received",
  { ...invoice, once: false, until: NO_END, token: XLM.address, amount: 10_000_000n, args: { from: PAYER, token: XLM.address, id: 4n, amount: ALL } },
  shop,
  4n,
  70_000_000n,
);

const vault = await sendrun.prepareCall({ ...invoice, func: "deposit", token: XLM.address, amount: 10_000_000n, args: { from: PAYER, token: XLM.address, amount: 10_000_000n } });
console.log(`\nVault that credits its payer: ${vault.verdict}, ${vault.problems.map(({ code }) => code).join(", ")}`);
if (vault.verdict !== "refused") throw new Error("The vault should have been refused");
