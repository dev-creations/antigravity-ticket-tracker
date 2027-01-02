# Ticket Tracker — Cross-Project Working Rules

Maintain a project-local `Tickets.md` in the active repository root (never inside temporary or `.gemini` scratch directories) whenever real project work produces follow-up tasks, bugs, deferred scope, or blockers. Runtime coordination state (active agents, locks, live events, painpoint inbox, and curated memory) lives in git-ignored `.tickets/`.

## Ticket Format (`Tickets.md`)

Every ticket uses an incrementing `T-NNN` ID, a clear **goal (Zielbild)**, explicit product decisions, four verification edges, and a concise worklog:

```markdown
## T-001 · Short imperative title
- **status:** RESEARCH | NEEDS_DECISION | OPEN | IN_PROGRESS | PARKED | DONE
- **priority:** P0 | P1 | P2 | P3
- **source:** manual | session | painpoint:<T-NNN>:<slug> | yanluo:<engine>:<scenario_id>
- **owner:** agent-id (locked: 2027-01-01T21:15Z · phase: implementing · session: conv-abc123)
- **derived_from:** T-000
- **feature:** feature-slug
- **goal:** Concrete target state & product/technical intent (Zielbild)
- **decisions:**
  - [resolved] Clarified question -> Chosen product decision
  - [open?] Concrete product question (Options: Option A / Option B)
- **constraints:** Forbidden paths, patterns, or non-goals
- **forbid_paths:** migrations/, examples/
- **verify:** One deterministic shell command that exits 0 only when done
- **budget:** Time and diff size cap (e.g. 45 min · diff <= 500 lines)
- **notes:** Repro context or completion summary
- **log:**
  - `2027-01-01T21:15Z` · `agent-id` · 1-2 short sentences of progress. · **painpoint:** Friction noticed. → **derived:** `T-002`
```

## Working Rules

1. **Goal, research & product decisions belong to the right stage:** Use `RESEARCH` for unknowns that need empirical investigation (`/tickets-research` spawns a dedicated Research Agent to check `Product.md`, `Principles.md`, code, and primary sources before promoting to `OPEN` or `NEEDS_DECISION`). Every `OPEN` ticket must have a clear `goal` (Zielbild) and optional `feature` slug. Reserve `NEEDS_DECISION` strictly for genuine product/UX/scope choices phrased as a concrete question with options (`--question "..." --options "A | B"`) — never escalate purely technical refactors or vague boilerplate as `NEEDS_DECISION`.
2. **Coordinate across active agents before editing:** Check active agents and recent handovers (`scripts/tickets.mjs agents`) before starting work so parallel agents know who is modifying which paths, their `session_id` for direct messaging, and what another agent recently built.
3. **Lock while working, log concisely, derive painpoints:** Start work by locking the ticket via `scripts/tickets.mjs claim <ID> --agent <id> --session-id <conv-id> --scope "<paths>"`. Log meaningful milestones in 1–2 short sentences via `scripts/tickets.mjs log <ID> --summary "..." [--painpoint "..." --painpoint-verify "..."]`. Technical painpoints with a concrete verify command auto-create a linked `OPEN` follow-up ticket; ambiguous/product painpoints go into `.tickets/inbox.json` for user approval (promote with `--verify` for `OPEN`, or `--question` / `--options` for `NEEDS_DECISION`).
4. **Close deterministically with walkthrough, screenshot & anti-slop discipline:** Before closing, play through the real built flow yourself and pass `--walkthrough "<1-2 sentences>"` (plus `--screenshot <img-path>` for any UI change, persisted under `.tickets/proofs/<T-NNN>/`). Do not leave unsolicited scratch `.md` files, prose comment dumps in code, or UI copy slop (leaked internal plumbing/enums, redundant badges, or misplaced static text in primary UI chrome). Close tickets ONLY via `/tickets-work` / `scripts/tickets.mjs complete <ID>`, which enforces `verify`, `forbid_paths`/`constraints`, `budget`, test integrity, anti-slop gates, UI screenshot proof, and optional `yanluo check`, releases the lock, records the handover, and stamps `- **proof:** verified_by=tickets.mjs:complete ...`. For `P0`/`P1` tickets or large diffs, run a fresh reviewer subagent on `git diff` first.
5. **Release or park honestly when blocked:** Never leave a ticket locked/`IN_PROGRESS` at turn end. If blocked, incomplete, or needing input, run `scripts/tickets.mjs release <ID> --status PARKED|RESEARCH|OPEN --summary "..."` with what was tried and what a human must decide — never weaken tests or suppress assertions.
6. **Keep `Tickets.md` deduplicated:** Check existing active entries before adding new tickets.
7. **Optional Yanluo integration:** When the workspace uses Yanluo (`yanluo.config.json`, `yanluo.snapshot.json`, `.yanluo/logs/failures.md`), read `.yanluo/codebase-map.md` and `.yanluo/logs/failures.md` before changing verified flows, never weaken Yanluo contracts, treat `SNAPSHOT_DRIFT` as a real review gate, and use `/tickets-sync-yanluo` (and `yanluo tickets` for live board visualization).
8. **Project knowledge & curated memory (`reflect`/`meditate`):** Scaffold lean `Product.md`, `Principles.md`, `Features.md`, and `features/<slug>.md` via `scripts/tickets.mjs init-knowledge` (using stable `PG-NNN` / `PR-NNN` / `M-NNN` reference IDs in `Product.md`, `Principles.md`, and `.tickets/memory.json` so tickets and feature docs can cite them) and load a feature doc only for your active ticket. Capture concise durable lessons with `scripts/tickets.mjs memory add` or `complete --reflect "<lesson>"` (tagged `[New]` for human review), and deduplicate or graduate recurring entries via `scripts/tickets.mjs memory meditate`.
