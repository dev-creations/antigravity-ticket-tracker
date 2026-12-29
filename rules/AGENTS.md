# Ticket Tracker — Cross-Project Working Rules

Maintain a project-local `Tickets.md` in the active repository root (never inside temporary or `.gemini` scratch directories) whenever real project work produces follow-up tasks, bugs, deferred scope, or blockers.

## Ticket Format (`Tickets.md`)

Every ticket uses an incrementing `T-NNN` ID and four verification edges:

```markdown
## T-001 · Short imperative title
- **status:** OPEN | IN_PROGRESS | PARKED | NEEDS_DECISION | DONE
- **priority:** P0 | P1 | P2 | P3
- **source:** manual | session | yanluo:<engine>:<scenario_id>
- **outcome:** Concrete end state (not an activity)
- **constraints:** Forbidden paths, patterns, or non-goals
- **verify:** One deterministic shell command that exits 0 only when done
- **budget:** Time and diff size cap (e.g. 45 min · diff <= 500 lines)
- **notes:** Open questions, repro context, or completion proof
```

## Working Rules

1. **Capture open items automatically:** When you discover bugs, deferred refactors, edge cases, or unanswered decisions while working on a project, record them in `Tickets.md` before finishing instead of leaving them only in chat prose.
2. **Require a verify edge:** If a task has no deterministic `verify` command or depends on a product decision, set its status to `NEEDS_DECISION` and write the exact question under `notes`.
3. **Update lifecycle cleanly:** Set a ticket to `IN_PROGRESS` while actively working on it. Mark it `DONE` only after `verify` exits `0` (record the proof in `notes`). If blocked or out of budget, mark it `PARKED` with what was tried and what a human must decide — never weaken tests or assertions to force green.
4. **Keep `Tickets.md` deduplicated:** Before adding a ticket, check existing `OPEN`, `IN_PROGRESS`, `PARKED`, and `NEEDS_DECISION` entries and update an existing match instead of duplicating it.
5. **Optional Yanluo integration:** When the active workspace contains `yanluo.config.json`, `yanluo.snapshot.json`, or `.yanluo/logs/failures.md`:
   - Read `.yanluo/codebase-map.md` (if present) and `.yanluo/logs/failures.md` before changing verified flows.
   - Never weaken co-located Yanluo contracts (`@case`, `@http`, `@ui.action`, `@state`, `@story`, `@cleanup`) to pass checks; treat `SNAPSHOT_DRIFT` as a real review gate.
   - Use `/tickets-sync-yanluo` to mirror Yanluo failures into `Tickets.md` with exact blame layers and repro commands.
