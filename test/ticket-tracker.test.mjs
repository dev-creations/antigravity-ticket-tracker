import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

import {
  countByStatus,
  formatOwnerField,
  nextTicketId,
  parseOwnerField,
  parseTicketsMarkdown,
  serializeTicketsMarkdown,
  sortTicketsForTriage,
} from "../scripts/lib/parser.mjs";

import {
  extractForbiddenPaths,
  matchForbiddenPaths,
  parseDiffBudget,
} from "../scripts/lib/verify.mjs";

import {
  addInboxItem,
  pruneExpiredIdleAgents,
  resolveAgentIdentity,
} from "../scripts/lib/agents.mjs";
import { loadConfig } from "../scripts/lib/workspace.mjs";

const PLUGIN_ROOT = path.resolve(import.meta.dirname, "..");
const CLI = path.join(PLUGIN_ROOT, "scripts", "tickets.mjs");
const HOOK_START = path.join(PLUGIN_ROOT, "scripts", "hook-session-start.mjs");
const HOOK_STOP = path.join(PLUGIN_ROOT, "scripts", "hook-stop.mjs");

function mkTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `tt-${prefix}-`));
}

function runCli(args, env = {}) {
  return execFileSync(process.execPath, [CLI, ...args], {
    cwd: PLUGIN_ROOT,
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
}

function runCliExpectFail(args, env = {}) {
  try {
    execFileSync(process.execPath, [CLI, ...args], {
      cwd: PLUGIN_ROOT,
      encoding: "utf8",
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    assert.fail(`Expected CLI to fail for args: ${args.join(" ")}`);
  } catch (err) {
    assert.notEqual(err.status, 0);
    return {
      status: err.status,
      stdout: String(err.stdout || ""),
      stderr: String(err.stderr || ""),
    };
  }
}

function runHook(hookScript, stdinObj, env = {}) {
  const out = execFileSync(process.execPath, [hookScript], {
    cwd: PLUGIN_ROOT,
    input: JSON.stringify(stdinObj),
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
  return JSON.parse(out.trim());
}

function initGitRepo(dir) {
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Test User"], { cwd: dir });
  fs.writeFileSync(path.join(dir, "index.js"), "export const x = 1;\n");
  execFileSync("git", ["add", "."], { cwd: dir });
  execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir });
}

function createMockYanluoBin(dir, mode = "fail") {
  if (process.platform === "win32") {
    const binPath = path.join(dir, `mock-yanluo-${mode}.cmd`);
    const body =
      mode === "pass"
        ? `@echo off\r\nif "%1"=="--version" (echo yanluo 0.5.0 & exit /b 0)\r\necho {"passed":true}\r\nexit /b 0\r\n`
        : `@echo off\r\nif "%1"=="--version" (echo yanluo 0.5.0 & exit /b 0)\r\necho {"diagnostics":[{"severity":"Error","code":"YANLUO008","blame":"SPEC_DEFECT","message":"Contradictory @always invariant","location":{"file":"src/auth.ts","line":12}}]}\r\nexit /b 1\r\n`;
    fs.writeFileSync(binPath, body, "utf8");
    return binPath;
  }
  const binPath = path.join(dir, `mock-yanluo-${mode}.sh`);
  const body =
    mode === "pass"
      ? `#!/usr/bin/env sh\nif [ "$1" = "--version" ]; then echo "yanluo 0.5.0"; exit 0; fi\necho '{"passed":true}'\nexit 0\n`
      : `#!/usr/bin/env sh\nif [ "$1" = "--version" ]; then echo "yanluo 0.5.0"; exit 0; fi\necho '{"diagnostics":[{"severity":"Error","code":"YANLUO008","blame":"SPEC_DEFECT","message":"Contradictory @always invariant","location":{"file":"src/auth.ts","line":12}}]}'\nexit 1\n`;
  fs.writeFileSync(binPath, body, { mode: 0o755 });
  return binPath;
}

test("parser round-trips Tickets.md and preserves custom preamble & extra lines", () => {
  const sample = `# Project Tickets

Custom note line.

## T-002 - Fix race condition
- **status:** PARKED
- **priority:** P1
- **source:** manual
- **outcome:** Double-click submits once
- **constraints:** Do not touch API
- **verify:** \`npm test -- form\`
- **budget:** 30 min · diff <= 200 lines
- **notes:** Waiting on UX decision
  Extra indented detail

## T-001 · Initial setup
- status: done
- priority: P2
- verify: \`npm test\`
`;

  const doc = parseTicketsMarkdown(sample);
  assert.equal(doc.tickets.length, 2);
  assert.equal(nextTicketId(doc.tickets), "T-003");
  assert.deepEqual(countByStatus(doc.tickets), {
    total: 2,
    RESEARCH: 0,
    OPEN: 0,
    IN_PROGRESS: 0,
    PARKED: 1,
    NEEDS_DECISION: 0,
    DONE: 1,
  });

  const sorted = sortTicketsForTriage(doc.tickets);
  assert.equal(sorted[0].id, "T-002");
  assert.equal(sorted[1].id, "T-001");

  const reserialized = serializeTicketsMarkdown(doc);
  assert.match(reserialized, /Custom note line\./);
  assert.match(reserialized, /Extra indented detail/);
  assert.match(reserialized, /## T-002 · Fix race condition/);
});

test("CLI add/list/next/update lifecycle and auto NEEDS_DECISION without verify", () => {
  const dir = mkTempDir("cli");
  try {
    // Ticket without verify -> automatically NEEDS_DECISION
    const addVague = JSON.parse(
      runCli([
        "add",
        "--cwd",
        dir,
        "--title",
        "Improve onboarding flow",
        "--priority",
        "P1",
        "--json",
      ])
    );
    assert.equal(addVague.ticket.id, "T-001");
    assert.equal(addVague.ticket.fields.status, "NEEDS_DECISION");

    // Ticket with verify -> OPEN
    const addConcrete = JSON.parse(
      runCli([
        "add",
        "--cwd",
        dir,
        "--title",
        "Fix billing tax rounding",
        "--priority",
        "P0",
        "--outcome",
        "All tax rounding tests pass",
        "--verify",
        "`npm test -- tax`",
        "--json",
      ])
    );
    assert.equal(addConcrete.ticket.id, "T-002");
    assert.equal(addConcrete.ticket.fields.status, "OPEN");

    // Deduplication on identical title
    const addDup = JSON.parse(
      runCli([
        "add",
        "--cwd",
        dir,
        "--title",
        "Fix billing tax rounding",
        "--notes",
        "Updated note",
        "--json",
      ])
    );
    assert.equal(addDup.action, "updated_existing");
    assert.equal(addDup.ticket.id, "T-002");

    // `next` picks T-002 (OPEN with verify)
    const nextRes = JSON.parse(runCli(["next", "--cwd", dir, "--json"]));
    assert.equal(nextRes.ticket.id, "T-002");

    // `update` refuses DONE without --force-done when verify exists
    const refused = runCliExpectFail([
      "update",
      "T-002",
      "--cwd",
      dir,
      "--status",
      "DONE",
      "--json",
    ]);
    const refusedJson = JSON.parse(refused.stdout);
    assert.equal(refusedJson.ok, false);
    assert.match(refusedJson.error, /tickets\.mjs complete T-002/);

    // `update --force-done` succeeds and stamps manual proof
    const upd = JSON.parse(
      runCli([
        "update",
        "T-002",
        "--cwd",
        dir,
        "--status",
        "DONE",
        "--force-done",
        "--notes",
        "Verified manually",
        "--json",
      ])
    );
    assert.equal(upd.ticket.fields.status, "DONE");
    assert.match(upd.ticket.fields.proof, /verified_by=manual:force-done/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("sync-yanluo imports failures idempotently, enriches base_url, and resolves when passing", () => {
  const dir = mkTempDir("yanluo-sync");
  try {
    fs.writeFileSync(
      path.join(dir, "yanluo.config.json"),
      JSON.stringify({
        schema_version: 2,
        storage: { dir: ".yanluo", logs_dir: ".yanluo/custom-logs" },
        plugins: {
          engines: [
            { id: "http-api", kind: "http-api", base_url: "http://localhost:4000" },
            { id: "browser-e2e", kind: "browser", base_url: "http://localhost:3000" },
          ],
        },
      })
    );
    fs.writeFileSync(path.join(dir, "yanluo.snapshot.json"), "{}\n");
    const logsDir = path.join(dir, ".yanluo", "custom-logs");
    fs.mkdirSync(logsDir, { recursive: true });

    const lastRunPath = path.join(logsDir, "last-run.json");
    fs.writeFileSync(
      lastRunPath,
      JSON.stringify({
        project_name: "demo",
        timestamp_ms: Date.now(),
        passed: false,
        primary_blame: "SPEC_DEFECT",
        total_checks: 5,
        passed_checks: 3,
        failed_checks: 2,
        failures: [
          {
            engine: "model-checker",
            scenario_id: "YANLUO008",
            title: "YANLUO008",
            route: "src/session.ts:14",
            blame: "SPEC_DEFECT",
            failed_checks: ["Contradictory @always invariant"],
            repro_command: "yanluo check . --json",
          },
          {
            engine: "http-api",
            scenario_id: "http::POST_/api/orders",
            title: "POST /api/orders (unauthorized)",
            route: "/api/orders",
            blame: "BACKEND_DEFECT",
            failed_checks: ["Expected status 401, got 200"],
            repro_command: "yanluo verify . --driver http --ci",
          },
        ],
      })
    );

    const first = JSON.parse(runCli(["sync-yanluo", "--cwd", dir, "--json"]));
    assert.equal(first.detected, true);
    assert.deepEqual(first.added, ["T-001", "T-002"]);

    // Verify enriched base_url and blame priorities
    const list = JSON.parse(runCli(["list", "--cwd", dir, "--json"]));
    const t1 = list.tickets.find((t) => t.id === "T-001");
    const t2 = list.tickets.find((t) => t.id === "T-002");
    assert.equal(t1.fields.priority, "P0");
    assert.match(t1.fields.verify, /--snapshot/);
    assert.equal(t2.fields.priority, "P1");
    assert.match(t2.fields.verify, /--base-url http:\/\/localhost:4000/);

    // Second sync must be idempotent (no duplicate tickets)
    const second = JSON.parse(runCli(["sync-yanluo", "--cwd", dir, "--json"]));
    assert.equal(second.added.length, 0);
    assert.deepEqual(second.updated, ["T-001", "T-002"]);

    // Audit-tests and snapshot-drift tickets must NOT be auto-closed by passing last-run.json
    runCli(["add", "--cwd", dir, "--title", "Fix slop finding", "--source", "yanluo:audit-tests:assertion_free_test:tests/a.test.ts:1", "--verify", "`yanluo audit-tests .`"]);
    runCli(["add", "--cwd", dir, "--title", "Review snapshot drift", "--source", "yanluo:snapshot:removed:POST /api/orders", "--verify", "`yanluo check . --snapshot`"]);

    // Now simulate a passing Yanluo run and resolve tickets
    fs.writeFileSync(
      lastRunPath,
      JSON.stringify({
        project_name: "demo",
        timestamp_ms: Date.now(),
        passed: true,
        total_checks: 5,
        passed_checks: 5,
        failed_checks: 0,
        failures: [],
      })
    );
    const resolved = JSON.parse(
      runCli(["sync-yanluo", "--cwd", dir, "--resolve-passing", "--json"])
    );
    assert.deepEqual(resolved.resolved, ["T-001", "T-002"]);
    const afterList = JSON.parse(runCli(["list", "--cwd", dir, "--json"])).tickets;
    assert.equal(afterList.find((t) => t.id === "T-003").fields.status, "OPEN");
    assert.equal(afterList.find((t) => t.id === "T-004").fields.status, "OPEN");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("SessionStart hook stays silent on empty non-Yanluo workspace and injects summary when Tickets.md or Yanluo exists", () => {
  const dir = mkTempDir("session-start");
  try {
    const emptyOut = runHook(HOOK_START, { workspacePaths: [dir], cwd: dir });
    assert.deepEqual(emptyOut, {});

    runCli([
      "add",
      "--cwd",
      dir,
      "--title",
      "Add pagination test",
      "--verify",
      "`npm test`",
    ]);
    fs.writeFileSync(path.join(dir, "yanluo.config.json"), "{}\n");
    fs.mkdirSync(path.join(dir, ".yanluo"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".yanluo", "codebase-map.md"), "# Map\n");

    const activeOut = runHook(HOOK_START, { workspacePaths: [dir], cwd: dir });
    assert.ok(Array.isArray(activeOut.injectSteps));
    const msg = activeOut.injectSteps[0].systemMessage.systemMessage;
    assert.match(msg, /1 OPEN/);
    assert.match(msg, /Yanluo workspace detected/);
    assert.match(msg, /\.yanluo\/codebase-map\.md/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Stop hook respects continuationActive, catches IN_PROGRESS, catches follow-up cues, and enforces optional Yanluo gate", () => {
  const dir = mkTempDir("stop-hook");
  const binDir = mkTempDir("mock-bin");
  try {
    initGitRepo(dir);

    // 1. Clean repo, no tickets -> silent {}
    const clean = runHook(HOOK_STOP, {
      workspacePaths: [dir],
      terminationReason: "NO_TOOL_CALL",
      continuationActive: false,
    });
    assert.deepEqual(clean, {});

    // 2. IN_PROGRESS ticket -> decision: continue
    runCli([
      "add",
      "--cwd",
      dir,
      "--title",
      "Finish refactor",
      "--verify",
      "`npm test`",
      "--status",
      "IN_PROGRESS",
    ]);
    const inProg = runHook(HOOK_STOP, {
      workspacePaths: [dir],
      terminationReason: "NO_TOOL_CALL",
      continuationActive: false,
    });
    assert.equal(inProg.decision, "continue");
    assert.match(inProg.reason, /T-001/);

    // 3. continuationActive: true -> MUST allow stop (no infinite loop)
    const noLoop = runHook(HOOK_STOP, {
      workspacePaths: [dir],
      terminationReason: "NO_TOOL_CALL",
      continuationActive: true,
    });
    assert.deepEqual(noLoop, {});

    // Mark T-001 DONE with --force-done and push its mtime into the past (> 90s ago)
    runCli(["update", "T-001", "--cwd", dir, "--status", "DONE", "--force-done"]);
    const oldTime = new Date(Date.now() - 180_000);
    fs.utimesSync(path.join(dir, "Tickets.md"), oldTime, oldTime);

    // Modify code file + transcript with follow-up cue -> triggers reminder
    fs.writeFileSync(path.join(dir, "index.js"), "export const x = 2;\n");
    const transcript = path.join(dir, "transcript.jsonl");
    fs.writeFileSync(
      transcript,
      `${JSON.stringify({
        type: "PLANNER_RESPONSE",
        content: "Done for now. Offene Punkte: TODO add edge-case tests later.",
      })}\n`
    );
    const followUp = runHook(HOOK_STOP, {
      workspacePaths: [dir],
      transcriptPath: transcript,
      terminationReason: "NO_TOOL_CALL",
      continuationActive: false,
    });
    assert.equal(followUp.decision, "continue");
    assert.match(followUp.reason, /Tickets\.md was not updated/);

    // 4. Optional Yanluo check gate with failing mock binary
    fs.writeFileSync(path.join(dir, "yanluo.config.json"), "{}\n");
    fs.writeFileSync(path.join(dir, "yanluo.snapshot.json"), "{}\n");
    const failBin = createMockYanluoBin(binDir, "fail");
    const gateFail = runHook(
      HOOK_STOP,
      {
        workspacePaths: [dir],
        terminationReason: "NO_TOOL_CALL",
        continuationActive: false,
      },
      { YANLUO_BIN: failBin, TICKET_TRACKER_STOP_REMINDER: "off" }
    );
    assert.equal(gateFail.decision, "continue");
    assert.match(gateFail.reason, /YANLUO008/);
    assert.match(gateFail.reason, /--snapshot/);

    // 5. Optional Yanluo check gate with passing mock binary -> silent {}
    const passBin = createMockYanluoBin(binDir, "pass");
    const gatePass = runHook(
      HOOK_STOP,
      {
        workspacePaths: [dir],
        terminationReason: "NO_TOOL_CALL",
        continuationActive: false,
      },
      { YANLUO_BIN: passBin, TICKET_TRACKER_STOP_REMINDER: "off" }
    );
    assert.deepEqual(gatePass, {});

    // 6. Missing yanluo binary degrades gracefully (fail-open, silent {})
    const gateMissing = runHook(
      HOOK_STOP,
      {
        workspacePaths: [dir],
        terminationReason: "NO_TOOL_CALL",
        continuationActive: false,
      },
      {
        YANLUO_BIN: path.join(binDir, "nonexistent-yanluo-bin"),
        TICKET_TRACKER_STOP_REMINDER: "off",
      }
    );
    assert.deepEqual(gateMissing, {});
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(binDir, { recursive: true, force: true });
  }
});

test("Yanluo 1.3+ map --json --with-status gap sync and injected AGENTS.md map detection", () => {
  const dir = mkTempDir("yanluo-map");
  const binDir = mkTempDir("yanluo-map-bin");
  try {
    fs.writeFileSync(path.join(dir, "yanluo.config.json"), "{}\n");
    fs.writeFileSync(path.join(dir, "yanluo.snapshot.json"), "{}\n");
    fs.writeFileSync(
      path.join(dir, "AGENTS.md"),
      "# Map\n<!-- yanluo:map:start -->\n- Dashboard\n<!-- yanluo:map:end -->\n"
    );

    const mapPayload = JSON.stringify({
      schema_version: 1,
      mode: "hydrated",
      commands: {
        check: "yanluo check .",
        check_snapshot: "yanluo check . --snapshot",
      },
      domains: [
        {
          name: "Dashboard",
          verify_commands: ["yanluo verify . --driver browser --only-route /dashboard"],
        },
      ],
      status: {
        spec_valid: true,
        ui_static_valid: true,
        overall_passed: true,
        coverage_percent: 50,
        top_gaps: [
          {
            priority: "high",
            category: "story",
            domain: "Dashboard",
            title: 'Domain "Dashboard" has no real browser @story',
            path: "src/app/dashboard/page.tsx",
          },
        ],
        failures: [],
      },
    });
    const mapPayloadFile = path.join(binDir, "map.json");
    fs.writeFileSync(mapPayloadFile, mapPayload, "utf8");

    let mapBin;
    if (process.platform === "win32") {
      mapBin = path.join(binDir, "mock-yanluo-map.cmd");
      fs.writeFileSync(
        mapBin,
        `@echo off\r\nif "%1"=="--version" (echo yanluo 1.3.0 & exit /b 0)\r\nif "%1"=="map" (type "${mapPayloadFile}" & exit /b 0)\r\nexit /b 0\r\n`,
        "utf8"
      );
    } else {
      mapBin = path.join(binDir, "mock-yanluo-map.sh");
      fs.writeFileSync(
        mapBin,
        `#!/usr/bin/env sh\nif [ "$1" = "--version" ]; then echo "yanluo 1.3.0"; exit 0; fi\nif [ "$1" = "map" ]; then cat "${mapPayloadFile}"; exit 0; fi\nexit 0\n`,
        { mode: 0o755 }
      );
    }

    // SessionStart detects injected map in AGENTS.md
    const startOut = runHook(
      HOOK_START,
      { workspacePaths: [dir], cwd: dir },
      { YANLUO_BIN: mapBin }
    );
    const startMsg = startOut.injectSteps[0].systemMessage.systemMessage;
    assert.match(startMsg, /codebase map: AGENTS\.md/);

    // sync-yanluo --include-gaps imports top_gaps with domain verify command
    const synced = JSON.parse(
      runCli(["sync-yanluo", "--cwd", dir, "--include-gaps", "--json"], {
        YANLUO_BIN: mapBin,
      })
    );
    assert.deepEqual(synced.added, ["T-001"]);

    const listed = JSON.parse(runCli(["list", "--cwd", dir, "--json"]));
    assert.equal(listed.tickets.length, 1);
    assert.equal(listed.tickets[0].fields.priority, "P2");
    assert.match(listed.tickets[0].fields.verify, /--only-route \/dashboard/);
    assert.match(listed.tickets[0].fields.ref, /src\/app\/dashboard\/page\.tsx/);

    // Second run with --include-gaps is idempotent
    const synced2 = JSON.parse(
      runCli(["sync-yanluo", "--cwd", dir, "--include-gaps", "--json"], {
        YANLUO_BIN: mapBin,
      })
    );
    assert.equal(synced2.added.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(binDir, { recursive: true, force: true });
  }
});

test("verify helpers parse budgets and forbidden paths accurately without prose false positives", () => {
  assert.equal(parseDiffBudget("45 min · diff <= 500 lines"), 500);
  assert.equal(parseDiffBudget("90 min · diff ≤ 1,500 lines"), 1500);
  assert.equal(parseDiffBudget("30 min"), null);

  const ticket = {
    fields: {
      constraints:
        "No `any`, no `@ts-ignore`; do not touch migrations/ or src/api/; never edit .env",
      forbid_paths: "infra/",
    },
  };
  const forbidden = extractForbiddenPaths(ticket);
  assert.ok(forbidden.includes("migrations/"));
  assert.ok(forbidden.includes("src/api/"));
  assert.ok(forbidden.includes(".env"));
  assert.ok(forbidden.includes("infra/"));
  assert.ok(!forbidden.includes("any"));
  assert.ok(!forbidden.includes("@ts-ignore"));

  const violations = matchForbiddenPaths(
    ["src/billing/tax.ts", "migrations/002_init.sql", "infra/main.tf"],
    forbidden
  );
  assert.equal(violations.length, 2);
});

test("tickets.mjs complete enforces forbidden_paths, diff_budget, test_integrity, verify_command, and yanluo_check", () => {
  const dir = mkTempDir("complete-gates");
  const binDir = mkTempDir("complete-bin");
  try {
    initGitRepo(dir);
    fs.mkdirSync(path.join(dir, "migrations"), { recursive: true });
    fs.writeFileSync(path.join(dir, "migrations", "001.sql"), "SELECT 1;\n");
    fs.writeFileSync(
      path.join(dir, "app.test.js"),
      "assert.equal(1, 1);\nassert.equal(2, 2);\nassert.equal(3, 3);\n"
    );
    execFileSync("git", ["add", "."], { cwd: dir });
    execFileSync("git", ["commit", "-q", "-m", "add test and migration"], {
      cwd: dir,
    });

    // Add ticket with strict budget, forbidden path, and real passing verify command
    runCli([
      "add",
      "--cwd",
      dir,
      "--title",
      "Update index logic",
      "--constraints",
      "Do not touch migrations/ or .env",
      "--budget",
      "30 min · diff <= 10 lines",
      "--verify",
      `\`"${process.execPath}" -e "console.log('verify-ok')"\``,
    ]);

    // 1. Forbidden path violation blocks complete
    fs.writeFileSync(path.join(dir, "migrations", "001.sql"), "SELECT 2;\n");
    const forbidFail = JSON.parse(
      runCliExpectFail(["complete", "T-001", "--cwd", dir, "--json"]).stdout
    );
    assert.equal(forbidFail.gate, "forbidden_paths");
    fs.writeFileSync(path.join(dir, "migrations", "001.sql"), "SELECT 1;\n");

    // 2. Diff budget violation blocks complete
    fs.writeFileSync(
      path.join(dir, "index.js"),
      Array.from({ length: 15 }, (_, i) => `export const v${i} = ${i};`).join("\n") + "\n"
    );
    const budgetFail = JSON.parse(
      runCliExpectFail(["complete", "T-001", "--cwd", dir, "--json"]).stdout
    );
    assert.equal(budgetFail.gate, "diff_budget");
    fs.writeFileSync(path.join(dir, "index.js"), "export const x = 2;\n");

    // 3. Test weakening (.skip / @ts-ignore / deleting assertions) blocks complete
    fs.writeFileSync(
      path.join(dir, "app.test.js"),
      "// @ts-ignore\ntest.skip('broken', () => {});\n"
    );
    const testFail = JSON.parse(
      runCliExpectFail(["complete", "T-001", "--cwd", dir, "--json"]).stdout
    );
    assert.equal(testFail.gate, "test_integrity");
    assert.ok(testFail.signals.length >= 2);
    // Restore clean test file
    fs.writeFileSync(
      path.join(dir, "app.test.js"),
      "assert.equal(1, 1);\nassert.equal(2, 2);\nassert.equal(3, 3);\n"
    );

    // 4. Failing verify command blocks complete
    runCli([
      "add",
      "--cwd",
      dir,
      "--title",
      "Failing verify check",
      "--verify",
      `\`"${process.execPath}" -e "console.error('boom'); process.exit(1)"\``,
    ]);
    const verifyFail = JSON.parse(
      runCliExpectFail(["complete", "T-002", "--cwd", dir, "--json"]).stdout
    );
    assert.equal(verifyFail.gate, "verify_command");
    assert.equal(verifyFail.exitCode, 1);

    // 5. Optional Yanluo check gate inside complete
    fs.writeFileSync(path.join(dir, "yanluo.config.json"), "{}\n");
    const failBin = createMockYanluoBin(binDir, "fail");
    const yanluoFail = JSON.parse(
      runCliExpectFail(["complete", "T-001", "--cwd", dir, "--json"], {
        YANLUO_BIN: failBin,
      }).stdout
    );
    assert.equal(yanluoFail.gate, "yanluo_check");

    // 6. All gates pass -> marks DONE with machine proof stamp
    const passBin = createMockYanluoBin(binDir, "pass");
    const completed = JSON.parse(
      runCli(
        [
          "complete",
          "T-001",
          "--cwd",
          dir,
          "--review-verdict",
          "PASS",
          "--notes",
          "Updated x to 2",
          "--json",
        ],
        { YANLUO_BIN: passBin }
      )
    );
    assert.equal(completed.ok, true);
    assert.equal(completed.ticket.fields.status, "DONE");
    assert.match(completed.proof, /verified_by=tickets\.mjs:complete/);
    assert.match(completed.proof, /exit=0/);
    assert.match(completed.proof, /yanluo=ok/);
    assert.match(completed.proof, /review=PASS/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(binDir, { recursive: true, force: true });
  }
});

test("Stop hook catches newly unverified manual DONE edits without flagging committed historical DONE tickets", () => {
  const dir = mkTempDir("stop-proof");
  try {
    initGitRepo(dir);

    // Commit a historical DONE ticket with NO proof field (pre-v0.2.0 repo)
    fs.writeFileSync(
      path.join(dir, "Tickets.md"),
      [
        "# Tickets",
        "",
        "## T-001 · Legacy completed ticket",
        "- **status:** DONE",
        "- **priority:** P2",
        "- **verify:** `npm test`",
        "",
        "## T-002 · Active ticket",
        "- **status:** OPEN",
        "- **priority:** P1",
        `- **verify:** \`"${process.execPath}" -e "process.exit(0)"\``,
        "",
      ].join("\n")
    );
    execFileSync("git", ["add", "Tickets.md"], { cwd: dir });
    execFileSync("git", ["commit", "-q", "-m", "commit legacy tickets"], { cwd: dir });

    // Historical DONE ticket must NOT trigger Stop hook
    const historicalClean = runHook(HOOK_STOP, {
      workspacePaths: [dir],
      terminationReason: "NO_TOOL_CALL",
      continuationActive: false,
    });
    assert.deepEqual(historicalClean, {});

    // Manually flip T-002 to DONE without proof -> Stop hook catches it
    const raw = fs.readFileSync(path.join(dir, "Tickets.md"), "utf8");
    fs.writeFileSync(
      path.join(dir, "Tickets.md"),
      raw.replace("- **status:** OPEN", "- **status:** DONE")
    );
    const caught = runHook(HOOK_STOP, {
      workspacePaths: [dir],
      terminationReason: "NO_TOOL_CALL",
      continuationActive: false,
    });
    assert.equal(caught.decision, "continue");
    assert.match(caught.reason, /T-002/);
    assert.match(caught.reason, /tickets\.mjs complete/);

    // Now properly complete T-002 via tickets.mjs complete -> Stop hook passes silently
    fs.writeFileSync(path.join(dir, "Tickets.md"), raw);
    runCli(["complete", "T-002", "--cwd", dir, "--json"]);
    const afterComplete = runHook(HOOK_STOP, {
      workspacePaths: [dir],
      terminationReason: "NO_TOOL_CALL",
      continuationActive: false,
    });
    assert.deepEqual(afterComplete, {});
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("parser round-trips goal, owner, derived_from, multi-line decisions, and worklogs", () => {
  const sample = `# Tickets

## T-001 · Remove hardcoded fixtures
- **status:** IN_PROGRESS
- **priority:** P1
- **source:** session
- **owner:** agent-1 (locked: 2027-01-01T21:15Z · phase: implementing)
- **derived_from:** T-000
- **goal:** All runtime drivers use domain-neutral defaults.
- **decisions:**
  - [resolved] Keep examples self-contained? -> Yes
  - [open?] Support custom stub overrides in yanluo.config.json?
- **constraints:** Do not touch examples/
- **verify:** \`cargo test --workspace\`
- **budget:** 60 min · diff <= 400 lines
- **log:**
  - \`2027-01-01T21:15Z\` · \`agent-1\` · Claimed ticket and audited files.
  - \`2027-01-01T21:25Z\` · \`agent-1\` · Cleaned nextjs.rs. · **painpoint:** build-bundle.mjs is monolithic. → **derived:** \`T-002\`
`;

  const doc = parseTicketsMarkdown(sample);
  assert.equal(doc.tickets.length, 1);
  const t = doc.tickets[0];
  assert.equal(t.fields.goal, "All runtime drivers use domain-neutral defaults.");
  assert.equal(t.fields.derived_from, "T-000");
  assert.equal(t.decisions.length, 2);
  assert.equal(t.decisions[0].state, "resolved");
  assert.equal(t.decisions[0].answer, "Yes");
  assert.equal(t.decisions[1].state, "open");
  assert.equal(t.logs.length, 2);
  assert.equal(t.logs[1].painpoint, "build-bundle.mjs is monolithic.");
  assert.equal(t.logs[1].derived, "T-002");

  const out = serializeTicketsMarkdown(doc);
  const reparsed = parseTicketsMarkdown(out);
  assert.equal(reparsed.tickets[0].decisions.length, 2);
  assert.equal(reparsed.tickets[0].logs.length, 2);
  assert.equal(reparsed.tickets[0].logs[1].derived, "T-002");
});

test("multi-agent claim locking, overlap warnings, hybrid painpoint derivation, decide, inbox, and handover", () => {
  const dir = mkTempDir("multi-agent");
  try {
    initGitRepo(dir);

    // 1. Add ticket with open product decision -> automatically NEEDS_DECISION
    const addDec = JSON.parse(
      runCli([
        "add",
        "--cwd",
        dir,
        "--title",
        "Refactor runtime stubs",
        "--goal",
        "Use generic defaults in all runtime drivers",
        "--decisions",
        "[open?] Keep custom override hook in config?",
        "--verify",
        `\`"${process.execPath}" -e "process.exit(0)"\``,
        "--json",
      ])
    );
    assert.equal(addDec.ticket.id, "T-001");
    assert.equal(addDec.ticket.fields.status, "NEEDS_DECISION");

    // Claiming NEEDS_DECISION ticket must be refused until user decides
    const claimBlocked = runCliExpectFail([
      "claim",
      "T-001",
      "--cwd",
      dir,
      "--agent",
      "agent-a",
      "--json",
    ]);
    assert.equal(claimBlocked.status, 1);

    // Resolve decision -> auto-transitions NEEDS_DECISION -> OPEN
    const decided = JSON.parse(
      runCli([
        "decide",
        "T-001",
        "--cwd",
        dir,
        "--answer",
        "Defer custom overrides to a follow-up ticket",
        "--json",
      ])
    );
    assert.equal(decided.ticket.fields.status, "OPEN");

    // Add a second OPEN ticket
    runCli([
      "add",
      "--cwd",
      dir,
      "--title",
      "Harden analyzer parser",
      "--goal",
      "Eliminate panics on malformed comments",
      "--verify",
      `\`"${process.execPath}" -e "process.exit(0)"\``,
    ]);

    // 2. agent-a claims T-001 with path scope
    const claimA = JSON.parse(
      runCli([
        "claim",
        "T-001",
        "--cwd",
        dir,
        "--agent",
        "agent-a",
        "--scope",
        "src/drivers/bundle.mjs",
        "--summary",
        "Started cleaning bundle stubs.",
        "--json",
      ])
    );
    assert.equal(claimA.ok, true);
    assert.equal(claimA.ticket.fields.status, "IN_PROGRESS");
    assert.match(claimA.ticket.fields.owner, /^agent-a /);
    // .tickets/.gitignore auto-created
    assert.ok(fs.existsSync(path.join(dir, ".tickets", ".gitignore")));

    // 3. agent-b tries to claim T-001 -> refused (locked by active agent-a)
    const claimConflict = JSON.parse(
      runCliExpectFail([
        "claim",
        "T-001",
        "--cwd",
        dir,
        "--agent",
        "agent-b",
        "--json",
      ]).stdout
    );
    assert.equal(claimConflict.ok, false);
    assert.equal(claimConflict.conflict.id, "agent-a");

    // 4. agent-b claims T-002 with overlapping path -> succeeds with overlap warning!
    const claimB = JSON.parse(
      runCli([
        "claim",
        "T-002",
        "--cwd",
        dir,
        "--agent",
        "agent-b",
        "--scope",
        "src/drivers/",
        "--json",
      ])
    );
    assert.equal(claimB.ok, true);
    assert.equal(claimB.overlaps.length, 1);
    assert.deepEqual(claimB.overlaps[0].agents.sort(), ["agent-a", "agent-b"]);

    // 5. Hybrid painpoint derivation:
    // 5a. Technical painpoint WITH verify -> auto-creates OPEN ticket T-003 (derived_from: T-001)
    const logTech = JSON.parse(
      runCli([
        "log",
        "T-001",
        "--cwd",
        dir,
        "--agent",
        "agent-a",
        "--phase",
        "verifying",
        "--summary",
        "Replaced hardcoded defaults in bundle.mjs.",
        "--painpoint",
        "bundle.mjs mixes generic proxy and demo stubs in one file.",
        "--painpoint-title",
        "Split generic RSC proxy from stubs",
        "--painpoint-verify",
        `\`"${process.execPath}" -e "process.exit(0)"\``,
        "--json",
      ])
    );
    assert.equal(logTech.derived.mode, "ticket_created");
    assert.equal(logTech.derived.ticket.id, "T-003");
    assert.equal(logTech.derived.ticket.fields.status, "OPEN");
    assert.equal(logTech.derived.ticket.fields.derived_from, "T-001");

    // 5b. Product/ambiguous painpoint WITHOUT verify -> queued in .tickets/inbox.json as PP-001
    const logInbox = JSON.parse(
      runCli([
        "log",
        "T-001",
        "--cwd",
        dir,
        "--agent",
        "agent-a",
        "--summary",
        "Checked config options.",
        "--painpoint",
        "Should custom mock overrides live inside yanluo.config.json or a separate fixtures file?",
        "--json",
      ])
    );
    assert.equal(logInbox.derived.mode, "inbox");
    assert.equal(logInbox.derived.item.id, "PP-001");
    assert.equal(logInbox.derived.item.agent_id, "agent-a");
    assert.match(logInbox.derived.item.title, /yanluo\.config\.json/);

    // Promote PP-001 from inbox -> creates T-004 [NEEDS_DECISION]
    const approved = JSON.parse(
      runCli(["inbox", "approve", "PP-001", "--cwd", dir, "--json"])
    );
    assert.equal(approved.ok, true);
    assert.equal(approved.ticket.id, "T-004");
    assert.equal(approved.ticket.fields.status, "NEEDS_DECISION");
    assert.equal(approved.ticket.fields.derived_from, "T-001");

    // 6. SessionStart hook surfaces active agents & overlaps
    const startOut = runHook(HOOK_START, { workspacePaths: [dir], cwd: dir });
    const startMsg = startOut.injectSteps[0].systemMessage.systemMessage;
    assert.match(startMsg, /Active agents \(2\)/);
    assert.match(startMsg, /path overlap/);

    // 7. Complete T-001 -> releases agent-a lock, clears owner, records handover
    fs.writeFileSync(path.join(dir, "index.js"), "export const x = 42;\n");
    const doneA = JSON.parse(
      runCli([
        "complete",
        "T-001",
        "--cwd",
        dir,
        "--agent",
        "agent-a",
        "--notes",
        "Cleaned defaults and verified.",
        "--json",
      ])
    );
    assert.equal(doneA.ok, true);
    assert.equal(doneA.ticket.fields.owner, undefined);

    const agentsState = JSON.parse(runCli(["agents", "--cwd", dir, "--json"]));
    assert.equal(agentsState.active.length, 1);
    assert.equal(agentsState.active[0].id, "agent-b");
    assert.equal(agentsState.recentHandovers.length, 1);
    assert.equal(agentsState.recentHandovers[0].ticket_id, "T-001");
    assert.equal(agentsState.recentHandovers[0].outcome_status, "DONE");

    // 8. Release T-002 as PARKED -> clears lock and records handover
    const relB = JSON.parse(
      runCli([
        "release",
        "T-002",
        "--cwd",
        dir,
        "--agent",
        "agent-b",
        "--status",
        "PARKED",
        "--summary",
        "Waiting on parser spec clarification.",
        "--json",
      ])
    );
    assert.equal(relB.ok, true);
    assert.equal(relB.ticket.fields.status, "PARKED");
    assert.equal(relB.ticket.fields.owner, undefined);

    // Events stream captured lifecycle events for UI animations
    const statusJson = JSON.parse(runCli(["status", "--cwd", dir, "--json"]));
    assert.ok(statusJson.recentEvents.some((e) => e.type === "claim"));
    assert.ok(statusJson.recentEvents.some((e) => e.type === "complete"));
    assert.ok(statusJson.recentEvents.some((e) => e.type === "park"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("painpoint inbox preserves resolved agent_id and keeps filenames/versions intact in titles", () => {
  const resolved = resolveAgentIdentity({
    id: "agent-neon",
    label: "Agent Neon",
    color: "#2563eb",
  });
  assert.equal(resolved.id, "agent-neon");
  assert.equal(
    resolveAgentIdentity({ agent: "agent-explicit", id: "agent-fallback" }).id,
    "agent-explicit"
  );

  const dir = mkTempDir("painpoint-regression");
  try {
    initGitRepo(dir);

    const direct = addInboxItem(dir, {}, {
      ticketId: "T-001",
      agent: resolved,
      painpoint: "build-bundle.mjs embeds v0.3.0 stubs. Extract to a helper module.",
    });
    assert.equal(direct.action, "added");
    assert.equal(direct.item.agent_id, "agent-neon");
    assert.equal(direct.item.title, "build-bundle.mjs embeds v0.3.0 stubs");

    runCli([
      "add",
      "--cwd",
      dir,
      "--title",
      "Audit bundle generator",
      "--verify",
      `\`"${process.execPath}" -e "process.exit(0)"\``,
    ]);

    const loggedInbox = JSON.parse(
      runCli([
        "log",
        "T-001",
        "--cwd",
        dir,
        "--agent",
        "agent-neon",
        "--summary",
        "Audited bundler.",
        "--painpoint",
        "build-bundle.mjs handles routing and fixtures together. Consider splitting it.",
        "--json",
      ])
    );
    assert.equal(loggedInbox.derived.mode, "inbox");
    assert.equal(loggedInbox.derived.item.agent_id, "agent-neon");
    assert.equal(
      loggedInbox.derived.item.title,
      "build-bundle.mjs handles routing and fixtures together"
    );

    const loggedTicket = JSON.parse(
      runCli([
        "log",
        "T-001",
        "--cwd",
        dir,
        "--agent",
        "agent-neon",
        "--summary",
        "Checked version pin.",
        "--painpoint",
        "Bump build-bundle.mjs target to v0.3.0. Verify bundle output.",
        "--painpoint-verify",
        `\`"${process.execPath}" -e "process.exit(0)"\``,
        "--json",
      ])
    );
    assert.equal(loggedTicket.derived.mode, "ticket_created");
    assert.equal(
      loggedTicket.derived.ticket.title,
      "Bump build-bundle.mjs target to v0.3.0"
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("parser round-trips feature field and owner session_id", () => {
  const ownerText = formatOwnerField({
    id: "agent-1",
    lockedAt: "2027-01-01T21:15Z",
    phase: "implementing",
    sessionId: "conv-abc123",
  });
  assert.equal(ownerText, "agent-1 (locked: 2027-01-01T21:15Z · phase: implementing · session: conv-abc123)");
  assert.deepEqual(parseOwnerField(ownerText), {
    id: "agent-1",
    lockedAt: "2027-01-01T21:15Z",
    phase: "implementing",
    sessionId: "conv-abc123",
  });
  assert.equal(parseOwnerField("agent-legacy (locked: 2027-01-01T21:15Z · phase: verifying)").sessionId, null);

  const raw = `# Tickets\n\n## T-001 · Track feature and session\n- **status:** IN_PROGRESS\n- **priority:** P0\n- **source:** session\n- **owner:** ${ownerText}\n- **derived_from:** T-000\n- **feature:** multi-agent-locks\n- **goal:** Round-trip feature and session metadata.\n`;
  const doc = parseTicketsMarkdown(raw);
  assert.equal(doc.tickets[0].fields.feature, "multi-agent-locks");
  const out = serializeTicketsMarkdown(doc);
  assert.ok(out.indexOf("- **derived_from:**") < out.indexOf("- **feature:**"));
  assert.ok(out.indexOf("- **feature:**") < out.indexOf("- **goal:**"));
  const reparsed = parseTicketsMarkdown(out);
  assert.equal(reparsed.tickets[0].fields.feature, "multi-agent-locks");
  assert.equal(parseOwnerField(reparsed.tickets[0].fields.owner).sessionId, "conv-abc123");
});

test("session_id persists across lifecycle, isolates sibling Stop hooks, and guards NEEDS_DECISION quality", () => {
  const dir = mkTempDir("session-and-guards");
  const passCmd = `\`"${process.execPath}" -e "process.exit(0)"\``;
  const cleanEnv = { TICKET_TRACKER_SESSION_ID: "", AGY_CONVERSATION_ID: "" };
  try {
    initGitRepo(dir);
    const added = JSON.parse(runCli(["add", "--cwd", dir, "--title", "Add session tracking", "--feature", "agent-sessions", "--verify", passCmd, "--json"], cleanEnv));
    assert.equal(added.ticket.fields.feature, "agent-sessions");
    runCli(["update", "T-001", "--cwd", dir, "--feature", "sessions-v2"], cleanEnv);
    assert.equal(JSON.parse(runCli(["status", "--cwd", dir, "--json"], cleanEnv)).active[0].feature, "sessions-v2");

    const addDec = JSON.parse(runCli(["add", "--cwd", dir, "--title", "Choose cache store", "--status", "NEEDS_DECISION", "--question", "Which cache backend?", "--options", "Redis | SQLite", "--json"], cleanEnv));
    assert.equal(addDec.ticket.decisions[0].question, "Which cache backend? (Options: Redis / SQLite)");

    const claimed = JSON.parse(runCli(["claim", "T-001", "--cwd", dir, "--agent", "agent-a", "--session-id", "conv-123", "--scope", "scripts/", "--json"], cleanEnv));
    assert.equal(claimed.agent.session_id, "conv-123");
    assert.match(claimed.ticket.fields.owner, /session: conv-123/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, ".tickets", "agents.json"), "utf8")).agents[0].session_id, "conv-123");
    const events = fs.readFileSync(path.join(dir, ".tickets", "events.jsonl"), "utf8").trim().split(/\r?\n/).map((l) => JSON.parse(l));
    assert.equal(events.at(-1).session_id, "conv-123");
    assert.match(runCli(["agents", "--cwd", dir], cleanEnv), /session: conv-123/);
    assert.match(runHook(HOOK_START, { workspacePaths: [dir], cwd: dir }, cleanEnv).injectSteps[0].systemMessage.systemMessage, /session: conv-123/);

    // Stop hook: sibling session is NOT blocked; owning session and no-session turns ARE blocked
    assert.deepEqual(runHook(HOOK_STOP, { workspacePaths: [dir], conversationId: "conv-other", terminationReason: "NO_TOOL_CALL", continuationActive: false }, cleanEnv), {});
    const ownerStop = runHook(HOOK_STOP, { workspacePaths: [dir], conversationId: "conv-123", terminationReason: "NO_TOOL_CALL", continuationActive: false }, cleanEnv);
    assert.equal(ownerStop.decision, "continue");
    assert.match(ownerStop.reason, /T-001/);
    assert.equal(runHook(HOOK_STOP, { workspacePaths: [dir], terminationReason: "NO_TOOL_CALL", continuationActive: false }, cleanEnv).decision, "continue");

    // Legacy IN_PROGRESS lock without session still blocks any session
    runCli(["add", "--cwd", dir, "--title", "Legacy lock", "--verify", passCmd, "--status", "IN_PROGRESS"], cleanEnv);
    const legacyStop = runHook(HOOK_STOP, { workspacePaths: [dir], conversationId: "conv-other", terminationReason: "NO_TOOL_CALL", continuationActive: false }, cleanEnv);
    assert.equal(legacyStop.decision, "continue");
    assert.match(legacyStop.reason, /T-003/);
    assert.doesNotMatch(legacyStop.reason, /T-001/);
    runCli(["update", "T-003", "--cwd", dir, "--status", "OPEN"], cleanEnv);

    // Log preserves claimed session_id even under a different ambient env var
    const logged = JSON.parse(runCli(["log", "T-001", "--cwd", dir, "--agent", "agent-a", "--summary", "Audited config.", "--painpoint", "Config overrides can live in multiple files.", "--json"], { TICKET_TRACKER_SESSION_ID: "conv-other-env", AGY_CONVERSATION_ID: "" }));
    assert.equal(logged.agent.session_id, "conv-123");
    runCliExpectFail(["inbox", "approve", "PP-001", "--cwd", dir, "--json"], cleanEnv);
    runCliExpectFail(["inbox", "approve", "PP-001", "--cwd", dir, "--status", "OPEN", "--json"], cleanEnv);

    const promoted = JSON.parse(runCli(["inbox", "approve", "PP-001", "--cwd", dir, "--feature", "config-schema", "--question", "[open?] Where should overrides live?", "--options", "yanluo.config.json | separate fixtures.json", "--json"], cleanEnv));
    assert.equal(promoted.ticket.fields.status, "NEEDS_DECISION");
    assert.equal(promoted.ticket.fields.feature, "config-schema");
    assert.equal(promoted.ticket.decisions[0].question, "Where should overrides live? (Options: yanluo.config.json / separate fixtures.json)");
    assert.doesNotMatch(promoted.ticket.decisions[0].question, /Clarify target state & verify command/i);

    runCli(["log", "T-001", "--cwd", dir, "--agent", "agent-a", "--summary", "Checked bundler.", "--painpoint", "Split bundler helpers into a shared module.", "--json"], cleanEnv);
    const openPromoted = JSON.parse(runCli(["inbox", "approve", "PP-002", "--cwd", dir, "--verify", passCmd, "--feature", "bundler", "--json"], cleanEnv));
    assert.equal(openPromoted.ticket.fields.status, "OPEN");
    assert.equal(openPromoted.ticket.fields.feature, "bundler");
    assert.equal(openPromoted.ticket.decisions.length, 0);

    // Complete preserves session_id in handover; env fallback skips whitespace-only values
    assert.equal(JSON.parse(runCli(["complete", "T-001", "--cwd", dir, "--agent", "agent-a", "--json"], cleanEnv)).ok, true);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, ".tickets", "agents.json"), "utf8")).recent_handovers[0].session_id, "conv-123");

    const envClaim = JSON.parse(runCli(["claim", "T-003", "--cwd", dir, "--agent", "agent-env", "--json"], { TICKET_TRACKER_SESSION_ID: "   ", AGY_CONVERSATION_ID: "conv-env-9" }));
    assert.equal(envClaim.agent.session_id, "conv-env-9");
    const envRel = JSON.parse(runCli(["release", "T-003", "--cwd", dir, "--agent", "agent-env", "--status", "OPEN", "--json"], cleanEnv));
    assert.equal(envRel.handover.session_id, "conv-env-9");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("RESEARCH status round-trips, sorts in triage order, supports next --research, claim/release, and SessionStart", () => {
  const sample = `# Tickets

## T-001 · Done item
- **status:** DONE
- **priority:** P0

## T-002 · Open item
- **status:** OPEN
- **priority:** P0

## T-003 · Research item
- **status:** RESEARCH
- **priority:** P2
- **feature:** auth-tokens
- **goal:** Investigate refresh token rotation constraints.

## T-004 · Parked item
- **status:** PARKED
- **priority:** P1

## T-005 · Decision item
- **status:** NEEDS_DECISION
- **priority:** P3
`;
  const doc = parseTicketsMarkdown(sample);
  assert.deepEqual(countByStatus(doc.tickets), {
    total: 5,
    RESEARCH: 1,
    OPEN: 1,
    IN_PROGRESS: 0,
    PARKED: 1,
    NEEDS_DECISION: 1,
    DONE: 1,
  });
  assert.deepEqual(
    sortTicketsForTriage(doc.tickets).map((t) => t.fields.status),
    ["NEEDS_DECISION", "RESEARCH", "PARKED", "OPEN", "DONE"]
  );
  const reparsed = parseTicketsMarkdown(serializeTicketsMarkdown(doc));
  assert.equal(reparsed.tickets.find((t) => t.id === "T-003").fields.status, "RESEARCH");

  const dir = mkTempDir("research-flow");
  const passCmd = `\`"${process.execPath}" -e "process.exit(0)"\``;
  try {
    initGitRepo(dir);
    runCli(["add", "--cwd", dir, "--title", "Open implementation task", "--priority", "P2", "--verify", passCmd]);
    runCli(["add", "--cwd", dir, "--title", "Research low-priority API", "--status", "RESEARCH", "--priority", "P2"]);
    runCli(["add", "--cwd", dir, "--title", "Research high-priority auth flow", "--status", "RESEARCH", "--priority", "P0", "--feature", "auth"]);

    // Default `next` picks OPEN; `next --research` picks highest-priority RESEARCH (T-003)
    assert.equal(JSON.parse(runCli(["next", "--cwd", dir, "--json"])).ticket.id, "T-001");
    assert.equal(JSON.parse(runCli(["next", "--research", "--cwd", dir, "--json"])).ticket.id, "T-003");
    assert.match(runCli(["status", "--cwd", dir]), /2 RESEARCH · 1 OPEN/);

    // SessionStart surfaces RESEARCH count and top RESEARCH item
    const startMsg = runHook(HOOK_START, { workspacePaths: [dir], cwd: dir }).injectSteps[0].systemMessage.systemMessage;
    assert.match(startMsg, /2 RESEARCH, 1 OPEN/);
    assert.match(startMsg, /T-003 \[RESEARCH\/P0\]/);

    // Claiming RESEARCH defaults phase to `researching` and allows releasing back to RESEARCH
    const claimed = JSON.parse(runCli(["claim", "T-003", "--cwd", dir, "--agent", "agent-researcher", "--session-id", "conv-res-1", "--json"]));
    assert.equal(claimed.ok, true);
    assert.equal(claimed.ticket.fields.status, "IN_PROGRESS");
    assert.equal(claimed.agent.phase, "researching");
    assert.match(claimed.ticket.fields.owner, /phase: researching/);

    const relBack = JSON.parse(runCli(["release", "T-003", "--cwd", dir, "--agent", "agent-researcher", "--status", "RESEARCH", "--summary", "Paused after doc review.", "--json"]));
    assert.equal(relBack.ticket.fields.status, "RESEARCH");
    assert.equal(relBack.ticket.fields.owner, undefined);

    // Re-claim with `--phase planning` and promote to OPEN with concrete verify
    const claimedPlan = JSON.parse(runCli(["claim", "T-003", "--cwd", dir, "--agent", "agent-researcher", "--phase", "planning", "--json"]));
    assert.equal(claimedPlan.agent.phase, "planning");
    const promotedOpen = JSON.parse(runCli(["release", "T-003", "--cwd", dir, "--agent", "agent-researcher", "--status", "OPEN", "--goal", "Rotate refresh tokens on use.", "--verify", passCmd, "--summary", "Research done; promoted to OPEN.", "--json"]));
    assert.equal(promotedOpen.ticket.fields.status, "OPEN");
    assert.equal(promotedOpen.ticket.fields.verify, passCmd);

    // Claim T-002 and release with --question/--options (without --status) -> auto-promotes to NEEDS_DECISION
    runCli(["claim", "T-002", "--cwd", dir, "--agent", "agent-researcher", "--phase", "researching"]);
    const promotedDec = JSON.parse(runCli(["release", "T-002", "--cwd", dir, "--agent", "agent-researcher", "--question", "Which token TTL?", "--options", "15m | 1h", "--summary", "Needs product choice.", "--json"]));
    assert.equal(promotedDec.ticket.fields.status, "NEEDS_DECISION");
    assert.equal(promotedDec.handover.outcome_status, "NEEDS_DECISION");
    assert.equal(promotedDec.ticket.decisions[0].question, "Which token TTL? (Options: 15m / 1h)");
    assert.equal(JSON.parse(runCli(["next", "--research", "--cwd", dir, "--json"])).ticket, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("anti-slop gates block unsolicited markdown and prose comment dumps while allowing contracts, docstrings, and overrides", () => {
  const dir = mkTempDir("anti-slop");
  const passCmd = `\`"${process.execPath}" -e "process.exit(0)"\``;
  try {
    initGitRepo(dir);
    runCli(["add", "--cwd", dir, "--title", "Verify anti-slop gates", "--verify", passCmd]);

    // 1. Unsolicited root markdown blocks; allowed features/ doc passes; --allow-new-docs & env opt-out bypass
    fs.writeFileSync(path.join(dir, "SCRATCH_PLAN.md"), "# Scratch\n");
    const mdFail = JSON.parse(runCliExpectFail(["complete", "T-001", "--cwd", dir, "--json"]).stdout);
    assert.equal(mdFail.gate, "unsolicited_markdown");
    assert.deepEqual(mdFail.files, ["SCRATCH_PLAN.md"]);

    // --allow-new-docs overrides unsolicited_markdown (test on T-002 so T-001 stays open)
    runCli(["add", "--cwd", dir, "--title", "Allow new docs override", "--verify", passCmd]);
    const mdOverride = JSON.parse(runCli(["complete", "T-002", "--cwd", dir, "--allow-new-docs", "--json"]));
    assert.equal(mdOverride.ok, true);

    // Env opt-out also bypasses unsolicited_markdown
    runCli(["add", "--cwd", dir, "--title", "Env opt-out anti-slop", "--verify", passCmd]);
    assert.equal(JSON.parse(runCli(["complete", "T-003", "--cwd", dir, "--json"], { TICKET_TRACKER_ANTI_SLOP: "off" })).ok, true);

    // Remove scratch file and add an allowed features/ doc -> passes without override
    fs.unlinkSync(path.join(dir, "SCRATCH_PLAN.md"));
    fs.mkdirSync(path.join(dir, "features"), { recursive: true });
    fs.writeFileSync(path.join(dir, "features", "new-feature.md"), "# New Feature\n");

    // 2. Comment slop: 30 prose comment lines in index.js -> blocked
    const proseLines = Array.from({ length: 30 }, (_, i) => `// verbose comment line ${i + 1}`);
    fs.writeFileSync(path.join(dir, "index.js"), `${proseLines.join("\n")}\nexport const x = 2;\n`);
    const slopFail = JSON.parse(runCliExpectFail(["complete", "T-001", "--cwd", dir, "--json"]).stdout);
    assert.equal(slopFail.gate, "comment_slop");

    // --allow-comments overrides comment_slop
    runCli(["add", "--cwd", dir, "--title", "Allow comments override", "--verify", passCmd]);
    assert.equal(JSON.parse(runCli(["complete", "T-004", "--cwd", dir, "--allow-comments", "--json"])).ok, true);

    // 3. Yanluo @case/@story/@ui.click annotations, Rust /// docstrings, multi-line JSDoc, and CSS #id selectors are exempt
    const yanluoLines = Array.from({ length: 30 }, (_, i) =>
      i % 3 === 0 ? `// @story Flow ${i}` : i % 3 === 1 ? `// @ui.click #btn-${i}` : `// @case ok-${i} -> 200`
    );
    const jsDocLines = ["/**", ...Array.from({ length: 28 }, (_, i) => ` * JSDoc line ${i + 1}`), " */"];
    fs.writeFileSync(path.join(dir, "index.js"), `${yanluoLines.join("\n")}\n${jsDocLines.join("\n")}\nexport const x = 3;\n`);
    const rustDocLines = Array.from({ length: 30 }, (_, i) => (i === 0 ? "//! Module doc" : `/// Public doc line ${i}`));
    fs.writeFileSync(path.join(dir, "lib.rs"), `${rustDocLines.join("\n")}\npub fn run() {}\n`);
    const cssIds = Array.from({ length: 30 }, (_, i) => `#el-${i} { color: red; }`);
    fs.writeFileSync(path.join(dir, "app.css"), `${cssIds.join("\n")}\n`);

    const cleanDone = JSON.parse(runCli(["complete", "T-001", "--cwd", dir, "--skip-screenshot", "--json"]));
    assert.equal(cleanDone.ok, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("UI changes require persisted screenshot proof, walkthrough stamps proof & logs, and -uall counts untracked dirs", () => {
  const dir = mkTempDir("ui-walkthrough");
  const scratchDir = mkTempDir("scratch-shots");
  const passCmd = `\`"${process.execPath}" -e "process.exit(0)"\``;
  try {
    initGitRepo(dir);
    runCli(["add", "--cwd", dir, "--title", "Build hero view", "--budget", "30 min · diff <= 10 lines", "--verify", passCmd]);

    // 1. -uall expands files inside a brand-new untracked directory toward diff_budget
    fs.mkdirSync(path.join(dir, "newpkg"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "newpkg", "bulk.js"),
      Array.from({ length: 15 }, (_, i) => `export const n${i} = ${i};`).join("\n") + "\n"
    );
    const dirBudgetFail = JSON.parse(runCliExpectFail(["complete", "T-001", "--cwd", dir, "--json"]).stdout);
    assert.equal(dirBudgetFail.gate, "diff_budget");
    fs.rmSync(path.join(dir, "newpkg"), { recursive: true, force: true });

    // 2. UI test file alone does NOT require screenshot, but real .tsx / .html UI file DOES
    fs.writeFileSync(path.join(dir, "Hero.test.tsx"), "export const ok = true;\n");
    runCli(["add", "--cwd", dir, "--title", "UI test only", "--verify", passCmd]);
    assert.equal(JSON.parse(runCli(["complete", "T-002", "--cwd", dir, "--json"])).ok, true);

    fs.writeFileSync(path.join(dir, "page.html"), "<main><h1>Hello</h1></main>\n");
    const shotMissing = JSON.parse(runCliExpectFail(["complete", "T-001", "--cwd", dir, "--json"]).stdout);
    assert.equal(shotMissing.gate, "ui_screenshot");
    assert.deepEqual(shotMissing.uiFiles, ["page.html"]);

    // Reject non-image extension, spoofed PNG header, and blank/missing --walkthrough
    const badShot = path.join(scratchDir, "notes.txt");
    fs.writeFileSync(badShot, "not an image");
    assert.equal(JSON.parse(runCliExpectFail(["complete", "T-001", "--cwd", dir, "--screenshot", badShot, "--json"]).stdout).gate, "ui_screenshot");
    const fakePng = path.join(scratchDir, "fake.png");
    fs.writeFileSync(fakePng, "not-a-real-png");
    assert.equal(JSON.parse(runCliExpectFail(["complete", "T-001", "--cwd", dir, "--screenshot", fakePng, "--json"]).stdout).gate, "ui_screenshot");

    const tempPng = path.join(scratchDir, "hero-proof.png");
    fs.writeFileSync(tempPng, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    assert.equal(JSON.parse(runCliExpectFail(["complete", "T-001", "--cwd", dir, "--require-walkthrough", "--screenshot", tempPng, "--json"]).stdout).gate, "walkthrough");
    assert.equal(JSON.parse(runCliExpectFail(["complete", "T-001", "--cwd", dir, "--walkthrough", "   ", "--screenshot", tempPng, "--json"]).stdout).gate, "walkthrough");

    // 3. Passing --screenshot + --walkthrough persists proof into .tickets/proofs/T-001/, stamps proof & logs & events
    const completed = JSON.parse(
      runCli([
        "complete", "T-001", "--cwd", dir, "--require-walkthrough",
        "--walkthrough", "Opened page.html and verified hero heading renders cleanly.",
        "--screenshot", tempPng, "--json",
      ])
    );
    assert.equal(completed.ok, true);
    assert.match(completed.proof, /walkthrough=ok/);
    assert.match(completed.proof, /screenshot=hero-proof\.png/);
    assert.equal(completed.proof_screenshot, ".tickets/proofs/T-001/hero-proof.png");
    assert.ok(completed.ticket.logs.some((l) => /Walkthrough: Opened page\.html/.test(l.summary)));

    // Delete original temp screenshot -> persisted proof inside .tickets/proofs/T-001/ survives!
    fs.unlinkSync(tempPng);
    const persistedPath = path.join(dir, ".tickets", "proofs", "T-001", "hero-proof.png");
    assert.ok(fs.existsSync(persistedPath));
    assert.equal(fs.statSync(persistedPath).size, 8);

    const events = fs.readFileSync(path.join(dir, ".tickets", "events.jsonl"), "utf8").trim().split(/\r?\n/).map((l) => JSON.parse(l));
    assert.equal(events.at(-1).proof_screenshot, ".tickets/proofs/T-001/hero-proof.png");

    // --skip-screenshot bypasses screenshot requirement on UI changes
    runCli(["add", "--cwd", dir, "--title", "Non-visual html tweak", "--verify", passCmd]);
    assert.equal(JSON.parse(runCli(["complete", "T-003", "--cwd", dir, "--skip-screenshot", "--json"])).ok, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(scratchDir, { recursive: true, force: true });
  }
});

test("init-knowledge scaffolds lean Product/Principles/Features/feature docs with PG-/PR- IDs idempotently without overwriting", () => {
  const dir = mkTempDir("init-knowledge");
  try {
    const first = JSON.parse(runCli(["init-knowledge", "--cwd", dir, "--feature", "auth", "--json"]));
    assert.equal(first.ok, true);
    assert.deepEqual(first.created, ["Product.md", "Principles.md", "Features.md", "features/auth.md"]);
    const productMd = fs.readFileSync(path.join(dir, "Product.md"), "utf8");
    const principlesMd = fs.readFileSync(path.join(dir, "Principles.md"), "utf8");
    const featureMd = fs.readFileSync(path.join(dir, "features", "auth.md"), "utf8");
    assert.match(productMd, /## Vision[\s\S]+- \*\*\[PG-001\]/);
    assert.match(productMd, /## Target Users[\s\S]+- \*\*\[PG-002\]/);
    assert.match(productMd, /## Core Differentiators[\s\S]+1\. \*\*\[PG-003\]/);
    assert.match(productMd, /2\. \*\*\[PG-004\]/);
    assert.match(productMd, /## Success Metrics[\s\S]+- \*\*\[PG-005\]/);
    assert.match(principlesMd, /^- \*\*\[PR-001\]/m);
    assert.match(principlesMd, /^- \*\*\[PR-005\]/m);
    assert.match(principlesMd, /^- \*\*\[PR-006\] Crisp UI Copy/m);
    assert.match(fs.readFileSync(path.join(dir, "Features.md"), "utf8"), /\| `auth` \| Planned \|/);
    assert.match(featureMd, /## Justification[\s\S]+PG-001[\s\S]+PR-001/);
    assert.match(featureMd, /```mermaid[\s\S]+stateDiagram-v2/);

    // Second run preserves user edits unless --force is passed
    fs.writeFileSync(path.join(dir, "Product.md"), "# Custom Vision\n", "utf8");
    fs.writeFileSync(path.join(dir, "Principles.md"), "# Custom Principles\n", "utf8");
    const second = JSON.parse(runCli(["init-knowledge", "--cwd", dir, "--feature", "auth", "--json"]));
    assert.deepEqual(second.created, []);
    assert.deepEqual(second.skipped, ["Product.md", "Principles.md", "Features.md", "features/auth.md"]);
    assert.equal(fs.readFileSync(path.join(dir, "Product.md"), "utf8"), "# Custom Vision\n");
    assert.equal(fs.readFileSync(path.join(dir, "Principles.md"), "utf8"), "# Custom Principles\n");

    const forced = JSON.parse(runCli(["init-knowledge", "--cwd", dir, "--force", "--json"]));
    assert.deepEqual(forced.overwritten, ["Product.md", "Principles.md", "Features.md"]);
    assert.match(fs.readFileSync(path.join(dir, "Product.md"), "utf8"), /\[PG-001\]/);
    assert.match(fs.readFileSync(path.join(dir, "Principles.md"), "utf8"), /\[PR-001\]/);
    assert.match(fs.readFileSync(path.join(dir, "Principles.md"), "utf8"), /\[PR-006\]/);
    assert.equal(JSON.parse(runCliExpectFail(["init-knowledge", "--cwd", dir, "--feature", "../escape", "--json"]).stdout).ok, false);
    const bareDir = mkTempDir("init-bare");
    try {
      runCli(["init-knowledge", "--cwd", bareDir]);
      assert.match(runHook(HOOK_START, { workspacePaths: [bareDir], cwd: bareDir }).injectSteps[0].systemMessage.systemMessage, /0 features/);
    } finally { fs.rmSync(bareDir, { recursive: true, force: true }); }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("memory reflect/approve/prune/meditate loop and complete --reflect match Yanluo memory.json schema", () => {
  const dir = mkTempDir("memory-loop");
  const passCmd = `\`"${process.execPath}" -e "process.exit(0)"\``;
  try {
    initGitRepo(dir);
    const m1 = JSON.parse(runCli(["memory", "add", "--cwd", dir, "--text", "Always validate screenshot magic bytes before saving proofs.", "--category", "verification", "--ticket", "T-004", "--agent", "agent-a", "--json"]));
    assert.equal(m1.action, "added");
    assert.equal(m1.item.id, "MEM-001");
    assert.equal(m1.item.status, "new");
    assert.equal(m1.item.source_ticket, "T-004");

    // Exact normalized duplicate returns existing entry; invalid/bare category and stale-days fail cleanly
    const dup = JSON.parse(runCli(["memory", "add", "--cwd", dir, "--text", "always validate screenshot magic bytes before saving proofs", "--json"]));
    assert.equal(dup.action, "existing");
    assert.equal(dup.item.id, "MEM-001");
    runCliExpectFail(["memory", "add", "--cwd", dir, "--text", "Bad cat", "--category", "invalid"]);
    runCliExpectFail(["memory", "add", "--cwd", dir, "--text", "Bare cat", "--category"]);
    for (const badDays of [["--stale-days"], ["--stale-days", ""], ["--stale-days", "-2"], ["--stale-days", "abc"]]) {
      assert.equal(JSON.parse(runCliExpectFail(["memory", "meditate", "--cwd", dir, ...badDays, "--json"]).stdout).ok, false);
    }

    runCli(["memory", "add", "--cwd", dir, "--text", "Always validate screenshot magic bytes before saving proof files.", "--category", "verification"]);
    const m3 = JSON.parse(runCli(["memory", "add", "--cwd", dir, "--text", "Keep SessionStart injections strictly under eight lines.", "--category", "principle", "--json"]));
    assert.equal(m3.item.source_ticket, null);

    runCli(["add", "--cwd", dir, "--title", "Ship memory reflect", "--verify", passCmd]);
    assert.equal(JSON.parse(runCliExpectFail(["complete", "T-001", "--cwd", dir, "--reflect", "", "--json"]).stdout).gate, "reflect");
    assert.equal(JSON.parse(runCliExpectFail(["complete", "T-001", "--cwd", dir, "--reflect", "Lesson", "--reflect-category", "--json"]).stdout).gate, "reflect");
    const done = JSON.parse(runCli(["complete", "T-001", "--cwd", dir, "--agent", "agent-a", "--reflect", "Validate JSON schema parity against Yanluo store.rs before editing.", "--reflect-category", "gotcha", "--json"]));
    assert.equal(done.ok, true);
    assert.equal(done.reflected.action, "added");
    assert.equal(done.reflected.item.id, "MEM-004");
    assert.equal(done.reflected.item.source_ticket, "T-001");

    // Approve MEM-001 & MEM-003; prune MEM-004; verify exact Yanluo MemoryFile/MemoryEntry schema
    assert.equal(JSON.parse(runCli(["memory", "approve", "MEM-001", "--cwd", dir, "--json"])).item.status, "approved");
    runCli(["memory", "approve", "MEM-003", "--cwd", dir]);
    assert.equal(JSON.parse(runCli(["memory", "prune", "MEM-004", "--cwd", dir, "--json"])).item.status, "pruned");

    const memPath = path.join(dir, ".tickets", "memory.json");
    const rawMem = JSON.parse(fs.readFileSync(memPath, "utf8"));
    assert.equal(rawMem.schema_version, 1);
    assert.equal(typeof rawMem.updated_at, "string");
    assert.deepEqual(Object.keys(rawMem.items[0]).sort(), ["category", "created_at", "id", "source_ticket", "status", "text", "updated_at"]);
    assert.match(runCli(["memory", "list", "--cwd", dir]), /MEM-002 \[New\]/);
    assert.equal(JSON.parse(runCli(["memory", "list", "--cwd", dir, "--json"])).items.length, 3);
    assert.equal(JSON.parse(runCli(["memory", "list", "--cwd", dir, "--all", "--json"])).items.length, 4);

    // Add a stale unapproved entry (20d old), verify meditate detects near-dup + stale + promotion candidates
    runCli(["memory", "add", "--cwd", dir, "--text", "Stale unreviewed gotcha from earlier sprint.", "--category", "gotcha"]);
    const backdated = JSON.parse(fs.readFileSync(memPath, "utf8"));
    const oldIso = new Date(Date.now() - 20 * 86_400_000).toISOString();
    backdated.items[4].created_at = oldIso;
    backdated.items[4].updated_at = oldIso;
    fs.writeFileSync(memPath, JSON.stringify(backdated, null, 2));

    const medDry = JSON.parse(runCli(["memory", "meditate", "--cwd", dir, "--json"]));
    assert.equal(medDry.duplicates.length, 1);
    assert.equal(medDry.duplicates[0].id, "MEM-002");
    assert.equal(medDry.duplicates[0].duplicate_of, "MEM-001");
    assert.equal(medDry.stale.length, 1);
    assert.equal(medDry.stale[0].id, "MEM-005");
    assert.ok(medDry.promotionCandidates.some((p) => p.id === "MEM-003" && p.target === "Principles.md"));
    assert.ok(medDry.promotionCandidates.some((p) => p.id === "MEM-001" && p.target === "mechanical_check"));

    const medApplied = JSON.parse(runCli(["memory", "meditate", "--cwd", dir, "--apply", "--json"]));
    assert.deepEqual(medApplied.prunedIds, ["MEM-002"]);
    assert.equal(medApplied.activeCount, 3);
    const medStale = JSON.parse(runCli(["memory", "meditate", "--cwd", dir, "--apply", "--prune-stale", "--json"]));
    assert.deepEqual(medStale.prunedIds, ["MEM-005"]);
    assert.equal(medStale.activeCount, 2);

    const events = fs.readFileSync(path.join(dir, ".tickets", "events.jsonl"), "utf8").trim().split(/\r?\n/).map((l) => JSON.parse(l));
    for (const type of ["memory_add", "memory_approve", "memory_prune", "memory_meditate"]) {
      assert.ok(events.some((e) => e.type === type), `missing event ${type}`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("SessionStart progressive disclosure surfaces knowledge pointers and [New] memory counts within <= 8 lines", () => {
  const dir = mkTempDir("session-disclosure");
  const passCmd = `\`"${process.execPath}" -e "process.exit(0)"\``;
  try {
    initGitRepo(dir);
    runCli(["init-knowledge", "--cwd", dir, "--feature", "auth"]);
    fs.writeFileSync(path.join(dir, "features", "auth.md"), "# Auth\n\nSECRET_FEATURE_BODY_NEVER_DUMP\n", "utf8");
    fs.writeFileSync(path.join(dir, "features", "billing.md"), "# Billing\n", "utf8");
    runCli(["add", "--cwd", dir, "--title", "Wire auth flow", "--verify", passCmd]);
    runCli(["add", "--cwd", dir, "--title", "Wire billing flow", "--verify", passCmd]);
    runCli(["claim", "T-001", "--cwd", dir, "--agent", "agent-a", "--session-id", "conv-1", "--scope", "src/"]);
    runCli(["complete", "T-002", "--cwd", dir, "--agent", "agent-b", "--notes", "Done billing."]);
    runCli(["memory", "add", "--cwd", dir, "--text", "Prefer contract tests over mocks.", "--category", "principle"]);
    runCli(["memory", "add", "--cwd", dir, "--text", "Never dump feature docs on startup.", "--category", "pattern"]);
    runCli(["memory", "approve", "MEM-001", "--cwd", dir]);
    fs.writeFileSync(path.join(dir, "yanluo.config.json"), "{}\n");

    const out = runHook(HOOK_START, { workspacePaths: [dir], cwd: dir });
    const msg = out.injectSteps[0].systemMessage.systemMessage;
    assert.ok(msg.split("\n").length <= 8, `Expected <= 8 lines:\n${msg}`);
    assert.match(msg, /Project docs: Product\.md, Principles\.md, Features\.md \(2 features — load features\/<slug>\.md only for your active ticket\)\./);
    assert.match(msg, /Curated memory: 1 approved, 1 \[New\] \(review in yanluo tickets or tickets\.mjs memory list\)\./);
    assert.doesNotMatch(msg, /SECRET_FEATURE_BODY_NEVER_DUMP/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("idle agent TTL config validation and auto-eviction preserve working agents, recent_handovers, and clean repos", () => {
  const dir = mkTempDir("idle-ttl");
  const passCmd = `\`"${process.execPath}" -e "process.exit(0)"\``;
  try {
    assert.equal(loadConfig(dir).agentIdleTtlMin, 15);
    assert.equal(JSON.parse(runCli(["agents", "--cwd", dir, "--json"])).active.length, 0);
    assert.equal(JSON.parse(runCliExpectFail(["agents", "unregister", "ghost", "--cwd", dir, "--json"]).stdout).notFound, true);
    assert.equal(fs.existsSync(path.join(dir, ".tickets")), false);
    for (const [raw, expected] of [[0, 0], [5, 5], [-3, 15], ["bad", 15], [null, 15]]) {
      fs.writeFileSync(path.join(dir, ".ticket-tracker.json"), JSON.stringify({ agentIdleTtlMin: raw }));
      assert.equal(loadConfig(dir).agentIdleTtlMin, expected);
    }
    fs.rmSync(path.join(dir, ".ticket-tracker.json"));
    const prevEnv = process.env.TICKET_TRACKER_IDLE_TTL_MIN;
    try {
      process.env.TICKET_TRACKER_IDLE_TTL_MIN = "0"; assert.equal(loadConfig(dir).agentIdleTtlMin, 0);
      process.env.TICKET_TRACKER_IDLE_TTL_MIN = "bad"; assert.equal(loadConfig(dir).agentIdleTtlMin, 15);
    } finally { if (prevEnv === undefined) delete process.env.TICKET_TRACKER_IDLE_TTL_MIN; else process.env.TICKET_TRACKER_IDLE_TTL_MIN = prevEnv; }

    const now = Date.now(), oldIso = new Date(now - 20 * 60_000).toISOString(), staleIso = new Date(now - 45 * 60_000).toISOString();
    const memReg = {
      agents: [
        { id: "a-old", status: "idle", ticket_id: null, last_seen: oldIso },
        { id: "a-fresh", status: "idle", ticket_id: null, updated_at: new Date(now - 2 * 60_000).toISOString() },
        { id: "a-working", status: "working", ticket_id: "T-001", heartbeat_at: oldIso },
        { id: "a-locked-idle", status: "idle", ticket_id: "T-002", heartbeat_at: oldIso },
      ],
      recent_handovers: [{ agent_id: "a-old", ticket_id: "T-000", outcome_status: "DONE" }],
    };
    assert.deepEqual(pruneExpiredIdleAgents(memReg, 15, now).map((a) => a.id), ["a-old"]);
    assert.deepEqual([memReg.agents.map((a) => a.id), memReg.recent_handovers.length], [["a-fresh", "a-working", "a-locked-idle"], 1]);

    for (const t of ["Old idle", "Active work", "Fresh idle"]) runCli(["add", "--cwd", dir, "--title", t, "--verify", passCmd]);
    runCli(["claim", "T-001", "--cwd", dir, "--agent", "agent-old"]); runCli(["release", "T-001", "--cwd", dir, "--status", "OPEN"]);
    runCli(["claim", "T-002", "--cwd", dir, "--agent", "agent-working"]);
    runCli(["claim", "T-003", "--cwd", dir, "--agent", "agent-fresh"]); runCli(["release", "T-003", "--cwd", dir, "--status", "OPEN"]);
    const agentsPath = path.join(dir, ".tickets", "agents.json");
    const reg = JSON.parse(fs.readFileSync(agentsPath, "utf8"));
    for (const a of reg.agents) if (a.id !== "agent-fresh") a.heartbeat_at = a.id === "agent-working" ? staleIso : oldIso;
    fs.writeFileSync(agentsPath, JSON.stringify(reg, null, 2));

    const res = JSON.parse(runCli(["agents", "--cwd", dir, "--json"]));
    assert.deepEqual([res.evictedIdle.map((a) => a.id), res.active.map((a) => a.id), res.idle.map((a) => a.id), res.recentHandovers.length],
      [["agent-old"], ["agent-working"], ["agent-fresh"], 2]);
    assert.deepEqual(JSON.parse(fs.readFileSync(agentsPath, "utf8")).agents.map((a) => a.id), ["agent-working", "agent-fresh"]);

    fs.writeFileSync(path.join(dir, ".ticket-tracker.json"), JSON.stringify({ agentIdleTtlMin: 0 }));
    const resPrune = JSON.parse(runCli(["agents", "--prune", "--cwd", dir, "--json"]));
    assert.deepEqual([resPrune.pruned.map((a) => a.id), resPrune.evictedIdle.map((a) => a.id).sort(), resPrune.active.length, resPrune.idle.length, resPrune.recentHandovers.length],
      [["agent-working"], ["agent-fresh", "agent-working"], 0, 0, 2]);
    assert.equal(JSON.parse(fs.readFileSync(agentsPath, "utf8")).agents.length, 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("tickets.mjs agents unregister removes idle agents, refuses working locks without --force, and logs events", () => {
  const dir = mkTempDir("agents-unregister");
  const passCmd = `\`"${process.execPath}" -e "process.exit(0)"\``;
  try {
    for (const t of ["Worker task", "Idle task"]) runCli(["add", "--cwd", dir, "--title", t, "--verify", passCmd]);
    runCli(["claim", "T-001", "--cwd", dir, "--agent", "agent-worker"]);
    runCli(["claim", "T-002", "--cwd", dir, "--agent", "agent-idle"]); runCli(["release", "T-002", "--cwd", dir, "--status", "OPEN"]);
    const refused = JSON.parse(runCliExpectFail(["agents", "unregister", "agent-worker", "--cwd", dir, "--json"]).stdout);
    assert.equal(refused.ok, false); assert.match(refused.error, /--force/);
    assert.equal(JSON.parse(runCli(["agents", "--json", "unregister", "agent-idle", "--cwd", dir])).forced, false);
    const forced = JSON.parse(runCli(["agents", "unregister", "--force", "agent-worker", "--reason", "manual cleanup", "--cwd", dir, "--json"]));
    assert.equal(forced.ok && forced.forced, true);
    assert.equal(JSON.parse(runCliExpectFail(["agents", "unregister", "ghost-bot", "--cwd", dir, "--json"]).stdout).notFound, true);
    const persisted = JSON.parse(fs.readFileSync(path.join(dir, ".tickets", "agents.json"), "utf8"));
    assert.deepEqual([persisted.agents.length, persisted.recent_handovers.length], [0, 1]);
    const evts = fs.readFileSync(path.join(dir, ".tickets", "events.jsonl"), "utf8").trim().split(/\r?\n/).map((l) => JSON.parse(l)).filter((e) => e.type === "agent_unregister");
    assert.deepEqual([evts.map((e) => e.agent_id), evts[1].summary], [["agent-idle", "agent-worker"], "manual cleanup"]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("tickets.mjs complete --unregister and release --unregister preserve handover history and remove ephemeral agents", () => {
  const dir = mkTempDir("complete-release-unreg");
  const passCmd = `\`"${process.execPath}" -e "process.exit(0)"\``;
  try {
    initGitRepo(dir);
    for (const t of ["Complete ephemeral", "Release ephemeral", "Logged no-owner"]) runCli(["add", "--cwd", dir, "--title", t, "--verify", passCmd]);
    runCli(["claim", "T-001", "--cwd", dir, "--agent", "ephemeral-done", "--session-id", "conv-done"]);
    assert.equal(JSON.parse(runCli(["complete", "--unregister", "T-001", "--cwd", dir, "--json"])).unregistered, true);
    runCli(["claim", "T-002", "--cwd", dir, "--agent", "ephemeral-rel", "--session-id", "conv-rel"]);
    assert.equal(JSON.parse(runCli(["release", "--unregister", "T-002", "--cwd", dir, "--status", "PARKED", "--summary", "Paused", "--json"])).unregistered, true);
    runCli(["log", "T-003", "--cwd", dir, "--agent", "logged-bot", "--summary", "Working without owner field"]);
    assert.equal(JSON.parse(runCli(["complete", "T-003", "--cwd", dir, "--unregister", "--json"])).unregistered, true);
    const persisted = JSON.parse(fs.readFileSync(path.join(dir, ".tickets", "agents.json"), "utf8"));
    assert.equal(persisted.agents.length, 0);
    assert.deepEqual(persisted.recent_handovers.map((h) => [h.agent_id, h.ticket_id, h.outcome_status]),
      [["logged-bot", "T-003", "DONE"], ["ephemeral-rel", "T-002", "PARKED"], ["ephemeral-done", "T-001", "DONE"]]);
    const evts = fs.readFileSync(path.join(dir, ".tickets", "events.jsonl"), "utf8").trim().split(/\r?\n/).map((l) => JSON.parse(l)).filter((e) => e.type === "agent_unregister");
    assert.deepEqual(evts.map((e) => e.agent_id), ["ephemeral-done", "ephemeral-rel", "logged-bot"]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
