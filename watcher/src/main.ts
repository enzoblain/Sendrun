import { rpc, xdr } from "@stellar/stellar-sdk";
import { TESTNET } from "sendrun";
import type { Clock } from "./chain.ts";
import { ConfigError, HELP, readConfig, type Config } from "./config.ts";
import { consoleLog as log, plain, units } from "./log.ts";
import { StellarChain } from "./stellar.ts";
import { Watcher } from "./watcher.ts";

/** Longer requests are given up and tried again. */
const TIMEOUT = 20_000;
/** Tries to reach the server at start with `--once`. */
const FIRST_TRIES = 5;

const stopping = new AbortController();
const clock: Clock = {
  now: Date.now,
  sleep: (ms) =>
    new Promise((resolve) => {
      if (stopping.signal.aborted) return resolve();
      const done = () => {
        clearTimeout(timer);
        stopping.signal.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      stopping.signal.addEventListener("abort", done);
    }),
};

/**
 * Asks the server itself which network it serves, whatever the settings say.
 *
 * @returns the balance of the account that pays the fees
 */
async function checkNetwork(server: rpc.Server, { keys, once }: Config): Promise<bigint | undefined> {
  const account = keys.publicKey();
  for (let failed = 1; !stopping.signal.aborted; failed++) {
    try {
      const { passphrase } = await server.getNetwork();
      if (passphrase !== TESTNET.passphrase) throw new ConfigError("The RPC server is not on testnet: this watcher only runs on testnet");
      const { entries } = await server.getLedgerEntries(xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId: keys.xdrPublicKey() })));
      const entry = entries[0]?.val;
      if (entry?.type !== "account") throw new ConfigError(`The account ${account} does not exist: fund it at https://friendbot.stellar.org/?addr=${account}`);
      return BigInt(entry.account.balance);
    } catch (error) {
      if (error instanceof ConfigError || (once && failed === FIRST_TRIES)) throw error;
      const wait = Math.min(300_000, 5_000 * 2 ** (failed - 1));
      log(`the RPC server does not answer, next try in ${wait / 1_000} s: ${plain(error)}`);
      await clock.sleep(wait);
    }
  }
  return undefined;
}

async function main(): Promise<void> {
  const config = readConfig(process.argv.slice(2), process.env);
  if (!config) return console.log(HELP);
  const { keys, network, policy, calls, once, since } = config;
  const server = new rpc.Server(network.rpcUrl, { timeout: TIMEOUT, allowHttp: /^http:\/\/(localhost|127\.0\.0\.1)[:/]/.test(network.rpcUrl) });
  const chain = new StellarChain({ network, server, keys, tokens: [...policy.tokens.keys()] });
  const watcher = new Watcher({ chain, clock, log, policy, calls, ...(since !== undefined && { since }) });
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      log("stopping after the current transaction; once more to stop now");
      watcher.stop();
      stopping.abort();
    });
  }

  const balance = await checkNetwork(server, config);
  if (balance === undefined) return;
  log(`fees are paid by ${keys.publicKey()}, which holds ${units(balance)} XLM; ${calls.length} calls given, factory ${network.factory}`);
  await watcher.run({ once });
  log(`stopped; ${units(watcher.spent)} XLM of fees in the last 24 h, ${watcher.size} addresses still followed`);
}

try {
  await main();
} catch (error) {
  // Only the message: an error object can hold the whole request.
  console.error(plain(error));
  process.exitCode = 1;
}
