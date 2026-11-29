# Architecture and Integrations

Do Next runs on Cloudflare with strict per-user data isolation, local-first board sync, per-user Durable Object Alarms, and a **hybrid AI powering model** built on a single shared tool and event core.

## System Overview

```mermaid
flowchart LR
    Web["Web App / PWA (Preact + IndexedDB + Automerge)"] -->|WebSocket + HTTPS| Worker["Cloudflare Worker (donext)"]
    Auth["orben-auth (auth.orben.dev OIDC)"] -.->|Human Sign-In| Worker

    Worker --> DO["UserStore Durable Object (Per-User SQLite + Automerge + Alarms)"]

    DO -->|Path A: Bundled Mini-Model| MiniLLM["Fast/Mini Inference (Bounded Action Cards)"]
    Worker -->|Path B: Remote MCP 2026-07-28 + OAuth 2.1 + SEP-3415| ExtClients["ChatGPT / Claude / Gemini / Grok & donext-coach"]
    ExtClients -->|Tools + Webhook / Poll| Worker

    DO -.->|Web Push VAPID| Push["User Devices"]
    Worker -.->|Read-only .ics| Cal["Apple / Google / Outlook Calendar"]
```

### Runtime Components

- **Web App (`apps/web`)**: Preact + Vite SPA served directly by the Cloudflare Worker via static assets (`apps/web/dist`), keeping a local Automerge copy of the board in IndexedDB for instant loads and offline edits.
- **Worker (`apps/worker`)**: Single entry point handling human OIDC sessions, authenticated API routes, WebSocket upgrades to the user's `UserStore`, Remote MCP + OAuth 2.1 endpoints, and read-only `.ics` feeds.
- **Human Sign-In (`orben-auth`)**: Do Next delegates human sign-in to `orben-auth` (`https://auth.orben.dev`, Google OAuth 2.0 via OIDC Authorization Code + `S256` PKCE) and issues signed `HttpOnly` session cookies (`__Host-session`). `orben-auth` stays strictly isolated as the shared `*.orben.dev` identity provider.
- **Per-User `UserStore` Durable Object**: One SQLite-backed Durable Object per authenticated user (`USER_STORE.getByName(user.id)`), owning all personal state, sync, alarms, and coaching cadence.
- **Cross-User Storage (D1, when needed)**: Per-user state stays inside `UserStore`. D1 is reserved strictly for minimal cross-user lookup tables when required—such as mapping opaque `.ics` calendar feed tokens to a user ID or indexing OAuth 2.1 client registrations/tokens across users.

## Per-User `UserStore` Durable Object & Automerge CRDT

### Current Foundation

Today, `UserStore` stores the canonical board snapshot `(doc_id, snapshot)` in Durable Object SQLite, validates every incoming WebSocket sync frame on a cloned Automerge document (`applyValidatedSync` / `isValidBoardDoc`) before persisting and fanning out to connected peers, and supports full board reset by rotating `docId`.

### Future CRDT Conflict-Resolution and History Needs

As the domain grows from simple To-Dos to mutable Tasks, schedules, friction tags, and concurrent updates from offline devices plus background coaching/MCP tools, two Automerge areas require explicit design:

1. **Field-level conflict resolution**: Today `isValidBoardDoc` rejects documents with any Automerge conflict (`Automerge.getConflicts(...) !== undefined`), which is safe for append-only To-Do creation. Once concurrent offline edits and server-side/MCP mutations touch mutable fields (task scheduled time, title edits, completion state), validation must transition to deterministic conflict resolution policies (e.g., last-write-wins or domain-specific merge rules such as `Done` beating stale reschedules) rather than rejecting valid offline merges.
2. **Append-only history and point-in-time views**: Automerge preserves an operation log internally, while `resetBoard()` currently wipes history by rotating `docId`. Supporting actor-attributed revision history (`user`, `system`, `bundled_coach`, or named MCP client), time-travel board views, and behavioral pattern queries will require structured revision metadata—pairing Automerge change metadata with indexed SQLite projection tables in `UserStore` and defined snapshot/compaction boundaries so long-lived boards remain fast.

### Additional Per-User SQLite Tables in `UserStore`

Alongside the Automerge board snapshot, each `UserStore` SQLite database holds:

- **Action Cards**: Active stack (enforcing the 2–5 ideal / 10 hard cap), card type (`predefined` vs. `free_response`), turn counter (`1–3` max), proposed mutation payload, expiry/supersede status, and source actor.
- **Cadence State**: Current state (`onboarding`, `steady`, `friction`, `quiet_reset`, `paused`), anchor ritual schedule, quiet hours, opt-in cue settings, and `last_active_at`.
- **Scheduled Jobs**: Logical per-user timers multiplexed onto the single Durable Object alarm.
- **Push Subscriptions**: Per-device Web Push endpoints and delivery watermarks.
- **MCP Event Outbox**: `SEP-3415` event queue, webhook subscription targets, delivery retries, and `events/poll` cursors.

## Per-User Durable Object Alarms (`reconcileAlarm()`)

Do Next **never runs a global cron** that scans across all users. All scheduled work is isolated per user using Cloudflare's single-slot Durable Object Alarm, multiplexed through a central `reconcileAlarm()` helper inside `UserStore`.

### Multiplexed Job Types

- Anchor ritual card drafting & readiness
- Opt-in Task start cues
- Silent-day cadence evaluation (`2–3` silent days → `quiet_reset` → `paused`)
- Stale Action Card expiration / superseding
- `SEP-3415` webhook retry backoff

### Design Rules

1. **Single reconciliation point**: Every state change that creates, modifies, or cancels a future duty writes to the `scheduled_jobs` SQLite table and calls `reconcileAlarm()`, which queries the earliest pending `next_run_at` (ignoring suppressed jobs when `paused`) and schedules `ctx.storage.setAlarm(target)`.
2. **Deterministic jitter**: Anchor-window jobs apply bounded per-user jitter (e.g., 0–120 seconds) derived from user ID and window key to prevent thundering herds at top-of-the-hour boundaries.
3. **Idempotency**: Because Durable Object alarms have at-least-once delivery semantics, every job execution records an idempotency key (e.g., `anchor:2026-11-29:morning` or `cue:<taskId>:<scheduledAt>`) before dispatching side effects (LLM inference, card insertion, push notification, or webhook).
4. **Self-healing reschedule**: `alarm()` executes all due jobs, updates their next-run timestamps or completion markers, and always calls `reconcileAlarm()` before returning.

## Hybrid AI Powering Model

Both AI powering paths share the **exact same `UserStore` tool and event core** (board reads, validated board mutations, friction history queries, and Action Card drafting/resolution). This guarantees identical invariants, agency guarantees, and UI behavior regardless of which engine powers the cards.

### Path A: Primary Zero-Setup Path (Groups 2, 3, and Non-Tinkering Group 1)

- **Mechanism**: Bundled, ultra-low-cost backend inference using fast/mini-class models, invoked strictly for bounded Action Card drafting and 1–3 turn free-response resolution.
- **Unit economics**: Compact board/history context slices, strict turn and token caps, and structured outputs keep COGS to **pennies per user per month**—avoiding any $20/mo redundant AI subscription markup.
- **Zero setup**: Works immediately out of the box with no API keys, no external AI accounts, and no connectors.
- **Provider abstraction**: Inference sits behind a minimal internal adapter so models can be swapped as price/latency improves without touching `UserStore` logic.

### Path B: Open / Power-User Path (Group 1)

Power users who already pay $20+/mo for an AI assistant—or want complete control over their model—can connect directly to the same `UserStore` core via open standards:

1. **Remote MCP (`2026-07-28`)**: Exposed on the `donext` Worker over Streamable HTTP, providing read/write board tools, history queries, and Action Card drafting/resolution tools backed directly by the user's `UserStore`.
2. **OAuth 2.1 Hosted in `donext` (CIMD + DCR)**:
   - `donext` acts as its own OAuth 2.1 authorization server for MCP clients, keeping **`orben-auth` isolated** strictly for human SSO.
   - During MCP authorization, `donext` verifies the user's human session (redirecting through `orben-auth` if not signed in), renders a scoped consent screen, and issues scoped MCP tokens with PKCE (`S256`) and OAuth Protected Resource Metadata (`RFC 9728`).
   - Supports both **CIMD** (Client ID Metadata Documents) and **DCR** (Dynamic Client Registration) to interoperate smoothly across **ChatGPT, Claude, Gemini, Grok**, and generic MCP clients.
3. **`SEP-3415` MCP Events (`webhook` + `events/poll`)**:
   - Enables proactive, background awareness for connected external agents without polling raw boards.
   - Emits compact domain and cadence events (e.g., anchor ritual due, task rescheduled, friction threshold reached, free-response card awaiting reply) over `webhook` (for cloud/push-capable clients) or `events/poll` (for local or pull-based clients).
4. **Optional Self-Hosted Companion (`donext-coach`)**:
   - A free, open-source companion process that power users can run on their own machine or server using their existing LLM subscription, API key, or local model.
   - Connects to Do Next over Remote MCP + `SEP-3415` (`webhook` or `events/poll`) and drafts/resolves Action Cards into the user's `UserStore`.
   - Powers the full native Do Next Action Cards UI at **$0 LLM cost to Do Next** (when `donext-coach` is registered as the active card drafter, bundled backend inference is disabled for that user).

## Upcoming Milestones

### PWA and Web Push

- **Progressive Web App**: Add web app manifest, app icons, and a service worker caching the static app shell so Do Next installs cleanly on mobile and desktop and launches reliably offline (building on the existing IndexedDB Automerge cache).
- **Web Push (VAPID)**: Allow users to opt in per device to push delivery for anchor rituals and opt-in start cues. Subscriptions live in `UserStore` SQLite, and delivery is driven solely by `reconcileAlarm()`—strictly honoring quiet hours and suppressing all pushes in `paused` state.

### Read-Only `.ics` Calendar Feed

- **Private revocable URL**: Each user can enable and rotate an opaque calendar feed URL (e.g., `GET /api/v1/calendar/<token>.ics`) for Apple Calendar, Google Calendar, and Outlook.
- **Read-only VEVENT projection**: Generates standard `VEVENT` entries for open scheduled Tasks (title, start time, duration, parent To-Do context). Rotating or revoking the token immediately invalidates the previous URL.
- **Storage split**: A minimal cross-user lookup table (D1) maps the hashed opaque token to the user ID; the Worker then fetches the current calendar projection from that user's `UserStore` Durable Object.
