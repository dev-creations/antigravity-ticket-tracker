# Antigravity Ticket Tracker (`ticket-tracker`)

Cross-project **Google Antigravity** plugin that turns open tasks, bugs, deferred follow-ups, and blockers into a clean, verifiable **`Tickets.md`** in every repository — with automatic lifecycle hooks and **optional [Yanluo](https://github.com/dev-creations/yanluo.io) verification integration**.

## What It Bundles

| Component | Path | Purpose |
|---|---|---|
| **Always-on Rule** | `rules/AGENTS.md` | Enforces the `Tickets.md` format (`goal`/Zielbild, `decisions`, `constraints`, `verify`, `budget`, `log`), multi-agent locking, painpoint derivation, and honest `PARKED` / `NEEDS_DECISION` handling. |
| **Skills** | `skills/tickets-add/` | `/tickets-add` — Capture rough notes or follow-ups into deduplicated tickets with clear `goal` and `decisions` (items without `verify` or open product decisions become `NEEDS_DECISION`). |
| | `skills/tickets-list/` | `/tickets-list` — Prioritized overview (`NEEDS_DECISION` → `PARKED` → `IN_PROGRESS` & active agents → `OPEN` → Painpoint Inbox → Yanluo status). |
| | `skills/tickets-work/` | `/tickets-work` — Check active agents, lock via `claim`, log 1–2 sentence milestones & painpoints via `log`, run an optional fresh reviewer on `P0`/`P1` diffs, and close deterministically via `tickets.mjs complete`. |
| | `skills/tickets-sync-yanluo/` | `/tickets-sync-yanluo` — Sync Yanluo failures (and optional coverage gaps) into deduplicated tickets sorted by blame layer. |
| **Lifecycle Hooks** | `hooks.json` | **`SessionStart`** injects `Tickets.md`, active agents/handovers, painpoint inbox, and optional Yanluo summary. **`Stop`** (max once per turn) catches unverified manual `DONE` edits, reconciles dangling agent locks, enforces `IN_PROGRESS` cleanup, persists follow-ups, and optionally runs `yanluo check . [--snapshot]`. |
| **Zero-Dep CLI** | `scripts/tickets.mjs` | Cross-platform Node.js (18+) helper used by skills, hooks, and `yanluo tickets` (`status`, `list`, `next`, `add`, `claim`, `log`, `release`, `decide`, `agents`, `inbox`, `update`, `complete`, `sync-yanluo`). |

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
> Status values: `OPEN` | `IN_PROGRESS` | `PARKED` | `NEEDS_DECISION` | `DONE`

## T-001 · Migrate billing module to strict TypeScript
- **status:** OPEN
- **priority:** P1
- **source:** manual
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

Runtime multi-agent coordination state (`.tickets/agents.json`, `.tickets/events.jsonl`, `.tickets/inbox.json`) is stored in git-ignored `.tickets/` (auto-created with `.tickets/.gitignore`) and visualized live via **`yanluo tickets .`**.

---

## Deterministic Verification Gates (`tickets.mjs complete`)

Every gate an agent can talk its way past is not a real gate. Tickets with a `verify` command are therefore closed through `tickets.mjs complete <ID>` — **not** by hand-editing `status: DONE`:

```bash
node scripts/tickets.mjs complete T-001 --cwd /path/to/repo --review-verdict PASS --notes "Summary"
```

`complete` deterministically checks five gates in code before writing `status: DONE` and a machine-generated `proof` stamp:

1. **Forbidden paths (`constraints` / `forbid_paths`):** Fails if git-modified files touch paths restricted by the ticket (e.g. `do not touch migrations/ or src/api/`).
2. **Diff budget (`budget`):** Measures `git diff --numstat HEAD` + untracked files (excluding `Tickets.md` and `.yanluo/`) against `diff <= N lines`.
3. **Test integrity:** Flags newly added `.skip`, `.only`, `xit`, `@ts-ignore`, `@ts-nocheck`, `eslint-disable`, `#[ignore]`, `@pytest.mark.skip`, `t.Skip()`, or net assertion deletions in test files (overrideable only via explicit `--allow-test-changes`).
4. **Real `verify` execution:** Runs the ticket's `verify` command in the workspace and requires exit code `0`.
5. **Optional Yanluo gate:** In Yanluo repos, also runs `yanluo check . [--snapshot]` if not already included in `verify`.

If an agent bypasses `complete` and manually edits `Tickets.md` to `DONE`, the **`Stop` hook** detects newly `DONE` tickets missing a `verified_by=tickets.mjs:` proof stamp (without flagging historical `DONE` tickets already committed in `git HEAD`) and forces verification before stopping.

---

## Optional Yanluo Integration

The Yanluo integration activates **automatically and only** in repositories that contain `yanluo.config.json`, `yanluo.snapshot.json`, `.yanluo/logs/last-run.json`, or `.yanluo/codebase-map.md`. Non-Yanluo projects see zero overhead or noise.

When Yanluo is detected:

1. **`SessionStart` Hook** reports the latest Yanluo run status, primary blame layer, unsynced failure count, and points to `.yanluo/codebase-map.md` or an injected `<!-- yanluo:map:start -->` section in `AGENTS.md`/`GEMINI.md` (or suggests `yanluo map .`).
2. **`Stop` Hook Gate** runs `yanluo check .` (plus `--snapshot` when `yanluo.snapshot.json` exists) whenever code/contract files changed and `yanluo` is installed on `PATH`. If a `SPEC_DEFECT`, `SNAPSHOT_DRIFT`, or `UI_STATIC_DEFECT` occurs, it prevents stopping until fixed or explicitly parked.
3. **`/tickets-sync-yanluo`** imports `.yanluo/logs/last-run.json` failures (and with `--include-gaps`, `status.top_gaps` from `yanluo map . --json --with-status` including domain verify commands) into `Tickets.md` with deduplicated `source: yanluo:...` keys, blame-based priority (`P0` for `SPEC_DEFECT`/`SNAPSHOT_DRIFT`, `P1` for UI/HTTP defects, `P2` for browser defects), and runnable `verify` commands (respecting custom `storage.logs_dir` and `base_url` in `yanluo.config.json`).

---

## Optional Per-Project Configuration

Create an optional `.ticket-tracker.json` in any repository root to customize behavior:

```json
{
  "file": "Tickets.md",
  "sessionStartContext": true,
  "stopReminder": true,
  "requireCompleteProof": true,
  "yanluo": {
    "enabled": "auto",
    "stopCheckGate": true,
    "snapshotGate": "auto",
    "bin": "yanluo"
  }
}
```

Environment variable overrides are also supported: `TICKET_TRACKER_FILE`, `TICKET_TRACKER_SESSION_START=off`, `TICKET_TRACKER_STOP_REMINDER=off`, `TICKET_TRACKER_REQUIRE_PROOF=off`, `TICKET_TRACKER_YANLUO=off`, `TICKET_TRACKER_YANLUO_GATE=off`, `YANLUO_BIN`.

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
