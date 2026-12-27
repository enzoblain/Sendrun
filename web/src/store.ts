import type { Sent } from "./send.ts";

/** What this browser remembers of a call: enough to use the address again. */
export interface SavedCall {
  readonly link: string;
  readonly address: string;
  readonly title: string;
  /** Milliseconds. */
  readonly savedAt: number;
  /** Transaction that published the call, once done from here. */
  readonly announced?: string;
  /** Address of the link it was made from, whose refunds went to someone else. */
  readonly replaces?: string;
  /** Kept when its address was shown from a link: nothing tells who else has that link. */
  readonly received?: true;
}

const CALLS = "sendrun.calls";
const SENT = "sendrun.sent.";
const DRAFT = "sendrun.draft";
const TEST_KEY = "sendrun.test-key";
const ACCOUNT = "sendrun.account";

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** False when the browser refuses, as in some private windows. */
function write(key: string, value: string | null): boolean {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

function readJson(key: string): unknown {
  try {
    return JSON.parse(read(key) ?? "null");
  } catch {
    return null;
  }
}

const isSaved = (item: unknown): item is SavedCall =>
  typeof item === "object" && item !== null && ["link", "address", "title"].every((key) => typeof (item as Record<string, unknown>)[key] === "string");

/** Newest first. */
export const savedCalls = (): SavedCall[] => {
  const list = readJson(CALLS);
  return Array.isArray(list) ? list.filter(isSaved) : [];
};

/** What this browser keeps of an address, if it knows it. */
export const savedCall = (address: string): SavedCall | undefined => savedCalls().find((item) => item.address === address);

/** @returns false if this browser cannot keep it: the link must be kept elsewhere. */
export function saveCall(call: SavedCall): boolean {
  return write(CALLS, JSON.stringify([call, ...savedCalls().filter(({ address }) => address !== call.address)]));
}

/** A payment sent from here whose result is not known, even after a reload. */
export function readSent(address: string): Sent | undefined {
  const { hash, expires } = (readJson(SENT + address) ?? {}) as Partial<Sent>;
  return typeof hash === "string" && typeof expires === "number" ? { hash, expires } : undefined;
}
/**
 * Remembers a payment on its way, or forgets it with `null`.
 *
 * @returns false if this browser cannot keep it
 */
export const saveSent = (address: string, sent: Sent | null): boolean => write(SENT + address, sent && JSON.stringify(sent));

/** The form being filled in: field values by name. */
export type Draft = Record<string, string>;

/** The form as it was left on an earlier visit, or `null`. */
export const readDraft = (): Draft | null => {
  const draft = readJson(DRAFT);
  return typeof draft === "object" && draft !== null && !Array.isArray(draft) ? (draft as Draft) : null;
};
/**
 * Keeps the form, or forgets it with `null`.
 *
 * @returns false if this browser cannot keep it
 */
export const saveDraft = (draft: Draft | null): boolean => write(DRAFT, draft && JSON.stringify(draft));

/** Key of the throwaway testnet account. It never holds real money. */
export const readTestKey = (): string | null => read(TEST_KEY);
/**
 * Keeps that key, unencrypted, or forgets it with `null`.
 *
 * @returns false if this browser cannot keep it: the account ends with the page
 */
export const saveTestKey = (key: string | null): boolean => write(TEST_KEY, key);

/** Which account was in use, to find it again after a reload. */
export const readChoice = (): string | null => read(ACCOUNT);
/**
 * Remembers which account to open next time, or none with `null`.
 *
 * @returns false if this browser cannot keep it
 */
export const saveChoice = (kind: "wallet" | "test" | null): boolean => write(ACCOUNT, kind);
