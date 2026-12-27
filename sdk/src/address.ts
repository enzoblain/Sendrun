import { Address, hash, StrKey, xdr } from "@stellar/stellar-sdk";
import { allArgs, amountProblem, MAX_CALL_BYTES, MAX_WAIT_SECONDS, NO_END, TOO_LARGE, unixTime, type Call } from "./call.ts";
import { callToScVal } from "./encoding.ts";
import { SendrunError, type Finding, type RefusalCode } from "./errors.ts";
import type { Network } from "./network.ts";
import { depthOf, invalidValue, SYMBOL } from "./values.ts";

/**
 * Levels of lists and structures in an encoded call. The network reads 100, and
 * storing the call takes a few more than reading it: stay well below.
 */
const MAX_DEPTH = 64;

/** Why a one-time call with an amount left open is refused, when it is made and when it is received. */
export const OPEN_AMOUNT: Finding<RefusalCode> = {
  code: "OPEN_AMOUNT",
  message: "A one-time call cannot use everything received as an amount: give it the exact amount",
};

/**
 * The checks the factory makes before it gives an address, and those the
 * network makes before it can read the call. Undefined when all pass.
 */
export function findInvalid(call: Call, now: bigint = unixTime()): Finding<RefusalCode> | undefined {
  const no = (code: RefusalCode, message: string) => ({ code, message });
  const wrong = amountProblem(call.amount);
  if (wrong) return no("BAD_AMOUNT", wrong);
  if (call.steps.length === 0) return no("NO_STEP", "The call does nothing: it has no step");
  if (call.until < 0n || call.until > NO_END) return no("MALFORMED", "The date is not a valid Unix time");
  if (call.salt.length !== 32) return no("MALFORMED", "The salt must be exactly 32 bytes");
  if (!StrKey.isValidContract(call.token)) return no("MALFORMED", "The token is not a contract address");
  if (!StrKey.isValidContract(call.refund) && !StrKey.isValidEd25519PublicKey(call.refund)) {
    return no("MALFORMED", "The refund address must be an account (G...) or a contract (C...)");
  }
  for (const { to, func } of call.steps.flatMap((step) => [step, ...step.auth])) {
    if (!StrKey.isValidContract(to)) return no("MALFORMED", "A step does not call a contract");
    if (!SYMBOL.test(func)) return no("MALFORMED", "A step calls a function whose name is not valid");
  }
  for (const arg of allArgs(call)) {
    if (arg.kind === "is") {
      const reason = invalidValue(arg.value);
      if (reason) return no("BAD_VALUE", `An argument cannot be sent to a contract: ${reason}`);
    } else if (arg.kind === "held" && !StrKey.isValidContract(arg.token)) {
      return no("MALFORMED", "The token of a held balance is not a contract address");
    } else if (call.once && (arg.kind === "all" || (arg.kind === "held" && arg.token === call.token))) {
      return OPEN_AMOUNT;
    }
  }
  if (depthOf(callToScVal(call)) > MAX_DEPTH) return no("BAD_VALUE", "The arguments hold too many lists inside one another for the network to read");
  if (callToScVal(call).toXdr().length > MAX_CALL_BYTES) return no("TOO_LARGE", TOO_LARGE);
  if (call.once && call.until - now > MAX_WAIT_SECONDS) {
    return no("TOO_FAR", "The date of a one-time call must be at most 366 days away, or a failed payment would be stuck");
  }
  return undefined;
}

/** SHA-256 of the encoded call: the deployment salt of its address. */
export function callHash(call: Call): Uint8Array {
  return hash(callToScVal(call).toXdr());
}

/**
 * The address of a call, computed without the network and equal to the
 * factory's own `address`.
 *
 * It says nothing about what the call does: before a payer sees the address,
 * use `prepareCall` or `verifyCall`, which also ask the factory.
 *
 * @throws SendrunError with the factory's reason if it would give no address
 */
export function deriveAddress(call: Call, network: Pick<Network, "passphrase" | "factory">, now?: bigint): string {
  const invalid = findInvalid(call, now);
  if (invalid) throw new SendrunError(invalid.code, invalid.message);
  return computeAddress(call, network);
}

/** The address of any call, even one that must not be paid: it may hold money. */
export function computeAddress(call: Call, network: Pick<Network, "passphrase" | "factory">): string {
  const preimage = xdr.HashIdPreimage.envelopeTypeContractId(
    new xdr.HashIdPreimageContractId({
      networkId: hash(network.passphrase),
      contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
        new xdr.ContractIdPreimageFromAddress({
          address: new Address(network.factory).toScAddress(),
          salt: callHash(call),
        }),
      ),
    }),
  );
  return StrKey.encodeContract(hash(preimage.toXdr()));
}
