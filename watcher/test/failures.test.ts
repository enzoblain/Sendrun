import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SendrunError } from "sendrun";
import { waitAfter } from "../src/chain.ts";
import { contractId, HOUR, MINUTE, UNIT, watch, work, World } from "./world.ts";

describe("one round then exit", () => {
  /** Makes the first answers to a request fail. */
  const failing = (world: World, name: "prepare" | "state", failures: number) => {
    const original = world[name].bind(world) as (...args: unknown[]) => Promise<unknown>;
    Object.assign(world, {
      [name]: async (...args: unknown[]) => {
        if (failures-- > 0) throw new SendrunError("NETWORK", "try again later");
        return original(...args);
      },
    });
  };

  it("waits for an error that passes instead of leaving a paid address", async () => {
    const cases: Record<string, (world: World) => void> = {
      simulation: (world) => failing(world, "prepare", 3),
      dropped: (world) => world.fates.push("dropped"),
      "failed on the chain": (world) => (world.meanwhile = () => world.behaviours.set(world.shop, "trap")),
    };
    for (const [name, prepare] of Object.entries(cases)) {
      const world = new World();
      const paid = world.paid();
      prepare(world);
      const { sleep } = world;
      world.sleep = async (ms) => {
        world.behaviours.delete(world.shop);
        await sleep(ms);
      };
      await watch(world, { calls: [paid] }).watcher.run({ once: true });
      assert.ok(world.done(paid), name);
    }
  });

  it("does not take a call for undone when only its state or its receipt is missing", async () => {
    const world = new World();
    const [first, second] = [world.paid(), world.paid()];
    failing(world, "state", 1);
    world.fates.push("unknown");
    await watch(world).watcher.run({ once: true });
    assert.deepEqual([world.runsOf(first), world.runsOf(second)], [["ran"], ["ran"]]);
  });

  it("waits for a server that is down at first instead of giving up", async () => {
    const world = new World();
    const paid = world.paid();
    world.down = true;
    const { sleep } = world;
    world.sleep = async (ms) => {
      await sleep(ms);
      world.down = false;
    };
    await watch(world).watcher.run({ once: true });
    assert.deepEqual(world.runsOf(paid), ["ran"]);
  });

  it("fails within a time limit, and names what it left", async () => {
    const world = new World();
    const paid = world.paid();
    failing(world, "prepare", Infinity);
    const start = world.time;
    const { watcher, lines } = watch(world, { calls: [paid] });
    await assert.rejects(watcher.run({ once: true }), /1 payable addresses were left undone/);
    assert.ok(world.time - start <= 6 * MINUTE);
    assert.ok(lines.some((line) => line.startsWith("left undone") && line.includes(paid.address)));
  });

  it("is not held back by the failing call of a stranger when calls are given", async () => {
    const world = new World();
    const broken = contractId();
    world.behaviours.set(broken, "breaks the server");
    world.paid({}, broken);
    const mine = world.paid();
    const start = world.time;
    await watch(world, { calls: [mine] }).watcher.run({ once: true });
    assert.ok(world.done(mine) && world.time - start < MINUTE);
    await assert.rejects(watch(world).watcher.run({ once: true }), /left undone/);
  });

  it("fails when the budget did not allow a paid call, not when the call itself cannot run", async () => {
    const world = new World();
    const broken = contractId();
    world.behaviours.set(broken, "fail");
    world.paid({}, broken);
    await watch(world).watcher.run({ once: true });
    await world.sleep(10_000);
    const paid = world.paid();
    const { watcher, lines } = watch(world, { policy: { limits: { total: 1n, refunds: 1n, perTarget: 1n, perAddress: 1n } } });
    await assert.rejects(watcher.run({ once: true }), /left undone/);
    assert.ok(lines.some((line) => line.startsWith("left undone") && line.includes(paid.address) && line.includes("budget")));
  });
});

describe("reliability", () => {
  it("sends nothing more once it is asked to stop", async () => {
    const world = new World();
    world.paid();
    world.paid();
    const { watcher } = watch(world);
    world.meanwhile = () => watcher.stop();
    await watcher.run();
    assert.equal(world.runs.length, 1, "the transaction in progress, and not the next one");
  });

  it("survives a server that fails for hours, then catches up", async () => {
    const world = new World();
    const { watcher, lines } = watch(world);
    await watcher.round();
    const paid = world.paid();
    world.down = true;
    const { sleep } = world;
    const end = world.time + 3 * HOUR;
    world.sleep = async (ms) => {
      await sleep(ms);
      if (world.time > end) world.down = false;
      if (world.done(paid)) watcher.stop();
    };
    await watcher.run();
    assert.deepEqual(world.runsOf(paid), ["ran"]);
    assert.ok(lines.filter((line) => line.startsWith("network trouble")).length < 50, "waits longer and longer");
  });

  it("does not lose a payment when a request fails in the middle of a round", async () => {
    for (const name of ["range", "payments", "holdings", "announced", "prepare", "state"] as const) {
      const world = new World();
      const paid = world.paid();
      const original = world[name].bind(world) as (...args: unknown[]) => Promise<unknown>;
      let failures = 2;
      Object.assign(world, {
        [name]: async (...args: unknown[]) => {
          if (failures-- > 0) throw new TypeError("socket closed");
          return original(...args);
        },
      });
      await work(world, HOUR);
      assert.deepEqual(world.runsOf(paid), ["ran"], name);
    }
  });

  it("gives up with an error in one-round mode when nothing answers", async () => {
    const world = new World();
    world.down = true;
    await assert.rejects(watch(world).watcher.run({ once: true }), { code: "NETWORK" });
  });

  it("goes on past calls made to break the server", async () => {
    const world = new World();
    const hostile = contractId();
    world.behaviours.set(hostile, "breaks the server");
    for (let index = 0; index < 100; index++) world.paid({ amount: 1_000n * UNIT }, hostile);
    const honest = world.paid({ amount: UNIT });
    const start = world.time;
    const { watcher } = watch(world, { since: HOUR });
    while (!world.done(honest)) {
      await watcher.round();
      assert.ok(world.time - start < 10 * MINUTE);
    }
  });

  it("takes a lost race as normal, read from the state", async () => {
    const world = new World();
    const paid = world.paid();
    world.meanwhile = () => world.run(paid.address);
    const { lines, watcher } = await work(world, HOUR);
    assert.deepEqual(world.runsOf(paid), ["failed"], "tried once only");
    assert.ok(lines.some((line) => line.startsWith("someone else triggered")));
    assert.equal(watcher.size, 0);
  });

  it("simulates again after a failure on the chain", async () => {
    const world = new World();
    const trap = contractId();
    world.behaviours.set(trap, "trap");
    const paid = world.paid({}, trap);
    const { watcher, lines } = watch(world);
    const { sleep } = world;
    world.sleep = async (ms) => {
      world.behaviours.delete(trap);
      await sleep(ms);
    };
    await watcher.run({ once: true });
    assert.deepEqual(world.runsOf(paid), ["failed", "ran"]);
    assert.equal(world.requests.prepare, 2);
    assert.ok(lines.some((line) => line.includes("to be simulated again")));
  });

  it("handles transactions that never land, or whose end is unknown", async () => {
    const world = new World();
    world.fates.push("dropped", "unknown");
    const paid = world.paid();
    const { lines, watcher } = await work(world, HOUR);
    assert.deepEqual(world.runsOf(paid), ["ran"], "not twice");
    assert.ok(lines.some((line) => line.startsWith("not taken")) && lines.some((line) => line.startsWith("no news")));
    assert.equal(watcher.spent, 250_000n, "nothing for the first, the most possible for the second");
  });
});

describe("the wait after failures in a row", () => {
  it("starts at five seconds, doubles, and stops at five minutes", () => {
    assert.deepEqual([1, 2, 3, 6, 7, 100].map(waitAfter), [5_000, 10_000, 20_000, 160_000, 300_000, 300_000]);
  });
});
