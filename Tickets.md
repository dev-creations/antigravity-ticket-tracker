# Tickets

> Managed by Antigravity `ticket-tracker`. Keep tickets small, verifiable, and bounded.
> Status values: `OPEN` | `IN_PROGRESS` | `PARKED` | `NEEDS_DECISION` | `DONE`

## T-001 · Fix addInboxItem agent_id fallback and filename-safe painpoint title split
- **status:** DONE
- **priority:** P1
- **source:** session
- **goal:** resolveAgentIdentity accepts existing identity objects ({ id, label, color }) so inbox items preserve agent_id instead of falling back to hostname, and painpoint title extraction splits only on sentence endings rather than dots inside filenames like build-bundle.mjs.
- **constraints:** Keep all existing 11 unit tests passing; add regression assertions covering both fixes.
- **verify:** `node --test test/*.test.mjs && agy plugin validate --strict .`
- **budget:** 30 min · diff <= 150 lines
- **ref:** scripts/lib/agents.mjs · test/ticket-tracker.test.mjs
- **proof:** verified_by=tickets.mjs:complete · exit=0 · 10.5s · diff=+99/-7 · review=PASS · 2027-01-02T04:08:22.744Z
- **notes:** Fixed resolveAgentIdentity to accept existing identity objects ({ id, label, color }) and updated painpoint title extraction to split only on real sentence boundaries in agents.mjs and tickets.mjs; added regression coverage (12/12 tests passing, strict plugin validation passed).
- **log:**
  - `2027-01-02T04:06:47Z` · `agent-plugin-t001` · Claimed T-001 to fix agent_id fallback and filename-safe title extraction.
  - `2027-01-02T04:08:00Z` · `agent-plugin-t001` · Updated resolveAgentIdentity to accept id, switched painpoint title split to sentence-boundary regex in agents.mjs and tickets.mjs, and added regression tests (12/12 pass, strict plugin validation passed).
  - `2027-01-02T04:08:22Z` · `agent-plugin-t001` · Fixed resolveAgentIdentity to accept existing identity objects ({ id, label, color }) and updated painpoint title extraction to split only on real sentence boundaries in agents.mjs and tickets.mjs; added regression coverage (12/12 tests passing, strict plugin validation passed).

## T-002 · Add feature field, agent session_id tracking, and strict NEEDS_DECISION quality guards
- **status:** DONE
- **priority:** P0
- **source:** session
- **goal:** Support feature: <slug> in Tickets.md, require/persist session_id on claim/log and .tickets/agents.json so parallel agents can contact each other, and enforce concrete decision options on NEEDS_DECISION (preventing vague technical boilerplate like Clarify target state from inbox promotion).
- **constraints:** Maintain 100% backward compatibility with existing Tickets.md files; zero external Node dependencies.
- **verify:** `node --test test/*.test.mjs && agy plugin validate --strict .`
- **budget:** 45 min · diff <= 400 lines
- **ref:** scripts/lib/parser.mjs · scripts/lib/agents.mjs · scripts/tickets.mjs
- **proof:** verified_by=tickets.mjs:complete · exit=0 · 10.2s · diff=+306/-55 · review=PASS · 2027-01-02T04:20:57.459Z
- **notes:** Added feature field ordering/CLI support, session_id tracking across locks/handovers/events with sibling-isolated Stop hook, strict NEEDS_DECISION quality guards on inbox approve & add, docs updates, and regression tests (14/14 pass, strict plugin validation pass, independent P0 review PASS).
- **log:**
  - `2027-01-02T04:09:45Z` · `agent-plugin-t002` · Claimed T-002 for feature field, session_id tracking, and NEEDS_DECISION quality guards.
  - `2027-01-02T04:20:57Z` · `agent-plugin-t002` · Added feature field ordering/CLI support, session_id tracking across locks/handovers/events with sibling-isolated Stop hook, strict NEEDS_DECISION quality guards on inbox approve & add, docs updates, and regression tests (14/14 pass, strict plugin validation pass, independent P0 review PASS).

## T-003 · Add RESEARCH status column and dedicated Research Agent skill (/tickets-research)
- **status:** DONE
- **priority:** P1
- **source:** session
- **goal:** Add RESEARCH as a first-class ticket status across parser, CLI, triage sorting, and hooks, plus a new skills/tickets-research/SKILL.md instructing orchestrators to spawn a dedicated high-reasoning Research Agent checking Product.md, Principles.md, code, and primary sources before promoting to OPEN or structured NEEDS_DECISION.
- **constraints:** Keep existing status transitions valid; validate cleanly with agy plugin validate --strict .
- **verify:** `node --test test/*.test.mjs && agy plugin validate --strict .`
- **budget:** 45 min · diff <= 350 lines
- **ref:** scripts/lib/parser.mjs · scripts/tickets.mjs · skills/tickets-research/SKILL.md · rules/AGENTS.md
- **proof:** verified_by=tickets.mjs:complete · exit=0 · 13.6s · diff=+165/-31 · review=PASS · 2027-01-02T04:29:17.340Z
- **notes:** Added RESEARCH first-class status across parser, agents (researching phase), CLI (status/list/next --research/claim/release), SessionStart & Stop hooks, created anti-slop skills/tickets-research/SKILL.md, updated skills/tickets-list, skills/tickets-add, and rules/AGENTS.md, and added regression tests (15/15 pass, strict plugin validation pass, independent P1 review PASS).
- **log:**
  - `2027-01-02T04:22:21Z` · `agent-plugin-t003` · Claimed T-003 to add RESEARCH status and /tickets-research skill.
  - `2027-01-02T04:24:36Z` · `agent-plugin-t003` · Added RESEARCH status across parser/agents/CLI/SessionStart, created skills/tickets-research/SKILL.md, updated docs, and added tests (15/15 pass, strict validation pass).
  - `2027-01-02T04:29:17Z` · `agent-plugin-t003` · Added RESEARCH first-class status across parser, agents (researching phase), CLI (status/list/next --research/claim/release), SessionStart & Stop hooks, created anti-slop skills/tickets-research/SKILL.md, updated skills/tickets-list, skills/tickets-add, and rules/AGENTS.md, and added regression tests (15/15 pass, strict plugin validation pass, independent P1 review PASS).

## T-004 · Enforce mandatory walkthrough, UI screenshot proof, and anti-slop gates in complete
- **status:** DONE
- **priority:** P0
- **source:** session
- **goal:** Extend tickets.mjs complete and verify.mjs to record/verify real self-dogfooding walkthrough proofs (--walkthrough) and persisted UI screenshot evidence (--screenshot stored under .tickets/proofs/<T-NNN>/), plus mechanical anti-slop checks flagging unsolicited new markdown files and excessive new code-comment blocks.
- **constraints:** Keep non-UI CLI/library tickets smooth (screenshot required when --ui or UI files touched); allow documented overrides only with explicit flags; zero external dependencies.
- **verify:** `node --test test/*.test.mjs && agy plugin validate --strict .`
- **budget:** 60 min · diff <= 500 lines
- **ref:** scripts/lib/verify.mjs · scripts/tickets.mjs · skills/tickets-work/SKILL.md · rules/AGENTS.md
- **proof:** verified_by=tickets.mjs:complete · exit=0 · 20.4s · diff=+442/-18 · walkthrough=ok · review=PASS · 2027-01-02T04:42:10.675Z
- **notes:** Implemented -uall diff expansion, unsolicited_markdown and comment_slop anti-slop gates, walkthrough and persisted UI screenshot proof (.tickets/proofs/<T-NNN>/), updated docs, and added regression tests (17/17 pass, strict plugin validation pass, independent P0 review PASS).
- **log:**
  - `2027-01-02T04:30:14Z` · `agent-plugin-t004` · Claimed T-004 to implement walkthrough, UI screenshot proof, and anti-slop gates in complete.
  - `2027-01-02T04:35:29Z` · `agent-plugin-t004` · Implemented -uall diff expansion, unsolicited_markdown and comment_slop gates, walkthrough and persisted UI screenshot proof, docs updates, and unit tests (17/17 pass, strict plugin validation pass).
  - `2027-01-02T04:42:10Z` · `agent-plugin-t004` · Walkthrough: Verified anti-slop gates, persisted UI screenshot proof with magic-byte validation, walkthrough logging, and -uall diff tracking via node --test (17/17 pass) and agy plugin validate --strict.
  - `2027-01-02T04:42:10Z` · `agent-plugin-t004` · Implemented -uall diff expansion, unsolicited_markdown and comment_slop anti-slop gates, walkthrough and persisted UI screenshot proof (.tickets/proofs/<T-NNN>/), updated docs, and added regression tests (17/17 pass, strict plugin validation pass, independent P0 review PASS).

## T-005 · Add project knowledge scaffold, progressive disclosure, and reflect/meditate memory loop
- **status:** DONE
- **priority:** P1
- **source:** session
- **goal:** Add tickets.mjs init-knowledge (scaffolding lean Product.md, Principles.md, Features.md, and features/<slug>.md), curated project memory (.tickets/memory.json with tickets.mjs memory list|add|approve|prune|meditate and [New] badges), and progressive-disclosure SessionStart injection (compact pointers + active agents with session_id + memory counts without context bloat).
- **constraints:** Keep SessionStart output compact (<= 8 lines); never dump full feature docs into session startup context.
- **verify:** `node --test test/*.test.mjs && agy plugin validate --strict .`
- **budget:** 60 min · diff <= 550 lines
- **ref:** scripts/lib/agents.mjs · scripts/tickets.mjs · scripts/hook-session-start.mjs · test/ticket-tracker.test.mjs
- **proof:** verified_by=tickets.mjs:complete · exit=0 · 18.9s · diff=+495/-3 · walkthrough=ok · review=PASS · 2027-01-02T04:54:04.483Z
- **notes:** Added tickets.mjs init-knowledge (Product.md/Principles.md/Features.md/features/<slug>.md matching Yanluo parser), curated memory.json reflect/approve/prune/meditate CLI + complete --reflect matching Yanluo MemoryEntry schema identically, progressive-disclosure SessionStart (<= 8 lines), rules/AGENTS.md rule 8, and regression tests (20/20 pass, strict validation pass, independent review PASS).
- **log:**
  - `2027-01-02T04:43:23Z` · `agent-plugin-t005` · Claimed T-005 to add init-knowledge scaffold, curated memory.json reflect/meditate CLI, and progressive-disclosure SessionStart.
  - `2027-01-02T04:53:45Z` · `agent-plugin-t005` · Implemented init-knowledge scaffold, curated memory.json reflect/meditate loop matching Yanluo schema, progressive-disclosure SessionStart (<= 8 lines), rules/AGENTS.md update, and tests (20/20 pass, independent review PASS).
  - `2027-01-02T04:54:04Z` · `agent-plugin-t005` · Walkthrough: Verified init-knowledge, memory reflect/approve/prune/meditate, and progressive-disclosure SessionStart via live CLI dogfooding, node --test (20/20 pass), and agy plugin validate --strict.
  - `2027-01-02T04:54:04Z` · `agent-plugin-t005` · Added tickets.mjs init-knowledge (Product.md/Principles.md/Features.md/features/<slug>.md matching Yanluo parser), curated memory.json reflect/approve/prune/meditate CLI + complete --reflect matching Yanluo MemoryEntry schema identically, progressive-disclosure SessionStart (<= 8 lines), rules/AGENTS.md rule 8, and regression tests (20/20 pass, strict validation pass, independent review PASS).

## T-006 · Add /tickets-statechart and /tickets-audit-tests skills and release v0.4.0
- **status:** DONE
- **priority:** P1
- **source:** session
- **goal:** Add concise skills/tickets-statechart/SKILL.md (operator-POV Mermaid statecharts <= 20 arrows for pre-dev review and post-verify counterexamples) and skills/tickets-audit-tests/SKILL.md (anti-slop test audit against Features.md), update README.md and plugin.json to v0.4.0, and verify all tests and strict validation pass.
- **constraints:** Keep skills crisp and free of prompt bloat (inspired by @poteto shrinking pstack); pass agy plugin validate --strict .
- **verify:** `node --test test/*.test.mjs && agy plugin validate --strict .`
- **budget:** 45 min · diff <= 350 lines
- **ref:** skills/ · plugin.json · README.md
- **proof:** verified_by=tickets.mjs:complete · exit=0 · 22.4s · diff=+129/-16 · walkthrough=ok · review=PASS · 2027-01-02T05:17:20.188Z
- **notes:** Added concise skills/tickets-statechart/SKILL.md (45 lines) and skills/tickets-audit-tests/SKILL.md (43 lines), bumped plugin.json to v0.4.0, and updated README.md with all v0.4.0 capabilities (23/23 tests pass, strict plugin validation passed with 7 skills, independent P1 review PASS).
- **log:**
  - `2027-01-02T05:11:21Z` · `agent-plugin-t006` · Adding /tickets-statechart and /tickets-audit-tests skills and preparing v0.4.0 release.
  - `2027-01-02T05:17:20Z` · `agent-plugin-t006` · Walkthrough: Validated both new skills via agy plugin validate --strict . (7 skills), verified all CLI flags/config keys/rules against tickets.mjs and yanluo, and ran full 23/23 test suite.
  - `2027-01-02T05:17:20Z` · `agent-plugin-t006` · Added concise skills/tickets-statechart/SKILL.md (45 lines) and skills/tickets-audit-tests/SKILL.md (43 lines), bumped plugin.json to v0.4.0, and updated README.md with all v0.4.0 capabilities (23/23 tests pass, strict plugin validation passed with 7 skills, independent P1 review PASS).

## T-007 · Add idle agent TTL expiry and explicit agent unregister command
- **status:** DONE
- **priority:** P1
- **source:** session
- **goal:** Auto-evict idle agents from .tickets/agents.json once inactive longer than agentIdleTtlMin (default 15 min) while preserving their history in recent_handovers, and support explicit deregistration via tickets.mjs agents unregister <id> and --unregister on complete/release.
- **constraints:** Never drop active/working agents or recent_handovers; zero external dependencies.
- **verify:** `node --test test/*.test.mjs && agy plugin validate --strict .`
- **budget:** 30 min · diff <= 250 lines
- **ref:** scripts/lib/agents.mjs · scripts/lib/workspace.mjs · scripts/tickets.mjs
- **proof:** verified_by=tickets.mjs:complete · exit=0 · 23.2s · diff=+227/-21 · walkthrough=ok · review=PASS · 2027-01-02T05:10:09.650Z
- **notes:** Added agentIdleTtlMin config (default 15, 0 = immediate expiry, env override), pruneExpiredIdleAgents/evictExpiredIdleAgents auto-eviction preserving active agents and recent_handovers, unregisterAgent + tickets.mjs agents unregister <id> [--force], BOOLEAN_FLAGS parseArgs guard, --unregister on complete/release, and 3 regression test suites (23/23 pass, strict plugin validation pass, independent review PASS).
- **log:**
  - `2027-01-02T04:55:29Z` · `agent-plugin-t007` · Implementing idle agent TTL expiry and explicit unregister command.
  - `2027-01-02T05:10:09Z` · `agent-plugin-t007` · Walkthrough: Dogfooded agents on clean temp repo (no .tickets created), verified active-lock refusal without --force, release --unregister, complete --unregister, and TTL auto-eviction; 23/23 tests and strict plugin validation passed.
  - `2027-01-02T05:10:09Z` · `agent-plugin-t007` · Added agentIdleTtlMin config (default 15, 0 = immediate expiry, env override), pruneExpiredIdleAgents/evictExpiredIdleAgents auto-eviction preserving active agents and recent_handovers, unregisterAgent + tickets.mjs agents unregister <id> [--force], BOOLEAN_FLAGS parseArgs guard, --unregister on complete/release, and 3 regression test suites (23/23 pass, strict plugin validation pass, independent review PASS).

## T-008 · Add stable PG-/PR- reference IDs to init-knowledge scaffolds
- **status:** DONE
- **priority:** P1
- **source:** session
- **feature:** project-knowledge
- **goal:** Update tickets.mjs init-knowledge so newly scaffolded Product.md and Principles.md embed stable explicit reference IDs ([PG-001], [PR-001]) matching Yanluo Project tab and M-001/T-001 conventions, plus update rules/AGENTS.md and regression tests.
- **constraints:** Preserve existing files without --force; keep templates concise (~1 page) and backward-compatible.
- **verify:** node --test test/*.test.mjs && agy plugin validate --strict .
- **budget:** 30 min · diff <= 180 lines
- **ref:** scripts/tickets.mjs · rules/AGENTS.md · test/ticket-tracker.test.mjs
- **proof:** verified_by=tickets.mjs:complete · exit=0 · 22.8s · diff=+20/-9 · walkthrough=ok · 2027-01-02T10:05:13.514Z
- **notes:** Embedded stable [PG-001]..[PG-004] and [PR-001]..[PR-005] reference IDs in init-knowledge Product.md/Principles.md templates plus PG-001/PR-001 justification hint in features/<slug>.md, documented PG-NNN/PR-NNN/M-NNN IDs in rules/AGENTS.md rule 8, and extended init-knowledge regression tests (23/23 pass, strict plugin validation pass).
- **log:**
  - `2027-01-02T10:02:55Z` · `agent-plugin-t008` · Adding stable PG-/PR- reference IDs to init-knowledge Product.md and Principles.md scaffolds.
  - `2027-01-02T10:05:13Z` · `agent-plugin-t008` · Walkthrough: Ran init-knowledge --feature billing in a temp workspace, confirmed [PG-001]..[PG-004] in Product.md, [PR-001]..[PR-005] in Principles.md, PG-001/PR-001 justification citation in features/billing.md, and idempotent skip on re-run.
  - `2027-01-02T10:05:13Z` · `agent-plugin-t008` · Embedded stable [PG-001]..[PG-004] and [PR-001]..[PR-005] reference IDs in init-knowledge Product.md/Principles.md templates plus PG-001/PR-001 justification hint in features/<slug>.md, documented PG-NNN/PR-NNN/M-NNN IDs in rules/AGENTS.md rule 8, and extended init-knowledge regression tests (23/23 pass, strict plugin validation pass).

## T-009 · Add UI Copy and Chrome Anti-Slop rule to Principles scaffold, AGENTS.md, and tickets-work
- **status:** DONE
- **priority:** P1
- **source:** session
- **feature:** anti-slop
- **goal:** Codify UI Copy Anti-Slop as a default principle ([PR-006]) in tickets.mjs init-knowledge, in rules/AGENTS.md, and as a mandatory screenshot copy/chrome check in skills/tickets-work/SKILL.md so agents remove leaked internal enums/plumbing (like 'Tickets [markdown]', 'SSE'), redundant subtitles, and misplaced static metadata before closing UI tickets.
- **constraints:** Keep rules crisp and free of prompt bloat; pass node --test and agy plugin validate --strict .
- **verify:** node --test test/*.test.mjs && agy plugin validate --strict .
- **budget:** 25 min · diff <= 120 lines
- **ref:** scripts/tickets.mjs · rules/AGENTS.md · skills/tickets-work/SKILL.md · test/ticket-tracker.test.mjs
- **proof:** verified_by=tickets.mjs:complete · exit=0 · 21.3s · diff=+6/-2 · walkthrough=ok · review=PASS · 2027-01-02T10:08:36.725Z
- **notes:** Added [PR-006] Crisp UI Copy (Zero Surface Slop) to init-knowledge Principles.md template, extended rules/AGENTS.md Rule 4 anti-slop discipline with UI copy hygiene, added 2-bullet UI Copy & Chrome Slop screenshot review to skills/tickets-work/SKILL.md Step 5, and added [PR-006] assertions to init-knowledge regression test (23/23 tests pass, strict plugin validation pass, independent P1 review PASS).
- **log:**
  - `2027-01-02T10:06:45Z` · `agent-plugin-t009` · Adding UI Copy & Chrome Anti-Slop rule to init-knowledge, AGENTS.md, and tickets-work.
  - `2027-01-02T10:08:36Z` · `agent-plugin-t009` · Walkthrough: Ran init-knowledge in a clean temp dir and verified [PR-006] Crisp UI Copy renders in Principles.md alongside [PR-001]..[PR-005], plus ran 23/23 unit tests and agy plugin validate --strict.
  - `2027-01-02T10:08:36Z` · `agent-plugin-t009` · Added [PR-006] Crisp UI Copy (Zero Surface Slop) to init-knowledge Principles.md template, extended rules/AGENTS.md Rule 4 anti-slop discipline with UI copy hygiene, added 2-bullet UI Copy & Chrome Slop screenshot review to skills/tickets-work/SKILL.md Step 5, and added [PR-006] assertions to init-knowledge regression test (23/23 tests pass, strict plugin validation pass, independent P1 review PASS).
