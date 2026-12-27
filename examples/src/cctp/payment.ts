/**
 * An invoice on Stellar paid from Arc. Everything after the burn starts from
 * the burn alone, so that a new payment and a resumed one do the same thing.
 */
import { Asset, Operation, type Keypair } from "@stellar/stellar-sdk";
import { encodeCall, formatAmount, parseAmount, TESTNET, USDC_ISSUER } from "sendrun";
import type { Hex } from "viem";
import { check, Kit, type Sale } from "../cases.ts";
import type { CctpOptions } from "../options.ts";
import { Unusable, type Case, type Log, type Story } from "../report.ts";
import { inlet, inletInvoice } from "../targets.ts";
import type { Testnet } from "../testnet.ts";
import { Arc, arcAccount, arcUrl } from "./arc.ts";
import { ARC_DOMAIN, ARC_USDC, encodeBurn, FORWARDER, readBurn, STELLAR_DOMAIN, toStellar } from "./burn.ts";
import { checkFee, MINTER, waitForAttestation, type Attested, type Get } from "./circle.ts";

/** SHA-256 of the forwarder's code when it was read. With another code, nothing is burned. */
export const FORWARDER_CODE = "caa4d100b5d102c07db3ff08d4c53f1f89562e8bbbf45e8bab593b1d99c1dec5";
/** Circle's contract on Stellar that checks signatures. */
export const TRANSMITTER = "CBJ6MTCKKZG73PMDZCJMSFRD7DQEMI4FKDH7CGDSV4W6FHCRBCQAVVJY";
/** Long enough to resume after a stop: once the date has passed, the money goes to the refund address. */
const WAIT = 30n * 86_400n;
const { USDC } = TESTNET.tokens;

export const resumeCommand = (hash: Hex): string => `npm run demo:cctp -- --resume ${hash}`;

/** What the payment talks to, replaced in tests. */
export interface World {
  readonly net: Testnet;
  readonly arc: Arc;
  readonly log: Log;
  /** Circle's service. */
  readonly ask?: Get;
}

/** The payment as a case of the demo. Everything that can be refused is checked first. */
export async function prepareCctp(options: CctpOptions, world: World): Promise<Case[]> {
  const { net, arc, log, ask } = world;
  if ("resume" in options) {
    const input = await arc.burnOf(options.resume);
    await net.check();
    const [courier, stranger] = (await net.accounts(2)) as [Keypair, Keypair];
    return [{ title: "Payment from Arc Testnet, resumed after its burn", play: (story) => finish(story, world, { input, hash: options.resume, courier, stranger }) }];
  }
  const payer = arcAccount();
  const units = parseAmount(options.amount, 6);
  await arc.check(payer.address, units);
  await checkFee(ask);
  await net.check();
  await checkStellar(net);
  if (options.refund) await checkRefund(net, options.refund);
  log("Arc, Circle and Stellar agree, and Circle takes no fee");
  const [merchant, courier, stranger, spare] = (await net.accounts(4)) as [Keypair, Keypair, Keypair, Keypair];
  return [
    {
      title: "Invoice on Stellar paid in USDC from Arc Testnet",
      async play(story) {
        const refund = options.refund ?? spare.publicKey();
        if (!options.refund) {
          await net.operate(spare, "opening a USDC trustline", Operation.changeTrust({ asset: new Asset(USDC.symbol, USDC_ISSUER) }));
          story.tell("the refund address is a throwaway Stellar account: a refund would be lost. --refund G... or C... gives your own");
        }
        const kit = new Kit(net);
        const sale = await kit.sell(story, [inlet(net, merchant)], { token: USDC, amount: options.amount, refund: { publicKey: () => refund }, wait: WAIT });
        const input = encodeBurn(sale.call, sale.address);
        const burn = readBurn(input);
        check(burn.address === sale.address && burn.units === units, "the burn read back is not the one asked for");
        const approval = await arc.approve(payer, units);
        if (approval) story.tell(`Arc: Circle's contract may take ${options.amount} USDC, no more\n     ${arcUrl(approval)}`);
        const hash = await arc.burn(payer, input, (signed) => {
          story.tell(`if this stops from here, do not pay again, finish this payment: ${resumeCommand(signed)}`);
        });
        story.tell(`Arc: ${options.amount} USDC burned for the address\n     ${arcUrl(hash)}`);
        await finish(story, world, { input, hash, courier, stranger });
      },
    },
  ];
}

/**
 * From the burn to the paid invoice. The call is in the hook data: neither the
 * payer's key nor anything kept from the first run is needed. Each step is
 * skipped if it was already done, by an earlier run or by anyone.
 */
export async function finish(story: Story, world: World, from: { input: Hex; hash: Hex; courier: Keypair; stranger: Keypair }): Promise<void> {
  const { net, ask, log } = world;
  const burn = readBurn(from.input);
  const { call, address, units } = burn;
  story.tell(`the burn holds the whole call, which gives the address ${address}`);
  const attested = await waitForAttestation(from.hash, burn, { log, ...(ask && { ask }) });
  story.tell("Circle signed the burn, without a fee");
  const before = await mint(story, net, from.courier, attested, address, toStellar(units));

  const step = call.steps[0]!;
  const id = step.args[0]?.kind === "is" ? step.args[0].value : undefined;
  check(id?.type === "scvU64", "the call does not name an invoice");
  const sale: Sale = {
    call,
    address,
    encoded: encodeCall(call),
    state: await net.ask("reading an address", () => net.sendrun.readState(call)),
    bill: inletInvoice(net, step.to, BigInt(id.u64), call.amount),
    amount: call.amount,
    token: USDC,
  };
  const kit = new Kit(net);
  const late = sale.state.status === "expired";
  if (late) story.tell(`the date of the call has passed: it can no longer be made, and the money goes to the refund address, ${call.refund}`);
  if (sale.state.status === "done") story.tell("the address was already triggered");
  // Empty just after the money came, it is the server that is late.
  else if (late && before && sale.state.balance === 0n) story.tell("the money had already gone back");
  else await kit.trigger(story, from.stranger, sale, late ? "refunded" : "ran");
  await kit.expect(story, sale, !late);
}

/**
 * Has the forwarder mint the money and pay the address. Anyone can do it, once.
 *
 * @returns true if it had been done before
 */
async function mint(story: Story, net: Testnet, courier: Keypair, attested: Attested, address: string, amount: bigint): Promise<boolean> {
  const used = async () => (await net.read(TRANSMITTER, "is_nonce_used", { nonce: attested.nonce })) === true;
  if (await used()) {
    story.tell("the money had already reached Stellar");
    return true;
  }
  const { message, attestation } = attested;
  try {
    const landed = await net.invoke(courier, FORWARDER, "mint_and_forward", { message, attestation });
    const received = landed.moved(FORWARDER, address);
    story.tell(`a throwaway account called Circle's forwarder: ${formatAmount(received, 7)} USDC reached the address`, landed.hash);
    check(received === amount, `the address received ${formatAmount(received, 7)} USDC instead of ${formatAmount(amount, 7)}`);
  } catch (error) {
    // Someone else can have done it meanwhile.
    if (!(error instanceof Unusable) || !(await used())) throw error;
    story.tell("someone else brought the money to Stellar meanwhile");
  }
  return false;
}

/** @throws if Circle's contracts on Stellar are not the ones that were read */
async function checkStellar(net: Testnet): Promise<void> {
  const code = await net.codeOf(FORWARDER);
  if (code !== FORWARDER_CODE) throw new Error(`Circle's forwarder, ${FORWARDER}, ${code ? "has another code than the one checked" : "is not on testnet"}: nothing was sent`);
  const paused = await Promise.all([FORWARDER, TRANSMITTER, MINTER].map((contract) => net.read(contract, "paused")));
  check(paused.every((one) => one === false), "a contract of Circle is paused on Stellar: nothing was sent");
  const [minter, transmitter, domain, token] = await Promise.all([
    net.read(FORWARDER, "get_token_messenger_minter"),
    net.read(FORWARDER, "get_message_transmitter"),
    net.read(TRANSMITTER, "get_local_domain"),
    net.read(MINTER, "get_local_token", { remote_domain: ARC_DOMAIN, remote_token: Buffer.from(ARC_USDC.slice(2).padStart(64, "0"), "hex") }),
  ]);
  check(minter === MINTER && transmitter === TRANSMITTER, "Circle's forwarder does not use the contracts known here: nothing was sent");
  check(domain === STELLAR_DOMAIN, `Stellar has the domain ${domain} in Circle's contract, not ${STELLAR_DOMAIN}: nothing was sent`);
  check(token === USDC.address, "Circle's contract does not turn the USDC of Arc into the USDC of Stellar: nothing was sent");
}

/** A refund must be able to arrive: an account needs a USDC trustline. */
async function checkRefund(net: Testnet, refund: string): Promise<void> {
  try {
    await net.read(USDC.address, "balance", { id: refund });
  } catch (error) {
    if (!(error instanceof Unusable)) throw error;
    throw new Error(`${refund} cannot receive a refund in USDC: it needs an account on testnet with a USDC trustline`, { cause: error });
  }
}
