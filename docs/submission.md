# Submission

Texts to paste in the DoraHacks form, and the script of the video. Facts are the ones of the [README](../README.md), which gives the date of each check.

## Texts to paste

**Name**

> Sendrun

**One-line pitch**

> Turn a contract call into a Stellar address: money sent there pays for the call, and anyone can trigger it.

**Track**

> Open

**Description**

> An example: a small shop takes payments through an invoice contract. A client sends 25 XLM to that contract, from any wallet that can send to a contract address. The money arrives, but the invoice stays open: a contract does not learn of a transfer until someone calls it, and here only the shop's server may report it. If that server is down, the client has paid and the contract does not know.
>
> With Sendrun, the address itself means "pay invoice 42". Once the money is there, anyone with the full call (the payment link holds it, and so does an announcement) can trigger it; otherwise the money can be refunded. It works with calls that anyone can make and that give nothing to the payer, such as paying an invoice. The target contract is not modified.
>
> Why not a "Pay" button? It is enough for a client connected to the shop's app. Sendrun is for the one who can only send money, from a wallet that accepts contract addresses.
>
> Muxed addresses label a payment. A Sendrun address makes the call, once someone triggers it.
>
> The merchant picks a contract, a function and an amount, and shares a payment link. The payer says where a refund should go, gets their own address for that call, and sends the money like to any contract address. Anyone with the full call can then trigger it, such as the merchant once the payer sends back their own link: a small contract is deployed at the address, pays the target, and returns any excess. A late or second payment to the same address goes back to the refund address once someone triggers it.
>
> The money can also come from another chain: on 27 December 2026, a script burned 1 test USDC on Arc Testnet, and it paid an invoice that our own merchant had opened in another team's contract on Stellar testnet, through Circle's CCTP. There were two such payments, between test networks; the web page does not do it.
>
> Try it without a wallet: https://enzoblain.github.io/Sendrun/
> Or run it from a clean clone, with Node 22.18+ only: npm run demo

**Problem**

> For a team whose contract takes payments, when the payer only sends money and is not connected to the team's app. On Stellar, sending tokens to a contract does not run it. Muxed contract addresses let a transfer carry an invoice number, but only in an event, which contracts cannot read. So a contract that was not written for payment proofs has to trust whoever reports the payment. We read the code of sixteen entries of this hackathon that credit plain transfers: in each, only keys chosen in advance by the project or the merchant can do it. We have no users yet, and found no public request for Sendrun itself.

**Solution**

> The address is a hash of the whole call: contract, function, arguments, amount, date and refund address. The money can only make that call or be refunded, so whoever triggers it cannot redirect the money, only choose the moment. The SDK simulates the call with a payment first, and refuses the targets it sees would fail or lose the money.

**What to look at**

> 1. An invoice of another team's contract, overpaid by a plain transfer: https://stellar.expert/explorer/testnet/tx/93d90be0df35dbcec052264b7a7659913eb949ee0bd6b3d2785503a01587b89d
> 2. A stranger's account triggers the call; 25 XLM pay the invoice and 2 XLM come back: https://stellar.expert/explorer/testnet/tx/48059ef66edc54144488075fface14db60c892771b7feef15582912a7792f189
> 3. An invoice of the same contract, opened by our own merchant and paid from another chain: 1 USDC burned on Arc Testnet, https://explorer.testnet.arc.io/tx/0x6051c28c61dee7a71430193f96f8fdd308dff638a02b5d840ee1673cb9b32cf7, then the call on Stellar: https://stellar.expert/explorer/testnet/tx/288515b5724d533edc94df1f7fc826bf1269b2eeb7e24f198647bdfe602a1965
> 4. The table of claims and proofs in the README: https://github.com/enzoblain/Sendrun#claims-and-proofs

**Technology**

> Rust and soroban-sdk 28 for the contracts (deployer API, contract authorizations), TypeScript for the SDK and the watcher (RPC simulation, events and ledger entries), a static Vite page for the web app, Varial (formerly Freighter) for wallets, XLM and Circle's test USDC. Circle's CCTP and viem for the payment from Arc Testnet. Stellar testnet.

**Links**

> Repository: https://github.com/enzoblain/Sendrun
> Live app: https://enzoblain.github.io/Sendrun/
> Demo guide: https://github.com/enzoblain/Sendrun/blob/main/docs/demo.md
> Payment from another chain: https://github.com/enzoblain/Sendrun/blob/main/docs/demo.md#pay-from-another-chain
> Comparison with similar projects: https://github.com/enzoblain/Sendrun/blob/main/docs/comparison.md

Only if there is a video, add this line with its link:

> Video:

**Contracts on testnet**

> Factory: CCJDGGP5B64VUOG37ZHYCOXPUN7CZX7WTK6Y4WXA45IMMFWWG72R3DRJ
> Rehearsal (simulations only): CBC2HJMS43LSYN24VPVXXA53WIRGMF4BKWAGSZXCTMX4TADDDMABSW7Q
> Sample shop: CDVT2MHABA6XZ4QQA7AIJCNRLU6SDKKQGXF4Y2KXPOODO5ADIKZWLY3V

**Built during the hackathon**

> All of it: the contracts, the SDK, the watcher, the web app and the demo. The first commit is from 25 December 2026. The contracts started from trials made on 23 December, inside the period too.

**Limits**

> Not audited, testnet only. Nothing is automatic: someone has to trigger the call, and no watcher is hosted today. The wallet must be able to send to a contract address; a classic payment cannot. One real wallet was tried, by the author: Varial 5.55.0 paid an address from its own send screen (https://stellar.expert/explorer/testnet/tx/50ef25d2b4055ce6d09fc9f08b80564324a2cb67d85176c6c234b01fd14916e5), and signed the call (https://stellar.expert/explorer/testnet/tx/7af58bd1fb668354430846ad64cbe69fc9974a9cec012ac040897a843bfe9daf). USDC, refunds and announcements were not signed in it. Do not count on a withdrawal from an exchange. The payment from another chain was made twice, by a script, between test networks: it relies on Circle's signature and contracts and on someone to finish it on Stellar, and a refund can only go to a Stellar address. Contracts that credit their payer, or need another signature, are excluded. A simulation cannot see what a hostile contract will do later. If the payment link is lost, the money is stuck. Refunds go to the address written in the call. An incomplete payment does not run it. Two payers with two refund addresses pay two addresses for one invoice: only the target contract can refuse the second payment. The merchant does not see a payment made with another refund address until the payer sends their link; an announcement, which takes a signature, only lets a watcher find it.

## Video script, two minutes

Record the browser at 1280 x 720, with a new private window so that no personal account or bookmark shows. Have a terminal ready in a clean clone where `npm run demo` was already run once. Say the words slowly; they take about 1 min 45.

| Time | On screen | Say |
|---|---|---|
| 0:00 | the live page | "Take a small shop with an invoice contract. A client sends 25 XLM to it. The money arrives, but the invoice stays open until the shop's server reports it. If it is down, the contract does not know. Sendrun gives the call its own address." |
| 0:15 | click **Try it with a test account**; wait for "Accepted" | "I choose a call: pay this invoice, five XLM. The page simulates it with a payment, and accepts it. The address is a hash of the whole call." |
| 0:30 | click **Open the payment page**; point at the amount, the contract and the refund address | "The payer sees what will be called, how much, and until when. The refund already comes to this account. With a merchant's link, the page asks for the payer's address first." |
| 0:45 | click **Pay 5 XLM** | "This is a plain transfer. There is no contract at this address yet." |
| 0:55 | click **Trigger the call**; open "Call made" in the explorer | "Now anyone who has this link can trigger the call. A small contract is deployed at the address and pays the invoice. It can only do that, or refund." |
| 1:10 | terminal: `npm run demo`, scroll to an overpaid invoice | "It works with contracts that know nothing about us. These were deployed by two other teams, and our own merchant opened the invoices. Here, 27 XLM are sent for an invoice of 25: a stranger triggers it, and two come back." |
| 1:30 | back to the form: **Deposit into a vault (gets refused)**, **Create the address** | "Some contracts would lose the money. When the simulation shows it, no address is given." |
| 1:45 | the "Limits" section of the README | "It runs on testnet and is not audited. Someone has to trigger each call. Everything is in the README, with a proof for each claim." |

If a server is slow, cut the wait; do not replace a result with another one.
