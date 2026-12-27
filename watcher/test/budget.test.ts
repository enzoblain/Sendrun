import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { NO_END } from "sendrun";
import { Budget } from "../src/budget.ts";
import { contractId, DAY, HOUR, keep, MINUTE, runFor, UNIT, watch, work, World } from "./world.ts";

const XLM_LIKE = contractId();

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

  it("looks again at once at an address paid enough for its fee, and not for one stroop", async () => {
    const world = new World();
    world.feeOf = () => 1_500_000n;
    const args = [{ kind: "all" }] as const;
    const steps = [{ to: world.shop, func: "deposit", args, auth: [] }];
    const open = world.paid({ once: false, until: NO_END, amount: UNIT, steps });
    const fixed = world.paid({ once: false, until: NO_END, amount: UNIT });
    const { watcher } = watch(world);
    // Long enough for the next try to be an hour away.
    await keep(world, watcher, 3 * HOUR);
    const { prepare } = world.requests;
    for (let payment = 0; payment < 20; payment++) {
      world.pay(open, 1n);
      await keep(world, watcher, 10_000);
    }
    assert.ok(world.requests.prepare <= prepare + 2, "one stroop forces no simulation");
    // More money changes nothing for a call that only moves its amount.
    world.pay(fixed, 100n * UNIT);
    await keep(world, watcher, 10_000);
    assert.ok(world.requests.prepare <= prepare + 2);
    assert.deepEqual([world.runsOf(open), world.runsOf(fixed)], [[], []]);

    world.pay(open, UNIT);
    await keep(world, watcher, MINUTE);
    assert.deepEqual(world.runsOf(open), ["ran"]);
  });

  it("is not made to simulate by a target whose fee stays just above what is allowed", async () => {
    const world = new World();
    const steps = [{ to: world.shop, func: "deposit", args: [{ kind: "all" }] as const, auth: [] }];
    const trap = world.paid({ once: false, until: NO_END, amount: UNIT, steps });
    world.feeOf = () => world.balance(trap) / 10n + 1n;
    const { watcher } = watch(world);
    await keep(world, watcher, 3 * HOUR);
    const { prepare } = world.requests;
    for (let payment = 0; payment < 20; payment++) {
      world.pay(trap, 1_000n);
      await keep(world, watcher, 10_000);
    }
    assert.ok(world.requests.prepare <= prepare + 1);
  });

  it("counts what a transaction really cost, not the most it could", async () => {
    const world = new World();
    world.paid();
    const { watcher } = watch(world);
    await watcher.run({ once: true });
    assert.deepEqual([world.feesPaid, watcher.spent], [200_000n, 200_000n]);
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

  it("can be spent to the last stroop, then again as soon as enough fees are a day old", () => {
    const now = Date.now();
    const budget = new Budget({ total: 10n, refunds: 10n, perTarget: 10n, perAddress: 10n }, () => now);
    const expense = { address: "A", target: "T", outcome: "ran" } as const;
    budget.restore([{ time: now - 2 * HOUR, fee: 4n }, { time: now - HOUR, fee: 2n }]);
    assert.equal(budget.blocked({ ...expense, fee: 4n }), undefined);
    assert.deepEqual(budget.blocked({ ...expense, fee: 5n }), { limit: "total", until: now - 2 * HOUR + DAY });
    assert.deepEqual(budget.blocked({ ...expense, fee: 9n }), { limit: "total", until: now - HOUR + DAY });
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
