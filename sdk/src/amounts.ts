import { SendrunError } from "./errors.ts";

/**
 * Writes an amount with the token's decimals: `formatAmount(250000000n, 7)`
 * is `"25"`. Exact, without rounding.
 */
export function formatAmount(amount: bigint, decimals: number): string {
  const digits = (amount < 0n ? -amount : amount).toString().padStart(decimals + 1, "0");
  const whole = digits.slice(0, digits.length - decimals);
  const rest = digits.slice(digits.length - decimals).replace(/0+$/, "");
  return `${amount < 0n ? "-" : ""}${whole}${rest ? `.${rest}` : ""}`;
}

/**
 * Reads an amount typed by a person: `parseAmount("25.5", 7)` is
 * `255000000n`. A comma is accepted as the decimal separator, except where it
 * could separate thousands: `"1,000"` is refused.
 *
 * @throws SendrunError `BAD_AMOUNT` if it is not a positive number, or has more
 * decimals than the token.
 */
export function parseAmount(text: string, decimals: number): bigint {
  const match = /^(\d+)(?:[.,](\d+))?$/.exec(text.trim());
  if (!match) throw new SendrunError("BAD_AMOUNT", `"${text}" is not an amount: write digits, such as 25 or 25.5`);
  if (/^0*[1-9]\d*,\d{3}$/.test(text.trim())) {
    throw new SendrunError("BAD_AMOUNT", `"${text}" can be read in two ways: write ${text.trim().replace(",", "")}, or ${text.trim().replace(",", ".")} with a point`);
  }
  const rest = (match[2] ?? "").replace(/0+$/, "");
  if (rest.length > decimals) {
    throw new SendrunError("BAD_AMOUNT", `"${text}" has more than the ${decimals} decimals of this token`);
  }
  const amount = BigInt(match[1] + rest.padEnd(decimals, "0"));
  if (amount === 0n) throw new SendrunError("BAD_AMOUNT", "The amount must be greater than zero");
  return amount;
}
