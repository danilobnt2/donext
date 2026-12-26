# UX

This document defines Do Next's core agentic experience—**Action Cards**—and how screens fit together across mobile, tablet, and desktop.

## Core Agentic UX: Capped Action Cards

Do Next intentionally rejects the two most common "AI in productivity apps" patterns:

- **No chatbot sidebar**: Chat windows create blank-page friction, encourage meandering conversation instead of execution, and feel like another inbox to manage.
- **No inline ghost autocompletion**: Predictive ghost text interrupts human thought, guesses wrong on personal goals, and creates visual noise.

Instead, Do Next introduces a dedicated **Action Cards** section.

### How Action Cards Work

- **Capped stack**: Ideally **2–5 cards** at a time, with a **hard cap of 10 cards**. Action Cards must never become a second backlog. When the stack reaches its cap, newly drafted higher-priority cards supersede or expire stale lower-priority cards rather than piling up indefinitely.
- **Drafted asynchronously in the background**: Agents inspect board status, scheduled Tasks, and history while the user goes about their day. When the user opens Do Next, cards are already prepared—no waiting on a spinner to "talk to an agent."
- **Transparent and agency-preserving**: Every card clearly previews what board change it will apply before the user confirms. Dismissing or snoozing a card is always one tap.

### Round-Based Card Model

Every Action Card is composed of one or more **rounds** (`turns`), and the **input shape belongs to each round**, allowing a multi-step card to shift interaction style as it progresses (for example, an `open_text` question in Round 1 resolving to a `single_choice` confirmation in Round 2, or a `single_choice` _"Split smaller"_ tap leading to a `multi_choice` checklist in Round 2).

At the card level, cards fall into two patterns:

- **Predetermined sequences**: Fixed 1-round or fixed multi-step flows whose allowed transitions and termination are decided up front (for example, a 1-tap check-in with `Done` / `Reschedule` / `Drop` that never turns into open chat).
- **Dynamic multi-round cards**: Open-ended coaching cards where the coach decides follow-up rounds in response to the user, and which can **expand** into a focused, goal-anchored in-card thread—always terminating by compiling into a concrete `Apply` (`mutate`) proposal or closing cleanly (never becoming a persistent chatbot sidebar).

#### Input Shapes (Per Round)

- **`single_choice`**: 1–3 crisp buttons (`Done` / `Reschedule` / `Drop`, `Add To-Do` / `Not now`). One tap acts immediately.
- **`multi_choice`**: Selectable checkboxes/chips + `Confirm` (for example, choosing which stale To-Dos to drop or which proposed subtasks to add).
- **`open_text`**: Short text reply + `Send` (optionally paired with quick choices as a hybrid escape hatch).

#### Action Effects (What a User Response Does)

Every option or round submission maps to one of three deterministic effect kinds:

| Effect          | Behavior                                                                                                                                                                                                     | Examples                                                                                                                                             |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`mutate`**    | Deterministically applies `0..N` typed board mutations in one atomic update and closes the card (no LLM runs on confirmation). The UI always renders previews directly from the structured mutation payload. | `Mark Done`, `Add To-Do`, batch-archiving 3 selected items, atomic To-Do + first Task creation, or `Got it` (`0` mutations for a pure pattern note). |
| **`reply`**     | Appends the user's choice or text and dispatches it **immediately** to the coach so the next round arrives live in seconds.                                                                                  | Open-text brain-dump, _"Adjust proposal"_, or _"Split smaller"_.                                                                                     |
| **`open_flow`** | Opens a native UI flow prefilled with context (for decisions that need a human picker rather than an AI guess) and closes the card once completed.                                                           | `Reschedule` (time + reason picker), `Add next Task` (quick-add Task form for that To-Do).                                                           |

#### Examples

- **Predetermined 1-tap check-in**: _"Were you able to do 'Ask Marta for a referral' in the end, or do we need to reschedule?"_ → `Done` (`mutate`) / `Reschedule` (`open_flow`) / `Drop` (`mutate`)
- **Predetermined Pending To-Do follow-up**: _"All tasks for 'Plan dad's 70th birthday' are done. Ready to close it or add the next step?"_ → `Add next Task` (`open_flow`) / `Mark Done` (`mutate`) / `Leave Pending` (`mutate` 0)
- **Dynamic open-response card**: _"What's on your mind right now with no clear follow-up?"_ → expands if needed for 1+ follow-up rounds, then resolves to a single `Apply` (`mutate`) confirmation and closes.

> **Rollout phasing:** The initial implementation slice validates single-round predetermined `single_choice` + `mutate` cards end to end before layering on `multi_choice`, `open_text`, dynamic expandable threads, and `open_flow`.
>
> **Upcoming polish (mutation feedback):** Once a shared app-wide toast system is introduced, applying a card option that mutates off-screen board state (such as adding a To-Do while on Home) should surface a lightweight, auto-dismissing floating toast (with a quick jump-to-board or Undo action) so confirmed mutations feel clearly distinct from dismissals without shifting the card stack.

### Dual Purpose of Action Cards

Every Action Card serves at least one of two goals:

1. **Effortless board hygiene**: Keep To-Dos, Tasks, and schedules accurately reflecting reality in seconds, without manual board gardening.
2. **Behavioral pattern visibility**: Surface factual observations from history (for example, tasks scheduled late in the day frequently slipping, or longer tasks stalling more than 15-minute ones) so the user spots their own patterns and adjusts intentionally.

## Core Screens and Flows

Screens are designed mobile-first (`390 px`) and adapt cleanly to tablet and desktop viewports.

### Adaptive Navigation Shell

Do Next has a flat set of top-level destinations (**Home**, **To-Dos**, and upcoming **Tasks** and **Settings**) rather than nested projects or folders. Navigation adapts across breakpoints using the same route list:

- **Mobile (`< 640 px`, `390 px` & installed PWA):** A fixed **bottom tab bar** in the natural thumb zone (icon + label, live Action Card badge count on **Home**, and `env(safe-area-inset-bottom)` safe-area padding) paired with a minimal top header (screen title + utility action).
- **Tablet & Desktop (`>= 640 px`):** Promotes into an **inline top nav** inside the header row (`Do Next` | tabs with Home card badge | utility action). Avoiding a permanent left sidebar preserves full horizontal width for the multi-column **To-Dos** and **Tasks** boards.

The local board sync client stays mounted above the route switch so moving between **Home (`/`)** and **To-Dos (`/todos`)** is instant and never drops the WebSocket connection.

| Screen / View                            | Primary Question Answered                               | Key Behavior                                                                                                                                                             |
| ---------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Home (`/`) — Next Up + Action Cards**  | _"What do I do next, and what needs a quick decision?"_ | Shows the immediate timed Task(s) alongside the capped Action Cards stack (2–5 ideal, max 10)                                                                            |
| **To-Dos Board (`/todos`)**              | _"What outcomes am I working toward?"_                  | Groups To-Dos by computed state (`New`, `Active`, `Pending`, `Done`); `Abandoned` is hidden by default with history searchable                                           |
| **Tasks Board (`/tasks`)**               | _"What concrete actions are lined up per outcome?"_     | Displays one swimlane per open To-Do with its timed Tasks                                                                                                                |
| **Task Done / What Next**                | _"How does this outcome keep moving?"_                  | Immediately after completing a Task, prompts for the next small Task or marks the To-Do `Done`                                                                           |
| **Reschedule**                           | _"When fits better, and why did this move?"_            | Picks a new time slot and records a short reason for history and pattern visibility                                                                                      |
| **To-Do Detail & History**               | _"How did this goal progress over time?"_               | Shows To-Do metadata, Task timeline, append-only revision history with actor attribution, point-in-time inspection, and surfaced pattern notes                           |
| **Settings & Connections (`/settings`)** | _"How should Do Next fit my tools and notifications?"_  | Notification and Web Push preferences, private `.ics` feed URL, optional MCP / `donext-coach` connections, and inspect/delete controls for hosted Coach Notebook entries |
