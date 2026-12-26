# Documentation

Read when your task changes behavior, setup, architecture, environment variables, folders or a public API, or edits the README. Docs are updated **in the same pull request as the change**; a PR that changes behavior without its docs is incomplete and the reviewer flags it.

| If your change... | Update |
|---|---|
| adds or changes a user-facing feature | README: the opening example, *Try it in two minutes*, *Claims and proofs* and *Limits*; `docs/images/web-app.gif` if the interface changed; the component's guide in `docs/` |
| changes the architecture, a component or a data flow | README: *How it works* diagram and text; the component's guide in `docs/` |
| adds, removes or changes how Stellar is used | README: *Built with Stellar*, with links to the files |
| changes setup, commands, dependencies or prerequisites | README: *Try it in two minutes*; `docs/development.md`; the component's guide; the commands in `CLAUDE.md` |
| adds or renames an environment variable | `.env.example` |
| adds, moves or removes a top-level folder | README: *Layout and credits*; the folder table of `docs/development.md`; `CLAUDE.md` |
| changes the hosting | README: live link; `docs/web.md`; `docs/agents/deployments.md`; `CLAUDE.md` |
| changes a public function or contract interface | its docstring, `docs/api.md` (contracts) or `docs/sdk.md` (SDK) |
| changes the bytes of a deployed contract | redeploy as in `docs/testnet.md`; the IDs and hashes of `docs/api.md`, `sdk/src/network.ts` and `.github/workflows/contracts.yml`. The `soroban` job of the CI fails until the hashes of `docs/api.md` are those of the build |
| moves lines that the README links to | the line anchors in the README |
| finishes or drops a planned item | `docs/development.md`: *What comes next*; `docs/roadmap.md` |

- English, professional tone, no secrets, nothing the code does not actually do; never describe a feature before it works. What was only tested with test data, a fake service or an automatic approval is described that way.
- Docs go in the same commit or in a `docs(<scope>): ...` commit on the same branch; architecture notes that do not fit the README go in `docs/`, diagrams in Mermaid.

## README structure

1. Title and one-line pitch.
2. Opening: the example, the live app, a GIF of it, and what has not been done (testnet only, not audited).
3. **For judges**: where to look for each criterion.
4. **Try it in two minutes**: in the browser, or `npm run demo` from a clean clone.
5. **The problem**: who has it and why it matters.
6. **How it works**: architecture, with a Mermaid diagram, then **Built with Stellar**: where and how Stellar is used, with links to the files. Judges look for this.
7. **Claims and proofs**: each claim with a transaction or a file.
8. **Limits**.
9. **Similar projects**.
10. **Layout and credits**: folders, what was written during the hackathon, third-party contracts, author, license.

Concise and factual: no marketing superlatives, no emoji in headings, no claim the code does not support.
