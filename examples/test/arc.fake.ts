/** Arc Testnet as a server that answers from memory: no test uses the network. */
import { decodeFunctionData, encodeAbiParameters, keccak256, parseAbi, parseTransaction, custom, type Hex } from "viem";
import { MESSENGER } from "../src/cctp/arc.ts";
import { ARC_USDC, contractBytes } from "../src/cctp/burn.ts";
import { MINTER } from "../src/cctp/circle.ts";

const TRANSMITTER = `0x${"7".repeat(40)}`;
const ABI = parseAbi([
  "function approve(address spender, uint256 amount) returns (bool)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function decimals() view returns (uint8)",
  "function remoteTokenMessengers(uint32 domain) view returns (bytes32)",
  "function getMinFeeAmount(uint256 amount) view returns (uint256)",
  "function localMessageTransmitter() view returns (address)",
  "function localDomain() view returns (uint32)",
]);
const number = (value: bigint | number): Hex => `0x${BigInt(value).toString(16)}`;
const word = (type: string, value: unknown): Hex => encodeAbiParameters([{ type }], [value]);

export class FakeArc {
  chain = 5_042_002;
  /** With 18 decimals. */
  balance = 20n * 10n ** 18n;
  fee = 0n;
  domain = 26;
  minter = contractBytes(MINTER);
  allowance = 0n;
  pending = 0;
  /** Takes a transaction, then answers an error, or loses it. */
  fault: "answer lost" | "never lands" | undefined;
  status: "0x1" | "0x0" = "0x1";
  readonly sent: { hash: Hex; to: string; data: Hex; chainId: number | undefined }[] = [];

  readonly transport = custom({ request: async ({ method, params }) => this.#answer(method, params) }, { retryCount: 0 });

  #answer(method: string, params: any[]): unknown {
    switch (method) {
      case "eth_chainId":
        return number(this.chain);
      case "eth_getBalance":
        return number(this.balance);
      case "eth_getTransactionCount":
        return number(this.sent.length + (params[1] === "pending" ? this.pending : 0));
      case "eth_maxPriorityFeePerGas":
      case "eth_gasPrice":
        return number(10n ** 9n);
      case "eth_estimateGas":
        return number(200_000);
      case "eth_blockNumber":
        return number(100);
      case "eth_getBlockByNumber":
        return { number: number(100), baseFeePerGas: number(20n * 10n ** 9n), timestamp: number(1), transactions: [], gasLimit: number(30_000_000), gasUsed: number(0) };
      case "eth_call":
        return this.#read(params[0].data);
      case "eth_sendRawTransaction":
        return this.#take(params[0]);
      case "eth_getTransactionByHash": {
        const found = this.#find(params[0]);
        return found && { hash: found.hash, to: found.to, input: found.data, blockNumber: number(100), blockHash: found.hash, from: MESSENGER, type: "0x2", nonce: "0x0", value: "0x0", gas: "0x1", transactionIndex: "0x0" };
      }
      case "eth_getTransactionReceipt": {
        const found = this.#find(params[0]);
        return found && { transactionHash: found.hash, status: this.status, blockNumber: number(100), blockHash: found.hash, logs: [], type: "0x2", gasUsed: "0x1", cumulativeGasUsed: "0x1", effectiveGasPrice: "0x1", transactionIndex: "0x0" };
      }
      default:
        throw new Error(`unexpected request ${method}`);
    }
  }

  #find(hash: Hex) {
    return this.fault === "never lands" ? null : (this.sent.find((one) => one.hash === hash) ?? null);
  }

  #take(raw: Hex): Hex {
    const { to, data, chainId } = parseTransaction(raw);
    const hash = keccak256(raw);
    this.sent.push({ hash, to: to!, data: data!, chainId });
    if (to!.toLowerCase() === ARC_USDC) this.allowance = decodeFunctionData({ abi: ABI, data: data! }).args![1] as bigint;
    else if (this.fault) throw new Error("connection reset");
    return hash;
  }

  #read(data: Hex): Hex {
    switch (decodeFunctionData({ abi: ABI, data }).functionName) {
      case "localMessageTransmitter":
        return word("address", TRANSMITTER);
      case "localDomain":
        return word("uint32", this.domain);
      case "remoteTokenMessengers":
        return word("bytes32", this.minter);
      case "getMinFeeAmount":
        return word("uint256", this.fee);
      case "decimals":
        return word("uint8", 6);
      case "allowance":
        return word("uint256", this.allowance);
      default:
        throw new Error("unexpected call");
    }
  }
}
