# Contract interface

What the SDK, the watcher and the web app need to use the contracts in [`soroban/`](../soroban), without reading the Rust code. The types are also in the contract spec embedded in the factory's WASM.

Two contracts hold the logic; a third, `rehearsal`, is only simulated:
- **factory**: one per network. Turns a call into an address. No administrator, no upgrade.
- **relay**: one per paid address, deployed there by the factory at the first `run` or `take`. Before that, the address has no contract and can already receive tokens.
- **rehearsal** ([source](../soroban/rehearsal/src/lib.rs)): only ever simulated, by the [SDK](sdk.md#how-a-target-is-checked). `play(factory, call, at, funder, amount)` sends `amount` from `funder` to `at`, then runs the call: the simulation shows what the real relay would do. It has no rights and holds nothing.

## Contracts on testnet

| Contract | ID | Use |
|---|---|---|
| factory | [`CCJDGGP5B64VUOG37ZHYCOXPUN7CZX7WTK6Y4WXA45IMMFWWG72R3DRJ`](https://stellar.expert/explorer/testnet/contract/CCJDGGP5B64VUOG37ZHYCOXPUN7CZX7WTK6Y4WXA45IMMFWWG72R3DRJ) | derives the addresses, deploys the relays |
| rehearsal | [`CBC2HJMS43LSYN24VPVXXA53WIRGMF4BKWAGSZXCTMX4TADDDMABSW7Q`](https://stellar.expert/explorer/testnet/contract/CBC2HJMS43LSYN24VPVXXA53WIRGMF4BKWAGSZXCTMX4TADDDMABSW7Q) | simulations only |
| sample shop | [`CDVT2MHABA6XZ4QQA7AIJCNRLU6SDKKQGXF4Y2KXPOODO5ADIKZWLY3V`](https://stellar.expert/explorer/testnet/contract/CDVT2MHABA6XZ4QQA7AIJCNRLU6SDKKQGXF4Y2KXPOODO5ADIKZWLY3V) | a target for trials |

The contracts of other teams that the demo pays are in its [guide](demo.md#the-contracts-it-pays).

Deployed WASM, built on macOS (arm64) with Rust 1.97.1 and Stellar CLI 28.1.0:

| WASM | SHA-256 |
|---|---|
| factory | `3a6e5b8a25cbc693fbffdcfd814a16bcf8e1029220403384021577c797a8fb77` |
| relay | `b826e138d23cc2426813003bcd977bb14019d181a9ee236e60ec46af090a1d8e` |
| rehearsal | `b5bbccead27094c5637f112471175b42f440491e4781ed180623fcae7622a46d` |
| sample shop | `a0efc9a142c2658bf4846f49ae680b6bd5189234e4fd628dc39bbb06f842852c` |

### Check what is deployed

1. **From source to bytes.** On Linux (x86_64) or macOS (arm64), with the versions above, from `soroban/`:

   ```bash
   stellar contract build --locked
   ./compare-hashes.sh
   ```

   The script prints the hash of each build next to the one of the table, and fails if one differs. `rust-toolchain.toml` selects the Rust version. On 2026-12-26, a build on Ubuntu 26.04 (x86_64) in GitHub Actions, without a cache, and a build on macOS (arm64) both gave the four hashes. The [CI](../.github/workflows/ci.yml) makes this comparison on Linux for every pull request.
2. **From the network to the hash.** On any system with the Stellar CLI:

   ```bash
   stellar contract fetch --network testnet --out-file factory.wasm \
     --id CCJDGGP5B64VUOG37ZHYCOXPUN7CZX7WTK6Y4WXA45IMMFWWG72R3DRJ
   shasum -a 256 factory.wasm
   ```

   For the relay, use an address whose call was made, such as `CAJCEQ5GLOJV7ZPWK627NEVTT7A4EG25RCER3ZVPYQF45EQTZ5GVEKY2`: the factory deployed it there. A [workflow started by hand](../.github/workflows/contracts.yml) does this for the four contracts.

**Limit.** The hash depends on the versions: another Rust version makes other bytes from the same source. Other systems than these two were not tried.

If both steps give the same hashes, the deployed code comes from this source. This does not show that the source is free of bugs.

## The call

| Field of `Call` | Type | Meaning |
|---|---|---|
| `token` | `Address` | token to pay with |
| `amount` | `i128` | one-time call: exactly what the steps spend. Permanent address: the least it must have received, and the least each run spends |
| `steps` | `Vec<Step>` | calls made in order; if one fails, none happened |
| `once` | `bool` | true: runs once. False: permanent address, can run again as long as its balance reaches `amount`. Runs follow the balance, not the payments: one large payment can allow several runs, and two payments can end in one. Do not count payments by `ran` events |
| `until` | `u64` | last second (Unix time) at which the call can run; for a one-time call, at most 366 days (31,622,400 s) away |
| `refund` | `Address` | receives every refund; not necessarily whoever paid |
| `salt` | `BytesN<32>` | chosen freely; no effect on the call. Two calls equal in every field, salt included, share one address, and a one-time address is paid only once: give each order its own salt, derived from its order number or random. Save or share the full call **before** showing the address: see "A lost call" below |

`Step { to: Address, func: Symbol, args: Vec<Arg>, auth: Vec<Sub> }`. `auth` lists the nested calls that need the payer's authorization, typically the token's `transfer`. `Sub { to, func, args }` has the same fields without `auth`: every nested call is listed flat, whatever its depth. A step that calls the token directly needs no `auth`.

| `Arg` | Becomes |
|---|---|
| `Is([value])` | the value; the list has exactly one element |
| `Payer` | the paid address, where the target expects the payer |
| `All` | everything received of `token`; permanent addresses only |
| `Held(token)` | what the address holds of another token, such as vault shares |
| `List([args])` | a list of arguments |

## Address derivation

1. `call_hash` = SHA-256 of the XDR encoding of the call as an `ScVal`. Structures are maps whose keys are symbols in alphabetical order (`amount`, `once`, `refund`, `salt`, `steps`, `token`, `until`; `args`, `auth`, `func`, `to`). `Arg` is a vector: the variant name as a symbol, then its content.
2. The address is the standard contract address for `(network, factory, call_hash)`: SHA-256 of `HashIdPreimage::ContractId`, with the factory as deployer and `call_hash` as the deployment salt (not to be confused with the `salt` field, which is part of the call).

Types count: `42` as a `u64` and `"42"` as a string give two addresses. [`contracts/addresses.json`](../contracts/addresses.json) holds vectors tested against the contract; `call` and `call_xdr` are the same value, as XDR-JSON and base64. 
An address computed off-chain skips the checks of `address` (errors 10 to 14, and 16): **make them too, or ask the contract, before showing it to a payer**. Two of them protect the money itself:
- `TooFar`: the full payment of a one-time call that always fails is stuck until `until`, whoever signs.
- `TooLarge`: the network cannot store a call beyond its entry size limit (65,536 bytes on testnet), so the relay could never be deployed and the money would be lost.

## Factory functions

Nobody signs anything except for `take`. Every function takes the full `Call`.

| Function | Returns | Role |
|---|---|---|
| `__constructor(code: BytesN<32>)` | | hash of the relay's WASM, already uploaded; fixed forever |
| `address(call)` | `Address` | the address to pay. Read only. Refuses malformed calls, and one-time calls more than 366 days away. Still answers after `until` |
| `announce(call)` | `Address` | same, and publishes the call in an `opened` event. Also refuses a past `until` |
| `state(call)` | `State { at, status, balance }` | where the call stands. Read only |
| `run(call)` | `Outcome` | makes the call or refunds. Anyone who has the full call can trigger it: its payment link and its `opened` event hold it |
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

**When `run` fails, simulate it again; never resubmit the same transaction.** If someone overpays between the simulation and the execution, the refund touches entries that were not simulated and the whole transaction fails. Nothing moves, and a new simulation includes the refund.

`take` serves for a partial payment before the date and for other tokens sent by mistake. It refuses (`ReadyToRun`) the full payment of a one-time call that can still run. On a permanent address the refund address can take everything at any time.

The signature of `refund` covers two levels: the factory's `take(call, token)` and, inside it, the relay's `take(token)`. The simulation returns that tree for an account. A contract used as refund address must call `authorize_as_current_contract` for the relay's `take(token)` before it calls the factory; being the caller is not enough. A contract that cannot do this only gets its money through `run`: after the date, or never if the address is permanent, has no end date (`until` at its maximum) and its call keeps failing. **Give such an address an end date, or refund to an account.** The contracts accept it; the SDK refuses it (`REFUND_LOCKED`) when the date is more than 366 days away.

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
| 16 | `TooFar`: one-time call more than 366 days away | `address`, `announce`, `state` |

`run` and `take` do not apply checks 10 to 16: money sent to the address of a malformed call must remain refundable. The exception is a call too large to be stored, see above.

## What the contracts cannot check

Whoever builds or displays a call must handle these. The [SDK](sdk.md) refuses the first two, and says what it cannot tell.

- **The target credits its payer.** The paid address becomes the owner of the deposit, and nobody controls it: the money is lost although `run` succeeds. Refuse such targets.
- **The call needs someone else's signature.** `run` always fails and the money waits for the date.
- **What the call means.** Wrong types, an unknown target, a useless authorization, an `approve` left behind or a refund address that is not the payer's all give a valid address.
- **What the target does later.** If what is behind an invoice number changes before `run`, the money follows. Swaps can be sandwiched, since anyone picks the moment.
- **One invoice, two addresses.** Two refund addresses give two addresses: only the target can refuse the second payment. The same holds for two salts.
- **A lost call.** Without the exact call, the money can be neither used nor refunded, so save the full call, or put it in the payment link, **before** showing the address. A salt derived from the order number can help to rebuild it: [when](sdk.md#save-the-call-before-showing-the-address).
- **A refund address that cannot receive the token** blocks the refund until it can.
- **Fees.** Whoever triggers pays them, including to refund a tiny amount. `run` can be simulated first.

The contracts have not been audited.
