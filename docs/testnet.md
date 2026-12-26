# Life on testnet

What the network keeps, for how long, and what to do when it is gone.

## Lifetimes

Stellar archives an entry that nobody uses or extends: a contract, its code, a balance. A new one lives at least 7 days, and can be extended to 180 days at most. Anyone can extend any entry.

```bash
npm run lifetimes               # reads what is left
npm run lifetimes -- --extend   # restores what is archived, then extends everything to 180 days
```

It needs Node 22.18+ only. It covers Sendrun's factory, relay code and rehearsal contract, the sample shop, the contracts of the other teams that the [demo](demo.md) pays, and everything that the kept examples touch, found by simulating them. It exits with code 1 if something is missing.

| Entry | On 2026-12-25 | After the extension |
|---|---|---|
| Sendrun's factory, relay code, rehearsal contract, sample shop | 179 days, extended the same day | until 2027-06-23 |
| Inlet's factory, its code and the code of its vaults | 109 days | until 2027-06-23 |
| OrbitPay and its code | 173 days | until 2027-06-23 |
| the examples: vault and invoices | 119 days | until 2027-06-23 |
| the examples: payment links of OrbitPay | 179 days | until 2027-06-23 |
| the examples: relays deployed at the addresses | 6 days | until 2027-06-23 |
| the examples: balances of the addresses | 29 days | until 2027-06-23 |

## What happens to an archived entry

Nothing is lost. Since protocol 23 the network restores the archived entries that a contract call needs, in the same transaction, if the simulation lists them, and the SDK sends what the simulation gives. So **no separate restore is needed** to trigger or refund an address, however old:

- **The relay was never deployed.** The money waits as a balance held by the token's contract. `run` restores the balance and the relay's code if needed, deploys the relay, then makes the call or refunds.
- **The relay is archived**, for instance before a second payment. `run` restores it with its memory: a call already made is not made twice.

How this was checked:
- on testnet: a paid address whose call uses a contract archived for lack of use was triggered by the SDK without any special step, and [this transaction](https://stellar.expert/explorer/testnet/tx/25452ec84d482762a01f46e2ba542fb4c1977bf76731a3ac76d5a392fae387df) restored that contract and its code;
- in the [tests of the factory](../soroban/factory/src/test/once.rs), whose host restores entries as the network does: a payment left until the relay's code, the factory and the balance are all archived runs before the date and is refunded after it, and a relay archived after its call remembers it.

An address of ours that was really archived on testnet could not be tried: they are all less than seven days old.

Whoever triggers pays the restoration. The transaction above cost 0.53 XLM, because of the code it restored. This is over the 0.2 XLM that the [watcher](watcher.md) accepts by default: it then leaves the address and says so in its log. Use `--max-fee`, extend the relay's code with the command above, or trigger from the web app.

`npm run lifetimes -- --extend` restores entries for their own sake, for instance to make a contract visible again in an explorer.

## When testnet is reset

Testnet is wiped a few times a year. Stellar announces the date at least two weeks ahead on its [network page](https://developers.stellar.org/docs/networks); on 2026-12-25, no date for 2027 was published. Everything on chain disappears: Sendrun's contracts, those of the other teams, the examples and the explorer links. `npm run demo` then fails and says that Sendrun's factory is missing. What remains is the code, the offline tests and the calls kept in the repository.

To deploy again, with the Rust tools of the [development guide](development.md#prerequisites):

1. Make an account: `stellar keys generate deployer --network testnet --fund`.
2. In `soroban/`, run `stellar contract build --locked`, then, in `target/wasm32v1-none/release/`:

   ```bash
   stellar contract upload --wasm sendrun_relay.wasm --source deployer --network testnet
   stellar contract deploy --wasm sendrun_factory.wasm --source deployer --network testnet -- --code <hash printed by the upload>
   stellar contract deploy --wasm sendrun_rehearsal.wasm --source deployer --network testnet
   ```

3. Write both contract IDs in [`sdk/src/network.ts`](../sdk/src/network.ts) and [api.md](api.md), with the hashes. Check there that the account of the faucet has not changed.
4. In `sdk/`, `npm run samples` deploys the sample shop and says where to write its ID.
5. The factory is part of every address: in `contracts/addresses.json`, write the new factory and the new address of each vector (`deriveAddress` of the SDK gives it, and `cargo test` checks it against the contract), then `npm run test:record` in `sdk/` and `npm run e2e:record` in `web/`.
6. The other teams have to deploy their contracts again too. Update [`examples/src/targets.ts`](../examples/src/targets.ts) with their new IDs and hashes; until then, the demo pays our sample and says so.
7. `npm run demo -- --save`, then `npm run lifetimes -- --extend`, and update [demo.md](demo.md) and the table above.
