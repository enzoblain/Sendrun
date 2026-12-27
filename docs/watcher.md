# Watcher

Finds paid Sendrun addresses and triggers them on testnet. Code: [`watcher/`](../watcher). Contracts: [api.md](api.md). SDK: [sdk.md](sdk.md).

**Anyone with the full call can trigger a paid address**: this watcher is one way among others, without any special right. It cannot take or redirect the money, only pay the fee that makes the call or the refund. If it stops, anyone else who has the call can do the same. Nothing pays it back.

## Run it

Needs Node 22.18+ and a testnet account that only holds what it needs for fees, for instance made with `stellar keys generate` and funded by friendbot. Put its secret key in `WATCHER_SECRET_KEY`, in the environment or in a `.env` file at the root (see [`.env.example`](../.env.example)).

```bash
cd watcher
npm run setup            # once: builds the SDK, then installs the watcher
npm start                # runs until Ctrl+C
npm start -- --once --since 10m --calls calls.txt
```

`--once` does all there is to do now, then exits. After an error that may pass, it tries again, waiting five minutes in all at most. The code is 0 when nothing payable is left, or 1 when the server could not be reached, when a payable address was left undone (error or spent budget; each one is named), or when memory was too full to read every payment. When calls are given, only they count: the failing call of a stranger changes neither the wait nor the code. Without `--call` or `--calls`, even with `--target`, it can make `--once` wait the five minutes and exit with code 1.

Code 0 does not prove that every paid address was triggered. These are only in the log:

- a call that fails in simulation;
- a payment worth less than `--min`, even to a given call;
- a fee above `--max-fee` or `--max-share`, for instance when the trigger also has to restore archived code ([testnet.md](testnet.md#what-happens-to-an-archived-entry));
- an address left for lack of budget, then dropped from a full memory.

`--since` limits how far back payments are read; without it, seven days of testnet take 6 to 10 minutes, the newest first. `npm start -- --help` lists every option.

It asks the server which network it serves, and refuses to start on any other than testnet.

**One key per running watcher.** Two watchers with the same key each count their own budget while they run, so together they can spend twice as much, and they compete for the sequence numbers of the account. Ctrl+C waits for the end of the transaction in progress; a second one stops at once.

## What it does

1. **Starts from the money.** It reads the transfers of XLM and USDC (and of up to three other classic assets, `--token`) to contract addresses.
2. **Sorts them**, 100 per request: drops what is empty, worth less than 1 XLM (`--min`), or held by another contract than a Sendrun relay.
3. **Finds the call**: in the relay if it is already deployed, or else in the `opened` event of that address, newest ledgers first. The address is computed again from the call.
4. **Simulates** `run`, checks the fee against the money moved and the budgets, then sends.
5. **Reads the result** through `state`. What is left, partial or failing waits: for a new payment, for a next try, or for the date, when it is refunded.

An announcement that nobody paid is never read, so a flood of them costs nothing. Every wait between two tries doubles, up to an hour, and ends just after the date.

## Without a database

Nothing is written to disk. At each start it reads again, from the chain:

| What | From |
|---|---|
| paid addresses | the transfers the server still has |
| their calls | the announcements the server still has, the relays already deployed, and the calls given with `--call` or `--calls` |
| fees already spent in the last 24 hours, by address and target | the fee events of its own account: restarting does not give a new budget, and nothing is spent before they are known |

Dates, budgets and the time limit of transactions follow the time of the ledgers, not the local clock. A call that already exists is read whatever its date: only the factory limits how far away a new one can be.

Public servers keep events for about **seven days**. A file of known calls (`--calls`, one payment link or encoded call per line, `#` for comments) covers what is older: the balance of these addresses is read directly, at start and every hour.

| Situation | With the call given | Without it |
|---|---|---|
| paid and announced less than 7 days ago | triggered | triggered |
| paid recently, announced too long ago or never | triggered | counted among the paid addresses "without an announced call" |
| paid more than 7 days ago, watcher restarted since | triggered, or refunded after the date | not found, not reported |
| second payment to an address already used | refunded | refunded if paid less than 7 days ago |

What stays impossible: finding a call that is in no event, no relay and no file. **The money stays there** until someone provides the exact call ([why](sdk.md#save-the-call-before-showing-the-address)).

## Limits against floods and drains

| Limit | Default | Option |
|---|---|---|
| fees over 24 hours | 10 XLM | `--budget` |
| part of it that refunds can use | half | `--budget-refunds` |
| for one target, runs and refunds counted apart | 2 XLM | `--budget-target` |
| for one address | 0.5 XLM | `--budget-address` |
| one transaction | 0.2 XLM | `--max-fee` |
| fee compared with the money it moves | 10 % | `--max-share` |
| addresses in memory | 5,000 | `--capacity` |

- A usual trigger costs 0.02 to 0.03 XLM. When a budget is spent, the watcher says so once, keeps watching, and spends again when the oldest fees are 24 hours old.
- An address whose fee is too high for what it moves is tried again later, up to an hour, or as soon as new payments bring it enough, at least 1 XLM more (`--min`). A smaller payment does not change when: it costs no simulation.
- To compare a fee with a payment, 1 USDC counts as 2 XLM: a cautious constant, not a price. Another asset gets its own with `--token <contract>=<XLM per unit>`.
- A transaction that failed on the chain does not tell whether it was a run or a refund: after a restart it counts as both.
- Several targets in one call have a budget of their own, so that a mixed call cannot use up that of a shop.
- When memory is full, only addresses already tried in vain leave it: first those without an announced call, starting with those whose whole history was searched, and one with a call only when memory holds nearly nothing else. If none can leave, the watcher stops reading payments, which wait on the chain.
- An address without a call also leaves after five more searches in vain, about five minutes. Whatever left is read again with the past payments, every six hours, so an address announced or refundable later is still handled, up to about six hours late. If the search for its call was cut short, it is read again as soon as the past payments have been read. If an address leaves with a payment too old to be read again, the log gives its call, to use with `--call`.
- In each round, the best paid addresses, the oldest ones and the retries each get a share of the 12 tries. A round makes a bounded number of requests.
- `--target <contract>` only triggers calls to chosen contracts, and refuses a given call to another one: the best protection for someone who runs a watcher for one shop.

## What it does not protect from

- **Paying customers can be numerous.** One account sends one transaction per ledger at most, so about ten triggers a minute.
- **An attacker with money can use up the budget**, by moving at least ten times the fee through targets of their own, or by paying real invoices of a shop. A call can also pass the simulation and fail on the chain: it moves nothing, so the money only has to be there, not to be spent. The daily total is the most that can be lost. During that time addresses wait, and anyone else can trigger them.
- **Thousands of addresses really paid** at least 1 XLM each delay new ones by the time needed to simulate them, a few minutes per thousand. The best paid go first.
- **Payments worth less than 1 XLM**, or whose fee is out of proportion, are left to others, refunds included.
- **A server that is behind.** Events are read again when the server does not have the last ledger yet, but balances are not checked that way: a payment it does not see yet looks empty, and the address is only looked at again after a new payment, a restart, or an hour later if its call was given.
- **Only classic assets**: the balance of any other token is not read.
- After a crash between sending and landing, the same address can be tried twice. Only the fee is lost: the contract runs a one-time call once.

## Tests

`npm test` uses a chain and a clock kept in memory: floods, restarts, expired events, drains, server failures. `npm run testnet` plays payments, a killed watcher, one round with a file of calls and a refund on testnet, with keys that are never written; build the contracts first with `stellar contract build --locked` in `soroban/`.
