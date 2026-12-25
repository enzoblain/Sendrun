import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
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

  it("are the lines that the watcher reads", () => {
    assert.equal(readFileSync(CALLS, "utf8"), callsOf(showcase));
  });

  it("are all in the guide, with their transactions", () => {
    const guide = text("docs/demo.md");
    for (const { address, transactions } of showcase.examples) {
      for (const proof of [address, ...Object.values(transactions)]) assert.ok(guide.includes(proof), `docs/demo.md does not show ${proof}`);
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
  it("starts files that exist", () => {
    const { scripts } = JSON.parse(text("package.json")) as { scripts: Record<string, string> };
    for (const name of ["demo", "lifetimes"]) {
      assert.equal(scripts[name], `node scripts/run.mjs ${name}`);
      assert.ok(existsSync(new URL(`../src/${name}.ts`, import.meta.url)));
    }
  });
});
