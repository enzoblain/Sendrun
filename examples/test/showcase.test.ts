import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { StrKey } from "@stellar/stellar-sdk";
import { callFromLink, decodeCall, deriveAddress, TESTNET } from "sendrun";
import { CALLS, callsOf, readShowcase } from "../src/showcase.ts";
import { INLET, ORBITPAY, SAMPLE } from "../src/targets.ts";

const text = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const showcase = readShowcase();

describe("the examples kept in the repository", () => {
  for (const example of showcase.examples) {
    it(`${example.title}: the link, the call and the address agree`, () => {
      const call = decodeCall(example.call);
      assert.deepEqual(callFromLink(example.link), call);
      // The date of the examples: with today's, an old one could not be refused as too far.
      const then = BigInt(Date.parse(showcase.date) / 1_000);
      assert.equal(deriveAddress(call, TESTNET, then), example.address);
      assert.equal(call.steps[0]!.to, example.contract);
      assert.equal(new Date(Number(call.until) * 1_000).toISOString(), example.until);
      assert.ok(StrKey.isValidContract(example.address));
      for (const hash of Object.values(example.transactions)) assert.match(hash, /^[0-9a-f]{64}$/);
    });
  }

  it("leave open only what one visitor cannot use up for the next", () => {
    const open = showcase.examples.filter(({ transactions }) => Object.keys(transactions).length === 0);
    assert.equal(open.length, 1);
    for (const example of open) {
      const call = decodeCall(example.call);
      assert.equal(call.once, false);
      // Long after the results of the hackathon, and with an end: money left there goes back.
      const days = (Number(call.until) - Date.parse(showcase.date) / 1_000) / 86_400;
      assert.ok(days > 180 && days <= 366, `${days} days`);
    }
  });

  it("are the lines that the watcher reads", () => {
    assert.equal(readFileSync(CALLS, "utf8"), callsOf(showcase));
  });

  it("are all in the guide, with their transactions", () => {
    const guide = text("docs/demo.md");
    for (const { address, link, transactions } of showcase.examples) {
      // The open one is only shown as a link: its page lets each visitor choose where refunds go.
      const hashes = Object.values(transactions);
      for (const proof of [link, ...(hashes.length > 0 ? [address, ...hashes] : [])]) assert.ok(guide.includes(proof), `docs/demo.md does not show ${proof}`);
    }
  });

  it("pay contracts of two other teams", () => {
    assert.deepEqual(new Set(showcase.examples.map(({ team }) => team?.name)), new Set([INLET.name, ORBITPAY.name]));
  });
});

describe("what is written in several places", () => {
  it("is the same sample contract as in the web app", () => {
    assert.ok(text("web/src/samples.ts").includes(`"${SAMPLE.contract}"`));
  });

  it("credits both teams in the guide", () => {
    const guide = text("docs/demo.md");
    for (const { repository, contract, code } of [INLET, ORBITPAY]) for (const part of [repository, contract, code]) assert.ok(guide.includes(part));
  });
});

describe("the command at the root", () => {
  it("answers an unknown option with the usage, not a stack", () => {
    for (const [name, option] of [["demo", "save"], ["lifetimes", "extend"]] as const) {
      const { status, stderr } = spawnSync(process.execPath, [fileURLToPath(new URL(`../src/${name}.ts`, import.meta.url)), "--bogus"], { encoding: "utf8" });
      assert.equal(status, 1);
      assert.match(stderr, new RegExp(`^Usage: npm run ${name} \\[-- --${option}\\]\n\nFAIL: [^\n]*--bogus[^\n]*\n$`));
    }
  });

  it("starts files that exist", () => {
    const { scripts } = JSON.parse(text("package.json")) as { scripts: Record<string, string> };
    for (const [script, name] of [["demo", "demo"], ["demo:cctp", "cctp"], ["lifetimes", "lifetimes"]] as const) {
      assert.equal(scripts[script], `node scripts/run.mjs ${name}`);
      assert.ok(existsSync(new URL(`../src/${name}.ts`, import.meta.url)));
    }
  });
});
