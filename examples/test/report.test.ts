import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SendrunError } from "sendrun";
import { firstUsable, lifeLine, playAll, soon, Story, Unusable, type Case } from "../src/report.ts";
import { isServerFault, keepTrying } from "../src/testnet.ts";

const silent = () => {};
const passing: Case = { title: "passes", play: async (story) => story.tell("paid", "a".repeat(64)) };

/** Plays cases and keeps what was printed. */
async function run(cases: readonly Case[] | Promise<never>, limit = 5_000) {
  const lines: string[] = [];
  const { code } = await playAll(async () => cases, { log: (line) => lines.push(line), limit });
  return { code, output: lines.join("\n") };
}

describe("exit code", () => {
  it("is 0 when every case passed, with the link of each transaction", async () => {
    const { code, output } = await run([passing, passing]);
    assert.equal(code, 0);
    assert.match(output, new RegExp(`https://stellar.expert/explorer/testnet/tx/${"a".repeat(64)}`));
    assert.match(output, /\nPASS: 2 of 2 cases passed in \d+ s$/);
  });

  it("is 1 when one case fails, and the others are still played", async () => {
    const failing: Case = { title: "fails", play: () => Promise.reject(new Error("the money did not come back")) };
    const { code, output } = await run([failing, passing]);
    assert.equal(code, 1);
    assert.match(output, /1\. fails: FAIL\n.*FAILED: the money did not come back/);
    assert.match(output, /2\. passes: PASS/);
    assert.match(output, /\nFAIL: 1 of 2 cases passed/);
  });

  it("is 1 when nothing could be prepared or played", async () => {
    const down = await run(Promise.reject(new Error("the server rpc.example failed 5 times")));
    assert.equal(down.code, 1);
    assert.match(down.output, /\nFAIL: .*the server rpc\.example failed 5 times$/);
    assert.equal((await run([])).code, 1);
  });

  it("is 1 at the time limit, even if a case never ends", async () => {
    const endless: Case = { title: "hangs", play: () => new Promise(() => {}) };
    const start = performance.now();
    const { code, output } = await run([passing, endless], 100);
    assert.ok(performance.now() - start < 2_000);
    assert.equal(code, 1);
    assert.match(output, /2\. hangs: FAIL \(not finished\)/);
    assert.match(output, /the time limit of 0 s was reached$/);
    const stuck = await playAll(() => new Promise(() => {}), { log: silent, limit: 50 });
    assert.equal(stuck.code, 1);
  });
});

describe("a contract of another team", () => {
  const theirs = (error: Error) => ({ name: "Theirs", open: () => Promise.reject(error) });
  const ours = { name: "Our own sample contract", open: async () => "ours" };

  it("is used when it works", async () => {
    const story = new Story("case", silent);
    assert.equal(await firstUsable(story, [{ name: "Theirs", open: async () => "theirs" }, ours]), "theirs");
    assert.equal(story.replaced, undefined);
  });

  it("is replaced by our sample when it is gone, and this is said three times", async () => {
    const play = async (story: Story) => story.tell(await firstUsable(story, [theirs(new Unusable("it is not on testnet any more")), ours]));
    const { code, output } = await run([{ title: "case", play }]);
    assert.equal(code, 0);
    assert.match(output, /WARNING: Theirs cannot be used: it is not on testnet any more\. FALLING BACK to our own sample contract/);
    assert.match(output, /WARNING: "case" used our own sample contract, not another team's/);
    assert.match(output, /PASS: 1 of 1 cases passed in \d+ s, 1 with our own sample contract in place of another team's/);
  });

  it("is not replaced because a server is down", async () => {
    const down = new SendrunError("NETWORK", "no answer");
    const story = new Story("case", silent);
    await assert.rejects(firstUsable(story, [theirs(down), ours]), down);
    assert.equal(story.replaced, undefined);
  });

  it("fails when our sample is gone too", async () => {
    const story = new Story("case", silent);
    const gone = { ...theirs(new Unusable("gone")), name: "Our own sample contract" };
    await assert.rejects(firstUsable(story, [theirs(new Unusable("gone")), gone]), /Our own sample contract cannot be used either: gone/);
  });

  it("gets a second look right after a transaction", async () => {
    let tries = 0;
    const late = async () => {
      if (++tries < 3) throw new Unusable("not there yet");
      return tries;
    };
    assert.equal(await soon(late, 1), 3);
    await assert.rejects(soon(() => Promise.reject(new Unusable("never there")), 1), /never there/);
  });
});

describe("a failing server", () => {
  const down = new SendrunError("NETWORK", "no answer", { cause: new Error("timeout of 20000ms exceeded") });

  it("is asked again, and each failure names it", async () => {
    const lines: string[] = [];
    let tries = 0;
    const work = async () => {
      if (++tries < 3) throw down;
      return "answer";
    };
    assert.equal(await keepTrying("rpc.example", "paying", work, { log: (line) => lines.push(line), waits: [1, 1, 1] }), "answer");
    assert.deepEqual(lines, [2, 3].map((next) => `rpc.example failed while paying (timeout of 20000ms exceeded), try ${next} of 4`));
  });

  it("is named when it never answers", async () => {
    await assert.rejects(keepTrying("rpc.example", "paying", () => Promise.reject(down), { log: silent, waits: [1] }), /the server rpc\.example failed 2 times while paying: timeout/);
  });

  it("is not blamed for anything else", async () => {
    let tries = 0;
    const broken = () => {
      tries++;
      return Promise.reject(new TypeError("undefined is not a function"));
    };
    await assert.rejects(keepTrying("rpc.example", "paying", broken, { log: silent, waits: [1] }), TypeError);
    assert.equal(tries, 1);
    assert.deepEqual([new Unusable("gone"), new SendrunError("NOT_ENOUGH", ""), new Error("bug")].map(isServerFault), [false, false, false]);
    assert.deepEqual([new TypeError("fetch failed"), { code: -32603, message: "busy" }, Object.assign(new Error("reset"), { code: "ECONNRESET" })].map(isServerFault), [true, true, true]);
  });
});

describe("the life of an entry", () => {
  const now = Date.parse("2026-12-25T12:00:00Z");
  const line = (until: number) => lifeLine("Factory", until, 1_000_000, now);

  it("is given in days, with a date", () => {
    assert.equal(line(1_000_000 + 10 * 17_280), " 10 days  until 2027-01-04  Factory");
    assert.equal(line(1_000_000 - 10 * 17_280), "ARCHIVED  since 2026-12-15  Factory");
  });

  it("has no date when the server does not tell when it was archived", () => {
    assert.equal(line(0), "ARCHIVED  Factory");
  });
});
