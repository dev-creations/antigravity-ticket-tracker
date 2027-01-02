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
   node "<plugin-root>/scripts/tickets.mjs" list --cwd "<workspace-root>" --status RESEARCH,NEEDS_DECISION,OPEN,IN_PROGRESS,PARKED
   ```
2. **Shape each item with a clear Zielbild (`goal`) and 4 verification edges:**
   - `feature`: Optional `--feature <slug>` tying the ticket to a feature area.
   - `goal`: Concrete observable end state and product/technical intent (not "work on X").
   - `decisions`: Record genuine product/scope decisions with `--question "..." --options "Option A | Option B"` or `--decisions "[open?] Question (Options: A / B)"`.
   - `constraints` & `forbid_paths`: Paths or patterns that must not change (e.g., `migrations/`, `examples/`, secrets, existing tests).
   - `verify`: One deterministic shell command that exits `0` only when done. Check `package.json`, `Cargo.toml`, `Makefile`, or `yanluo.config.json` to pick a real command that exists in this repository.
   - `budget`: Realistic cap (default `45 min · diff <= 500 lines`).
3. **Keep `NEEDS_DECISION` high-signal:**
   - Reserve `NEEDS_DECISION` for real product/UX/policy choices with a concrete question and options — **never** escalate purely technical refactors or vague boilerplate (inspect the repo and provide a concrete `--verify` command instead).
4. **Persist via the helper CLI** (one command per new ticket, or `update` if refining an existing ticket):
   ```bash
   node "<plugin-root>/scripts/tickets.mjs" add \
     --cwd "<workspace-root>" \
     --title "Short imperative title" \
     --feature "billing-tax" \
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
