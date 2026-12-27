import { PAYER } from "sendrun";

/**
 * The sample contract (`soroban/shop`), deployed by `npm run samples` in
 * `sdk/`. It knows nothing about Sendrun.
 */
export const SAMPLE_CONTRACT = "CDVT2MHABA6XZ4QQA7AIJCNRLU6SDKKQGXF4Y2KXPOODO5ADIKZWLY3V";

/** A function of the sample contract that the form offers. */
export interface Sample {
  readonly id: string;
  readonly title: string;
  readonly about: string;
  readonly func: string;
  /** Asks for an invoice number. */
  readonly numbered: boolean;
  readonly args: (order: { token: string; amount: bigint; invoice: bigint }) => Record<string, unknown>;
}

/** One sample per answer the SDK can give: accepted, refused, cannot check. */
export const SAMPLES: readonly Sample[] = [
  {
    id: "invoice",
    title: "Pay an invoice",
    about: "The contract takes the amount and records it under the invoice number. Anyone may pay.",
    func: "pay",
    numbered: true,
    args: ({ token, amount, invoice }) => ({ from: PAYER, token, id: invoice, amount }),
  },
  {
    id: "vault",
    title: "Deposit into a vault (gets refused)",
    about: "The contract credits whoever pays. That would be the address, which nobody controls: the deposit would be lost.",
    func: "deposit",
    numbered: false,
    args: ({ token, amount }) => ({ from: PAYER, token, amount }),
  },
  {
    id: "allowance",
    title: "Pay through an allowance (cannot be checked)",
    about: "The contract is honest, but takes the money in a way that a simulation cannot confirm in advance.",
    func: "pay_allowed",
    numbered: false,
    args: ({ token, amount }) => ({ from: PAYER, token, amount }),
  },
];
