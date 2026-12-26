/** Made-up answers around a transaction that the page signs with its test account. */
import { Address, Keypair, TransactionBuilder, xdr, type Transaction } from "@stellar/stellar-sdk";
import type { Page } from "@playwright/test";
import { TESTNET } from "sendrun";
import { simulated } from "./invented.ts";
import type { Answer } from "./world.ts";

/** Public on purpose: it only exists in these tests. */
export const OWNER = Keypair.fromRawEd25519Seed(new Uint8Array(32).fill(19));

/** The next page opened uses this account. */
export const connectOwner = (page: Page): Promise<unknown> =>
  page.addInitScript((secret) => {
    localStorage.setItem("sendrun.test-key", secret);
    localStorage.setItem("sendrun.account", "test");
  }, OWNER.secret());

/** Arguments of the contract call in an encoded transaction. */
export function argumentsOf(transaction: string): xdr.ScVal[] {
  const [operation] = (TransactionBuilder.fromXdr(transaction, TESTNET.passphrase) as Transaction).operations;
  if (operation?.type !== "invokeHostFunction" || operation.func.type !== "hostFunctionTypeInvokeContract") throw new Error("not a contract call");
  return [...operation.func.invokeContract.args];
}

/** The account with this sequence number. Undefined when something else is asked. */
export function accountEntry(params: Record<string, unknown>, sequence: number): Answer | undefined {
  const accountId = OWNER.xdrPublicKey();
  const key = xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId })).toXdr("base64");
  if (!(params.keys as string[]).includes(key)) return undefined;
  const entry = new xdr.AccountEntry({
    accountId,
    balance: 10n ** 11n,
    seqNum: BigInt(sequence),
    numSubEntries: 0,
    inflationDest: null,
    flags: 0,
    homeDomain: "",
    thresholds: new Uint8Array([1, 0, 0, 0]),
    signers: [],
    ext: xdr.AccountEntryExt.v0(),
  });
  return { jsonrpc: "2.0", result: { latestLedger: 20_000, entries: [{ key, xdr: xdr.LedgerEntryData.account(entry).toXdr("base64"), lastModifiedLedgerSeq: 1 }] } };
}

/** What signing authorizes. */
interface Authorized {
  readonly to: string;
  readonly func: string;
  readonly args: xdr.ScVal[];
  readonly inside?: Authorized;
}

const invocation = ({ to, func, args, inside }: Authorized): xdr.SorobanAuthorizedInvocation =>
  new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(new xdr.InvokeContractArgs({ contractAddress: new Address(to).toScAddress(), functionName: func, args })),
    subInvocations: inside ? [invocation(inside)] : [],
  });

/** Simulation of a call that its sender authorizes. */
export function prepared(call: Authorized, value: xdr.ScVal): Answer {
  const auth = new xdr.SorobanAuthorizationEntry({ credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(), rootInvocation: invocation(call) });
  const resources = new xdr.SorobanResources({ footprint: new xdr.LedgerFootprint({ readOnly: [], readWrite: [] }), instructions: 1, diskReadBytes: 0, writeBytes: 0 });
  const transactionData = new xdr.SorobanTransactionData({ ext: xdr.SorobanTransactionDataExt.v0(), resources, resourceFee: 1n }).toXdr("base64");
  const answer = simulated(value.toXdr("base64"));
  return { ...answer, result: { ...(answer.result as object), transactionData, results: [{ auth: [auth.toXdr("base64")], xdr: value.toXdr("base64") }] } };
}

/** The network took a transaction. */
export const taken = (hash: string, now: number): Answer => ({ jsonrpc: "2.0", result: { status: "PENDING", hash, latestLedger: 20_000, latestLedgerCloseTime: String(now) } });

/** The network made a transaction. */
export function landed(envelopeXdr: string, now: number): Answer {
  const resultXdr = xdr.TransactionResult.fromJson({ fee_charged: "100", result: { tx_success: [] }, ext: "v0" }).toXdr("base64");
  const resultMetaXdr = xdr.TransactionMeta.fromJson({ v0: [] }).toXdr("base64");
  const time = String(now);
  return { jsonrpc: "2.0", result: { status: "SUCCESS", latestLedger: 20_000, latestLedgerCloseTime: time, oldestLedger: 1, oldestLedgerCloseTime: "1", ledger: 20_000, createdAt: time, applicationOrder: 1, feeBump: false, envelopeXdr, resultXdr, resultMetaXdr } };
}
