# Do Next Specifications

This directory is the canonical, in-repo specification for **Do Next**. These documents describe product intent, user experience principles, behavioral coaching design, and technical architecture. They are living specifications meant to guide implementation rather than immutable dogma, and supersede earlier external spec and design drafts.

## Document Index

| Document | Scope |
| --- | --- |
| [users-and-ux.md](./users-and-ux.md) | Target user groups, capped Action Cards UX, core screens, and responsive design |
| [proactiveness-and-coaching.md](./proactiveness-and-coaching.md) | Psychology-grounded coaching, friction diagnosis, anchor rituals, and the adaptive cadence state machine |
| [architecture-and-integrations.md](./architecture-and-integrations.md) | `UserStore` SQLite Durable Object, Automerge CRDT, `reconcileAlarm()`, unified MCP-first AI model (`donext-coach` hosted/self-hosted + Remote MCP + OAuth 2.1 + `SEP-3415`), and upcoming milestones |

## Positioning: Service-as-Software

Do Next is a **hybrid personal Executive Assistant and Accountability Coach** delivered as software. It moves outcome-based goals forward through small, timed actions while working quietly behind the scenes as the user minds their own business.

Three product principles govern every feature:

1. **Operational transparency and cognitive offloading**: Background coaching inspects board state, task timing, and history asynchronously so the user does not have to audit their own backlog or remember what slipped. Whatever the assistant drafts is concise, legible, and inspectable.
2. **User agency is never overridden**: Do Next proposes concrete board updates and check-ins, never silently mutating commitments, deleting goals, or acting behind the user's back. Every suggested change is confirmed, adjusted, or dismissed by the user.
3. **Calm momentum over guilt**: Software should lower friction to starting, not pile up red overdue badges or scold the user. Do Next pairs clear next actions with non-judgmental friction diagnosis and adaptive cadence.

## Core Domain Model

Do Next is built around two work items and an append-only history of changes.

### To-Dos (Outcomes)

A **To-Do** represents a meaningful outcome the user wants to reach—for example, *"Get hired to a new job"* or *"Plan dad's 70th birthday"*. A To-Do may have an optional target due date, notes, and associated Tasks.

To-Do states are **computed** from the To-Do's Tasks. Only `Done` and `Abandoned` are set directly by a person (or confirmed via an Action Card):

| State | Meaning |
| --- | --- |
| `New` | No Task has been completed yet |
| `Active` | At least one Task is done and at least one Task is open |
| `Pending` | Every Task is done, but the To-Do is not marked `Done`; needs a next Task or explicit completion |
| `Done` | Outcome reached; any remaining open Tasks close automatically |
| `Abandoned` | Hidden terminal state; full history is preserved |

### Tasks (Small Timed Actions)

A **Task** is a small, concrete, timed action that moves a single To-Do forward—for example, *"Ask Marta for a referral"*, `10:00`, `15 min`.

- **States**: `New` (open/scheduled), `Done`, or `Abandoned`.
- **Post-completion continuity**: After completing a Task, Do Next prompts the user to add the next small Task or mark the To-Do `Done`, preventing active goals from drifting silently into `Pending`.
- **Friction-aware rescheduling**: Rescheduling a Task captures a lightweight, non-judgmental friction tag (`too big`, `unclear`, `wrong time`, or `genuinely blocked`) rather than a punitive excuse, feeding into pattern recognition and coaching.

### History and Attribution

Every mutation is recorded in an append-only history capturing what changed, when, and the actor that made or proposed it:

- The **user** (directly in the UI)
- The **system** (computed state transitions, automatic task closure on To-Do completion)
- The **bundled coach** (confirmed Action Card mutations)
- A **named external AI connector** (confirmed or authorized MCP tool calls, or `donext-coach`)

History serves two purposes: letting the user inspect how a To-Do evolved (including point-in-time board views) and giving background coaching reliable behavioral signals.

## Explicit Non-Goals

To keep Do Next focused, the following are explicitly out of scope:

- **Not a chatbot**: No persistent AI chat sidebar, no open-ended conversation threads, and no blank-page prompt box.
- **Not inline ghost autocompletion**: No intrusive speculative ghost text while typing titles or notes.
- **Not a guilt-driven tracker**: No default "30-minute overdue" scolding pings, no accumulating red overdue counters, and no moralizing "genuine delay vs. procrastination" interrogation.
- **Not a team project manager**: Strictly personal and isolated per user (`UserStore` Durable Object per account).
- **Not a redundant $20/mo LLM wrapper**: AI features must work out of the box at ultra-low bundled cost, while letting power users bring their own assistant or self-hosted companion via open protocols.
