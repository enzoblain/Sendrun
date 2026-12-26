import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { NO_END, SendrunError, type Call } from "sendrun";
import { HOUR, UNIT, watch, work, World } from "./world.ts";

describe("an address that cannot be triggered now", () => {
  it("is left when someone else emptied it, before or during the simulation", async () => {
    // The balance is read a first time when the payment is found.
    for (const [request, reading] of [["holdings", 2], ["prepare", 1]] as const) {
      const world = new World();
      const paid = world.paid();
      const original = world[request].bind(world) as (...args: unknown[]) => Promise<unknown>;
      Object.assign(world, {
        [request]: async (...args: unknown[]) => {
          if (world.requests[request] === reading - 1) world.run(paid.address);
          return original(...args);
        },
      });
      const { watcher, lines } = watch(world);
      await watcher.run({ once: true });
      assert.deepEqual([world.done(paid), world.feesPaid, watcher.size], [true, 0n, 0], request);
      assert.ok(!lines.some((line) => /^(payment too small|cannot run now)/.test(line)), `${request}: ${lines}`);
    }
  });

  it("waits for the rest of a partial payment, without asking again", async () => {
    const world = new World();
    const partial = world.call();
    world.announce(partial);
    world.pay(partial, 10n * UNIT);
    const { lines } = await work(world, 23 * HOUR);
    assert.equal(world.requests.prepare, 1);
    assert.ok(lines.some((line) => line.startsWith("partial payment") && line.includes("10 of 25")));
  });

  it("is tried again after an error of any kind, before the watcher ends", async () => {
    const world = new World();
    const paid = world.paid();
    const { prepare } = world;
    let failures = 1;
    world.prepare = async (call: Call) => {
      if (failures-- > 0) throw new TypeError("socket closed");
      return prepare.call(world, call);
    };
    await watch(world).watcher.run({ once: true });
    assert.deepEqual(world.runsOf(paid), ["ran"]);
  });
});

describe("after a transaction", () => {
  it("does not log a call as made when its outcome is unknown", async () => {
    const world = new World();
    const paid = world.paid();
    const { prepare } = world;
    world.prepare = async (call: Call) => {
      const attempt = await prepare.call(world, call);
      const send = async () => {
        const { hash } = await attempt.send();
        return { status: "done", hash, fee: attempt.fee } as const;
      };
      return { ...attempt, send };
    };
    const { watcher, lines } = watch(world);
    await watcher.run({ once: true });
    assert.deepEqual([world.runsOf(paid), watcher.size], [["ran"], 0]);
    assert.ok(lines.some((line) => line.startsWith(`call made or refunded, the server did not say which: ${paid.address}`)), lines.join("\n"));
  });

  it("a permanent address that holds too little for another call is not simulated again", async () => {
    const world = new World();
    const paid = world.call({ once: false, until: NO_END, amount: 10n * UNIT });
    world.announce(paid);
    world.pay(paid, 15n * UNIT);
    await watch(world).watcher.run({ once: true });
    assert.deepEqual([world.runsOf(paid), world.requests.prepare], [["ran"], 1]);
  });

  it("what is left at a used address is refunded, but not at once", async () => {
    const world = new World();
    const paid = world.paid();
    const { state } = world;
    world.state = async (call: Call) => {
      if (world.runs.length === 1) world.pay(paid, 2n * UNIT);
      return state.call(world, call);
    };
    await work(world, HOUR);
    assert.deepEqual(world.runsOf(paid), ["ran", "refunded"]);
    // The refund that could not be delivered with the call would fail again.
    assert.ok(world.runs[1]!.time - world.runs[0]!.time >= 10_000);
  });
});

describe("limits", () => {
  it("never simulates nor sends for a payment below the minimum", async () => {
    // Its fee is within the largest share: only the minimum refuses it.
    const found = new World();
    const paid = found.paid({ amount: UNIT / 2n });
    await watch(found).watcher.run({ once: true });
    assert.deepEqual([found.requests.prepare, found.runsOf(paid)], [0, []]);
    assert.equal(found.requests.holdings, 1, "it is not even kept in memory");

    const given = new World();
    const it = given.paid({ amount: UNIT / 2n });
    await watch(given, { calls: [it] }).watcher.run({ once: true });
    assert.deepEqual([given.requests.prepare, given.runsOf(it)], [0, []]);
  });

  it("accepts exactly the least payment, the largest share and the highest fee", async () => {
    const world = new World();
    const [least, highest] = [world.paid({ amount: UNIT }), world.paid({ amount: 1_000n * UNIT })];
    world.feeOf = ({ amount }) => (amount === UNIT ? UNIT / 10n : 2_000_000n);
    await watch(world).watcher.run({ once: true });
    assert.deepEqual([world.runsOf(least), world.runsOf(highest)], [["ran"], ["ran"]]);
  });

  it("goes on when a transaction leaves too little budget for the next one", async () => {
    const world = new World();
    world.paid();
    world.paid();
    const limits = { total: 400_000n, refunds: 400_000n, perTarget: 400_000n, perAddress: 400_000n };
    const { watcher } = watch(world, { policy: { limits } });
    while (await watcher.round());
    assert.equal(world.runs.length, 1);
  });
});

describe("a server that stops answering in the middle of a round", () => {
  /** Works until nothing is left to do now, or until an error of the network. */
  const rounds = async (world: World) => {
    const { watcher } = watch(world);
    while (await watcher.round());
  };
  const down = () => new SendrunError("NETWORK", "the server is down");

  it("ends the simulations of the round", async () => {
    const world = new World();
    for (let index = 0; index < 12; index++) world.paid();
    world.prepare = async () => {
      world.requests.prepare++;
      world.range = () => Promise.reject(down());
      throw down();
    };
    await assert.rejects(rounds(world), { code: "NETWORK" });
    assert.equal(world.requests.prepare, 6, "one group, not the twelve");
  });

  it("ends the transactions of the round", async () => {
    const world = new World();
    for (let index = 0; index < 12; index++) world.paid();
    world.meanwhile = () => (world.down = true);
    await assert.rejects(rounds(world), { code: "NETWORK" });
    assert.deepEqual([world.runs.length, world.requests.prepare], [1, 12 + 3]);
  });
});
