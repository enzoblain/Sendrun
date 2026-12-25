import { rpc } from "@stellar/stellar-sdk";
import { Sendrun, TESTNET } from "sendrun";

/** A request without an answer after this long counts as failed. */
const TIMEOUT_MS = 20_000;

export const server = new rpc.Server(TESTNET.rpcUrl, { timeout: TIMEOUT_MS });
export const sendrun = new Sendrun(TESTNET, { server });

export const { XLM, USDC } = TESTNET.tokens;
export const TOKENS = [XLM, USDC] as const;

/** Circle's test USDC, as a classic asset. */
export const USDC_ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

const EXPLORER = "https://stellar.expert/explorer/testnet";
export const transactionUrl = (hash: string): string => `${EXPLORER}/tx/${hash}`;
export const contractUrl = (address: string): string => `${EXPLORER}/${address.startsWith("C") ? "contract" : "account"}/${address}`;
