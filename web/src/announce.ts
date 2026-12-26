import { transactionUrl, type Call } from "sendrun";
import { account, sign } from "./account.ts";
import { openAccount } from "./account-view.ts";
import { fill, outside } from "./dom.ts";
import { sendrun } from "./network.ts";
import { notice, showError, slowSteps, WALLET } from "./notice.ts";
import { buildFrom, send } from "./send.ts";
import { saveCall, savedCall } from "./store.ts";

/**
 * Publishes a call, for watchers, and writes the result in `region`. Undefined
 * if it failed, or if there is no account yet: the panel to choose one is open.
 */
export async function announceCall(call: Call, address: string, say: (text: string) => void, region: HTMLElement): Promise<string | undefined> {
  const me = account();
  if (!me) {
    openAccount("Announcing needs an account to pay the network fee.");
    return undefined;
  }
  fill(region);
  const steps = slowSteps(region, say);
  try {
    steps.say("Preparing…");
    const { transaction } = await buildFrom(me.address, (from) => sendrun.buildAnnounce(call, from));
    steps.say(me.kind === "wallet" ? WALLET : "Signing…");
    const signed = await sign(transaction, me.address);
    steps.say("Sending…");
    const hash = await send(signed);
    const known = savedCall(address);
    if (known) saveCall({ ...known, announced: hash });
    steps.stop();
    fill(region, notice("good", "The call is announced", outside(transactionUrl(hash), "View the transaction")));
    return hash;
  } catch (error) {
    steps.stop();
    showError(region, error);
    return undefined;
  }
}
