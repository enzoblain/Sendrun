# Sendrun

Turn any contract call into a Stellar address: send money to it from your wallet, and the call runs.

Built for **Stellar Hacks: Full Orbit** (submission deadline: 2026-12-29 21:00 Europe/Paris (UTC+1)), targeting: Open track (single track).

## Project context

- **Project note** (Obsidian vault, in French): `/Users/enzoblain/Obsidian/Hackathons/Événements/2026-12-29 Stellar Hacks Full Orbit 3/Projet.md`. Scope, plan, demo script, submission checklist, decision log. When your work decides something about scope, stack, architecture, tracks or way of working, add a French line to its decision log (`- YYYY-MM-DD — décision — raison`, with the PR number) and update the part of the plan it changes. It is outside the repository: nothing to commit.
- **Roadmap**: [`docs/roadmap.md`](docs/roadmap.md), the task breakdown. Work only on your task; update its row in your own pull request.
- **Detailed rules**, read only when your task needs them:

| Read | When your task... |
|---|---|
| [`docs/agents/secrets.md`](docs/agents/secrets.md) | touches config, environment variables, keys, auth, payments, wallets, CORS or frontend variables |
| [`docs/agents/deployments.md`](docs/agents/deployments.md) | touches hosting, `vercel.json`, CI deploys, or merges to `main` during the hackathon |
| [`docs/agents/docs.md`](docs/agents/docs.md) | changes behavior, setup, architecture, env vars, folders or a public API (it says which doc to update), or edits the README |
| [`docs/agents/hygiene.md`](docs/agents/hygiene.md) | adds files, dependencies or folders, or before opening a pull request |
| [`docs/agents/review.md`](docs/agents/review.md) | is a review, or needs one |
| [`docs/agents/ui.md`](docs/agents/ui.md) | builds or changes anything a user sees (pages, components, forms, copy, styles) |

## One task per session

- A session handles **exactly one task**: a roadmap row, a review or an audit. A session started by the pilot (`/pilot`) has its task confirmed; otherwise propose the next ⬜ task whose dependencies are ✅ and wait for confirmation.
- Read this file, the project note, the roadmap, and only what the task needs.
- Work outside the task (another feature, a bug elsewhere) goes to a new session: say so and hand it off. Review fixes for this task are part of it.
- **End** once the pull request is open and its checks have run; do not start the next task. Report: PR number, CI result, what was done, how it was tested, anything uncertain. Without the pilot, suggest `/pilot` for the next task.
- Nothing lives only in the conversation: what the next session needs goes in the PR body, the roadmap row or the decision log.
- Parallel sessions on one machine each use their own git worktree.

## Stack and commands

- Stack: Rust (soroban-sdk 30), TypeScript SDK, static web app (Vite), Node watcher, Stellar testnet
- Install: `TBD`
- Run: `TBD`
- Test: `TBD`

## Rules

### Language

Everything in the repository is in **English**: code, identifiers, comments, commits, docs, README, issues, pull requests. Talking to the user (chat, questions, reports) is always in **French**.

### Commits

[Conventional Commits](https://www.conventionalcommits.org/), enforced by `.githooks/commit-msg`: `<type>(<scope>): <subject>`, types `feat fix docs style refactor perf test build ci chore revert`, imperative lowercase subject, no trailing period, 72 characters max. One logical change per commit; every commit builds. Never `--no-verify`: if a hook blocks by mistake, tell the user.

### Branches and pull requests

**Never commit or push to `main`** (the hooks block it); `main` changes only through pull requests.

1. Start from an up-to-date `main`: `git switch main && git pull && git switch -c <type>/<topic>`. Names: lowercase, commit types plus `dev` and `hotfix` (`feat/session-keys`, `fix/expired-nonce`).
2. One branch per unit of work, sized by the process level; no unrelated changes.
3. When the task is done and build and tests pass: `git push -u origin HEAD`, then `gh pr create --base main` with a Conventional Commits title and a body saying what changed and why, how it was tested and which docs were updated.
4. Get a review by a separate agent when the process level requires it (see `docs/agents/review.md`); fix every blocking finding on the same branch.
5. Merge only with the user's go-ahead (or the pilot's), by squash: `gh pr merge <n> --squash --delete-branch`.

### Process level

This project runs at the **light** level.

**`light`**: one branch and one pull request per feature (a feature too big for one session is split into tasks sharing its branch; the last one opens the PR). A separate review is required only for PRs touching secrets, auth, payments, transactions or smart contracts, or changing more than about 300 lines. Review comments do not block the merge; blocking findings must be fixed. `/scout-audit` reviews the whole project before submission.

### Crunch mode

Crunch mode starts at **2026-12-29 09:00 Europe/Paris**, the merge freeze at **2026-12-29 20:30 Europe/Paris**, the deadline is **2026-12-29 21:00 Europe/Paris (UTC+1)**. Check `date` at the start of every session.
- **Crunch:** no new features, no refactoring; only demo-path fixes, deliverables and docs, on small `hotfix/<topic>` PRs. Review limited to demo-breaking bugs and secrets (the user's approval replaces it if time is short). Non-blocking comments get "Deferred until after the hackathon" and are resolved.
- **Freeze:** nothing is merged unless the user asks for that specific change.

### Always

- No secret in code, tests, docs, comments, commits or logs: environment variables only, listed in `.env.example`. If one is committed or exposed, stop and tell the user at once.
- Comments explain why, not what; no commented-out code, no vague `TODO`; public functions have a docstring.
- Docs are updated in the same pull request as the change (`docs/agents/docs.md` says which).
- No scratch files, dead code or template leftovers.
