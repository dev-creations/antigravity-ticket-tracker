---
name: tickets-audit-tests
description: >-
  Audit test suites for structural test slop against Features.md using yanluo
  audit-tests, triage high-signal cleanup without deleting real regression
  coverage, and log bounded tickets. Use when reviewing test quality or pruning
  brittle, mock-heavy, or assertion-free tests.
---

# Structural Test-Slop Audit

Keep test suites lean and behavior-driven so coding agents imitate high-signal tests rather than brittle mock boilerplate.

## Workflow

1. **Run the structural audit:**
   ```bash
   yanluo audit-tests . [--json]
   ```
   - Exits `1` when any **High**-severity slop exists (`0` when clean; `2` on error).
   - **High:** `assertion_free_test`, `tautological_assertion`, `mock_only_test`.
   - **Medium:** `mock_heavy_file`, `skipped_test`, `snapshot_only_test`, `duplicate_test_blocks`.
   - **Info:** `oversized_test_file`, `unmapped_test_file` (cross-checked against `Features.md` / `features/*.md`).

2. **Triage safely (anti-slop, never reckless deletion):**
   - **Never delete core behavior or regression tests.**
   - **`mock_only_test` / `tautological_assertion` / `assertion_free_test`:** Replace with minimal behavioral assertions covering real observable outcomes, or remove pure generated boilerplate only when higher-signal tests already prove the behavior.
   - **`mock_heavy_file` / `duplicate_test_blocks` / `snapshot_only_test`:** Consolidate duplicated setups into shared helpers and assert concrete outputs instead of snapshots or internal call counts.
   - **`skipped_test`:** Re-enable and fix, or delete only if the tested behavior was intentionally removed.
   - **`unmapped_test_file`:** First verify whether the feature belongs in `Features.md` / `features/<slug>.md` before modifying or removing the test.

3. **Log bounded cleanup tasks in `Tickets.md`:**
   - Capture follow-up cleanup via `../../scripts/tickets.mjs` (relative to this `SKILL.md`) with a concrete `--verify` command — **never** escalate purely technical test cleanup to `NEEDS_DECISION`:
     ```bash
     node "<plugin-root>/scripts/tickets.mjs" add \
       --cwd "<workspace-root>" \
       --title "Replace mock-only assertions in <file>" \
       --feature "<slug>" \
       --priority P2 \
       --goal "Zero high-severity slop findings in <file> while keeping full behavior coverage" \
       --verify "yanluo audit-tests . && <repo-test-cmd>" \
       --notes "Audit findings: <file:line rules>"
     ```
