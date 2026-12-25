# Deployments

Read when your task touches hosting, CI deploys, contract deployment, or merges to `main` during the hackathon.

- **The web app is on GitHub Pages** (<https://enzoblain.github.io/Sendrun/>), published by `.github/workflows/pages.yml` after a merge to `main` that touches `web/`, `sdk/` or that workflow.
- **Only `main` deploys.** There are no preview deployments of branches: check a branch locally (`npm run build`, `npm run dev` in `web/`).
- **Push a branch when its pull request is ready for review,** not after every commit; review fixes go in one push.
- **Never run the `pages` workflow by hand** when a merge to `main` will deploy anyway; a manual run is for an urgent production fix, with the user's go-ahead.
- **Check that each merge that should deploy did:** `gh run list --workflow pages.yml`. If it failed, tell the user at once.
- **Nothing else is hosted:** there is no server and nobody hosts a watcher. The contracts are on testnet, deployed by hand as in [`docs/testnet.md`](../testnet.md#when-testnet-is-reset).
