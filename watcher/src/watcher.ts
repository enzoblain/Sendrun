import { encodeCall, SendrunError, type Arg, type Call, type Outcome } from "sendrun";
import { Budget, type Block, type Limits } from "./budget.ts";
import { LOOKUP_LEDGERS, MAX_HOLDINGS, MAX_LOOKUP, targetOf, type Attempt, type Chain, type Clock, type Received } from "./chain.ts";
import { plain, txLink, units, type Log } from "./log.ts";
import { isUnfinished, pick, Queue, type Paid, type Search } from "./queue.ts";

/** What the watcher accepts to do. Amounts are in stroops. */
export interface Policy {
  /**
   * Tokens followed, with what one unit is worth in XLM. It only serves to
   * compare a payment with a fee: keep it below the real price.
   */
  readonly tokens: ReadonlyMap<string, number>;
  /** If given, only calls whose every step uses these contracts are triggered. */
  readonly targets?: ReadonlySet<string>;
  /** Payments worth less are left to others. */
  readonly minWorth: number;
  /** Most that one transaction can cost. */
  readonly maxFee: bigint;
  /** Largest part of the money moved that its fee can be. */
  readonly maxShare: number;
  readonly limits: Limits;
  /** Addresses kept in memory. */
  readonly capacity: number;
}

export interface WatcherOptions {
  readonly chain: Chain;
  readonly clock: Clock;
  readonly log: Log;
  readonly policy: Policy;
  /** Calls given by the operator, with their address. */
  readonly calls?: readonly { readonly address: string; readonly call: Call }[];
  /** How far back to read payments, in milliseconds. Default: all there is. */
  readonly since?: number;
}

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

/** Between two rounds with nothing to do. */
const INTERVAL = 5_000;
const LEDGER_MS = 5_000;
/** Payments compared with balances in a round, for each stream. */
const SORTED = 5 * MAX_HOLDINGS;
/** Requests for announcements in a round. */
const LOOKUPS = 6;
/** Addresses simulated in a round, `WIDTH` at a time. */
const TRIES = 12;
const WIDTH = 6;
/** Contracts known not to be ours, to skip busy ones. */
const MAX_FOREIGN = 10_000;
const HOUR = 3_600_000;
const FIRST_DELAY = 10_000;
/** Longest delay when the server or the network may be at fault. */
const TROUBLE_DELAY = 300_000;
/** Failures in a row before checking that the server still answers. */
const MAX_TROUBLE = 3;
/** Most that "one round then exit" waits in all for errors to pass. */
const PATIENCE = 300_000;
/** Fruitless searches after which an address without a call leaves memory. */
const MAX_SEARCHES = 5;
/** Between two readings of the past, for the addresses that left memory. */
const REPLAY = 6 * HOUR;
/** Lines of the same kind in a round, so that a flood cannot fill the logs. */
const MAX_LINES = 5;

/**
 * Finds paid addresses and triggers them.
 *
 * It has no special right: anyone can trigger the same addresses, and it only
 * spends its own fees. It keeps nothing on disk. Everything comes from the
 * chain: it starts from the money received, then looks for the call announced
 * for that address, so an announcement that nobody paid is never even read.
 */
export class Watcher {
  readonly #chain: Chain;
  readonly #clock: Clock;
  readonly #log: Log;
  readonly #policy: Policy;
  readonly #queue: Queue;
  readonly #budget: Budget;
  readonly #since: number | undefined;
  /** The operator said which calls matter: others do not decide how it ends. */
  readonly #given: boolean;
  readonly #foreign = new Set<string>();
  /** Limits already reported, until they free up. */
  readonly #reported = new Map<string, number>();
  #live: Live | undefined;
  #past: Past = { inbox: [], blocks: [] };
  #latest = 0;
  #oldest = 0;
  #feesKnown = false;
  /** An address left the queue: its payment must be read again. */
  #missed = false;
  #nextReplay = 0;
  /** Oldest ledger to read, by the choice of the operator. */
  #first = 0;
  /** How far the local clock is ahead of the ledgers, in milliseconds. */
  #ahead = 0;
  #lines = new Map<string, number>();
  /**
   * Paid addresses without a known call. Most have nothing to do with Sendrun,
   * so they are counted rather than listed.
   */
  #unknown = { small: 0, silent: 0 };
  #nextSummary = 0;
  #stopped = false;

  constructor(options: WatcherOptions) {
    this.#chain = options.chain;
    this.#clock = options.clock;
    this.#log = options.log;
    this.#policy = options.policy;
    this.#since = options.since;
    this.#given = (options.calls ?? []).length > 0;
    this.#queue = new Queue(options.policy.capacity);
    this.#budget = new Budget(options.policy.limits, () => this.#now());
    this.#queue.add(
      (options.calls ?? []).map(({ address, call }) => ({ ...this.#newEntry({ address, token: call.token, ledger: 0 }, 0n), call, pinned: true, due: 0 })),
    );
  }

  /** Addresses in memory. */
  get size(): number {
    return this.#queue.size;
  }

  /** Fees of the last 24 hours, in stroops. */
  get spent(): bigint {
    return this.#budget.spent;
  }

  /** Finishes the transaction in progress, then returns from `run`. */
  stop(): void {
    this.#stopped = true;
  }

  /**
   * Runs until `stop`, or with `once` until there is nothing left to do now.
   * An error of the network never ends it: it waits longer and longer, five
   * minutes at most.
   *
   * @throws Error with `once`, when a payable address was left undone, or when
   * the network did not answer after waiting `PATIENCE` in all
   */
  async run({ once = false } = {}): Promise<void> {
    let failed = 0;
    let waited = 0;
    while (!this.#stopped) {
      let busy = false;
      try {
        busy = await this.round();
        failed = 0;
      } catch (error) {
        failed++;
        if (once && waited >= PATIENCE) {
          this.#listUndone();
          throw error;
        }
        const wait = Math.min(300_000, INTERVAL * 2 ** (failed - 1));
        this.#log(`network trouble, next try in ${wait / 1_000} s: ${plain(error)}`);
        waited += wait;
        await this.#clock.sleep(wait);
        continue;
      }
      if (busy) continue;
      this.#summarize();
      if (!once) {
        await this.#clock.sleep(INTERVAL);
        continue;
      }
      const retries = this.#undone().filter(({ undone }) => undone === "retry");
      if (retries.length === 0 || waited >= PATIENCE) return this.#conclude();
      const next = retries.reduce((least, { due }) => Math.min(least, due), Infinity);
      const wait = Math.min(PATIENCE - waited, Math.max(INTERVAL, next - this.#now()));
      this.#log(`${retries.length} addresses to try again in ${Math.ceil(wait / 1_000)} s`);
      waited += wait;
      await this.#clock.sleep(wait);
    }
  }

  /** What was given by the operator, if anything was, else all that is payable. */
  #undone(): Paid[] {
    return this.#queue.values().filter(({ undone, pinned }) => undone && (pinned || !this.#given));
  }

  #listUndone(): number {
    const left = this.#undone();
    for (const { address, undone } of left) this.#log(`left undone: ${address}, ${undone === "budget" ? "the budget is spent" : "errors did not stop in time"}`);
    return left.length;
  }

  /** @throws Error naming what could have been triggered and was not */
  #conclude(): void {
    const left = this.#listUndone();
    const unread = !this.#given && this.#past.inbox.length + this.#past.blocks.length + this.#live!.inbox.length > 0;
    if (unread) this.#log("some payments were not read, for lack of room in memory");
    if (left > 0 || unread) throw new Error(`${left} payable addresses were left undone${unread ? ", and some payments unread" : ""}: see above`);
  }

  /**
   * One bounded amount of work. A step that fails does not prevent the next:
   * known addresses are triggered even if events cannot be read.
   *
   * @returns whether something is left to do now
   * @throws the first error of the network
   */
  async round(): Promise<boolean> {
    this.#lines = new Map();
    // Without it nothing is certain, not even the time.
    const { oldest, latest, time } = await this.#chain.range();
    this.#oldest = oldest;
    this.#latest = latest;
    this.#ahead = this.#clock.now() - time;
    const errors: unknown[] = [];
    for (const step of [() => this.#restoreFees(), () => this.#readLive(), () => this.#readPast(), () => this.#search(), () => this.#trigger()]) {
      try {
        if (!this.#stopped) await step();
      } catch (error) {
        errors.push(error);
      }
    }
    for (const [kind, count] of this.#lines) if (count > MAX_LINES) this.#log(`${count - MAX_LINES} more: ${kind}`);
    if (errors.length > 0) throw errors[0];
    return this.#busy();
  }

  #busy(): boolean {
    const now = this.#now();
    if (this.#queue.values().some(({ due }) => due <= now)) return true;
    // Without room, payments wait: reading on would only repeat requests.
    if (this.#queue.room() === 0) return false;
    const { inbox, blocks } = this.#past;
    if (this.#missed && now >= this.#nextReplay) return true;
    return inbox.length + blocks.length + this.#live!.inbox.length > 0 || this.#live!.through < this.#latest;
  }

  /** Spends nothing before it knows what was already spent today. */
  async #restoreFees(): Promise<void> {
    if (this.#feesKnown) return;
    this.#budget.restore(await this.#chain.fees(this.#budget.since));
    this.#feesKnown = true;
    this.#log(`fees of the last 24 h, read from the chain: ${units(this.#budget.spent)} of ${units(this.#budget.limits.total)} XLM`);
  }

  // ---------------------------------------------------------------- payments

  async #readLive(): Promise<void> {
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

  async #readPast(): Promise<void> {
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
        return !known && !this.#foreign.has(payment.address);
      });
      const holdings = fresh.length > 0 ? await this.#chain.holdings(fresh) : [];
      // Removed only now: an error leaves them for the next round.
      inbox.splice(0, batch.length);
      const entries: Paid[] = [];
      fresh.forEach((payment, index) => {
        const { balance, foreign, call } = holdings[index]!;
        if (foreign) return this.#remember(payment.address);
        if (balance === 0n) return;
        const entry = this.#newEntry(payment, balance);
        if (entry.worth < this.#policy.minWorth) return void this.#unknown.small++;
        if (!call) entry.search = { floor: 0 };
        else if (!this.#adopt(entry, call)) return;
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
        else this.#say("set aside to make room", `${address}: read again within hours, anyone can trigger it meanwhile`);
      }
    }
  }

  #newEntry({ address, token, ledger }: Received, balance: bigint): Paid {
    return { address, token, ledger, pinned: false, balance, worth: this.#worth(token, balance), due: this.#now(), tried: false, waiting: false, failures: 0 };
  }

  #remember(address: string): void {
    this.#foreign.add(address);
    if (this.#foreign.size > MAX_FOREIGN) this.#foreign.delete(this.#foreign.values().next().value!);
  }

  /** @returns false when the watcher has nothing to do for this call */
  #adopt(entry: Paid, call: Call): boolean {
    const { targets } = this.#policy;
    if (call.token !== entry.token) return false;
    if (targets && !call.steps.every(({ to }) => targets.has(to))) return false;
    entry.call = call;
    delete entry.search;
    entry.due = this.#now();
    entry.tried = false;
    entry.failures = 0;
    return true;
  }

  // ----------------------------------------------------------- announcements

  /** Looks for the calls of paid addresses, recent ledgers first. */
  async #search(): Promise<void> {
    for (let request = 0; request < LOOKUPS && !this.#stopped; request++) {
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
        if (call === null || (call && !this.#adopt(entry, call))) this.#queue.remove(entry);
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
    if (search.floor === 0) this.#unknown.silent++;
    // The address may be announced later, or not be a Sendrun address at all: it
    // must not stay in memory for that, and is read again with the past.
    if (entry.failures === MAX_SEARCHES) {
      this.#queue.remove(entry);
      this.#missed = true;
      return;
    }
    entry.search = { floor: search.top + 1 };
    this.#later(entry);
  }

  // ---------------------------------------------------------------- triggers

  async #trigger(): Promise<void> {
    if (!this.#feesKnown) return;
    const now = this.#now();
    const due = this.#queue.values().filter((entry): entry is Paid & { call: Call } => !!entry.call && entry.due <= now);
    if (due.length === 0) return;
    const fresh = due.filter(({ tried }) => !tried);
    // The best paid, the oldest and the retries each have their share.
    const picked = pick([byWorth(fresh), byDue(fresh), byDue(due.filter(({ tried }) => tried))], TRIES) as typeof due;
    const holdings = await this.#chain.holdings(picked);
    const funded = picked.filter((entry, index) => this.#refresh(entry, holdings[index]!.balance));

    const ready: { entry: Paid & { call: Call }; attempt: Attempt }[] = [];
    let trouble = 0;
    for (let index = 0; index < funded.length; index += WIDTH) {
      const group = funded.slice(index, index + WIDTH);
      const attempts = await Promise.all(group.map((entry) => this.#prepare(entry)));
      attempts.forEach((attempt, position) => {
        if (attempt === "trouble") trouble++;
        else if (attempt) {
          trouble = 0;
          ready.push({ entry: group[position]!, attempt });
        }
      });
      if (trouble >= MAX_TROUBLE) trouble = await this.#checkServer();
    }

    for (const [index, { entry, attempt }] of ready.entries()) {
      if (this.#stopped) return;
      // Every transaction uses the account's next number, and the chain may
      // have moved: only the first simulation is still good.
      const current = index === 0 ? attempt : await this.#prepare(entry);
      if (current === "trouble") trouble++;
      else if (current && !(await this.#send(entry, current))) trouble++;
      if (trouble >= MAX_TROUBLE) trouble = await this.#checkServer();
    }
  }

  /**
   * After several failures in a row, tells a server that is down, which ends
   * the round, from addresses that make it fail, which must not stop the others.
   *
   * @returns the new count of failures
   * @throws SendrunError `NETWORK`
   */
  async #checkServer(): Promise<number> {
    await this.#chain.range();
    return 0;
  }

  /** @returns false when there is nothing to do at this address now */
  #refresh(entry: Paid, balance: bigint): boolean {
    this.#hold(entry, balance);
    if (balance === 0n) return this.#release(entry);
    if (entry.worth >= this.#policy.minWorth) return true;
    this.#say("payment too small to be worth a fee", `${entry.address} holds ${units(balance)}`);
    return this.#release(entry);
  }

  /** Nothing left to do: a new payment brings the address back. */
  #release(entry: Paid): false {
    delete entry.undone;
    if (entry.pinned) Object.assign(entry, { due: this.#now() + HOUR, waiting: true, tried: true });
    else this.#queue.remove(entry);
    return false;
  }

  /** Simulates, and decides what to do of a call that cannot run now. */
  async #prepare(entry: Paid & { call: Call }): Promise<Attempt | "trouble" | undefined> {
    delete entry.undone;
    try {
      const attempt = await this.#chain.prepare(entry.call);
      return this.#affordable(entry, attempt) ? attempt : undefined;
    } catch (error) {
      const code = error instanceof SendrunError ? error.code : undefined;
      if (code === "NOTHING_RECEIVED") {
        this.#release(entry);
      } else if (code === "NOT_ENOUGH") {
        this.#say("partial payment", `${entry.address} holds ${units(entry.balance)} of ${units(entry.call.amount)}: waits for the rest, or for the date`);
        this.#waitForDate(entry);
      } else if (code === "NETWORK" || code === undefined) {
        // Probably the server, but a call can also be made to break it.
        this.#say("no answer", `${entry.address}: ${plain(error)}`);
        this.#retry(entry);
        return "trouble";
      } else {
        this.#say("cannot run now", `${entry.address}: ${plain(error)}`);
        this.#later(entry);
      }
      return undefined;
    }
  }

  /** Compares a fee with the money it moves, then with the budgets. */
  #affordable(entry: Paid & { call: Call }, { fee, outcome }: Attempt): boolean {
    const { maxFee, maxShare } = this.#policy;
    // A permanent address can run many times on one payment: only what each run
    // is sure to spend counts.
    const moved = outcome === "refunded" || spendsAll(entry.call) ? entry.worth : Math.min(entry.worth, this.#worth(entry.token, entry.call.amount));
    if (fee > maxFee || Number(fee) > moved * maxShare) {
      this.#say("fee too high for what it moves", `${entry.address}: ${units(fee)} XLM; anyone else can trigger it`);
      this.#later(entry);
      return false;
    }
    const block = this.#budget.blocked(this.#expense(entry, fee, outcome));
    if (!block) return true;
    this.#report(block);
    entry.due = this.#beforeDate(entry, Math.max(block.until, this.#now() + INTERVAL));
    entry.undone = "budget";
    // Nobody is to blame for the total: the address keeps its place.
    entry.tried ||= block.limit !== "total";
    return false;
  }

  #expense(entry: Paid & { call: Call }, fee: bigint, outcome: Attempt["outcome"]) {
    return { fee, outcome, address: entry.address, target: targetOf(entry.call) };
  }

  /** @returns false when the network did not take the transaction */
  async #send(entry: Paid & { call: Call }, attempt: Attempt): Promise<boolean> {
    const before = entry.worth;
    // Booked at its highest before anything is sent.
    const settle = this.#budget.book(this.#expense(entry, attempt.fee, attempt.outcome));
    const receipt = await attempt.send();
    entry.tried = true;
    if (receipt.status === "dropped") {
      settle(0n);
      this.#say("not taken by the network", `${entry.address}: ${receipt.reason}`);
      this.#retry(entry);
      return false;
    }
    if (receipt.status === "unknown") {
      this.#log(`no news of a transaction for ${entry.address}, its state will tell: ${txLink(receipt.hash)}`);
      this.#retry(entry);
      return false;
    }
    settle(receipt.fee);

    if (receipt.status === "done") {
      const what = receipt.outcome === "ran" ? "call made" : "refunded";
      this.#log(`${what}: ${entry.address}, fee ${units(receipt.fee)} XLM, ${txLink(receipt.hash)}`);
    }
    await this.#followUp(entry, attempt.outcome, receipt, before);
    return true;
  }

  /** Reads where the address stands after a transaction, ours or another's. */
  async #followUp(entry: Paid & { call: Call }, expected: Outcome, receipt: { status: "done" | "failed"; hash: string; fee: bigint }, before: number): Promise<void> {
    const failed = receipt.status === "failed";
    try {
      const { status, balance } = await this.#chain.state(entry.call);
      this.#hold(entry, balance);
      if (failed) {
        const raced = (status === "done" && expected === "ran") || entry.worth < before;
        this.#log(
          raced
            ? `someone else triggered ${entry.address} first, fee ${units(receipt.fee)} XLM: ${txLink(receipt.hash)}`
            : `failed on the network, to be simulated again: ${entry.address}, fee ${units(receipt.fee)} XLM, ${txLink(receipt.hash)}`,
        );
      }
      if (balance === 0n) return void this.#release(entry);
      // An address whose runs move next to nothing would cost forever.
      const useful = !failed && Number(receipt.fee) <= (before - entry.worth) * this.#policy.maxShare;
      if (!useful) return this.#retry(entry, HOUR);
      entry.failures = 0;
      if (status === "open") this.#waitForDate(entry);
      // An excess that could not be delivered with the call.
      else if (status === "done") this.#later(entry);
      // Ready again, after those not tried yet.
      else entry.due = this.#now();
    } catch (error) {
      this.#say("no answer", `${entry.address}: ${plain(error)}`);
      this.#retry(entry);
    }
  }

  // ------------------------------------------------------------------- tools

  /**
   * The time, in milliseconds, by the ledgers: they decide of dates, and a local
   * clock that is wrong would give a new budget.
   */
  #now(): number {
    return this.#clock.now() - this.#ahead;
  }

  /** Waits longer after each failure, `longest` at most. */
  #later(entry: Paid, longest = HOUR): void {
    entry.tried = true;
    entry.due = this.#beforeDate(entry, this.#now() + Math.min(longest, FIRST_DELAY * 2 ** Math.min(entry.failures++, 20)));
  }

  /** The same after an error that may pass: the work is not done. */
  #retry(entry: Paid, longest = TROUBLE_DELAY): void {
    this.#later(entry, longest);
    entry.undone = "retry";
  }

  /** Never waits past the date: from then on the money can be refunded. */
  #beforeDate(entry: Paid, due: number): number {
    const date = dateOf(entry);
    return date > this.#now() ? Math.min(due, date) : due;
  }

  #waitForDate(entry: Paid): void {
    const date = dateOf(entry);
    // Only the network does not know yet that the date has passed.
    if (date <= this.#now()) return this.#retry(entry);
    Object.assign(entry, { tried: true, waiting: true, due: date });
    // Without a date, only a payment can change anything: it will be seen.
    if (date === Infinity && !entry.pinned) this.#queue.remove(entry);
    if (entry.pinned) entry.due = Math.min(date, this.#now() + HOUR);
  }

  /** Once all is read, then every hour if there is something new. */
  #summarize(): void {
    const { small, silent } = this.#unknown;
    const now = this.#now();
    if (small + silent === 0 || now < this.#nextSummary) return;
    this.#log(`other paid addresses, mostly unrelated to Sendrun: ${silent} without an announced call, ${small} worth too little. If one is yours, give its call with --call`);
    this.#unknown = { small: 0, silent: 0 };
    this.#nextSummary = now + HOUR;
  }

  #report({ limit, subject, until }: Block): void {
    const key = `${limit} ${subject ?? ""}`;
    const now = this.#now();
    for (const [name, end] of this.#reported) if (end <= now) this.#reported.delete(name);
    if (this.#reported.has(key)) return;
    this.#reported.set(key, until);
    const what = { total: "the budget", refunds: "the budget for refunds", target: `the budget of target ${subject}`, address: `the budget of address ${subject}` }[limit];
    this.#log(`${what} is spent for now: still watching, spending again from ${new Date(until).toISOString()}. Anyone else can trigger meanwhile`);
  }

  /** Repeated messages are counted beyond the first ones of a round. */
  #say(kind: string, line: string): void {
    const count = (this.#lines.get(kind) ?? 0) + 1;
    this.#lines.set(kind, count);
    if (count <= MAX_LINES) this.#log(`${kind}: ${line}`);
  }

  /** Classic assets have 7 decimals, like XLM. */
  #worth(token: string, balance: bigint): number {
    return Number(balance) * (this.#policy.tokens.get(token) ?? 0);
  }

  #hold(entry: Paid, balance: bigint): void {
    entry.balance = balance;
    entry.worth = this.#worth(entry.token, balance);
  }
}

const blockOf = (ledger: number): number => Math.floor(ledger / LOOKUP_LEDGERS);
const byDue = <T extends Paid>(entries: readonly T[]): T[] => entries.toSorted((a, b) => a.due - b.due);
const byWorth = <T extends Paid>(entries: readonly T[]): T[] => entries.toSorted((a, b) => b.worth - a.worth);
const distinct = (payments: readonly Received[]): Received[] => [...new Map(payments.map((payment) => [`${payment.address}:${payment.token}`, payment])).values()];

/** Just after the last second of the call, in milliseconds. */
function dateOf({ call }: Paid): number {
  const date = Number(call?.until ?? 0n) * 1_000 + 10_000;
  // Beyond what a date can hold: `NO_END`, or as good as.
  return date > 8.64e15 ? Infinity : date;
}

const usesAll = (arg: Arg): boolean => arg.kind === "all" || (arg.kind === "list" && arg.items.some(usesAll));
const spendsAll = (call: Call): boolean => call.steps.some(({ args }) => args.some(usesAll));
