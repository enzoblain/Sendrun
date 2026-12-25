# Contract interface

What the SDK, the watcher and the web app need to use the contracts in [`soroban/`](../soroban), without reading the Rust code. The types are also in the contract spec embedded in the factory's WASM.

Two contracts:
- **factory**: one per network. Turns a call into an address. No administrator, no upgrade.
- **relay**: one per paid address, deployed there by the factory at the first `run` or `take`. Before that, the address has no contract and can already receive tokens.

Testnet factory: `CDNOKQ7VMU3LZ46MKU3E6X7VB32ORQQEMXQ5QRSZOCX7Y4EBCKPEFCD3`.

Deployed WASM, built on macOS (arm64). The hash depends on the build machine: the Linux CI builds the same source into other bytes, so compare hashes only with a build made on the same system.

| WASM | SHA-256 |
|---|---|
| factory | `acf82e3f5306b65495ae7c8080c76adeabbf133067c016ec27aad5959ad02943` |
| relay | `70b9f4d52625a7452115a9741513bd587b142775ae7a218d3fb422585a080052` |

## The call

| Field of `Call` | Type | Meaning |
|---|---|---|
| `token` | `Address` | token to pay with |
| `amount` | `i128` | one-time call: exactly what the steps spend. Permanent address: the least it must have received, and the least each run spends |
| `steps` | `Vec<Step>` | calls made in order; if one fails, none happened |
| `once` | `bool` | true: runs once. False: permanent address, runs again for each payment |
| `until` | `u64` | last second (Unix time) at which the call can run |
| `refund` | `Address` | receives every refund; not necessarily whoever paid |

`Step { to: Address, func: Symbol, args: Vec<Arg>, auth: Vec<Sub> }`. `auth` lists the nested calls that need the payer's authorization, typically the token's `transfer`. `Sub { to, func, args }` has the same fields without `auth`: every nested call is listed flat, whatever its depth. A step that calls the token directly needs no `auth`.

| `Arg` | Becomes |
|---|---|
| `Is([value])` | the value; the list has exactly one element |
| `Payer` | the paid address, where the target expects the payer |
| `All` | everything received of `token`; permanent addresses only |
| `Held(token)` | what the address holds of another token, such as vault shares |
| `List([args])` | a list of arguments |

## Address derivation

1. `salt` = SHA-256 of the XDR encoding of the call as an `ScVal`. Structures are maps whose keys are symbols in alphabetical order (`amount`, `once`, `refund`, `steps`, `token`, `until`; `args`, `auth`, `func`, `to`). `Arg` is a vector: the variant name as a symbol, then its content.
2. The address is the standard contract address for `(network, factory, salt)`: SHA-256 of `HashIdPreimage::ContractId`, with the factory as deployer.

Types count: `42` as a `u64` and `"42"` as a string give two addresses. [`contracts/addresses.json`](../contracts/addresses.json) holds vectors tested against the contract; `call` and `call_xdr` are the same value, as XDR-JSON and base64. An address computed off-chain skips the checks of `address`: make them too, or ask the contract.

## Factory functions

Nobody signs anything except for `take`. Every function takes the full `Call`.

| Function | Returns | Role |
|---|---|---|
| `__constructor(code: BytesN<32>)` | | hash of the relay's WASM, already uploaded; fixed forever |
| `address(call)` | `Address` | the address to pay. Read only. Refuses malformed calls |
| `announce(call)` | `Address` | same, and publishes the call in an `opened` event. Also refuses a past `until`, or one more than 366 days away for a one-time call |
| `state(call)` | `State { at, status, balance }` | where the call stands. Read only |
| `run(call)` | `Outcome` | makes the call or refunds. Anyone can trigger it |
| `take(call, token)` | `i128` | sends all of `token` to `refund`, which signs |

`Status`: `Open` = 0, `Ready` = 1 (enough received, `run` will try the call), `Done` = 2, `Expired` = 3. Tell people to pay only when `Open`, or `Ready` for a permanent address.

`Outcome`: `Ran` = 1, `Refunded` = 2. **A successful transaction is not a paid invoice**: read the outcome.

### What `run` does

| Situation | Result |
|---|---|
| nothing received | error `NothingReceived` |
| one-time call already made, or `until` passed | everything goes to `refund`; `Refunded` |
| less than `amount` | error `NotEnough`; the money stays, and can be completed |
| the target fails | its error; the money stays until a later `run` works, or the date passes |
| the steps spend something else than `amount` | error `WrongSpend`; the money stays |
| otherwise | the call is made; `Ran`. For a one-time call, any excess goes to `refund` in the same transaction |

If the excess cannot be delivered (no trustline), the call still goes through and the excess waits for a later `run`.

`take` serves for a partial payment before the date and for other tokens sent by mistake. It refuses (`ReadyToRun`) the full payment of a one-time call that can still run. On a permanent address the refund address can take everything at any time.

The relay exposes `run()`, `take(token)` and `done() -> bool` with the same rules; prefer the factory, which deploys the relay when needed.

## Events

| Emitted by | Topics | Data |
|---|---|---|
| factory | `"opened"`, address, contract of the first step, token | the `Call` itself |
| relay | `"ran"` | map `{ amount }`: what was spent |
| relay | `"refunded"`, refund address, token | map `{ amount }` |

Anyone can announce any call: `opened` proves that the address matches the call, not who made it. Any contract can emit `ran`: only trust the event of an address given by the factory. Public RPC servers keep events for about seven days, so the payment link should carry the full call.

## Errors

The relay's errors reach the caller through the factory with the same code. A target's own errors come through too, and its codes can overlap these: look at which contract raised it in the diagnostic events.

| Code | Name | From |
|---|---|---|
| 1 | `NothingReceived` | `run`, `take` |
| 2 | `NotEnough` | `run` |
| 3 | `ReadyToRun` | `take` |
| 4 | `WrongSpend` | `run` |
| 10 | `NoStep` | `address`, `announce`, `state` |
| 11 | `BadAmount`: zero or negative | same |
| 12 | `OpenAmount`: a one-time call uses `All`, or `Held` of its own token | same |
| 13 | `BadValue`: an `Is` without exactly one value | same |
| 14 | `TooLarge`: over 4,096 bytes of XDR | same |
| 15 | `Expired` | `announce` |
| 16 | `TooFar` | `announce` |

`run` and `take` do not apply checks 10 to 16: money sent to the address of a malformed call must remain refundable.

## What the contracts cannot check

Whoever builds or displays a call must handle these.

- **The target credits its payer.** The paid address becomes the owner of the deposit, and nobody controls it: the money is lost although `run` succeeds. Refuse such targets.
- **The call needs someone else's signature.** `run` always fails and the money waits for the date.
- **What the call means.** Wrong types, an unknown target, a useless authorization, an `approve` left behind or a refund address that is not the payer's all give a valid address.
- **What the target does later.** If what is behind an invoice number changes before `run`, the money follows. Swaps can be sandwiched, since anyone picks the moment.
- **One invoice, two addresses.** Two refund addresses give two addresses: only the target can refuse the second payment.
- **A lost call.** Without the exact call, the money can be neither used nor refunded.
- **A refund address that cannot receive the token** blocks the refund until it can.
- **Fees.** Whoever triggers pays them, including to refund a tiny amount. `run` can be simulated first.

The contracts have not been audited.
