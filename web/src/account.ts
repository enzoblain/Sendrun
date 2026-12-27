import { Asset, Keypair, Operation, TransactionBuilder, type Transaction } from "@stellar/stellar-sdk";
import { getAddress, getNetworkDetails, isAllowed, isConnected, requestAccess, signTransaction } from "@stellar/varial-sdk";
import { SendrunError, TESTNET, USDC_ISSUER } from "sendrun";
import { sendrun, server, USDC, XLM } from "./network.ts";
import { exists, hashOf, send } from "./send.ts";
import { readChoice, readTestKey, saveChoice, saveTestKey } from "./store.ts";
import { AccountError } from "./text.ts";

/** The account that signs: the visitor's wallet, or a throwaway test account. */
export interface Account {
  readonly kind: "wallet" | "test";
  readonly address: string;
  /** Name of the network the wallet is on, when it is not testnet. */
  readonly wrongNetwork?: string;
  /** The wallet did not say which network it is on. */
  readonly networkUnread?: true;
}

/** What an account holds. Undefined for USDC it cannot receive yet. */
export interface Holdings {
  readonly exists: boolean;
  readonly xlm: bigint;
  readonly usdc?: bigint;
}

let current: Account | undefined;
let testKeys: Keypair | undefined;
const listeners = new Set<() => void>();

/** The account in use, if there is one. */
export const account = (): Account | undefined => current;

/** Calls back each time the account changes. */
export function onAccount(listener: () => void): void {
  listeners.add(listener);
}

function use(next: Account | undefined): void {
  if (JSON.stringify(next) === JSON.stringify(current)) return;
  current = next;
  saveChoice(next?.kind ?? null);
  for (const listener of listeners) listener();
}

const DECLINED = -4;

function walletError(error: { code: number; message: string }): AccountError {
  return error.code === DECLINED
    ? new AccountError("The request was declined in the wallet", "Nothing was sent. Try again when you are ready.")
    : new AccountError("The wallet could not answer", `Unlock it, then try again. It says: ${error.message}`);
}

/** Reads the network of the wallet. No answer is not taken for testnet. */
async function readNetwork(): Promise<Pick<Account, "wrongNetwork" | "networkUnread">> {
  try {
    const { network, networkPassphrase, error } = await getNetworkDetails();
    if (error || !networkPassphrase) return { networkUnread: true };
    return networkPassphrase === TESTNET.passphrase ? {} : { wrongNetwork: network || "another network" };
  } catch {
    return { networkUnread: true };
  }
}

/**
 * Asks the wallet extension for the visitor's address.
 *
 * @throws AccountError if there is no extension, or if the visitor declines
 */
export async function connectWallet(): Promise<void> {
  if (!(await isConnected()).isConnected) {
    throw new AccountError("No wallet extension was found in this browser", "Install Varial and reload this page, or use a test account instead.");
  }
  const { address, error } = await requestAccess();
  if (error) throw walletError(error);
  if (!address) throw new AccountError("The wallet gave no address", "Unlock it, then try again.");
  use({ kind: "wallet", address, ...(await readNetwork()) });
}

/** Follows an account or a network changed inside the wallet, without a prompt. */
export async function refreshWallet(): Promise<void> {
  if (current?.kind !== "wallet") return;
  const [{ address }, network] = await Promise.all([getAddress(), readNetwork()]);
  if (current?.kind === "wallet" && address) use({ kind: "wallet", address, ...network });
}

/** The key kept in this browser, by this tab or another one. Undefined if it cannot be used. */
function storedKeys(): Keypair | undefined {
  try {
    return Keypair.fromSecret(readTestKey()!);
  } catch {
    return undefined;
  }
}

/**
 * Makes a throwaway account and asks the public faucet for test XLM. Uses the
 * one of another tab instead if there is one by now: writing over its key would
 * lose what it holds.
 */
export async function createTestAccount(): Promise<{ readonly kept: boolean }> {
  if (storedKeys()) return { kept: useTestAccount() };
  const keys = Keypair.random();
  await fund(keys.publicKey());
  if (storedKeys()) return { kept: useTestAccount() };
  // Kept only once it exists, and before anything can be sent to it.
  const kept = saveTestKey(keys.secret());
  testKeys = keys;
  use({ kind: "test", address: keys.publicKey() });
  return { kept };
}

/** Uses the test account already made in this browser. */
export function useTestAccount(): boolean {
  testKeys = storedKeys() ?? testKeys;
  if (!testKeys) return false;
  use({ kind: "test", address: testKeys.publicKey() });
  return true;
}

/** Stops using the account. A test account stays in this browser. */
export const disconnect = (): void => use(undefined);

/** Deletes the key of the test account: nobody can use the account any more. The one of another tab stays. */
export function deleteTestAccount(): void {
  const stored = storedKeys();
  if (!stored || !testKeys || stored.secret() === testKeys.secret()) saveTestKey(null);
  testKeys = undefined;
  use(undefined);
}

/** Finds the account of the last visit, without any prompt. */
export async function restoreAccount(): Promise<void> {
  const choice = readChoice();
  if (choice === "test") useTestAccount();
  if (choice !== "wallet") return;
  if (!(await isConnected()).isConnected || !(await isAllowed()).isAllowed) return;
  const { address } = await getAddress();
  const network = await readNetwork();
  if (address && !current) use({ kind: "wallet", address, ...network });
}

/** Asks the public faucet for test XLM. */
export async function fund(address: string): Promise<void> {
  try {
    await server.fundAddress(address, "https://friendbot.stellar.org");
  } catch {
    // The faucet can work and its answer be lost.
    if (await exists(address)) return;
    throw new AccountError("The test faucet did not answer", "It is a public service, sometimes busy. Wait a moment, then try again.");
  }
}

/** @throws SendrunError `NETWORK` */
export async function readHoldings(address: string): Promise<Holdings> {
  // The token's contract refuses to give the balance of an account that does
  // not exist, or that has not accepted the asset.
  const orNothing = (token: string): Promise<bigint | undefined> =>
    sendrun.readBalance(token, address).catch((error: unknown) => {
      if (error instanceof SendrunError && error.code === "TARGET_FAILED") return undefined;
      throw error;
    });
  const [xlm, usdc] = await Promise.all([orNothing(XLM.address), orNothing(USDC.address)]);
  return { exists: xlm !== undefined, xlm: xlm ?? 0n, ...(usdc !== undefined && { usdc }) };
}

/** Stroops. Transactions of this page cost far less than 1 XLM. */
const MOST_FEE = 50_000_000n;

/**
 * Signs with the account in use, which must be `signer`.
 *
 * @throws AccountError if the visitor declines, or if the wallet is on another
 * network, on another account, or gives back another transaction
 */
export async function sign(transaction: Transaction, signer: string): Promise<Transaction> {
  if (current?.kind === "wallet") await refreshWallet();
  if (current?.address !== signer) throw new AccountError("The account changed", "Nothing was sent. Check the account shown at the top, then try again.");
  // The server sets most of the fee: a false one must not be signed.
  if (BigInt(transaction.fee) > MOST_FEE) throw new AccountError("The network fee is far too high", "The server asked for more than 5 XLM. Nothing was sent. Try again later, or use another network connection.");
  if (current.kind === "test") {
    transaction.sign(testKeys!);
    return transaction;
  }
  if (current.wrongNetwork) throw new AccountError("The wallet is on another network", "Switch it to Test Net, then try again. Nothing was sent.");
  if (current.networkUnread) throw new AccountError("The wallet does not say which network it is on", "Unlock it and set it to Test Net, then try again. Nothing was sent.");
  const { signedTxXdr, error } = await signTransaction(transaction.toXdr(), { networkPassphrase: TESTNET.passphrase, address: signer });
  if (error) throw walletError(error);
  const signed = TransactionBuilder.fromXdr(signedTxXdr, TESTNET.passphrase);
  // What was checked must be what is sent.
  if ("innerTransaction" in signed || hashOf(signed) !== hashOf(transaction)) {
    throw new AccountError("The wallet returned another transaction", "Nothing was sent. Try again, or use a test account.");
  }
  return signed;
}

/** Buys 5 test USDC with test XLM on the testnet exchange, for the test account. */
export async function buyTestUsdc(): Promise<void> {
  if (current?.kind !== "test") throw new AccountError("Only the test account can do this", "Get test USDC for your wallet from Circle's faucet.");
  const { address } = current;
  const usdc = new Asset("USDC", USDC_ISSUER);
  const transaction = new TransactionBuilder(await server.getAccount(address), { fee: "100000", networkPassphrase: TESTNET.passphrase })
    .addOperation(Operation.changeTrust({ asset: usdc }))
    .addOperation(Operation.pathPaymentStrictReceive({ sendAsset: Asset.native(), sendMax: "3000", destination: address, destAsset: usdc, destAmount: "5" }))
    .setTimeout(120)
    .build();
  try {
    await send(await sign(transaction, address));
  } catch (error) {
    if (!(error instanceof SendrunError) || error.code !== "TRANSACTION_FAILED") throw error;
    throw new AccountError("No test USDC could be bought", "The testnet exchange may have none for sale now. Try again later, or pay in XLM.");
  }
}
