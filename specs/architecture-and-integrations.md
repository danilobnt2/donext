# Architecture and Integrations

Do Next runs on Cloudflare with strict per-user data isolation, local-first board sync, per-user Durable Object Alarms, and a **unified MCP-first AI architecture** where both the hosted default coach and external power-user integrations run on the same MCP + `SEP-3415` surface.

## System Overview

```mermaid
flowchart LR
    Web["Web App / PWA (Preact + IndexedDB + Automerge)"] -->|WebSocket + HTTPS| Worker["Cloudflare Worker (donext)"]
    Auth["orben-auth (auth.orben.dev OIDC)"] -.->|Human Sign-In| Worker

    Worker --> DO["UserStore Durable Object (Per-User SQLite + Automerge + Alarms)"]

    Worker <-->|MCP 2026-07-28 + SEP-3415 Events| HostedCoach["Hosted donext-coach (Default: Fast/Mini Models)"]
    Worker <-->|Remote MCP 2026-07-28 + OAuth 2.1 + SEP-3415| ExtClients["Self-Hosted donext-coach & ChatGPT / Claude / Gemini / Grok"]

    DO -.->|Web Push VAPID| Push["User Devices"]
    Worker -.->|Read-only .ics| Cal["Apple / Google / Outlook Calendar"]
```

### Runtime Components

- **Web App (`apps/web`)**: Preact + Vite SPA served directly by the Cloudflare Worker via static assets (`apps/web/dist`), keeping a local Automerge copy of the board in IndexedDB for instant loads and offline edits.
- **Worker (`apps/worker`)**: Single entry point handling human OIDC sessions, authenticated API routes, WebSocket upgrades to the user's `UserStore`, Remote MCP + OAuth 2.1 endpoints, and read-only `.ics` feeds.
- **Human Sign-In (`orben-auth`)**: Do Next delegates human sign-in to `orben-auth` (`https://auth.orben.dev`, Google OAuth 2.0 via OIDC Authorization Code + `S256` PKCE) and issues signed `HttpOnly` session cookies (`__Host-session`). `orben-auth` stays strictly isolated as the shared `*.orben.dev` identity provider.
- **Per-User `UserStore` Durable Object**: One SQLite-backed Durable Object per authenticated user (`USER_STORE.getByName(user.id)`), owning all personal state, sync, and alarms.
- **Cross-User Storage (D1, when needed)**: Per-user state stays inside `UserStore`. D1 is reserved strictly for minimal cross-user lookup tables when required—such as mapping opaque `.ics` calendar feed tokens to a user ID or indexing OAuth 2.1 client registrations/tokens across users.

## Per-User `UserStore` Durable Object & Automerge CRDT

### Current Foundation

Today, `UserStore` stores the canonical board snapshot `(doc_id, snapshot)` in Durable Object SQLite, validates every incoming WebSocket sync frame on a cloned Automerge document (`applyValidatedSync` / `isValidBoardDoc`) before persisting and fanning out to connected peers, and supports full board reset by rotating `docId`.

### Future CRDT Conflict-Resolution and History Needs

As the domain grows from simple To-Dos to mutable Tasks, schedules, and concurrent updates from offline devices plus MCP tools, two Automerge areas require explicit design:

1. **Field-level conflict resolution**: Today `isValidBoardDoc` rejects documents with any Automerge conflict (`Automerge.getConflicts(...) !== undefined`), which is safe for append-only To-Do creation. Once concurrent offline edits and server-side/MCP mutations touch mutable fields (task scheduled time, title edits, completion state), validation must transition to deterministic conflict resolution policies (e.g., last-write-wins or domain-specific merge rules such as `Done` beating stale reschedules) rather than rejecting valid offline merges.
2. **Append-only history and point-in-time views**: Automerge preserves an operation log internally, while `resetBoard()` currently wipes history by rotating `docId`. Supporting actor-attributed revision history (`user`, `system`, `hosted_coach`, or named MCP client), time-travel board views, and behavioral pattern queries will require structured revision metadata—pairing Automerge change metadata with indexed SQLite projection tables in `UserStore` and defined snapshot/compaction boundaries so long-lived boards remain fast.

### Additional Per-User SQLite Tables in `UserStore`

Alongside the Automerge board snapshot, each `UserStore` SQLite database holds:

- **Action Cards**: Active stack (enforcing the 2–5 ideal / 10 hard cap) and recent resolution history, modeled as a card envelope (`id`, `actor`, `status`, `dedupeKey`, `expiresAt`) with an ordered `rounds[]` list where each round defines its own input shape (`single_choice`, `multi_choice`, `open_text`) and typed option effects (`mutate`, `reply`, `open_flow`).
- **Hosted Coach Notebook**: Lightweight per-user coaching notes for the **hosted** `donext-coach`, reusing the existing `UserStore` Durable Object instead of creating a second per-user DO. Intentionally kept minimal (simple plain-text entries rather than an overdesigned schema up front), stored internally (not exposed over MCP), and designed to be inspectable and deletable by the user in Settings for privacy and control. Self-hosted coaches store their own notebook locally.
- **Scheduled Jobs**: Logical per-user timers multiplexed onto the Durable Object's single alarm slot.
- **Push Subscriptions**: Per-device Web Push endpoints and delivery watermarks.
- **MCP Events Log (`mcp_events`)**: A small numbered feed of lightweight notices (`checkin.due`, `card.replied`, and later `task.due` / `task.rescheduled`) that lets Do Next tap a coach on the shoulder when something happens—backing both push (`webhook`) for serverless cloud coaches and pull/stream (`events/poll` / `events/stream`) for behind-NAT self-hosted coaches without a public IP.

### Non-CRDT Card Sync & Atomic `0..N` Mutation Execution

- **Live card updates outside Automerge**: Action Cards are server-owned workflow state in `UserStore` SQLite rather than Automerge CRDT state. The web client reads and submits card actions over REST (`/api/v1/cards…`), while `UserStore` sends a lightweight notification over the existing `/api/v1/sync` WebSocket whenever cards change so connected devices refresh immediately.
- **Deterministic atomic `0..N` mutations (no LLM on Apply)**: Coaches compile single-round or multi-round proposals into an explicit typed `mutations: Mutation[]` array _before_ user confirmation (supporting batch-local `$ref` IDs so chained writes like creating a To-Do and its first Task resolve together). When the user taps Confirm, `UserStore` re-validates all `N` mutations against the live board on a clone and commits them in **one atomic Automerge `change()`**—instant, predictable, and agency-preserving.
- **Initial mutation vocabulary**: Starts strictly with `add_todo` (plus `0` mutations for dismiss/ack), matching what the current To-Do model supports, and expands additively to `rename_todo`, terminal `set_todo_state` (`done` / `abandoned`), and Task mutations (`add_task`, `complete_task`, `reschedule_task`, `abandon_task`) as those domain features land.

## Per-User Durable Object Alarms (`reconcileAlarm()`) & Event Dispatch

Do Next **never runs a global cron** that scans across all users. All scheduled work is isolated per user using Cloudflare's Durable Object Alarm, multiplexed through a central `reconcileAlarm()` helper inside `UserStore`.

### Why `UserStore` Writes Events & Two Trigger Speeds

Standard MCP is one-way (the AI calls a tool, Do Next answers). When Do Next needs to wake a coach up—for a scheduled check-in (`checkin.due`), a user reply on a multi-round card (`card.replied`), or later a Task cue (`task.due`, `task.rescheduled`)—`UserStore` records a small numbered event (`{ eventId, name, timestamp, data, cursor }`) in `mcp_events`.

Recording the event first ensures calling an LLM never blocks `UserStore`, failed pushes can be retried, and the exact same feed supports both cloud push and behind-NAT pull/stream:

1. **Proactive check-ins (scheduled alarms & meaningful triggers)**: Background card drafting runs only on scheduled per-user rhythms and specific meaningful cues (never on every edit), driven by `reconcileAlarm()`.
2. **Interactive card replies (immediate dispatch)**: When a user submits a `reply` action or `open_text` turn on an open card, `UserStore` records `card.replied` and notifies the active coach **immediately** (push recipients reply `202 Accepted` right away and post the next round via `/mcp` in seconds; stream/poll clients pick it up directly from `mcp_events`). `reconcileAlarm()` serves only as the retry/timeout safety net if delivery fails.

### Multiplexed Job Types

- Scheduled coaching check-ins and Task reminders
- Stale Action Card expiration / superseding
- MCP Events push retry backoff and interactive reply timeouts

### Design Rules

1. **Single reconciliation point (why `scheduled_jobs` exists)**: A Cloudflare Durable Object only provides **one alarm slot** (`ctx.storage.setAlarm(timestamp)`), so setting a second alarm overwrites the first. Every state change that creates, modifies, or cancels a future duty writes to `scheduled_jobs` and calls `reconcileAlarm()`, which queries the earliest pending `next_run_at` and sets the single DO alarm to it.
2. **Deterministic jitter**: Recurring window jobs apply bounded per-user jitter (e.g., 0–120 seconds) derived from user ID and window key to prevent thundering herds at top-of-the-hour boundaries.
3. **Idempotency**: Because Durable Object alarms have at-least-once delivery semantics, every job execution records an idempotency key (e.g., `reminder:<taskId>:<scheduledAt>`) before dispatching side effects (MCP Event emission or Web Push).
4. **Self-healing reschedule**: `alarm()` executes all due jobs, updates their next-run timestamps or completion markers, and always calls `reconcileAlarm()` before returning.
5. **High soft usage limits**: Per-user coaching dispatch applies generous soft limits—letting light users naturally subsidize heavy users while still preventing runaway loops or abuse.

## Unified MCP-First AI Powering Model & Coach-Centric Design

Do Next exposes **one** AI surface—**MCP (`2026-07-28`) + MCP Events (`SEP-3415`)**—backed directly by each user's `UserStore`. `UserStore` itself stays deterministic and LLM-free; every coaching agent and external assistant interacts with boards, history, and Action Cards through the exact same MCP tools and event feed.

### Core Protocol Surface

1. **MCP (`2026-07-28`)**: Exposes read/write board tools, history queries, and Action Card drafting/round-appending tools backed by the user's `UserStore`.
2. **MCP Events (`SEP-3415`, `io.modelcontextprotocol/events`)**: One standard numbered event feed (`mcp_events`) that solves waking up coaches across every hosting topology without a custom protocol:
   - **`webhook` push** (`events/subscribe`) for serverless/cloud coaches that sleep when idle—used by **hosted `apps/coach`** (routed internally via Cloudflare Service Binding, no public URL required) and **ChatGPT**.
   - **`events/poll` / `events/stream`** for **self-hosted `donext-coach` running behind NAT with no public IP** (and local clients like Claude)—reading from the exact same cursor-indexed `mcp_events` table with zero open router ports or tunnels.
   - _Rollout:_ Implement `webhook` push first for hosted `apps/coach`, then add `events/poll` / `events/stream` on top of the same table for self-hosted coaches.
3. **Authentication Boundary**:
   - **External Remote MCP clients & self-hosted `donext-coach` — OAuth 2.1 (CIMD + DCR, already implemented):** `donext` acts as its own OAuth 2.1 authorization server, keeping **`orben-auth` isolated** strictly for human SSO. During MCP authorization, `donext` verifies the user's human session, renders a scoped consent screen, and issues scoped MCP tokens with PKCE (`S256`) and OAuth Protected Resource Metadata (`RFC 9728`).
   - **Hosted `donext-coach` — Short-Lived Scoped JWT:** Hosted `apps/coach` receives the exact same standard `SEP-3415` event notice over an internal Cloudflare Service Binding (no custom auth field stuffed into the event payload). When calling back into `/mcp`, `apps/coach` mints its own short-lived scoped bearer JWT (`sub = userId`, short TTL) using a signing key shared with `donext`. `/mcp` verifies it alongside OAuth 2.1 tokens and routes through the exact same MCP tool handlers—no user consent screen and no long-lived system grants.

### Coach-Centric Component Architecture (Monorepo)

`donext-coach` lives inside this **monorepo** (both now and long-term) and is designed **coach-first** as a standalone, runtime-agnostic core (`packages/coach`) wired to thin deployment adapters:

- **Deliberate 3-phase thinking cycle**:
  1. **Observe & Detect Signals**: Inspects world state (board, active/recent cards, history) and Coach Notebook entries. When no actionable signal warrants interrupting the user, it short-circuits with **0 LLM calls**.
  2. **Prioritize & Draft**: Uses LLM reasoning to decide which `0..2` cards to draft/supersede (or how to reply to an interactive round) and compiles concrete proposals into typed `mutations[]`.
  3. **Reflect & Update Notebook**: Updates concise plain-text notebook observations from user confirmations and dismissals so the coach adapts over time.
- **Three thin ports (`packages/coach`)**:
  - `WorkspacePort`: Reads board/history/cards and publishes Action Cards (implemented by a thin MCP adapter talking to `/mcp`).
  - `CoachStatePort`: Reads/writes the coach's own notebook and lightweight checkpoints (backed internally by `UserStore` for the hosted coach, and by local host storage such as SQLite for self-hosted deployments—not exposed over MCP).
  - `ModelPort`: Provider-agnostic LLM interface supporting fast/mini hosted models and user-chosen self-hosted models.

### Deployment Modes on the Same MCP Core

- **Hosted `donext-coach` (`apps/coach` Worker — Default)**:
  - Thin Cloudflare Worker shell in this monorepo wiring `packages/coach` to fast/mini-class models, receiving `SEP-3415` webhook events from `donext` over an internal Service Binding and authenticating to `/mcp` with self-minted short-lived JWTs.
  - Delivers a zero-setup experience out of the box (no API keys, external AI accounts, or connectors) while keeping COGS to **pennies per user per month**—avoiding any $20/mo redundant AI subscription markup.
- **Self-Hosted `donext-coach` (Optional)**:
  - Power users can run the **exact same** open-source `packages/coach` engine on an always-on host (home server, VPS, Docker, or Cloudflare Worker—scheduled background execution is the target, not sleeping laptops) with their own local notebook storage and LLM API key or local model, connected over Remote MCP + OAuth 2.1 + `SEP-3415` (`events/poll` / `events/stream` when behind NAT with no public IP, or `webhook` when reachable).
  - Powers the full native Do Next Action Cards UI at **$0 LLM cost to Do Next** (when registered as the active coach, the hosted coach is disabled for that user).
- **Direct AI Assistants**:
  - **ChatGPT, Claude, Gemini, Grok**, and any standards-compliant MCP client connect directly to the same Remote MCP + OAuth 2.1 + `SEP-3415` surface.

## Upcoming Milestones

### PWA and Web Push

- **Progressive Web App**: Add web app manifest, app icons, and a service worker caching the static app shell so Do Next installs cleanly on mobile and desktop and launches reliably offline (building on the existing IndexedDB Automerge cache).
- **Web Push (VAPID)**: Allow users to opt in per device to push notifications. Subscriptions live in `UserStore` SQLite, and delivery is driven solely by `reconcileAlarm()`.

### Read-Only `.ics` Calendar Feed

- **Private revocable URL**: Each user can enable and rotate an opaque calendar feed URL (e.g., `GET /api/v1/calendar/<token>.ics`) for Apple Calendar, Google Calendar, and Outlook.
- **Read-only VEVENT projection**: Generates standard `VEVENT` entries for open scheduled Tasks (title, start time, duration, parent To-Do context). Rotating or revoking the token immediately invalidates the previous URL.
- **Storage split**: A minimal cross-user lookup table (D1) maps the hashed opaque token to the user ID; the Worker then fetches the current calendar projection from that user's `UserStore` Durable Object.
