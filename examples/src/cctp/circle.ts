/** Circle's public service for CCTP on test networks: its fee, and its signature of a burn. */
import { setTimeout as sleep } from "node:timers/promises";
import type { Hex } from "viem";
import type { Log } from "../report.ts";
import { ARC_DOMAIN, contractBytes, FINALIZED, FORWARDER, STELLAR_DOMAIN, type Burn } from "./burn.ts";

const API = "https://iris-api-sandbox.circle.com";
const TIMEOUT = 20_000;
/** Circle's contract on Stellar that mints USDC. */
export const MINTER = "CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP";

/** The part of `fetch` used here, so that tests need no network. */
export type Get = (url: string) => Promise<{ readonly ok: boolean; readonly status: number; json(): Promise<unknown> }>;
const get: Get = (url) => fetch(url, { signal: AbortSignal.timeout(TIMEOUT) });

/** A message that Circle signed: with both, anyone can finish the transfer. */
export interface Attested {
  readonly message: Buffer;
  readonly attestation: Buffer;
  /** Used once on Stellar: tells whether the money was already minted. */
  readonly nonce: Buffer;
}

/**
 * Refuses a transfer that Circle would charge: the address would receive less
 * than its call asks for, and would not run.
 */
export async function checkFee(ask: Get = get): Promise<void> {
  const answer = await ask(`${API}/v2/burn/USDC/fees/${ARC_DOMAIN}/${STELLAR_DOMAIN}`);
  if (!answer.ok) throw new Error(`Circle did not give its fee: HTTP ${answer.status}`);
  const fees = (await answer.json()) as readonly ({ finalityThreshold: number; minimumFee: number } | null)[];
  const fee = Array.isArray(fees) ? fees.find((one) => one?.finalityThreshold === FINALIZED)?.minimumFee : undefined;
  if (fee !== 0) throw new Error(`Circle's fee is ${fee ?? "unknown"} instead of 0: the exact amount would not arrive, nothing was sent`);
}

/**
 * Waits until Circle signs a burn. It took about 6 s on 2026-12-27, the only
 * measure: the limit is far above on purpose.
 *
 * @throws after `limit` milliseconds. The burn stays valid: a final one has no expiry
 */
export async function waitForAttestation(hash: Hex, burn: Burn, options: { log: Log; ask?: Get; limit?: number; pause?: number }): Promise<Attested> {
  const { log, ask = get, limit = 15 * 60_000, pause = 5_000 } = options;
  const end = performance.now() + limit;
  let last = "";
  for (;;) {
    const { attested, state } = await look(hash, burn, ask);
    if (attested) return attested;
    if (state !== last) log(`waiting for Circle's signature: ${state}`);
    last = state;
    if (performance.now() + pause > end) throw new Error(`Circle did not sign the burn within ${Math.round(limit / 60_000)} min (${state}). The money is not lost: resume later`);
    // Over its limit of requests, the service answers nothing for five minutes.
    await sleep(state === "HTTP 429" ? Math.min(12 * pause, Math.max(0, end - performance.now())) : pause);
  }
}

async function look(hash: Hex, burn: Burn, ask: Get): Promise<{ attested?: Attested; state: string }> {
  // Nothing in it is sure: a proxy can answer in place of the service.
  let body: { messages?: readonly { status?: unknown; message?: unknown; attestation?: unknown; delayReason?: unknown }[] } | null;
  try {
    const answer = await ask(`${API}/v2/messages/${ARC_DOMAIN}?transactionHash=${hash}`);
    if (answer.status === 404) return { state: "the burn is not known yet" };
    if (!answer.ok) return { state: `HTTP ${answer.status}` };
    body = (await answer.json()) as typeof body;
  } catch (error) {
    return { state: `no answer (${(error as Error).message})` };
  }
  const found = body?.messages?.[0];
  if (found?.status !== "complete" || typeof found.message !== "string" || typeof found.attestation !== "string") {
    return { state: `${found?.status ?? "no message"}${found?.delayReason ? `, ${found.delayReason}` : ""}` };
  }
  const message = Buffer.from(found.message.slice(2), "hex");
  checkMessage(message, burn);
  return { state: "complete", attested: { message, attestation: Buffer.from(found.attestation.slice(2), "hex"), nonce: message.subarray(12, 44) } };
}

/**
 * Compares a signed message with the burn. Offsets of CCTP V2: a header of 148
 * bytes, then the body, whose hook data starts at 228.
 *
 * @throws if they differ, or if Circle kept a fee
 */
export function checkMessage(message: Buffer, burn: Burn): void {
  const body = message.subarray(148);
  const word = (bytes: Buffer, at: number): Hex => `0x${bytes.subarray(at, at + 32).toString("hex")}`;
  const forwarder = contractBytes(FORWARDER);
  const same =
    message.length > 148 + 228 &&
    message.readUInt32BE(4) === ARC_DOMAIN &&
    message.readUInt32BE(8) === STELLAR_DOMAIN &&
    word(message, 76) === contractBytes(MINTER) &&
    word(message, 108) === forwarder &&
    word(body, 36) === forwarder &&
    BigInt(word(body, 68)) === burn.units &&
    `0x${body.subarray(228).toString("hex")}` === burn.hook;
  if (!same) throw new Error("the message that Circle signed is not the one of this burn");
  const fee = BigInt(word(body, 164));
  if (fee !== 0n) throw new Error(`Circle kept a fee of ${fee} millionths of USDC: the address would receive too little to run`);
}
