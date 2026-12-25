# Documentation

Read when your task changes behavior, setup, architecture, environment variables, folders or a public API, or edits the README. Docs are updated **in the same pull request as the change**; a PR that changes behavior without its docs is incomplete and the reviewer flags it.

| If your change... | Update |
|---|---|
| adds or changes a user-facing feature | README: *The solution*, *Demo* screenshots if the UI changed |
| changes the architecture, a component or a data flow | README: *How it works* diagram, and `docs/architecture.md` |
| adds, removes or changes how a sponsor technology is used | README: *Built with* section, with links to the files |
| changes setup, commands, dependencies or prerequisites | README: *Getting started*, and the commands in `CLAUDE.md` |
| adds or renames an environment variable | `.env.example` |
| adds, moves or removes a top-level folder | README: *Project structure* |
| changes a public function, API route or contract interface | its docstring, and `docs/api.md` if it exists |
| finishes or drops a planned item | README: *Roadmap* |

- English, professional tone, no secrets, nothing the code does not actually do; never describe a feature before it works.
- Docs go in the same commit or in a `docs(<scope>): ...` commit on the same branch; architecture notes that do not fit the README go in `docs/`, diagrams in Mermaid.

## README structure

1. Title and one-line pitch, badges if relevant.
2. **Demo**: live app, demo video, one or two screenshots or a GIF.
3. **The problem**: who has it and why it matters.
4. **The solution**: what the project does, from the user's point of view.
5. **How it works**: architecture, with a Mermaid diagram.
6. **Built with Stellar**: where and how each sponsor technology is used, with links to the files. Judges look for this.
7. **Getting started**: setup that works in under 2 minutes on a clean machine.
8. **Project structure**: short tree of the main folders.
9. **Roadmap**: what would come after the hackathon.
10. **Team**: names, roles, links.
11. **License**.

Concise and factual: no marketing superlatives, no emoji in headings, no claim the code does not support.
