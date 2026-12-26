import { Address, scValToNative, StrKey, type rpc, type xdr } from "@stellar/stellar-sdk";
import { mentions, readAddress, readSymbol, sameValue, visibleText } from "./values.ts";

/** Whose money is followed, and in which token. */
export interface Party {
  readonly token: string;
  /** Account or relay that pays in the simulation. */
  readonly payer: string;
}

/**
 * Reads the token events: what left the payer, and what it received.
 * `circular` is what it sent to itself, which another payer would have spent.
 */
export function readMoves(events: readonly xdr.DiagnosticEvent[], { token, payer }: Party) {
  let spent = 0n;
  let circular = 0n;
  let contractEvents = 0;
  const otherSpent = new Set<string>();
  const credited = new Set<string>();

  for (const { event, inSuccessfulContractCall } of events) {
    if (event.type.name !== "contract" || !inSuccessfulContractCall || !event.contractId) continue;
    contractEvents += 1;
    const from = StrKey.encodeContract(event.contractId.value);
    const { topics, data } = event.body.value;
    const amount = eventAmount(data);
    if (amount === undefined || amount <= 0n) continue;
    const [first, second] = [readAddress(topics[1]), readAddress(topics[2])];

    // An asset sent by its issuer is created, not moved, and destroyed when it
    // comes back. Its events end with its name, "CODE:ISSUER".
    const asset = topics.at(-1);
    const issued = asset?.type === "scvString" && asset.str.toString().endsWith(`:${payer}`);

    let out = false;
    let into = false;
    switch (readSymbol(topics[0])) {
      case "transfer":
        out = first === payer;
        into = second === payer;
        break;
      case "mint":
        // Some tokens name the administrator before the receiver.
        out = issued;
        into = first === payer || second === payer;
        break;
      case "burn":
        out = first === payer;
        into = issued;
        break;
    }
    if (from === token) {
      spent += (out ? amount : 0n) - (into ? amount : 0n);
      if (out && into) circular += amount;
    } else if (out && !into) otherSpent.add(from);
    else if (into && !out) credited.add(from);
  }
  return { spent, circular, contractEvents, otherSpent, credited };
}

/** The amount of a token event: alone, or in a map beside a payment label. */
function eventAmount(data: xdr.ScVal): bigint | undefined {
  const value = data.type === "scvMap" ? data.map?.find(({ key }) => readSymbol(key) === "amount")?.val : data;
  return value?.type === "scvI128" ? (scValToNative(value) as bigint) : undefined;
}

/** Names under which a contract keeps the owner of something, not a mere payer. */
const OWNER = /owner|holder|deposit|beneficiar|recipient|receiver|creditor|claimant|staker|lender|investor|buyer|member/i;
const TRACE = /payer|paid|receipt|last/i;

/** Finds the payer in what the call wrote. */
export function readTraces(changes: readonly rpc.Api.LedgerEntryChange[], { token, payer }: Party) {
  const credited = new Set<string>();
  const recorded = new Set<string>();

  const readEntry = (at: string, key: xdr.ScVal, value: xdr.ScVal): void => {
    if (mentions(key, payer)) {
      credited.add(at);
      return;
    }
    const visit = (item: xdr.ScVal, name: string, alone: boolean): void => {
      if (item.type === "scvMap") {
        for (const { key: field, val } of item.map ?? []) {
          if (mentions(field, payer)) credited.add(at);
          else visit(val, readSymbol(field) ?? "", false);
        }
      } else if (item.type === "scvVec") {
        for (const inner of item.vec ?? []) visit(inner, name, false);
      } else if (mentions(item, payer)) {
        // An entry holding nothing but an address usually says who owns the
        // thing named by its key.
        if (OWNER.test(name) || (alone && !TRACE.test(name))) credited.add(at);
        else recorded.add(`${visibleText(name) || "unnamed"} in ${at}`);
      }
    };
    visit(value, entryName(key), true);
  };

  for (const { before, after } of changes) {
    if (!after) continue;
    const [old, now] = [before?.data, after.data];
    if (now.type === "account" || now.type === "trustline") {
      const { accountId } = now.value;
      // Spending the call's own token is what is expected; see readMoves.
      const gained = now.value.balance - (old?.type === now.type ? old.value.balance : 0n);
      if (gained > 0n && StrKey.encodeEd25519PublicKey(accountId.value.value) === payer) credited.add("another asset");
    } else if (now.type === "contractData") {
      const at = Address.fromScAddress(now.contractData.contract).toString();
      const { key, val } = now.contractData;
      if (at === token || key.type === "scvLedgerKeyNonce") continue;
      if (val.type !== "scvContractInstance") {
        readEntry(at, key, val);
        continue;
      }
      // Everything kept in the instance is rewritten together: compare.
      const previous = old?.type === "contractData" && old.contractData.val.type === "scvContractInstance" ? old.contractData.val.instance.storage : [];
      for (const entry of val.instance.storage ?? []) {
        const same = previous?.some((item) => sameValue(item.key, entry.key) && sameValue(item.val, entry.val));
        if (!same) readEntry(at, entry.key, entry.val);
      }
    }
  }
  return { credited: [...credited], recorded: [...recorded] };
}

const entryName = (key: xdr.ScVal): string => readSymbol(key) ?? (key.type === "scvVec" ? (readSymbol(key.vec?.[0]) ?? "") : "");
