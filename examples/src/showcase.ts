/**
 * Examples kept in the repository, so that nothing depends on the seven days of
 * history of the public servers. Written by `npm run demo -- --save`.
 */
import { readFileSync, writeFileSync } from "node:fs";
import type { Reading } from "./targets.ts";

/** One address, with everything needed to open, check and trigger it again. */
export interface Example {
  readonly title: string;
  /** The contract that is paid. */
  readonly contract: string;
  /** Null for our own sample contract. */
  readonly team: { readonly name: string; readonly repository: string; readonly licence: string } | null;
  readonly bill: string;
  /** Function of the contract that tells whether it was paid. */
  readonly reading: Reading;
  readonly address: string;
  /** Last moment at which the call can run. */
  readonly until: string;
  /** The full call, encoded. */
  readonly call: string;
  /** The same call, for the web app. */
  readonly link: string;
  /** Hashes, by what they did. */
  readonly transactions: Readonly<Record<string, string>>;
}

/** What `showcase.json` holds. */
export interface Showcase {
  /** When the examples were played. */
  readonly date: string;
  readonly network: "testnet";
  readonly examples: readonly Example[];
}

const SHOWCASE = new URL("../showcase.json", import.meta.url);
/** The same links, one per line, for the watcher's `--calls`. */
export const CALLS = new URL("../calls.txt", import.meta.url);

/**
 * The examples of the last demo that was saved.
 *
 * @throws Error if the file is missing or is not JSON
 */
export const readShowcase = (): Showcase => JSON.parse(readFileSync(SHOWCASE, "utf8")) as Showcase;

/** What `calls.txt` holds for these examples. */
export const callsOf = ({ date, examples }: Showcase): string =>
  [`# Calls of showcase.json, played on ${date}. Written by: npm run demo -- --save`, ...examples.flatMap(({ title, link }) => [`# ${title}`, link]), ""].join("\n");

/** Writes `showcase.json` and `calls.txt`, which must always hold the same calls. */
export function writeShowcase(showcase: Showcase): void {
  writeFileSync(SHOWCASE, `${JSON.stringify(showcase, null, 2)}\n`);
  writeFileSync(CALLS, callsOf(showcase));
}
