# Secrets and production

Read when your task touches config, environment variables, keys, auth, payments, wallets, CORS or frontend variables. The `pre-commit` hook blocks environment files, key material, Stellar secret keys (`S...`) and common secret patterns, and the `secrets` job of CI scans the whole history with gitleaks, but they cannot catch everything.

Secrets (API keys, private keys, seed phrases, tokens, passwords, RPC URLs with embedded keys) never go in code, tests, fixtures, docs, comments, commit messages, logs or screenshots.

- **Project secrets** (CI and deployment tokens, development API keys, the server's credentials) live **only in environment variables**; every variable is listed in `.env.example` with an empty or dummy value and a comment.
- **User secrets** (a key or password the user enters in the app) live **only in the platform's secure store**: Keychain on Apple platforms, Credential Manager on Windows, Secret Service (libsecret) on Linux, Keystore on Android. Never in preferences, plain files, local databases or logs, and never sent anywhere but the service they are for. The user can replace or remove them, and the app says so when the store refuses one. A development build may read one from an environment variable first; the shipped app must not depend on it.
- **Nothing secret in the frontend.** `NEXT_PUBLIC_*`, `VITE_*`, `REACT_APP_*`, `PUBLIC_*` ship to every visitor; private calls go through a server-side route.
- **Production secrets** live in the hosting platform's secret manager, never in a committed file. Separate keys for development and production.
- **Wallets:** a dedicated wallet for this project, on testnet whenever possible, holding only what the demo needs. Never a personal wallet.
- Never log secrets or full request headers; redact them in errors.
- Lock down production: no debug routes, no unauthenticated admin endpoints, no `*` CORS on routes that use secrets, rate limits on anything that spends money (LLM calls, transactions).
- **A committed or exposed secret:** stop and tell the user. The key must be revoked and rotated; removing it from history is not enough once pushed.
- A known false positive (a public, documented test key) can be allowed with a trailing `secret-scan:allow` comment, only with the user's approval.
