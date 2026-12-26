# Contributing

## Spec and design

In-repo specifications live in [`specs/`](specs/README.md):

- [Overview and domain model](specs/README.md)
- [UX](specs/ux.md)
- [Architecture and integrations](specs/architecture-and-integrations.md)

They describe the overall intent and desired outcome, not fixed design decisions.

## Architecture

Everything runs on Cloudflare with strict per-user isolation:

- **Frontend**: Preact + Vite app served as static assets by the Worker, with a local Automerge CRDT board persisted in IndexedDB and synced over WebSocket _(PWA shell + Web Push upcoming)_.
- **Worker**: Single entry point authenticating requests (OIDC via `orben-auth`, kept isolated from MCP OAuth 2.1), routing to each user's Durable Object, hosting Remote MCP (`2026-07-28`) + OAuth 2.1 (CIMD + DCR) + `SEP-3415` Events, and serving `.ics` feeds.
- **Durable Object (`UserStore`)**: One SQLite-backed Durable Object per user holding the canonical Automerge CRDT board, Action Cards, live WebSocket sync, and per-user Durable Object Alarms (`reconcileAlarm()` multiplexing with jitter and idempotency—no global cron).
- **Unified MCP-first AI**: Both hosted `donext-coach` and self-hosted or external assistants (ChatGPT, Claude, Gemini, Grok) run on the same MCP (`2026-07-28`) + `SEP-3415` surface.
- **D1** _(when needed)_: Minimal cross-user lookup tables (such as opaque `.ics` feed tokens and OAuth metadata), while personal data stays isolated in `UserStore`.

## Development

Requires Node 22 and pnpm (`corepack enable`).

```sh
pnpm install
pnpm dev        # builds the web app, then serves it and the API on http://localhost:8787
pnpm --filter @donext/web dev   # optional: Vite with hot reload, proxying /api to 8787
pnpm lint && pnpm format:check && pnpm typecheck && pnpm test
pnpm test:e2e   # Playwright against a local wrangler dev; first run: pnpm --filter @donext/e2e exec playwright install chromium
pnpm screenshots   # retakes the README screenshots into e2e/screenshots/
```

| Path              | What                                                                                              |
| ----------------- | ------------------------------------------------------------------------------------------------- |
| `apps/web`        | Frontend (Preact + Vite), served by the Worker as static assets                                   |
| `apps/worker`     | Worker (API) and the per-user Durable Object; `wrangler.jsonc` declares every Cloudflare resource |
| `packages/shared` | Types and validation shared by both                                                               |
| `e2e`             | Playwright end-to-end tests (desktop and mobile Chromium)                                         |
| `specs`           | Product, UX, and architecture specifications                                                      |

After changing `wrangler.jsonc`, run `pnpm --filter @donext/worker types` and commit `worker-configuration.d.ts`.

README screenshots are retaken from `master` on every push by `.github/workflows/screenshots.yml` and published to the [`screenshots`](https://github.com/danilobnt2/donext/tree/screenshots) branch (never committed to `master`).

## Branching

Trunk-based: `master` is the only long-lived branch and is always releasable. There is no `develop` branch.

1. Never commit to `master` directly. Branch from it, named by intent: `feat/…`, `fix/…`, `chore/…` or `docs/…`.
2. Keep branches small and short-lived, merged within hours or days.
3. Open a pull request into `master`. CI must pass (see [Release](#release)).
4. Squash-merge and delete the branch. Because of the squash, git sees the branch as unmerged locally, so remove it with `git branch -D` after checking that `git diff master <branch>` is empty.
5. Releases are not a branch: every push to `master` goes through the release pipeline below, and the production approval gate decides what ships.

Recommended: `git config --global fetch.prune true`, so branches deleted on origin disappear locally on the next fetch.

## Release

Nothing is deployed by hand.

1. **CI** (`.github/workflows/ci.yml`) runs on every pull request to `master`: lint, format, typecheck, unit tests and a build (`Lint, test and build`), plus Playwright end-to-end tests (`E2E`). It must pass before merging.
2. **Release** (`.github/workflows/release.yml`) runs on every push to `master`. It builds once and uploads the web assets and the bundled Worker as an artifact.
3. That artifact is deployed to staging, [donext-staging.orben.dev](https://donext-staging.orben.dev), then smoke-tested.
4. The run waits for approval on the `production` GitHub environment.
5. On approval, it applies D1 migrations, deploys the same artifact to production, [donext.orben.dev](https://donext.orben.dev), and smoke-tests it.

`wrangler deploy` creates the Worker, its custom domain and its Durable Object namespace from `wrangler.jsonc`. Redeploying unchanged config is a no-op. Durable Object SQLite storage is initialized in code (`apps/worker/src/user-store.ts`) the first time each object starts after a deploy. D1 migrations run in the pipeline, before the code that needs them. Keep both backward compatible with the previous release.
