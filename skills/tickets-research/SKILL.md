---
name: tickets-research
description: >-
  Investigate RESEARCH tickets empirically with a dedicated high-reasoning
  Research Agent that checks Product.md, Principles.md, Features.md, codebase
  files, and primary sources before promoting to OPEN or structured
  NEEDS_DECISION. Use when triaging or researching RESEARCH tickets in
  Tickets.md.
---

# Empirical Research for `RESEARCH` Tickets

Resolve unknown scope, API constraints, or architectural questions empirically before any code is written. Never guess; inspect project memory, code, and primary sources, then promote each ticket to `OPEN` or a crisp `NEEDS_DECISION`.

## Helper Script

Use `../../scripts/tickets.mjs` relative to this `SKILL.md` (`--cwd "<workspace-root>"`).

## Workflow

1. **Pick & claim a `RESEARCH` ticket:**
   ```bash
   node "<plugin-root>/scripts/tickets.mjs" next --research --cwd "<workspace-root>" --json
   node "<plugin-root>/scripts/tickets.mjs" claim T-001 \
     --cwd "<workspace-root>" \
     --agent "<your-agent-id>" \
     --session-id "<conversation-id>" \
     --phase researching \
     --summary "Starting empirical research for T-001."
   ```

2. **Spawn a dedicated high-reasoning Research Agent:**
   - Invoke the `research` subagent with `Model: "pro"` so investigation stays read-only and keeps the main thread clean.
   - Instruct the Research Agent to verify empirically (never from memory):
     1. Read project docs if present: `Product.md`, `Principles.md`, `Features.md`, `features/<slug>.md`, `AGENTS.md`, `.yanluo/codebase-map.md`.
     2. Inspect relevant source files, schemas, configs, and existing tests.
     3. Check external library/API/protocol behavior against primary sources when applicable.
   - Require a concise findings report citing exact `file:line` paths, violated/applicable principles, and a concrete recommendation.

3. **Promote deterministically via `release` (choose strictly one outcome):**
   - **Purely technical or derivable from `Principles.md` / codebase → `OPEN`:**
     Do not create human bottlenecks for engineering decisions already settled by project principles or code. Supply a concrete `goal`, `feature`, `verify`, and `budget`:
     ```bash
     node "<plugin-root>/scripts/tickets.mjs" release T-001 \
       --cwd "<workspace-root>" \
       --agent "<your-agent-id>" \
       --status OPEN \
       --feature "<slug>" \
       --goal "Concrete observable end state (Zielbild)" \
       --verify "npm test -- target" \
       --budget "45 min · diff <= 400 lines" \
       --summary "Empirical research complete; promoted to OPEN." \
       --notes "Evidence: <file:line and principle citations>"
     ```
   - **Genuine product, UX, or architecture trade-off → `NEEDS_DECISION`:**
     Surface explicit options (`A | B`), state your recommendation backed by evidence in `--notes`, and include an optional operator-POV Mermaid `stateDiagram-v2` (≤ 20 arrows) in your report when state flows clarify the trade-off:
     ```bash
     node "<plugin-root>/scripts/tickets.mjs" release T-001 \
       --cwd "<workspace-root>" \
       --agent "<your-agent-id>" \
       --status NEEDS_DECISION \
       --question "Which behavior should govern X?" \
       --options "Option A (concise trade-off) | Option B (concise trade-off)" \
       --summary "Research surfaced a product trade-off; ready for human decision." \
       --notes "Recommendation: Option A — <empirical rationale>."
     ```
   - **Incomplete / blocked research:** Release back to `--status RESEARCH` with partial findings logged so no lock remains dangling.
