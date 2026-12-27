/**
 * The contracts that get paid in the demo: two of other teams, as these teams
 * deployed them, and our own sample for the day one of them is gone. None of
 * them knows Sendrun. Credits and licences: docs/demo.md.
 */
import { Address, encodeMuxedContractAddress, type Keypair } from "@stellar/stellar-sdk";
import { PAYER } from "sendrun";
import { soon, Unusable } from "./report.ts";
import type { Testnet } from "./testnet.ts";

/** Another team's contract that the demo pays. */
export interface Team {
  readonly name: string;
  readonly repository: string;
  readonly licence: string;
  /** The contract that the team deployed on testnet. */
  readonly contract: string;
  /** SHA-256 of its code when it was checked. Another code is not used. */
  readonly code: string;
}

/** Invoices in a merchant's vault. */
export const INLET = {
  name: "Inlet",
  repository: "https://github.com/nurettebayosa/inlet",
  licence: "Apache-2.0",
  contract: "CDOH2XG6FKI5WXO7Q37CWNTLZQBKLA2BALTLNK2AG7C4SP4U7JTZEOXL",
  code: "fe92fda5427c76bc7bf48c5ca5f589e16f6dad32c3aeea8fa56bf13d195b9a49",
  /** Code of the vaults that this factory deploys, one per merchant. */
  vaultCode: "a84525e57ae9139923e5c4ae68d7b47f16dbc383499f4ff31d8165833a9ddc5c",
} as const satisfies Team & { vaultCode: string };

/** Payment links in a contract shared by all merchants. */
export const ORBITPAY = {
  name: "OrbitPay",
  repository: "https://github.com/GPOLNFT/orbitpay",
  licence: "MIT",
  contract: "CC6QNCFMTSBRP7MANJ6YBEHHHWWYKBMBCI5BYRPDC27E3NAF2LOAK5PN",
  code: "ccddcb8bedc478771ee2e873c03a5fef9e541c6221dcea9fa611a15c95be0f8f",
} as const satisfies Team;

/** Our own `soroban/shop`, the one of the web app. */
export const SAMPLE = {
  name: "Our own sample contract",
  contract: "CDVT2MHABA6XZ4QQA7AIJCNRLU6SDKKQGXF4Y2KXPOODO5ADIKZWLY3V",
} as const;

/** A function that tells where a bill stands. */
export interface Reading {
  readonly func: string;
  readonly args: Readonly<Record<string, string>>;
}

/** Something to pay, in a contract that is not ours unless `team` is missing. */
export interface Bill {
  /** Such as "invoice 3 of Inlet". */
  readonly label: string;
  readonly team?: Team;
  readonly target: string;
  readonly func: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly reading: Reading;
  /** Asks the contract itself. */
  status(): Promise<{ readonly paid: boolean; readonly text: string }>;
}

/** Writes bills to pay. */
export interface Desk {
  readonly name: string;
  bill(order: { readonly token: string; readonly amount: bigint }): Promise<Bill>;
}

async function checkCode(net: Testnet, contract: string, expected: string): Promise<void> {
  const code = await net.codeOf(contract);
  if (!code) throw new Unusable(`${contract} is not on testnet any more`);
  if (code !== expected) throw new Unusable(`the code of ${contract} changed since it was checked`);
}

/**
 * Inlet: the merchant opens a vault through the team's factory, then writes
 * invoices in it, as any user of Inlet does.
 */
export function inlet(net: Testnet, merchant: Keypair): Desk {
  let opened: Promise<string> | undefined;
  const open = async () => {
    await checkCode(net, INLET.contract, INLET.code);
    const { value } = await net.invoke(merchant, INLET.contract, "create_vault", { owner: merchant.publicKey() });
    if (value?.type !== "scvAddress") throw new Unusable("its factory gave no vault");
    const vault = Address.fromScVal(value).toString();
    await soon(() => checkCode(net, vault, INLET.vaultCode));
    return vault;
  };
  return {
    name: INLET.name,
    async bill({ token, amount }) {
      const target = await (opened ??= open());
      // No due date: only the date of the call matters here.
      const invoice = { token, amount, due: 0n, ref_hash: crypto.getRandomValues(new Uint8Array(32)) };
      const { value } = await soon(() => net.invoke(merchant, target, "create_invoice", invoice));
      const id = idOf(value);
      return inletInvoice(net, target, id, amount);
    },
  };
}

/** An invoice already written in a vault of Inlet. */
export function inletInvoice(net: Pick<Testnet, "read">, target: string, id: bigint, amount: bigint): Bill {
  const reading = { func: "invoice", args: { id: id.toString() } };
  return {
    label: `invoice ${id} of an Inlet vault`,
    team: INLET,
    target,
    func: "pay",
    args: { id, from: PAYER, amount },
    reading,
    async status() {
      const { status } = (await net.read(target, reading.func, reading.args)) as { status: [string] };
      return { paid: status[0] === "Paid", text: status[0] };
    },
  };
}

const LINK_STATUS = ["Active", "Paid", "Cancelled"];

/**
 * OrbitPay: anyone can create a payment link in the team's contract.
 *
 * @param reusable a link that can be paid any number of times
 */
export function orbitpay(net: Testnet, merchant: Keypair, reusable = false): Desk {
  return {
    name: ORBITPAY.name,
    async bill({ token, amount }) {
      const { contract } = ORBITPAY;
      await checkCode(net, contract, ORBITPAY.code);
      const owner = merchant.publicKey();
      const { value } = await net.invoke(merchant, contract, "create_link", {
        creator: owner,
        title: "Sendrun demo",
        token,
        amount,
        mode: reusable ? 1 : 0,
        splits: [{ recipient: owner, bps: 10_000, label: "merchant" }],
        expires_at: 0n,
      });
      const id = idOf(value).toString();
      const reading = { func: "get_link", args: { muxed_id: id } };
      return {
        label: `payment link ${id} of OrbitPay`,
        team: ORBITPAY,
        target: contract,
        func: "pay_muxed",
        args: { payer: PAYER, to_muxed: encodeMuxedContractAddress(contract, id), amount },
        reading,
        async status() {
          const link = (await net.read(contract, reading.func, reading.args)) as { status: number; paid_count: number };
          return { paid: link.paid_count > 0, text: `${LINK_STATUS[link.status]}, paid ${link.paid_count} time(s)` };
        },
      };
    },
  };
}

/** Our own sample: anyone can pay any invoice number, which starts at zero. */
export function sample(net: Testnet): Desk {
  return {
    name: SAMPLE.name,
    async bill({ token, amount }) {
      const target = SAMPLE.contract;
      const [id] = crypto.getRandomValues(new BigUint64Array(1));
      const reading = { func: "paid", args: { id: id!.toString() } };
      const status = async () => {
        const paid = (await net.read(target, reading.func, reading.args)) as bigint;
        return { paid: paid === amount, text: `${paid} units received` };
      };
      await status();
      return { label: `invoice ${id} of our own sample contract`, target, func: "pay", args: { from: PAYER, token, id, amount }, reading, status };
    },
  };
}

/** The number that a contract gave to a new bill. */
function idOf(value: { readonly type: string } | undefined): bigint {
  const { type, u64 } = (value ?? {}) as { type?: string; u64?: bigint };
  if (type !== "scvU64" || u64 === undefined) throw new Unusable("it gave no number for a new bill");
  return BigInt(u64);
}
