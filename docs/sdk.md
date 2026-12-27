# TypeScript SDK

Builds, checks and follows Sendrun calls, from Node 22.18+ or a browser. Code: [`sdk/`](../sdk). Contract interface: [api.md](api.md).

The package is not published on npm. From another component: `npm install ../sdk`, after `npm ci && npm run build` in `sdk/`. Add `install-links=true` to its `.npmrc` if it also uses `@stellar/stellar-sdk`, as [`watcher/`](../watcher/.npmrc) does: a link would load that library twice, and the two copies refuse each other's values.

Copy the `overrides` of [`sdk/package.json`](../sdk/package.json) into the `package.json` of that project: npm ignores those of a dependency, and without them `npm audit` reports the axios version that `@stellar/stellar-sdk` asks for.

```json
"overrides": { "axios": "1.23.0" }
```

## Create an address

```ts
import { parseAmount, PAYER, saltFromReference, Sendrun, TESTNET } from "sendrun";

const sendrun = new Sendrun(TESTNET);
const { USDC } = TESTNET.tokens;
const amount = parseAmount("25", USDC.decimals);

const prepared = await sendrun.prepareCall({
  target: shop,                 // contract to call
  func: "pay",
  args: { from: PAYER, token: USDC.address, id: 42n, amount },
  token: USDC.address,
  amount,                       // exactly what the target takes
  until: order.dueDate,         // Unix time in seconds, bigint
  refund: customer,             // the payer's own address
  salt: saltFromReference(order.number),
});

if (prepared.verdict === "accepted") {
  await save(order, prepared.encoded); // before anyone sees the address
  const { transaction } = await sendrun.buildAnnounce(prepared.call, merchant);
  await sendrun.submit(await sign(transaction)); // lets watchers find the call
  show(prepared.address);
} else {
  explain(prepared.verdict, prepared.problems);
}
```

Arguments are named as in the contract and converted to its declared types. `PAYER` marks where the target expects the payer. For a permanent address (`once: false`), `ALL` stands for everything received and `NO_END` for no date.

`prepareCall` never throws because of the request or the network. It reads the target's interface, simulates the call, works out the nested authorizations, computes the address, and checks that the factory gives the same one. Then it plays the payment and the run together, with the real relay.

The same request gives the same address: once it is paid or used, `prepareCall` refuses it with `ALREADY_PAID`, `ALREADY_DONE` or `EXPIRED`. To show a known order again, keep `encoded` and use `verifyCall` or `readState`.

`parseAmount` takes a point or a comma as the decimal separator, but refuses `1,000`, which can be read in two ways. `1.000` is 1.

### Announce the call, or give it to a watcher

An address does not tell which call it stands for. A [watcher](watcher.md) that sees money arrive on it can only trigger a call it knows: send the transaction of `buildAnnounce`, which any account can sign, or give the encoded call to the watcher with `--call` or `--calls`. Otherwise nothing happens until someone who has the call triggers it. Announcements are read back for about seven days: for a later date, use `--calls` or keep the payment link.

### Save the call before showing the address

The address is a hash: it does not give the call back. **If the call is lost, the money can be neither used nor refunded.** Save `prepared.encoded`, or share `callToLink(page, call)`, before showing the address. The link carries the full call after its `#`, so that nothing depends on events, which public servers forget.

| Salt | If the saved call is lost |
|---|---|
| `saltFromReference("order-42")` | it can be rebuilt with the same request, if every field is known again. Store the date too: `until` enters the address |
| `randomSalt()`, the default | nothing can be done |

An order reference is not a secret: whoever guesses it can compute the salt. Use one reference per order, since two identical calls share one address.

## Verify a call received from someone else

```ts
const { verdict, problems, warnings, call, address, state } = await sendrun.verifyCall(location.href, {
  refund: myAddress,       // refused if refunds go elsewhere
  knownTargets: [shop],    // others give a warning
});
```

It accepts a link, an encoded call or a `Call`. It simulates the call again, requires exactly the authorizations it needs, and reads the state of the address. It cannot know whether this is the payer's own invoice: show `describeSteps(call)`, which gives each argument with its type, inside lists too, and the refund address.

## Verdicts

| `verdict` | Meaning | What to show |
|---|---|---|
| `accepted` | simulated, does what it announces | the address, and the warnings |
| `refused` | paying would fail, lose money or do something else | "Do not pay", and the reasons |
| `unchecked` | the SDK cannot tell | "Could not be checked", and the reasons; not a danger, not a guarantee |

One certain danger is enough for `refused`: what was found before the server stopped answering is kept, next to `NETWORK`.

Every problem and warning is `{ code, message }`: test the code, show the message.

| Refused | When |
|---|---|
| `NO_STEP` `BAD_AMOUNT` `OPEN_AMOUNT` `BAD_VALUE` `TOO_LARGE` `TOO_FAR` `EXPIRED` | the factory would refuse it, or the network could not read it |
| `MALFORMED` `INVALID_ARGUMENT` `NO_CONTRACT` `NO_FUNCTION` | the link or the request is wrong |
| `CALL_FAILS` | the target fails in simulation |
| `OTHER_SIGNATURE` | someone other than the payer must sign |
| `WRONG_AMOUNT` `OTHER_TOKEN_SPENT` | the target does not take exactly what is announced |
| `CREDITS_PAYER` | the target gives something to its payer, which would be lost |
| `UNUSED_AUTHORIZATION` `MISSING_AUTHORIZATION` | the authorizations are not those the target needs |
| `INEXPRESSIBLE` | the target needs the payer inside a structure, or an amount computed from what was received |
| `REFUND_LOCKED` | permanent address refunded to a contract, with a date more than 366 days away |
| `REFUND_MISMATCH` `ADDRESS_MISMATCH` | not the payer's refund address, or not this address |
| `ALREADY_PAID` `ALREADY_DONE` | more money would only be refunded |

| Unchecked | When |
|---|---|
| `SEVERAL_STEPS` `HELD_BALANCE` | a step depends on the result of another |
| `TOKEN_NOT_CHECKABLE` | the token is not a classic Stellar asset |
| `NOT_ENOUGH_TEST_FUNDS` | more XLM than any known account holds |
| `USES_ALLOWANCE` | the target takes the money with `approve`, whose expiry changes with time |
| `CHECKER_IN_CALL` | the call involves the account that simulations are made with, for instance a project treasury that issues the token and is paid in it |
| `CHECKER_REJECTED` | the token refuses the call from its own issuer, for instance a `burn` made by the target: it might accept it from an address |
| `NO_EVENTS` `NETWORK` | the RPC server did not give what is needed, or the rehearsal contract is missing |

| Warning | When |
|---|---|
| `TYPE_MISMATCH` `TYPES_UNKNOWN` | an argument is not of the declared type, such as `"42"` for `42`, or the types could not be read |
| `PAYER_RECORDED` | the target writes down who paid, and will see the paid address |
| `UNKNOWN_TARGET` `UNKNOWN_TOKEN` | nothing tells who is behind the contract, or the token only looks like a known one |
| `REFUND_NOT_CONFIRMED` `REFUND_CANNOT_RECEIVE` `REFUND_IS_CONTRACT` | the refund address needs attention, for instance a missing USDC trustline |
| `PERMANENT` | the address can run again and be emptied by its refund address |

## Follow and trigger

Anyone who has the full call, from its link or an announcement, can trigger a paid address.

| Method | Gives |
|---|---|
| `readState(call)` | `{ address, status, balance }`, status `open`, `ready`, `done` or `expired` |
| `buildRun(call, source)` | transaction to sign, its maximum `fee`, and the `outcome` it would have now: `ran` or `refunded` |
| `buildTake(call, token?)` | transaction sending a partial payment or another token to the refund account, which signs it |
| `buildAnnounce(call, source)` | transaction publishing the call for watchers |
| `buildPayment({ token, from, to, amount })` | ordinary transfer |
| `submit(signed)` | `{ hash, outcome }` once the transaction is final |
| `readToken(address)`, `readBalance(token, address)`, `readInterface(target)` | symbol and decimals, a balance, the functions of a contract |

These throw a `SendrunError` with a `code`:

| Code | Thrown by |
|---|---|
| `NETWORK` | all of them: the RPC server did not answer as expected, or the account that sends does not exist. From `submit`, only when a `run` landed but its outcome cannot be read: do not send it again |
| `NOTHING_RECEIVED` `NOT_ENOUGH` `WRONG_SPEND` | `buildRun`; `NOTHING_RECEIVED` also by `buildTake` |
| `READY_TO_RUN` | `buildTake`: the call can be made, so its money cannot be taken back |
| `NO_STEP` `BAD_AMOUNT` `OPEN_AMOUNT` `BAD_VALUE` `TOO_LARGE` `TOO_FAR` | `readState` and `buildAnnounce`, when the factory refuses the call |
| `EXPIRED` | `buildAnnounce`, after the date |
| `TARGET_FAILED` | any other contract that fails: the target, or a token |
| `INVALID_ARGUMENT` | the `build…` methods, for an address of the wrong kind; `saltFromReference`, for an empty reference |
| `BAD_AMOUNT` | `buildPayment` and `parseAmount` |
| `NO_CONTRACT` | `readInterface` |
| `UNEXPECTED_AUTHORIZATION` | the `build…` methods, see below |
| `TRANSACTION_FAILED` | `submit`, with the `hash`: the transaction was refused, or failed and moved nothing except its fee. Build it again. This only holds for the first `submit` of a signed transaction, see below |
| `TRANSACTION_PENDING` | `submit`, with the `hash`: no result was found in time, or the server did not answer. The transaction may have landed, or still can: look its hash up before sending anything |
| `MALFORMED` `TOO_LARGE` | `callFromLink`, `decodeCall` and `callFromScVal` |

After `TRANSACTION_PENDING`, do not submit the same signed transaction again before looking its hash up: if it has landed, the network refuses it, and that second `submit` can throw `TRANSACTION_FAILED` although the first one succeeded.

When a `run` fails, build it again instead of sending the same one. A successful transaction is not a paid invoice: read `outcome`.

Before returning a transaction, the SDK compares what signing it would authorize with what it is for: nothing for `buildRun` and `buildAnnounce`, that transfer alone for `buildPayment`, the two levels of `take` for `buildTake`. Anything else, such as the transfer of another token hidden inside a hostile one, throws `UNEXPECTED_AUTHORIZATION`.

Without the network: `deriveAddress` (throws the code of a call that `findInvalid` refuses), `findInvalid`, `callToScVal` (the value that the factory's functions take), `encodeCall`, `decodeCall`, `callToLink`, `callFromLink`, `callFromScVal` (the data of an `opened` event), `readOutcome` (the value returned by a `run`), `formatAmount`, `parseAmount`. `USDC_ISSUER` is the account that issues the test USDC, for a trustline.

Helpers shared by the watcher, the web app and the demo: `readInstance` (a contract, from its ledger entry), `codeHash` (SHA-256 of its code), `relayCodeHash` (that of the relay, from the factory's instance), `readSymbol` (the text of a symbol), `symbolTopic` and `addressTopic` (the name of an event and an address, as an event filter takes them), `hex` (bytes in hexadecimal, such as the hash of a transaction), `unixTime` (now, in seconds), `transactionUrl` (page of a testnet transaction in an explorer), `NOBODY` (the account with a key of zeros, for read-only simulations).

## How a target is checked

**First, to learn what the call needs.** It is simulated in the name of a public account that can pay: the issuer for an asset such as USDC, a large holder for XLM. Nothing is signed or sent for it. The SDK then reads:
- the **authorizations** recorded, which show who must sign and which nested calls to authorize;
- the **token events**, which show what the payer spent and got back;
- the **state changes**, which show whether the payer now owns something.

With `ALL`, a second amount is simulated to find which values follow the amount received.

**Then, to know whether an address can make it.** That account may have rights the address will not have: an issuer signs for itself, and creates its asset instead of spending it. So nothing is accepted before a second simulation, in which the account pays the address and the factory triggers it ([`soroban/rehearsal`](../soroban/rehearsal/src/lib.rs)). The payer is then the real relay, with the exact call. It must succeed, need no signature but that of the payment, and leave the relay with nothing else. With `ALL`, this is played for the same two amounts.

## Limits

- A simulation shows what the target does now. It can behave differently later, for instance after a date or another payment, or on purpose for the simulation: a hostile target can detect the rehearsal and behave well only there. An accepted call is not a promise about an unknown contract, so always show `UNKNOWN_TARGET`.
- With `ALL`, two amounts are tried: `amount`, and twice that plus one unit. A target that behaves differently for a larger payment, or between the two, is not detected.
- `CREDITS_PAYER` looks for the payer in what the target writes. Names decide the doubtful cases: `owner` or `depositor` is refused, `payer` gives a warning. A contract that stores a hash of the payer's address, or uses other words, is not detected.
- Lists and structures nested over 64 levels are refused, as are maps whose keys are themselves lists or maps: the network could be unable to read them.
- Calls with several steps can be encoded and verified in part, but not built by `prepareCall`.
- Testnet only. The XLM accounts are listed in `TESTNET.xlmHolders` and may change after a testnet reset.

## Tests

`npm test` replays real testnet answers kept in `sdk/test/recordings.json`; a request that was not recorded fails. `npm run test:record` records them again with new accounts and sample targets ([`soroban/shop`](../soroban/shop/src/lib.rs)). `npm run testnet` pays, triggers and reads real calls. Both make throwaway keys that are never written to disk, and need the contracts built with `stellar contract build --locked`.

`npm run samples` deploys the sample contract of the [web app](web.md) and of the [demo](demo.md). How to keep contracts from being archived: [testnet.md](testnet.md#lifetimes).
