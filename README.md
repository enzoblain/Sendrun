# Sendrun

> Turn any contract call into a Stellar address: send money to it from your wallet, and the call runs.

Built for **Stellar Hacks: Full Orbit**.

## Demo

- Live app: _coming soon_
- Demo video: _coming soon_

## The problem

Sending tokens to a Stellar contract does not run it. Teams work around this with a trusted server key that tells the contract which payment was for what.

## The solution

A factory derives an address from a complete contract call. Money sent there can only run that call or be refunded. Anyone can trigger it, and the target contract is not modified.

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

The address is a hash of the target, function, arguments, amount, deadline and refund address: changing any of them gives another address. The relay deployed there can only make that call or refund. If the call fails, the money waits, and anyone can trigger the refund after the deadline.

Interface, rules and limits of the contracts: [docs/api.md](docs/api.md). They run on testnet and have not been audited. The SDK, watcher and web app are not built yet.

## Built with Stellar

- **Soroban contracts**: the [factory](soroban/factory/src/lib.rs) derives an address with the deployer API before anything is deployed there; the [relay](soroban/relay/src/lib.rs) authorizes the target's nested token transfer as the paying contract.

## Getting started

### Prerequisites

Rust 1.91+ with the `wasm32v1-none` target, and the [Stellar CLI](https://developers.stellar.org/docs/tools/cli) 28.1.

### Build and test the contracts

```bash
cd soroban
stellar contract build
cargo test
```

## Project structure

| Folder | Content |
|---|---|
| `soroban/` | the `factory` and `relay` contracts, and the `call` types they share |
| `contracts/` | example data tested by both the contracts and the SDK |
| `docs/` | contract interface, roadmap, contributor rules |

## Roadmap

## Team

[enzoblain](https://github.com/enzoblain)

## License

[Apache License 2.0](LICENSE)
