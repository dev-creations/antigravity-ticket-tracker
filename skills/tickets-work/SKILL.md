---
name: tickets-work
description: >-
  Pick and execute a ticket from Tickets.md end-to-end: confirm scope and
  constraints, mark IN_PROGRESS, implement changes, run a fresh independent
  review on high-priority or large diffs, and close deterministically via
  tickets.mjs complete (verify exit 0, diff budget, forbidden paths, test
  integrity, and optional Yanluo check). Use when the user asks to work on,
  fix, or finish tickets.
---

# Work Through a Ticket in `Tickets.md`

Execute one bounded ticket cleanly with **deterministic code-enforced verification gates** and transparent status updates.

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
   - If the workspace uses Yanluo and `.yanluo/codebase-map.md` (or an injected map in `AGENTS.md`) or `.yanluo/logs/failures.md` exists, inspect the relevant section first.
   - Briefly restate the ticket's `outcome`, `constraints`, `verify` command, and `budget` so scope is unambiguous before writing code.

3. **Mark `IN_PROGRESS`:**
   ```bash
   node "<plugin-root>/scripts/tickets.mjs" update T-001 --cwd "<workspace-root>" --status IN_PROGRESS
   ```

4. **Implement within `constraints` and `budget`:**
   - Never edit forbidden paths listed in `constraints` / `forbid_paths`.
   - Never weaken tests, add `.skip`/`.only`/`@ts-ignore`/`#[ignore]`, or soften Yanluo contracts (`@case`, `@http`, `@ui.action`, `@state`, `@story`, `@cleanup`) just to get a green exit code.
   - Loop: edit → test → inspect output → fix (max 3 focused fix loops).
   - For UI changes in projects without a Yanluo browser `@story`, verify visually with the built-in `browser` subagent and record the screenshot/evidence path in `--ref`.

5. **Independent Fresh Review (recommended for `P0`/`P1` tickets or diffs > 150 lines):**
   - Delegate a **fresh read-only subagent** (e.g., `research`) that has **not** seen your implementation reasoning.
   - Give it **only**: the ticket text (`outcome`, `constraints`, `verify`, `budget`) and the current `git diff`.
   - Ask it one sharp question:
     > *"Review this diff against the ticket. Check whether constraints were respected, any tests/assertions were weakened, or edge cases were missed. Reply strictly `PASS` or `FAIL` with up to 5 `file:line` items."*
   - Fix any valid `FAIL` findings before proceeding (max 2 review rounds; if unresolved, park the ticket).

6. **Close deterministically via `complete` (never edit `DONE` by hand):**
   Run the code-enforced completion gate — it executes `verify`, checks `forbid_paths` / `constraints`, enforces the `budget` diff cap, scans for test weakening, runs `yanluo check . [--snapshot]` when applicable, and stamps `- **proof:** verified_by=tickets.mjs:complete ...`:
   ```bash
   node "<plugin-root>/scripts/tickets.mjs" complete T-001 \
     --cwd "<workspace-root>" \
     --review-verdict PASS \
     --notes "Concise summary of what changed and what a reviewer should inspect first"
   ```
   - If `complete` exits non-zero, read the failing gate (`forbidden_paths`, `diff_budget`, `test_integrity`, `verify_command`, or `yanluo_check`), fix the root cause, and rerun `complete`.
   - Only pass `--allow-test-changes` if removing obsolete tests is genuinely part of the ticket's outcome, and explain why in `--notes`.

7. **If blocked after 3 loops or needing a human decision — park honestly:**
   ```bash
   node "<plugin-root>/scripts/tickets.mjs" update T-001 \
     --cwd "<workspace-root>" \
     --status PARKED \
     --notes "Tried: ... Blocked by: ... Decision needed: ..."
   ```
   Log any newly discovered out-of-scope bugs as separate `OPEN` tickets via `tickets.mjs add` instead of expanding the current diff.
