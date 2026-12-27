import { rpc } from "@stellar/stellar-sdk";
import { Sendrun, TESTNET } from "sendrun";

/** A request without an answer after this long counts as failed. */
const TIMEOUT_MS = 20_000;

/** The public testnet server, the only one of the page. */
export const server = new rpc.Server(TESTNET.rpcUrl, { timeout: TIMEOUT_MS });
/** The SDK on testnet, which asks that server. */
export const sendrun = new Sendrun(TESTNET, { server });

export const { XLM, USDC } = TESTNET.tokens;
/** The tokens that the page shows by name. */
export const TOKENS = [XLM, USDC] as const;

/** Page of a contract or an account in the explorer. */
export const contractUrl = (address: string): string => `https://stellar.expert/explorer/testnet/${address.startsWith("C") ? "contract" : "account"}/${address}`;
