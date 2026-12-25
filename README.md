# Sendrun

> Turn any contract call into a Stellar address: send money to it from your wallet, and the call runs.

Built for **Stellar Hacks: Full Orbit**.

## Demo

- **End-to-end on testnet, one command**: `npm run demo` pays unmodified contracts of two other teams with ordinary transfers, refunds an overpayment, a second payment and a late one, and prints every transaction ([what it does, credits, examples already played](docs/demo.md))
- Live app: _coming soon_
- Demo video: _coming soon_

## The problem

Sending tokens to a Stellar contract does not run it: the contract does not learn that an invoice was paid until someone calls it. Teams work around this with a trusted server key that watches payments and tells the contract about them.

## The solution

A factory derives an address from a complete contract call. Money sent there can only run that call or be refunded. Anyone can trigger it, and the target contract is not modified.

In the [web app](docs/web.md), a merchant picks a sample contract or enters their own, and gets a payment link. The payer reads what will be called, pays from a wallet, and anyone can trigger the call or, after the date, the refund. Without a wallet, a throwaway testnet account made in the browser does the same.

## How it works

```mermaid
sequenceDiagram
    participant Payer
    participant Address as Paid address
    participant Anyone
    participant Factory
    participant Target as Target contract
    Factory-->>Payer: address derived from the full call
    Payer->>Address: plain transfer
    Anyone->>Factory: run(call)
    Factory->>Address: deploys the relay
    Address->>Target: makes the call with the money received
    Address-->>Payer: excess, second or late payment, to the refund address
```

The address is a hash of the whole call: token, amount, steps in order (target, function, arguments, authorizations), one-time or permanent, deadline, refund address, and a salt that sets apart two otherwise identical orders. Changing any of them gives another address. The relay deployed there can only make that call or refund. If the call fails, the money waits, and anyone can trigger the refund after the deadline.

Interface, rules and limits of the contracts: [docs/api.md](docs/api.md). They run on testnet and have not been audited.

The [TypeScript SDK](docs/sdk.md) builds the call from the target's own interface, simulates it, and refuses targets that would fail, take another amount or keep the money in the name of the paid address. It works in Node and in browsers, with XLM and USDC.

The [watcher](docs/watcher.md) is one way to trigger paid addresses, with no special right: anyone else can do the same. It starts from the money received, keeps no database, and spends at most a daily budget in fees. It only finds calls that were announced or given to it.

The [web app](docs/web.md) is a static page with no server: the whole call is in the payment link, after the `#`. No watcher is hosted, so the page itself offers to trigger the call or the refund.

## Built with Stellar

- **Soroban contracts**: the [factory](soroban/factory/src/lib.rs) derives an address with the deployer API before anything is deployed there; the [relay](soroban/relay/src/lib.rs) authorizes the target's nested token transfer as the paying contract.
- **Simulation**: the [SDK](sdk/src/inspect.ts) reads the authorizations, token events and state changes of a simulated call to learn what a target needs and what it leaves behind, without any signature.
- **RPC events and ledger entries**: the [watcher](watcher/src/stellar.ts) finds paid addresses from token transfers, reads their balances 100 at a time, and rebuilds its fee budget from the fee events of its own account.
- **Wallet**: the [web app](web/src/account.ts) pays and triggers through `@stellar/varial-sdk`, for Varial, formerly Freighter.

## Getting started

### Run the demo

```bash
npm run demo
```

From the root of a clean clone, with Node 22.18+ and nothing else: no key, wallet, Rust or Stellar CLI. It installs what it needs inside the repository, makes throwaway testnet accounts, and takes about a minute, plus the first installation. The last line is `PASS` or `FAIL`. If a contract of another team is gone, it says so and uses our own sample. Details: [docs/demo.md](docs/demo.md).

### Prerequisites

Node 22.18+ for the demo, the web app, the SDK and the watcher. For the contracts, Rust 1.91+ with the `wasm32v1-none` target, and the [Stellar CLI](https://developers.stellar.org/docs/tools/cli) 28.1.

### Run the web app

```bash
cd web
npm run setup
npm run dev
```

It uses contracts already deployed on testnet. Tests, wallets and limits: [docs/web.md](docs/web.md).

### Build and test the contracts

```bash
cd soroban
stellar contract build
cargo test
```

### Build and test the SDK

```bash
cd sdk
npm ci
npm run build
npm test
```

The tests replay recorded testnet answers and need no network. `npm run testnet` plays real payments on testnet with throwaway accounts; build the contracts first.

### Run the watcher

Put the secret key of a funded testnet account in `WATCHER_SECRET_KEY` (see [`.env.example`](.env.example)), then:

```bash
cd watcher
npm run setup
npm start
```

`npm start -- --once --since 10m` does one round, then exits. `npm test` needs no network. Options, limits and what is lost when events expire: [docs/watcher.md](docs/watcher.md).

## Project structure

| Folder | Content |
|---|---|
| `soroban/` | the `factory` and `relay` contracts, the `call` types they share, `rehearsal`, which the SDK simulates to try a call before anyone pays, and `shop`, sample targets for tests |
| `sdk/` | TypeScript SDK: build, check and verify calls |
| `watcher/` | triggers paid addresses, with a bounded fee budget and no database |
| `web/` | web app: create an address, pay it, trigger it, follow it |
| `examples/` | the demo, the contracts of other teams that it pays, and examples already played |
| `scripts/` | starts the commands of the root from a clean clone |
| `contracts/` | example data tested by both the contracts and the SDK |
| `docs/` | contract interface, SDK, watcher, web app, demo and [testnet](docs/testnet.md) guides, roadmap, contributor rules |

## Roadmap

## Team

[enzoblain](https://github.com/enzoblain)

## License

[Apache License 2.0](LICENSE)
