# Sendrun

> Turn a contract call into a Stellar address: money sent there pays for the call, and anyone can trigger it.

An example: a small shop takes payments through an invoice contract. A client sends 25 XLM to that contract, from any wallet that can send to a contract address. The money arrives, but the invoice stays open: a contract does not learn of a transfer until someone calls it, and here only the shop's server may report it. **If that server is down, the client has paid and the contract does not know.**

With Sendrun, the address itself means "pay invoice 42". Once the money is there, anyone with the full call (the payment link holds it, and so does an announcement) can trigger it; otherwise the money can be refunded. It works with calls that anyone can make and that give nothing to the payer, such as paying an invoice. The target contract is not modified.

Why not a "Pay" button? It is enough for a client connected to the shop's app. Sendrun is for the one who can only send money, from a [wallet that accepts contract addresses](#limits).

Muxed addresses (`W…`) label a payment. A Sendrun address makes the call, once someone triggers it.

**Try it: <https://enzoblain.github.io/Sendrun/>** (no wallet needed)

![Creating an address, paying it and triggering the call in the web app](docs/images/web-app.gif)

Built for **Stellar Hacks: Full Orbit**. Testnet only, not audited.

## For judges

| Criterion | Where to look |
|---|---|
| Working product | the live page, from a test account to a call on testnet; `npm run demo` ends with `PASS` or `FAIL` |
| Innovation | [the code of similar projects](docs/comparison.md), and what each does better |
| Market fit | [who has the problem, with public facts](#the-problem). We have no users yet |
| Code quality | [CI](https://github.com/enzoblain/Sendrun/actions/workflows/ci.yml) tests every component, and fails if a Linux build of the contracts does not give the published [hashes of the deployed ones](docs/api.md#check-what-is-deployed) |

## Try it in two minutes

**In the browser:**

1. **Try it with a test account** makes a throwaway key with test money.
2. **Open the payment page**, then **Pay 5 XLM**: an ordinary transfer.
3. **Trigger the call**: the page shows "Invoice … is paid".

**In a terminal**, with Node 22.18+ only:

```bash
npm run demo
```

It pays contracts of two other teams, overpaid, twice, late and in USDC. The merchant is ours. [Details](docs/demo.md)

**From another chain.** On 2026-12-27, a script burned 1 test USDC on Arc Testnet, and it paid an invoice that our own merchant had opened in an Inlet vault on Stellar testnet, through Circle's CCTP. Two payments so far, between test networks, the second [stopped after the burn, then finished](docs/demo.md#pay-from-another-chain); the web page does not do it.

## The problem

In the sixteen entries of this hackathon we read that credit a plain transfer, [only keys chosen in advance](docs/comparison.md#who-may-credit-a-plain-transfer) can do it. Since [protocol 30](https://github.com/stellar/stellar-protocol/blob/1ae39233055a0fb94bb737650a39ede8d77d924c/core/cap-0084.md), a transfer can carry a number, but the contract cannot read it. Unless it was [written for payment proofs](docs/comparison.md#hindsight), it has to trust whoever reports the payment. The payer only sends money, without connecting to the team's app.

Public facts on nearby problems, read on 2026-12-26. We found no public request for Sendrun itself.
- [Stellar protocol meeting, July 16, 2026](https://developers.stellar.org/meetings/2026/07/16/protocol#cap-84-follow-up-why-muxed-contract-addresses): "a contract invocation cannot carry a memo". A team said it ran a relayer because on and off ramps could not deposit directly to a contract address. The notes add that muxed contract addresses would remove that relayer: that case would not need Sendrun.
- The Stellar Community Fund lists [$120.0K awarded to Latch](https://communityfund.stellar.org/project/latch-olg), a project to route deposits to contract accounts. It may be the same team.

## How it works

```mermaid
flowchart LR
    Call["Full call:<br/>contract, function, arguments,<br/>amount, date, refund address"] -->|hash| Address["Stellar address"]
    Payer -->|plain transfer| Address
    Anyone["Anyone with<br/>the full call"] -->|trigger| Address
    Address -->|"in time: makes the call"| Target["Target contract"]
    Address -->|"excess, second or late payment"| Refund["Refund address"]
```

1. **Create.** The address is a hash of the whole call: changing anything gives another address.
2. **Pay.** Nothing is deployed yet.
3. **Trigger.** Anyone with the full call can ask the [factory](docs/api.md) to deploy a relay at the address. The relay can only make the call or refund.

A merchant shares a request, not a final address: each payer says where a refund should go, and gets their own address for the same call. The page of one does not show the payment of another: the payer sends their own link to the merchant, who sees the payment there and can trigger the call.

The [SDK](docs/sdk.md) simulates a call with a payment before giving an address. The [web app](docs/web.md) has no server. The [watcher](docs/watcher.md) triggers paid addresses, with no special right.

### Built with Stellar

- **Derived contract addresses**: the factory [knows the address](soroban/factory/src/lib.rs#L153) before deploying there.
- **Stellar Asset Contracts** hold [XLM and USDC](sdk/src/network.ts#L33) for an address without a contract.
- **Authorization trees**: the relay [authorizes the target's nested transfer](soroban/relay/src/lib.rs#L82) as the payer.
- **Simulation**: the SDK [plays the call](sdk/src/rehearse.ts#L138) without a signature.

## Claims and proofs

Checked on 2026-12-25, on testnet. Factory: [`CCJDGGP5B64VUOG37ZHYCOXPUN7CZX7WTK6Y4WXA45IMMFWWG72R3DRJ`](https://stellar.expert/explorer/testnet/contract/CCJDGGP5B64VUOG37ZHYCOXPUN7CZX7WTK6Y4WXA45IMMFWWG72R3DRJ). Other contracts and code hashes: [docs/api.md](docs/api.md#contracts-on-testnet).

| Claim | Proof |
|---|---|
| A plain transfer ends up paying an invoice in another team's unmodified contract | our own merchant opened both invoices, the first in a vault made by Inlet's factory. Inlet: [transfer](https://stellar.expert/explorer/testnet/tx/93d90be0df35dbcec052264b7a7659913eb949ee0bd6b3d2785503a01587b89d), [call](https://stellar.expert/explorer/testnet/tx/48059ef66edc54144488075fface14db60c892771b7feef15582912a7792f189). OrbitPay: [transfer](https://stellar.expert/explorer/testnet/tx/6cb2e8159dca54a49949aa35acd90bcce984145cff764a2c9d2c8cba4a2c3b63), [call](https://stellar.expert/explorer/testnet/tx/4a2cf33ed43f6b65de95eaa8da5dead3609c18e2244bef52fd888266672bf811) |
| Anyone with the full call can trigger it | those transfers and calls come from different accounts; `run` [asks for no signature](soroban/factory/src/lib.rs#L131) |
| The address depends on every detail of the call | [test](soroban/factory/src/test/diversion.rs#L5) |
| An excess goes to the refund address in the same transaction | [27 XLM received, 25 paid, 2 returned](https://stellar.expert/explorer/testnet/tx/48059ef66edc54144488075fface14db60c892771b7feef15582912a7792f189) |
| So do a second and a late payment, once someone triggers it | second: [transfer](https://stellar.expert/explorer/testnet/tx/cde179f36c484b949006adbfef04426dd943af64902790da767332a039f27ded), [refund](https://stellar.expert/explorer/testnet/tx/eee1888bce49cd80ee6524fe2c8efa157cd0d4ef980909c53116901b81fdd8e0). Late: [transfer](https://stellar.expert/explorer/testnet/tx/b8a73f7c4159b10dba203c6a225dbf81db0c37c2f3b8ec0945c666df6a53681a), [refund](https://stellar.expert/explorer/testnet/tx/6093518acc8ae1dd8060814f88408ad84d854a49b8a0703fee57f1d0e1001494) |
| The money of a one-time address cannot be diverted: another call, another amount or a direct withdrawal fails | tests: [call](soroban/factory/src/test/diversion.rs#L38), [amount](soroban/factory/src/test/paying.rs#L155), [withdrawal](soroban/factory/src/test/diversion.rs#L57) |
| Nobody administers the contracts | [factory](soroban/factory/src/lib.rs) and [relay](soroban/relay/src/lib.rs): no administrator, no upgrade |
| A real wallet can pay from its own send screen | a person, on 2026-12-27, with the Varial extension 5.55.0 and a new test account: 5 XLM to the copied address ([screenshot](docs/images/varial-send.png), [transfer](https://stellar.expert/explorer/testnet/tx/50ef25d2b4055ce6d09fc9f08b80564324a2cb67d85176c6c234b01fd14916e5)), then [the call](https://stellar.expert/explorer/testnet/tx/7af58bd1fb668354430846ad64cbe69fc9974a9cec012ac040897a843bfe9daf), signed in the wallet from the live page. Our sample contract |
| It works with USDC | Circle's test USDC: [transfer](https://stellar.expert/explorer/testnet/tx/bdf06d41be4d19060744b5a45dcb75f165a76b6cb73fe8f3b917090f107a5fae), [call by the watcher](https://stellar.expert/explorer/testnet/tx/98292e100739ac2624e70ef3f38c3018064ebe6cd46bf76f43f235f223e77b43) |
| USDC from another chain can pay an invoice | two payments on 2026-12-27, by a script, between test networks; our own merchant opened the vaults and the invoices. The first: [1 USDC burned on Arc Testnet](https://explorer.testnet.arc.io/tx/0x6051c28c61dee7a71430193f96f8fdd308dff638a02b5d840ee1673cb9b32cf7), [the same amount brought to the address by Circle's forwarder](https://stellar.expert/explorer/testnet/tx/c71ef6ff40ac6bb4abb819f58d722c0af896ee3873e7740038d1b424bd85955e), [call](https://stellar.expert/explorer/testnet/tx/288515b5724d533edc94df1f7fc826bf1269b2eeb7e24f198647bdfe602a1965) in another team's unmodified contract |
| Targets seen to fail or lose the money are refused | [tests](sdk/test/client/refused.ts#L59) |
| The web app computes the address itself | [test with a lying server](web/e2e/trust.spec.ts#L14); from the live page: [transfer](https://stellar.expert/explorer/testnet/tx/231deb0baebc622078eb04255ecdf42764969867765f66f2f85669e89fb41e6b), [call](https://stellar.expert/explorer/testnet/tx/c798e3730644476442d06267f50f967c4e682f517f81bd766cd3e4d977a1b7e1) |

## Limits

**You can lose money**
- The contracts are not audited.
- **If the payment link is lost, the money is stuck.** The address does not give the call back.
- Refunds go to the address written in the call. The web app asks the payer for it; an address received another way may refund someone else. If it cannot receive the token, the money waits.
- A target that credits its payer would give the deposit to an address nobody controls. The SDK refuses [those it detects](docs/sdk.md#limits); the contracts [do not](soroban/factory/src/test/diversion.rs#L84).
- A simulation shows the present. A hostile target can recognize it, and if the target changes before the trigger, the money follows. Whoever triggers also picks the moment, so a swap can be [sandwiched](docs/api.md#what-the-contracts-cannot-check).
- Two refund addresses, or two links, for one invoice are two addresses: only the target can refuse the second payment.
- A permanent address can run again whenever its balance reaches the amount, so two payments can end in one run. Its refund address can take everything at any time, other people's payments included. The form of the web app creates none.

**It may not fit**
- The wallet must be able to send to a contract address (`C…`). Varial [was tried](docs/web.md#tried-by-a-person); the rest was read in code or documentation on 2026-12-26:
  - **Can:** Varial (formerly Freighter) 5.55.0, in XLM. Its code makes it [a token transfer](https://github.com/stellar/freighter/blob/bad38ffc05714e10d5ea2298c2cec180337e25f2/extension/src/popup/views/Send/index.tsx#L92-L96), [XLM included](https://github.com/stellar/freighter/blob/bad38ffc05714e10d5ea2298c2cec180337e25f2/extension/src/popup/components/send/SendAmount/hooks/useSimulateTxData.tsx#L520-L522). As written, Blockradar sends [tokens such as USDC, not XLM](https://docs.blockradar.co/en/use-cases/withdraw-stablecoins#stellar-recipient-addresses).
  - **Cannot, or not listed:** a [classic payment](https://github.com/stellar/stellar-xdr/blob/579a90b2654e3811e8b672e128a5e094c7325b27/Stellar-transaction.x#L92-L97). Kraken lists [only `G` and `M` addresses](https://support.kraken.com/articles/360001474826-supported-address-formats-for-cryptocurrency-withdrawal) for XLM: do not count on a withdrawal from an exchange.
- From another chain, only [our script](docs/demo.md#pay-from-another-chain) was tried, twice, from Arc Testnet. It relies on Circle's signature and contracts, and on someone to finish it on Stellar. A refund goes to a Stellar address, never back to the first chain.
- The wallet shows an address nobody can read: the payer relies on the payment page.
- The target's function must be open to anyone.
- **One real wallet was tried, by one person, the author**: Varial 5.55.0, in XLM, on our sample contract ([what was done](docs/web.md#tried-by-a-person)). USDC, refunds and announcements were not signed in it.

**Someone has to act**
- Nothing is automatic. The trigger cost 0.01 to 0.18 XLM in the calls above, and nobody hosts a watcher today.
- **The merchant does not see every payment.** A payer with another refund address pays another address: the merchant sees it only with the payer's link. An announcement, which takes a signature, only lets a watcher find it. The page tells the payer to [send that link](docs/web.md#what-the-merchant-sees).
- An incomplete payment does not run the call. It waits for the rest, for the refund address to take it back, or for the date.
- If the call fails, the money waits for a later try, or for the date. A permanent address may have no date: then only its refund address can take the money back.
- After about 7 days, public servers forget events: a watcher no longer finds a call by itself. The payment link [still works](docs/testnet.md#what-happens-to-an-archived-entry).
- Testnet is wiped a few times a year, [with everything above](docs/testnet.md#when-testnet-is-reset).

## Similar projects

Read in their code on 2026-12-25.

| Project | Better | Different |
|---|---|---|
| [Memoless](https://github.com/Eras256/memoless): invoice address derived from its terms, collected by anyone | used on mainnet, detects an edited invoice | only pays a payee: no contract call, no refund |
| [Kite](https://github.com/Kite-01/stellar-contracts): payment address derived from its terms, with refunds | swaps, payouts on other chains | an operator settles, an administrator can upgrade |
| [Hindsight](https://github.com/codeswithroh/hindsight): proves to a contract that a payment happened | works with classic payments | the contract has to be written for its proofs |
| [Daimo Pay](https://github.com/daimo-eth/sdk): the same mechanism on EVM chains | pays from other chains and tokens | not on Stellar |

An address that stands for a call is not a new idea. We found no Stellar repository that combines an arbitrary call, an unmodified target, a trigger open to anyone with the call, and a refund ([how we searched](docs/comparison.md#how-we-searched)). [Others, and the code of all](docs/comparison.md)

## Layout and credits

`soroban/` contracts, `sdk/`, `watcher/`, `web/`, `examples/` the demo, `docs/` guides. [Build and test](docs/development.md)

All written during the hackathon; the contracts started from trials made on 23 December 2026. The demo pays [Inlet](https://github.com/nurettebayosa/inlet) (Apache-2.0) and [OrbitPay](https://github.com/GPOLNFT/orbitpay) (MIT), whose teams did not take part and do not endorse Sendrun.

Made by [enzoblain](https://github.com/enzoblain). [Apache License 2.0](LICENSE).
