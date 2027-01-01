---
name: tickets-add
description: >-
  Capture open items, bugs, follow-up tasks, or rough notes into the active
  project's Tickets.md in a structured format with goal (Zielbild), decisions,
  and 4 verification edges. Use when the user wants to log tasks, turn notes
  into tickets, or persist unfinished work.
---

# Capture Tickets into `Tickets.md`

Turn user notes, discovered bugs, or deferred follow-ups into clean, bounded tickets in the active project's `Tickets.md`.

## Helper Script

Use the bundled zero-dependency Node.js CLI located at `../../scripts/tickets.mjs` relative to this `SKILL.md` file (always pass `--cwd "<workspace-root>"`).

## Workflow

1. **Check existing tickets first** to avoid duplicates:
   ```bash
   node "<plugin-root>/scripts/tickets.mjs" list --cwd "<workspace-root>" --status OPEN,IN_PROGRESS,PARKED,NEEDS_DECISION
   ```
2. **Shape each item with a clear Zielbild (`goal`) and 4 verification edges:**
   - `goal`: Concrete observable end state and product/technical intent (not "work on X").
   - `decisions`: Record any open product decisions with `--decisions "[open?] Question..."` (all product decisions belong to the user unless clearly derivable from existing requirements/code).
   - `constraints` & `forbid_paths`: Paths or patterns that must not change (e.g., `migrations/`, `examples/`, secrets, existing tests).
   - `verify`: One deterministic shell command that exits `0` only when done. Check `package.json`, `Cargo.toml`, `Makefile`, or `yanluo.config.json` to pick a real command that exists in this repository.
   - `budget`: Realistic cap (default `45 min · diff <= 500 lines`).
3. **Handle vague or human-gated items honestly:**
   - If an item has **no deterministic `verify` command** or has an **open product decision**, do **not** invent a fake check or guess the product choice. Add it with `--decisions "[open?] ..."` (which automatically sets `NEEDS_DECISION`) and ask the user.
4. **Persist via the helper CLI** (one command per new ticket, or `update` if refining an existing ticket):
   ```bash
   node "<plugin-root>/scripts/tickets.mjs" add \
     --cwd "<workspace-root>" \
     --title "Short imperative title" \
     --priority P1 \
     --source session \
     --goal "Concrete target state (Zielbild)" \
     --constraints "Do not touch migrations/ or weaken tests" \
     --forbid_paths "migrations/" \
     --verify "npm run typecheck && npm test -- billing" \
     --budget "45 min · diff <= 500 lines" \
     --notes "Context or repro details"
   ```
5. **Report back concisely:** Show added/updated ticket IDs (`T-NNN`), highlight any `NEEDS_DECISION` items that need the user's input, and link `Tickets.md`.
