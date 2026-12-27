/** What the demo plays: real payments, refused by nobody and simulated nowhere. */
import { spawn, type ChildProcess } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Asset, Operation, type Keypair } from "@stellar/stellar-sdk";
import { callToLink, encodeCall, formatAmount, parseAmount, readOutcome, SendrunError, TESTNET, USDC_ISSUER, type Call, type KnownToken, type Outcome, type PreparedCall } from "sendrun";
import { firstUsable, soon, Unusable, type Case, type Log, type Story } from "./report.ts";
import type { Example } from "./showcase.ts";
import { inlet, orbitpay, sample, type Bill, type Desk } from "./targets.ts";
import { Testnet, type Landed } from "./testnet.ts";

const WATCHER = fileURLToPath(new URL("../../watcher/src/main.ts", import.meta.url));
/** Where a payment link opens. */
const PAGE = "https://enzoblain.github.io/Sendrun/";
const { XLM, USDC } = TESTNET.tokens;
const HOUR = 3_600n;
const DAY = 24n * HOUR;

/** Processes to stop if the demo ends before them. */
const children = new Set<ChildProcess>();
/** Stops the watchers that the demo started. */
export const stopChildren = (): void => children.forEach((child) => child.kill());

/** A call that the SDK accepted, for a bill that is still to be paid. */
export interface Sale extends PreparedCall {
  readonly bill: Bill;
  readonly amount: bigint;
  readonly token: KnownToken;
}

/**
 * The cases of the demo, with new accounts.
 *
 * @param save receives each address as an example to keep; also adds a link
 * left open, for someone to pay later
 */
export async function prepareCases(log: Log, save?: (example: Example) => void): Promise<Case[]> {
  const net = new Testnet(log);
  await net.check();
  for (const [name, contract] of [["factory", TESTNET.factory], ["rehearsal", TESTNET.rehearsal]] as const) {
    if (!(await net.codeOf(contract))) throw new Error(`Sendrun's ${name}, ${contract}, is not on testnet: it may have been reset, see docs/testnet.md`);
  }
  const accounts = await net.accounts(9);
  const [merchant, seller, twice, tardy, buyer, client, stranger, passer, operator] = accounts as [Keypair, Keypair, Keypair, Keypair, Keypair, Keypair, Keypair, Keypair, Keypair];
  log("9 throwaway accounts created and funded");
  const kit = new Kit(net);
  const [vault, links, own] = [inlet(net, merchant), orbitpay(net, seller), sample(net)];

  const cases: Case[] = [
    {
      title: "Invoice overpaid, then paid again",
      async play(story) {
        const sale = await kit.sell(story, [vault, own], { token: XLM, amount: "25", refund: twice, wait: DAY });
        const paid = await kit.pay(story, twice, sale, "27", "an ordinary transfer, 2 XLM too much");
        const run = await kit.trigger(story, stranger, sale, "ran");
        check(run.moved(sale.address, twice.publicKey()) === parseAmount("2", 7), "the 2 XLM paid in excess did not come back");
        story.tell("the same transaction sent the 2 XLM in excess back to the payer");
        await kit.expect(story, sale, true);
        const again = await kit.pay(story, twice, sale, "25", "a second payment by mistake");
        const refund = await kit.trigger(story, stranger, sale, "refunded");
        check(refund.moved(sale.address, twice.publicKey()) === parseAmount("25", 7), "the second payment did not come back in full");
        await kit.expect(story, sale, true);
        save?.(exampleOf(story.title, sale, { payment: paid, call: run, "second payment": again, refund }));
      },
    },
    {
      title: "Invoice paid too late",
      async play(story) {
        const sale = await kit.sell(story, [vault, own], { token: XLM, amount: "10", refund: tardy, wait: 20n });
        while ((await net.time()) <= sale.call.until) await sleep(2_000);
        story.tell("nobody paid before the date");
        const paid = await kit.pay(story, tardy, sale, "10", "after the date");
        const refund = await kit.trigger(story, passer, sale, "refunded");
        check(refund.moved(sale.address, tardy.publicKey()) === parseAmount("10", 7), "the late payment did not come back in full");
        await kit.expect(story, sale, false);
        save?.(exampleOf(story.title, sale, { payment: paid, refund }));
      },
    },
    {
      title: "Invoice in USDC, triggered by the watcher",
      async play(story) {
        const usdc = new Asset(USDC.symbol, USDC_ISSUER);
        await net.operate(
          buyer,
          "buying test USDC",
          Operation.changeTrust({ asset: usdc }),
          Operation.pathPaymentStrictReceive({ sendAsset: Asset.native(), sendMax: "500", destination: buyer.publicKey(), destAsset: usdc, destAmount: "3" }),
        );
        const sale = await kit.sell(story, [vault, own], { token: USDC, amount: "3", refund: buyer, wait: DAY });
        const paid = await kit.pay(story, buyer, sale, "3", "an ordinary transfer");
        const run = await kit.watch(story, operator, sale);
        await kit.expect(story, sale, true);
        save?.(exampleOf(story.title, sale, { payment: paid, call: run }));
      },
    },
    {
      title: "Payment link of a second team",
      async play(story) {
        const sale = await kit.sell(story, [links, own], { token: XLM, amount: "25", refund: client, wait: DAY });
        const paid = await kit.pay(story, client, sale, "25", "an ordinary transfer");
        const run = await kit.trigger(story, passer, sale, "ran");
        await kit.expect(story, sale, true);
        save?.(exampleOf(story.title, sale, { payment: paid, call: run }));
      },
    },
  ];
  if (save) {
    cases.push({
      title: "Payment link left open, for you to pay",
      async play(story) {
        // Permanent: with a one-time call, the first visitor to pay would use it up for the others.
        const sale = await kit.sell(story, [orbitpay(net, seller, true), own], { token: XLM, amount: "5", refund: client, wait: 360n * DAY, once: false });
        story.tell(`open it to pay: ${callToLink(PAGE, sale.call)}`);
        save(exampleOf(story.title, sale, {}));
      },
    });
  }
  return cases;
}

/** What every case does, through the SDK and the watcher as anyone would. */
export class Kit {
  readonly #net: Testnet;

  constructor(net: Testnet) {
    this.#net = net;
  }

  /** Writes a bill in the first contract that works, and gets its address. */
  sell(story: Story, desks: readonly Desk[], order: { token: KnownToken; amount: string; refund: Pick<Keypair, "publicKey">; wait: bigint; once?: boolean }): Promise<Sale> {
    const { token, refund, once = true } = order;
    const amount = parseAmount(order.amount, token.decimals);
    const open = async (desk: Desk): Promise<Sale> => {
      const bill = await desk.bill({ token: token.address, amount });
      const before = await soon(() => bill.status());
      if (before.paid) throw new Unusable(`${bill.label} is already paid`);
      const terms = { token: token.address, amount, refund: refund.publicKey(), wait: order.wait, once };
      const prepared = await soon(() => this.#prepare(bill, terms));
      const by = bill.team ? `contract of another team, unmodified: ${bill.team.repository}, ${bill.team.licence}` : "OUR OWN contract, soroban/shop";
      story.tell(`${bill.label} asks for ${order.amount} ${token.symbol}. ${by}`);
      story.tell(`contract ${bill.target}`);
      story.tell(`the SDK accepts the call and gives the address ${prepared.address}`);
      return { ...prepared, bill, amount, token };
    };
    return firstUsable(story, desks.map((desk) => ({ name: desk.name, open: () => open(desk) })));
  }

  async #prepare(bill: Bill, terms: { token: string; amount: bigint; refund: string; wait: bigint; once: boolean }): Promise<PreparedCall> {
    const { token, amount, refund, once } = terms;
    // On a slow server, a date a few seconds away can pass during the checks.
    for (let { wait } = terms; ; wait *= 2n) {
      const until = (await this.#net.time()) + wait;
      const prepared = await this.#net.ask("checking a call", async () => {
        const answer = await this.#net.sendrun.prepareCall({ target: bill.target, func: bill.func, args: bill.args, token, amount, until, refund, once });
        const down = answer.problems.find(({ code }) => code === "NETWORK");
        if (down) throw new SendrunError("NETWORK", down.message);
        return answer;
      });
      if (prepared.verdict === "accepted") return prepared;
      if (wait < HOUR && prepared.problems.some(({ code }) => code === "EXPIRED")) continue;
      throw new Unusable(`the SDK answers "${prepared.verdict}": ${prepared.problems.map(({ message }) => message).join("; ")}`);
    }
  }

  async pay(story: Story, from: Keypair, { address, token }: Sale, amount: string, how: string): Promise<Landed> {
    const payment = { token: token.address, from: from.publicKey(), to: address, amount: parseAmount(amount, token.decimals) };
    const landed = await this.#net.send(from, "paying an address", async () => (await this.#net.sendrun.buildPayment(payment)).transaction);
    story.tell(`paid ${amount} ${token.symbol}: ${how}`, landed.hash);
    return landed;
  }

  /** Triggers the address with a key that has nothing to do with the sale. */
  async trigger(story: Story, stranger: Keypair, { call }: Sale, expected: Outcome): Promise<Landed> {
    const landed = await this.#net.send(stranger, "triggering an address", () => this.#buildRun(call, stranger.publicKey()));
    const outcome = readOutcome(landed.value);
    check(outcome === expected, `the address answered "${outcome}" instead of "${expected}"`);
    story.tell(expected === "ran" ? "a stranger's account triggered the address: the call ran" : "a stranger's account triggered the address: everything went back to the payer", landed.hash);
    return landed;
  }

  async #buildRun(call: Call, source: string) {
    for (let left = 10; ; left--) {
      try {
        return (await this.#net.sendrun.buildRun(call, source)).transaction;
      } catch (error) {
        // A server that is late does not see the payment yet.
        const early = error instanceof SendrunError && (error.code === "NOTHING_RECEIVED" || error.code === "NOT_ENOUGH");
        if (!early || left === 0) throw error;
        await sleep(2_000);
      }
    }
  }

  /** Leaves the address to the watcher of this repository, as a separate process. */
  async watch(story: Story, operator: Keypair, sale: Sale): Promise<Landed> {
    const options = ["--once", "--since", "1m", "--target", sale.bill.target, "--call", encodeCall(sale.call)];
    const child = spawn(process.execPath, [WATCHER, ...options], {
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, SENDRUN_FACTORY_ID: "", WATCHER_SECRET_KEY: operator.secret() },
    });
    children.add(child);
    let output = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk: Buffer) => (output += chunk.toString()));
    const code = await new Promise<number | null>((resolve, reject) => child.once("error", reject).once("close", resolve));
    children.delete(child);
    const hash = output.split("\n").find((line) => line.includes(sale.address) && line.includes("/tx/"))?.match(/\/tx\/([0-9a-f]{64})/)?.[1];
    check(code === 0 && hash !== undefined, `the watcher ended with code ${code}: ${output.trim().split("\n").slice(-3).join(" / ")}`);
    const landed = await this.#net.find(hash!);
    check(readOutcome(landed.value) === "ran", "the transaction of the watcher did not make the call");
    story.tell("the watcher, with its own account and default limits, triggered the address: the call ran", hash);
    return landed;
  }

  /** Asks the paid contract itself, then checks that the address is empty. */
  async expect(story: Story, { bill, call }: Sale, paid: boolean): Promise<void> {
    let status = await bill.status();
    for (let left = 10; status.paid !== paid && left > 0; left--) {
      await sleep(2_000);
      status = await bill.status();
    }
    check(status.paid === paid, `${bill.label} says "${status.text}"`);
    const { balance } = await this.#net.ask("reading an address", () => this.#net.sendrun.readState(call));
    check(balance === 0n, `${formatAmount(balance, 7)} left at the address`);
    story.tell(`${bill.label}, read from its contract: "${status.text}". Nothing is left at the address`);
  }
}

function exampleOf(title: string, sale: Sale, transactions: Record<string, Landed>): Example {
  const { bill, address, encoded, call } = sale;
  return {
    title,
    contract: bill.target,
    team: bill.team ? { name: bill.team.name, repository: bill.team.repository, licence: bill.team.licence } : null,
    bill: bill.label,
    reading: bill.reading,
    address,
    until: new Date(Number(call.until) * 1_000).toISOString(),
    call: encoded,
    link: callToLink(PAGE, call),
    transactions: Object.fromEntries(Object.entries(transactions).map(([what, { hash }]) => [what, hash])),
  };
}

export function check(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
