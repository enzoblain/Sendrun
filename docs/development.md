# Development

| Folder | Content |
|---|---|
| `soroban/` | contracts: `factory`, `relay`, the `call` types they share, `rehearsal` for simulations, `shop` with sample targets |
| `sdk/` | TypeScript SDK |
| `watcher/` | triggers paid addresses |
| `web/` | web app |
| `examples/` | the demo, and examples already played |
| `scripts/` | starts the root commands from a clean clone |
| `contracts/` | example data tested by both the contracts and the SDK |
| `docs/` | guides: [contracts](api.md), [SDK](sdk.md), [watcher](watcher.md), [web app](web.md), [demo](demo.md), [testnet](testnet.md), [comparison](comparison.md); [submission](submission.md), [roadmap](roadmap.md), contributor rules |

## Prerequisites

Node 22.18+. For the contracts only: [rustup](https://rustup.rs), which installs the version of `soroban/rust-toolchain.toml` (1.97.1) at the first build if it is missing, and the [Stellar CLI](https://developers.stellar.org/docs/tools/cli) 28.1.0. Other versions make other bytes than the [deployed ones](api.md#check-what-is-deployed).

## Commands

Each block starts from the root of the repository.

```bash
# Web app, on http://localhost:5173
cd web && npm run setup && npm run dev

# Contracts: the tests load the built relay
cd soroban && stellar contract build --locked && cargo test

# SDK
cd sdk && npm ci && npm run build && npm test

# Watcher: needs WATCHER_SECRET_KEY, see .env.example
cd watcher && npm run setup && npm start
```

The tests need no network: they replay recorded testnet answers. The browser tests of the web app are in [its guide](web.md#tests), the options of the watcher in [its own](watcher.md).

## What comes next

A test with the real wallet extension, a hosted watcher, then an audit before any use on mainnet.
