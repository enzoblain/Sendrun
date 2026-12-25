import { Account, Asset, contract, Contract, rpc, scValToNative, StrKey, TransactionBuilder, xdr, type Transaction } from "@stellar/stellar-sdk";
import { formatAmount } from "./amounts.ts";
import {
  allArgs,
  callFromLink,
  callToScVal,
  computeAddress,
  decodeCall,
  deriveAddress,
  encodeCall,
  findInvalid,
  MAX_AMOUNT,
  MAX_WAIT_SECONDS,
  randomSalt,
  unixTime,
  type Arg,
  type Call,
  type Step,
} from "./call.ts";
import { CONTRACT_ERRORS, SendrunError, type Finding, type RefusalCode, type UncheckedCode, type WarningCode } from "./errors.ts";
import { authorizesOnly, callKey, called, generalize, inspect, inspectRehearsal, readFailure, type AuthorizedCall, type Inspection, type PlainCall } from "./inspect.ts";
import { ALL, ContractInterface, fillArgs } from "./interface.ts";
import type { KnownToken, Network } from "./network.ts";
import { addressValue, amountValue, mentions, visibleText } from "./values.ts";

/** Where a call stands, read from the factory. */
export interface CallState {
  readonly address: string;
  /**
   * `open`: waiting for money. `ready`: enough was received, anyone can trigger
   * it. `done`: the one-time call was made. `expired`: the date has passed.
   */
  readonly status: "open" | "ready" | "done" | "expired";
  readonly balance: bigint;
}

export interface Token extends KnownToken {
  /**
   * False for a token the SDK does not know: its symbol is whatever its author
   * chose, "USDC" included.
   */
  readonly known: boolean;
}

/** What to build a call from. */
export interface CallRequest {
  /** Contract to call, C... */
  readonly target: string;
  readonly func: string;
  /** By name. Use `PAYER` where the target expects the payer. */
  readonly args: Readonly<Record<string, unknown>>;
  readonly token: string;
  /**
   * In the token's smallest unit. One-time call: exactly what the target takes.
   * Permanent address: what each run takes, at least with `ALL`.
   */
  readonly amount: bigint;
  /** Last second at which the call can run, in Unix time; `NO_END` for never. */
  readonly until: bigint;
  /** Receives every refund: the payer's own address. */
  readonly refund: string;
  /** False for a permanent address. Default true. */
  readonly once?: boolean;
  /** Default random. `saltFromReference` makes a lost call possible to rebuild. */
  readonly salt?: Uint8Array;
}

/**
 * The answer about a call.
 *
 * - `accepted`: it was simulated and does what it announces.
 * - `refused`: do not pay, `problems` says why.
 * - `unchecked`: the SDK cannot tell, `problems` says why. Do not present it as
 *   dangerous, nor as safe.
 */
export type Verdict = "accepted" | "refused" | "unchecked";

interface Review {
  readonly verdict: Verdict;
  /** Empty when accepted. */
  readonly problems: readonly Finding<RefusalCode | UncheckedCode>[];
  /** To show in every case. */
  readonly warnings: readonly Finding<WarningCode>[];
}

/** A call with its address. Save or share `encoded` before showing `address`. */
export interface PreparedCall {
  readonly call: Call;
  readonly address: string;
  /** The full call as text. Without it, the money can be neither used nor refunded. */
  readonly encoded: string;
  /** Open, or already funded for a permanent address. */
  readonly state: CallState;
}

/** The call is only there when accepted, so that no other address gets shown. */
export type Preparation =
  | (Review & { readonly verdict: "accepted" } & PreparedCall)
  | (Review & { readonly verdict: "refused" | "unchecked" });

/** The call is there, whatever the verdict, as soon as it could be read. */
export interface Verification extends Review {
  readonly call?: Call;
  readonly address?: string;
  readonly state?: CallState;
  /** Interface of the first step's contract, to name arguments. */
  readonly interface?: ContractInterface;
}

export interface VerifyOptions {
  /** Address shown to the payer, if there is one to compare with. */
  readonly address?: string;
  /** The payer's own address: the call is refused if refunds go elsewhere. */
  readonly refund?: string;
  /** Contracts the payer trusts. Any other gives the `UNKNOWN_TARGET` warning. */
  readonly knownTargets?: readonly string[];
}

/** A transaction ready to sign. */
export interface Prepared {
  readonly transaction: Transaction;
  /** The most it can cost to whoever sends it, in stroops. */
  readonly fee: bigint;
}

export type Outcome = "ran" | "refunded";

export interface SendrunOptions {
  /** Your own RPC server. Default: the network's public one. */
  readonly server?: rpc.Server;
  /** Fee offered on top of the resources, in stroops. Default 1000. */
  readonly inclusionFee?: bigint;
  /** Current Unix time in seconds, for tests. */
  readonly now?: () => bigint;
}

const STATUS = ["open", "ready", "done", "expired"] as const;
/** Source of read-only simulations: the account whose key is all zeros. */
const NOBODY = StrKey.encodeEd25519PublicKey(new Uint8Array(32));

/** Builds, checks and follows Sendrun calls on one network. */
export class Sendrun {
  readonly network: Network;
  readonly server: rpc.Server;
  readonly #fee: string;
  readonly #now: () => bigint;

  constructor(network: Network, options: SendrunOptions = {}) {
    this.network = network;
    this.server = options.server ?? new rpc.Server(network.rpcUrl);
    this.#fee = (options.inclusionFee ?? 1_000n).toString();
    this.#now = options.now ?? unixTime;
  }

  /**
   * Builds the full call and its address from a contract function: reads the
   * contract's interface, simulates the call, works out the authorizations it
   * needs, and refuses targets that would fail or lose the money. Also refuses
   * an address already used: the same request gives the same address.
   *
   * Never throws for something wrong with the request or the network: see
   * `verdict`.
   */
  async prepareCall(request: CallRequest): Promise<Preparation> {
    return this.#guard(async () => {
      const once = request.once ?? true;
      const draft: Call = {
        token: request.token,
        amount: request.amount,
        steps: [{ to: request.target, func: request.func, args: [], auth: [] }],
        once,
        until: request.until,
        refund: request.refund,
        salt: request.salt ?? randomSalt(),
      };
      const early = this.#checkTerms(draft);
      if (early) return refused(early);
      if (once && Object.values(request.args).includes(ALL)) {
        return refused({ code: "OPEN_AMOUNT", message: "A one-time call cannot use everything received as an amount: give it the exact amount" });
      }

      const target = await this.readInterface(request.target);
      const step = { to: request.target, func: request.func, args: target.toArgs(request.func, request.args) };
      const study = await this.#study({ ...draft, steps: [{ ...step, auth: [] }] });
      const warnings = [...typeWarnings(target, step.func, step.args), ...study.warnings, ...(await this.#termWarnings(draft))];
      const problems: Finding<RefusalCode | UncheckedCode>[] = [...study.problems];
      if (problems.length === 0 && !study.auth) {
        problems.push({
          code: "INEXPRESSIBLE",
          message: "The target needs an authorization computed from the amount received, or with the payer inside a structure: an address cannot fill it in",
        });
      }
      if (problems.length > 0) return conclude(problems, warnings);

      const call: Call = { ...draft, steps: [{ ...step, auth: study.auth! }] };
      const invalid = this.#checkTerms(call);
      if (invalid) return refused(invalid, warnings);
      const state = await this.#confirmedState(call);
      const used = stateProblem(call, state);
      if (used) return refused(used, warnings);
      const rehearsal = await this.#rehearse(call, state, study.payer!);
      addNew(warnings, rehearsal.warnings);
      if (rehearsal.problems.length > 0) return conclude(rehearsal.problems, warnings);
      return { verdict: "accepted", problems: [], warnings, call, address: state.address, encoded: encodeCall(call), state };
    });
  }

  /**
   * Checks a call received from someone else, before paying: simulates it
   * again, requires exactly the authorizations it needs, and reads where its
   * address stands.
   *
   * It cannot know whether the call is the payer's own invoice: show the
   * contract, the function, the arguments with their types (`describeSteps`)
   * and the refund address.
   *
   * @param source the call, its encoded text, or a payment link
   */
  async verifyCall(source: Call | string | URL, options: VerifyOptions = {}): Promise<Verification> {
    const known: { call?: Call; address?: string; state?: CallState; interface?: ContractInterface } = {};
    const review = await this.#guard(async () => {
      const call = readSource(source);
      known.call = call;
      const invalid = this.#checkTerms(call);
      if (invalid) return refused(invalid);
      const address = deriveAddress(call, this.network, this.#now());
      known.address = address;
      if (options.address !== undefined && options.address !== address) {
        return refused({ code: "ADDRESS_MISMATCH", message: `This call belongs to ${address}, not to ${options.address}` });
      }

      const problems: Finding<RefusalCode | UncheckedCode>[] = [];
      const warnings: Finding<WarningCode>[] = [];
      if (options.refund === undefined) {
        warnings.push({ code: "REFUND_NOT_CONFIRMED", message: `If the call fails, the money goes to ${call.refund}. Pay only if this address is yours` });
      } else if (options.refund !== call.refund) {
        problems.push({ code: "REFUND_MISMATCH", message: `If the call fails, the money goes to ${call.refund}, not to you` });
      }
      for (const to of new Set(call.steps.map((step) => step.to))) {
        if (!options.knownTargets?.includes(to)) {
          warnings.push({ code: "UNKNOWN_TARGET", message: `Nothing tells who is behind the contract ${to}: check that it is the one you want to pay` });
        }
      }
      if (!call.once) {
        warnings.push({ code: "PERMANENT", message: "This address can run its call again each time it holds enough, and its refund address can empty it at any time" });
      }

      const state = await this.#confirmedState(call);
      known.state = state;
      const used = stateProblem(call, state);
      if (used) problems.push(used);

      for (const { to, func, args } of call.steps) {
        const target = await this.#interfaceOrWarning(to, warnings);
        if (!target) continue;
        if (to === call.steps[0]!.to) known.interface = target;
        warnings.push(...typeWarnings(target, func, args));
      }
      warnings.push(...(await this.#termWarnings(call)));
      // A call already made may well fail now: nothing to learn from it.
      if (state.status === "open" || state.status === "ready") {
        const study = await this.#study(call);
        problems.push(...study.problems, ...study.authProblems);
        warnings.push(...study.warnings);
        if (problems.length === 0 && study.payer) {
          const rehearsal = await this.#rehearse(call, state, study.payer);
          problems.push(...rehearsal.problems);
          addNew(warnings, rehearsal.warnings);
        }
      }
      return conclude(problems, warnings);
    });
    return { ...review, ...known };
  }

  /**
   * Reads what a contract can be called with. Works for token contracts too.
   *
   * @throws SendrunError `NO_CONTRACT` or `NETWORK`
   */
  async readInterface(target: string): Promise<ContractInterface> {
    if (!StrKey.isValidContract(target)) throw new SendrunError("NO_CONTRACT", `"${target}" is not a contract address (C...)`);
    const { passphrase: networkPassphrase, rpcUrl } = this.network;
    try {
      const client = await ask(() => contract.Client.from({ contractId: target, networkPassphrase, rpcUrl, server: this.server }));
      return new ContractInterface(client.spec);
    } catch (error) {
      if (!(error instanceof SendrunError && isMissing(error.cause))) throw error;
      throw new SendrunError("NO_CONTRACT", `There is no contract at ${target} on this network`, { cause: error.cause });
    }
  }

  /**
   * Where a call stands, from the factory itself.
   *
   * @throws SendrunError with the factory's reason, or `NETWORK`
   */
  async readState(call: Call): Promise<CallState> {
    const value = await this.#view(this.network.factory, "state", [callToScVal(call)]);
    const { at, status, balance } = scValToNative(value) as { at: string; status: number; balance: bigint };
    const name = STATUS[status];
    if (!name) throw new SendrunError("NETWORK", `The factory answered an unknown status: ${status}`);
    return { address: at, status: name, balance };
  }

  /**
   * Symbol and decimals of a token, to display amounts.
   *
   * @throws SendrunError `TARGET_FAILED` if it is not a token, or `NETWORK`
   */
  async readToken(address: string): Promise<Token> {
    const known = Object.values(this.network.tokens).find((token) => token.address === address);
    if (known) return { ...known, known: true };
    const [symbol, decimals] = await Promise.all([this.#view(address, "symbol"), this.#view(address, "decimals")]);
    return { address, symbol: visibleText(String(scValToNative(symbol))), decimals: Number(scValToNative(decimals)), known: false };
  }

  /**
   * What `address` holds of a token.
   *
   * @throws SendrunError `TARGET_FAILED` or `NETWORK`
   */
  async readBalance(token: string, address: string): Promise<bigint> {
    return scValToNative(await this.#view(token, "balance", [addressValue(address)])) as bigint;
  }

  /**
   * The transaction that makes the call or refunds. Anyone can sign and send
   * it. Build it again if it fails: a resubmitted one would fail the same way.
   *
   * @returns also what it would do if it landed now
   * @throws SendrunError `NOTHING_RECEIVED`, `NOT_ENOUGH`, `WRONG_SPEND`,
   * `TARGET_FAILED`, `UNEXPECTED_AUTHORIZATION` or `NETWORK`
   */
  async buildRun(call: Call, source: string): Promise<Prepared & { readonly outcome: Outcome }> {
    const { result, ...prepared } = await this.#build(source, this.network.factory, "run", [callToScVal(call)], undefined, call);
    return { ...prepared, outcome: readOutcome(result) };
  }

  /**
   * The transaction that sends all of a token to the refund address: a partial
   * payment, or another token sent by mistake. The refund address signs and
   * sends it, so it must be an account; a contract has to call the factory
   * itself, see docs/api.md.
   *
   * @param token default: the token of the call
   * @throws SendrunError `NOTHING_RECEIVED`, `READY_TO_RUN`, `TARGET_FAILED`,
   * `INVALID_ARGUMENT`, `UNEXPECTED_AUTHORIZATION` or `NETWORK`
   */
  async buildTake(call: Call, token: string = call.token): Promise<Prepared & { readonly amount: bigint }> {
    if (!StrKey.isValidEd25519PublicKey(call.refund)) {
      throw new SendrunError("INVALID_ARGUMENT", "The refund address is a contract: it must call the factory's `take` itself");
    }
    if (!StrKey.isValidContract(token)) throw new SendrunError("INVALID_ARGUMENT", "The token is not a contract address (C...)");
    const args = [callToScVal(call), addressValue(token)];
    const inside = { to: computeAddress(call, this.network), func: "take", args: [addressValue(token)] };
    const allowed = { to: this.network.factory, func: "take", args, inside };
    const { result, ...prepared } = await this.#build(call.refund, this.network.factory, "take", args, allowed, call);
    return { ...prepared, amount: scValToNative(result) as bigint };
  }

  /**
   * The transaction that publishes the call in an event of the factory, so that
   * watchers find it. Public servers forget events after about seven days: this
   * does not replace saving the call.
   *
   * @throws SendrunError with the factory's reason, or `NETWORK`
   */
  async buildAnnounce(call: Call, source: string): Promise<Prepared> {
    const { transaction, fee } = await this.#build(source, this.network.factory, "announce", [callToScVal(call)], undefined, call);
    return { transaction, fee };
  }

  /**
   * An ordinary token transfer from an account, such as the payment of an
   * address.
   *
   * @throws SendrunError `TARGET_FAILED` if the account cannot pay,
   * `INVALID_ARGUMENT`, `BAD_AMOUNT`, `UNEXPECTED_AUTHORIZATION` or `NETWORK`
   */
  async buildPayment(payment: { token: string; from: string; to: string; amount: bigint }): Promise<Prepared> {
    const { token, from, to, amount } = payment;
    if (!StrKey.isValidContract(token)) throw new SendrunError("INVALID_ARGUMENT", "The token is not a contract address (C...)");
    if (!StrKey.isValidEd25519PublicKey(from)) throw new SendrunError("INVALID_ARGUMENT", "The payment must come from an account (G...)");
    if (!StrKey.isValidContract(to) && !StrKey.isValidEd25519PublicKey(to)) {
      throw new SendrunError("INVALID_ARGUMENT", "The receiver must be an account (G...) or a contract (C...)");
    }
    if (amount <= 0n || amount > MAX_AMOUNT) throw new SendrunError("BAD_AMOUNT", "The amount must be greater than zero");
    const args = [addressValue(from), addressValue(to), amountValue(amount)];
    const { transaction, fee } = await this.#build(from, token, "transfer", args, { to: token, func: "transfer", args });
    return { transaction, fee };
  }

  /**
   * Sends a signed transaction and waits for its result.
   *
   * For a `run`, success only means that the money moved: read `outcome`.
   *
   * @throws SendrunError `TRANSACTION_FAILED`, `TRANSACTION_PENDING` or `NETWORK`
   */
  async submit(transaction: Transaction): Promise<{ readonly hash: string; readonly outcome?: Outcome }> {
    const hash = Array.from(transaction.hash(), (byte) => byte.toString(16).padStart(2, "0")).join("");
    for (let attempt = 0; ; attempt++) {
      const sent = await ask(() => this.server.sendTransaction(transaction));
      if (sent.status === "PENDING" || sent.status === "DUPLICATE") break;
      if (sent.status === "ERROR" || attempt === 5) {
        const reason = sent.errorResult ? `: ${sent.errorResult.result.type}` : "";
        throw new SendrunError("TRANSACTION_FAILED", `The network did not take the transaction${reason}`, { hash });
      }
      await new Promise((resolve) => setTimeout(resolve, 2_000));
    }
    const result = await ask(() => this.server.pollTransaction(hash, { attempts: 60 }));
    if (result.status === rpc.Api.GetTransactionStatus.NOT_FOUND) {
      throw new SendrunError("TRANSACTION_PENDING", "The transaction has no result yet: look it up before sending another", { hash });
    }
    if (result.status === rpc.Api.GetTransactionStatus.FAILED) {
      throw new SendrunError("TRANSACTION_FAILED", "The transaction failed and moved nothing: build it again", { hash });
    }
    const outcome = isRun(transaction, this.network.factory) && result.returnValue ? readOutcome(result.returnValue) : undefined;
    return { hash, ...(outcome && { outcome }) };
  }

  /** Checks made without the network, the N8 rule on lost refunds included. */
  #checkTerms(call: Call): Finding<RefusalCode> | undefined {
    const now = this.#now();
    const invalid = findInvalid(call, now);
    if (invalid) return invalid;
    if (call.until <= now) return EXPIRED;
    if (!call.once && StrKey.isValidContract(call.refund) && call.until - now > MAX_WAIT_SECONDS) {
      return {
        code: "REFUND_LOCKED",
        message:
          "The refund address of this permanent address is a contract. If it cannot sign and the call keeps failing, the money comes back only after the date: set one at most 366 days away, or refund to an account",
      };
    }
    return undefined;
  }

  async #termWarnings(call: Call): Promise<Finding<WarningCode>[]> {
    const warnings: Finding<WarningCode>[] = [];
    if (!Object.values(this.network.tokens).some(({ address }) => address === call.token)) {
      warnings.push({ code: "UNKNOWN_TOKEN", message: `${call.token} is not a token the SDK knows: its name may imitate another one` });
    }
    if (StrKey.isValidContract(call.refund)) {
      warnings.push({ code: "REFUND_IS_CONTRACT", message: "The refund address is a contract: make sure that it can use the money it receives" });
    }
    const issuer = await this.#issuer(call.token);
    const holder = issuer ?? (await this.#xlmHolder(call.token, call.amount));
    if (holder && holder !== call.refund) {
      const transfer = { to: call.token, func: "transfer", args: [addressValue(holder), addressValue(call.refund), amountValue(call.amount)] };
      const simulation = await this.#simulate(holder, transfer);
      if (rpc.Api.isSimulationError(simulation)) {
        warnings.push({
          code: "REFUND_CANNOT_RECEIVE",
          message: `The refund address cannot receive this token now, so refunds would wait: it may need a trustline (${readFailure(simulation).text})`,
        });
      }
    }
    return warnings;
  }

  /**
   * Plays the single step of a call in the name of a public account that has
   * the funds, and compares what it needs with what the call declares.
   *
   * `auth` is undefined if what it needs cannot be written in an address. That
   * account can have rights of its own, above all when it issues the token:
   * nothing is accepted before `#rehearse`.
   */
  async #study(call: Call): Promise<{
    auth?: Step["auth"];
    /** The account that paid in the simulation. */
    payer?: string;
    problems: Finding<RefusalCode | UncheckedCode>[];
    authProblems: Finding<RefusalCode>[];
    warnings: Finding<WarningCode>[];
  }> {
    const cannot = (code: UncheckedCode, message: string) => ({ problems: [{ code, message }], authProblems: [], warnings: [] });
    const [step, ...others] = call.steps;
    if (!step || others.length > 0) return cannot("SEVERAL_STEPS", "The call has several steps, which cannot be simulated together before the address is paid");
    const args = allArgs(call);
    if (args.some(({ kind }) => kind === "held")) return cannot("HELD_BALANCE", "The call uses the balance of another token, unknown before it runs");

    // With an amount left open, two different amounts show which values follow it.
    const open = args.some(({ kind }) => kind === "all");
    const amounts = amountsToTry(call);
    const issuer = await this.#issuer(call.token);
    const payer = issuer ?? (await this.#xlmHolder(call.token, amounts.at(-1)!));
    if (!payer) {
      return call.token === this.#xlm
        ? cannot("NOT_ENOUGH_TEST_FUNDS", "No public account holds enough XLM to simulate this payment")
        : cannot("TOKEN_NOT_CHECKABLE", "This token is not a classic Stellar asset: the SDK has no account to simulate the payment with");
    }
    if (call.refund === payer || args.some((arg) => arg.kind === "is" && mentions(arg.value, payer))) {
      return cannot("CHECKER_IN_CALL", `The call involves ${payer}, the account that simulations are made with, so they would prove nothing`);
    }

    const { symbol, decimals } = await this.readToken(call.token);
    const problems = new Map<string, Finding<RefusalCode | UncheckedCode>>();
    const authProblems = new Map<string, Finding<RefusalCode>>();
    const warnings = new Map<string, Finding<WarningCode>>();
    const trials: { auth: Inspection["auth"]; received: bigint }[] = [];
    for (const received of amounts) {
      const plain = { to: step.to, func: step.func, args: fillArgs(step.args, payer, received) };
      const declared = step.auth.map((sub) => ({ to: sub.to, func: sub.func, args: fillArgs(sub.args, payer, received) }));
      const simulation = await this.#simulate(payer, plain);
      if (rpc.Api.isSimulationError(simulation)) {
        const failure = readFailure(simulation);
        if (payer === issuer && failure.contract === call.token && failure.code === INVALID_ON_ISSUER) {
          // Issuers cannot do everything a holder can, such as burning. Without
          // a contract in between, the rehearsal is enough to tell.
          if (step.to === call.token) return { auth: [], payer, problems: [], authProblems: compareAuth(declared, []), warnings: [] };
          return cannot("CHECKER_REJECTED", `The token refuses the call from its own issuer, the account that simulations are made with; it may accept it from an address: ${failure.text}`);
        }
        const message = failing(failure.text);
        return { problems: [{ code: "CALL_FAILS", message }], authProblems: [], warnings: [] };
      }
      const result = inspect(simulation, {
        call: plain,
        token: call.token,
        payer,
        expected: received,
        show: (amount) => `${formatAmount(amount, decimals)} ${symbol}`,
      });
      for (const problem of [...result.refusals, ...result.unchecked]) problems.set(problem.code, problem);
      for (const warning of result.warnings) warnings.set(warning.code, warning);
      for (const problem of compareAuth(declared, result.auth)) authProblems.set(problem.code, problem);
      trials.push({ auth: result.auth, received });
    }
    const auth = generalize(trials, payer, open);
    return { ...(auth && { auth }), payer, problems: [...problems.values()], authProblems: [...authProblems.values()], warnings: [...warnings.values()] };
  }

  /**
   * Plays the whole call with the real relay as its payer: one simulation in
   * which `funder` pays the address, then the factory triggers it. Whatever the
   * rights of the account used in `#study`, the relay does not have them.
   *
   * With an amount left open, a larger payment is played too: the target may
   * ask for more above a limit.
   */
  async #rehearse(call: Call, state: CallState, funder: string): Promise<Rehearsal> {
    // What is missing from a one-time address: more would be refunded.
    const amounts = call.once ? [call.amount - state.balance] : amountsToTry(call);
    const warnings: Finding<WarningCode>[] = [];
    for (const amount of amounts) {
      const played = await this.#play(call, state.address, funder, amount);
      addNew(warnings, played.warnings);
      if (played.problems.length > 0) return { problems: played.problems, warnings };
    }
    return { problems: [], warnings };
  }

  /** One simulation of `#rehearse`, in which `relay` is paid `amount`. */
  async #play(call: Call, relay: string, funder: string, amount: bigint): Promise<Rehearsal> {
    const problem = (code: RefusalCode | UncheckedCode, message: string) => ({ problems: [{ code, message }], warnings: [] });
    const args = [addressValue(this.network.factory), callToScVal(call), addressValue(relay), addressValue(funder), amountValue(amount)];
    const simulation = await this.#simulate(funder, { to: this.network.rehearsal, func: "play", args });
    if (rpc.Api.isSimulationError(simulation)) {
      // The payment comes first: without it, the call was not even tried.
      if (!called(simulation, this.network.rehearsal)) {
        return problem("NETWORK", `The contract that rehearses calls, ${this.network.rehearsal}, does not work on this network: this says nothing about the call`);
      }
      const { contract: from, code, text } = readFailure(simulation);
      return from === relay && code !== undefined && CONTRACT_ERRORS[code] === "WRONG_SPEND"
        ? problem("WRONG_AMOUNT", "The call does not spend what it announces when an address makes it: it would never run")
        : problem("CALL_FAILS", failing(text));
    }
    if (readOutcome(simulation.result?.retval ?? xdr.ScVal.scvVoid()) !== "ran") return problem("EXPIRED", EXPIRED.message);
    const funding = { to: call.token, func: "transfer", args: [addressValue(funder), addressValue(relay), amountValue(amount)] };
    const { refusals, warnings } = inspectRehearsal(simulation, { relay, token: call.token, funder, funding });
    return { problems: refusals, warnings };
  }

  get #xlm(): string {
    return Asset.native().contractId(this.network.passphrase);
  }

  /**
   * Issuer of a classic asset, which can always pay in it. The name of the
   * token is only trusted if it leads back to the token's own address.
   */
  async #issuer(token: string): Promise<string | undefined> {
    if (token === this.#xlm) return undefined;
    let name: string;
    try {
      name = String(scValToNative(await this.#view(token, "name")));
    } catch (error) {
      if (error instanceof SendrunError && error.code === "TARGET_FAILED") return undefined;
      throw error;
    }
    const [code, issuer, ...rest] = name.split(":");
    if (!code || !issuer || rest.length > 0 || !/^[A-Za-z0-9]{1,12}$/.test(code) || !StrKey.isValidEd25519PublicKey(issuer)) return undefined;
    return new Asset(code, issuer).contractId(this.network.passphrase) === token ? issuer : undefined;
  }

  async #xlmHolder(token: string, amount: bigint): Promise<string | undefined> {
    if (token !== this.#xlm) return undefined;
    for (const holder of this.network.xlmHolders) {
      // Accounts must keep a few XLM of their own.
      if ((await this.readBalance(token, holder)) >= amount + 1_000_000_000n) return holder;
    }
    return undefined;
  }

  /** The factory's own answer, which must give the address computed here. */
  async #confirmedState(call: Call): Promise<CallState> {
    const state = await this.readState(call);
    const address = deriveAddress(call, this.network, this.#now());
    if (state.address !== address) {
      throw new SendrunError("ADDRESS_MISMATCH", `The factory gives ${state.address} for this call, the SDK ${address}: do not pay either`);
    }
    return state;
  }

  async #interfaceOrWarning(target: string, warnings: Finding<WarningCode>[]): Promise<ContractInterface | undefined> {
    try {
      return await this.readInterface(target);
    } catch (error) {
      if (!(error instanceof SendrunError)) throw error;
      if (error.code === "NO_CONTRACT") throw error;
      warnings.push({ code: "TYPES_UNKNOWN", message: `The interface of ${target} cannot be read: the types of the arguments were not compared` });
      return undefined;
    }
  }

  async #view(target: string, func: string, args: xdr.ScVal[] = []): Promise<xdr.ScVal> {
    const simulation = await this.#simulate(NOBODY, { to: target, func, args });
    if (rpc.Api.isSimulationError(simulation)) throw this.#failure(simulation, target);
    return simulation.result?.retval ?? xdr.ScVal.scvVoid();
  }

  async #simulate(source: string, { to, func, args }: PlainCall): Promise<rpc.Api.SimulateTransactionResponse> {
    const transaction = this.#transaction(new Account(source, "0"), to, func, args, 0);
    // Some targets let the token alone ask for the authorization, which only
    // this mode records; the relay can give it.
    return ask(() => this.server.simulateTransaction(transaction, undefined, "record_allow_nonroot"));
  }

  /** @param allowed the only thing that signing may authorize, if anything */
  async #build(source: string, target: string, func: string, args: xdr.ScVal[], allowed: AuthorizedCall | undefined, call?: Call) {
    if (!StrKey.isValidEd25519PublicKey(source)) throw new SendrunError("INVALID_ARGUMENT", "Transactions are sent by an account (G...)");
    let account: Account;
    try {
      account = await this.server.getAccount(source);
    } catch (cause) {
      throw new SendrunError("NETWORK", `The account ${source} cannot be read: it may not exist yet`, { cause });
    }
    const transaction = this.#transaction(account, target, func, args, 120);
    // Records every authorization, so that an unexpected one can be named.
    const simulation = await ask(() => this.server.simulateTransaction(transaction, undefined, "record_allow_nonroot"));
    if (rpc.Api.isSimulationError(simulation)) throw this.#failure(simulation, target, call);
    const ready = rpc.assembleTransaction(transaction, simulation).build();
    const [operation] = ready.operations;
    if (operation?.type !== "invokeHostFunction" || !authorizesOnly(operation.auth ?? [], allowed)) {
      throw new SendrunError(
        "UNEXPECTED_AUTHORIZATION",
        `Signing this transaction would authorize something else than ${allowed ? `"${func}"` : "sending it"}: a contract it calls may be trying to take money`,
      );
    }
    return { transaction: ready, fee: BigInt(ready.fee), result: simulation.result?.retval ?? xdr.ScVal.scvVoid() };
  }

  #transaction(account: Account, target: string, func: string, args: readonly xdr.ScVal[], timeout: number): Transaction {
    return new TransactionBuilder(account, { fee: this.#fee, networkPassphrase: this.network.passphrase })
      .addOperation(new Contract(target).call(func, ...args))
      .setTimeout(timeout)
      .build();
  }

  /** Names an error of Sendrun's own contracts, and only theirs. */
  #failure(simulation: rpc.Api.SimulateTransactionErrorResponse, target: string, call?: Call): SendrunError {
    const { contract: from, code, text } = readFailure(simulation);
    const factory = this.network.factory;
    const relay = call && target === factory ? addressOf(call, this.network) : undefined;
    const name = code !== undefined && from !== undefined && (from === factory || from === relay) ? CONTRACT_ERRORS[code] : undefined;
    return new SendrunError(name ?? "TARGET_FAILED", name ? `${name}: ${text}` : text);
  }

  /** Turns the SDK's own errors into a verdict; anything else is a bug. */
  async #guard<R extends Review>(work: () => Promise<R>): Promise<R | (Review & { verdict: "refused" | "unchecked" })> {
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof SendrunError)) throw error;
      const { code, message } = error;
      if (code === "NETWORK") return { verdict: "unchecked", problems: [{ code, message }], warnings: [] };
      // Only reached when the token or the factory itself fails.
      const reason = code === "TARGET_FAILED" ? "CALL_FAILS" : (code as RefusalCode);
      return { verdict: "refused", problems: [{ code: reason, message }], warnings: [] };
    }
  }
}

/** What playing the whole call shows. */
interface Rehearsal {
  readonly problems: readonly Finding<RefusalCode | UncheckedCode>[];
  readonly warnings: readonly Finding<WarningCode>[];
}

/** Error of a classic asset's contract: "operation invalid on issuer". */
const INVALID_ON_ISSUER = 2;

/** Payments to simulate: two different ones when the amount is left open. */
const amountsToTry = (call: Call): bigint[] =>
  allArgs(call).some(({ kind }) => kind === "all") ? [call.amount, call.amount * 2n + 1n] : [call.amount];

const failing = (reason: string) => `The call fails, so the money would only come back after the date: ${reason}`;

/** Why an address must not be paid, from where it stands. */
function stateProblem(call: Call, { status }: CallState): Finding<RefusalCode> | undefined {
  if (status === "done") return { code: "ALREADY_DONE", message: "This call was already made: more money would only go to the refund address" };
  if (status === "expired") return EXPIRED;
  if (status === "ready" && call.once) return { code: "ALREADY_PAID", message: "This address was already paid in full: anyone can trigger it" };
  return undefined;
}

/** Adds the warnings whose code is not there yet. */
function addNew(warnings: Finding<WarningCode>[], more: readonly Finding<WarningCode>[]): void {
  warnings.push(...more.filter(({ code }) => !warnings.some((warning) => warning.code === code)));
}

const EXPIRED: Finding<RefusalCode> = { code: "EXPIRED", message: "The date has passed: money would only go to the refund address" };

function readSource(source: Call | string | URL): Call {
  if (source instanceof URL) return callFromLink(source);
  if (typeof source !== "string") return source;
  return source.includes("#") ? callFromLink(source) : decodeCall(source.trim());
}

const refused = (problem: Finding<RefusalCode>, warnings: Finding<WarningCode>[] = []) => ({
  verdict: "refused" as const,
  problems: [problem],
  warnings,
});

const UNCHECKED: ReadonlySet<string> = new Set<UncheckedCode>([
  "SEVERAL_STEPS",
  "HELD_BALANCE",
  "TOKEN_NOT_CHECKABLE",
  "NOT_ENOUGH_TEST_FUNDS",
  "USES_ALLOWANCE",
  "CHECKER_IN_CALL",
  "CHECKER_REJECTED",
  "NO_EVENTS",
  "NETWORK",
]);

/** One certain danger is enough to refuse, whatever could not be checked. */
function conclude(problems: readonly Finding<RefusalCode | UncheckedCode>[], warnings: readonly Finding<WarningCode>[]) {
  const verdict = problems.some(({ code }) => !UNCHECKED.has(code)) ? "refused" : problems.length > 0 ? "unchecked" : "accepted";
  return { verdict, problems, warnings } as Review & { verdict: "refused" | "unchecked" };
}

const typeWarnings = (target: ContractInterface, func: string, args: readonly Arg[]): Finding<WarningCode>[] =>
  target.mismatches(func, args).map((message) => ({ code: "TYPE_MISMATCH", message }));

/** Compares two lists of nested calls, whatever their order. */
function compareAuth(declared: readonly PlainCall[], needed: readonly PlainCall[]): Finding<RefusalCode>[] {
  const left = needed.map(callKey);
  const unused = declared.filter((call) => {
    const index = left.indexOf(callKey(call));
    if (index >= 0) left.splice(index, 1);
    return index < 0;
  });
  const problems: Finding<RefusalCode>[] = [];
  if (unused.length > 0) {
    const names = unused.map(({ to, func }) => `"${func}" of ${to}`).join(", ");
    problems.push({ code: "UNUSED_AUTHORIZATION", message: `The call authorizes more than it needs: ${names}. The target could use it to take money` });
  }
  if (left.length > 0) {
    problems.push({ code: "MISSING_AUTHORIZATION", message: "The call lacks an authorization that the target needs: it would never run" });
  }
  return problems;
}

/** The address of a call that may be malformed, to recognize its relay. */
function addressOf(call: Call, network: Network): string | undefined {
  try {
    return computeAddress(call, network);
  } catch {
    return undefined;
  }
}

function readOutcome(value: xdr.ScVal): Outcome {
  const outcome = value.type === "scvU32" ? ([undefined, "ran", "refunded"] as const)[value.u32] : undefined;
  if (!outcome) throw new SendrunError("NETWORK", "The factory answered an unknown outcome");
  return outcome;
}

function isRun(transaction: Transaction, factory: string): boolean {
  const [operation] = transaction.operations;
  if (operation?.type !== "invokeHostFunction" || operation.func.type !== "hostFunctionTypeInvokeContract") return false;
  const { contractAddress, functionName } = operation.func.invokeContract;
  return functionName.toString() === "run" && scValToNative(xdr.ScVal.scvAddress(contractAddress)) === factory;
}

const networkError = (cause: unknown): SendrunError =>
  new SendrunError("NETWORK", "The RPC server did not answer as expected. This says nothing about the call: try again", { cause });

/**
 * Sends a request that is safe to repeat. Public servers often answer that they
 * are busy: twice more is enough to spare most callers a false "cannot check".
 */
async function ask<T>(request: () => Promise<T>): Promise<T> {
  for (const wait of [500, 1_500, undefined]) {
    try {
      return await request();
    } catch (cause) {
      if (wait === undefined || isMissing(cause)) throw networkError(cause);
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
  throw networkError(undefined);
}

/** The Stellar SDK rejects with `{ code: 404 }` for an entry that does not exist. */
const isMissing = (cause: unknown): boolean => (cause as { code?: unknown } | undefined)?.code === 404;
