import { rpc, scValToNative, StrKey, type Transaction } from "@stellar/stellar-sdk";
import { callFromLink, callToScVal, computeAddress, decodeCall, deriveAddress, encodeCall, MAX_AMOUNT, randomSalt, unixTime, type Call } from "./call.ts";
import { SendrunError, type Finding, type RefusalCode, type UncheckedCode, type WarningCode } from "./errors.ts";
import { ALL, type ContractInterface } from "./interface.ts";
import type { Network } from "./network.ts";
import { confirmedState, interfaceOrWarning, readBalance, readInterface, readState, readToken } from "./reads.ts";
import { rehearse, studyCall } from "./rehearse.ts";
import { ask, build, isRun, readOutcome, type Access } from "./requests.ts";
import { checkTerms, stateProblem, termWarnings, typeWarnings } from "./terms.ts";
import type {
  CallRequest,
  CallState,
  Outcome,
  Preparation,
  Prepared,
  SendrunOptions,
  Token,
  Verification,
  VerifyOptions,
} from "./types.ts";
import { addressValue, amountValue } from "./values.ts";
import { addNew, conclude, guard, refused } from "./verdict.ts";

/** Builds, checks and follows Sendrun calls on one network. */
export class Sendrun {
  readonly network: Network;
  readonly server: rpc.Server;
  readonly #access: Access;
  readonly #now: () => bigint;

  constructor(network: Network, options: SendrunOptions = {}) {
    this.network = network;
    this.server = options.server ?? new rpc.Server(network.rpcUrl);
    this.#access = { network, server: this.server, fee: (options.inclusionFee ?? 1_000n).toString() };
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
    return guard(async () => {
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
      const early = checkTerms(draft, this.#now());
      if (early) return refused(early);
      if (once && Object.values(request.args).includes(ALL)) {
        return refused({ code: "OPEN_AMOUNT", message: "A one-time call cannot use everything received as an amount: give it the exact amount" });
      }

      const target = await readInterface(this.#access, request.target);
      const step = { to: request.target, func: request.func, args: target.toArgs(request.func, request.args) };
      const study = await studyCall(this.#access, { ...draft, steps: [{ ...step, auth: [] }] });
      const warnings = [...typeWarnings(target, step.func, step.args), ...study.warnings, ...(await termWarnings(this.#access, draft))];
      const problems: Finding<RefusalCode | UncheckedCode>[] = [...study.problems];
      if (problems.length === 0 && !study.auth) {
        problems.push({
          code: "INEXPRESSIBLE",
          message: "The target needs an authorization computed from the amount received, or with the payer inside a structure: an address cannot fill it in",
        });
      }
      if (problems.length > 0) return conclude(problems, warnings);

      const call: Call = { ...draft, steps: [{ ...step, auth: study.auth! }] };
      const invalid = checkTerms(call, this.#now());
      if (invalid) return refused(invalid, warnings);
      const state = await confirmedState(this.#access, call, this.#now);
      const used = stateProblem(call, state);
      if (used) return refused(used, warnings);
      const rehearsal = await rehearse(this.#access, call, state, study.payer!);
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
    const review = await guard(async () => {
      const call = readSource(source);
      known.call = call;
      const invalid = checkTerms(call, this.#now());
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

      const state = await confirmedState(this.#access, call, this.#now);
      known.state = state;
      const used = stateProblem(call, state);
      if (used) problems.push(used);

      for (const { to, func, args } of call.steps) {
        const target = await interfaceOrWarning(this.#access, to, warnings);
        if (!target) continue;
        if (to === call.steps[0]!.to) known.interface = target;
        warnings.push(...typeWarnings(target, func, args));
      }
      warnings.push(...(await termWarnings(this.#access, call)));
      // A call already made may well fail now: nothing to learn from it.
      if (state.status === "open" || state.status === "ready") {
        const study = await studyCall(this.#access, call);
        problems.push(...study.problems, ...study.authProblems);
        warnings.push(...study.warnings);
        if (problems.length === 0 && study.payer) {
          const rehearsal = await rehearse(this.#access, call, state, study.payer);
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
    return readInterface(this.#access, target);
  }

  /**
   * Where a call stands, from the factory itself.
   *
   * @throws SendrunError with the factory's reason, or `NETWORK`
   */
  async readState(call: Call): Promise<CallState> {
    return readState(this.#access, call);
  }

  /**
   * Symbol and decimals of a token, to display amounts.
   *
   * @throws SendrunError `TARGET_FAILED` if it is not a token, or `NETWORK`
   */
  async readToken(address: string): Promise<Token> {
    return readToken(this.#access, address);
  }

  /**
   * What `address` holds of a token.
   *
   * @throws SendrunError `TARGET_FAILED` or `NETWORK`
   */
  async readBalance(token: string, address: string): Promise<bigint> {
    return readBalance(this.#access, token, address);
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
    const { result, ...prepared } = await build(this.#access, source, this.network.factory, "run", [callToScVal(call)], undefined, call);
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
    const { result, ...prepared } = await build(this.#access, call.refund, this.network.factory, "take", args, allowed, call);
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
    const { transaction, fee } = await build(this.#access, source, this.network.factory, "announce", [callToScVal(call)], undefined, call);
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
    const { transaction, fee } = await build(this.#access, from, token, "transfer", args, { to: token, func: "transfer", args });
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
}

function readSource(source: Call | string | URL): Call {
  if (source instanceof URL) return callFromLink(source);
  if (typeof source !== "string") return source;
  return source.includes("#") ? callFromLink(source) : decodeCall(source.trim());
}
