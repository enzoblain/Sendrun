# Reviews

Read when your task is a review, or when your pull request needs one. The agent that wrote the code never reviews its own pull request.

## Requesting a review

- In Claude Code, run `/code-review --comment <PR number>` from a **new session** (the pilot does it for you when it runs).
- Without that command, start a fresh agent whose only instructions are: review this pull request diff (`gh pr diff <number>`) against `CLAUDE.md` and `docs/agents/`, find bugs, security issues and rule violations, and post the findings with `gh pr review <number> --comment`.
- Fix every blocking finding with new commits on the same branch, push, and request a new review until the latest one has no blocking finding.

## Doing a review

- Cover correctness, security and secrets (`docs/agents/secrets.md`), the rules of `CLAUDE.md` (language, commits, branches), hygiene and comments (`docs/agents/hygiene.md`), whether the README and docs match the change (`docs/agents/docs.md`), and, when the diff touches the interface, the rules of `docs/agents/ui.md` (conventional patterns, no AI look, every state handled, accessibility).
- **Look for what a harsh judge would mark down**, from the first review: readability and file size, tests (`docs/agents/hygiene.md` lists what must be tested), structure and duplication, docs and claims that match the code. For each problem, give the file, the line and the fix.
- It is blocking when it breaks a rule of `docs/agents/hygiene.md` (file too long, important screen without a test, duplicated logic, stale `CLAUDE.md`) or when a sentence of the README claims more than what was tested. The others are listed for the author, who fixes the cheap ones in the same pull request.
- Mark each finding as blocking or not; a blocking finding is a bug, a security issue, a broken rule, missing docs, or an interface that breaks `docs/agents/ui.md` (missing state, inaccessible control, dark pattern).
- Change no code. End with a one-line verdict, in French: blocking findings or none.
