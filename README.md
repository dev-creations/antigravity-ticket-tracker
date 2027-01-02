# Antigravity Ticket Tracker (`ticket-tracker`)

Cross-project **Google Antigravity** plugin that turns open tasks, bugs, deferred follow-ups, and blockers into a clean, verifiable **`Tickets.md`** in every repository — with automatic lifecycle hooks and **optional [Yanluo](https://github.com/dev-creations/yanluo.io) verification integration**.

## What It Bundles

| Component | Path | Purpose |
|---|---|---|
| **Always-on Rule** | `rules/AGENTS.md` | Enforces the 6-status `Tickets.md` format (`goal`, `feature`, `decisions`, `constraints`, `verify`, `budget`, `log`), multi-agent locking, painpoint derivation, project knowledge & memory, and anti-slop/walkthrough proof rules. |
| **Skills (7)** | `skills/tickets-add/` | `/tickets-add` — Capture rough notes or follow-ups into deduplicated tickets with `goal`, optional `feature`, and structured `decisions` (concrete options required for `NEEDS_DECISION`). |
| | `skills/tickets-list/` | `/tickets-list` — Prioritized triage view (`NEEDS_DECISION` → `RESEARCH` → `PARKED` → `IN_PROGRESS` & active agents → `OPEN` → Painpoint Inbox → Yanluo status). |
| | `skills/tickets-research/` | `/tickets-research` — Spawn a dedicated high-reasoning Research Agent to investigate `RESEARCH` tickets empirically before promoting to `OPEN` or structured `NEEDS_DECISION`. |
| | `skills/tickets-work/` | `/tickets-work` — Check active agents, lock via `claim` (with `--session-id`), log milestones/painpoints, run a fresh reviewer on `P0`/`P1` diffs, dogfood with `--walkthrough`/`--screenshot`, and close via `complete`. |
| | `skills/tickets-sync-yanluo/` | `/tickets-sync-yanluo` — Sync Yanluo failures (and optional coverage gaps) into deduplicated tickets sorted by blame layer. |
| | `skills/tickets-statechart/` | `/tickets-statechart` — Draft operator-POV Mermaid `stateDiagram-v2` charts (<= 20 arrows) for pre-dev review and inspect post-verify counterexamples via `yanluo statechart`. |
| | `skills/tickets-audit-tests/` | `/tickets-audit-tests` — Audit test suites for structural slop against `Features.md` via `yanluo audit-tests` and log bounded cleanup tickets. |
| **Lifecycle Hooks** | `hooks.json` | **`SessionStart`** injects a compact (<= 8 lines) progressive-disclosure brief (`Tickets.md`, active agents with `session_id`, handovers, project docs/memory counts, Yanluo status). **`Stop`** (max once per turn, sibling-session isolated) catches manual unverified `DONE` edits, reconciles dangling locks, enforces `IN_PROGRESS` cleanup for the active session, persists follow-ups, and optionally runs `yanluo check . [--snapshot]`. |
| **Zero-Dep CLI** | `scripts/tickets.mjs` | Cross-platform Node.js (18+) CLI (`status`, `list`, `next`, `add`, `claim`, `log`, `release`, `decide`, `agents`, `inbox`, `update`, `complete`, `memory`, `init-knowledge`, `sync-yanluo`). |

---

## Installation

Install globally across all your projects on any Antigravity instance (App, CLI, IDE):

```bash
# Install directly from GitHub
agy plugin install https://github.com/dev-creations/antigravity-ticket-tracker

# Verify installation
agy plugin list
```

For local development or private clones:

```bash
git clone git@github.com:dev-creations/antigravity-ticket-tracker.git
cd antigravity-ticket-tracker
agy plugin validate --strict .
agy plugin install .
```

**Requirements:** Node.js 18+ on `PATH`. No `npm install` required (zero external dependencies).

---

## `Tickets.md` Format

Each project keeps its own `Tickets.md` at the repository root:

```markdown
# Tickets

> Managed by Antigravity `ticket-tracker`. Keep tickets small, verifiable, and bounded.
> Status values: `RESEARCH` | `NEEDS_DECISION` | `OPEN` | `IN_PROGRESS` | `PARKED` | `DONE`

## T-001 · Migrate billing module to strict TypeScript
- **status:** OPEN
- **priority:** P1
- **source:** manual
- **feature:** billing
- **goal:** Every file in `src/billing/` compiles cleanly with `"strict": true` and zero runtime regressions.
- **decisions:**
  - [resolved] Should legacy invoice exports remain compatible? -> Yes, preserve public exports.
- **constraints:** No `any`, no `@ts-ignore`; do not edit `migrations/`
- **forbid_paths:** migrations/
- **verify:** `npm run typecheck && npm test -- billing`
- **budget:** 60 min · diff <= 1000 lines
- **notes:** —
- **log:**
  - `2027-01-01T21:15Z` · `agent-1` · Claimed ticket and audited 12 strict-mode errors.
```

Runtime coordination state (`.tickets/agents.json`, `.tickets/events.jsonl`, `.tickets/inbox.json`, `.tickets/memory.json`, `.tickets/proofs/<T-NNN>/`) lives in git-ignored `.tickets/` (auto-created with `.tickets/.gitignore`) and is visualized live via **`yanluo factory .`** (alias **`yanluo tickets .`**).

- **Multi-agent lifecycle & session isolation:** `claim` records `--session-id` on the ticket `owner` and in `.tickets/agents.json` so parallel agents can coordinate and the `Stop` hook only flags `IN_PROGRESS` locks owned by the current session. Idle agents auto-expire after `agentIdleTtlMin` (default `15` min) while preserving `recent_handovers`, or can be removed explicitly via `tickets.mjs agents unregister <id>` or `--unregister` on `complete` / `release`.

---

## Project Knowledge & Curated Memory

- **Project Knowledge (`tickets.mjs init-knowledge [--feature <slug>]`):** Scaffolds lean `Product.md`, `Principles.md`, `Features.md`, and `features/<slug>.md`. `SessionStart` injects only compact pointers (<= 8 lines) so agents load `features/<slug>.md` strictly for their active ticket.
- **Curated Memory (`.tickets/memory.json`):** Capture durable lessons via `tickets.mjs complete <ID> --reflect "<lesson>"` or `tickets.mjs memory add --text "..." --category pattern|principle|gotcha|verification` (tagged `[New]` for human review). Curate with `tickets.mjs memory list|approve <MEM-NNN>|prune <MEM-NNN>|meditate [--apply] [--prune-stale]`.

---

## Deterministic Verification Gates (`tickets.mjs complete`)

Every gate an agent can talk its way past is not a real gate. Tickets with a `verify` command are therefore closed through `tickets.mjs complete <ID>` — **not** by hand-editing `status: DONE`:

```bash
node scripts/tickets.mjs complete T-001 --cwd /path/to/repo \
  --walkthrough "Verified billing build and invoice flow end-to-end." \
  --screenshot /path/to/proof.png --reflect "Keep invoice exports backward-compatible" \
  --review-verdict PASS --unregister --notes "Summary"
```

`complete` deterministically checks seven gates in code before writing `status: DONE` and a machine-generated `proof` stamp:

1. **Forbidden paths (`constraints` / `forbid_paths`):** Fails if git-modified files touch paths restricted by the ticket (e.g. `do not touch migrations/ or src/api/`).
2. **Diff budget (`budget`):** Measures `git diff --numstat HEAD` + untracked files (excluding `Tickets.md`, `.tickets/`, and `.yanluo/`) against `diff <= N lines`.
3. **Test integrity:** Flags newly added `.skip`, `.only`, `xit`, `@ts-ignore`, `@ts-nocheck`, `eslint-disable`, `#[ignore]`, `@pytest.mark.skip`, `t.Skip()`, or net assertion deletions in test files (overrideable only via explicit `--allow-test-changes`).
4. **Anti-slop gates:** Rejects unsolicited new markdown files outside standard root docs / `features/`, `docs/`, `skills/`, `rules/`, `.github/` (`unsolicited_markdown`, override `--allow-new-docs`) and prose comment dumps in code (`comment_slop`, override `--allow-comments`; Yanluo contracts and docstrings are exempt).
5. **Walkthrough & UI screenshot proof:** Records `--walkthrough` in the worklog/proof (enforced when `requireWalkthrough` or `--require-walkthrough` is set) and requires a valid `--screenshot` (`.png`/`.jpg`/`.webp`, persisted under `.tickets/proofs/<T-NNN>/`) whenever UI files change or `--ui` is passed (override `--skip-screenshot`).
6. **Real `verify` execution:** Runs the ticket's `verify` command in the workspace and requires exit code `0`.
7. **Optional Yanluo gate:** In Yanluo repos, also runs `yanluo check . [--snapshot]` if not already included in `verify`.

If an agent bypasses `complete` and manually edits `Tickets.md` to `DONE`, the **`Stop` hook** detects newly `DONE` tickets missing a `verified_by=tickets.mjs:` proof stamp (without flagging historical `DONE` tickets already committed in `git HEAD`) and forces verification before stopping.

---

## Optional Yanluo Integration

The Yanluo integration activates **automatically and only** in repositories that contain `yanluo.config.json`, `yanluo.snapshot.json`, `.yanluo/logs/last-run.json`, or `.yanluo/codebase-map.md`. Non-Yanluo projects see zero overhead or noise.

When Yanluo is detected:

1. **`SessionStart` Hook** reports the latest Yanluo run status, primary blame layer, unsynced failure count, and points to `.yanluo/codebase-map.md` or an injected `<!-- yanluo:map:start -->` section in `AGENTS.md`/`GEMINI.md` (or suggests `yanluo map .`).
2. **`Stop` Hook Gate** runs `yanluo check .` (plus `--snapshot` when `yanluo.snapshot.json` exists) whenever code/contract files changed and `yanluo` is installed on `PATH`. If a `SPEC_DEFECT`, `SNAPSHOT_DRIFT`, or `UI_STATIC_DEFECT` occurs, it prevents stopping until fixed or explicitly parked.
3. **`/tickets-sync-yanluo`** imports `.yanluo/logs/last-run.json` failures (and with `--include-gaps`, `status.top_gaps` from `yanluo map . --json --with-status` including domain verify commands) into `Tickets.md` with deduplicated `source: yanluo:...` keys, blame-based priority (`P0` for `SPEC_DEFECT`/`SNAPSHOT_DRIFT`, `P1` for UI/HTTP defects, `P2` for browser defects), and runnable `verify` commands (respecting custom `storage.logs_dir` and `base_url` in `yanluo.config.json`).
4. **Factory Board, Tests, Statecharts & Project Knowledge:** Pair with **`yanluo factory .`** (alias `yanluo tickets .`) for the 4-tab Factory UI (`Board`, `Features` statecharts, built-in `Tests` Verification Engine with 1-click ticket creation, and `Project` Goals/Principles/Memory with `PG-`/`PR-`/`MEM-` IDs) plus a slim live-agent sidebar and Proof Gallery; **`/tickets-statechart`** (`yanluo statechart . [--feature <slug>] [--out <path>] [--json]`) for pre-dev operator-POV Mermaid review and post-verify red counterexamples; and **`/tickets-audit-tests`** (`yanluo audit-tests . [--json]`) to catch high-severity test slop against `Features.md`.

---

## Optional Per-Project Configuration

Create an optional `.ticket-tracker.json` in any repository root to customize behavior:

```json
{
  "file": "Tickets.md",
  "runtimeDir": ".tickets",
  "agentLockTimeoutMin": 30,
  "agentIdleTtlMin": 15,
  "sessionStartContext": true,
  "stopReminder": true,
  "requireCompleteProof": true,
  "antiSlopGates": true,
  "requireUiScreenshot": true,
  "requireWalkthrough": false,
  "yanluo": {
    "enabled": "auto",
    "stopCheckGate": true,
    "snapshotGate": "auto",
    "bin": "yanluo"
  }
}
```

Environment variable overrides: `TICKET_TRACKER_FILE`, `TICKET_TRACKER_RUNTIME_DIR`, `TICKET_TRACKER_LOCK_TIMEOUT_MIN`, `TICKET_TRACKER_IDLE_TTL_MIN`, `TICKET_TRACKER_SESSION_START=off`, `TICKET_TRACKER_STOP_REMINDER=off`, `TICKET_TRACKER_REQUIRE_PROOF=off`, `TICKET_TRACKER_ANTI_SLOP=off`, `TICKET_TRACKER_REQUIRE_SCREENSHOT=off`, `TICKET_TRACKER_REQUIRE_WALKTHROUGH=on`, `TICKET_TRACKER_YANLUO=off`, `TICKET_TRACKER_YANLUO_GATE=off`, `YANLUO_BIN`.

---

## Testing & Validation

```bash
# Run automated unit tests (Node built-in test runner)
node --test test/*.test.mjs

# Validate Antigravity plugin manifest, skills, rules, and hooks
agy plugin validate --strict .
```

## License

MIT — see [LICENSE](LICENSE).
