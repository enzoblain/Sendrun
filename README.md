# Sendrun

> Turn a contract call into a Stellar address: money sent there pays for the call, and anyone can trigger it.

**Try it: <https://enzoblain.github.io/Sendrun/>** (Stellar testnet, no wallet needed)

![Creating an address, paying it and triggering the call in the web app](docs/images/web-app.gif)

Or, from a clean clone, with Node 22.18+ and nothing else:

```bash
npm run demo
```

Built for **Stellar Hacks: Full Orbit**. Testnet only, not audited.

## Try it in two minutes

**In the browser.** Open the [web app](https://enzoblain.github.io/Sendrun/).

1. Click **Try it with a test account**. The page makes a throwaway key with free test money, checks the call by simulation, and shows "Accepted: keep the payment link".
2. Click **Open the payment page**, then **Pay 5 XLM**. This is an ordinary transfer to an address where no contract exists yet.
3. Click **Trigger the call**. The page shows "Invoice … is paid", with links to both transactions.

To see a refusal, choose **Deposit into a vault (gets refused)** in the form.

**In a terminal.** `npm run demo` needs no key, no wallet, no Rust and no Stellar CLI. It pays contracts deployed by two other teams, which know nothing about Sendrun, in four cases: an invoice overpaid then paid twice, a late payment, a payment in USDC triggered by the [watcher](docs/watcher.md), and a payment link of a second team. It prints every transaction and ends with `PASS` or `FAIL`. From a clean clone on 2026-12-25, it took 64 seconds, installation included. [What it does](docs/demo.md)

## Claims and proofs

Everything below was checked on 2026-12-25. Transactions are on testnet.

| Claim | Proof |
|---|---|
| A plain transfer ends up paying an invoice in another team's unmodified contract | Inlet: [transfer](https://stellar.expert/explorer/testnet/tx/93d90be0df35dbcec052264b7a7659913eb949ee0bd6b3d2785503a01587b89d), then [call](https://stellar.expert/explorer/testnet/tx/48059ef66edc54144488075fface14db60c892771b7feef15582912a7792f189). OrbitPay: [transfer](https://stellar.expert/explorer/testnet/tx/6cb2e8159dca54a49949aa35acd90bcce984145cff764a2c9d2c8cba4a2c3b63), then [call](https://stellar.expert/explorer/testnet/tx/4a2cf33ed43f6b65de95eaa8da5dead3609c18e2244bef52fd888266672bf811) |
| Anyone can trigger the call | those transfers and calls come from different accounts; `run` [asks for no signature](soroban/factory/src/lib.rs#L131) |
| The address is computed before anything is deployed there | [`deployed_address`](soroban/factory/src/lib.rs#L153) in the factory, and the same result [in the SDK](contracts/addresses.json), tested from both sides |
| Every detail of the call is in the address | test [`every_detail_of_the_call_is_in_the_address`](soroban/factory/src/test.rs#L422) |
| What is paid in excess comes back in the same transaction | [27 XLM received, 25 paid, 2 returned](https://stellar.expert/explorer/testnet/tx/48059ef66edc54144488075fface14db60c892771b7feef15582912a7792f189) |
| A second payment and a late one come back once someone triggers the refund | second: [transfer](https://stellar.expert/explorer/testnet/tx/cde179f36c484b949006adbfef04426dd943af64902790da767332a039f27ded), [refund](https://stellar.expert/explorer/testnet/tx/eee1888bce49cd80ee6524fe2c8efa157cd0d4ef980909c53116901b81fdd8e0). Late: [transfer](https://stellar.expert/explorer/testnet/tx/b8a73f7c4159b10dba203c6a225dbf81db0c37c2f3b8ec0945c666df6a53681a), [refund](https://stellar.expert/explorer/testnet/tx/6093518acc8ae1dd8060814f88408ad84d854a49b8a0703fee57f1d0e1001494) |
| A one-time call pays exactly its amount, or nothing moves | test [`a_one_time_call_must_spend_exactly_its_amount`](soroban/factory/src/test.rs#L740) |
| A thief can neither change the call nor take the money | tests [`a_thief_cannot_use_a_modified_call_or_take_the_money`](soroban/factory/src/test.rs#L455) and [`a_deployed_relay_cannot_be_emptied_directly`](soroban/factory/src/test.rs#L474) |
| Nobody administers the contracts | [factory](soroban/factory/src/lib.rs) and [relay](soroban/relay/src/lib.rs): no administrator and no upgrade function |
| It works with USDC | Circle's test USDC: [transfer](https://stellar.expert/explorer/testnet/tx/bdf06d41be4d19060744b5a45dcb75f165a76b6cb73fe8f3b917090f107a5fae), [call made by the watcher](https://stellar.expert/explorer/testnet/tx/98292e100739ac2624e70ef3f38c3018064ebe6cd46bf76f43f235f223e77b43) |
| Targets that would lose the money are refused, when the simulation shows it | [tests of refused targets](sdk/test/client.test.ts#L188); what it cannot see is in the [limits](#limits) |
| The web app does not trust the server for the address to pay | test [`an address given by the server is never shown nor paid`](web/e2e/trust.spec.ts#L35) |
| It works from the live page | [transfer](https://stellar.expert/explorer/testnet/tx/231deb0baebc622078eb04255ecdf42764969867765f66f2f85669e89fb41e6b), [call](https://stellar.expert/explorer/testnet/tx/c798e3730644476442d06267f50f967c4e682f517f81bd766cd3e4d977a1b7e1): the ones of the animation above |

| Contract on testnet | ID |
|---|---|
| Factory | [`CCJDGGP5B64VUOG37ZHYCOXPUN7CZX7WTK6Y4WXA45IMMFWWG72R3DRJ`](https://stellar.expert/explorer/testnet/contract/CCJDGGP5B64VUOG37ZHYCOXPUN7CZX7WTK6Y4WXA45IMMFWWG72R3DRJ) |
| Rehearsal, only used in simulations | [`CBC2HJMS43LSYN24VPVXXA53WIRGMF4BKWAGSZXCTMX4TADDDMABSW7Q`](https://stellar.expert/explorer/testnet/contract/CBC2HJMS43LSYN24VPVXXA53WIRGMF4BKWAGSZXCTMX4TADDDMABSW7Q) |
| Sample shop, a target for trials | [`CDVT2MHABA6XZ4QQA7AIJCNRLU6SDKKQGXF4Y2KXPOODO5ADIKZWLY3V`](https://stellar.expert/explorer/testnet/contract/CDVT2MHABA6XZ4QQA7AIJCNRLU6SDKKQGXF4Y2KXPOODO5ADIKZWLY3V) |
| Inlet, another team | [`CDOH2XG6FKI5WXO7Q37CWNTLZQBKLA2BALTLNK2AG7C4SP4U7JTZEOXL`](https://stellar.expert/explorer/testnet/contract/CDOH2XG6FKI5WXO7Q37CWNTLZQBKLA2BALTLNK2AG7C4SP4U7JTZEOXL) |
| OrbitPay, another team | [`CC6QNCFMTSBRP7MANJ6YBEHHHWWYKBMBCI5BYRPDC27E3NAF2LOAK5PN`](https://stellar.expert/explorer/testnet/contract/CC6QNCFMTSBRP7MANJ6YBEHHHWWYKBMBCI5BYRPDC27E3NAF2LOAK5PN) |

Building the source gives the same hashes as the factory, the relay and the rehearsal contract on testnet. They are listed in [docs/api.md](docs/api.md).

## The problem

On Stellar, sending tokens to a contract does not run it. The money arrives, but the contract does not learn which invoice it was for.

Protocol 30 brought [muxed contract addresses](https://github.com/stellar/stellar-protocol/blob/1ae39233055a0fb94bb737650a39ede8d77d924c/core/cap-0084.md): a payment can carry a number, such as the invoice's. The number is written in the transfer's event, which contracts cannot read. [This transfer](https://stellar.expert/explorer/testnet/tx/a7582642f5149730bfe65c425cbd10945dd10b435d843038e5d54fc76639603f) sent money to our sample shop with the number 42: nothing but the transfer happened.

So someone has to tell the contract. We read the code of sixteen entries of this hackathon that accept such transfers: in each, the function that credits one [needs the signature of one particular key](docs/comparison.md#who-may-credit-a-plain-transfer), held by the merchant or by a server. If that key is lost, late or wrong, so is the credit.

This matters to whoever wants a contract to be paid from the "Send" screen of a wallet: a merchant with invoices in a contract, a team that cannot modify a contract already deployed, or a payer who does not want to connect a wallet to a new site.

## How it works

```mermaid
flowchart LR
    Call["Full call:<br/>contract, function, arguments,<br/>amount, date, refund address"] -->|hash| Address["Stellar address"]
    Payer -->|plain transfer| Address
    Anyone -->|trigger| Address
    Address -->|"in time: makes the call"| Target["Target contract"]
    Address -->|"excess, second or late payment"| Refund["Refund address"]
```

1. **Create.** The address is derived from a hash of the whole call. Changing anything gives another address.
2. **Pay.** Money is sent there like to any contract address. Nothing is deployed yet, and nothing runs by itself.
3. **Trigger.** Anyone, for a small network fee, asks the factory to deploy a relay at the address. The relay can only make that call or refund. If the call fails, the money stays; after the date, anyone can trigger the refund.

An address can also be permanent, and run its call for each payment. If it has no end date, only its refund address can take money back.

| Part | Role |
|---|---|
| [Factory and relay](docs/api.md) | Soroban contracts: derive the address with the deployer API, then make the call and authorize the target's token transfer in the name of the address |
| [SDK](docs/sdk.md) | TypeScript, for Node and browsers: builds the call from the target's interface, simulates it with a payment, and answers accepted, refused or "could not be checked" |
| [Web app](docs/web.md) | static page without a server: the call is in the payment link, after `#`. Works with a test account, or with the Varial (formerly Freighter) extension, [not yet tested for real](#limits) |
| [Watcher](docs/watcher.md) | one way to trigger paid addresses, with no special right and no database. It finds the calls that were announced on chain or given to it, and spends at most a daily budget in fees |

## Limits

**Before you use it**
- The contracts have not been audited, and run on testnet only.
- Connecting and signing with the real wallet extension have not been tested with this version. Connecting was tested [with a simulated one](docs/web.md#tests), and payments with test accounts.
- If the payer is already in your app, a "Pay" button that calls the contract is enough. You do not need Sendrun.

**Who can pay**
- The wallet must be able to send to a contract address (`C…`). A classic payment cannot: its destination [can only be an account](https://github.com/stellar/stellar-xdr/blob/579a90b2654e3811e8b672e128a5e094c7325b27/Stellar-transaction.x#L92-L97). Do not expect to pay from an exchange; we tested none.
- The wallet shows an address that nobody can read. The payer has to trust the payment page, or check the call there.

**What can be paid**
- Only functions that anyone may call and pay for. If the target needs someone else's signature, the call is [refused](sdk/test/client.test.ts#L188).
- The target sees the paid address as the payer. One that credits its payer, such as a vault, would give the deposit to an address nobody controls. The SDK refuses those it detects, [by what they write](docs/sdk.md#limits); the contracts [do not detect them](soroban/factory/src/test.rs#L728).
- A simulation shows what a contract does now. A hostile one can recognize the simulation and behave differently later. If the target changes before the trigger, the money follows.

**Triggering**
- Nothing is automatic. Someone has to trigger the call and pay its fee: 0.01 to 0.18 XLM in the calls above. A contract is deployed for each address.
- Nobody hosts a watcher today. The web app offers the trigger to whoever opens the link.
- Public servers keep events for about 7 days. After that, a watcher no longer finds a call by itself. The payment link still works, for the call and for the refund, [even when the network has archived the contracts](docs/testnet.md#what-happens-to-an-archived-entry).
- **If the payment link is lost, the money is stuck.** The address does not give the call back.
- Two links for one invoice, such as with two refund addresses, are two addresses. Only the target can refuse the second payment.

**Testnet** is wiped a few times a year. The contracts, the examples and the transactions above will then disappear; [how to deploy again](docs/testnet.md#when-testnet-is-reset).

## Similar projects

We read their code on 2026-12-25. Details, with a link to the lines: [docs/comparison.md](docs/comparison.md).

| Project | What it does | What it does better | What differs here |
|---|---|---|---|
| [Memoless](https://github.com/Eras256/memoless) | invoice address derived from its terms, collected by anyone | used once on mainnet, detects an edited invoice, collects any token | can only pay a payee: no contract call, no refund |
| [Kite](https://github.com/Kite-01/stellar-contracts) | payment address derived from its terms, with refunds | swaps, fees, payouts on other chains | an operator settles, to a merchant; an administrator can upgrade the factory |
| [Hindsight](https://github.com/codeswithroh/hindsight) | proves a payment to a contract with the validators' signatures, without a trusted key | accepts classic payments, so also wallets that Sendrun cannot serve | the paid contract has to use its proofs, 2 to 6 minutes later |
| [Doorbell](https://github.com/Xclusivkhodes/doorbell) | muxed address per customer, with rules for the money | addresses are free; its keeper is hosted | a listed keeper credits; rules are chosen from a list |
| [Inlet](https://github.com/nurettebayosa/inlet) | invoices in a vault, with a muxed address each | addresses are free; sign-up with a passkey | the owner records a plain transfer |
| [Waypoint](https://github.com/0xChintan/waypoint-stellar) | muxed address per payment, followed by a server | webhooks, dashboard, automatic refunds | a server tells which payment is which |
| [Daimo Pay](https://github.com/daimo-eth/sdk) | the same mechanism on EVM chains, call and refund included | pays from other chains and tokens | not on Stellar |

An address that stands for a call is therefore not a new idea. We found no Stellar repository that combines an arbitrary call, an unmodified target, a trigger open to anyone and a refund ([how we searched](docs/comparison.md#how-we-searched), 2026-12-25).

## Development

| Folder | Content |
|---|---|
| `soroban/` | contracts: `factory`, `relay`, the `call` types they share, `rehearsal` for simulations, `shop` with sample targets |
| `sdk/` | TypeScript SDK |
| `watcher/` | triggers paid addresses |
| `web/` | web app |
| `examples/` | the demo, and examples already played |
| `scripts/` | starts the root commands from a clean clone |
| `contracts/` | example data tested by both the contracts and the SDK |
| `docs/` | guides: [contracts](docs/api.md), [SDK](docs/sdk.md), [watcher](docs/watcher.md), [web app](docs/web.md), [demo](docs/demo.md), [testnet](docs/testnet.md), [comparison](docs/comparison.md); [submission](docs/submission.md), [roadmap](docs/roadmap.md), contributor rules |

### Prerequisites

Node 22.18+. For the contracts only: Rust 1.91+ with the `wasm32v1-none` target, and the [Stellar CLI](https://developers.stellar.org/docs/tools/cli) 28.1.

### Commands

```bash
# Web app, on http://localhost:5173
cd web && npm run setup && npm run dev

# Contracts: the tests load the built relay
cd soroban && stellar contract build && cargo test

# SDK
cd sdk && npm ci && npm run build && npm test

# Watcher: needs WATCHER_SECRET_KEY, see .env.example
cd watcher && npm run setup && npm start
```

The tests need no network: they replay recorded testnet answers. The browser tests of the web app are in [its guide](docs/web.md#tests), the options of the watcher in [its own](docs/watcher.md).

## What comes next

A test with the real wallet extension, a hosted watcher, then an audit before any use on mainnet.

## Credits and license

The demo pays [Inlet](https://github.com/nurettebayosa/inlet) (Apache-2.0) and [OrbitPay](https://github.com/GPOLNFT/orbitpay) (MIT), two other entries of this hackathon, in the contracts they deployed. Thanks to both teams, who did not take part and do not endorse Sendrun. None of their code is copied here.

Made by [enzoblain](https://github.com/enzoblain). [Apache License 2.0](LICENSE).
