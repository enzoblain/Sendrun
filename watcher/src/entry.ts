import type { Arg, Call } from "sendrun";
import type { Received } from "./chain.ts";
import type { Policy } from "./policy.ts";
import type { Paid, Queue } from "./queue.ts";

/** In milliseconds. */
export const HOUR = 3_600_000;
const FIRST_DELAY = 10_000;
/** Longest delay when the server or the network may be at fault. */
const TROUBLE_DELAY = 300_000;

/** A paid address just found. */
export function newEntry({ address, token, ledger }: Received, balance: bigint, policy: Policy, now: number): Paid {
  return { address, token, ledger, pinned: false, balance, worth: worthOf(token, balance, policy), due: now, tried: false, waiting: false, failures: 0 };
}

/** @returns false when the watcher has nothing to do for this call */
export function adopt(entry: Paid, call: Call, { targets }: Policy, now: number): boolean {
  if (call.token !== entry.token) return false;
  if (targets && !call.steps.every(({ to }) => targets.has(to))) return false;
  entry.call = call;
  delete entry.search;
  entry.due = now;
  entry.tried = false;
  entry.failures = 0;
  return true;
}

/** Classic assets have 7 decimals, like XLM. */
export function worthOf(token: string, balance: bigint, policy: Policy): number {
  return Number(balance) * (policy.tokens.get(token) ?? 0);
}

/** Notes what the address holds now. */
export function hold(entry: Paid, balance: bigint, policy: Policy): void {
  entry.balance = balance;
  entry.worth = worthOf(entry.token, balance, policy);
}

/** Waits longer after each failure, `longest` at most. */
export function later(entry: Paid, now: number, longest = HOUR): void {
  entry.tried = true;
  entry.due = beforeDate(entry, now, now + Math.min(longest, FIRST_DELAY * 2 ** Math.min(entry.failures++, 20)));
}

/** The same after an error that may pass: the work is not done. */
export function retry(entry: Paid, now: number, longest = TROUBLE_DELAY): void {
  later(entry, now, longest);
  entry.undone = "retry";
}

/** Never waits past the date: from then on the money can be refunded. */
export function beforeDate(entry: Paid, now: number, due: number): number {
  const date = dateOf(entry);
  return date > now ? Math.min(due, date) : due;
}

/** Leaves the address until its date, or until a payment. */
export function waitForDate(entry: Paid, queue: Queue, now: number): void {
  const date = dateOf(entry);
  // Only the network does not know yet that the date has passed.
  if (date <= now) return retry(entry, now);
  Object.assign(entry, { tried: true, waiting: true, due: date });
  // Without a date, only a payment can change anything: it will be seen.
  if (date === Infinity && !entry.pinned) queue.remove(entry);
  if (entry.pinned) entry.due = Math.min(date, now + HOUR);
}

/** Just after the last second of the call, in milliseconds. */
function dateOf({ call }: Paid): number {
  const date = Number(call?.until ?? 0n) * 1_000 + 10_000;
  // Beyond what a date can hold: `NO_END`, or as good as.
  return date > 8.64e15 ? Infinity : date;
}

/** The next one to look at comes first. */
export const byDue = <T extends Paid>(entries: readonly T[]): T[] => entries.toSorted((a, b) => a.due - b.due);
/** The one that moves the most money comes first. */
export const byWorth = <T extends Paid>(entries: readonly T[]): T[] => entries.toSorted((a, b) => b.worth - a.worth);

const usesAll = (arg: Arg): boolean => arg.kind === "all" || (arg.kind === "list" && arg.items.some(usesAll));
/** True for a call that spends all that its address holds. */
export const spendsAll = (call: Call): boolean => call.steps.some(({ args }) => args.some(usesAll));
