---
name: tickets-sync-yanluo
description: >-
  Sync Yanluo verification failures (from .yanluo/logs/last-run.json and
  failures.md) and optional coverage gaps into deduplicated 4-field tickets in
  Tickets.md, ordered by Yanluo blame layer. Use in Yanluo-enabled projects
  after a verification run or when triaging failures.
---

# Sync Yanluo Failures & Gaps into `Tickets.md`

Bridge Yanluo's machine-readable verification output directly into `Tickets.md` with deduplicated `source: yanluo:...` keys and concrete `verify` commands.

## Helper Script

Use `../../scripts/tickets.mjs` relative to this `SKILL.md` file:

```bash
# Sync failures from .yanluo/logs/last-run.json (respects yanluo.config.json storage.logs_dir)
node "<plugin-root>/scripts/tickets.mjs" sync-yanluo --cwd "<workspace-root>" --json
```

### Optional Flags

- `--dry-run` — Preview what would be added, updated, or resolved without modifying `Tickets.md`.
- `--resolve-passing` — When the latest Yanluo run passed (`passed: true`) and previously tracked `yanluo:*` tickets no longer fail, mark them `DONE` with a timestamped verification note.
- `--include-gaps` — Also query `yanluo map . --json --with-status` (if `yanluo` 1.3+ is installed) and import `status.top_gaps` (high/medium coverage gaps with domain verify commands) as `P2`/`P3` tickets.

## Blame-Layer Triage Order

When working on synced Yanluo tickets, always fix upstream blame layers first (an upstream fix frequently resolves downstream browser failures):

1. `SPEC_DEFECT` (contradictory `@always` / `@param` / `@throws` or missing union variants) → `P0`
2. `SNAPSHOT_DRIFT` (contract changed vs. `yanluo.snapshot.json` — verify intent before updating snapshot) → `P0`
3. `UI_STATIC_DEFECT` (missing JSX trigger, alert slot, or effect handling) → `P1`
4. `UI_RUNTIME_DEFECT` (deterministic sandbox oracle or double-submit race) → `P1`
5. `BACKEND_DEFECT` (`@http` status, latency, or JSON field mismatch) → `P1`
6. `BROWSER_DEFECT` (real browser `@story`, hydration, console error, or layout overflow) → `P2`

## Workflow

1. Run `sync-yanluo --cwd "<workspace-root>" --json`.
2. If no `.yanluo/logs/last-run.json` exists yet and `yanluo` is installed, offer to run `yanluo check .` first to populate logs.
3. Summarize newly created, updated, and passing-candidate tickets in blame-layer order, referencing `.yanluo/logs/failures.md` and screenshot/trace paths when available.
