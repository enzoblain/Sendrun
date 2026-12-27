import { deriveAddress, SendrunError, type Call, type CallState, type ContractInterface, type Verification } from "sendrun";
import { readHistory, type Happening } from "../history.ts";
import { sendrun, TOKENS } from "../network.ts";
import { isPossible, standing, type Standing } from "../standing.ts";
import { isKnownToken, strangerName, type Unit } from "../text.ts";
import { invoiceOf } from "./call.ts";

/** Money in another token is looked for once in so many readings. */
const STRAY_EVERY = 4;
/** More digits than any amount of the network has: such a token is not honest. */
const MOST_DECIMALS = 38;

/** Money in another token than the payment. */
export interface Stray {
  readonly token: Unit;
  readonly balance: bigint;
}

/**
 * What the network last answered about an address. Nothing here is drawn: the
 * page does it.
 */
export class Reading {
  readonly call: Call;
  /** Computed here. Undefined for a call that the factory refuses: it must not be paid. */
  readonly address: string | undefined;
  readonly #onFalse: (what: string, reason: string) => void;
  token: Unit | undefined;
  /** Name that an unknown token gives itself. */
  claimed = "";
  state: CallState | undefined;
  /** The server gave an answer that cannot be true: nothing it says counts. */
  distrusted = false;
  strays: readonly Stray[] = [];
  #readings = 0;
  interfaces = new Map<string, ContractInterface>();
  history: readonly Happening[] = [];
  /**
   * The history lacks its most recent part, or all of it, which may hold the
   * last call of a permanent address.
   */
  historyCut = false;
  /** The server did not answer: unlike too many events, that can pass. */
  #historyFailed = false;
  /** Readings of the history that have not ended. */
  #tracing = 0;
  /** Transaction that made the call of a permanent address from this page. */
  ranHere: string | undefined;
  /**
   * A permanent address looks the same before a payment and after the call:
   * only its history tells, and nothing is offered before it is read.
   */
  unexplained: boolean;
  /** Money left a permanent address, for a reason the history may not give. */
  emptied = false;
  /** This page saw a one-time address lose its money without its call: only a refund does that. */
  #refunded = false;

  /** @param onFalse told once an answer cannot be true, with what and why */
  constructor(call: Call, onFalse: (what: string, reason: string) => void) {
    this.call = call;
    try {
      this.address = deriveAddress(call, sendrun.network);
    } catch {
      // The check says why.
    }
    this.#onFalse = onFalse;
    this.unexplained = !call.once;
  }

  /** How to count a token. One that does not say so honestly is counted raw. */
  async readUnit(address: string): Promise<Unit> {
    const known = TOKENS.find((token) => token.address === address);
    if (known) return known;
    try {
      const { symbol, decimals } = await sendrun.readToken(address);
      this.claimed = strangerName(symbol);
      if (Number.isInteger(decimals) && decimals >= 0 && decimals <= MOST_DECIMALS) return { address, symbol: this.claimed, decimals };
    } catch {
      // Raw units are still exact.
    }
    return { address, symbol: this.claimed, decimals: 0, raw: true };
  }

  /** What is still to pay, undefined if more money would only come back. */
  owed(): bigint | undefined {
    return this.state && standing(this.call, this.state, this.token!).toPay;
  }

  /**
   * Transaction of the last call, unless the address was paid in full after it.
   * A part of a payment does not count: anyone can send one unit, and must not
   * hide the call from whoever could pay a second time.
   */
  lastRun(): string | undefined {
    // The last call read is not the last one made.
    if (this.historyCut) return this.ranHere;
    if (this.state?.status === "open") return this.history.findLast(({ kind }) => kind === "ran")?.hash ?? this.ranHere;
    const last = this.history.findLast(({ kind }) => kind !== "refunded");
    if (last?.kind === "ran") return last.hash;
    return this.history.some(({ hash }) => hash === this.ranHere) ? undefined : this.ranHere;
  }

  /** True once the money of a one-time call is known to have gone back, and none came since. */
  get wentBack(): boolean {
    if (!this.call.once || this.state?.status === "done" || this.state?.balance !== 0n) return false;
    return this.#refunded || this.history.some(({ kind, stray }) => kind === "refunded" && !stray);
  }

  /** What the visitor came for. The sample contract takes any token: only real money pays an invoice. */
  headline({ tone, title }: Standing): string {
    if (this.state!.status === "open" && this.lastRun() !== undefined) return "Call made";
    const invoice = invoiceOf(this.call);
    return tone === "done" && this.state!.balance === 0n && invoice !== undefined && isKnownToken(this.call.token) ? `Invoice ${invoice} is paid` : title;
  }

  /** @throws SendrunError `NETWORK` if the answer cannot be true: the page then stops */
  async fetchState(): Promise<CallState> {
    const state = await sendrun.readState(this.call);
    if (this.isFalse(state)) throw new SendrunError("NETWORK", "The server gave an impossible answer");
    return state;
  }

  /** What is paid depends on this state: the link alone tells if it can be true. */
  isFalse(state: CallState): boolean {
    if (state.address !== this.address) {
      this.#onFalse("a wrong address", `It gives ${state.address} for this call instead of ${this.address}, computed on this page from the link.`);
    } else if (!isPossible(this.call, state)) {
      this.#onFalse("an impossible balance", `It says that the address is "${state.status}" and holds ${state.balance} raw units, for a call of ${this.call.amount}.`);
    } else return false;
    return true;
  }

  /** Such a server lies or is broken: nothing is read from it any more. */
  distrust(): void {
    this.distrusted = true;
    this.state = undefined;
  }

  /** Looks for XLM or USDC sent by mistake to an address that expects another token. */
  async readStrays(): Promise<void> {
    if (this.address === undefined || this.#readings++ % STRAY_EVERY !== 0) return;
    const address = this.address;
    const others = TOKENS.filter((token) => token.address !== this.call.token);
    const found = await Promise.all(
      others.map(async (token): Promise<Stray> => {
        // Without an answer, what was known stays.
        const known = () => this.strays.find((stray) => stray.token === token)?.balance ?? 0n;
        return { token, balance: await sendrun.readBalance(token.address, address).catch(known) };
      }),
    );
    this.strays = found.filter(({ balance }) => balance > 0n);
  }

  /** The next reading looks for other tokens, whatever the last ones did. */
  readStraysNext(): void {
    this.#readings = 0;
  }

  /**
   * Keeps a new state.
   *
   * @param acting a transaction of this page explains what moved
   * @returns true if something moved since the last one
   */
  take(state: CallState, acting: boolean): boolean {
    const before = this.state;
    this.state = state;
    if (!before || (before.balance === state.balance && before.status === state.status)) return false;
    if (this.call.once) this.#refunded ||= before.balance > 0n && state.balance === 0n && state.status !== "done";
    else {
      const left = state.balance < before.balance && !acting;
      // Part of a payment explains nothing either.
      this.emptied = left || (this.emptied && state.status === "open");
      this.unexplained = left;
    }
    return true;
  }

  /**
   * Transactions to link to.
   *
   * @returns `explained` if a change was waiting for them, `news` if they hold
   * a call or a payment that was not known, or can no longer tell
   */
  async readTraces(): Promise<{ readonly explained: boolean; readonly news: boolean }> {
    this.#tracing++;
    const history = await readHistory(this.call, this.address!).catch(() => undefined);
    this.#tracing--;
    const cut = history?.cut ?? (this.historyCut || !this.call.once);
    const known = new Set(this.historyCut ? [] : this.history.map(({ kind, hash }) => kind + hash));
    const news = cut ? !this.historyCut : (history?.happenings.some(({ kind, hash }) => kind !== "refunded" && hash !== this.ranHere && !known.has(kind + hash)) ?? false);
    if (history) this.history = history.happenings;
    this.historyCut = cut;
    this.#historyFailed = cut && (history?.failed ?? true);
    const explained = this.unexplained;
    this.unexplained = false;
    return { explained, news };
  }

  /** True if the last reading of the history failed, and no other one runs. */
  get canRetryTraces(): boolean {
    return this.#historyFailed && this.#tracing === 0;
  }

  /** Reads the interfaces that give the arguments their names. */
  async nameArguments(review: Verification): Promise<void> {
    const [first] = this.call.steps;
    if (review.interface && first) this.interfaces.set(first.to, review.interface);
    const others = this.call.steps.flatMap((step) => [step.to, ...step.auth.map(({ to }) => to)]).filter((to) => !this.interfaces.has(to));
    await Promise.all(
      [...new Set(others)].map(async (to) => {
        const found = await sendrun.readInterface(to).catch(() => undefined);
        if (found) this.interfaces.set(to, found);
      }),
    );
  }
}
