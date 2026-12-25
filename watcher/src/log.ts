/** Writes one line. */
export type Log = (line: string) => void;

/** One line per message, with the time. */
export const consoleLog: Log = (line) => console.log(`${new Date().toISOString()} ${line}`);

/**
 * A message that may hold text chosen by a stranger, such as the error of a
 * target: on one line, without control or direction characters, and short.
 */
export function plain(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  const clean = text.replace(/[\p{C}\p{Z}]+/gu, " ").trim();
  return clean.length > 200 ? `${clean.slice(0, 200)}...` : clean;
}

/** Stroops, or the smallest unit of a classic asset, as a decimal number. */
export function units(amount: bigint): string {
  const digits = amount.toString().padStart(8, "0");
  return `${digits.slice(0, -7)}.${digits.slice(-7)}`.replace(/\.?0+$/, "");
}

export const txLink = (hash: string): string => `https://stellar.expert/explorer/testnet/tx/${hash}`;
