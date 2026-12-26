import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { Keypair } from "@stellar/stellar-sdk";
import { callToLink, deriveAddress, encodeCall, TESTNET, type Call } from "sendrun";
import { ConfigError, readConfig } from "../src/config.ts";
import { plain, units } from "../src/log.ts";
import { contractId, UNIT, USDC, XLM } from "./world.ts";

const env = { WATCHER_SECRET_KEY: Keypair.random().secret() };
const call = (token = XLM): Call => ({
  token,
  amount: UNIT,
  steps: [{ to: contractId(), func: "pay", args: [], auth: [] }],
  once: true,
  until: BigInt(Math.floor(Date.now() / 1_000)) + 3_600n,
  refund: TESTNET.xlmHolders[0],
  salt: new Uint8Array(32),
});
const refused = (args: string[], reason: RegExp, environment: Record<string, string> = env) =>
  assert.throws(
    () => readConfig(args, environment),
    (error: Error) => error instanceof ConfigError && reason.test(error.message),
  );

describe("configuration", () => {
  it("needs a key, and never repeats it", () => {
    refused([], /WATCHER_SECRET_KEY is missing/, {});
    const damaged = `${env.WATCHER_SECRET_KEY.slice(0, -1)}!`;
    assert.throws(
      () => readConfig([], { WATCHER_SECRET_KEY: damaged }),
      (error: Error) => !error.message.includes(damaged.slice(0, 8)),
    );
  });

  it("refuses another network than testnet", () => {
    refused([], /only runs on testnet/, { ...env, STELLAR_NETWORK_PASSPHRASE: "Public Global Stellar Network ; September 2015" });
    assert.equal(readConfig([], { ...env, STELLAR_NETWORK_PASSPHRASE: "", STELLAR_RPC_URL: "", SENDRUN_FACTORY_ID: "" })!.network.factory, TESTNET.factory);
  });

  it("reads calls from the command line and from a file", () => {
    const [first, second, third] = [call(), call(USDC), call()];
    const folder = mkdtempSync(join(tmpdir(), "sendrun-"));
    try {
      const file = join(folder, "calls.txt");
      writeFileSync(file, `# examples\n\n${callToLink("https://example.org/pay", second)}\n${encodeCall(third)}\n${encodeCall(third)}\n`);
      const { calls } = readConfig(["--call", encodeCall(first), "--calls", file], env)!;
      assert.deepEqual(calls.map(({ address }) => address), [first, second, third].map((it) => deriveAddress(it, TESTNET)));
      refused(["--calls", join(folder, "missing.txt")], /--calls/);
    } finally {
      rmSync(folder, { recursive: true });
    }
    // A clock 2 days late must not refuse a call that ends in 365 days.
    const far = { ...call(), until: call().until + 367n * 86_400n };
    assert.equal(readConfig(["--call", encodeCall(far)], env)!.calls.length, 1);
    refused(["--call", "not-a-call"], /call number 1/);
    refused(["--call", encodeCall(call(contractId()))], /not followed/);
    const mine = call();
    const target = mine.steps[0]!.to;
    assert.equal(readConfig(["--target", target, "--call", encodeCall(mine)], env)!.calls.length, 1);
    refused(["--target", contractId(), "--call", encodeCall(mine)], /not a chosen --target/);
  });

  it("reads limits, and lowers those that depend on the total", () => {
    const { policy, since, once } = readConfig(["--budget", "0.4", "--since", "90m", "--once", "--token", `${contractId()}=0.5`], env)!;
    assert.deepEqual(policy.limits, { total: 4_000_000n, refunds: 2_000_000n, perTarget: 4_000_000n, perAddress: 4_000_000n });
    assert.deepEqual([since, once, policy.tokens.size], [5_400_000, true, 3]);
    refused(["--since", "2"], /--since/);
    refused(["--budget", "lots"], /--budget/);
    refused(["--max-share", "2"], /--max-share/);
    refused(["--capacity", "5"], /--capacity/);
    refused(["--capacity", "5000.5"], /--capacity/);
    for (const worth of ["", "=", "= ", "=0", "=-1", "=Infinity", "=lots"]) refused(["--token", `${contractId()}${worth}`], /--token.*above zero/);
    refused(["--target", "GABC"], /--target/);
    refused(["--unknown"], /unknown/i);
    assert.equal(readConfig(["--help"], {}), undefined);
  });
});

describe("log", () => {
  it("cleans what a stranger wrote", () => {
    assert.equal(plain(new Error("a\n\u001b[2Jb\u202ec")), "a [2Jb c");
    assert.equal(plain("x".repeat(500)).length, 203);
    assert.deepEqual([units(0n), units(1n), units(250_000n), units(100_000_000n)], ["0", "0.0000001", "0.025", "10"]);
  });
});
