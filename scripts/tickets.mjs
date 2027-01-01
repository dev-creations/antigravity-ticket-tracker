#!/usr/bin/env node
import path from "node:path";
import {
  loadConfig,
  getTicketsFilePath,
  resolveWorkspaceRoot,
} from "./lib/workspace.mjs";
import {
  countByStatus,
  hasConcreteVerify,
  loadTicketsFile,
  nextTicketId,
  normalizePriority,
  normalizeStatus,
  saveTicketsFile,
  sortTicketsForTriage,
} from "./lib/parser.mjs";
import {
  blameToPriority,
  buildVerifyCommand,
  buildYanluoSyncKey,
  detectYanluo,
  discoverYanluoGaps,
  findUnsyncedFailures,
  readLastRun,
  runYanluoCheckRaw,
  runYanluoMapJson,
} from "./lib/yanluo.mjs";
import {
  extractForbiddenPaths,
  formatProofStamp,
  inspectGitDiff,
  matchForbiddenPaths,
  parseDiffBudget,
  runVerifyCommand,
  stripSurroundingBackticks,
} from "./lib/verify.mjs";

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith("--")) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(token);
    }
  }
  return { command: positional[0] || "help", args: positional.slice(1), flags };
}

function getWorkspace(flags) {
  const cwd = flags.cwd ? path.resolve(String(flags.cwd)) : process.cwd();
  return resolveWorkspaceRoot({ cwd }) || cwd;
}

function printJson(obj) {
  process.stdout.write(`${JSON.stringify(obj, null, 2)}\n`);
}

function cmdStatus(workspaceRoot, flags) {
  const config = loadConfig(workspaceRoot);
  const filePath = getTicketsFilePath(workspaceRoot, config);
  const { exists, doc } = loadTicketsFile(filePath);
  const counts = countByStatus(doc.tickets);
  const sorted = sortTicketsForTriage(doc.tickets);
  const yanluo = detectYanluo(workspaceRoot, config);
  const lastRun = readLastRun(yanluo);
  const unsynced = findUnsyncedFailures(doc.tickets, lastRun);

  const payload = {
    workspace: workspaceRoot,
    ticketsFile: filePath,
    exists,
    counts,
    active: sorted
      .filter((t) => t.fields.status !== "DONE")
      .map((t) => ({
        id: t.id,
        title: t.title,
        status: t.fields.status,
        priority: t.fields.priority,
        source: t.fields.source,
        verify: t.fields.verify || "",
        notes: t.fields.notes || "",
      })),
    yanluo: {
      detected: yanluo.detected,
      binaryAvailable: yanluo.binaryAvailable,
      hasSnapshot: yanluo.hasSnapshot,
      codebaseMapPath: yanluo.codebaseMapPath,
      lastRun: lastRun
        ? {
            passed: Boolean(lastRun.passed),
            primaryBlame: lastRun.primary_blame || null,
            failedChecks: Number(lastRun.failed_checks || 0),
            totalChecks: Number(lastRun.total_checks || 0),
            coveragePercent: lastRun.coverage_percent ?? null,
          }
        : null,
      unsyncedFailures: unsynced.length,
    },
  };

  if (flags.json) {
    printJson(payload);
    return;
  }

  console.log(`Workspace: ${workspaceRoot}`);
  console.log(
    `Tickets (${exists ? path.basename(filePath) : "not created yet"}): ` +
      `${counts.OPEN} OPEN · ${counts.IN_PROGRESS} IN_PROGRESS · ` +
      `${counts.PARKED} PARKED · ${counts.NEEDS_DECISION} NEEDS_DECISION · ${counts.DONE} DONE`
  );
  if (yanluo.detected) {
    const lr = payload.yanluo.lastRun;
    const lrSummary = lr
      ? `${lr.passed ? "VERIFIED" : "FAILED"} (${lr.failedChecks}/${lr.totalChecks} failed${lr.primaryBlame ? `, ${lr.primaryBlame}` : ""})`
      : "no last-run.json yet";
    console.log(
      `Yanluo: detected (CLI ${yanluo.binaryAvailable ? "available" : "not on PATH"}, ` +
        `snapshot ${yanluo.hasSnapshot ? "yes" : "no"}, last run: ${lrSummary}, ` +
        `unsynced failures: ${unsynced.length})`
    );
  }
}

function cmdList(workspaceRoot, flags) {
  const config = loadConfig(workspaceRoot);
  const filePath = getTicketsFilePath(workspaceRoot, config);
  const { exists, doc } = loadTicketsFile(filePath);
  const statusFilter = flags.status
    ? new Set(
        String(flags.status)
          .split(",")
          .map((s) => normalizeStatus(s))
      )
    : null;

  const tickets = sortTicketsForTriage(doc.tickets).filter(
    (t) => !statusFilter || statusFilter.has(t.fields.status)
  );

  if (flags.json) {
    printJson({
      workspace: workspaceRoot,
      ticketsFile: filePath,
      exists,
      tickets,
    });
    return;
  }

  if (!exists || tickets.length === 0) {
    console.log("No matching tickets found.");
    return;
  }

  for (const t of tickets) {
    const verify = t.fields.verify || "—";
    console.log(
      `${t.id} [${t.fields.status}] (${t.fields.priority}) ${t.title} | verify: ${verify}`
    );
    if (
      (t.fields.status === "PARKED" || t.fields.status === "NEEDS_DECISION") &&
      t.fields.notes &&
      t.fields.notes !== "—"
    ) {
      console.log(`    notes: ${t.fields.notes}`);
    }
  }
}

function cmdNext(workspaceRoot, flags) {
  const config = loadConfig(workspaceRoot);
  const filePath = getTicketsFilePath(workspaceRoot, config);
  const { doc } = loadTicketsFile(filePath);

  const openTickets = sortTicketsForTriage(doc.tickets).filter(
    (t) => t.fields.status === "OPEN"
  );
  const chosen =
    openTickets.find((t) => hasConcreteVerify(t)) || openTickets[0] || null;

  if (flags.json) {
    printJson({ ticket: chosen });
    return;
  }
  if (!chosen) {
    console.log("No OPEN tickets in Tickets.md.");
    return;
  }
  console.log(`${chosen.id} (${chosen.fields.priority}) · ${chosen.title}`);
  console.log(`  outcome:     ${chosen.fields.outcome || "—"}`);
  console.log(`  constraints: ${chosen.fields.constraints || "—"}`);
  console.log(`  verify:      ${chosen.fields.verify || "—"}`);
  console.log(`  budget:      ${chosen.fields.budget || "—"}`);
}

function cmdAdd(workspaceRoot, flags) {
  if (!flags.title || typeof flags.title !== "string") {
    console.error("Error: --title is required.");
    process.exit(1);
  }

  const config = loadConfig(workspaceRoot);
  const filePath = getTicketsFilePath(workspaceRoot, config);
  const { doc } = loadTicketsFile(filePath);

  const source = typeof flags.source === "string" ? flags.source.trim() : "manual";
  const verify = typeof flags.verify === "string" ? flags.verify.trim() : "";
  const hasVerify =
    verify !== "" &&
    verify !== "—" &&
    verify !== "-" &&
    verify.toLowerCase() !== "none";

  const status = flags.status
    ? normalizeStatus(flags.status)
    : hasVerify
    ? "OPEN"
    : "NEEDS_DECISION";

  // Deduplicate if an active ticket already matches the exact non-manual source or title.
  const normTitle = flags.title.trim().toLowerCase();
  const existing = doc.tickets.find((t) => {
    if (t.fields.status === "DONE") return false;
    if (source !== "manual" && source !== "session" && t.fields.source === source) {
      return true;
    }
    return t.title.trim().toLowerCase() === normTitle;
  });

  if (existing && !flags.force) {
    if (flags.notes) existing.fields.notes = String(flags.notes).trim();
    if (flags.verify) existing.fields.verify = verify;
    if (flags.outcome) existing.fields.outcome = String(flags.outcome).trim();
    if (flags.constraints) existing.fields.constraints = String(flags.constraints).trim();
    if (flags.budget) existing.fields.budget = String(flags.budget).trim();
    if (flags.priority) existing.fields.priority = normalizePriority(flags.priority);
    if (flags.status) existing.fields.status = status;
    if (flags.ref) existing.fields.ref = String(flags.ref).trim();
    if (flags.forbid_paths) existing.fields.forbid_paths = String(flags.forbid_paths).trim();
    saveTicketsFile(filePath, doc);
    if (flags.json) {
      printJson({ action: "updated_existing", ticket: existing, ticketsFile: filePath });
    } else {
      console.log(`Updated existing ticket ${existing.id}: ${existing.title}`);
    }
    return;
  }

  const ticket = {
    id: nextTicketId(doc.tickets),
    title: flags.title.trim(),
    fields: {
      status,
      priority: normalizePriority(flags.priority, "P2"),
      source,
      outcome:
        typeof flags.outcome === "string" && flags.outcome.trim()
          ? flags.outcome.trim()
          : flags.title.trim(),
      constraints:
        typeof flags.constraints === "string" && flags.constraints.trim()
          ? flags.constraints.trim()
          : "Do not weaken existing tests or touch unrelated files",
      verify: hasVerify ? verify : "—",
      budget:
        typeof flags.budget === "string" && flags.budget.trim()
          ? flags.budget.trim()
          : "45 min · diff <= 500 lines",
      notes:
        typeof flags.notes === "string" && flags.notes.trim()
          ? flags.notes.trim()
          : hasVerify
          ? "—"
          : "Needs deterministic verify command or human decision before execution.",
    },
    extraLines: [],
  };
  if (typeof flags.ref === "string" && flags.ref.trim()) {
    ticket.fields.ref = flags.ref.trim();
  }
  if (typeof flags.forbid_paths === "string" && flags.forbid_paths.trim()) {
    ticket.fields.forbid_paths = flags.forbid_paths.trim();
  }

  doc.tickets.push(ticket);
  saveTicketsFile(filePath, doc);

  if (flags.json) {
    printJson({ action: "added", ticket, ticketsFile: filePath });
  } else {
    console.log(`Added ${ticket.id} [${ticket.fields.status}] · ${ticket.title}`);
  }
}

function cmdUpdate(workspaceRoot, args, flags) {
  const id = (args[0] || "").trim().toUpperCase();
  if (!id) {
    console.error("Error: ticket ID (e.g. T-001) is required.");
    process.exit(1);
  }

  const config = loadConfig(workspaceRoot);
  const filePath = getTicketsFilePath(workspaceRoot, config);
  const { exists, doc } = loadTicketsFile(filePath);
  if (!exists) {
    console.error(`Error: ${filePath} does not exist.`);
    process.exit(1);
  }

  const ticket = doc.tickets.find((t) => t.id.toUpperCase() === id);
  if (!ticket) {
    console.error(`Error: ticket ${id} not found.`);
    process.exit(1);
  }

  if (typeof flags.title === "string" && flags.title.trim()) {
    ticket.title = flags.title.trim();
  }
  if (typeof flags.status === "string") {
    const nextStatus = normalizeStatus(flags.status, ticket.fields.status);
    if (
      nextStatus === "DONE" &&
      ticket.fields.status !== "DONE" &&
      hasConcreteVerify(ticket) &&
      !flags["force-done"]
    ) {
      const msg =
        `Refusing to mark ${ticket.id} DONE without running its deterministic verify gate. ` +
        `Run \`tickets.mjs complete ${ticket.id} --cwd "${workspaceRoot}"\` instead ` +
        `(or pass --force-done with --notes only when verified manually).`;
      if (flags.json) {
        printJson({ ok: false, error: msg, ticketId: ticket.id });
      } else {
        console.error(`Error: ${msg}`);
      }
      process.exit(1);
    }
    ticket.fields.status = nextStatus;
    if (nextStatus === "DONE" && flags["force-done"]) {
      ticket.fields.proof = formatProofStamp({
        source: "manual:force-done",
        exitCode: 0,
      });
    }
  }
  if (typeof flags.priority === "string") {
    ticket.fields.priority = normalizePriority(flags.priority, ticket.fields.priority);
  }
  for (const key of [
    "outcome",
    "constraints",
    "forbid_paths",
    "verify",
    "budget",
    "notes",
    "ref",
    "source",
  ]) {
    if (typeof flags[key] === "string") {
      ticket.fields[key] = flags[key].trim();
    }
  }

  saveTicketsFile(filePath, doc);
  if (flags.json) {
    printJson({ action: "updated", ticket, ticketsFile: filePath });
  } else {
    console.log(`Updated ${ticket.id} [${ticket.fields.status}] · ${ticket.title}`);
  }
}

function cmdComplete(workspaceRoot, args, flags) {
  const id = (args[0] || "").trim().toUpperCase();
  if (!id) {
    console.error("Error: ticket ID (e.g. T-001) is required.");
    process.exit(1);
  }

  const config = loadConfig(workspaceRoot);
  const filePath = getTicketsFilePath(workspaceRoot, config);
  const ticketsFileName = path.basename(filePath);
  const { exists, doc } = loadTicketsFile(filePath);
  if (!exists) {
    console.error(`Error: ${filePath} does not exist.`);
    process.exit(1);
  }

  const ticket = doc.tickets.find((t) => t.id.toUpperCase() === id);
  if (!ticket) {
    console.error(`Error: ticket ${id} not found.`);
    process.exit(1);
  }

  const failGate = (gate, reason, extra = {}) => {
    const payload = {
      ok: false,
      ticketId: ticket.id,
      gate,
      reason,
      ...extra,
    };
    if (flags.json) {
      printJson(payload);
    } else {
      console.error(`Gate failed [${gate}] for ${ticket.id}: ${reason}`);
      if (extra.outputTail) {
        console.error(`\n--- verify output ---\n${extra.outputTail}`);
      }
    }
    process.exit(1);
  };

  if (!hasConcreteVerify(ticket)) {
    failGate(
      "missing_verify",
      "Ticket has no deterministic verify command. Add a concrete `verify` command or set status to NEEDS_DECISION."
    );
  }

  const diff = inspectGitDiff(workspaceRoot, ticketsFileName);

  // Gate 1: Forbidden paths check (constraints / forbid_paths)
  const forbidden = extractForbiddenPaths(ticket);
  if (diff.isGitRepo && forbidden.length > 0 && !flags["skip-constraints"]) {
    const violations = matchForbiddenPaths(diff.touchedFiles, forbidden);
    if (violations.length > 0) {
      failGate(
        "forbidden_paths",
        `Modified forbidden path(s): ${violations
          .map((v) => `${v.file} (matches ${v.pattern})`)
          .join(", ")}`,
        { violations }
      );
    }
  }

  // Gate 2: Diff line budget check
  const diffCap = parseDiffBudget(ticket.fields.budget);
  if (
    diff.isGitRepo &&
    diffCap !== null &&
    !flags["skip-diff-budget"] &&
    diff.totalChangedLines > diffCap
  ) {
    failGate(
      "diff_budget",
      `Diff size ${diff.totalChangedLines} lines (+${diff.addedLines}/-${diff.deletedLines}) exceeds ticket budget (${diffCap} lines). Split the ticket or narrow the diff.`,
      { diff, diffCap }
    );
  }

  // Gate 3: Test-weakening / suppression check
  if (
    diff.isGitRepo &&
    !flags["allow-test-changes"] &&
    diff.testWeakeningSignals.length > 0
  ) {
    failGate(
      "test_integrity",
      `Potential test weakening detected: ${diff.testWeakeningSignals.join(
        "; "
      )}. Fix without weakening tests (or pass --allow-test-changes with --notes explaining why).`,
      { signals: diff.testWeakeningSignals }
    );
  }

  // Gate 4: Execute the ticket's deterministic verify command
  const timeoutSec = flags.timeout ? Number.parseInt(String(flags.timeout), 10) : 300;
  const timeoutMs =
    Number.isFinite(timeoutSec) && timeoutSec > 0 ? timeoutSec * 1000 : 300_000;
  const verifyCmd = stripSurroundingBackticks(ticket.fields.verify);
  const verifyRes = runVerifyCommand(verifyCmd, workspaceRoot, timeoutMs);
  if (!verifyRes.passed) {
    failGate(
      "verify_command",
      `Command \`${verifyRes.command}\` exited with code ${verifyRes.exitCode}${
        verifyRes.timedOut ? " (timed out)" : ""
      }`,
      {
        exitCode: verifyRes.exitCode,
        durationMs: verifyRes.durationMs,
        outputTail: verifyRes.outputTail,
      }
    );
  }

  // Gate 5: Optional Yanluo static/snapshot check (if not already run inside verify)
  const yanluo = detectYanluo(workspaceRoot, config);
  let yanluoChecked = false;
  if (
    yanluo.detected &&
    yanluo.binaryAvailable &&
    !flags["skip-yanluo"] &&
    !/\byanluo\s+check\b/i.test(verifyCmd)
  ) {
    const checkRes = runYanluoCheckRaw(workspaceRoot, yanluo, config);
    if (checkRes.ran) {
      if (!checkRes.passed) {
        failGate(
          "yanluo_check",
          `Yanluo gate failed (\`${checkRes.command}\`): ${checkRes.summary}`,
          { primaryBlame: checkRes.primaryBlame }
        );
      }
      yanluoChecked = true;
    }
  } else if (yanluo.detected && /\byanluo\s+check\b/i.test(verifyCmd)) {
    yanluoChecked = true;
  }

  const reviewVerdict =
    typeof flags["review-verdict"] === "string"
      ? flags["review-verdict"].trim().toUpperCase()
      : null;

  const proof = formatProofStamp({
    source: "tickets.mjs:complete",
    exitCode: 0,
    durationMs: verifyRes.durationMs,
    diff,
    yanluoChecked,
    reviewVerdict,
  });

  ticket.fields.status = "DONE";
  ticket.fields.proof = proof;
  if (typeof flags.ref === "string" && flags.ref.trim()) {
    ticket.fields.ref = flags.ref.trim();
  }
  if (typeof flags.forbid_paths === "string" && flags.forbid_paths.trim()) {
    ticket.fields.forbid_paths = flags.forbid_paths.trim();
  }
  if (typeof flags.notes === "string" && flags.notes.trim()) {
    ticket.fields.notes = flags.notes.trim();
  }

  saveTicketsFile(filePath, doc);

  const payload = {
    ok: true,
    action: "completed",
    ticket,
    ticketsFile: filePath,
    proof,
    verify: {
      command: verifyRes.command,
      exitCode: 0,
      durationMs: verifyRes.durationMs,
    },
    diff: diff.isGitRepo
      ? {
          addedLines: diff.addedLines,
          deletedLines: diff.deletedLines,
          totalChangedLines: diff.totalChangedLines,
        }
      : null,
    yanluoChecked,
  };

  if (flags.json) {
    printJson(payload);
  } else {
    console.log(`Completed ${ticket.id} [DONE] · ${ticket.title}`);
    console.log(`  proof: ${proof}`);
  }
}

function cmdSyncYanluo(workspaceRoot, flags) {
  const config = loadConfig(workspaceRoot);
  const yanluo = detectYanluo(workspaceRoot, config);
  const filePath = getTicketsFilePath(workspaceRoot, config);
  const { doc } = loadTicketsFile(filePath);

  if (!yanluo.detected) {
    const out = {
      detected: false,
      added: [],
      updated: [],
      resolved: [],
      passingCandidates: [],
      message: "No Yanluo configuration or logs found in this workspace.",
    };
    if (flags.json) printJson(out);
    else console.log(out.message);
    return;
  }

  const lastRun = readLastRun(yanluo);
  const liveCheck = yanluo.binaryAvailable
    ? runYanluoCheckRaw(workspaceRoot, yanluo, config)
    : { ran: false, diagnostics: [] };
  const mapData =
    flags["include-gaps"] || !lastRun
      ? runYanluoMapJson(workspaceRoot, yanluo)
      : null;

  const liveCheckFailures =
    liveCheck.ran && !liveCheck.passed && Array.isArray(liveCheck.diagnostics)
      ? liveCheck.diagnostics.map((d) => {
          const code = d.code || d.blame || "CHECK_ERR";
          const loc = d.location?.file
            ? `${d.location.file}:${d.location.line || 1}`
            : "";
          const msg = d.message || d.title || code;
          const slug = msg
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "_")
            .replace(/^_|_$/g, "")
            .slice(0, 40);
          return {
            engine: "model-checker",
            scenario_id: loc ? `${code}:${loc}` : `${code}:${slug || "check"}`,
            title: `${code}${d.message ? ` — ${d.message}` : ""}`,
            route: loc,
            blame: d.blame || liveCheck.primaryBlame || "SPEC_DEFECT",
            failed_checks: d.hint ? [msg, `Hint: ${d.hint}`] : [msg],
            repro_command: yanluo.hasSnapshot
              ? "yanluo check . --snapshot"
              : "yanluo check .",
          };
        })
      : [];

  const mapFailures = Array.isArray(mapData?.status?.failures)
    ? mapData.status.failures.map((mf) => ({
        engine: mf.engine || "yanluo",
        scenario_id: mf.target || mf.title || "unknown",
        title: mf.title || mf.target || "Yanluo check",
        route: mf.target || "",
        blame: mf.blame || "FAIL",
        failed_checks: mf.detail ? [mf.detail] : [],
        repro_command: mf.repro_command || null,
      }))
    : [];

  const mergedFailures = [];
  const seenKeys = new Set();
  const baseFailures =
    Array.isArray(lastRun?.failures) && lastRun.failures.length > 0
      ? [...liveCheckFailures, ...lastRun.failures]
      : [...liveCheckFailures, ...mapFailures];

  for (const f of baseFailures) {
    const k = buildYanluoSyncKey(f);
    if (!seenKeys.has(k)) {
      seenKeys.add(k);
      mergedFailures.push(f);
    }
  }
  const failures = mergedFailures;

  const added = [];
  const updated = [];
  const resolved = [];
  const passingCandidates = [];
  const activeFailureKeys = new Set();

  for (const f of failures) {
    const syncKey = buildYanluoSyncKey(f);
    activeFailureKeys.add(syncKey);

    const blame = f.blame || "FAIL";
    const route = f.route ? ` on ${f.route}` : "";
    const title = `[${blame}] Fix ${f.title || f.scenario_id || "Yanluo check"}${route}`;
    const checksText =
      Array.isArray(f.failed_checks) && f.failed_checks.length > 0
        ? f.failed_checks.slice(0, 3).join("; ")
        : "See .yanluo/logs/failures.md";
    const refParts = [];
    if (f.route) refParts.push(`target: ${f.route}`);
    if (f.screenshot_file) refParts.push(`screenshot: ${f.screenshot_file}`);
    if (f.trace_file) refParts.push(`trace: ${f.trace_file}`);

    const verifyCmd = buildVerifyCommand(f, yanluo);
    const priority = blameToPriority(blame);

    const existing = doc.tickets.find(
      (t) => t.fields.source === syncKey && t.fields.status !== "DONE"
    );

    if (existing) {
      existing.fields.priority = priority;
      existing.fields.verify = verifyCmd;
      if (refParts.length > 0) existing.fields.ref = refParts.join(" · ");
      if (!existing.fields.notes || existing.fields.notes === "—") {
        existing.fields.notes = checksText;
      }
      updated.push(existing.id);
    } else {
      const ticket = {
        id: nextTicketId(doc.tickets),
        title,
        fields: {
          status: "OPEN",
          priority,
          source: syncKey,
          outcome: `Resolve ${blame} for ${f.title || f.scenario_id}${route} so Yanluo passes`,
          constraints:
            "Do not weaken Yanluo @case/@http/@ui.action/@state/@story/@cleanup contracts or suppress assertions",
          verify: verifyCmd,
          budget: "45 min · diff <= 500 lines",
          notes: checksText,
        },
        extraLines: [],
      };
      if (refParts.length > 0) {
        ticket.fields.ref = refParts.join(" · ");
      }
      doc.tickets.push(ticket);
      added.push(ticket.id);
    }
  }

  // Optional coverage gap import (powered by `yanluo map . --json --with-status`)
  if (flags["include-gaps"]) {
    const gaps = discoverYanluoGaps(workspaceRoot, yanluo, mapData);
    for (const g of gaps.slice(0, 10)) {
      const sev = String(g.priority || "").toLowerCase();
      if (sev && !["high", "medium", "p0", "p1", "p2"].includes(sev)) continue;
      const target = g.path || g.title || "unknown";
      const category = String(g.category || "gap").toLowerCase();
      const syncKey = `yanluo:gap:${category}:${String(target).replace(/\s+/g, "_")}`;
      const exists = doc.tickets.some(
        (t) => t.fields.source === syncKey && t.fields.status !== "DONE"
      );
      if (exists) continue;

      const checkBase = yanluo.hasSnapshot
        ? "yanluo check . --snapshot"
        : "yanluo check .";
      const verifyCmd =
        g.verifyCommand && !g.verifyCommand.startsWith("yanluo check")
          ? `\`${checkBase} && ${g.verifyCommand}\``
          : `\`${g.verifyCommand || checkBase}\``;

      const ticket = {
        id: nextTicketId(doc.tickets),
        title: `[COVERAGE:${category}] ${g.title}`,
        fields: {
          status: "OPEN",
          priority: sev === "high" ? "P2" : "P3",
          source: syncKey,
          outcome: `Close coverage gap (${category}) for ${target} in domain ${g.domain} with a co-located Yanluo contract`,
          constraints:
            "Co-locate contracts in source files; do not alter existing passing contracts",
          verify: verifyCmd,
          budget: "30 min · diff <= 250 lines",
          ref: g.path ? `file: ${g.path} · domain: ${g.domain}` : `domain: ${g.domain}`,
          notes: `Imported from yanluo map --json --with-status (priority: ${g.priority})`,
        },
        extraLines: [],
      };
      doc.tickets.push(ticket);
      added.push(ticket.id);
    }
  }

  // Detect previously tracked Yanluo failure tickets that now pass
  for (const t of doc.tickets) {
    const src = t.fields.source || "";
    if (
      !src.startsWith("yanluo:") ||
      src.startsWith("yanluo:gap:") ||
      t.fields.status === "DONE" ||
      activeFailureKeys.has(src)
    ) {
      continue;
    }

    const isStaticModelTicket = src.startsWith("yanluo:model-checker:");
    const verifiedByLiveCheck = isStaticModelTicket && liveCheck.ran && liveCheck.passed;
    const verifiedByLastRun = Boolean(lastRun);

    if (!verifiedByLiveCheck && !verifiedByLastRun) continue;

    if (
      flags["resolve-passing"] &&
      (verifiedByLiveCheck || (verifiedByLastRun && lastRun.passed))
    ) {
      t.fields.status = "DONE";
      t.fields.proof = formatProofStamp({
        source: "tickets.mjs:sync-yanluo",
        exitCode: 0,
        yanluoChecked: true,
      });
      t.fields.notes = `Resolved in Yanluo run (${new Date(
        (lastRun && lastRun.timestamp_ms) || Date.now()
      ).toISOString()})`;
      resolved.push(t.id);
    } else {
      passingCandidates.push(t.id);
    }
  }

  const changed = added.length > 0 || updated.length > 0 || resolved.length > 0;
  if (changed && !flags["dry-run"]) {
    saveTicketsFile(filePath, doc);
  }

  const out = {
    detected: true,
    ticketsFile: filePath,
    dryRun: Boolean(flags["dry-run"]),
    lastRunPresent: Boolean(lastRun),
    lastRunPassed: lastRun ? Boolean(lastRun.passed) : null,
    added,
    updated,
    resolved,
    passingCandidates,
  };

  if (flags.json) {
    printJson(out);
    return;
  }

  console.log(
    `Yanluo sync${flags["dry-run"] ? " (dry-run)" : ""}: ` +
      `+${added.length} added, ~${updated.length} updated, ${resolved.length} resolved` +
      (passingCandidates.length > 0
        ? `, ${passingCandidates.length} passing candidate(s): ${passingCandidates.join(", ")}`
        : "")
  );
}

function printHelp() {
  console.log(`Usage: node scripts/tickets.mjs <command> [options]

Commands:
  status [--cwd <dir>] [--json]
  list [--cwd <dir>] [--status OPEN,PARKED,...] [--json]
  next [--cwd <dir>] [--json]
  add --title <text> [--outcome <text>] [--constraints <text>] [--forbid_paths <paths>]
      [--verify <cmd>] [--budget <text>] [--priority P0..P3] [--status <status>]
      [--source <src>] [--notes <text>] [--ref <text>] [--cwd <dir>] [--json]
  update <T-NNN> [--status <status>] [--priority P0..P3] [--notes <text>]
      [--verify <cmd>] [--outcome <text>] [--constraints <text>] [--forbid_paths <paths>]
      [--ref <text>] [--force-done] [--cwd <dir>] [--json]
  complete <T-NNN> [--notes <text>] [--ref <text>] [--review-verdict PASS]
      [--timeout <sec>] [--skip-diff-budget] [--allow-test-changes]
      [--skip-constraints] [--skip-yanluo] [--cwd <dir>] [--json]
  sync-yanluo [--cwd <dir>] [--include-gaps] [--resolve-passing] [--dry-run] [--json]
`);
}

const { command, args, flags } = parseArgs(process.argv.slice(2));
const workspaceRoot = getWorkspace(flags);

switch (command) {
  case "status":
    cmdStatus(workspaceRoot, flags);
    break;
  case "list":
    cmdList(workspaceRoot, flags);
    break;
  case "next":
    cmdNext(workspaceRoot, flags);
    break;
  case "add":
    cmdAdd(workspaceRoot, flags);
    break;
  case "update":
    cmdUpdate(workspaceRoot, args, flags);
    break;
  case "complete":
    cmdComplete(workspaceRoot, args, flags);
    break;
  case "sync-yanluo":
    cmdSyncYanluo(workspaceRoot, flags);
    break;
  default:
    printHelp();
    break;
}
