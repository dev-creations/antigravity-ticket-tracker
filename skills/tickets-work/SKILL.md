---
name: tickets-work
description: >-
  Pick and execute a ticket from Tickets.md end-to-end: confirm scope and
  constraints, mark IN_PROGRESS, implement changes, run the deterministic
  verify command (plus optional Yanluo check), and update Tickets.md to DONE
  or PARKED. Use when the user asks to work on, fix, or finish tickets.
---

# Work Through a Ticket in `Tickets.md`

Execute one bounded ticket cleanly with hard verification gates and transparent status updates.

## Helper Script

Use `../../scripts/tickets.mjs` relative to this `SKILL.md` file (`--cwd "<workspace-root>"`).

## Workflow

1. **Select the ticket:**
   - If the user named a ticket ID (e.g., `T-004`), inspect it via `list --cwd "<workspace-root>" --json`.
   - Otherwise pick the highest-priority actionable `OPEN` ticket:
     ```bash
     node "<plugin-root>/scripts/tickets.mjs" next --cwd "<workspace-root>" --json
     ```
   - Refuse to start a `NEEDS_DECISION` ticket blindly; ask the user to resolve the question in `notes` first.

2. **Check project context before editing:**
   - Read the repo's `AGENTS.md` / `GEMINI.md` if present.
   - If the workspace uses Yanluo and `.yanluo/codebase-map.md` or `.yanluo/logs/failures.md` exists, inspect the relevant section first.
   - Briefly state the ticket's `outcome`, `constraints`, and `verify` command so scope is unambiguous.

3. **Mark `IN_PROGRESS`:**
   ```bash
   node "<plugin-root>/scripts/tickets.mjs" update T-001 --cwd "<workspace-root>" --status IN_PROGRESS
   ```

4. **Implement within `constraints` and `budget`:**
   - Never edit forbidden paths listed in `constraints`.
   - Never weaken tests, assertions, or Yanluo contracts (`@case`, `@http`, `@ui.action`, `@state`, `@story`, `@cleanup`) just to get a green exit code.
   - Loop: edit → run exact `verify` command → inspect output → fix (max 3 focused fix loops).

5. **Run verification gates:**
   - Run the ticket's exact `verify` command and confirm exit code `0`.
   - Check diff size (`git diff --stat`) against the ticket's `budget`.
   - **Optional Yanluo gate:** If `yanluo.config.json` or `yanluo.snapshot.json` exists and `yanluo` is installed, run `yanluo check .` (with `--snapshot` when `yanluo.snapshot.json` is present) and fix any `SPEC_DEFECT`, `SNAPSHOT_DRIFT`, or `UI_STATIC_DEFECT` before marking done.

6. **Finalize status in `Tickets.md`:**
   - **If green:** Mark `DONE` and record concrete proof (command exit 0, diff stat, screenshot/log path if applicable):
     ```bash
     node "<plugin-root>/scripts/tickets.mjs" update T-001 --cwd "<workspace-root>" --status DONE --notes "Verified: <verify cmd> (exit 0); diff: +X/-Y"
     ```
   - **If blocked after 3 loops or needing a human decision:** Mark `PARKED` with what was tried, why it failed, and the exact decision needed:
     ```bash
     node "<plugin-root>/scripts/tickets.mjs" update T-001 --cwd "<workspace-root>" --status PARKED --notes "Tried: ... Blocked by: ... Decision needed: ..."
     ```
   - Log any newly discovered out-of-scope bugs as separate `OPEN` tickets via `tickets.mjs add` instead of expanding the current diff.
