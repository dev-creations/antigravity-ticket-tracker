---
name: tickets-statechart
description: >-
  Draft compact operator-POV Mermaid stateDiagram-v2 charts for pre-development
  human review and inspect post-verification invariant counterexamples via
  yanluo statechart. Use before coding complex features (RESEARCH or
  NEEDS_DECISION tickets) or after yanluo check / yanluo verify.
---

# Operator-POV Statechart Review & Counterexamples

Align on user/operator states visually before implementation, and inspect shortest invariant-violation paths immediately after Yanluo verification.

## When to Use

- **Pre-dev (`RESEARCH` / `NEEDS_DECISION`):** Confirm observable states, transitions, and edge cases with the user before writing code.
- **Post-verify (after `yanluo check` / `yanluo verify`):** Inspect red counterexample nodes and turn unresolved violations into bounded `Tickets.md` entries.

## Workflow

1. **Pre-dev drafting (human review before code):**
   - Draft a compact `stateDiagram-v2` in `features/<slug>.md` (scaffold with `tickets.mjs init-knowledge --feature <slug>`) or attach it to a `NEEDS_DECISION` ticket report.
   - Keep it operator-readable: **<= 20 transitions**, plain domain labels, **zero internal variable dumps**, and merge equivalent states.
   - Review and approve states/edge cases in `yanluo factory .` (alias `yanluo tickets .`) under **Features & Statecharts**.

2. **Post-verify counterexample inspection:**
   ```bash
   yanluo statechart . [--feature <slug>] [--overlay <path>] [--out <path>] [--json]
   ```
   - Inspect red `class <id> broken` nodes, numbered `[1]`/`[2]` edge markers, and the numbered **Counterexamples** footnotes (`code`, `rule`, `message`, `path`).
   - Compare violated paths against `features/<slug>.md` to confirm whether implementation code or the contract drifted.

3. **Capture unresolved violations in `Tickets.md`:**
   - Log each distinct unresolved defect via `../../scripts/tickets.mjs` (relative to this `SKILL.md`):
     ```bash
     node "<plugin-root>/scripts/tickets.mjs" add \
       --cwd "<workspace-root>" \
       --title "Fix <rule> violation in <feature>" \
       --feature "<slug>" \
       --priority P1 \
       --goal "Invariant <rule> holds across all transitions with a clean statechart" \
       --verify "yanluo check ." \
       --notes "Counterexample: <path and message>"
     ```
   - Never weaken `@state`, `@always`, or `@ui.action` contracts to clear a red node.
