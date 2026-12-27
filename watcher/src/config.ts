import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import { callFromLink, decodeCall, parseAmount, TESTNET, type Call, type Network } from "sendrun";
import { addressOf, MAX_HOLDINGS } from "./chain.ts";
import type { Policy } from "./policy.ts";

/** What `--help` prints. */
export const HELP = `Triggers paid Sendrun addresses on Stellar testnet. Anyone can run one.

  npm start -- [options]

  --once                 do all there is to do now, then exit; code 1 if a payable address was left undone
  --since <duration>     how far back to read payments: 30m, 12h, 7d, 0 (default: all the server has, about 7 days)
  --call <link>          a call to follow, as a payment link or encoded; can be repeated
  --calls <file>         the same, one per line; empty lines and lines starting with # are skipped
  --target <contract>    only trigger calls to this contract; can be repeated
  --token <contract>=<n> follow another classic asset, one unit being worth n XLM; can be repeated
  --min <xlm>            ignore payments worth less (default 1)
  --max-fee <xlm>        most one transaction can cost (default 0.2)
  --max-share <n>        largest part of the money moved that its fee can be (default 0.1)
  --budget <xlm>         fees over 24 hours (default 10)
  --budget-refunds <xlm> part of it that refunds can use (default: half)
  --budget-target <xlm>  fees over 24 hours for one target, runs and refunds counted apart (default 2)
  --budget-address <xlm> fees over 24 hours for one address (default 0.5)
  --capacity <n>         addresses kept in memory (default 5000)

Environment: WATCHER_SECRET_KEY, and optionally STELLAR_RPC_URL, SENDRUN_FACTORY_ID
and STELLAR_NETWORK_PASSPHRASE, which can only be that of testnet.`;

/** The options and the environment, once checked. */
export interface Config {
  readonly keys: Keypair;
  readonly network: Network;
  readonly policy: Policy;
  readonly calls: readonly { readonly address: string; readonly call: Call }[];
  readonly once: boolean;
  /** In milliseconds. */
  readonly since?: number;
}

/** A setting that is missing or wrong. Its message never holds the key. */
export class ConfigError extends Error {}

/** Cautious prices in XLM: they only serve to compare a payment with a fee. */
const WORTH: readonly [string, number][] = [
  [TESTNET.tokens.XLM.address, 1],
  [TESTNET.tokens.USDC.address, 2],
];
/** Contracts that one event filter can hold. */
const MAX_TOKENS = 5;

/**
 * Reads the command line and the environment.
 *
 * @returns undefined when help was asked for
 * @throws ConfigError
 */
export function readConfig(args: readonly string[], env: Readonly<Record<string, string | undefined>>): Config | undefined {
  const text = { type: "string" } as const;
  const list = { type: "string", multiple: true } as const;
  let values;
  try {
    ({ values } = parseArgs({
      args: [...args],
      options: {
        help: { type: "boolean" },
        once: { type: "boolean" },
        since: text,
        call: list,
        calls: text,
        target: list,
        token: list,
        min: text,
        "max-fee": text,
        "max-share": text,
        budget: text,
        "budget-refunds": text,
        "budget-target": text,
        "budget-address": text,
        capacity: text,
      },
    }));
  } catch (error) {
    throw new ConfigError((error as Error).message);
  }
  if (values.help) return undefined;

  if (env.STELLAR_NETWORK_PASSPHRASE && env.STELLAR_NETWORK_PASSPHRASE !== TESTNET.passphrase) {
    throw new ConfigError("STELLAR_NETWORK_PASSPHRASE is not that of testnet: this watcher only runs on testnet");
  }
  const network: Network = {
    ...TESTNET,
    ...(env.STELLAR_RPC_URL && { rpcUrl: env.STELLAR_RPC_URL }),
    ...(env.SENDRUN_FACTORY_ID && { factory: contractId("SENDRUN_FACTORY_ID", env.SENDRUN_FACTORY_ID) }),
  };

  const tokens = new Map(WORTH);
  for (const item of values.token ?? []) {
    const [token = "", worth = ""] = item.split("=");
    tokens.set(contractId("--token", token), positive("--token", worth));
  }
  if (tokens.size > MAX_TOKENS) throw new ConfigError(`--token: ${MAX_TOKENS} tokens at most, XLM and USDC included`);

  const xlm = (name: "min" | "max-fee" | "budget" | "budget-refunds" | "budget-target" | "budget-address", usual: string): bigint => {
    try {
      return parseAmount(values[name] ?? usual, 7);
    } catch {
      throw new ConfigError(`--${name}: "${values[name]}" is not an amount of XLM`);
    }
  };
  const total = xlm("budget", "10");
  // Lowering the total alone lowers what depends on it.
  const least = (amount: bigint) => (amount < total ? amount : total);
  const limits = {
    total,
    refunds: values["budget-refunds"] === undefined ? total / 2n : least(xlm("budget-refunds", "")),
    perTarget: least(xlm("budget-target", "2")),
    perAddress: least(xlm("budget-address", "0.5")),
  };
  const maxShare = positive("--max-share", values["max-share"] ?? "0.1");
  if (maxShare > 1) throw new ConfigError("--max-share: a part of the payment, 1 at most");
  const capacity = positive("--capacity", values.capacity ?? "5000");
  if (!Number.isInteger(capacity) || capacity < MAX_HOLDINGS) throw new ConfigError(`--capacity: a whole number, ${MAX_HOLDINGS} at least`);

  const policy: Policy = {
    tokens,
    ...(values.target && { targets: new Set(values.target.map((target) => contractId("--target", target))) }),
    minWorth: Number(xlm("min", "1")),
    maxFee: xlm("max-fee", "0.2"),
    maxShare,
    limits,
    capacity,
  };
  const calls = readCalls([...(values.call ?? []), ...(values.calls ? readLines(values.calls) : [])], network, policy);
  return {
    keys: readKey(env.WATCHER_SECRET_KEY),
    network,
    policy,
    calls,
    once: values.once ?? false,
    ...(values.since !== undefined && { since: duration(values.since) }),
  };
}

function readKey(secret: string | undefined): Keypair {
  if (!secret) throw new ConfigError("WATCHER_SECRET_KEY is missing: a testnet account that only holds what it needs for fees");
  try {
    return Keypair.fromSecret(secret.trim());
  } catch {
    // The original error could quote it.
    throw new ConfigError("WATCHER_SECRET_KEY is not a secret key (S...)");
  }
}

function readCalls(sources: readonly string[], network: Network, policy: Policy): Config["calls"] {
  const calls = new Map<string, { address: string; call: Call }>();
  sources.forEach((source, index) => {
    try {
      const call = source.includes("#") ? callFromLink(source) : decodeCall(source);
      const other = call.steps.find(({ to }) => policy.targets && !policy.targets.has(to));
      if (other) throw new Error(`it calls ${other.to}, which is not a chosen --target`);
      if (!policy.tokens.has(call.token)) throw new Error(`its token ${call.token} is not followed, see --token`);
      const address = addressOf(call, network);
      calls.set(address, { address, call });
    } catch (error) {
      throw new ConfigError(`call number ${index + 1}: ${(error as Error).message}`);
    }
  });
  return [...calls.values()];
}

function readLines(path: string): string[] {
  try {
    return readFileSync(path, "utf8")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#"));
  } catch (error) {
    throw new ConfigError(`--calls: ${(error as Error).message}`);
  }
}

function contractId(name: string, value: string): string {
  if (!StrKey.isValidContract(value)) throw new ConfigError(`${name}: "${value}" is not a contract address (C...)`);
  return value;
}

function positive(name: string, value: string): number {
  const number = Number(value);
  if (!value.trim() || !Number.isFinite(number) || number <= 0) throw new ConfigError(`${name}: "${value}" is not a number above zero`);
  return number;
}

function duration(value: string): number {
  const [, count, unit] = /^(\d+)([smhd]?)$/.exec(value) ?? [];
  if (!count || (!unit && count !== "0")) throw new ConfigError(`--since: "${value}" is not a duration, such as 30m, 12h or 7d`);
  return Number(count) * ({ s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 }[unit!] ?? 0);
}
