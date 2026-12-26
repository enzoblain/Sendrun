import assert from "node:assert/strict";
import { nativeToScVal, type Transaction } from "@stellar/stellar-sdk";
import { PAYER, saltFromReference, Sendrun, TESTNET, type Arg, type Call, type CallRequest, type PreparedCall, type Step } from "../../src/index.ts";
import { sendrun, until, world } from "../world.ts";

/** Requests to the sample targets, and what the SDK must answer. */
export const { admin, imitation, points, shop, till } = world;
export const XLM = TESTNET.tokens.XLM.address;
export const USDC = TESTNET.tokens.USDC.address;
export const AMOUNT = 250_000_000n;

/** An honest invoice, changed as the test needs. */
export const invoice = (order: string, changes: Partial<CallRequest> = {}): CallRequest => ({
  target: shop,
  func: "pay",
  args: { from: PAYER, token: changes.token ?? XLM, id: 42n, amount: changes.amount ?? AMOUNT },
  token: XLM,
  amount: AMOUNT,
  until,
  refund: admin,
  salt: saltFromReference(`${world.run} ${order}`),
  ...changes,
});

/** A function taking only the payer, the token and the amount. */
export const simple = (func: string, changes: Partial<CallRequest> = {}): CallRequest =>
  invoice(func, { func, args: { from: PAYER, token: changes.token ?? XLM, amount: AMOUNT }, ...changes });

export async function accepted(request: CallRequest): Promise<PreparedCall & { warnings: string[] }> {
  const prepared = await sendrun.prepareCall(request);
  assert.equal(prepared.verdict, "accepted", JSON.stringify(prepared.problems));
  assert(prepared.verdict === "accepted");
  return { ...prepared, warnings: prepared.warnings.map(({ code }) => code) };
}

export async function rejected(request: CallRequest, verdict: "refused" | "unchecked", ...codes: string[]): Promise<void> {
  const prepared = await sendrun.prepareCall(request);
  assert.deepEqual([prepared.verdict, prepared.problems.map(({ code }) => code)], [verdict, codes], JSON.stringify(prepared.problems));
  assert(prepared.problems.every(({ message }) => message.length > 20));
  assert(!("address" in prepared), "a rejected call must not come with an address");
}

export const verdictOf = async (...args: Parameters<Sendrun["verifyCall"]>) => {
  const { verdict, problems } = await sendrun.verifyCall(...args);
  return [verdict, ...problems.map(({ code }) => code)];
};

export const withStep = (call: Call, changes: Partial<Step>): Call => ({ ...call, steps: [{ ...call.steps[0]!, ...changes }] });
export const is = (value: unknown, type: "u64" | "i128" | "string" | "address"): Arg => ({ kind: "is", value: nativeToScVal(value, { type }) });

/** The contract function that a transaction calls. */
export function calledFunction(transaction: Transaction): string | undefined {
  const [operation] = transaction.operations;
  if (operation?.type !== "invokeHostFunction" || operation.func.type !== "hostFunctionTypeInvokeContract") return undefined;
  return operation.func.invokeContract.functionName.toString();
}
