/** Arc Testnet, the network that the payer comes from. USDC also pays the fees there. */
import { setTimeout as sleep } from "node:timers/promises";
import { formatAmount } from "sendrun";
import { BaseError, createPublicClient, defineChain, encodeFunctionData, http, keccak256, parseAbi, type Address, type Hex, type Transport } from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { ARC_DOMAIN, ARC_USDC, contractBytes, readBurn, STELLAR_DOMAIN } from "./burn.ts";
import { MINTER } from "./circle.ts";

/** Circle's contract on Arc that burns USDC: https://developers.circle.com/cctp/references/contract-addresses */
export const MESSENGER = "0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA";
const FAUCET = 'https://faucet.circle.com, network "Arc Testnet"';
/** More gas than both transactions use together: what must be left after the payment. */
const GAS = 600_000n;
/** The same balance has 18 decimals for the fees and 6 as a token. */
const FEE_SCALE = 10n ** 12n;

const CHAIN = defineChain({
  id: 5_042_002,
  name: "Arc Testnet",
  nativeCurrency: { name: "USDC", symbol: "USDC", decimals: 18 },
  rpcUrls: { default: { http: ["https://rpc.testnet.arc.io"] } },
  testnet: true,
});

const ABI = parseAbi([
  "function approve(address spender, uint256 amount) returns (bool)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function decimals() view returns (uint8)",
  "function remoteTokenMessengers(uint32 domain) view returns (bytes32)",
  "function getMinFeeAmount(uint256 amount) view returns (uint256)",
  "function localMessageTransmitter() view returns (address)",
  "function localDomain() view returns (uint32)",
]);

const messenger = { address: MESSENGER, abi: ABI } as const;
const usdc = { address: ARC_USDC, abi: ABI } as const;

export const arcUrl = (hash: Hex): string => `https://explorer.testnet.arc.io/tx/${hash}`;

/**
 * The payer's account on Arc, from the environment only.
 *
 * @throws an error that never holds the value
 */
export function arcAccount(value = process.env.ARC_PRIVATE_KEY): PrivateKeyAccount {
  const key = value?.trim().replace(/^0x/, "");
  if (!key) throw new Error(`ARC_PRIVATE_KEY is not set. Make an account for this only, never one that holds real money, and get test USDC for it at ${FAUCET}`);
  try {
    if (/^[0-9a-fA-F]{64}$/.test(key)) return privateKeyToAccount(`0x${key}`);
  } catch {
    // Not a number that the curve accepts: the same message, without the value.
  }
  throw new Error("ARC_PRIVATE_KEY is not a private key: it must be 64 hexadecimal digits");
}

/** The first line only: the others repeat the whole request. */
const plain = (error: unknown): Error => (error instanceof BaseError ? new Error(`Arc: ${error.shortMessage.split("\n", 1)[0]}`) : (error as Error));

export class Arc {
  readonly #client;
  readonly #patience: number;

  /** @param patience how long a transaction can take, in milliseconds */
  constructor(transport: Transport = http(undefined, { retryCount: 4, retryDelay: 1_000, timeout: 20_000 }), patience = 120_000) {
    this.#client = createPublicClient({ chain: CHAIN, transport, pollingInterval: Math.min(1_000, patience / 10) });
    this.#patience = patience;
  }

  /** @throws if the server is not on Arc Testnet */
  async checkChain(): Promise<void> {
    const id = await this.#client.getChainId().catch((error: unknown) => Promise.reject(plain(error)));
    if (id !== CHAIN.id) throw new Error(`the server is on the chain ${id}, not on Arc Testnet (${CHAIN.id})`);
  }

  /** @throws if a payment of `units` could be lost, charged or refused */
  async check(payer: Address, units: bigint): Promise<void> {
    await this.checkChain();
    try {
      const transmitter = await this.#client.readContract({ ...messenger, functionName: "localMessageTransmitter" });
      const [domain, minter, fee, decimals] = await Promise.all([
        this.#client.readContract({ address: transmitter, abi: ABI, functionName: "localDomain" }),
        this.#client.readContract({ ...messenger, functionName: "remoteTokenMessengers", args: [STELLAR_DOMAIN] }),
        this.#client.readContract({ ...messenger, functionName: "getMinFeeAmount", args: [units] }),
        this.#client.readContract({ ...usdc, functionName: "decimals" }),
      ]);
      if (domain !== ARC_DOMAIN) throw new Error(`Circle's contract on Arc has the domain ${domain}, not ${ARC_DOMAIN}`);
      if (minter !== contractBytes(MINTER)) throw new Error("Circle's contract on Arc does not lead to the one known on Stellar");
      if (fee !== 0n) throw new Error(`Circle's contract on Arc asks for a fee of ${formatAmount(fee, 6)} USDC: the exact amount would not arrive, nothing was sent`);
      if (decimals !== 6) throw new Error(`USDC has ${decimals} decimals on Arc instead of 6`);
      await this.#checkAccount(payer, units);
    } catch (error) {
      throw plain(error);
    }
  }

  async #checkAccount(payer: Address, units: bigint): Promise<void> {
    const [balance, { maxFeePerGas }, sent, final] = await Promise.all([
      this.#client.getBalance({ address: payer }),
      this.#client.estimateFeesPerGas(),
      this.#client.getTransactionCount({ address: payer, blockTag: "pending" }),
      this.#client.getTransactionCount({ address: payer, blockTag: "latest" }),
    ]);
    const needed = units * FEE_SCALE + GAS * maxFeePerGas;
    if (balance < needed) {
      throw new Error(`${payer} holds ${formatAmount(balance, 18)} USDC on Arc Testnet and needs ${formatAmount(needed, 18)}, fees included. Get test USDC at ${FAUCET}`);
    }
    if (sent !== final) throw new Error(`${payer} has a transaction that is not final yet on Arc: it may be another payment. Wait for it, then try again`);
  }

  /** Lets Circle's contract take this exact amount. Undefined if it already can. */
  async approve(payer: PrivateKeyAccount, units: bigint): Promise<Hex | undefined> {
    if ((await this.#allowance(payer.address)) === units) return undefined;
    const hash = await this.#send(payer, ARC_USDC, encodeFunctionData({ abi: ABI, functionName: "approve", args: [MESSENGER, units] }));
    // Behind one address can be several servers, one of them late by a block.
    for (let left = 15; (await this.#allowance(payer.address)) !== units; left--) {
      if (left === 0) throw new Error("Arc does not show the approval: nothing was burned");
      await sleep(1_000);
    }
    return hash;
  }

  /**
   * Burns once. It is never sent again with another number: when its result is
   * unknown, only its hash can tell.
   *
   * @param signed gets the hash before anything is sent
   */
  burn(payer: PrivateKeyAccount, input: Hex, signed: (hash: Hex) => void): Promise<Hex> {
    readBurn(input);
    return this.#send(payer, MESSENGER, input, signed);
  }

  /** Input of a burn made earlier. */
  async burnOf(hash: Hex): Promise<Hex> {
    await this.checkChain();
    try {
      const [{ to, input }, { status }] = await Promise.all([this.#client.getTransaction({ hash }), this.#client.getTransactionReceipt({ hash })]);
      if (to?.toLowerCase() !== MESSENGER.toLowerCase()) throw new Error(`${hash} is not a burn of Circle's contract`);
      if (status !== "success") throw new Error(`${hash} failed on Arc: nothing was burned, start a new payment`);
      return input;
    } catch (error) {
      if (error instanceof BaseError && /NotFound/.test(error.name)) {
        throw new Error(`Arc does not know ${hash}, or it is not final yet. Look at ${arcUrl(hash)} before starting another payment`, { cause: error });
      }
      throw plain(error);
    }
  }

  async #send(payer: PrivateKeyAccount, to: Address, data: Hex, signed?: (hash: Hex) => void): Promise<Hex> {
    let raw: Hex;
    try {
      // Estimating the gas plays the transaction: one that would fail stops here.
      const request = await this.#client.prepareTransactionRequest({ account: payer, chain: CHAIN, to, data, type: "eip1559" });
      raw = await payer.signTransaction({ chainId: CHAIN.id, type: "eip1559", to, data, nonce: request.nonce, gas: request.gas, maxFeePerGas: request.maxFeePerGas, maxPriorityFeePerGas: request.maxPriorityFeePerGas });
    } catch (error) {
      throw plain(error);
    }
    const hash = keccak256(raw);
    signed?.(hash);
    let failure: unknown;
    // An error here does not tell that the transaction was not taken.
    await this.#client.sendRawTransaction({ serializedTransaction: raw }).catch((error: unknown) => (failure = error));
    let status: string;
    try {
      // Not the receipt of another transaction that took the same number.
      ({ status } = await this.#client.waitForTransactionReceipt({ hash, checkReplacement: false, timeout: failure ? this.#patience / 4 : this.#patience }));
    } catch (error) {
      throw new Error(`the result of ${arcUrl(hash)} is unknown (${plain(failure ?? error).message}). Do not start another payment before that page tells`, { cause: error });
    }
    if (status !== "success") throw new Error(`${arcUrl(hash)} failed: it moved nothing`);
    return hash;
  }

  async #allowance(owner: Address): Promise<bigint> {
    try {
      return await this.#client.readContract({ ...usdc, functionName: "allowance", args: [owner, MESSENGER] });
    } catch (error) {
      throw plain(error);
    }
  }
}
