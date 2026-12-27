import { parseAmount, SendrunError, unixTime } from "sendrun";
import { account } from "../account.ts";
import { openAccount } from "../account-view.ts";
import { fill, h } from "../dom.ts";
import { field, input, select } from "../field.ts";
import { errorOf, PERIODS, readAddress, readUntil, type Order, type Read } from "../form.ts";
import { TOKENS, XLM } from "../network.ts";
import type { Draft } from "../store.ts";
import type { Take } from "./own-contract.ts";

/** The part of the form for what is paid, until when, and where refunds go. */
export interface Terms {
  /** Side by side in the form, in this order. */
  readonly parts: readonly HTMLElement[];
  /** Hides the exact date unless it was asked for. */
  hideUnused(): void;
  /** Proposes the account in use as the refund address, if there is one. */
  refreshRefund(): void;
  refundTo(address: string): void;
  /** Read before the arguments of the call, some of which repeat it. */
  readOrder(take: Take): Order;
  readUntil(take: Take): bigint | undefined;
  readRefund(take: Take): string | undefined;
}

/**
 * @param draft what was typed on an earlier visit
 * @param keepDraft called after a change that the visitor did not type
 */
export function terms(draft: Draft | null, keepDraft: () => void): Terms {
  const initial = (name: string, fallback: string): string => draft?.[name] ?? fallback;
  const token = field("Token", select("token", TOKENS.map(({ address, symbol }) => [address, symbol] as const), initial("token", XLM.address)));
  const amount = field("Amount", input("amount", { inputmode: "decimal", value: initial("amount", "5") }), {
    check: () => errorOf(typedAmount()),
  });
  const period = field("Last moment to pay", select("period", PERIODS, initial("period", "604800")), {
    hint: "After it, the call can no longer be made and anyone with the payment link can trigger the refund.",
  });
  const zone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  const custom = field("Date and time", input("custom", { type: "datetime-local", value: initial("custom", "") }), {
    hint: `In your time zone, ${zone}`,
    check: () => errorOf(readUntil("custom", custom.control.value, unixTime())),
  });
  const refund = field("Refund address", input("refund", { class: "mono", value: initial("refund", account()?.address ?? "") }), {
    hint: "Where the money goes back if the call fails, or if the payment is late or made twice. Yours will do: a payer is asked for theirs, and gets an address that refunds them.",
    check: () => errorOf(readAddress(refund.control.value)),
  });
  const refundHelp = h("div", { class: "actions" });
  refund.control.addEventListener("input", refreshRefund);

  function typedAmount(): Read<bigint> {
    try {
      return { value: parseAmount(amount.control.value, TOKENS.find(({ address }) => address === token.control.value)!.decimals) };
    } catch (error) {
      if (error instanceof SendrunError) return { error: error.message };
      throw error;
    }
  }

  function refundTo(address: string): void {
    refund.control.value = address;
    refund.fail();
    keepDraft();
    refreshRefund();
  }

  function refreshRefund(): void {
    const me = account();
    if (me && refund.control.value.trim() === "") {
      refund.control.value = me.address;
      refund.fail();
      keepDraft();
    }
    fill(
      refundHelp,
      me
        ? refund.control.value.trim() !== me.address && h("button", { type: "button", class: "secondary", onclick: () => refundTo(me.address) }, "Use my account")
        : h("button", { type: "button", class: "secondary", onclick: () => openAccount() }, "Use a wallet or a test account"),
    );
  }

  return {
    parts: [h("div", { class: "pair" }, amount.root, token.root), period.root, custom.root, refund.root, refundHelp],
    hideUnused: () => {
      custom.root.hidden = period.control.value !== "custom";
    },
    refreshRefund,
    refundTo,
    readOrder: (take) => ({ token: token.control.value, amount: take(amount, typedAmount()) ?? 0n }),
    readUntil: (take) => take(period.control.value === "custom" ? custom : period, readUntil(period.control.value, custom.control.value, unixTime())),
    readRefund: (take) => take(refund, readAddress(refund.control.value)),
  };
}
