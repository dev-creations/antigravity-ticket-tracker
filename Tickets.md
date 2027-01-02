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
- **status:** OPEN
- **priority:** P0
- **source:** session
- **goal:** Support feature: <slug> in Tickets.md, require/persist session_id on claim/log and .tickets/agents.json so parallel agents can contact each other, and enforce concrete decision options on NEEDS_DECISION (preventing vague technical boilerplate like Clarify target state from inbox promotion).
- **constraints:** Maintain 100% backward compatibility with existing Tickets.md files; zero external Node dependencies.
- **verify:** `node --test test/*.test.mjs && agy plugin validate --strict .`
- **budget:** 45 min · diff <= 400 lines
- **ref:** scripts/lib/parser.mjs · scripts/lib/agents.mjs · scripts/tickets.mjs
- **notes:** Fixes root cause of weak T-002 ticket generation and adds inter-agent session contact IDs.

## T-003 · Add RESEARCH status column and dedicated Research Agent skill (/tickets-research)
- **status:** OPEN
- **priority:** P1
- **source:** session
- **goal:** Add RESEARCH as a first-class ticket status across parser, CLI, triage sorting, and hooks, plus a new skills/tickets-research/SKILL.md instructing orchestrators to spawn a dedicated high-reasoning Research Agent checking Product.md, Principles.md, code, and primary sources before promoting to OPEN or structured NEEDS_DECISION.
- **constraints:** Keep existing status transitions valid; validate cleanly with agy plugin validate --strict .
- **verify:** `node --test test/*.test.mjs && agy plugin validate --strict .`
- **budget:** 45 min · diff <= 350 lines
- **ref:** scripts/lib/parser.mjs · scripts/tickets.mjs · skills/tickets-research/SKILL.md · rules/AGENTS.md
- **notes:** Implements the Research column workflow inspired by @poteto Empirical Research.

## T-004 · Enforce mandatory walkthrough, UI screenshot proof, and anti-slop gates in complete
- **status:** OPEN
- **priority:** P0
- **source:** session
- **goal:** Extend tickets.mjs complete and verify.mjs to record/verify real self-dogfooding walkthrough proofs (--walkthrough) and persisted UI screenshot evidence (--screenshot stored under .tickets/proofs/<T-NNN>/), plus mechanical anti-slop checks flagging unsolicited new markdown files and excessive new code-comment blocks.
- **constraints:** Keep non-UI CLI/library tickets smooth (screenshot required when --ui or UI files touched); allow documented overrides only with explicit flags; zero external dependencies.
- **verify:** `node --test test/*.test.mjs && agy plugin validate --strict .`
- **budget:** 60 min · diff <= 500 lines
- **ref:** scripts/lib/verify.mjs · scripts/tickets.mjs · skills/tickets-work/SKILL.md · rules/AGENTS.md
- **notes:** Encodes mandatory agent self-playthrough + UI screenshot proof + no-comment/no-unsolicited-markdown discipline.

## T-005 · Add project knowledge scaffold, progressive disclosure, and reflect/meditate memory loop
- **status:** OPEN
- **priority:** P1
- **source:** session
- **goal:** Add tickets.mjs init-knowledge (scaffolding lean Product.md, Principles.md, Features.md, and features/<slug>.md), curated project memory (.tickets/memory.json with tickets.mjs memory list|add|approve|prune|meditate and [New] badges), and progressive-disclosure SessionStart injection (compact pointers + active agents with session_id + memory counts without context bloat).
- **constraints:** Keep SessionStart output compact (<= 8 lines); never dump full feature docs into session startup context.
- **verify:** `node --test test/*.test.mjs && agy plugin validate --strict .`
- **budget:** 60 min · diff <= 550 lines
- **ref:** scripts/lib/agents.mjs · scripts/tickets.mjs · scripts/hook-session-start.mjs · test/ticket-tracker.test.mjs
- **notes:** Pairs directly with Yanluo Factory UI Memory sidebar (inspired by Noodle reflect/meditate + @libhhv UI).

## T-006 · Add /tickets-statechart and /tickets-audit-tests skills and release v0.4.0
- **status:** OPEN
- **priority:** P1
- **source:** session
- **goal:** Add concise skills/tickets-statechart/SKILL.md (operator-POV Mermaid statecharts <= 20 arrows for pre-dev review and post-verify counterexamples) and skills/tickets-audit-tests/SKILL.md (anti-slop test audit against Features.md), update README.md and plugin.json to v0.4.0, and verify all tests and strict validation pass.
- **constraints:** Keep skills crisp and free of prompt bloat (inspired by @poteto shrinking pstack); pass agy plugin validate --strict .
- **verify:** `node --test test/*.test.mjs && agy plugin validate --strict .`
- **budget:** 45 min · diff <= 350 lines
- **ref:** skills/ · plugin.json · README.md
- **notes:** Completes the Software Factory skill suite in ticket-tracker.
