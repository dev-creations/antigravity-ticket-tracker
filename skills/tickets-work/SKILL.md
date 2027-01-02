---
name: tickets-work
description: >-
  Pick and execute a ticket from Tickets.md end-to-end: verify goal & product
  decisions, check active agents for collisions, claim/lock the ticket, log
  concise progress & painpoints (with automatic follow-up derivation), run a
  fresh independent review on high-priority or large diffs, and close
  deterministically via tickets.mjs complete. Use when the user asks to work on,
  fix, or finish tickets.
---

# Work Through a Ticket in `Tickets.md`

Execute one bounded ticket cleanly with **agent locking, concise worklogs, automatic painpoint derivation, and deterministic code-enforced verification gates**.

## Helper Script

Use `../../scripts/tickets.mjs` relative to this `SKILL.md` file (`--cwd "<workspace-root>"`).

## Workflow

1. **Select the ticket & verify the Zielbild:**
   - If the user named a ticket ID (e.g., `T-004`), inspect it via `list --cwd "<workspace-root>" --json`.
   - Otherwise pick the highest-priority actionable `OPEN` ticket:
     ```bash
     node "<plugin-root>/scripts/tickets.mjs" next --cwd "<workspace-root>" --json
     ```
   - **Never guess product decisions:** If the ticket is `NEEDS_DECISION`, has `[open?]` decisions, or lacks a clear `goal` (Zielbild) that cannot be safely derived from existing requirements/code, pause and ask the user first. Record the user's answer via `tickets.mjs decide <ID> --answer "..."`.

2. **Check active agents & project context before editing:**
   - Check who else is working in this repo and what was recently changed:
     ```bash
     node "<plugin-root>/scripts/tickets.mjs" agents --cwd "<workspace-root>"
     ```
   - Read the repo's `AGENTS.md` / `GEMINI.md` and (in Yanluo repos) `.yanluo/codebase-map.md` / `.yanluo/logs/failures.md`.
   - Briefly restate the ticket's `goal`, `constraints`, `verify` command, and `budget`.

3. **Claim & lock the ticket (`IN_PROGRESS`):**
   ```bash
   node "<plugin-root>/scripts/tickets.mjs" claim T-001 \
     --cwd "<workspace-root>" \
     --agent "<your-agent-id>" \
     --session-id "<conversation-id>" \
     --phase implementing \
     --scope "path/to/module/,path/to/file.ts" \
     --summary "Starting implementation of T-001."
   ```
   - Passing `--session-id` (or setting `TICKET_TRACKER_SESSION_ID` / `AGY_CONVERSATION_ID`) isolates Stop-hook checks to your session and exposes your session ID in `agents` / `SessionStart` so parallel agents can coordinate directly.
   - If `claim` reports a lock conflict with another active agent, pick a different ticket instead of colliding. If it reports a path overlap, coordinate carefully around the other agent's scope.

4. **Implement within `constraints` and `budget`, logging milestones & painpoints:**
   - Never edit forbidden paths listed in `constraints` / `forbid_paths`.
   - Never weaken tests, add `.skip`/`.only`/`@ts-ignore`/`#[ignore]`, or soften Yanluo contracts (`@case`, `@http`, `@ui.action`, `@state`, `@story`, `@cleanup`).
   - **Anti-slop discipline:** Do not drop unsolicited scratch `.md` files (stick to standard root docs or `features/`, `docs/`, `skills/`, `rules/`, `.github/`) or verbose prose comment blocks in code (executable Yanluo contracts and Rust `///`/`//!` docstrings are exempt). `complete` rejects both mechanically unless explicitly overridden (`--allow-new-docs` / `--allow-comments`).
   - Log concise **1–2 sentence** updates as you reach milestones or hit friction:
     ```bash
     # Progress update
     node "<plugin-root>/scripts/tickets.mjs" log T-001 \
       --cwd "<workspace-root>" \
       --agent "<your-agent-id>" \
       --phase verifying \
       --files "src/foo.ts" \
       --summary "Replaced hardcoded defaults in foo.ts and updated unit tests."

     # With technical painpoint -> auto-creates linked OPEN ticket
     node "<plugin-root>/scripts/tickets.mjs" log T-001 \
       --cwd "<workspace-root>" \
       --agent "<your-agent-id>" \
       --summary "Finished core refactor." \
       --painpoint "Helper module mixes proxy logic with demo fixtures in one 2.5k-line file." \
       --painpoint-title "Split generic proxy from demo fixtures" \
       --painpoint-verify "npm test -- proxy"

     # With product/ambiguous painpoint (no --painpoint-verify) -> queues in .tickets/inbox.json for user approval
     # Never escalate purely technical refactors as NEEDS_DECISION; give technical painpoints a concrete --painpoint-verify.
     node "<plugin-root>/scripts/tickets.mjs" log T-001 \
       --cwd "<workspace-root>" \
       --agent "<your-agent-id>" \
       --summary "Blocked on config schema choice." \
       --painpoint "Unclear whether custom fixtures should live in yanluo.config.json or a separate file."
     ```
   - Loop: edit → test → inspect output → fix (max 3 focused fix loops).

5. **Mandatory Self-Dogfooding Walkthrough & UI Screenshot Proof:**
   - Play through the real workflow you built (CLI command, API flow, or rendered UI) and note any friction via `--painpoint`.
   - Always pass `--walkthrough "<1-2 sentence summary of real steps verified>"` to `complete`.
   - Whenever UI files change (`.tsx`, `.jsx`, `.html`, `.css`, `.vue`, `.svelte`, `*_live.ex`, `*.heex`) or `--ui` is set, capture a real screenshot (`.png`/`.jpg`/`.webp`) and pass `--screenshot <path>` — `complete` copies it into `.tickets/proofs/<T-NNN>/` so proof survives scratch cleanup.
   - **UI Copy & Chrome Slop review:** Before calling `complete`, inspect the captured screenshot for leaked internal plumbing/enums (e.g., adapter or transport names in headers), redundant subtitles/badges repeating navigation, verbose empty-state walls, or static context that belongs in a secondary tab or tooltip.
   - Trim or relocate non-actionable chrome and recapture the screenshot before closing so every visible label informs a decision or triggers an action.

6. **Independent Fresh Review (recommended for `P0`/`P1` tickets or diffs > 150 lines):**
   - Delegate a **fresh read-only subagent** (e.g., `research`) that has **not** seen your implementation reasoning.
   - Give it **only**: the ticket text (`goal`, `constraints`, `verify`, `budget`) and the current `git diff`.
   - Ask it strictly for `PASS` or `FAIL` with up to 5 `file:line` items. Fix valid `FAIL` findings (max 2 review rounds).

7. **Close deterministically via `complete` (never edit `DONE` by hand):**
   `complete` executes all verification, anti-slop, walkthrough, and UI screenshot gates, stamps `proof`, appends the walkthrough & final worklog lines, releases the agent lock, and records the handover:
   ```bash
   node "<plugin-root>/scripts/tickets.mjs" complete T-001 \
     --cwd "<workspace-root>" \
     --agent "<your-agent-id>" \
     --walkthrough "Played through the real flow end-to-end and verified output." \
     --screenshot "/path/to/proof.png" \
     --review-verdict PASS \
     --notes "Concise summary of what changed and what a reviewer should inspect first"
   ```

8. **If blocked after 3 loops or needing a human decision — release & park honestly:**
   ```bash
   node "<plugin-root>/scripts/tickets.mjs" release T-001 \
     --cwd "<workspace-root>" \
     --agent "<your-agent-id>" \
     --status PARKED \
     --summary "Tried X; blocked by Y; needs human decision on Z." \
     --notes "Tried: ... Blocked by: ... Decision needed: ..."
   ```
