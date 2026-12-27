import { encodeCall, type Call } from "sendrun";
import { LOOKUP_LEDGERS, MAX_HOLDINGS, MAX_LOOKUP, type Chain, type Received } from "./chain.ts";
import { adopt, byDue, byWorth, hold, HOUR, later, newEntry } from "./entry.ts";
import type { Journal } from "./journal.ts";
import type { Log } from "./log.ts";
import type { Policy, Shared } from "./policy.ts";
import { isUnfinished, pick, type Paid, type Queue, type Search } from "./queue.ts";

/** Payments read, waiting to be compared with what the addresses hold. */
interface Stream {
  readonly inbox: Received[];
}

/** New payments, followed forever. */
interface Live extends Stream {
  /** Last ledger read. */
  through: number;
}

/** Payments made before the start, from the newest block to the oldest. */
interface Past extends Stream {
  /** Blocks left to read, in reading order. */
  readonly blocks: { from: number; readonly to: number }[];
  /** Read again: its addresses wait for room, so that each search can end. */
  readonly again?: boolean;
}

const LEDGER_MS = 5_000;
/** Payments compared with balances in a round, for each stream. */
const SORTED = 5 * MAX_HOLDINGS;
/** Requests for announcements in a round. */
const LOOKUPS = 6;
/** Contracts known not to be ours, to skip busy ones. */
const MAX_FOREIGN = 10_000;
/** Fruitless searches after which an address without a call leaves memory. */
const MAX_SEARCHES = 5;
/** Between two readings of the past, for the addresses that left memory. */
const REPLAY = 6 * HOUR;

/**
 * Fills the queue from the chain: reads the money received, then looks for the
 * call announced for each address.
 */
export class Finder {
  readonly #chain: Chain;
  readonly #log: Log;
  readonly #policy: Policy;
  readonly #queue: Queue;
  readonly #journal: Journal;
  readonly #now: () => number;
  readonly #stopped: () => boolean;
  readonly #since: number | undefined;
  readonly #foreign = new Set<string>();
  #live: Live | undefined;
  #past: Past = { inbox: [], blocks: [] };
  #latest = 0;
  #oldest = 0;
  /** An address left the queue: its payment must be read again. */
  #missed = false;
  #nextReplay = 0;
  /** Oldest ledger to read, by the choice of the operator. */
  #first = 0;

  constructor(shared: Shared, since: number | undefined) {
    this.#chain = shared.chain;
    this.#log = shared.log;
    this.#policy = shared.policy;
    this.#queue = shared.queue;
    this.#journal = shared.journal;
    this.#now = shared.now;
    this.#stopped = shared.stopped;
    this.#since = since;
  }

  /** Ledgers whose events the server has now, to give before anything else. */
  setRange(oldest: number, latest: number): void {
    this.#oldest = oldest;
    this.#latest = latest;
  }

  /** Some payments wait for room in memory. */
  get hasUnread(): boolean {
    return this.#past.inbox.length + this.#past.blocks.length + this.#live!.inbox.length > 0;
  }

  /** Something is left to read now. */
  isBehind(): boolean {
    if (this.#missed && this.#now() >= this.#nextReplay) return true;
    return this.hasUnread || this.#live!.through < this.#latest;
  }

  // ---------------------------------------------------------------- payments

  /** New payments. */
  async readLive(): Promise<void> {
    const live = (this.#live ??= this.#start());
    if (live.through + 1 < this.#oldest) {
      this.#log(`payments of ${this.#oldest - live.through - 1} ledgers were forgotten by the server before being read: give their calls with --call`);
      live.through = this.#oldest - 1;
    }
    if (live.inbox.length === 0 && live.through < this.#latest) {
      const { payments, through } = await this.#chain.payments(live.through + 1, this.#latest);
      live.through = through;
      live.inbox.push(...distinct(payments));
    }
    await this.#sort(live);
  }

  /** Payments made before the start. */
  async readPast(): Promise<void> {
    this.#replayIfMissed();
    const past = this.#past;
    const [block] = past.blocks;
    if (past.inbox.length === 0 && block) {
      if (block.to < this.#oldest) {
        past.blocks.length = 0;
      } else {
        const { payments, through } = await this.#chain.payments(Math.max(block.from, this.#oldest), block.to);
        past.inbox.push(...distinct(payments));
        block.from = through + 1;
        if (block.from > block.to) past.blocks.shift();
      }
      if (past.blocks.length === 0) this.#log("past payments read, up to date");
    }
    await this.#sort(past, past.again);
  }

  #start(): Live {
    const start = this.#latest;
    const ledgers = this.#since === undefined ? Infinity : Math.ceil(this.#since / LEDGER_MS);
    this.#first = Math.max(this.#oldest, start - ledgers);
    this.#past = this.#history(this.#first, start);
    this.#nextReplay = this.#now() + REPLAY;
    this.#log(`reading payments from ledger ${this.#first} to ${start}, newest first, then the new ones`);
    return { inbox: [], through: start };
  }

  #history(from: number, to: number): Past {
    const blocks: { from: number; to: number }[] = [];
    for (let end = to; end >= from; end -= LOOKUP_LEDGERS) blocks.push({ from: Math.max(from, end - LOOKUP_LEDGERS + 1), to: end });
    return { inbox: [], blocks };
  }

  /**
   * Reads the past again from time to time when addresses left memory. It does
   * not wait for room: whoever keeps memory full would then decide.
   */
  #replayIfMissed(): void {
    const { inbox, blocks } = this.#past;
    const now = this.#now();
    if (!this.#missed || inbox.length + blocks.length > 0 || now < this.#nextReplay) return;
    this.#missed = false;
    this.#nextReplay = now + REPLAY;
    this.#past = { ...this.#history(Math.max(this.#oldest, this.#first), this.#latest), again: true };
    this.#log("reading past payments again, for the addresses that left memory");
  }

  /** Keeps the addresses that hold enough and can be ours. */
  async #sort({ inbox }: Stream, patient = false): Promise<void> {
    for (let sorted = 0; inbox.length > 0 && sorted < SORTED; sorted += MAX_HOLDINGS) {
      const batch = inbox.slice(0, Math.min(MAX_HOLDINGS, this.#queue.room(patient)));
      if (batch.length === 0) return;
      const fresh = batch.filter((payment) => {
        const known = this.#queue.get(payment);
        if (known) known.ledger = Math.max(known.ledger, payment.ledger);
        if (known?.waiting) Object.assign(known, { due: this.#now(), waiting: false });
        return known ? known.enough !== undefined : !this.#foreign.has(payment.address);
      });
      const holdings = fresh.length > 0 ? await this.#chain.holdings(fresh) : [];
      // Removed only now: an error leaves them for the next round.
      inbox.splice(0, batch.length);
      const entries: Paid[] = [];
      fresh.forEach((payment, index) => {
        const { balance, foreign, call } = holdings[index]!;
        const known = this.#queue.get(payment);
        if (known) return this.#wake(known, balance);
        if (foreign) return this.#remember(payment.address);
        if (balance === 0n) return;
        const entry = newEntry(payment, balance, this.#policy, this.#now());
        if (entry.worth < this.#policy.minWorth) return void this.#journal.unknown.small++;
        if (!call) entry.search = { floor: 0 };
        else if (!adopt(entry, call, this.#policy, this.#now())) return;
        entries.push(entry);
      });
      // Those still on the server for the next two readings of the past.
      const readable = this.#oldest + (2 * REPLAY) / LEDGER_MS;
      const leaving = this.#queue.add(entries, readable);
      if (leaving.length > 0) this.#missed = true;
      // Not known to be silent: they are not left for hours.
      if (leaving.some(isUnfinished)) this.#nextReplay = 0;
      for (const { address, call, ledger } of leaving) {
        if (call && ledger < readable) this.#log(`no room left for ${address}, too old to be read again. To keep it: --call ${encodeCall(call)}`);
        else this.#journal.say("set aside to make room", `${address}: read again within hours, anyone can trigger it meanwhile`);
      }
    }
  }

  /** Looks again at an address whose fee was too high, only once it holds enough: one stroop must not cost a simulation. */
  #wake(entry: Paid, balance: bigint): void {
    hold(entry, balance, this.#policy);
    if (entry.enough !== undefined && entry.worth >= entry.enough) entry.due = Math.min(entry.due, this.#now());
  }

  #remember(address: string): void {
    this.#foreign.add(address);
    if (this.#foreign.size > MAX_FOREIGN) this.#foreign.delete(this.#foreign.values().next().value!);
  }

  // ----------------------------------------------------------- announcements

  /** Looks for the calls of paid addresses, recent ledgers first. */
  async search(): Promise<void> {
    for (let request = 0; request < LOOKUPS && !this.#stopped(); request++) {
      const now = this.#now();
      const searching: { entry: Paid; search: Required<Search> }[] = [];
      for (const entry of this.#queue.values()) {
        const { search } = entry;
        if (!search || entry.due > now) continue;
        const top = (search.top ??= this.#latest);
        searching.push({ entry, search: Object.assign(search, { top, block: search.block ?? blockOf(top) }) });
      }
      if (searching.length === 0) return;
      // An address announced shortly before it was paid, the usual case, never
      // waits for those that need the whole history.
      const depth = ({ search }: { search: Required<Search> }) => blockOf(search.top) - search.block;
      const nearest = searching.reduce((least, item) => Math.min(least, depth(item)), Infinity);
      const near = searching.filter((item) => depth(item) === nearest).map(({ entry }) => entry);
      const [first] = pick([byDue(near), byWorth(near)], 1);
      const block = first!.search!.block!;
      const same = near.filter(({ search }) => search!.block === block);
      const batch = pick([byDue(same), byWorth(same)], MAX_LOOKUP);

      const from = Math.max(block * LOOKUP_LEDGERS, this.#oldest);
      const to = Math.min((block + 1) * LOOKUP_LEDGERS - 1, this.#latest);
      const found = from > to ? new Map<string, Call | null>() : await this.#chain.announced(batch.map(({ address }) => address), from, to);
      for (const entry of batch) {
        const call = found.get(entry.address);
        if (call === null || (call && !adopt(entry, call, this.#policy, this.#now()))) this.#queue.remove(entry);
        else if (!call) this.#searchOn(entry, from);
      }
    }
  }

  /** Goes on with older ledgers, or stops until something new can be there. */
  #searchOn(entry: Paid, from: number): void {
    const search = entry.search as Required<Search>;
    if (from > Math.max(this.#oldest, search.floor)) {
      search.block--;
      // It had its chance where most announcements are: it can give its place.
      entry.tried = true;
      return;
    }
    if (search.floor === 0) this.#journal.unknown.silent++;
    // The address may be announced later, or not be a Sendrun address at all: it
    // must not stay in memory for that, and is read again with the past.
    if (entry.failures === MAX_SEARCHES) {
      this.#queue.remove(entry);
      this.#missed = true;
      return;
    }
    entry.search = { floor: search.top + 1 };
    later(entry, this.#now());
  }
}

const blockOf = (ledger: number): number => Math.floor(ledger / LOOKUP_LEDGERS);
const distinct = (payments: readonly Received[]): Received[] => [...new Map(payments.map((payment) => [`${payment.address}:${payment.token}`, payment])).values()];
