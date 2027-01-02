---
name: tickets-list
description: >-
  List, filter, and triage research, decision-needed, parked, in-progress, and
  open tickets from the active project's Tickets.md, including active
  multi-agent locks, pending painpoint inbox proposals, and optional Yanluo
  verification status when present. Use when the user asks what is open, what
  to work on next, or wants a ticket overview.
---

# List & Triage `Tickets.md`

Display a clean, prioritized overview of the active project's `Tickets.md`, active agents (`.tickets/agents.json`), painpoint inbox (`.tickets/inbox.json`), and optional Yanluo verification state.

## Helper Script

Run the bundled CLI at `../../scripts/tickets.mjs` relative to this `SKILL.md` file:

```bash
node "<plugin-root>/scripts/tickets.mjs" status --cwd "<workspace-root>" --json
```

For filtered listing or active agent details:

```bash
node "<plugin-root>/scripts/tickets.mjs" list --cwd "<workspace-root>" --status NEEDS_DECISION,RESEARCH,PARKED,IN_PROGRESS,OPEN
node "<plugin-root>/scripts/tickets.mjs" agents --cwd "<workspace-root>" --json
node "<plugin-root>/scripts/tickets.mjs" inbox list --cwd "<workspace-root>" --json
```

## Presentation Order

Present the summary in high-signal decision order (keep it brief):

1. **Decisions needed (`NEEDS_DECISION`), Research (`RESEARCH`), & Parked (`PARKED`):** Highlight `NEEDS_DECISION` and `PARKED` items awaiting human decisions (`[open?]` / `notes`), plus `RESEARCH` tickets queued for empirical investigation (`/tickets-research` or `tickets.mjs next --research`).
2. **Active Agents & In Progress (`IN_PROGRESS`):** Show who owns each locked ticket (`owner`), current phase, claimed paths, any overlap warnings, and latest worklog line.
3. **Open Queue (`OPEN`):** Sorted by priority (`P0` → `P3`), showing `ID`, title, `goal`, and `verify` command.
4. **Painpoint Inbox (if `inbox.pendingCount > 0`):** List pending painpoints awaiting promotion (`tickets.mjs inbox approve PP-NNN`) or dismissal.
5. **Optional Yanluo signal (only if `yanluo.detected === true` in JSON output):**
   - Report last-run pass/fail count, primary blame layer, and coverage percent if available.
   - If `yanluo.unsyncedFailures > 0`, note that `/tickets-sync-yanluo` can import them into `Tickets.md`.
   - Mention `yanluo tickets .` if the user wants the live visual Kanban & agent board.
6. **Done count:** One-line count of completed tickets (only list details if the user asks).

If `Tickets.md` does not exist yet in the workspace, tell the user clearly and offer to initialize it from current project TODOs, chat notes, or Yanluo logs.
