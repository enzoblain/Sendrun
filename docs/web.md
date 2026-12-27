# Web app

Creates, pays, triggers and follows Sendrun addresses on testnet. Code: [`web/`](../web). It has no server: static files, the public testnet RPC server and friendbot. Every check is the [SDK](sdk.md)'s, shown as it is.

## Run it

Needs Node 22.18+.

```bash
cd web
npm run setup      # builds the SDK, then installs; again after a change in sdk/
npm run dev
```

`npm run build` writes `web/dist/`, which works under any path. [`pages.yml`](../.github/workflows/pages.yml) publishes it on GitHub Pages, at <https://enzoblain.github.io/Sendrun/>, after each merge to `main` that changes `web/` or `sdk/`.

## What it does

1. **Create.** A sample contract, or any contract ID whose functions are read from its interface. The answer is one of three: accepted, refused with the reason, or "could not be checked", which is not shown as a danger. "Try it with a test account" does it in one click, without a wallet. An argument of type `MuxedAddress` also takes an address with a number (`W…` or `M…`), such as a payment link of OrbitPay. The payment link comes before the address, and is also saved in the browser. The merchant can then announce the call, so that a watcher finds it.
2. **Pay.** The page opens with one sentence: what is paid, to which contract, and what happens otherwise. The amount, the full contract ID, the date, the refund address and the warnings are always visible. Before a payment, unless the call is refused, the result of the check and its warnings are in one block. Each warning is in one short sentence; its code and exact text are under "Show technical details". Every argument with its type is under "Show details of the call", open when the call could not be checked.
   - **The link is a request, not a final address.** Unless it already refunds the connected account, the page asks once, "Where should a refund go?", with that account filled in. If the link refunds the address given, its own address is the one to pay. Otherwise the page makes the same call with the payer's refund address, which gives another address, saves it in the browser, checks it again and shows it. Pay only one of the two.
   - A page only follows its own address. On a link that was not made for one payer, it tells the merchant to ask for the payer's link, and the payer that someone else may already have paid the same call at another address, and links to the contract. It cannot know more: the sample contract accepts a second payment, so nothing fails.
   - When nothing was paid at the address and the call now fails in simulation, as with an invoice that can only be paid once, the page starts with "Cannot be paid now" and gives no address. It says that the invoice may already have been paid at another address, never that it was. If a part was paid, it says not to send the rest.
   - Such an address comes with its own link to send to the merchant, before and after the payment: see [what the merchant sees](#what-the-merchant-sees). The announcement of the merchant only covers the merchant's address. The payer can trigger the call from the page, or announce the new one under "Link and encoded call".
3. **Follow.** Balance, state and transactions. Once the call is made, the payer can copy the transaction link and, for a one-time address, the link of the page. Neither tells a merchant that they were paid, since the payer picks the call: only the contract does. The page says to compare the contract, the invoice and the amount, and keeps the details of the call open. Whoever opens the link can trigger the call or, after the date, the refund, with any account, the test account of the page included. After a refund, the page says that the money went back if it saw it leave or reads the event; otherwise it says that it cannot tell. A permanent address goes back to "open" after its call: the page then says "Call made" first, with the transaction, and that the address is ready for another payment. Paying again takes a click on "Prepare another payment". It knows this from the recent events: later, or after the date, the page no longer shows the call, so its link is not offered.

### What the merchant sees

The refund address is part of the call. A payer who gives their own therefore pays another address than the merchant's, and the merchant's page keeps waiting. The full call of that address is only in the payer's link, so the page gives it to copy and says to send it. Opened by the merchant, it shows the payment and, once the amount is complete, the button to trigger the call. After the date, or while the call fails, the page says instead to keep the link as long as the address holds money: the refund needs it. When the page cannot tell whether the merchant has a link, because it was received and paid as it is, it says so too.

The merchant's page does not find these payments by itself. Two ways were studied on 2026-12-27, and not built:

- **Read the announced calls that only differ by the refund address.** An announcement takes a signature and a fee, which a payer without an account cannot give.
- **Try the sender of each recent transfer as the refund address.** The server cannot filter transfers by amount. On testnet, 1,000 transfers of XLM covered 126 to 170 ledgers, 10 to 14 minutes, and took 0.5 MB: a day is too much for a page to read. It would also miss any payer whose refund address is not the one that pays.

The call is in the link after `#`, which browsers do not send to the server. The state comes from the factory, so a link works for as long as the contracts do. Only the list of transactions, and what a permanent address says of its last call, depend on events: they cover about the last 14 hours, then the explorer link remains.

The server gives these events oldest first. The page follows them up to the latest ledger, 5,100 events at most, and lists the last 100. If an address had more, or if the server stops answering on the way, the most recent ones are missing. The page then says so and lists none. At a permanent address it cannot tell whether the call was made: it asks to look at the explorer, and paying takes the same click on "Prepare another payment" as after a call. The same goes for a permanent address when the server gives no event at all because the first request fails. After such a failure, the page asks again each time it reads the state; it does not when there are too many events. At a one-time address, a first request that fails only leaves the list out until the state changes: the state alone tells that the call was made.

A permanent address paid and used between two readings has the same balance as before. So the page reads its events once more just before it asks for a signature. If a call or a payment appeared, or if they can no longer be read, nothing is sent and paying again takes that click. Part of a payment, which anyone can send, does not remove it.

**One transaction at a time.** A button stays busy until the result is known, and nothing else can be sent from the page meanwhile. If someone else triggered the call first, the page shows the result, not an error.

**Late or unknown result.** When a transaction landed but the server does not show it yet, the page says so and does not offer it again meanwhile. When the server gives no answer after a transaction was sent, the page says so, links to the transaction and looks for it on the network. It offers to pay again only once the transaction failed or can no longer land. Meanwhile it triggers and announces nothing at that address either: the buttons are disabled, with the reason below them. If the server no longer keeps the ledgers of that time, the page says that it cannot tell, and links to the explorer. A payment in that state is remembered across a reload. On a permanent address, the balance does not end the wait: the money there can be someone else's, so only the transaction itself tells.

## Wallets

[Varial](https://varialwallet.com/), formerly Freighter, through `@stellar/varial-sdk` 7.0.0. [Its documentation](https://docs.varialwallet.com/) presents it as the same SDK as `@stellar/freighter-api` under a new name, and both use the same messages: older Freighter extensions answer it. Only `disconnect()` needs extension 5.50.0, and this app does not call it: "Disconnect wallet" makes the page forget the wallet, whose own permission stays until it is removed there. This was read in the documentation and the package, not tried with an old extension.

A wallet on another network is detected, and the page explains how to switch. If the wallet does not say which network it is on, the page says so and asks for no signature. A new wallet has no account on testnet yet: paying or announcing says so, and points to "Get test XLM" in the account panel. The server is asked first, so that a server that is down is not taken for a missing account.

**Test account.** Without a wallet, the page can make a key in the browser and fund it with friendbot. It is kept unencrypted in the browser's storage and never sent anywhere. It is for test money only.

## Security

- The build has a content security policy: scripts and styles of the page only, and connections to the RPC server and friendbot only. There is no tracker, remote font or remote script.
- GitHub Pages cannot send headers, so the policy is in a `meta` tag, which cannot forbid framing. The page refuses to work inside a frame instead.
- Before sending, the page checks that a signed transaction is the one it asked for.
- The address shown and paid is computed in the browser from the link. If the server gives another one, the page hides the payment and says not to pay.
- It does the same for a balance that cannot be true, such as a negative one: the amount asked never exceeds the one in the link. A network fee above 5 XLM is not signed.
- Only the contracts of the real XLM and USDC are shown by name. Any other token is "an unknown token" with its contract ID, next to every amount, and with a warning in the payment step. The name it gives itself is quoted once, cleaned and cut to 12 characters. If it declares an absurd number of decimals, amounts are in raw units.
- XLM or USDC held by an address that expects another token is shown, and the refund address can take it back from the page, with the link of the call: after the date, the page says to keep it. If the refund address is a contract, it has to do it itself.
- An accepted call says nothing about who made the link, and the warning about the unknown contract (`UNKNOWN_TARGET`) is always shown, even for the sample contract, which is named as such. Once the call is made, the checks are folded.

## Limits

- The merchant only sees the payment of another refund address with the payer's link; an announcement only lets a watcher find it ([why](#what-the-merchant-sees)).
- The form makes one-time calls of one step, in XLM or USDC. Permanent addresses and calls of several steps are shown and can be paid from a link, with the payer's refund address, but the form does not create them.
- The form uses a random salt: if the link is lost, the call cannot be rebuilt.
- Money in another token is only looked for in XLM and USDC. Another token can be taken back with the [SDK](sdk.md).
- The sample contract keeps one total per invoice number, and anyone can pay any number.
- The public RPC server is the only one used. When it is down, the page says so, and only what is in the link can be read.
- Testnet only. The contracts have not been audited.

## Tests

`npm run check` and `npm test` need no browser. `npm run e2e:install` downloads Chromium into `web/.browsers`, which `setup` keeps, then `npm run e2e` plays the built page: create, announce, pay and trigger in XLM and USDC, refund after the date, a first visit without a wallet, refusals, a merchant's link paid by another account, the same paid from outside by a payer without an account, whose link the merchant opens in another browser, a call that fails once it was paid elsewhere, what a payer can send to the merchant, a payment link of OrbitPay paid from the form, a permanent address after its call, with thousands of events, with events that cannot be read, or used from another tab, a partial payment and a wrong token taken back by the refund account, a server that is down, slow, loses its answers or lies about the address, the balance or the fee, imitation tokens, repeated clicks, and a simulated wallet extension. Accessibility (axe) and overflow at 360 and 1280 px are checked on the main states.

The network is replayed from `web/e2e/recordings/`; a request that was not recorded fails. Other tests make up the server's answers, among them the ones where money is taken back: these were not played on testnet. `npm run e2e:record` plays the same tests on testnet, prints the transactions and rewrites the recordings. The test keys follow the name and time of each recording, so they are public.

### By hand, with the real extension

The simulated extension covers the connection, not the signature.

#### Tried by a person

On 2026-12-27 the author used the live page with the Varial extension 5.55.0, on Test Net, with a new account made for this test, and our sample contract:

| Step | Result |
|---|---|
| Pay the copied address from the wallet's **Send** screen: 5 XLM, no memo ([screenshot](images/varial-send.png)) | [Transfer](https://stellar.expert/explorer/testnet/tx/50ef25d2b4055ce6d09fc9f08b80564324a2cb67d85176c6c234b01fd14916e5). The page saw it |
| Trigger the call, signed in the wallet | [Call](https://stellar.expert/explorer/testnet/tx/7af58bd1fb668354430846ad64cbe69fc9974a9cec012ac040897a843bfe9daf): invoice 76162 is paid |
| Decline a request in the wallet | The page says "The request was declined in the wallet", then "Nothing was sent. Try again when you are ready." |
| Pay another address with the page's own button, then trigger the call | [Transfer](https://stellar.expert/explorer/testnet/tx/7d19361ef81d8970c53f5128a6560f31a3fdcf0e2750cb0701a94bd861b23b51), [call](https://stellar.expert/explorer/testnet/tx/9428036f0c8af15c082ab47a5dfe402b5159c5744934a9fb70504efa6a34a825): invoice 389269 is paid |

A third address was [paid](https://stellar.expert/explorer/testnet/tx/9977f7f11cb4593c70676ebd433fb658531265ff6cefdaeb21af4500bbbd9095) from the same account, and its call was not triggered during the test.

Not tried: USDC, a refund, an announcement, the warning on Main Net, an older extension.

#### Steps

To check before a release:

1. Connect Varial: the header shows the right address. Decline once: the page says so.
2. Switch the wallet to Main Net: the page warns. Switch back to Test Net: the warning goes.
3. Pay in XLM, then in USDC, and approve in the extension. Decline one: nothing is sent.
4. Trigger a call, then a refund after its date, and announce a call.
5. Copy the address and pay it from the send screen of a wallet that accepts contract addresses (C...).
6. If possible, repeat step 1 with a Freighter extension older than 5.50.
