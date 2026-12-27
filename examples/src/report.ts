/** Plays the cases of the demo, tells what happened, and decides the exit code. */
import { setTimeout as wait } from "node:timers/promises";
import { transactionUrl } from "sendrun";

/** Writes one line. */
export type Log = (line: string) => void;

/** A contract that cannot serve in the demo. Not used for a server that is down. */
export class Unusable extends Error {}

/** One fact told by a case. */
export interface Line {
  readonly text: string;
  /** The transaction that proves it. */
  readonly hash?: string;
}

/** What happened in one case, printed in one piece at the end. */
export class Story {
  readonly title: string;
  readonly lines: Line[] = [];
  /** Why our own sample contract had to replace the one of another team. */
  replaced: string | undefined;
  status: "running" | "passed" | "failed" = "running";
  readonly #log: Log;

  constructor(title: string, log: Log) {
    this.title = title;
    this.#log = log;
  }

  /** @param hash the transaction that proves it */
  tell(text: string, hash?: string): void {
    this.lines.push({ text, ...(hash && { hash }) });
    this.#log(text);
  }

  /** Says that a contract of another team is replaced: never done silently. */
  replace(name: string, reason: string): void {
    this.replaced = `${name} cannot be used: ${reason}`;
    this.tell(`WARNING: ${this.replaced}. FALLING BACK to our own sample contract`);
  }
}

/** One story of the demo, played on testnet. */
export interface Case {
  readonly title: string;
  play(story: Story): Promise<void>;
}

/**
 * Tries each contract in turn. Only the last one is ours: whatever makes the
 * others unusable is told in the story. A server that does not answer says
 * nothing about a contract, so it does not lead to another one.
 */
export async function firstUsable<T>(story: Story, choices: readonly { readonly name: string; open(): Promise<T> }[]): Promise<T> {
  for (const [index, { name, open }] of choices.entries()) {
    try {
      return await open();
    } catch (error) {
      if (!(error instanceof Unusable)) throw error;
      if (index === choices.length - 1) throw new Error(`${name} cannot be used${index > 0 ? " either" : ""}: ${error.message}`, { cause: error });
      story.replace(name, error.message);
    }
  }
  throw new Error("There is no contract to use");
}

/**
 * Something that follows a transaction of ours, tried again for a few seconds:
 * a server that is late by a ledger would make a good contract look unusable.
 */
export async function soon<T>(work: () => Promise<T>, pause = 2_000): Promise<T> {
  for (let left = 4; ; left--) {
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof Unusable) || left === 0) throw error;
      await wait(pause);
    }
  }
}

const seconds = (ms: number): string => `${Math.round(ms / 1_000)} s`;
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * Prepares the cases, plays them side by side, then prints each one with its
 * links and a verdict.
 *
 * @param limit in milliseconds, preparation included
 * @returns the exit code: 0 only if every case passed in time
 */
export async function playAll(prepare: (log: Log) => Promise<readonly Case[]>, options: { log: Log; limit: number }): Promise<{ code: 0 | 1; stories: readonly Story[] }> {
  const { log, limit } = options;
  const start = performance.now();
  const spent = () => performance.now() - start;
  const progress: Log = (line) => log(`${seconds(spent()).padStart(6)}  ${line}`);

  let stories: Story[] = [];
  let broken: string | undefined;
  const work = async () => {
    const cases = await prepare(progress);
    stories = cases.map(({ title }, index) => new Story(title, (line) => progress(`[${index + 1}] ${line}`)));
    for (const [index, { title }] of cases.entries()) progress(`[${index + 1}] ${title}`);
    await Promise.all(
      cases.map(async (one, index) => {
        const story = stories[index]!;
        try {
          await one.play(story);
          story.status = "passed";
        } catch (error) {
          story.status = "failed";
          story.tell(`FAILED: ${messageOf(error)}`);
        }
      }),
    );
  };
  const timer = new AbortController();
  const late = wait(limit, true, { signal: timer.signal }).catch(() => false);
  try {
    if (await Promise.race([work(), late])) broken = `the time limit of ${seconds(limit)} was reached`;
  } catch (error) {
    broken = messageOf(error);
  } finally {
    timer.abort();
  }

  // Kept as they are now: after the time limit, cases may still be running.
  const passed = stories.filter(({ status }) => status === "passed");
  for (const [index, story] of stories.entries()) {
    const verdict = { passed: "PASS", failed: "FAIL", running: "FAIL (not finished)" }[story.status];
    log(`\n${index + 1}. ${story.title}: ${verdict}`);
    for (const { text, hash } of story.lines) log(`   - ${text}${hash ? `\n     ${transactionUrl(hash)}` : ""}`);
  }
  const replaced = stories.filter((story) => story.replaced);
  for (const story of replaced) log(`\nWARNING: "${story.title}" used our own sample contract, not another team's. ${story.replaced}`);

  const good = !broken && stories.length > 0 && passed.length === stories.length;
  const count = stories.length === 0 ? `no case could be played in ${seconds(spent())}` : `${passed.length} of ${stories.length} cases passed in ${seconds(spent())}`;
  const where = replaced.length > 0 ? `, ${replaced.length} with our own sample contract in place of another team's` : "";
  log(`\n${good ? "PASS" : "FAIL"}: ${count}${where}${broken ? `; ${broken}` : ""}`);
  return { code: good ? 0 : 1, stories };
}

/** A ledger closes every 5 seconds or so. */
export const LEDGERS_PER_DAY = 17_280;

/**
 * One line on how long an entry of the network lives.
 *
 * @param until its last ledger. Servers give 0 for an archived entry: the date
 * at which it was archived is then unknown
 */
export function lifeLine(name: string, until: number, latest: number, now = Date.now()): string {
  const left = until - latest;
  const date = new Date(now + (left / LEDGERS_PER_DAY) * 86_400_000).toISOString().slice(0, 10);
  if (left < 0) return `ARCHIVED  ${until > 0 ? `since ${date}  ` : ""}${name}`;
  return `${`${Math.floor(left / LEDGERS_PER_DAY)} days`.padStart(8)}  until ${date}  ${name}`;
}
