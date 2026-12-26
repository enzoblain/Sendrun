# Sendrun

Turn a contract call into a Stellar address: money sent there pays for the call, and anyone can trigger it.

Built for **Stellar Hacks: Full Orbit** (submission deadline: 2026-12-29 21:00 Europe/Paris (UTC+1)), targeting: Open track (single track).

## Project context

- **Project note** (Obsidian vault, in French): `~/Obsidian/Hackathons/Événements/2026-12-29 Stellar Hacks Full Orbit 3/Projet.md`. Scope, plan, demo script, submission checklist, decision log. When your work decides something about scope, stack, architecture, tracks or way of working, add a French line to its decision log (`- YYYY-MM-DD — décision — raison`, with the PR number) and update the part of the plan it changes. It is outside the repository: nothing to commit.
- **Roadmap**: [`docs/roadmap.md`](docs/roadmap.md), the task breakdown. Work only on your task; update its row in your own pull request.
- **Detailed rules**, read only when your task needs them:

| Read | When your task... |
|---|---|
| [`docs/agents/secrets.md`](docs/agents/secrets.md) | touches config, environment variables, keys, auth, payments, wallets, CORS or frontend variables |
| [`docs/agents/deployments.md`](docs/agents/deployments.md) | touches hosting, CI deploys, contract deployment, or merges to `main` during the hackathon |
| [`docs/agents/docs.md`](docs/agents/docs.md) | changes behavior, setup, architecture, env vars, folders or a public API (it says which doc to update), or edits the README |
| [`docs/agents/hygiene.md`](docs/agents/hygiene.md) | adds files, dependencies or folders, or before opening a pull request |
| [`docs/agents/branches.md`](docs/agents/branches.md) | starts, merges or syncs a branch |
| [`docs/agents/review.md`](docs/agents/review.md) | is a review, or needs one |
| [`docs/agents/ui.md`](docs/agents/ui.md) | builds or changes anything a user sees (pages, components, forms, copy, styles) |

## One task per session

- A session handles **exactly one task**: a roadmap row, a review or an audit. A session started by the pilot (`/pilot`) has its task confirmed; otherwise propose the next ⬜ task whose dependencies are ✅ and wait for confirmation.
- Read this file, the project note, the roadmap, and only what the task needs.
- Work outside the task (another feature, a bug elsewhere) goes to a new session: say so and hand it off. Review fixes for this task are part of it.
- **End** once the pull request is open and its checks have run; do not start the next task. Report: PR number, CI result, what was done, how it was tested, anything uncertain. Without the pilot, suggest `/pilot` for the next task.
- Nothing lives only in the conversation: what the next session needs goes in the PR body, the roadmap row or the decision log.
- Parallel sessions on one machine each use their own git worktree.

## Repository layout

| Folder | Role | Language |
|---|---|---|
| `soroban/` | factory, relay, the call types they share, rehearsal and sample shop contracts | Rust |
| `sdk/` | TypeScript SDK | TypeScript |
| `watcher/` | triggers paid addresses | TypeScript |
| `web/` | web app | TypeScript |
| `examples/` | end-to-end demo, contracts it pays, examples already played | TypeScript |
| `scripts/` | launcher of the root commands | JavaScript |
| `contracts/` | example data tested by both sides | JSON |

One component per folder, created by its own task; the folder name is the commit scope.

## Stack and commands

- Stack: Rust (soroban-sdk 28), TypeScript SDK, static web app (Vite, on GitHub Pages), Node watcher, Stellar testnet
- `soroban/`: needs rustup, which installs the Rust 1.97.1 of `rust-toolchain.toml`, and the Stellar CLI 28.1.0 (soroban-sdk 30 does not build with it). From that folder: `stellar contract build --locked`, `./compare-hashes.sh` (the build must give the deployed bytes), then `cargo test` (the tests load the built relay), `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`. Interface: [`docs/api.md`](docs/api.md).
- `sdk/`: needs Node 22.18+. From that folder: `npm ci`, `npm run check` (types), `npm test` (offline), `npm run build`. `npm run testnet` and `npm run test:record` use testnet and need the built contracts. Guide: [`docs/sdk.md`](docs/sdk.md).
- `watcher/`: needs Node 22.18+. From that folder: `npm run setup` (builds the SDK, then installs; again after a change in `sdk/`), `npm start`, `npm run check` (types), `npm test` (offline). `npm run testnet` uses testnet and needs the built contracts. Guide: [`docs/watcher.md`](docs/watcher.md).
- `web/`: needs Node 22.18+. From that folder: `npm run setup` (builds the SDK, then installs; again after a change in `sdk/`), `npm run dev`, `npm run check` (types), `npm test`, `npm run build`. `npm run e2e:install` once, then `npm run e2e` (browser tests, offline). `npm run e2e:record` plays them on testnet. Guide: [`docs/web.md`](docs/web.md).

- Root: needs Node 22.18+. `npm run demo` plays the end-to-end demo on testnet ([`docs/demo.md`](docs/demo.md)); `npm run lifetimes` reads how long testnet keeps our contracts, `-- --extend` extends them ([`docs/testnet.md`](docs/testnet.md)). Both install `sdk/`, `watcher/` and `examples/` when these changed.
- `examples/`: from that folder, `npm run setup` (builds the SDK, then installs), `npm run check` (types), `npm test` (offline).

## Rules

### Language

Everything in the repository is in **English**: code, identifiers, comments, commits, docs, README, issues, pull requests. Talking to the user (chat, questions, reports) is always in **French**.

### Commits

[Conventional Commits](https://www.conventionalcommits.org/), enforced by `.githooks/commit-msg`: `<type>(<scope>): <subject>`, types `feat fix docs style refactor perf test build ci chore revert`, imperative lowercase subject, no trailing period, 72 characters max. One logical change per commit; every commit builds. Never `--no-verify`: if a hook blocks by mistake, tell the user.

### Branches and pull requests

**Never commit or push to `main`** (the hooks block it). Full rules: [`docs/agents/branches.md`](docs/agents/branches.md).

- A feature lives on `feature/<name>`; each task branches from it (`feat/<name>-<task>`) and returns by a squash-merged pull request. The roadmap names both.
- A finished feature goes to `main` in one pull request, after a full review by a separate agent.
- Merging is autonomous when CI is green and no required review has a blocking finding left. Never during the merge freeze.

**CI.** Every pull request must pass the `ci` check before merging. Never disable a job, skip a test or loosen a lint rule to make it pass; fix the cause or tell the user.

### Process level

This project runs at the **light** level.

**`light`**: one branch per task, merged into its feature branch. A separate review is required only for PRs touching secrets, auth, payments, transactions or smart contracts, or changing more than about 300 lines. Review comments do not block the merge; blocking findings must be fixed. `/scout-audit` reviews the whole project before submission.

### Crunch mode

Crunch mode starts at **2026-12-29 09:00 Europe/Paris**, the merge freeze at **2026-12-29 20:30 Europe/Paris**, the deadline is **2026-12-29 21:00 Europe/Paris (UTC+1)**. Check `date` at the start of every session.
- **Crunch:** no new features, no refactoring; only demo-path fixes, deliverables and docs, on small `hotfix/<topic>` PRs. Review limited to demo-breaking bugs and secrets (the user's approval replaces it if time is short). Non-blocking comments get "Deferred until after the hackathon" and are resolved.
- **Freeze:** nothing is merged unless the user asks for that specific change.

### Always

- No secret in code, tests, docs, comments, commits or logs: environment variables only, listed in `.env.example`. If one is committed or exposed, stop and tell the user at once.
- Comments explain why, not what; no commented-out code, no vague `TODO`; public functions have a docstring.
- Docs are updated in the same pull request as the change (`docs/agents/docs.md` says which).
- No scratch files, dead code or template leftovers.
