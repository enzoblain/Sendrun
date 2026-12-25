import { refreshWallet, restoreAccount } from "./account.ts";
import { mountAccount } from "./account-view.ts";
import { createPage } from "./create.ts";
import { fill, focusOn, h, outside } from "./dom.ts";
import { payPage } from "./pay.ts";

const main = document.getElementById("main")!;
const TITLE = document.title;
let page = new AbortController();

/** The call travels in the fragment, which is never sent to the server. */
function show(move: boolean): void {
  page.abort();
  page = new AbortController();
  document.title = TITLE;
  const isPayment = new URLSearchParams(location.hash.slice(1)).has("call");
  fill(main, ...(isPayment ? payPage(location.href, page.signal) : createPage()));
  if (!move) return;
  scrollTo(0, 0);
  focusOn(main.querySelector("h1")!);
}

if (window.top !== window.self) {
  // Inside another site, a visitor could be made to click on hidden buttons.
  fill(main, h("h1", {}, "Open Sendrun in its own tab"), h("p", {}, outside(location.href, "Open the page")));
} else {
  // A link to #main would replace the call in the address bar.
  document.getElementById("skip")!.addEventListener("click", () => main.focus());
  mountAccount(document.getElementById("account")!);
  addEventListener("hashchange", () => show(true));
  addEventListener("focus", () => void refreshWallet().catch(() => undefined));
  // A wallet that is gone takes two seconds to not answer: do not wait for it.
  await Promise.race([restoreAccount().catch(() => undefined), new Promise((resolve) => setTimeout(resolve, 400))]);
  show(false);
}
