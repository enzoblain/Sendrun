/** Testnet as the demo needs it: throwaway accounts, and servers that can fail. */
import { setTimeout as sleep } from "node:timers/promises";
import { Account, Address, Contract, Keypair, Operation, rpc, scValToNative, StrKey, TransactionBuilder, type Transaction, type xdr } from "@stellar/stellar-sdk";
import { Sendrun, SendrunError, TESTNET, type ContractInterface, type Outcome } from "sendrun";
import { Unusable, type Log } from "./report.ts";

const RPC_URL = process.env.STELLAR_RPC_URL || TESTNET.rpcUrl;
/** Longer requests are given up and tried again. */
const TIMEOUT = 20_000;
/** Waits between two tries, in milliseconds. */
const WAITS = [1_000, 3_000, 8_000, 15_000];
/** Fee offered on top of the resources, in stroops: test money, spent to be fast. */
const FEE = 100_000n;
/** Source of read-only simulations: the account whose key is all zeros. */
const NOBODY = StrKey.encodeEd25519PublicKey(new Uint8Array(32));

export const hostOf = (url: string): string => new URL(url).host;

/** Whether a server is at fault, rather than a contract or this program. */
export function isServerFault(error: unknown): boolean {
  if (error instanceof SendrunError) return error.code === "NETWORK";
  if (error instanceof Unusable) return false;
  const { code, response, name, message } = (error ?? {}) as { code?: unknown; response?: unknown; name?: unknown; message?: unknown };
  return code !== undefined || response !== undefined || name === "TimeoutError" || name === "AbortError" || message === "fetch failed";
}

function reasonOf(error: unknown): string {
  const cause = error instanceof Error && error.cause !== undefined ? error.cause : error;
  const message = (cause as { message?: unknown } | undefined)?.message;
  return String(message ?? cause).replace(/\s+/g, " ").slice(0, 160);
}

/**
 * Does something that is safe to repeat, again when the server fails.
 *
 * @throws an error that names the server, once every try has failed
 */
export async function keepTrying<T>(host: string, doing: string, work: () => Promise<T>, options: { log: Log; waits?: readonly number[] }): Promise<T> {
  const waits = options.waits ?? WAITS;
  for (let tries = 1; ; tries++) {
    try {
      return await work();
    } catch (error) {
      if (!isServerFault(error)) throw error;
      const pause = waits[tries - 1];
      const hint = host === hostOf(RPC_URL) ? ". Try later, or set STELLAR_RPC_URL to another testnet server" : "";
      if (pause === undefined) throw new Error(`the server ${host} failed ${tries} times while ${doing}: ${reasonOf(error)}${hint}`, { cause: error });
      options.log(`${host} failed while ${doing} (${reasonOf(error)}), try ${tries + 1} of ${waits.length + 1}`);
      await sleep(pause);
    }
  }
}

/** Behind one address can be several servers, one of them late by a few ledgers. */
class FreshServer extends rpc.Server {
  readonly #landed = new Map<string, bigint>();

  landed({ source, sequence }: Transaction): void {
    this.#landed.set(source, BigInt(sequence));
  }

  /** Waits for the account's last transaction, or its number would be used twice. */
  override async getAccount(address: string): Promise<Account> {
    for (let left = 15; ; left--) {
      const account = await super.getAccount(address);
      if (left === 0 || BigInt(account.sequenceNumber()) >= (this.#landed.get(address) ?? 0n)) return account;
      await sleep(1_000);
    }
  }
}

/** A transaction that succeeded. */
export interface Landed {
  readonly hash: string;
  readonly value?: xdr.ScVal;
  /** What it moved from one address to another, whatever the token. */
  moved(from: string, to: string): bigint;
}

export class Testnet {
  readonly server = new FreshServer(RPC_URL, { timeout: TIMEOUT, allowHttp: /^http:\/\/(localhost|127\.0\.0\.1)[:/]/.test(RPC_URL) });
  readonly sendrun = new Sendrun(TESTNET, { server: this.server, inclusionFee: FEE });
  readonly host = hostOf(RPC_URL);
  readonly #log: Log;
  readonly #interfaces = new Map<string, Promise<ContractInterface>>();
  readonly #queues = new Map<string, Promise<unknown>>();

  constructor(log: Log) {
    this.#log = log;
  }

  /** Repeats a request to the RPC server while it fails. */
  ask<T>(doing: string, work: () => Promise<T>): Promise<T> {
    return keepTrying(this.host, doing, work, { log: this.#log });
  }

  /**
   * Checks that the server is on testnet, and that the clocks agree: every
   * transaction carries a time limit taken from the local one.
   */
  async check(): Promise<void> {
    const { passphrase } = await this.ask("asking which network it serves", () => this.server.getNetwork());
    if (passphrase !== TESTNET.passphrase) throw new Error(`${this.host} is not a testnet server: this demo only runs on testnet`);
    const gap = Date.now() / 1_000 - Number(await this.time());
    if (Math.abs(gap) > 60) throw new Error(`the clock of this computer is ${Math.round(Math.abs(gap))} s ${gap > 0 ? "ahead of" : "behind"} the network: set it, then try again`);
  }

  /** Time of the latest ledger, in seconds: the one contracts go by. */
  async time(): Promise<bigint> {
    // Given by the server, but missing from the library's types.
    const health = (await this.ask("reading the latest ledger", () => this.server.getHealth())) as { latestLedgerCloseTime?: string };
    return BigInt(health.latestLedgerCloseTime ?? Math.floor(Date.now() / 1_000));
  }

  /**
   * New accounts with test XLM. Their keys only live in this process. One
   * request to the faucet serves them all.
   */
  async accounts(count: number): Promise<Keypair[]> {
    const bank = Keypair.random();
    const faucet = "https://friendbot.stellar.org";
    await keepTrying(
      hostOf(faucet),
      "funding an account",
      async () => {
        const response = await fetch(`${faucet}/?addr=${bank.publicKey()}`, { signal: AbortSignal.timeout(TIMEOUT) });
        // A try that timed out may have worked.
        if (response.ok || (await response.text()).includes("already funded")) return;
        throw Object.assign(new Error(`HTTP ${response.status}`), { code: response.status });
      },
      { log: this.#log },
    );
    const keys = Array.from({ length: count }, () => Keypair.random());
    const startingBalance = String(Math.floor(9_000 / count));
    await this.operate(bank, "creating accounts", ...keys.map((key) => Operation.createAccount({ destination: key.publicKey(), startingBalance })));
    return keys;
  }

  /** Sends classic operations in one transaction. */
  operate(keys: Keypair, doing: string, ...operations: xdr.Operation[]): Promise<Landed> {
    return this.send(keys, doing, async () => {
      const builder = new TransactionBuilder(await this.server.getAccount(keys.publicKey()), { fee: "10000", networkPassphrase: TESTNET.passphrase });
      for (const operation of operations) builder.addOperation(operation);
      return builder.setTimeout(120).build();
    });
  }

  /**
   * Calls a function of a contract, arguments by name.
   *
   * @throws Unusable if the contract is missing or refuses
   */
  async invoke(keys: Keypair, target: string, func: string, args: Record<string, unknown>): Promise<Landed> {
    const operation = new Contract(target).call(func, ...(await this.#arguments(target, func, args)));
    return this.send(keys, `calling "${func}"`, async () => {
      const draft = new TransactionBuilder(await this.server.getAccount(keys.publicKey()), { fee: FEE.toString(), networkPassphrase: TESTNET.passphrase })
        .addOperation(operation)
        .setTimeout(120)
        .build();
      const simulation = await this.server.simulateTransaction(draft);
      if (rpc.Api.isSimulationError(simulation)) throw new Unusable(`"${func}" fails: ${firstLine(simulation.error)}`);
      return rpc.assembleTransaction(draft, simulation).build();
    });
  }

  /**
   * Reads a contract, with nothing signed or sent.
   *
   * @throws Unusable if the contract is missing or refuses
   */
  async read(target: string, func: string, args: Record<string, unknown> = {}): Promise<unknown> {
    const { result } = await this.simulate(target, func, await this.#arguments(target, func, args));
    return result ? scValToNative(result.retval) : undefined;
  }

  /** Simulates a call that nobody signs. */
  async simulate(target: string, func: string, args: xdr.ScVal[]): Promise<rpc.Api.SimulateTransactionSuccessResponse> {
    const transaction = new TransactionBuilder(new Account(NOBODY, "0"), { fee: "100", networkPassphrase: TESTNET.passphrase })
      .addOperation(new Contract(target).call(func, ...args))
      .setTimeout(0)
      .build();
    const simulation = await this.ask(`reading "${func}"`, () => this.server.simulateTransaction(transaction));
    if (rpc.Api.isSimulationError(simulation)) throw new Unusable(`"${func}" fails: ${firstLine(simulation.error)}`);
    return simulation;
  }

  /** SHA-256 of the code of a contract. */
  async codeOf(target: string): Promise<string | undefined> {
    const { entries } = await this.ask("reading a contract", () => this.server.getLedgerEntries(new Contract(target).getFootprint()));
    const entry = entries[0]?.val;
    const value = entry?.type === "contractData" ? entry.contractData.val : undefined;
    if (value?.type !== "scvContractInstance" || value.instance.executable.type !== "contractExecutableWasm") return undefined;
    return Buffer.from(value.instance.executable.wasmHash.value).toString("hex");
  }

  /**
   * Builds, signs and sends a transaction, one at a time for each account. It is
   * built again only once the chain tells that the last one moved nothing.
   */
  send(keys: Keypair, doing: string, build: () => Promise<Transaction>): Promise<Landed> {
    const queue = this.#queues.get(keys.publicKey()) ?? Promise.resolve();
    const result = queue.catch(() => undefined).then(async () => {
      for (let tries = 1; tries <= 3; tries++) {
        const transaction = await this.ask(doing, build);
        transaction.sign(keys);
        const landed = await this.#land(transaction, doing);
        if (landed) return landed;
        this.#log(`a transaction failed or was not included while ${doing}, and moved nothing: it is built again`);
      }
      throw new Error(`three transactions failed on the network while ${doing}`);
    });
    this.#queues.set(keys.publicKey(), result);
    return result;
  }

  /** A transaction that someone else sent, already final. */
  async find(hash: string): Promise<Landed> {
    for (let left = 10; ; left--) {
      const found = await this.#look(hash);
      if (found.status === rpc.Api.GetTransactionStatus.SUCCESS) return landedOf(hash, found);
      if (found.status === rpc.Api.GetTransactionStatus.FAILED || left === 0) throw new Error(`the transaction ${hash} did not succeed`);
      await sleep(2_000);
    }
  }

  #look(hash: string): Promise<rpc.Api.GetTransactionResponse> {
    return this.ask("looking a transaction up", () => this.server.getTransaction(hash));
  }

  async #land(transaction: Transaction, doing: string): Promise<Landed | undefined> {
    const hash = Buffer.from(transaction.hash()).toString("hex");
    try {
      await this.sendrun.submit(transaction);
    } catch (error) {
      // Whatever went wrong, only the chain can tell whether it landed.
      if (!(error instanceof SendrunError)) throw error;
      this.#log(`${this.host}, while ${doing}: ${error.message}`);
    }
    for (;;) {
      const found = await this.#look(hash);
      if (found.status !== rpc.Api.GetTransactionStatus.NOT_FOUND) this.server.landed(transaction);
      if (found.status === rpc.Api.GetTransactionStatus.FAILED) return undefined;
      if (found.status === rpc.Api.GetTransactionStatus.SUCCESS) return landedOf(hash, found);
      if (found.latestLedgerCloseTime > Number(transaction.timeBounds?.maxTime ?? 0)) return undefined;
      await sleep(2_000);
    }
  }

  async #arguments(target: string, func: string, args: Record<string, unknown>): Promise<xdr.ScVal[]> {
    let known = this.#interfaces.get(target);
    if (!known) {
      known = this.ask("reading the interface of a contract", () => this.sendrun.readInterface(target));
      this.#interfaces.set(target, known);
      known.catch(() => this.#interfaces.delete(target));
    }
    try {
      return (await known).toArgs(func, args).map((arg) => {
        if (arg.kind !== "is") throw new Error("Only plain values can be sent directly");
        return arg.value;
      });
    } catch (error) {
      if (error instanceof SendrunError && ["NO_CONTRACT", "NO_FUNCTION", "INVALID_ARGUMENT"].includes(error.code)) throw new Unusable(error.message, { cause: error });
      throw error;
    }
  }
}

function landedOf(hash: string, found: rpc.Api.GetSuccessfulTransactionResponse): Landed {
  const events = found.events.contractEventsXdr.flat();
  return { hash, ...(found.returnValue && { value: found.returnValue }), moved: (from, to) => movedIn(events, from, to) };
}

/** Reads the outcome that the factory's `run` returned. */
export function outcomeOf({ value }: Landed): Outcome | undefined {
  return value?.type === "scvU32" ? ([undefined, "ran", "refunded"] as const)[value.u32] : undefined;
}

const firstLine = (text: string): string => text.split("\n", 1)[0]!.slice(0, 160);

function movedIn(events: readonly xdr.ContractEvent[], from: string, to: string): bigint {
  let total = 0n;
  for (const { body } of events) {
    const { topics, data } = body.v0;
    const [name, sender, receiver] = topics;
    if (name?.type !== "scvSymbol" || name.sym.toString() !== "transfer" || !isAddress(sender, from) || !isAddress(receiver, to)) continue;
    const value: unknown = scValToNative(data);
    total += typeof value === "bigint" ? value : ((value as { amount?: bigint }).amount ?? 0n);
  }
  return total;
}

const isAddress = (value: xdr.ScVal | undefined, address: string): boolean => value?.type === "scvAddress" && Address.fromScVal(value).toString() === address;
