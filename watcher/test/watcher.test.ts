import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { encodeCall, SendrunError } from "sendrun";
import { Budget } from "../src/budget.ts";
import { contractId, DAY, HOUR, runFor, UNIT, USDC, watch, World } from "./world.ts";

const MINUTE = 60_000;
const XLM_LIKE = contractId();
const NO_END = 2n ** 64n - 1n;
/** A watcher that was stopped cannot start again: this one is new each time. */
const work = async (world: World, ms: number, options?: Parameters<typeof watch>[1]) => {
  const { watcher, lines } = watch(world, options);
  await runFor(world, watcher, ms);
  return { watcher, lines };
};

/** The same without stopping it at the end. */
const keep = async (world: World, watcher: ReturnType<typeof watch>["watcher"], ms: number) => {
  for (const end = world.time + ms; world.time < end; ) if (!(await watcher.round())) await world.sleep(5_000);
};

describe("triggering", () => {
  it("makes paid calls in XLM and USDC, and logs the transactions", async () => {
    const world = new World();
    const [xlm, usdc] = [world.paid(), world.paid({ token: USDC, amount: UNIT })];
    const { watcher, lines } = watch(world);
    await watcher.run({ once: true });
    assert.deepEqual([world.runsOf(xlm), world.runsOf(usdc)], [["ran"], ["ran"]]);
    assert.ok(lines.some((line) => line.includes(xlm.address) && /call made.*stellar\.expert\/explorer\/testnet\/tx\/tx\d/.test(line)));
    assert.equal(watcher.size, 0);
  });

  it("follows payments made after it started, and announcements made after the payment", async () => {
    const world = new World();
    const { watcher } = watch(world);
    await watcher.round();
    const [normal, late] = [world.call(), world.call()];
    world.announce(normal);
    world.sleep = async (ms) => {
      world.time += ms;
      if (world.balance(normal) === 0n && !world.done(normal)) world.pay(normal), world.pay(late);
      if (world.time > Date.UTC(2027, 0, 1) + 2 * MINUTE && world.runsOf(normal).length > 0) world.announce(late);
      if (world.done(late) || world.time > Date.UTC(2027, 0, 1) + 10 * MINUTE) watcher.stop();
    };
    await watcher.run();
    assert.ok(world.done(normal) && world.done(late));
  });

  it("completes a partial payment, or refunds it after the date", async () => {
    const world = new World();
    const [completed, abandoned] = [world.call(), world.call()];
    for (const it of [completed, abandoned]) world.announce(it), world.pay(it, 10n * UNIT);
    const { watcher } = watch(world);
    await watcher.run({ once: true });
    assert.equal(world.runs.length, 0);
    world.pay(completed, 15n * UNIT);
    await world.sleep(10_000);
    await watcher.run({ once: true });
    assert.deepEqual(world.runsOf(completed), ["ran"]);
    await runFor(world, watcher, 25 * HOUR);
    assert.deepEqual(world.runsOf(abandoned), ["refunded"]);
  });

  it("refunds after the date a call that kept failing, then late and repeated payments", async () => {
    const world = new World();
    const cancelled = contractId();
    world.behaviours.set(cancelled, "fail");
    const paid = world.paid({}, cancelled);
    const { watcher, lines } = watch(world);
    await runFor(world, watcher, 23 * HOUR);
    assert.equal(world.runs.length, 0);
    assert.ok(world.requests.prepare < 40, `${world.requests.prepare} simulations in a day`);
    assert.ok(lines.every((line) => !/[\n\u001b]/.test(line)), "a target cannot write in the terminal");

    const next = watch(world);
    await runFor(world, next.watcher, 2 * HOUR);
    assert.deepEqual(world.runsOf(paid), ["refunded"]);
    assert.ok(world.runs[0]!.time < Number(paid.call.until) * 1_000 + MINUTE, "as soon as the date has passed");
    for (let again = 0; again < 2; again++) {
      world.pay(paid);
      await work(world, HOUR);
    }
    assert.deepEqual(world.runsOf(paid), ["refunded", "refunded", "refunded"]);
  });

  it("refunds a second payment, even when only the relay still knows the call", async () => {
    const world = new World();
    const paid = world.paid();
    await work(world, HOUR);
    world.time += 8 * DAY;
    world.pay(paid);
    await work(world, HOUR);
    assert.deepEqual(world.runsOf(paid), ["ran", "refunded"]);
  });

  it("runs a permanent address as long as it holds enough", async () => {
    const world = new World();
    const paid = world.call({ once: false, until: NO_END, amount: 10n * UNIT });
    world.announce(paid);
    world.pay(paid, 35n * UNIT);
    const { watcher } = watch(world);
    await watcher.run({ once: true });
    assert.deepEqual(world.runsOf(paid), ["ran", "ran", "ran"]);
    assert.equal(watcher.size, 0, "nothing to wait for without a date");
    world.pay(paid, 5n * UNIT);
    await world.sleep(10_000);
    await watcher.run({ once: true });
    assert.equal(world.runsOf(paid).length, 4);
  });

  it("only triggers the chosen targets, every step included", async () => {
    const world = new World();
    const [mine, other] = [world.paid(), world.paid({}, contractId())];
    const [step] = mine.call.steps;
    const mixed = world.paid({ steps: [step!, other.call.steps[0]!] });
    await watch(world, { policy: { targets: new Set([world.shop]) } }).watcher.run({ once: true });
    assert.deepEqual([world.runsOf(mine), world.runsOf(other), world.runsOf(mixed)], [["ran"], [], []]);
  });
});

describe("restarting without a database", () => {
  it("finds again what was paid, stopped anywhere", async () => {
    const world = new World();
    const all = Array.from({ length: 12 }, () => world.paid());
    for (let restart = 0; all.some((it) => !world.done(it)); restart++) {
      assert.ok(restart < 60, "every restart must make progress");
      const { watcher } = watch(world);
      for (let round = 0; round < 1 + (restart % 3); round++) await watcher.round();
    }
    assert.ok(all.every((it) => world.runsOf(it).length === 1), "never twice");
  });

  it("triggers a payment made while it was stopped", async () => {
    const world = new World();
    const it = world.call();
    world.announce(it);
    await work(world, HOUR);
    world.pay(it);
    world.time += 5 * HOUR;
    await work(world, HOUR);
    assert.deepEqual(world.runsOf(it), ["ran"]);
  });

  it("does not get a new budget", async () => {
    const world = new World();
    const limits = { total: UNIT / 10n, refunds: UNIT, perTarget: UNIT, perAddress: UNIT };
    for (let index = 0; index < 20; index++) world.paid();
    for (let restart = 0; restart < 5; restart++) {
      const { lines } = await work(world, HOUR, { policy: { limits } });
      assert.equal(lines.filter((line) => line.startsWith("the budget is spent")).length, 1);
    }
    assert.ok(world.feesPaid > 0n && world.feesPaid <= limits.total);
  });

  it("spends nothing before it knows what it already spent", async () => {
    const world = new World();
    world.paid();
    world.fees = async () => {
      throw new Error("unavailable");
    };
    await work(world, HOUR);
    assert.equal(world.runs.length, 0);
  });
});

describe("events older than what the server keeps", () => {
  it("still triggers a call given by the operator, announced and paid too long ago", async () => {
    const world = new World();
    const paid = world.paid({ until: world.seconds + 86_400n * 30n });
    world.time += 10 * DAY;
    await work(world, HOUR);
    assert.deepEqual(world.runsOf(paid), [], "nothing on the chain leads to it any more");
    const { watcher } = watch(world, { calls: [paid] });
    await watcher.run({ once: true });
    assert.deepEqual(world.runsOf(paid), ["ran"]);
  });

  it("finds a recent payment whose announcement has expired, with the call given", async () => {
    const world = new World();
    const it = world.call({ until: world.seconds + 86_400n * 30n });
    world.announce(it);
    world.time += 10 * DAY;
    world.pay(it);
    const { watcher, lines } = watch(world);
    await watcher.run({ once: true });
    assert.deepEqual(world.runsOf(it), []);
    assert.ok(lines.some((line) => line.includes("1 without an announced call") && line.includes("--call")), "says what is missing");
    await watch(world, { calls: [it] }).watcher.run({ once: true });
    assert.deepEqual(world.runsOf(it), ["ran"]);
  });

  it("refunds through the balance alone, after the date", async () => {
    const world = new World();
    const paid = world.paid();
    world.time += 10 * DAY;
    await watch(world, { calls: [paid] }).watcher.run({ once: true });
    assert.deepEqual(world.runsOf(paid), ["refunded"]);
  });

  it("keeps a given call after its run, for later payments", async () => {
    const world = new World();
    const it = world.call();
    const { watcher } = watch(world, { calls: [it] });
    await watcher.run({ once: true });
    world.pay(it);
    await world.sleep(10_000);
    await watcher.run({ once: true });
    world.pay(it);
    await world.sleep(10_000);
    await watcher.run({ once: true });
    assert.deepEqual(world.runsOf(it), ["ran", "refunded"]);
  });

  it("goes on when it was cut off for longer than the server remembers", async () => {
    const world = new World();
    const { watcher, lines } = watch(world);
    await watcher.round();
    world.time += 9 * DAY;
    const it = world.paid();
    await watcher.run({ once: true });
    assert.deepEqual(world.runsOf(it), ["ran"]);
    assert.ok(lines.some((line) => line.includes("forgotten by the server")));
  });
});

describe("floods", () => {
  it("never reads fake announcements, and spends nothing for them", async () => {
    const world = new World();
    const honest = [];
    for (let index = 0; index < 6_000; index++) {
      world.announce(world.call());
      if (index % 1_000 === 500) honest.push(world.paid());
    }
    const { watcher } = watch(world, { since: HOUR });
    const start = world.time;
    await watcher.run({ once: true });
    assert.ok(honest.every((it) => world.done(it)));
    assert.equal(world.runs.length, honest.length);
    assert.ok(world.time - start < 2 * MINUTE);
    assert.ok(world.requests.announced <= 5, `${world.requests.announced} requests`);
    assert.ok(world.requests.holdings <= 5);
  });

  it("handles honest payments among thousands of paid fakes, restarted in the middle", async () => {
    const world = new World();
    const broken = contractId();
    world.behaviours.set(broken, "fail");
    const honest: ReturnType<World["paid"]>[] = [];
    for (let index = 0; index < 4_000; index++) {
      // Better paid than the honest ones, and failing; or never announced; or
      // sent to ordinary contracts; or dust.
      if (index % 4 === 0) world.paid({ amount: 100n * UNIT }, broken);
      else if (index % 4 === 1) world.pay(world.call({ amount: 100n * UNIT }));
      else if (index % 4 === 2) world.payForeign();
      else world.pay(world.call(), 1n);
      if (index % 500 === 250) honest.push(world.paid({ amount: 2n * UNIT }));
    }
    const policy = { capacity: 200 };
    const first = watch(world, { policy, since: HOUR });
    for (let round = 0; round < 10; round++) {
      await first.watcher.round();
      assert.ok(first.watcher.size <= 200, "memory is bounded");
    }
    const { requests } = world;
    const before = Object.values(requests).reduce((sum, count) => sum + count, 0);
    const second = watch(world, { policy, since: HOUR });
    let rounds = 0;
    for (; honest.some((it) => !world.done(it)); rounds++) {
      assert.ok(rounds < 600, `${honest.filter((it) => !world.done(it)).length} honest addresses still waiting`);
      if (!(await second.watcher.round())) await world.sleep(5_000);
      assert.ok(second.watcher.size <= 200, "memory is bounded");
    }
    const after = Object.values(requests).reduce((sum, count) => sum + count, 0);
    assert.ok((after - before) / rounds < 45, "requests of a round are bounded");
    assert.equal(world.runs.length, honest.length, "no fee for the fakes");
    assert.ok(second.lines.length < 40 * rounds);
  });

  it("does not let failing addresses delay a new payment", async () => {
    const world = new World();
    const broken = contractId();
    world.behaviours.set(broken, "fail");
    for (let index = 0; index < 1_000; index++) world.paid({ amount: 1_000n * UNIT }, broken);
    const { watcher } = watch(world, { since: HOUR });
    for (let round = 0; round < 100; round++) if (!(await watcher.round())) await world.sleep(5_000);
    const honest = world.paid({ amount: UNIT });
    await world.sleep(5_000);
    let rounds = 0;
    for (; !world.done(honest); rounds++) {
      assert.ok(rounds < 5, "handled at once");
      await watcher.round();
    }
  });

  it("does not let thousands of unannounced payments delay an announced one", async () => {
    const world = new World();
    const { watcher } = watch(world, { policy: { capacity: 500 } });
    await watcher.round();
    for (let index = 0; index < 5_000; index++) world.pay(world.call());
    await world.sleep(5_000);
    await watcher.round();
    await world.sleep(5_000);
    const honest = world.paid();
    let rounds = 0;
    for (; !world.done(honest); rounds++) {
      assert.ok(rounds < 50, "handled as fast as the newest ledgers are searched");
      if (!(await watcher.round())) await world.sleep(5_000);
    }
  });

  it("reads again the addresses set aside, once there is room", async () => {
    const world = new World();
    const broken = contractId();
    world.behaviours.set(broken, "fail");
    const all = Array.from({ length: 300 }, () => world.paid({ until: world.seconds + 7_200n }, broken));
    const { watcher, lines } = watch(world, { policy: { capacity: 100, limits: { total: 100n * UNIT, refunds: 100n * UNIT, perTarget: 100n * UNIT, perAddress: UNIT } } });
    await runFor(world, watcher, 12 * HOUR);
    assert.ok(lines.some((line) => line.includes("set aside")));
    assert.ok(all.every((it) => world.balance(it) === 0n), "all refunded in the end");
  });
});

describe("fees", () => {
  it("refuses a fee out of proportion with the money moved", async () => {
    const world = new World();
    world.feeOf = () => 1_500_000n;
    const [small, large] = [world.paid({ amount: UNIT }), world.paid({ amount: 20n * UNIT })];
    const dust = world.call();
    world.announce(dust);
    world.pay(dust, 1n);
    const { lines } = await work(world, HOUR);
    assert.deepEqual([world.runsOf(small), world.runsOf(large), world.runsOf(dust)], [[], ["ran"], []]);
    assert.ok(lines.some((line) => line.startsWith("fee too high") && line.includes(small.address)));
    world.feeOf = () => 2_500_000n;
    const costly = world.paid({ amount: 1_000n * UNIT });
    await work(world, HOUR);
    assert.deepEqual(world.runsOf(costly), [], "over the limit of one transaction");
  });

  it("is not drained by a permanent address that spends one stroop at a time", async () => {
    const world = new World();
    const trap = world.call({ once: false, until: NO_END, amount: 1n });
    world.announce(trap);
    world.pay(trap, 1_000n * UNIT);
    await work(world, 6 * HOUR);
    assert.equal(world.feesPaid, 0n);
  });

  it("recognizes everything received inside a list", async () => {
    const world = new World();
    const [step] = world.call().call.steps;
    const args = [{ kind: "list", items: [{ kind: "all" }] }] as const;
    const paid = world.call({ once: false, until: NO_END, amount: 1n, steps: [{ ...step!, args }] });
    world.announce(paid);
    world.pay(paid, 100n * UNIT);
    await watch(world).watcher.run({ once: true }).catch(() => {});
    assert.ok(world.runsOf(paid).includes("ran"));
  });

  it("counts a past failure, whose outcome is unknown, as a refund and as a run", () => {
    const now = Date.now();
    const limits = { total: 100n, refunds: 10n, perTarget: 10n, perAddress: 100n };
    const budget = new Budget(limits, () => now);
    budget.restore([{ time: now, fee: 10n, run: { address: "A", target: "T" } }]);
    assert.equal(budget.blocked({ fee: 1n, address: "B", target: "T", outcome: "ran" })?.limit, "target");
    assert.equal(budget.blocked({ fee: 1n, address: "B", target: "T", outcome: "refunded" })?.limit, "target");
    assert.equal(budget.blocked({ fee: 1n, address: "B", target: "U", outcome: "refunded" })?.limit, "refunds");
    assert.equal(budget.blocked({ fee: 1n, address: "B", target: "U", outcome: "ran" }), undefined);
  });

  it("stops at the budget of an address whose calls pass the simulation and fail", async () => {
    const world = new World();
    const trap = contractId();
    world.behaviours.set(trap, "trap");
    const paid = world.paid({ amount: 1_000n * UNIT, until: world.seconds + 86_400n * 20n }, trap);
    const { lines } = await work(world, 23 * HOUR);
    assert.ok(world.feesPaid <= UNIT / 2n);
    assert.ok(lines.some((line) => line.startsWith("the budget of address")));
    world.behaviours.delete(trap);
    await work(world, 30 * HOUR);
    assert.equal(world.runsOf(paid).at(-1), "ran", "tried again the next day");
  });

  it("keeps the budget of a shop out of reach of refunds and of mixed calls", async () => {
    const world = new World();
    const limits = { total: 10n * UNIT, refunds: UNIT / 5n, perTarget: UNIT / 5n, perAddress: UNIT };
    const [step] = world.call().call.steps;
    for (let index = 0; index < 30; index++) {
      world.paid({ until: world.seconds - 1n });
      world.paid({ steps: [step!, { ...step!, to: XLM_LIKE }] });
    }
    await work(world, HOUR, { policy: { limits } });
    assert.ok(world.feesPaid <= 2n * (UNIT / 5n));
    const honest = world.paid({ amount: UNIT });
    const { lines } = await work(world, HOUR, { policy: { limits } });
    assert.deepEqual(world.runsOf(honest), ["ran"]);
    assert.ok(lines.some((line) => line.startsWith("the budget")));
  });

  it("says that the budget is spent, keeps watching, and spends again a day later", async () => {
    const world = new World();
    const limits = { total: UNIT / 20n, refunds: UNIT, perTarget: UNIT, perAddress: UNIT };
    const all = Array.from({ length: 4 }, () => world.paid({ until: world.seconds + 86_400n * 6n }));
    const { watcher, lines } = watch(world, { policy: { limits } });
    await runFor(world, watcher, 20 * HOUR);
    const early = all.filter((it) => world.done(it)).length;
    assert.ok(early >= 1 && early < 4);
    assert.equal(lines.filter((line) => line.startsWith("the budget is spent for now: still watching")).length, 1);
    await work(world, 3 * DAY, { policy: { limits } });
    assert.ok(all.every((it) => world.done(it)));
  });
});

describe("a full memory", () => {
  it("lets payments wait on the chain without hammering the server, then handles them all", async () => {
    const world = new World();
    const limits = { total: UNIT / 20n, refunds: UNIT, perTarget: 10n * UNIT, perAddress: UNIT };
    const all = Array.from({ length: 250 }, () => world.paid({ until: world.seconds + 86_400n * 6n }));
    const policy = { capacity: 100, limits };
    const { watcher } = watch(world, { policy });
    await runFor(world, watcher, 6 * HOUR);
    assert.ok(world.requests.range < (6 * HOUR) / 5_000 + 20, `${world.requests.range} rounds`);
    assert.ok(watcher.size <= 100);
    await work(world, 3 * HOUR, { policy: { ...policy, limits: { ...limits, total: 100n * UNIT } } });
    assert.ok(all.every((it) => world.done(it)));
  });
});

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

describe("addresses that leave memory", () => {
  const policy = { capacity: 100 };

  it("keeps a partial payment in front of unannounced ones, and refunds it after its date", async () => {
    const world = new World();
    const honest = world.call();
    world.announce(honest);
    world.pay(honest, 10n * UNIT);
    const { watcher } = watch(world, { policy });
    await watcher.run({ once: true });
    // These are never emptied, so memory is full forever.
    for (let index = 0; index < 200; index++) world.pay(world.call({ amount: 11n * UNIT }));
    await runFor(world, watcher, 25 * HOUR);
    assert.deepEqual(world.runsOf(honest), ["refunded"]);
    assert.ok(world.runs[0]!.time < Number(honest.call.until) * 1_000 + MINUTE);
    assert.ok(watcher.size <= 100);
  });

  it("finds an old announcement through a flood of unannounced payments", async () => {
    const world = new World();
    const honest = world.call({ amount: 2n * UNIT, until: world.seconds + 86_400n * 6n });
    world.announce(honest);
    world.time += 3 * DAY;
    for (let index = 0; index < 200; index++) world.pay(world.call());
    world.pay(honest);
    for (let index = 0; index < 200; index++) world.pay(world.call());
    await work(world, HOUR, { policy });
    assert.ok(world.done(honest));
  });

  it("reads silent addresses again: one announced much later is still triggered", async () => {
    const world = new World();
    const late = world.call({ until: world.seconds + 86_400n * 3n });
    world.pay(late);
    const { watcher } = watch(world);
    await runFor(world, watcher, 2 * HOUR);
    assert.equal(watcher.size, 0, "it does not stay in memory");
    world.announce(late);
    const next = watch(world, { since: DAY });
    world.time += HOUR;
    await runFor(world, next.watcher, 7 * HOUR);
    assert.ok(world.done(late));
  });

  it("brings back an address set aside for announced ones that never leave", async () => {
    const world = new World();
    const broken = contractId();
    world.behaviours.set(broken, "fail");
    const honest = world.call();
    world.announce(honest);
    world.pay(honest, 10n * UNIT);
    const { watcher, lines } = watch(world, { policy });
    await watcher.run({ once: true });
    for (let index = 0; index < 200; index++) world.paid({ amount: 100n * UNIT, until: world.seconds + 86_400n * 300n }, broken);
    await runFor(world, watcher, 32 * HOUR);
    assert.ok(lines.some((line) => line.startsWith("set aside") && line.includes(honest.address)));
    assert.deepEqual(world.runsOf(honest), ["refunded"]);
  });

  it("prefers to drop what can be read again, and gives the call of what cannot", async () => {
    const world = new World();
    const broken = contractId();
    world.behaviours.set(broken, "fail");
    const long = { until: world.seconds + 86_400n * 300n };
    const old = Array.from({ length: 100 }, () => world.paid({ ...long, amount: 2n * UNIT }, broken));
    const { watcher, lines } = watch(world, { policy });
    await keep(world, watcher, 8 * DAY);
    assert.equal(watcher.size, 100);
    world.paid({ ...long, amount: 100n * UNIT }, broken);
    await keep(world, watcher, HOUR);
    const gone = lines.filter((line) => line.startsWith("no room left"));
    assert.equal(gone.length, 1);
    const { address, call } = old.find((it) => gone[0]!.includes(it.address))!;
    assert.ok(gone[0]!.endsWith(encodeCall(call)), address);
    for (let index = 0; index < 5; index++) world.paid({ ...long, amount: 3n * UNIT }, broken);
    await keep(world, watcher, HOUR);
    assert.equal(lines.filter((line) => line.startsWith("no room left")).length, 1 + 4, "the recent ones leave first when they can");
  });
});

describe("clocks", () => {
  it("does not give a new budget to a clock that is ahead", async () => {
    const world = new World();
    const limits = { total: UNIT / 10n, refunds: UNIT, perTarget: UNIT, perAddress: UNIT };
    for (let index = 0; index < 20; index++) world.paid({ until: world.seconds + 86_400n * 6n });
    const { watcher } = watch(world, { policy: { limits } });
    await runFor(world, watcher, HOUR);
    world.ahead = 25 * HOUR;
    await runFor(world, watch(world, { policy: { limits } }).watcher, HOUR);
    assert.ok(world.feesPaid > 0n && world.feesPaid <= limits.total);
  });

  it("does not get a new budget when the clock jumps while running", async () => {
    const world = new World();
    const limits = { total: UNIT / 10n, refunds: UNIT, perTarget: UNIT, perAddress: UNIT };
    for (let index = 0; index < 20; index++) world.paid({ until: world.seconds + 86_400n * 6n });
    const { sleep } = world;
    world.sleep = async (ms) => {
      world.ahead = 25 * HOUR;
      await sleep(ms);
    };
    await work(world, 2 * HOUR, { policy: { limits } });
    assert.ok(world.feesPaid > 0n && world.feesPaid <= limits.total);
  });

  it("refunds at the date even when the budget of the run was spent", async () => {
    const world = new World();
    const trap = contractId();
    world.behaviours.set(trap, "trap");
    const paid = world.paid({ until: world.seconds + 7_200n }, trap);
    const limits = { total: 10n * UNIT, refunds: UNIT, perTarget: UNIT / 20n, perAddress: UNIT };
    await work(world, 3 * HOUR, { policy: { limits } });
    assert.equal(world.runsOf(paid).at(-1), "refunded");
  });

  it("does not hammer the server when the date has passed and the ledger does not know", async () => {
    const world = new World();
    const partial = world.call({ until: world.seconds + 60n });
    world.announce(partial);
    world.pay(partial, 10n * UNIT);
    // The ledger gives a time after the date, but simulates before it.
    const { range } = world;
    world.range = async () => ({ ...(await range.call(world)), time: world.now() + HOUR });
    world.halted = true;
    const { watcher } = watch(world, { since: HOUR });
    let busy = 0;
    for (let round = 0; round < 300; round++) {
      if (await watcher.round()) busy++;
      else await world.sleep(5_000);
    }
    assert.ok(busy < 20, `${busy} rounds without a pause`);
  });
});

describe("reliability", () => {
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

