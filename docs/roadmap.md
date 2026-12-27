# Roadmap

Who builds what, and when, until the Stellar Hacks: Full Orbit submission. Every agent picks its task here and works only on it.

Last updated: 2026-12-27. All times are Europe/Paris (UTC+1). Days are targets.

## Who is who
| Person | Role | Time zone | Owns (folders) |
|--------|------|-----------|----------------|
| enzoblain | Decisions, device tests, accounts, submission | Europe/Paris | everything |

## Milestones
| When | Milestone |
|------|-----------|
| Dec 25 | T1: riskiest assumption tested, go or no-go |
| Dec 28 | End-to-end demo on testnet |
| Dec 29, 09:00 | Crunch start |
| Dec 29, 20:30 | Merge freeze |
| Dec 29, 21:00 | Submission deadline |

## Shared groundwork (blocks everything else)
| # | Task | When | Depends on | Branch | Files | Done when | Status |
|---|------|------|------------|--------|-------|-----------|--------|
| T1 | Repository skeleton, CI, factory and relay contracts imported from the trials and re-reviewed (hard) | Dec 25 | — | `feat/contracts` | /, soroban/ | Tests cover every refusal of the trials (partial, thief, double, overpaid, late, held funds) and the findings left open by the reviews of the trials | ✅ |

## Track A — build · enzoblain
Features, each merged into `main` when finished: `feature/core` (T2, T3); `feature/app` (T4, T5). T1 and T6 go straight to `main`.

| # | Task | When | Depends on | Branch | Files | Done when | Status |
|---|------|------|------------|--------|-------|-----------|--------|
| T2 | TypeScript SDK: simulate, derive address, detect incompatible targets, XLM and USDC (hard) | Dec 26 | T1 | `feat/core-sdk` | sdk/, soroban/shop/ | Honest USDC invoices are accepted; incompatible contracts are refused with a reason; address matches the contract's own computation | ✅ |
| T3 | Watcher: triggers paid addresses, bounded fee budget and queue (hard) | Dec 27 | T2 | `feat/core-watcher` | watcher/ | Survives a restart with no database and a flood of fake announcements in tests | ✅ |
| T4 | **UI** Web app: create, pay, verify, try your own contract | Dec 27 | T2 | `feat/app-web` | web/ | A visitor creates an address for a sample contract, pays with a wallet and sees the call land; UI skills from docs/agents/ui.md applied, ux-audit clean. **Unfinished:** signing in the real Varial extension, by hand ([steps](web.md#by-hand-with-the-real-extension)) | ✅ except the extension test |
| T5 | Sample targets and one-command end-to-end demo (hard) | Dec 28 | T3, T4 | `feat/app-e2e` | examples/, scripts/ | `npm run demo` pays unmodified third-party contracts on testnet (licence checked, credited) and prints transaction links ([guide](demo.md)) | ✅ |

## Assembly and submission
| # | Task | When | Depends on | Branch | Files | Done when | Status |
|---|------|------|------------|--------|-------|-----------|--------|
| T6 | README, limits, comparison checked in rivals' code, live link | Dec 28 | T5 | `docs/submission` | README.md, docs/ | Every claim links to a file or a transaction; a clean clone runs with one command; a final `vectorlab-ux-skills:ux-audit` of every screen has no open finding ([README](../README.md), [comparison](comparison.md), [submission texts](submission.md)) | ✅ except what the owner fills in: DoraHacks form, optional video |
| T7 | **UI** Fixes after a judge's review: who needs it, one question for the refund address, `W…` addresses, result of a permanent address, plain errors, how to check the deployed code | Dec 25 | T6 | `fix/judge-review` | README.md, docs/, web/, .github/workflows/contracts.yml | A merchant's link is paid by another account in one step, and a payment link of OrbitPay from the form, both on testnet; a regression test for each change; ux-audit clean | ✅ |
| T8 | **UI** Last fixes of the T7 review, then the three largest source files split by subject, without any change of behaviour | Dec 25 | T7 | `refactor/split-large-files` | sdk/src/, watcher/src/, web/ | Each file has one subject that its name says; the exported names of the SDK are the same; all tests pass, unchanged except for import paths and two new regression tests; the demo and a payment from the built page work on testnet | ✅ |
| T9 | **UI** Fixes after a second judge's review: a link paid at another address, transaction link for the merchant, opening on one user and one loss, last points of the T8 review | Dec 25 | T8 | `fix/judge-second-pass` | README.md, docs/, web/ | An Inlet invoice paid by another account, then opened again from the merchant's link, says "Cannot be paid now" on testnet; a regression test for each change; ux-audit clean | ✅ |
| T10 | Detailed agent rules brought up to date and checked against the repository | Dec 26 | T9 | `docs/agent-rules` | docs/agents/, docs/roadmap.md | Every statement of the rules is true for this repository | ✅ |
| T11 | Factory tests split into one file per behaviour, tests only | Dec 26 | T10 | `test/split-factory-tests` | soroban/factory/src/test.rs, soroban/factory/src/test/ | No test file over 500 lines; same tests, same names; the four contract WASM keep the published hashes | ✅ |
| T12 | SDK trimmed, then its files over the size limits split by responsibility, without any change of behaviour | Dec 26 | T11 | `refactor/trim-sdk` | sdk/, README.md, docs/ | No SDK source over 300 lines, no test over 500; same results, codes, texts and requests; every removal justified in the pull request; the demo passes on testnet | ✅ |
| T13 | Watcher and demo trimmed, then the watcher's files over the size limits split by responsibility, without any change of behaviour | Dec 26 | T12 | `refactor/trim-watcher` | watcher/, examples/, sdk/src/, web/src/, docs/ | No watcher source over 300 lines, no test over 500; same decisions, fees, log lines and requests; every removal justified in the pull request; the demo and a `--once --calls` run pass on testnet | ✅ |
| T14 | Web app trimmed, then its files over the size limits split by responsibility, without any change of behaviour; the CI enforces the limits | Dec 26 | T13 | `refactor/trim-web` | web/, .github/workflows/ci.yml, README.md, docs/ | No tracked source over 300 lines, no test or stylesheet over 500, checked by the `file-size` job; same screens, texts, requests, redraws and focus; every removal justified in the pull request; a payment from the built page works on testnet | ✅ |
| T15 | Rust version of the contracts pinned, Linux build compared with the deployed bytes in the CI, docs corrected | Dec 26 | T14 | `ci/pin-contract-toolchain` | .github/, soroban/rust-toolchain.toml, soroban/compare-hashes.sh, README.md, CLAUDE.md, docs/ | The `soroban` job fails if a Linux build does not give the four published hashes; the docs say what was compared and when; no change of the deployed bytes | ✅ |
| T16 | Tests for the protections that could be removed with every test still green, message of a payment above the maximum, docs corrected | Dec 26 | T15 | `test/close-gaps` | soroban/factory/src/test.rs, soroban/factory/src/test/, sdk/, watcher/test/, web/test/, web/e2e/, README.md, docs/, .github/ | Each check with a new test was broken once and that test failed; the pass on `watcher/src/watcher.ts` is incomplete: the pull request lists the changes never tried and the survivors; no change of the deployed bytes | ✅ |
| T17 | Create page split into its parts, helpers copied between components shared through the SDK, without any change of behaviour | Dec 26 | T16 | `refactor/readability` | web/src/, sdk/, watcher/, examples/src/, docs/ | Same page, texts, focus and order; same requests and log lines; each shared helper has a docstring, a test and its line in the SDK guide; the demo passes on testnet | ✅ |
| T18 | Who needs Sendrun, which wallets can send to a contract address, claims corrected, internal notes removed | Dec 26 | T17 | `docs/market-fit` | README.md, docs/, web/src/create/explanations.ts, soroban/factory/src/test/permanent.rs (comment) | Each added fact links to a source opened on 2026-12-26 and is dated; what was only read is not presented as tried; no change of the deployed bytes | ✅ |
| T19 | **UI** Recent events of an address read up to the latest one, tests for the fees counted after a restart and for the money taken back by hand | Dec 26 | T18 | `fix/history-and-money-tests` | web/, watcher/test/, docs/ | With more than 100 events, a permanent address still says "Call made" after a reload; past the most the page reads, it says so and asks for one more click before a payment, as when the events cannot be read or changed just before the signature; each new test was seen to fail on the mistake it covers; no recording changed | ✅ |
| T20 | Example: an invoice on Stellar paid with USDC from another chain (Arc Testnet), through Circle's CCTP | Dec 27 | T19 | `feat/cctp-example` | examples/, scripts/run.mjs, package.json, .env.example, docs/ | `npm run demo:cctp` burns test USDC on Arc and the Inlet invoice says "Paid" on testnet, with every transaction link; a run stopped after the burn is finished from its hash. Played twice on 2026-12-27, with 1 USDC each, the second stopped after the burn then resumed ([guide](demo.md#pay-from-another-chain)) | ✅ |
| T21 | Last small gaps: tests for the smallest payment, the token of a payment and the network at start, run whose outcome is unread, help and error docs, two shared helpers, longest lines split | Dec 26 | T19 | `fix/minor-points` | watcher/, sdk/, web/src/, docs/ | Each protection with a new test was removed once and that test failed; one change of behaviour: the watcher no longer logs "call made" when the server does not give the outcome; no change of the contracts | ✅ |
| T22 | **UI** Fixes after a fresh reading: result of a transaction whose first send had no answer, dates in English, account that does not exist yet, button to try it on the first screen of a phone, order of the README and of the submission texts | Dec 27 | T21 | `fix/jury-reading` | sdk/, web/, README.md, docs/ | After a lost answer, `submit` never says that a transaction failed unless the chain does; a missing account and a server that is down give two messages; the button shows without scrolling at 375 x 812; each new test was seen to fail without its fix; no recording changed | ✅ |
| T23 | **UI** Link that a payer sends to the merchant when their addresses differ, who can trigger said exactly, refund known to the page not doubted, warnings of a payment in one block, tests for the amounts that the SDK simulates, missing docstrings | Dec 27 | T22 | `fix/payer-link` | web/, sdk/, watcher/src/, examples/src/ (docstrings), README.md, docs/ | In a browser test, a payer without an account pays from outside, and the merchant opens their link in another browser, sees the payment and triggers the call; the merchant's page still does not find such a payment by itself ([why](web.md#what-the-merchant-sees)); each new test was seen to fail without its fix; no recording changed | ✅ |
| T24 | **UI** Defects found by a fresh reading of the code: repeated payment of a permanent address, payment that failed while someone else paid, damaged browser storage, dangers lost with the network, run without its outcome, address woken by a new payment, title of a saved link, two tabs, payment from another chain resumed too late | Dec 27 | T23 | `fix/code-reading` | web/, sdk/, watcher/, examples/, README.md, docs/ | One commit for each point; each new test was seen to fail without its fix, or without the protection it covers; no recording changed; no change of the contracts | ✅ |

## Crunch mode (from Dec 29, 09:00)
- Only demo-path fixes on `hotfix/...` branches; merge freeze at 20:30; submission at 21:00.

## Interface tasks
Tasks marked **UI** follow [docs/agents/ui.md](agents/ui.md). Load these skills with the Skill tool before writing code: `vectorlab-ux-skills:defaults`, `vectorlab-ux-skills:anti-slop`, `ui-ux-behaves:ui-ux`, plus the ones listed there for the component. Load `vectorlab-ux-skills:page-patterns` before any new page. Run `vectorlab-ux-skills:ux-audit` before opening the pull request.

## Parallel-work rules
- One root folder per component. Smart contracts live in `soroban/`; `contracts/` holds the example data exchanged between components, tested from both sides.
- The task that creates a component adds its CI job in the same pull request and lists it in the `needs` of the final `ci` job.
- One task = one Claude Code session, in its own worktree.
- Two tasks run at the same time only if their files do not overlap.
- Contract interfaces are fixed by the contract task; changing one afterwards means updating every task that depends on it first.
- When a task changes status, update its row here in the same pull request.

## If we fall behind
Cut in this order: visual polish, secondary screens, then any case that is not in the demo script. Never cut the one-command launch, the refusal tests or the written limits.
