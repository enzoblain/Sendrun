import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { encodeCall } from "sendrun";
import { contractId, DAY, HOUR, keep, MINUTE, runFor, UNIT, watch, work, World } from "./world.ts";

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

  it("leaves other contracts alone, and does not read their balance twice", async () => {
    const world = new World();
    const other = contractId();
    const { watcher } = watch(world);
    for (let payment = 0; payment < 2; payment++) {
      world.payForeign(other);
      await watcher.run({ once: true });
      await world.sleep(10_000);
    }
    assert.deepEqual([watcher.size, world.requests.announced, world.requests.holdings], [0, 0, 1]);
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

describe("a full memory", () => {
  it("is said by a single round, which left payments unread", async () => {
    const world = new World();
    for (let index = 0; index < 250; index++) world.paid();
    // Only the total budget is spent: the addresses keep their place.
    const limits = { total: 1n, refunds: UNIT, perTarget: UNIT, perAddress: UNIT };
    const { watcher, lines } = watch(world, { policy: { capacity: 100, limits } });
    await assert.rejects(watcher.run({ once: true }), /and some payments unread/);
    assert.ok(lines.some((line) => line.startsWith("some payments were not read")));
  });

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
