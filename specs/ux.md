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

### Two Card Types

#### 1. Predefined-Action Cards

Deterministic cards with crisp, 1-tap buttons that execute well-defined board mutations.

- **Example**: _"Were you able to do 'Ask Marta for a referral' in the end, or do we need to reschedule?"_
  - Buttons: `Done` / `Reschedule` / `Drop`
- **Other canonical patterns**:
  - **Pending To-Do follow-up**: _"All tasks for 'Plan dad's 70th birthday' are done. Ready to close it or add the next step?"_ → `Add next Task` / `Mark Done` / `Leave Pending`
  - **Repeated reschedule check-in**: _"'Update resume' moved twice—want to split it smaller, pick a better time, or drop it?"_ → `Split smaller` / `Reschedule` / `Drop`

#### 2. Bounded Free-Response Cards

Short micro-reflection cards that invite a brief text reply, constrained to **strictly bounded rounds (1–3 turns max)**, and always resolve by proposing a concrete board update and closing the card.

- **Example**: _"What's the last thing you feel you need to get done that was on your mind and has no clear follow-up?"_
  - **Turn 1**: User types a quick brain-dump (_"Renew passport before summer trip"_).
  - **Turn 2**: Card proposes a concrete To-Do plus a small timed first Task (_"Check passport expiration and renewal form"_, 10 min, tomorrow 09:30) with `Apply` / `Adjust` / `Dismiss`—or asks at most one concise clarifying question if needed.
  - **Turn 3 (hard limit)**: Final concrete proposal or clean close. A free-response card never stretches into an open-ended chat.

### Dual Purpose of Action Cards

Every Action Card serves at least one of two goals:

1. **Effortless board hygiene**: Keep To-Dos, Tasks, and schedules accurately reflecting reality in seconds, without manual board gardening.
2. **Behavioral pattern visibility**: Surface factual observations from history (for example, tasks scheduled late in the day frequently slipping, or longer tasks stalling more than 15-minute ones) so the user spots their own patterns and adjusts intentionally.

## Core Screens and Flows

Screens are designed mobile-first (`390 px`) and adapt cleanly to tablet and desktop viewports.

| Screen / View                     | Primary Question Answered                               | Key Behavior                                                                                                                                   |
| --------------------------------- | ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| **Home (Next Up + Action Cards)** | _"What do I do next, and what needs a quick decision?"_ | Shows the immediate timed Task(s) alongside the capped Action Cards stack (2–5 ideal, max 10)                                                  |
| **To-Dos Board**                  | _"What outcomes am I working toward?"_                  | Groups To-Dos by computed state (`New`, `Active`, `Pending`, `Done`); `Abandoned` is hidden by default with history searchable                 |
| **Tasks Board**                   | _"What concrete actions are lined up per outcome?"_     | Displays one swimlane per open To-Do with its timed Tasks                                                                                      |
| **Task Done / What Next**         | _"How does this outcome keep moving?"_                  | Immediately after completing a Task, prompts for the next small Task or marks the To-Do `Done`                                                 |
| **Reschedule**                    | _"When fits better, and why did this move?"_            | Picks a new time slot and records a short reason for history and pattern visibility                                                            |
| **To-Do Detail & History**        | _"How did this goal progress over time?"_               | Shows To-Do metadata, Task timeline, append-only revision history with actor attribution, point-in-time inspection, and surfaced pattern notes |
| **Settings & Connections**        | _"How should Do Next fit my tools and notifications?"_  | Notification and Web Push preferences, private `.ics` feed URL, and optional MCP / `donext-coach` connections                                  |
