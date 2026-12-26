/**
 * Testnet as the browser saw it, recorded once and replayed offline.
 *
 * `npm run e2e:record` plays the tests against testnet and rewrites
 * `recordings/`. A request that was not recorded fails: nothing is invented.
 * The random numbers of the page follow the name of the recording, so that a
 * replay makes the same requests. The keys they give are therefore public:
 * they only ever hold test money.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { TransactionBuilder } from "@stellar/stellar-sdk";
import { TESTNET } from "sendrun";
import { expect, type Page, type Route } from "@playwright/test";
import { hashOf, requestKey, toBinary, toText } from "../../sdk/test/codec.ts";

export const RECORDING = process.env.SENDRUN_RECORD === "1";
const FOLDER = new URL("./recordings/", import.meta.url);

export type Answer = Record<string, unknown>;
interface Recording {
  /** Unix time at which it was made, taken as the current time. */
  readonly now: number;
  /** Answers by step: one step ends each time a transaction lands. */
  readonly steps: Record<string, Answer>[];
}

interface RpcRequest {
  id: unknown;
  method: string;
  params?: Record<string, unknown>;
}

export class World {
  readonly #name: string;
  readonly #recording: Recording;
  #step = 0;
  /** What each transaction does, since its hash changes from run to run. */
  readonly #sent = new Map<string, string>();
  readonly #landed = new Set<string>();
  #answers = true;
  readonly #missing: string[] = [];
  /**
   * Changes an answer on its way to the page, or loses it when it returns
   * nothing. The network itself has done its work by then. `params` are those
   * of the request.
   */
  intercept: ((method: string, answer: Answer, func: string | undefined, params: Record<string, unknown>) => Answer | undefined | Promise<Answer | undefined>) | undefined;

  constructor(name: string) {
    this.#name = name;
    this.#recording = RECORDING
      ? { now: Math.floor(Date.now() / 1_000), steps: [{}] }
      : (JSON.parse(readFileSync(new URL(`${name}.json`, FOLDER), "utf8")) as Recording);
  }

  /** Unix time at which the page opens. */
  get now(): number {
    return this.#recording.now;
  }

  /** @param options `answers: false` leaves every answer to `intercept` */
  async attach(page: Page, options: { answers: boolean } = { answers: true }): Promise<void> {
    this.#answers = options.answers;
    await page.clock.install({ time: this.now * 1_000 });
    await page.addInitScript(seedRandom, `${this.#name} ${this.now}`);
    await page.route("https://soroban-testnet.stellar.org/**", (route) => this.#rpc(route));
    await page.route("https://friendbot.stellar.org/**", (route) => this.#faucet(route));
  }

  /** Waits for a moment that changes the answers, such as the date of a call. */
  async pass(until: number): Promise<void> {
    // The page keeps reading while it waits: the last answers are the new ones.
    this.#next();
    if (RECORDING) await new Promise((resolve) => setTimeout(resolve, Math.max(0, until * 1_000 - Date.now())));
  }

  /** Ends the test: nothing may be missing, and a recording is written. */
  async finish(page: Page): Promise<void> {
    await page.unrouteAll({ behavior: "ignoreErrors" });
    expect(this.#missing, "requests that were not recorded").toEqual([]);
    if (!RECORDING) return;
    if (!existsSync(FOLDER)) mkdirSync(FOLDER);
    // One request per line, to keep the changes readable.
    const steps = this.#recording.steps.map((step) => `{\n${Object.entries(step).map(([key, answer]) => `${JSON.stringify(key)}: ${JSON.stringify(answer)}`).join(",\n")}\n}`);
    writeFileSync(new URL(`${this.#name}.json`, FOLDER), `{"now":${this.now},"steps":[${steps.join(",")}]}\n`);
  }

  #next(): void {
    this.#step++;
    if (RECORDING) this.#recording.steps.push({});
  }

  /** Skips an answer that has not changed since an earlier step. */
  #keep(key: string, answer: Answer): void {
    const { steps } = this.#recording;
    delete steps[this.#step]![key];
    const known = steps.findLast((step) => step[key])?.[key];
    if (JSON.stringify(known) !== JSON.stringify(answer)) steps[this.#step]![key] = answer;
  }

  #find(key: string): Answer | undefined {
    for (let step = Math.min(this.#step, this.#recording.steps.length - 1); step >= 0; step--) {
      const answer = this.#recording.steps[step]![key];
      if (answer) return answer;
    }
    this.#missing.push(key.slice(0, 300));
    return undefined;
  }

  async #rpc(route: Route): Promise<void> {
    if (route.request().method() !== "POST") return route.continue();
    const request = route.request().postDataJSON() as RpcRequest;
    const hash = request.method === "getTransaction" ? String(request.params?.hash) : undefined;
    const key = hash !== undefined ? JSON.stringify(["getTransaction", this.#sent.get(hash) ?? hash]) : keyOf(request);

    let answer: Answer;
    if (RECORDING) {
      const response = await route.fetch();
      const { id: _, ...body } = (await response.json()) as Answer;
      answer = body;
      if (request.method === "sendTransaction" && body.result) this.#sent.set((body.result as { hash: string }).hash, key);
      // A busy server is asked again by the page: only keep its real answers.
      if (!("error" in body)) this.#keep(key, withoutLedgerChanges(toText(key, body)) as Answer);
      await route.fulfill({ response, json: { ...body, id: request.id } });
    } else {
      const found = this.#answers ? this.#find(key) : {};
      if (!found) return route.abort();
      answer = !this.#answers ? {} : toBinary(key, found) as Answer;
      if (request.method === "sendTransaction") this.#sent.set(hashOf(String(request.params?.transaction)), key);
      const changed = this.intercept ? await this.intercept(request.method, answer, calledBy(request), request.params ?? {}) : answer;
      if (changed) await route.fulfill({ json: { ...changed, id: request.id }, headers: { "access-control-allow-origin": "*" } });
      else await route.abort();
    }
    if (hash !== undefined && (answer.result as { status?: string } | undefined)?.status === "SUCCESS" && !this.#landed.has(hash)) {
      this.#landed.add(hash);
      this.#next();
    }
  }

  async #faucet(route: Route): Promise<void> {
    const key = JSON.stringify(["faucet", new URL(route.request().url()).searchParams.get("addr")]);
    if (RECORDING) {
      const response = await route.fetch();
      const { hash } = (await response.json()) as { hash: string };
      this.#recording.steps[this.#step]![key] = { hash };
      return route.fulfill({ response });
    }
    const found = this.#find(key);
    return found ? route.fulfill({ json: found, headers: { "access-control-allow-origin": "*" } }) : route.abort();
  }
}

/** Drops what a transaction wrote in the ledger: long, and the page never reads it. */
function withoutLedgerChanges(answer: unknown): unknown {
  const text = JSON.stringify(answer, (name, value: unknown) => (["changes", "tx_changes_before", "tx_changes_after"].includes(name) ? [] : value));
  return JSON.parse(text);
}

/** Name of the contract function that a request simulates or sends. */
function calledBy({ params }: RpcRequest): string | undefined {
  if (typeof params?.transaction !== "string") return undefined;
  const parsed = TransactionBuilder.fromXdr(params.transaction, TESTNET.passphrase);
  const [operation] = parsed.operations;
  return operation?.type === "invokeHostFunction" && operation.func.type === "hostFunctionTypeInvokeContract" ? operation.func.invokeContract.functionName.toString() : undefined;
}

function keyOf(request: RpcRequest): string {
  if (request.method !== "getEvents") return requestKey(request);
  // The first ledger follows the time of the request.
  const { startLedger: _, ...params } = request.params ?? {};
  return JSON.stringify([request.method, params]);
}

/** Runs in the page: numbers that look random, and are the same at each replay. */
function seedRandom(name: string): void {
  let state = Array.from(name).reduce((sum, letter) => (Math.imul(sum, 31) + letter.charCodeAt(0)) >>> 0, 7);
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return (mixed ^ (mixed >>> 14)) >>> 0;
  };
  crypto.getRandomValues = (array) => {
    const bytes = new Uint8Array(array!.buffer, array!.byteOffset, array!.byteLength);
    for (let index = 0; index < bytes.length; index++) bytes[index] = next() & 255;
    return array;
  };
}
