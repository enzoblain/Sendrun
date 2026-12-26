/** Throwaway testnet accounts and sample targets, for tests and scripts only. */
import { readFile } from "node:fs/promises";
import { Address, Asset, contract, Keypair, Operation, rpc, TransactionBuilder, type xdr } from "@stellar/stellar-sdk";
import { Sendrun, TESTNET } from "../src/index.ts";
import { USDC_ISSUER } from "../src/network.ts";

const WASM = new URL("../../soroban/target/wasm32v1-none/release/sendrun_shop.wasm", import.meta.url);

export const server = new rpc.Server(TESTNET.rpcUrl);
export const sendrun = new Sendrun(TESTNET, { server });

/** A new account with test XLM. Its key only lives in this process. */
export async function newAccount(): Promise<Keypair> {
  const keys = Keypair.random();
  await server.fundAddress(keys.publicKey());
  return keys;
}

/** Signs and sends any operation, contract calls included. */
export async function send(keys: Keypair, operation: xdr.Operation): Promise<{ hash: string; value?: xdr.ScVal }> {
  const account = await server.getAccount(keys.publicKey());
  let transaction = new TransactionBuilder(account, { fee: "100000", networkPassphrase: TESTNET.passphrase })
    .addOperation(operation)
    .setTimeout(120)
    .build();
  if (transaction.operations[0]!.type === "invokeHostFunction") transaction = await server.prepareTransaction(transaction);
  transaction.sign(keys);
  const { hash } = await sendrun.submit(transaction);
  const result = await server.getTransaction(hash);
  const value = result.status === rpc.Api.GetTransactionStatus.SUCCESS ? result.returnValue : undefined;
  return { hash, ...(value && { value }) };
}

/**
 * Deploys sample targets (`soroban/shop`). Build them first with
 * `stellar contract build --locked`.
 */
export async function deployShops(keys: Keypair, count: number): Promise<string[]> {
  const wasm = await readFile(WASM);
  const { value: hash } = await send(keys, Operation.uploadContractWasm({ wasm }));
  if (hash?.type !== "scvBytes") throw new Error("The upload returned no hash");
  const admin = new Address(keys.publicKey());
  const args = contract.Spec.fromWasm(wasm).funcArgsToScVals("__constructor", { admin: keys.publicKey() });
  const shops: string[] = [];
  for (let index = 0; index < count; index++) {
    const { value } = await send(keys, Operation.createCustomContract({ address: admin, wasmHash: hash.bytes.value, constructorArgs: args }));
    if (!value) throw new Error("The deployment returned no address");
    shops.push(Address.fromScVal(value).toString());
  }
  return shops;
}

/** Pays an address with a plain token transfer. */
export async function pay(keys: Keypair, token: string, to: string, amount: bigint): Promise<string> {
  const { transaction } = await sendrun.buildPayment({ token, from: keys.publicKey(), to, amount });
  transaction.sign(keys);
  return (await sendrun.submit(transaction)).hash;
}

/** Test USDC of Circle, bought with test XLM on the testnet exchange. */
export async function buyUsdc(keys: Keypair, amount: string): Promise<string> {
  const usdc = new Asset("USDC", USDC_ISSUER);
  await send(keys, Operation.changeTrust({ asset: usdc }));
  const { hash } = await send(
    keys,
    Operation.pathPaymentStrictReceive({ sendAsset: Asset.native(), sendMax: "2000", destination: keys.publicKey(), destAsset: usdc, destAmount: amount }),
  );
  return hash;
}
