# Branches and pull requests

**Never commit or push to `main`.** The `pre-commit` hook blocks commits on `main` and the `pre-push` hook blocks pushes to it. `main` changes only through reviewed pull requests, **one per finished feature**: never piece by piece.

**Work is organised by feature.** A feature is a roadmap milestone or a coherent piece of the product (the node editor, the language server). Each feature has its own branch, its tasks have branches that start from it and come back to it, and it reaches `main` only when it is finished.

**Every branch has a single purpose.** Before starting on a request, compare it with the purpose of each open feature branch: its name, its roadmap milestone, its open pull requests.
- If the request clearly serves one of them, work on a task branch from that feature branch.
- If it serves none, even partly, start a **new feature branch** for it (step 1), add its milestone and rows to `docs/roadmap.md` in its first pull request, and tell the user in one line which branch you opened and why.
- Never add work to a feature it does not serve, even when that feature branch is the one checked out. A task branch has one purpose too: a new request that is not part of the task in progress gets its own branch.

1. **Start a feature** on a branch `feature/<name>` from an up-to-date `main`, and push it:
   ```
   git switch main && git pull && git switch -c feature/<name> && git push -u origin HEAD
   ```
   Nobody commits directly on a feature branch either (the hook blocks it): it changes only through the pull requests of its tasks.
2. **Each task of the feature gets its own branch from the feature branch**, named `<type>/<name>-<task>`: `feat/node-editor-variables`, `fix/node-editor-undo`.
   ```
   git switch feature/<name> && git pull && git switch -c feat/<name>-<task>
   ```
   Branch names are lowercase, `<type>/<topic>` or `<type>-<topic>`, with the commit types plus `dev`, `hotfix` and `feature`. The hook rejects other names. One branch per task; do not mix unrelated changes.
3. **Open the task's pull request against the feature branch** when the task is done and the build and tests pass:
   ```
   git push -u origin HEAD
   gh pr create --base feature/<name> --title "<conventional commit title>" --body "<summary>"
   ```
   The body explains what changed and why, how it was tested, which docs were updated, and links any issue.
4. **Get a review from a separate agent** when the process level requires one (see `docs/agents/review.md`); the agent that wrote the code never reviews its own pull request.
5. **Fix every blocking finding** with new commits on the same branch, push, and request a new review. Repeat until the latest review has no blocking finding.
6. **Merge a task into its feature branch** as soon as its CI passes and its latest required review has no blocking finding, by squash merge (`gh pr merge <number> --squash --delete-branch`).
7. **Keep the feature branch current with `main`**: when `main` moves, merge it into the feature branch on a task branch (`chore/<name>-sync-main`) and open a pull request, like any task. Never rebase or force-push a feature branch: others build on it.
8. **Merge the feature into `main` only when it is finished**: everything in its scope works, its roadmap rows are done, the README and docs describe it, and CI is green. Open the pull request `feature/<name>` → `main` with a Conventional Commits title describing the whole feature (`feat(app): add the node editor`) and a body listing its tasks. This pull request **always** gets a review by a separate agent, of the whole feature. Squash-merge it once that review has no blocking finding: `main` gets one commit per feature. Then delete the feature branch.

A fix or a docs change that belongs to no feature (a typo, an urgent fix on `main`) may go straight from `main` on a `fix/`, `docs/` or `hotfix/` branch, with a pull request to `main`.

Merging is autonomous: the owner has approved in advance every merge that meets these conditions, so never ask for a go-ahead. Never merge one that does not meet them (failing CI, a blocking finding left, a feature not finished). If several agents work in parallel, each one has its own task branch; rebase a task branch (not the feature branch) on its feature branch before opening the pull request, and resolve conflicts on the task branch.

## During the hackathon

- The shared groundwork (T1) and the submission docs (T6) go straight from `main` and back to it.
- In crunch mode, `hotfix/...` fixes start from `main` and return to it directly.
- The merge freeze comes before autonomous merging: nothing is merged during the freeze unless the user asks for that specific change.
