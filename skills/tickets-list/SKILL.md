---
name: tickets-list
description: >-
  List, filter, and triage open, in-progress, parked, and decision-needed
  tickets from the active project's Tickets.md, including optional Yanluo
  verification status when present. Use when the user asks what is open,
  what to work on next, or wants a ticket overview.
---

# List & Triage `Tickets.md`

Display a clean, prioritized overview of the active project's `Tickets.md` (and optional Yanluo verification state if the repository uses Yanluo).

## Helper Script

Run the bundled CLI at `../../scripts/tickets.mjs` relative to this `SKILL.md` file:

```bash
node "<plugin-root>/scripts/tickets.mjs" status --cwd "<workspace-root>" --json
```

For filtered listing (e.g., only open/parked tickets):

```bash
node "<plugin-root>/scripts/tickets.mjs" list --cwd "<workspace-root>" --status NEEDS_DECISION,PARKED,IN_PROGRESS,OPEN
```

## Presentation Order

Present the summary in high-signal decision order (keep it brief):

1. **Decisions needed (`NEEDS_DECISION`) & Parked (`PARKED`):** Highlight first because they wait on human input — include the 1-line question from `notes`.
2. **In Progress (`IN_PROGRESS`):** Active tickets and what remains.
3. **Open Queue (`OPEN`):** Sorted by priority (`P0` → `P3`), showing `ID`, title, and `verify` command.
4. **Optional Yanluo signal (only if `yanluo.detected === true` in JSON output):**
   - Report last-run pass/fail count, primary blame layer, and coverage percent if available.
   - If `yanluo.unsynced_failures > 0`, note that `/tickets-sync-yanluo` can import them into `Tickets.md`.
5. **Done count:** One-line count of completed tickets (only list details if the user asks).

If `Tickets.md` does not exist yet in the workspace, tell the user clearly and offer to initialize it from current project TODOs, chat notes, or Yanluo logs.
