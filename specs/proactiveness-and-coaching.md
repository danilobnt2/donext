# Proactiveness and Coaching

Do Next's coaching engine is grounded in behavioral psychology around task initiation, emotional regulation, and attention hygiene. Its job is to help the user build sustainable momentum—not to act as an anxious manager or a punitive alarm clock.

## Psychological Principles

### Self-Forgiveness Over Shame

Research on procrastination consistently shows that task avoidance is driven primarily by negative emotion (overwhelm, ambiguity, dread, self-criticism) rather than lack of reminders. Shame and guilt-inducing alerts deepen avoidance and cause users to abandon the app altogether.

Accordingly, Do Next enforces strict behavioral guardrails:

- **No default "30-minute overdue" scolding pings**: Missing a scheduled slot does not trigger an immediate punitive notification.
- **No accumulating red overdue pile**: Unfinished Tasks are handled calmly at the next anchor ritual or via a single consolidated Action Card, never stacked as alarming red counters.
- **No moralizing tribunal wording**: Earlier drafts asked users to classify delays as _"genuine delay vs. procrastination."_ That framing is explicitly retired. Do Next never puts the user on trial for why a Task slipped.

### Non-Judgmental Friction Diagnosis

When a Task slips or gets rescheduled repeatedly, Do Next treats the event as neutral diagnostic data across four actionable friction categories:

| Friction Category     | What It Signals                                                | Coaching Response                                                             |
| --------------------- | -------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| **Too big**           | The step feels heavy or requires more than one sitting         | Offer to split into a tiny 5–15 min starter Task                              |
| **Unclear**           | The next physical action or definition of done is fuzzy        | Offer a 1–2 turn free-response card to make the first step concrete           |
| **Wrong time**        | Energy, context, or calendar didn't match the scheduled window | Move to a better slot without guilt; note time-of-day patterns if recurring   |
| **Genuinely blocked** | Waiting on another person, dependency, or external event       | Record the blocker and pause nudges on that Task until unblocked or revisited |

### Voice and Copy Guidelines

- **Do**: _"Looks like 'Draft project brief' didn't happen yesterday—was it too big, unclear, or just the wrong time?"_
- **Don't**: _"You missed 'Draft project brief' (overdue by 30m). Was this a genuine delay or procrastination?"_
- **Do**: _"Quiet couple of days. Want to pick one small step for today, clear the deck, or pause check-ins for a bit?"_
- **Don't**: _"You have 6 overdue tasks! Get back on track now."_

## Proactive Touchpoints

Rather than interrupting the user unpredictably throughout the day, Do Next organizes proactiveness around two calm mechanisms:

### 1. Predictable Anchor Rituals

Users configure lightweight daily (or custom-cadence) anchor windows—for example, a **morning start** and an **evening wrap-up**. Background agents prepare the capped Action Cards stack ahead of these windows so the user can triage board hygiene and pick their next small steps in under two minutes.

### 2. Opt-In Start Cues

Start cues (e.g., a gentle notification 5–10 minutes before a scheduled Task) are **opt-in**, never forced by default. They exist to ease context switching into a timed action, not to scold if the user chooses to skip.

### Friction Signals (Superseding "Procrastination Review")

Background coaching monitors five board signals with configurable thresholds (defaults below) to decide which Action Cards are worth drafting—always bounded by the card cap (2–5 ideal, 10 hard max) and the user's current cadence state:

| Signal                        | Default Trigger                                                                      | Typical Action Card                                                        |
| ----------------------------- | ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| **Unresolved scheduled Task** | Scheduled window passed; surfaced at next anchor ritual (not an instant 30-min ping) | Predefined-action check-in (`Done` / `Reschedule` / `Drop`)                |
| **Repeated reschedules**      | 2+ reschedules on the same Task                                                      | Friction diagnosis card (`Too big` / `Unclear` / `Wrong time` / `Blocked`) |
| **Pending To-Do**             | 3 days in `Pending` with no open Task                                                | Continuity card (`Add next Task` / `Mark Done` / `Leave Pending`)          |
| **Stale Active To-Do**        | 7 days with no Task movement                                                         | Gentle check-in to shrink the next step, reschedule, or abandon            |
| **Approaching due date**      | 3-day window on an unstarted (`New`) To-Do                                           | Micro-planning card to pick one small starter Task or adjust the due date  |

## Adaptive Cadence State Machine

Each user's coaching cadence is tracked inside their isolated **`UserStore` SQLite Durable Object**. The system moves through **4 active adaptive cadence states** (`onboarding`, `steady`, `friction`, `quiet_reset`) and can transition into a graceful **`paused`** state so Do Next never nags an absent or overwhelmed user.

```mermaid
stateDiagram-v2
    [*] --> onboarding
    onboarding --> steady: Anchor ritual & initial flow established
    onboarding --> quiet_reset: 2-3 silent days

    steady --> friction: Elevated slippage / repeated reschedules
    steady --> quiet_reset: 2-3 silent days
    steady --> paused: User explicitly pauses check-ins

    friction --> steady: Momentum restored (tasks completed / board refreshed)
    friction --> quiet_reset: 2-3 silent days
    friction --> paused: User explicitly pauses check-ins

    quiet_reset --> steady: User responds & resumes normal flow
    quiet_reset --> friction: User responds with stalled/heavy backlog
    quiet_reset --> paused: Reset card ignored or user chooses pause

    paused --> steady: User voluntarily re-engages with board
    paused --> friction: User returns to a stalled board
```

### State Definitions

| State             | Entry Condition                                                                              | Proactiveness & Card Policy                                                                                                                                                                        |
| ----------------- | -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`onboarding`**  | New account creation                                                                         | Light guidance (2–3 cards max) to create first To-Do, schedule a small Task, and choose anchor ritual times + opt-in cue preferences                                                               |
| **`steady`**      | User has established anchor rhythm and normal interaction                                    | Predictable anchor rituals + opt-in start cues; balanced board-hygiene and occasional pattern-spotting cards (2–5 ideal)                                                                           |
| **`friction`**    | Elevated slippage (e.g., multiple unresolved Tasks, repeated reschedules, or stalled To-Dos) | Shifts away from volume toward simplification: fewer cards (2–3), focused on friction diagnosis, splitting big steps, and pruning stale items—never increasing ping frequency                      |
| **`quiet_reset`** | **2–3 consecutive silent days** with no user engagement                                      | Suppresses routine rituals and cues; drafts **one single zero-pressure reset card** offering a fresh start, a single tiny step, or a pause                                                         |
| **`paused`**      | The `quiet_reset` card goes unanswered, or the user manually pauses check-ins                | **Gracefully quiet**: zero proactive push notifications and zero new background cards. Resumes cleanly—without dumping missed alerts—the next time the user voluntarily interacts with their board |

### Cadence Invariants

1. **Silence reduces noise, never increases it**: Missing days always steps cadence _down_ (`steady`/`friction` → `quiet_reset` → `paused`), never up.
2. **Quiet hours are absolute**: No push notifications or start cues fire during user-configured quiet hours.
3. **Instant re-engagement**: Any meaningful user action on the board (completing a Task, adding a To-Do, resolving a card) updates `last_active_at` in `UserStore` and transitions out of `quiet_reset` or `paused` cleanly without backfilling expired alerts.
4. **No backlog explosion on return**: When returning from `paused`, background coaching drafts at most one calm orientation card rather than generating a card per missed item.
