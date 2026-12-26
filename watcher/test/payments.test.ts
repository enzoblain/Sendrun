import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { NO_END } from "sendrun";
import { contractId, DAY, HOUR, MINUTE, runFor, UNIT, USDC, watch, work, World } from "./world.ts";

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

describe("another token than the one of the call", () => {
  it("is not taken for the payment of the call", async () => {
    const world = new World();
    const paid = world.paid();
    const { payments, holdings } = world;
    // The address received USDC, and holds as much of it as of XLM.
    world.holdings = async (asked) => holdings.call(world, asked.map((payment) => ({ ...payment, token: paid.call.token })));
    world.payments = async (from, to) => {
      const page = await payments.call(world, from, to);
      return { ...page, payments: page.payments.map((payment) => ({ ...payment, token: USDC })) };
    };
    const { watcher } = watch(world);
    await watcher.run({ once: true });
    assert.deepEqual([world.requests.announced, world.requests.prepare, world.runsOf(paid), watcher.size], [1, 0, [], 0]);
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
