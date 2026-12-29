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
} from "./lib/yanluo.mjs";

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
    ticket.fields.status = normalizeStatus(flags.status, ticket.fields.status);
  }
  if (typeof flags.priority === "string") {
    ticket.fields.priority = normalizePriority(flags.priority, ticket.fields.priority);
  }
  for (const key of ["outcome", "constraints", "verify", "budget", "notes", "ref", "source"]) {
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
  const failures = Array.isArray(lastRun?.failures) ? lastRun.failures : [];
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
    const checksText = Array.isArray(f.failed_checks) && f.failed_checks.length > 0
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

  // Optional coverage gap import
  if (flags["include-gaps"]) {
    const gaps = discoverYanluoGaps(workspaceRoot, yanluo);
    for (const g of gaps.slice(0, 10)) {
      const sev = String(g.severity || g.priority || "").toLowerCase();
      if (sev && !["high", "medium", "p0", "p1"].includes(sev)) continue;
      const target = g.target || g.route || g.file_path || g.title || "unknown";
      const syncKey = `yanluo:gap:${String(target).replace(/\s+/g, "_")}`;
      const exists = doc.tickets.some(
        (t) => t.fields.source === syncKey && t.fields.status !== "DONE"
      );
      if (exists) continue;

      const ticket = {
        id: nextTicketId(doc.tickets),
        title: `[COVERAGE] Add Yanluo contract for ${target}`,
        fields: {
          status: "OPEN",
          priority: "P3",
          source: syncKey,
          outcome: `Cover ${target} with an appropriate co-located Yanluo contract (@story, @http, @ui.action, or @case)`,
          constraints: "Co-locate contracts in source files; do not alter existing passing contracts",
          verify: `\`${yanluo.hasSnapshot ? "yanluo check . --snapshot" : "yanluo check ."}\``,
          budget: "30 min · diff <= 250 lines",
          notes: g.detail || g.reason || g.message || "Discovered via Yanluo coverage gap analysis.",
        },
        extraLines: [],
      };
      doc.tickets.push(ticket);
      added.push(ticket.id);
    }
  }

  // Detect previously tracked Yanluo failure tickets that now pass in last-run.json
  if (lastRun) {
    for (const t of doc.tickets) {
      const src = t.fields.source || "";
      if (
        src.startsWith("yanluo:") &&
        !src.startsWith("yanluo:gap:") &&
        t.fields.status !== "DONE" &&
        !activeFailureKeys.has(src)
      ) {
        if (flags["resolve-passing"] && lastRun.passed) {
          t.fields.status = "DONE";
          t.fields.notes = `Resolved in Yanluo run (${new Date(
            lastRun.timestamp_ms || Date.now()
          ).toISOString()})`;
          resolved.push(t.id);
        } else {
          passingCandidates.push(t.id);
        }
      }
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
  add --title <text> [--outcome <text>] [--constraints <text>] [--verify <cmd>]
      [--budget <text>] [--priority P0..P3] [--status <status>] [--source <src>]
      [--notes <text>] [--ref <text>] [--cwd <dir>] [--json]
  update <T-NNN> [--status <status>] [--priority P0..P3] [--notes <text>]
      [--verify <cmd>] [--outcome <text>] [--constraints <text>] [--ref <text>]
      [--cwd <dir>] [--json]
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
  case "sync-yanluo":
    cmdSyncYanluo(workspaceRoot, flags);
    break;
  default:
    printHelp();
    break;
}
