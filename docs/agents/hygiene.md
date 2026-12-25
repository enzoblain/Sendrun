# Repository hygiene and code comments

Read when your task adds files, dependencies or folders, and before opening a pull request. Judges read the repository.

- No dependencies, build output, caches, logs, coverage, OS or editor files: they belong in `.gitignore`.
- No file over 5 MB (the hook blocks it): compress images, link videos.
- No scratch files: personal notes, temporary scripts, debug output, agent plans (`docs/roadmap.md` is the only plan kept), `test.js`, `old_*`, `*_copy`, `*_v2`, backups.
- No dead code: remove unused files, functions, dependencies and commented-out blocks.
- No unused template or scaffolding leftovers (default logos, sample pages, placeholder tests).
- A clear folder structure, described in the README.

## Code quality

- **Small files.** 300 lines at most for a source file, 500 for a test or a stylesheet. No CI job checks it yet, and some files are still longer until a later task splits them: a pull request that did not make a file too long is not blamed for it. Split by responsibility while you write, not at the end: one screen, one state machine or one API client per file. An exception (generated code) goes in `.github/large-files.txt` with its reason, and needs the user's approval.
- **Every important screen has a browser test** (`web/e2e/`): the main path, one error, and a reload in the middle of an action. Anything that sends money is also tested for a double click, a second tab and an unknown result, so that it never pays twice.
- **Test behavior, not source text.** A test that compares exact CSS or code strings proves nothing.
- **No duplicated logic.** Look for an existing helper before writing one; the second copy becomes a shared function.
- **No hand-written cryptography** when a maintained library or a platform function does it. If there is no choice, say so in the README limits and test it with official vectors.
- **Dependencies are current**: the audit command of each package manager (`npm audit`, `cargo audit`...) reports no known vulnerability, in every folder that has a lockfile. On 2026-12-26, `cargo audit` in `soroban/` still reports two, in crates that soroban-sdk 28 brings in (RUSTSEC-2026-0387 and RUSTSEC-2026-0620): do not add others.

## Comments

- Explain **why**: intent, constraints, non-obvious decisions, workarounds for known SDK issues (with the issue link).
- No commented-out code; a `TODO` says what is missing and why it is deferred.
- Public functions, classes and modules have a docstring (JSDoc, rustdoc, NatSpec...) with purpose, parameters, return value and errors.

## Before ending a session

- Build passes, tests run; no scratch files, debug output or dead code left.
- No secret outside environment variables, and no personal path (`/Users/<name>/...`, `/home/<name>/...`) in any file.
- `CLAUDE.md` matches the repository: commands, folders and hosting, with no `TBD` for something that now exists. It is public, and judges read it.
- README and docs reflect the change (`docs/agents/docs.md`).
- Commits are conventional, on a task branch; the PR is open, with a review requested when required.
- The roadmap row and PR body say everything the next session needs.
