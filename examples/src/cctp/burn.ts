/**
 * The burn on Arc that pays a Sendrun address through Circle's CCTP. A wrong
 * recipient locks the money for ever, so what is about to be signed is always
 * read back with `readBurn`, which trusts nothing it was built from.
 *
 * Rules of the Stellar side: https://developers.circle.com/cctp/references/stellar
 */
import { StrKey } from "@stellar/stellar-sdk";
import { decodeCall, deriveAddress, encodeCall, TESTNET, type Call } from "sendrun";
import { decodeFunctionData, encodeFunctionData, parseAbi, type Hex } from "viem";

/** Numbers that CCTP gives to the two networks. */
export const ARC_DOMAIN = 26;
export const STELLAR_DOMAIN = 27;
export const ARC_USDC = "0x3600000000000000000000000000000000000000";
/** Circle's contract that receives the money on Stellar, then pays the address of the hook data. */
export const FORWARDER = "CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ";
/** A final burn. The fast one takes a fee, and its message expires. */
export const FINALIZED = 2_000;
/** The most that Circle may keep. More than 0, and the address could receive too little to run. */
const MAX_FEE = 0n;

const BURN = parseAbi([
  "function depositForBurnWithHook(uint256 amount, uint32 destinationDomain, bytes32 mintRecipient, address burnToken, bytes32 destinationCaller, uint256 maxFee, uint32 minFinalityThreshold, bytes hookData)",
]);

/** What a burn pays. */
export interface Burn {
  readonly call: Call;
  /** The Sendrun address, computed again from the call. */
  readonly address: string;
  /** With the 6 decimals of CCTP. */
  readonly units: bigint;
  readonly hook: Hex;
}

/** CCTP counts USDC with 6 decimals and Stellar with 7: the last one must be 0. */
export function toUnits(amount: bigint): bigint {
  if (amount <= 0n || amount % 10n !== 0n) throw new Error("the amount needs more than the 6 decimals that CCTP can carry");
  return amount / 10n;
}

export const toStellar = (units: bigint): bigint => units * 10n;

/** A contract as CCTP writes it: 32 bytes, without its type. */
export const contractBytes = (contract: string): Hex => `0x${Buffer.from(StrKey.decodeContract(contract)).toString("hex")}`;

/**
 * Hook data of the forwarder: 24 zeros, version 0, the length of the address,
 * the address as text. The whole call follows, in the part that Circle leaves
 * to integrators: the hash of the burn is then enough to finish the payment.
 */
export function encodeHook(address: string, call: Call): Hex {
  const header = Buffer.alloc(32);
  header.writeUInt32BE(address.length, 28);
  return `0x${Buffer.concat([header, Buffer.from(address), Buffer.from(encodeCall(call), "base64url")]).toString("hex")}`;
}

/** @throws if the layout is not the one of `encodeHook` */
export function decodeHook(hook: Hex): { address: string; call: Call } {
  const bytes = Buffer.from(hook.slice(2), "hex");
  if (bytes.length < 32 || bytes.subarray(0, 28).some((byte) => byte !== 0)) throw new Error("the hook data is not for the forwarder");
  const end = 32 + bytes.readUInt32BE(28);
  const address = bytes.subarray(32, end).toString();
  if (end >= bytes.length || !StrKey.isValidContract(address)) throw new Error("the hook data does not hold a Sendrun address and its call");
  return { address, call: decodeCall(bytes.subarray(end).toString("base64url")) };
}

/** Input of the transaction that burns what a call asks for. */
export function encodeBurn(call: Call, address: string): Hex {
  const forwarder = contractBytes(FORWARDER);
  return encodeFunctionData({
    abi: BURN,
    args: [toUnits(call.amount), STELLAR_DOMAIN, forwarder, ARC_USDC, forwarder, MAX_FEE, FINALIZED, encodeHook(address, call)],
  });
}

/**
 * Reads the input of a burn, before it is signed or long after.
 *
 * @throws if anything in it could lose the money, or is not a payment of this command
 */
export function readBurn(input: Hex): Burn {
  const [units, domain, mintRecipient, token, destinationCaller, maxFee, finality, hook] = decodeFunctionData({ abi: BURN, data: input }).args;
  const forwarder = contractBytes(FORWARDER);
  const expect = (good: boolean, what: string) => {
    if (!good) throw new Error(`this burn is not a payment made by this command: ${what}`);
  };
  expect(domain === STELLAR_DOMAIN, `it goes to the domain ${domain}, not to Stellar`);
  expect(mintRecipient === forwarder, "the forwarder does not receive the money");
  expect(destinationCaller === forwarder, "the forwarder is not the one allowed to finish it");
  expect(token.toLowerCase() === ARC_USDC, "it does not burn USDC");
  expect(maxFee === MAX_FEE, "it allows a fee");
  expect(finality === FINALIZED, "it does not wait for a final block");
  const { address, call } = decodeHook(hook);
  // The date of the call may have passed: the address is the same.
  expect(deriveAddress(call, TESTNET, call.until - 1n) === address, "the address paid is not the one of the call");
  expect(call.token === TESTNET.tokens.USDC.address, "the call is not paid in USDC");
  expect(call.amount === toStellar(units), "the amount is not the one of the call");
  return { call, address, units, hook };
}
