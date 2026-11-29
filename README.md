# Do Next

Do Next is a hybrid personal **Executive Assistant and Accountability Coach** delivered as software. It moves outcome-based goals forward through small, timed actions while working quietly behind the scenes as you mind your own business—offloading cognitive overhead transparently without ever overriding your agency.

It is built around two kinds of work items:

- **To-Do**: an outcome you want to reach ("Get hired to a new job", "Plan dad's 70th birthday").
- **Task**: a small timed action that moves a To-Do forward ("Ask Marta for a referral", 10:00, 15 min).

The home screen answers one question—*what do I do next?*—alongside a capped stack of background-drafted **Action Cards**.

## How it works

**To-Do states** are computed by the server from the To-Do's Tasks. Only Done and Abandoned are set by a person (or confirmed via an Action Card).

| State | Meaning |
| --- | --- |
| New | No Task has been done yet |
| Active | At least one Task done and at least one open |
| Pending | Every Task is done, but the To-Do is not. It needs a next Task or to be marked Done |
| Done | Goal reached; open Tasks close automatically |
| Abandoned | Hidden end state; history is kept |

**Tasks** are New or Done (or Abandoned). Rescheduling captures a lightweight, non-judgmental friction tag (too big, unclear, wrong time, or genuinely blocked) rather than a punitive excuse. After completing a Task you are prompted to add the next one or mark the To-Do Done, so it never silently becomes Pending.

**History.** Every change is recorded in an append-only history capturing what changed, when, and who or what changed it (you, the system, the bundled coach, or a named AI connector). Boards support point-in-time inspection and behavioral pattern detection.

**Action Cards and adaptive coaching.** Instead of a chatbot sidebar or inline ghost autocompletion, background agents inspect board state and history to draft a dedicated, capped stack of **Action Cards** (ideally 2–5 cards, hard cap 10):

- **Predefined-action cards** with crisp, deterministic buttons (for example, *"Were you able to do X in the end, or do we need to reschedule?"* → Done / Reschedule / Drop).
- **Free-response cards** with strictly bounded turns (1–3 max) for short micro-reflections that resolve by updating the board and closing the card.

Action Cards keep your board effortlessly up to date and help you spot behavioral patterns. Coaching uses predictable anchor rituals, opt-in start cues, and self-forgiveness over shame—no default 30-minute overdue scolding pings, no red overdue pile, and no moralizing "genuine delay vs. procrastination" framing. Per-user cadence adapts across `onboarding` → `steady` → `friction` → `quiet_reset` → `paused` (after 2–3 silent days, Do Next sends one zero-pressure reset card, then goes gracefully quiet if ignored).

## Features

- To-Do board (New, Active, Pending, Done) and Tasks board (one swimlane per open To-Do)
- Capped Action Cards (2–5 ideal, 10 max) powered out of the box with zero external AI setup
- Predictable anchor rituals and opt-in start cues via Web Push *(upcoming)*
- Private read-only calendar feed (`.ics`) for Apple Calendar, Google Calendar, and Outlook *(upcoming)*
- Sign in with Google via OpenID Connect (`orben-auth`)
- Multi-device sync with offline support via Automerge CRDT and IndexedDB *(installable PWA upcoming)*
- Open power-user integrations via Remote MCP (`2026-07-28`), OAuth 2.1 (CIMD + DCR), and `SEP-3415` MCP Events (`webhook` + `events/poll`) for ChatGPT, Claude, Gemini, and Grok
- Optional free, open-source self-hosted companion (`donext-coach`) that powers the full Action Cards UI at `$0` LLM cost to Do Next

## Architecture

Everything runs on Cloudflare with strict per-user isolation.

- **Frontend**: Preact + Vite app served as static assets by the Worker, with a local Automerge CRDT board persisted in IndexedDB and synced over WebSocket *(PWA shell + Web Push upcoming)*
- **Worker**: single entry point authenticating requests (OIDC via `orben-auth`, kept isolated from MCP OAuth 2.1), routing to each user's Durable Object, hosting Remote MCP (`2026-07-28`) + OAuth 2.1 (CIMD + DCR) + `SEP-3415` Events, and serving `.ics` feeds
- **Durable Object (`UserStore`)**: one SQLite-backed Durable Object per user holding the canonical Automerge CRDT board, Action Cards, adaptive cadence state, live WebSocket sync, and per-user Durable Object Alarms (`reconcileAlarm()` multiplexing with jitter and idempotency—no global cron)
- **Unified MCP-first AI**: all AI coaching runs on the same MCP (`2026-07-28`) + `SEP-3415` surface—by default via hosted `donext-coach` on fast/mini-class models strictly for bounded Action Cards (pennies/user/month COGS, not a $20/mo second-AI markup), or via self-hosted `donext-coach` (`$0` LLM cost to Do Next) and direct Remote MCP assistants (ChatGPT, Claude, Gemini, Grok)
- **D1** *(when needed)*: minimal cross-user lookup tables (such as opaque `.ics` feed tokens and OAuth metadata), while personal data stays isolated in `UserStore`

## Specs and design

Screens are designed mobile-first (390 px), tablet, and desktop: Home (Next up and Action Cards), To-Dos board, Tasks board, Reschedule (friction-aware), Task done / what next, To-Do detail with history, and Settings and connections.

Full specifications live in [`specs/`](specs/README.md):

- [Overview and domain model](specs/README.md)
- [Users and UX](specs/users-and-ux.md)
- [Proactiveness and coaching](specs/proactiveness-and-coaching.md)
- [Architecture and integrations](specs/architecture-and-integrations.md)

## Status

Early slice. Sign in with Google (via OpenID Connect) gives each person their own board, synced live across devices with offline support. Limits: 500 characters per title, 10,000 To-Dos per board.

<p>
  <img src="https://raw.githubusercontent.com/danilobnt2/donext/screenshots/desktop.png" alt="Do Next on desktop: a header with Sign out, a New To-Do form, and a list of five To-Dos each marked New with a Delete all button" width="560">
  <img src="https://raw.githubusercontent.com/danilobnt2/donext/screenshots/mobile.png" alt="The same screen on a phone" width="218">
</p>

Screenshots are retaken from `master` on every push by the Screenshots workflow and stored on the [`screenshots`](https://github.com/danilobnt2/donext/tree/screenshots) branch.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for local development and the release flow.
