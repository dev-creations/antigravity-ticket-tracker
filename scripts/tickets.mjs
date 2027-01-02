#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import {
  loadConfig,
  getTicketsFilePath,
  resolveWorkspaceRoot,
} from "./lib/workspace.mjs";
import {
  countByStatus,
  formatLogLine,
  formatOwnerField,
  getTicketGoal,
  hasConcreteVerify,
  hasOpenDecisions,
  loadTicketsFile,
  nextTicketId,
  normalizePriority,
  normalizeStatus,
  parseDecisionLine,
  parseLogLine,
  parseOwnerField,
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
  detectUiFiles,
  extractForbiddenPaths,
  findUnsolicitedMarkdown,
  formatProofStamp,
  inspectGitDiff,
  matchForbiddenPaths,
  parseDiffBudget,
  persistScreenshotProof,
  resolveScreenshotSource,
  runVerifyCommand,
  stripSurroundingBackticks,
} from "./lib/verify.mjs";
import {
  addInboxItem,
  addMemoryItem,
  appendEvent,
  claimAgentTicket,
  computePathOverlaps,
  ensureRuntimeDir,
  evictExpiredIdleAgents,
  heartbeatAgent,
  isAgentStale,
  loadAgentsRegistry,
  loadInbox,
  loadMemory,
  meditateMemory,
  normalizeMemoryCategory,
  normalizePathList,
  pruneStaleAgents,
  readRecentEvents,
  releaseAgentTicket,
  resolveAgentIdentity,
  resolveSessionId,
  unregisterAgent,
  updateInboxItem,
  updateMemoryItem,
  VALID_MEMORY_CATEGORIES,
} from "./lib/agents.mjs";

const BOOLEAN_FLAGS = new Set(
  "json force prune unregister all apply ui research dry-run force-done keep-status derive-decision include-gaps resolve-passing prune-stale require-walkthrough skip-walkthrough skip-screenshot allow-new-docs allow-comments skip-diff-budget allow-test-changes skip-constraints skip-yanluo".split(" ")
);

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  const multi = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith("--")) {
      const key = token.slice(2);
      const next = argv[i + 1];
      let val = true;
      if (!BOOLEAN_FLAGS.has(key) && next !== undefined && !next.startsWith("--")) {
        val = next;
        i++;
      }
      flags[key] = val;
      if (typeof val === "string") {
        if (!multi[key]) multi[key] = [];
        multi[key].push(val);
      }
    } else {
      positional.push(token);
    }
  }
  return { command: positional[0] || "help", args: positional.slice(1), flags, multi };
}

function getWorkspace(flags) {
  const cwd = flags.cwd ? path.resolve(String(flags.cwd)) : process.cwd();
  return resolveWorkspaceRoot({ cwd }) || cwd;
}

function printJson(obj) {
  process.stdout.write(`${JSON.stringify(obj, null, 2)}\n`);
}

function isConcreteVerifyValue(val) {
  const v = String(val || "").trim();
  return (
    v !== "" &&
    v !== "—" &&
    v !== "-" &&
    v.toLowerCase() !== "none" &&
    v.toLowerCase() !== "tbd"
  );
}

function formatOptionsSuffix(raw) {
  if (typeof raw !== "string" || !raw.trim()) return "";
  const parts = raw
    .split(/\s*\|\s*|\s*;;\s*/)
    .map((s) => s.trim())
    .filter(Boolean);
  return parts.length > 0 ? `(Options: ${parts.join(" / ")})` : "";
}

function collectDecisionInputs(flags, multi, fallbackSubject = "") {
  const items = [];
  if (Array.isArray(multi?.decision)) {
    items.push(...multi.decision);
  }
  if (typeof flags.decisions === "string" && flags.decisions.trim()) {
    for (const part of flags.decisions.split(/\s*;;\s*|\r?\n/)) {
      if (part.trim()) items.push(part.trim());
    }
  }
  if (typeof flags.question === "string" && flags.question.trim()) {
    const q = flags.question.trim();
    items.push(/^\[(?:open\??|resolved|done|x|\s*)\]/i.test(q) ? q : `[open?] ${q}`);
  }
  const parsed = items.map((raw) => parseDecisionLine(raw));
  const optionsSuffix = formatOptionsSuffix(flags.options);
  if (optionsSuffix) {
    const openTarget = [...parsed].reverse().find((d) => d.state === "open");
    if (openTarget) {
      if (!/\bOptions:/i.test(openTarget.question)) {
        openTarget.question = `${openTarget.question} ${optionsSuffix}`;
      }
    } else {
      const subj = String(fallbackSubject || "").trim();
      const prompt = subj
        ? subj.endsWith("?")
          ? `${subj} ${optionsSuffix}`
          : `Choose approach for ${subj} ${optionsSuffix}`
        : `Choose approach ${optionsSuffix}`;
      parsed.push(parseDecisionLine(`[open?] ${prompt}`));
    }
  }
  return parsed;
}

function derivePainpoint({
  workspaceRoot,
  config,
  doc,
  parentTicketId,
  identity,
  painpoint,
  painpointTitle,
  painpointVerify,
  painpointPriority,
  deriveDecision,
}) {
  const cleanPain = String(painpoint || "").trim();
  if (!cleanPain) return null;

  const hasVerify = isConcreteVerifyValue(painpointVerify);
  const title =
    String(painpointTitle || "").trim() ||
    cleanPain.split(/[.!?](?:\s|$)|\r?\n/)[0].trim().slice(0, 88) ||
    `Follow up painpoint from ${parentTicketId}`;
  const priority = normalizePriority(painpointPriority, "P2");

  // Hybrid rule:
  // 1. Concrete verify command (or explicit --derive-decision) -> create deduplicated ticket immediately.
  // 2. Ambiguous / product painpoint without verify -> queue in .tickets/inbox.json for 1-click approval.
  if (hasVerify || deriveDecision) {
    const slug = title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 40);
    const source = `painpoint:${parentTicketId}:${slug || "item"}`;
    const existing = doc.tickets.find(
      (t) =>
        t.fields.status !== "DONE" &&
        (t.fields.source === source ||
          t.title.trim().toLowerCase() === title.toLowerCase())
    );
    if (existing) {
      return { mode: "ticket_existing", ticket: existing };
    }

    const newTicket = {
      id: nextTicketId(doc.tickets),
      title,
      fields: {
        status: hasVerify ? "OPEN" : "NEEDS_DECISION",
        priority,
        source,
        derived_from: parentTicketId,
        goal: `Resolve painpoint surfaced during ${parentTicketId}: ${cleanPain}`,
        constraints: "Do not weaken existing tests or touch unrelated files",
        verify: hasVerify ? String(painpointVerify).trim() : "—",
        budget: "45 min · diff <= 400 lines",
        notes: hasVerify
          ? `Auto-derived from painpoint logged on ${parentTicketId} by ${identity.id}.`
          : `Auto-derived from painpoint logged on ${parentTicketId}; needs product decision or verify command.`,
      },
      decisions: hasVerify
        ? []
        : [
            parseDecisionLine(
              `[open?] How should we address this painpoint from ${parentTicketId}: ${cleanPain}`
            ),
          ],
      logs: [],
      extraLines: [],
    };
    doc.tickets.push(newTicket);
    appendEvent(workspaceRoot, config, {
      type: "derived_ticket",
      agent_id: identity.id,
      agent_label: identity.label,
      agent_color: identity.color,
      ticket_id: newTicket.id,
      ticket_title: newTicket.title,
      parent_ticket_id: parentTicketId,
      to_status: newTicket.fields.status,
      summary: `Auto-derived ${newTicket.id} from ${parentTicketId} painpoint: ${cleanPain}`,
    });
    return { mode: "ticket_created", ticket: newTicket };
  }

  const inboxRes = addInboxItem(workspaceRoot, config, {
    ticketId: parentTicketId,
    agent: identity,
    title,
    painpoint: cleanPain,
    suggestedPriority: priority,
    suggestedVerify: null,
  });
  if (inboxRes.action === "added") {
    appendEvent(workspaceRoot, config, {
      type: "inbox_add",
      agent_id: identity.id,
      agent_label: identity.label,
      agent_color: identity.color,
      ticket_id: parentTicketId,
      inbox_id: inboxRes.item.id,
      summary: `Logged painpoint proposal ${inboxRes.item.id}: ${inboxRes.item.title}`,
    });
  }
  return { mode: "inbox", item: inboxRes.item, action: inboxRes.action };
}

function emitAgentUnregisterEvent(workspaceRoot, config, relRes, sessionId, ticketId, verb) {
  if (!relRes?.unregistered) return;
  appendEvent(workspaceRoot, config, {
    type: "agent_unregister", agent_id: relRes.identity.id, agent_label: relRes.identity.label,
    agent_color: relRes.identity.color, session_id: relRes.handover?.session_id ?? sessionId,
    ticket_id: ticketId, summary: `Unregistered agent ${relRes.identity.id} on ${verb} of ${ticketId}`,
  });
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
  const registry = loadAgentsRegistry(workspaceRoot, config);
  const timeoutMin = config.agentLockTimeoutMin ?? 30;
  const activeAgents = registry.agents
    .filter((a) => a.status !== "idle")
    .map((a) => ({ ...a, stale: isAgentStale(a, timeoutMin) }));
  const overlaps = computePathOverlaps(registry.agents, timeoutMin);
  const inbox = loadInbox(workspaceRoot, config);
  const pendingInbox = inbox.items.filter((it) => it.status === "pending");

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
        feature: t.fields.feature || null,
        owner: parseOwnerField(t.fields.owner),
        goal: getTicketGoal(t),
        openDecisions: (t.decisions || []).filter((d) => d.state === "open").length,
        verify: t.fields.verify || "",
        notes: t.fields.notes || "",
        lastLog: t.logs?.length ? t.logs[t.logs.length - 1] : null,
      })),
    agents: {
      activeCount: activeAgents.filter((a) => !a.stale).length,
      staleCount: activeAgents.filter((a) => a.stale).length,
      active: activeAgents,
      overlaps,
      recentHandovers: registry.recent_handovers.slice(0, 8),
    },
    inbox: {
      pendingCount: pendingInbox.length,
      pending: pendingInbox,
    },
    recentEvents: readRecentEvents(workspaceRoot, config, 20),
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
      `${counts.RESEARCH} RESEARCH · ${counts.OPEN} OPEN · ${counts.IN_PROGRESS} IN_PROGRESS · ` +
      `${counts.PARKED} PARKED · ${counts.NEEDS_DECISION} NEEDS_DECISION · ${counts.DONE} DONE`
  );
  if (activeAgents.length > 0 || pendingInbox.length > 0) {
    console.log(
      `Agents: ${payload.agents.activeCount} active` +
        (payload.agents.staleCount > 0 ? ` (${payload.agents.staleCount} stale)` : "") +
        (overlaps.length > 0 ? ` · ${overlaps.length} path overlap(s)` : "") +
        ` · Painpoint Inbox: ${pendingInbox.length} pending`
    );
  }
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
    const owner = parseOwnerField(t.fields.owner);
    const ownerTag = owner ? ` @${owner.id}` : "";
    console.log(
      `${t.id} [${t.fields.status}] (${t.fields.priority})${ownerTag} ${t.title} | verify: ${verify}`
    );
    const openDecs = (t.decisions || []).filter((d) => d.state === "open");
    if (openDecs.length > 0) {
      for (const d of openDecs) {
        console.log(`    decision?: ${d.question}`);
      }
    }
    if (
      (t.fields.status === "PARKED" ||
        t.fields.status === "NEEDS_DECISION" ||
        t.fields.status === "RESEARCH") &&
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

  if (flags.research) {
    const researchTickets = sortTicketsForTriage(doc.tickets).filter(
      (t) => t.fields.status === "RESEARCH"
    );
    const chosen = researchTickets[0] || null;
    if (flags.json) {
      printJson({ ticket: chosen });
      return;
    }
    if (!chosen) {
      console.log("No RESEARCH tickets in Tickets.md.");
      return;
    }
    console.log(`${chosen.id} [RESEARCH] (${chosen.fields.priority}) · ${chosen.title}`);
    console.log(`  goal:        ${getTicketGoal(chosen) || "—"}`);
    if (chosen.fields.feature) console.log(`  feature:     ${chosen.fields.feature}`);
    console.log(`  notes:       ${chosen.fields.notes || "—"}`);
    return;
  }

  const openTickets = sortTicketsForTriage(doc.tickets).filter(
    (t) => t.fields.status === "OPEN" && !hasOpenDecisions(t)
  );
  const chosen =
    openTickets.find((t) => hasConcreteVerify(t)) || openTickets[0] || null;

  if (flags.json) {
    printJson({ ticket: chosen });
    return;
  }
  if (!chosen) {
    console.log("No actionable OPEN tickets in Tickets.md.");
    return;
  }
  console.log(`${chosen.id} (${chosen.fields.priority}) · ${chosen.title}`);
  console.log(`  goal:        ${getTicketGoal(chosen) || "—"}`);
  console.log(`  constraints: ${chosen.fields.constraints || "—"}`);
  console.log(`  verify:      ${chosen.fields.verify || "—"}`);
  console.log(`  budget:      ${chosen.fields.budget || "—"}`);
}

function cmdAdd(workspaceRoot, flags, multi) {
  if (!flags.title || typeof flags.title !== "string") {
    console.error("Error: --title is required.");
    process.exit(1);
  }

  const config = loadConfig(workspaceRoot);
  const filePath = getTicketsFilePath(workspaceRoot, config);
  const { doc } = loadTicketsFile(filePath);

  const source = typeof flags.source === "string" ? flags.source.trim() : "manual";
  const verify = typeof flags.verify === "string" ? flags.verify.trim() : "";
  const hasVerify = isConcreteVerifyValue(verify);
  const decisions = collectDecisionInputs(flags, multi, flags.title);
  const openDecisionExists = decisions.some((d) => d.state === "open");

  const status = flags.status
    ? normalizeStatus(flags.status)
    : hasVerify && !openDecisionExists
    ? "OPEN"
    : "NEEDS_DECISION";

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
    if (flags.goal) existing.fields.goal = String(flags.goal).trim();
    if (flags.outcome) existing.fields.outcome = String(flags.outcome).trim();
    if (flags.constraints) existing.fields.constraints = String(flags.constraints).trim();
    if (flags.budget) existing.fields.budget = String(flags.budget).trim();
    if (flags.priority) existing.fields.priority = normalizePriority(flags.priority);
    if (flags.status) existing.fields.status = status;
    if (flags.ref) existing.fields.ref = String(flags.ref).trim();
    if (flags.forbid_paths) existing.fields.forbid_paths = String(flags.forbid_paths).trim();
    if (flags["derived-from"]) {
      existing.fields.derived_from = String(flags["derived-from"]).trim().toUpperCase();
    }
    if (typeof flags.feature === "string" && flags.feature.trim()) {
      existing.fields.feature = flags.feature.trim();
    }
    if (decisions.length > 0) {
      existing.decisions = [...(existing.decisions || []), ...decisions];
      if (hasOpenDecisions(existing) && !flags.status) {
        existing.fields.status = "NEEDS_DECISION";
      }
    }
    saveTicketsFile(filePath, doc);
    if (flags.json) {
      printJson({ action: "updated_existing", ticket: existing, ticketsFile: filePath });
    } else {
      console.log(`Updated existing ticket ${existing.id}: ${existing.title}`);
    }
    return;
  }

  const fields = {
    status,
    priority: normalizePriority(flags.priority, "P2"),
    source,
  };
  if (typeof flags["derived-from"] === "string" && flags["derived-from"].trim()) {
    fields.derived_from = flags["derived-from"].trim().toUpperCase();
  }
  if (typeof flags.feature === "string" && flags.feature.trim()) {
    fields.feature = flags.feature.trim();
  }
  if (typeof flags.goal === "string" && flags.goal.trim()) {
    fields.goal = flags.goal.trim();
  }
  if (typeof flags.outcome === "string" && flags.outcome.trim()) {
    fields.outcome = flags.outcome.trim();
  }
  if (!fields.goal && !fields.outcome) {
    fields.goal = flags.title.trim();
  }
  fields.constraints =
    typeof flags.constraints === "string" && flags.constraints.trim()
      ? flags.constraints.trim()
      : "Do not weaken existing tests or touch unrelated files";
  fields.verify = hasVerify ? verify : "—";
  fields.budget =
    typeof flags.budget === "string" && flags.budget.trim()
      ? flags.budget.trim()
      : "45 min · diff <= 500 lines";
  fields.notes =
    typeof flags.notes === "string" && flags.notes.trim()
      ? flags.notes.trim()
      : status === "RESEARCH"
      ? "Needs empirical research (/tickets-research) before implementation."
      : hasVerify && !openDecisionExists
      ? "—"
      : "Needs clear goal/product decision or deterministic verify command before execution.";

  if (typeof flags.ref === "string" && flags.ref.trim()) {
    fields.ref = flags.ref.trim();
  }
  if (typeof flags.forbid_paths === "string" && flags.forbid_paths.trim()) {
    fields.forbid_paths = flags.forbid_paths.trim();
  }

  const ticket = {
    id: nextTicketId(doc.tickets),
    title: flags.title.trim(),
    fields,
    decisions,
    logs: [],
    extraLines: [],
  };

  doc.tickets.push(ticket);
  saveTicketsFile(filePath, doc);

  if (flags.agent || process.env.TICKET_TRACKER_AGENT) {
    const identity = resolveAgentIdentity({ agent: flags.agent, label: flags.label });
    appendEvent(workspaceRoot, config, {
      type: "add",
      agent_id: identity.id,
      agent_label: identity.label,
      agent_color: identity.color,
      ticket_id: ticket.id,
      ticket_title: ticket.title,
      to_status: ticket.fields.status,
      summary: `Created ${ticket.id}: ${ticket.title}`,
    });
  }

  if (flags.json) {
    printJson({ action: "added", ticket, ticketsFile: filePath });
  } else {
    console.log(`Added ${ticket.id} [${ticket.fields.status}] · ${ticket.title}`);
  }
}

function cmdClaim(workspaceRoot, args, flags) {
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

  if (ticket.fields.status === "DONE" && !flags.force) {
    const msg = `Ticket ${ticket.id} is already DONE. Reopen first or pass --force.`;
    if (flags.json) printJson({ ok: false, error: msg, ticketId: ticket.id });
    else console.error(`Error: ${msg}`);
    process.exit(1);
  }

  if (
    (ticket.fields.status === "NEEDS_DECISION" ||
      (ticket.fields.status !== "RESEARCH" && hasOpenDecisions(ticket))) &&
    !flags.force
  ) {
    const msg =
      `Ticket ${ticket.id} requires a product decision before work starts. ` +
      `Resolve open decisions with \`tickets.mjs decide ${ticket.id} --answer "..."\` first.`;
    if (flags.json) printJson({ ok: false, error: msg, ticketId: ticket.id });
    else console.error(`Error: ${msg}`);
    process.exit(1);
  }

  const scopePaths = normalizePathList(flags.scope || flags.files || "");
  const defaultPhase = ticket.fields.status === "RESEARCH" ? "researching" : "implementing";
  const phase = typeof flags.phase === "string" ? flags.phase.trim() : defaultPhase;
  const sessionId = resolveSessionId(flags["session-id"]);
  const summary =
    typeof flags.summary === "string" && flags.summary.trim()
      ? flags.summary.trim()
      : `Claimed ${ticket.id} (${phase}).`;

  const claimRes = claimAgentTicket(workspaceRoot, config, {
    agent: flags.agent,
    label: flags.label,
    color: flags.color,
    sessionId,
    ticketId: ticket.id,
    ticketTitle: ticket.title,
    phase,
    claimedPaths: scopePaths,
    summary,
    force: Boolean(flags.force),
  });

  if (!claimRes.ok) {
    const msg = `Ticket ${ticket.id} is already locked by active agent ${claimRes.conflict.id} (phase: ${claimRes.conflict.phase}, heartbeat: ${claimRes.conflict.heartbeat_at}).`;
    if (flags.json) {
      printJson({ ok: false, error: msg, conflict: claimRes.conflict, ticketId: ticket.id });
    } else {
      console.error(`Error: ${msg}`);
    }
    process.exit(1);
  }

  const prevStatus = ticket.fields.status;
  ticket.fields.status = "IN_PROGRESS";
  ticket.fields.owner = formatOwnerField({
    id: claimRes.agent.id,
    lockedAt: claimRes.agent.heartbeat_at,
    phase: claimRes.agent.phase,
    sessionId: claimRes.agent.session_id,
  });
  ticket.logs = Array.isArray(ticket.logs) ? ticket.logs : [];
  ticket.logs.push(
    parseLogLine(
      formatLogLine({
        agent: claimRes.agent.id,
        summary,
      })
    )
  );
  saveTicketsFile(filePath, doc);

  appendEvent(workspaceRoot, config, {
    type: "claim",
    agent_id: claimRes.agent.id,
    agent_label: claimRes.agent.label,
    agent_color: claimRes.agent.color,
    session_id: claimRes.agent.session_id,
    ticket_id: ticket.id,
    ticket_title: ticket.title,
    from_status: prevStatus,
    to_status: "IN_PROGRESS",
    phase: claimRes.agent.phase,
    claimed_paths: claimRes.agent.claimed_paths,
    summary,
  });

  const payload = {
    ok: true,
    action: "claimed",
    ticket,
    agent: claimRes.agent,
    overlaps: claimRes.overlaps,
    otherActive: claimRes.otherActive,
    relevantHandovers: claimRes.relevantHandovers,
    previousStaleOwner: claimRes.previousStaleOwner,
  };

  if (flags.json) {
    printJson(payload);
    return;
  }

  console.log(`Claimed ${ticket.id} [IN_PROGRESS] as ${claimRes.agent.id} (${claimRes.agent.phase})`);
  if (claimRes.previousStaleOwner) {
    console.log(`  took over stale lock from ${claimRes.previousStaleOwner}`);
  }
  if (claimRes.overlaps.length > 0) {
    console.log(
      `  WARNING path overlap: ${claimRes.overlaps
        .map((o) => `${o.agents.join(" & ")} on ${o.paths.join(", ")}`)
        .join("; ")}`
    );
  }
  if (claimRes.otherActive.length > 0) {
    console.log(
      `  Other active agents: ${claimRes.otherActive
        .map(
          (a) =>
            `${a.id} -> ${a.ticket_id} [${a.phase}]${a.session_id ? ` (session: ${a.session_id})` : ""}`
        )
        .join(" | ")}`
    );
  }
}

function cmdRelease(workspaceRoot, args, flags, multi) {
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

  const newDecisions = collectDecisionInputs(flags, multi, ticket.title);
  const addsOpenDecision = newDecisions.some((d) => d.state === "open");
  const nextStatus = flags.status
    ? normalizeStatus(flags.status, "OPEN")
    : addsOpenDecision
    ? "NEEDS_DECISION"
    : "OPEN";
  if (nextStatus === "DONE") {
    console.error(
      `Error: Use \`tickets.mjs complete ${ticket.id}\` to mark a ticket DONE.`
    );
    process.exit(1);
  }

  const prevStatus = ticket.fields.status;
  const parsedOwner = parseOwnerField(ticket.fields.owner);
  const explicitSession = typeof flags["session-id"] === "string" ? flags["session-id"].trim() : "";
  const sessionId = resolveSessionId(explicitSession || parsedOwner?.sessionId);
  const identity = resolveAgentIdentity({
    agent: flags.agent || parsedOwner?.id,
    label: flags.label,
    color: flags.color,
  });

  const summary =
    typeof flags.summary === "string" && flags.summary.trim()
      ? flags.summary.trim()
      : typeof flags.notes === "string" && flags.notes.trim()
      ? flags.notes.trim()
      : `Released ${ticket.id} -> ${nextStatus}.`;

  let derivedResult = null;
  if (typeof flags.painpoint === "string" && flags.painpoint.trim()) {
    derivedResult = derivePainpoint({
      workspaceRoot,
      config,
      doc,
      parentTicketId: ticket.id,
      identity,
      painpoint: flags.painpoint,
      painpointTitle: flags["painpoint-title"],
      painpointVerify: flags["painpoint-verify"],
      painpointPriority: flags["painpoint-priority"],
      deriveDecision: Boolean(flags["derive-decision"]),
    });
  }

  ticket.fields.status = nextStatus;
  delete ticket.fields.owner;
  for (const key of ["feature", "goal", "constraints", "forbid_paths", "verify", "budget", "notes", "ref"]) {
    if (typeof flags[key] === "string" && flags[key].trim()) {
      ticket.fields[key] = flags[key].trim();
    }
  }
  if (newDecisions.length > 0) {
    ticket.decisions = [...(ticket.decisions || []), ...newDecisions];
  }
  ticket.logs = Array.isArray(ticket.logs) ? ticket.logs : [];
  ticket.logs.push(
    parseLogLine(
      formatLogLine({
        agent: identity.id,
        summary,
        painpoint: typeof flags.painpoint === "string" ? flags.painpoint : "",
        derived: derivedResult?.ticket?.id || "",
        inboxId: derivedResult?.item?.id || "",
      })
    )
  );
  saveTicketsFile(filePath, doc);

  const relRes = releaseAgentTicket(workspaceRoot, config, {
    agent: identity.id,
    label: identity.label,
    color: identity.color,
    sessionId,
    ticketId: ticket.id,
    ticketTitle: ticket.title,
    outcomeStatus: nextStatus,
    summary,
    touchedFiles: normalizePathList(flags.files || ""),
    unregister: Boolean(flags.unregister),
  });

  appendEvent(workspaceRoot, config, {
    type: nextStatus === "PARKED" ? "park" : "release",
    agent_id: relRes.identity.id,
    agent_label: relRes.identity.label,
    agent_color: relRes.identity.color,
    session_id: relRes.handover?.session_id ?? sessionId,
    ticket_id: ticket.id,
    ticket_title: ticket.title,
    from_status: prevStatus,
    to_status: nextStatus,
    summary,
    painpoint: typeof flags.painpoint === "string" ? flags.painpoint.trim() : undefined,
  });
  emitAgentUnregisterEvent(workspaceRoot, config, relRes, sessionId, ticket.id, "release");

  const payload = {
    ok: true,
    action: "released",
    ticket,
    handover: relRes.handover,
    unregistered: relRes.unregistered,
    derived: derivedResult,
  };
  if (flags.json) printJson(payload);
  else console.log(`Released ${ticket.id} [${nextStatus}] by ${relRes.identity.id}${relRes.unregistered ? " (unregistered)" : ""}`);
}

function cmdLog(workspaceRoot, args, flags) {
  const id = (args[0] || "").trim().toUpperCase();
  if (!id) {
    console.error("Error: ticket ID (e.g. T-001) is required.");
    process.exit(1);
  }

  const summary =
    typeof flags.summary === "string" ? flags.summary.trim() : "";
  const painpoint =
    typeof flags.painpoint === "string" ? flags.painpoint.trim() : "";
  if (!summary && !painpoint) {
    console.error("Error: --summary (1-2 sentences) or --painpoint is required.");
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

  const parsedOwner = parseOwnerField(ticket.fields.owner);
  const explicitSession = typeof flags["session-id"] === "string" ? flags["session-id"].trim() : "";
  const sessionId = resolveSessionId(explicitSession || parsedOwner?.sessionId);
  const identity = resolveAgentIdentity({
    agent: flags.agent || parsedOwner?.id,
    label: flags.label,
    color: flags.color,
  });
  const phase =
    typeof flags.phase === "string" && flags.phase.trim()
      ? flags.phase.trim()
      : parsedOwner?.phase || "implementing";
  const touchedFiles = normalizePathList(flags.files || flags.scope || "");
  const effectiveSummary = summary || `Logged painpoint on ${ticket.id}.`;

  let derivedResult = null;
  if (painpoint) {
    derivedResult = derivePainpoint({
      workspaceRoot,
      config,
      doc,
      parentTicketId: ticket.id,
      identity,
      painpoint,
      painpointTitle: flags["painpoint-title"],
      painpointVerify: flags["painpoint-verify"],
      painpointPriority: flags["painpoint-priority"],
      deriveDecision: Boolean(flags["derive-decision"]),
    });
  }

  const agentEntry = heartbeatAgent(workspaceRoot, config, {
    agent: identity.id,
    label: identity.label,
    color: identity.color,
    sessionId,
    ticketId: ticket.id,
    ticketTitle: ticket.title,
    phase,
    summary: effectiveSummary,
    touchedFiles,
  });

  if (ticket.fields.status === "IN_PROGRESS") {
    ticket.fields.owner = formatOwnerField({
      id: agentEntry.id,
      lockedAt: agentEntry.heartbeat_at,
      phase: agentEntry.phase,
      sessionId: agentEntry.session_id,
    });
  }

  const formattedLine = formatLogLine({
    agent: agentEntry.id,
    summary: effectiveSummary,
    painpoint,
    derived: derivedResult?.ticket?.id || "",
    inboxId: derivedResult?.item?.id || "",
  });
  const parsedLog = parseLogLine(formattedLine);
  ticket.logs = Array.isArray(ticket.logs) ? ticket.logs : [];
  ticket.logs.push(parsedLog);
  saveTicketsFile(filePath, doc);

  appendEvent(workspaceRoot, config, {
    type: painpoint ? "painpoint" : "log",
    agent_id: agentEntry.id,
    agent_label: agentEntry.label,
    agent_color: agentEntry.color,
    session_id: agentEntry.session_id,
    ticket_id: ticket.id,
    ticket_title: ticket.title,
    phase: agentEntry.phase,
    summary: effectiveSummary,
    painpoint: painpoint || undefined,
    derived_ticket_id: derivedResult?.ticket?.id || undefined,
    inbox_id: derivedResult?.item?.id || undefined,
  });

  const payload = {
    ok: true,
    action: "logged",
    ticketId: ticket.id,
    log: parsedLog,
    agent: agentEntry,
    derived: derivedResult,
  };

  if (flags.json) {
    printJson(payload);
    return;
  }

  console.log(`Logged on ${ticket.id} (${agentEntry.id}): ${effectiveSummary}`);
  if (derivedResult?.ticket) {
    console.log(
      `  derived ticket: ${derivedResult.ticket.id} [${derivedResult.ticket.fields.status}] · ${derivedResult.ticket.title}`
    );
  } else if (derivedResult?.item) {
    console.log(
      `  painpoint inbox: ${derivedResult.item.id} [pending] · ${derivedResult.item.title}`
    );
  }
}

function cmdAgents(workspaceRoot, args, flags) {
  const config = loadConfig(workspaceRoot);
  const sub = (args[0] || "").toLowerCase();
  const fail = (p) => { if (flags.json) printJson(p); else console.error(`Error: ${p.error}`); process.exit(1); };
  if (sub === "unregister") {
    const agentId = (args[1] || "").trim();
    if (!agentId) fail({ ok: false, error: "Agent ID is required. Usage: tickets.mjs agents unregister <agent-id> [--force]" });
    const res = unregisterAgent(workspaceRoot, agentId, { config, force: Boolean(flags.force), reason: typeof flags.reason === "string" ? flags.reason.trim() : "" });
    if (!res.ok) fail(res);
    if (flags.json) printJson({ ok: true, action: "unregistered", agent: res.agent, forced: res.forced });
    else console.log(`Unregistered agent ${res.agent.id}${res.forced ? " (forced)" : ""}`);
    return;
  }
  if (sub && sub !== "list") fail({ ok: false, error: `Unknown agents subcommand: ${sub}. Use list | unregister <agent-id>.` });

  const timeoutMin = config.agentLockTimeoutMin ?? 30;
  const pruned = flags.prune ? pruneStaleAgents(workspaceRoot, config) : [];
  const evictedIdle = evictExpiredIdleAgents(workspaceRoot, config);

  const registry = loadAgentsRegistry(workspaceRoot, config);
  const active = registry.agents
    .filter((a) => a.status !== "idle")
    .map((a) => ({ ...a, stale: isAgentStale(a, timeoutMin) }));
  const overlaps = computePathOverlaps(registry.agents, timeoutMin);

  const payload = {
    workspace: workspaceRoot,
    active,
    idle: registry.agents.filter((a) => a.status === "idle"),
    overlaps,
    recentHandovers: registry.recent_handovers.slice(0, 10),
    pruned,
    evictedIdle: evictedIdle.map((a) => ({ id: a.id, heartbeat_at: a.heartbeat_at || a.last_seen || a.updated_at || null })),
  };

  if (flags.json) {
    printJson(payload);
    return;
  }

  if (active.length === 0) {
    console.log("No active agents.");
  } else {
    console.log("Active agents:");
    for (const a of active) {
      const staleTag = a.stale ? " [STALE]" : "";
      const sessionTag = a.session_id ? ` · session: ${a.session_id}` : "";
      const scope = a.claimed_paths?.length ? ` · paths: ${a.claimed_paths.join(", ")}` : "";
      console.log(
        `  ${a.id}${staleTag} -> ${a.ticket_id || "—"} [${a.phase}]${sessionTag}${scope}`
      );
      if (a.last_log) console.log(`    last: ${a.last_log}`);
    }
  }
  if (overlaps.length > 0) {
    console.log("Path overlaps:");
    for (const o of overlaps) {
      console.log(`  WARNING ${o.agents.join(" & ")} overlap on: ${o.paths.join(", ")}`);
    }
  }
  if (payload.recentHandovers.length > 0) {
    console.log("Recent handovers:");
    for (const h of payload.recentHandovers.slice(0, 5)) {
      console.log(
        `  ${h.agent_id} finished ${h.ticket_id} [${h.outcome_status}] — ${h.summary}`
      );
    }
  }
}

function cmdInbox(workspaceRoot, args, flags, multi) {
  const sub = (args[0] || "list").toLowerCase();
  const config = loadConfig(workspaceRoot);
  const filePath = getTicketsFilePath(workspaceRoot, config);

  if (sub === "list") {
    const inbox = loadInbox(workspaceRoot, config);
    const items = flags.all
      ? inbox.items
      : inbox.items.filter((it) => it.status === "pending");
    if (flags.json) {
      printJson({ workspace: workspaceRoot, items });
      return;
    }
    if (items.length === 0) {
      console.log("Painpoint inbox is empty.");
      return;
    }
    for (const it of items) {
      console.log(
        `${it.id} [${it.status}] (from ${it.ticket_id || "session"} by ${it.agent_id}) ${it.title}`
      );
      console.log(`    painpoint: ${it.painpoint}`);
    }
    return;
  }

  if (sub === "approve") {
    const ppId = (args[1] || "").trim().toUpperCase();
    if (!ppId) {
      console.error("Error: inbox item ID (e.g. PP-001) is required.");
      process.exit(1);
    }
    const inbox = loadInbox(workspaceRoot, config);
    const item = inbox.items.find((it) => String(it.id).toUpperCase() === ppId);
    if (!item) {
      console.error(`Error: inbox item ${ppId} not found.`);
      process.exit(1);
    }

    const { doc } = loadTicketsFile(filePath);
    const verify =
      typeof flags.verify === "string" && flags.verify.trim()
        ? flags.verify.trim()
        : item.suggested_verify || "";
    const hasVerify = isConcreteVerifyValue(verify);
    const requestedStatus = flags.status ? normalizeStatus(flags.status) : null;

    if (requestedStatus === "OPEN" && !hasVerify) {
      const msg = `Cannot promote ${item.id} to OPEN without a concrete --verify command.`;
      if (flags.json) printJson({ ok: false, error: msg, inboxId: item.id });
      else console.error(`Error: ${msg}`);
      process.exit(1);
    }

    const title =
      typeof flags.title === "string" && flags.title.trim()
        ? flags.title.trim()
        : item.title;
    const decisions = collectDecisionInputs(flags, multi, title);
    const hasOpenDec = decisions.some((d) => d.state === "open");
    const status = requestedStatus
      ? requestedStatus
      : hasVerify && !hasOpenDec
      ? "OPEN"
      : "NEEDS_DECISION";

    if (status === "NEEDS_DECISION" && !hasOpenDec) {
      const trimmedPain = String(item.painpoint || "").trim();
      if (trimmedPain.endsWith("?")) {
        decisions.push(parseDecisionLine(`[open?] ${trimmedPain}`));
      } else {
        const msg =
          `Cannot promote ${item.id} to NEEDS_DECISION without a concrete human question or options. ` +
          `Pass --verify <cmd> to promote as OPEN, or provide --question "..." [--options "Option A | Option B"] or --decisions "[open?] ...".`;
        if (flags.json) printJson({ ok: false, error: msg, inboxId: item.id });
        else console.error(`Error: ${msg}`);
        process.exit(1);
      }
    }

    const feature =
      typeof flags.feature === "string" && flags.feature.trim()
        ? flags.feature.trim()
        : "";
    const goal =
      typeof flags.goal === "string" && flags.goal.trim()
        ? flags.goal.trim()
        : status === "OPEN"
        ? item.painpoint
        : `Decide and implement: ${title}`;

    const ticket = {
      id: nextTicketId(doc.tickets),
      title,
      fields: {
        status,
        priority: normalizePriority(flags.priority, item.suggested_priority || "P2"),
        source: `painpoint:${item.ticket_id || "session"}:${item.id.toLowerCase()}`,
        ...(item.ticket_id ? { derived_from: item.ticket_id } : {}),
        ...(feature ? { feature } : {}),
        goal,
        constraints: "Do not weaken existing tests or touch unrelated files",
        verify: hasVerify ? verify : "—",
        budget: "45 min · diff <= 400 lines",
        notes: `Promoted from painpoint inbox ${item.id} (logged by ${item.agent_id}).`,
      },
      decisions,
      logs: [],
      extraLines: [],
    };
    doc.tickets.push(ticket);
    saveTicketsFile(filePath, doc);

    const updatedItem = updateInboxItem(workspaceRoot, config, item.id, {
      status: "promoted",
      promoted_ticket_id: ticket.id,
    });

    appendEvent(workspaceRoot, config, {
      type: "inbox_approve",
      agent_id: "user",
      agent_label: "User",
      agent_color: "#0f172a",
      ticket_id: ticket.id,
      ticket_title: ticket.title,
      inbox_id: item.id,
      to_status: ticket.fields.status,
      summary: `Promoted ${item.id} -> ${ticket.id} [${ticket.fields.status}]`,
    });

    if (flags.json) {
      printJson({ ok: true, action: "approved", item: updatedItem, ticket });
    } else {
      console.log(`Promoted ${item.id} -> ${ticket.id} [${ticket.fields.status}] · ${ticket.title}`);
    }
    return;
  }

  if (sub === "dismiss") {
    const ppId = (args[1] || "").trim().toUpperCase();
    if (!ppId) {
      console.error("Error: inbox item ID (e.g. PP-001) is required.");
      process.exit(1);
    }
    const updatedItem = updateInboxItem(workspaceRoot, config, ppId, {
      status: "dismissed",
      dismiss_reason: typeof flags.reason === "string" ? flags.reason.trim() : "",
    });
    if (!updatedItem) {
      console.error(`Error: inbox item ${ppId} not found.`);
      process.exit(1);
    }
    appendEvent(workspaceRoot, config, {
      type: "inbox_dismiss",
      agent_id: "user",
      agent_label: "User",
      agent_color: "#0f172a",
      inbox_id: updatedItem.id,
      summary: `Dismissed painpoint ${updatedItem.id}`,
    });
    if (flags.json) printJson({ ok: true, action: "dismissed", item: updatedItem });
    else console.log(`Dismissed ${updatedItem.id}`);
    return;
  }

  console.error(`Unknown inbox subcommand: ${sub}. Use list | approve | dismiss.`);
  process.exit(1);
}

function cmdDecide(workspaceRoot, args, flags) {
  const id = (args[0] || "").trim().toUpperCase();
  if (!id) {
    console.error("Error: ticket ID (e.g. T-001) is required.");
    process.exit(1);
  }
  const answer = typeof flags.answer === "string" ? flags.answer.trim() : "";
  if (!answer) {
    console.error("Error: --answer is required.");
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

  ticket.decisions = Array.isArray(ticket.decisions) ? ticket.decisions : [];
  const questionFilter =
    typeof flags.question === "string" ? flags.question.trim().toLowerCase() : "";

  let target = null;
  if (questionFilter) {
    target = ticket.decisions.find(
      (d) =>
        d.state === "open" && d.question.toLowerCase().includes(questionFilter)
    );
  } else {
    target = ticket.decisions.find((d) => d.state === "open");
  }

  if (target) {
    target.state = "resolved";
    target.answer = answer;
  } else {
    ticket.decisions.push({
      state: "resolved",
      question: questionFilter || "Product decision",
      answer,
      raw: "",
    });
  }

  if (typeof flags.verify === "string" && flags.verify.trim()) {
    ticket.fields.verify = flags.verify.trim();
  }
  if (typeof flags.goal === "string" && flags.goal.trim()) {
    ticket.fields.goal = flags.goal.trim();
  }

  const prevStatus = ticket.fields.status;
  if (
    ticket.fields.status === "NEEDS_DECISION" &&
    !hasOpenDecisions(ticket) &&
    hasConcreteVerify(ticket) &&
    !flags["keep-status"]
  ) {
    ticket.fields.status = "OPEN";
  }

  saveTicketsFile(filePath, doc);

  appendEvent(workspaceRoot, config, {
    type: "decision_resolved",
    agent_id: "user",
    agent_label: "User",
    agent_color: "#0f172a",
    ticket_id: ticket.id,
    ticket_title: ticket.title,
    from_status: prevStatus,
    to_status: ticket.fields.status,
    summary: `Decision recorded on ${ticket.id}: ${answer}`,
  });

  if (flags.json) {
    printJson({ ok: true, action: "decided", ticket });
  } else {
    console.log(`Recorded decision on ${ticket.id} [${ticket.fields.status}]`);
  }
}

function cmdUpdate(workspaceRoot, args, flags, multi) {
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

  const prevStatus = ticket.fields.status;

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
    "feature",
    "goal",
    "outcome",
    "constraints",
    "forbid_paths",
    "verify",
    "budget",
    "notes",
    "ref",
    "source",
    "derived_from",
  ]) {
    if (typeof flags[key] === "string") {
      ticket.fields[key] = flags[key].trim();
    }
  }

  const newDecisions = collectDecisionInputs(flags, multi, ticket.title);
  if (newDecisions.length > 0) {
    ticket.decisions = [...(ticket.decisions || []), ...newDecisions];
    if (hasOpenDecisions(ticket) && !flags.status) {
      ticket.fields.status = "NEEDS_DECISION";
    }
  }

  // If moving out of IN_PROGRESS, cleanly release any owner lock in Tickets.md and agents.json.
  if (prevStatus === "IN_PROGRESS" && ticket.fields.status !== "IN_PROGRESS") {
    const parsedOwner = parseOwnerField(ticket.fields.owner);
    delete ticket.fields.owner;
    if (parsedOwner || flags.agent) {
      const explicitSession = typeof flags["session-id"] === "string" ? flags["session-id"].trim() : "";
      releaseAgentTicket(workspaceRoot, config, {
        agent: flags.agent || parsedOwner?.id,
        sessionId: resolveSessionId(explicitSession || parsedOwner?.sessionId),
        ticketId: ticket.id,
        ticketTitle: ticket.title,
        outcomeStatus: ticket.fields.status,
        summary:
          typeof flags.notes === "string" && flags.notes.trim()
            ? flags.notes.trim()
            : `Updated ${ticket.id} -> ${ticket.fields.status}`,
      });
    }
  }

  saveTicketsFile(filePath, doc);

  if (prevStatus !== ticket.fields.status && (flags.agent || ticket.fields.owner)) {
    const parsedOwner = parseOwnerField(ticket.fields.owner);
    const identity = resolveAgentIdentity({ agent: flags.agent || parsedOwner?.id });
    appendEvent(workspaceRoot, config, {
      type: "status_change",
      agent_id: identity.id,
      agent_label: identity.label,
      agent_color: identity.color,
      ticket_id: ticket.id,
      ticket_title: ticket.title,
      from_status: prevStatus,
      to_status: ticket.fields.status,
      summary: `Moved ${ticket.id}: ${prevStatus} -> ${ticket.fields.status}`,
    });
  }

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

  // Gate 3b: Anti-slop checks (unsolicited markdown & prose comment dumps)
  if (diff.isGitRepo && config.antiSlopGates) {
    if (!flags["allow-new-docs"]) {
      const unsolicitedMd = findUnsolicitedMarkdown(diff.newFiles, ticketsFileName);
      if (unsolicitedMd.length > 0) {
        failGate("unsolicited_markdown", `Unsolicited new markdown file(s): ${unsolicitedMd.join(", ")}. Keep docs in allowed root files or features/, docs/, skills/, rules/, .github/ (or pass --allow-new-docs).`, { files: unsolicitedMd });
      }
    }
    if (!flags["allow-comments"] && diff.commentSlopSignals.length > 0) {
      failGate("comment_slop", `Excessive non-contract comments detected: ${diff.commentSlopSignals.join("; ")}. Keep code self-documenting (or pass --allow-comments).`, { signals: diff.commentSlopSignals });
    }
  }

  // Gate 3c: Self-dogfooding walkthrough check
  const walkthrough = typeof flags.walkthrough === "string" ? flags.walkthrough.trim() : "";
  const requireWalkthrough = (Boolean(config.requireWalkthrough) || Boolean(flags["require-walkthrough"])) && !flags["skip-walkthrough"];
  if ((requireWalkthrough && !walkthrough) || (flags.walkthrough !== undefined && !walkthrough)) {
    failGate("walkthrough", 'Self-dogfooding walkthrough required. Play through the workflow and pass --walkthrough "<1-2 sentences of steps verified>".');
  }

  // Gate 3d: UI screenshot proof check
  const uiFiles = diff.isGitRepo ? detectUiFiles(diff.touchedFiles) : [];
  const isUiTicket = Boolean(flags.ui) || uiFiles.length > 0;
  const requireScreenshot = Boolean(config.requireUiScreenshot) && isUiTicket && !flags["skip-screenshot"];
  let screenshotSource = null;
  if (flags.screenshot !== undefined) {
    const resolvedShot = resolveScreenshotSource(flags.screenshot, workspaceRoot);
    if (!resolvedShot.ok) failGate("ui_screenshot", resolvedShot.error);
    screenshotSource = resolvedShot;
  } else if (requireScreenshot) {
    failGate("ui_screenshot", `UI changes (${uiFiles.slice(0, 5).join(", ") || "--ui"}) require persisted screenshot proof. Pass --screenshot <path-to-png|jpg|webp> (or --skip-screenshot).`, { uiFiles });
  }

  const reflectText = typeof flags.reflect === "string" ? flags.reflect.trim() : "";
  const rawReflectCat = typeof flags["reflect-category"] === "string" ? flags["reflect-category"].trim().toLowerCase() : "";
  if (flags.reflect !== undefined && !reflectText) failGate("reflect", "--reflect requires a concise lesson string.");
  if (flags["reflect-category"] !== undefined && !VALID_MEMORY_CATEGORIES.includes(rawReflectCat)) {
    failGate("reflect", `Invalid --reflect-category "${rawReflectCat}". Use: ${VALID_MEMORY_CATEGORIES.join(", ")}.`);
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

  let screenshotProof = null;
  if (screenshotSource) {
    screenshotProof = persistScreenshotProof(screenshotSource.srcPath, ensureRuntimeDir(workspaceRoot, config), ticket.id, workspaceRoot);
  }

  const proof = formatProofStamp({
    source: "tickets.mjs:complete",
    exitCode: 0,
    durationMs: verifyRes.durationMs,
    diff,
    yanluoChecked,
    walkthrough: Boolean(walkthrough),
    screenshot: screenshotProof ? screenshotProof.filename : null,
    reviewVerdict,
  });

  const prevStatus = ticket.fields.status;
  const parsedOwner = parseOwnerField(ticket.fields.owner);
  const explicitSession = typeof flags["session-id"] === "string" ? flags["session-id"].trim() : "";
  const sessionId = resolveSessionId(explicitSession || parsedOwner?.sessionId);
  const flagAgent = typeof flags.agent === "string" && flags.agent.trim() ? flags.agent.trim() : null;
  const activeAgentId = flagAgent || parsedOwner?.id || (flags.unregister
    ? loadAgentsRegistry(workspaceRoot, config).agents.find((a) => a.status !== "idle" && String(a.ticket_id || "").toUpperCase() === ticket.id)?.id : null);
  const hasAgentContext = Boolean(activeAgentId || sessionId || process.env.TICKET_TRACKER_AGENT || process.env.AGY_AGENT_ID);
  const identity = resolveAgentIdentity({
    agent: activeAgentId,
    label: flags.label,
    color: flags.color,
  });

  let derivedResult = null;
  if (typeof flags.painpoint === "string" && flags.painpoint.trim()) {
    derivedResult = derivePainpoint({
      workspaceRoot,
      config,
      doc,
      parentTicketId: ticket.id,
      identity,
      painpoint: flags.painpoint,
      painpointTitle: flags["painpoint-title"],
      painpointVerify: flags["painpoint-verify"],
      painpointPriority: flags["painpoint-priority"],
      deriveDecision: Boolean(flags["derive-decision"]),
    });
  }

  ticket.fields.status = "DONE";
  ticket.fields.proof = proof;
  delete ticket.fields.owner;
  if (typeof flags.ref === "string" && flags.ref.trim()) {
    ticket.fields.ref = flags.ref.trim();
  }
  if (typeof flags.forbid_paths === "string" && flags.forbid_paths.trim()) {
    ticket.fields.forbid_paths = flags.forbid_paths.trim();
  }
  if (typeof flags.notes === "string" && flags.notes.trim()) {
    ticket.fields.notes = flags.notes.trim();
  }

  const completionSummary =
    typeof flags.notes === "string" && flags.notes.trim()
      ? flags.notes.trim()
      : `Verified (${(verifyRes.durationMs / 1000).toFixed(1)}s) and completed ${ticket.id}.`;

  const hadLogs = Boolean(ticket.logs && ticket.logs.length > 0);
  if (walkthrough) {
    ticket.logs = Array.isArray(ticket.logs) ? ticket.logs : [];
    ticket.logs.push(parseLogLine(formatLogLine({ agent: identity.id, summary: `Walkthrough: ${walkthrough}` })));
  }

  if (hasAgentContext || hadLogs || flags.painpoint) {
    ticket.logs = Array.isArray(ticket.logs) ? ticket.logs : [];
    ticket.logs.push(
      parseLogLine(
        formatLogLine({
          agent: identity.id,
          summary: completionSummary,
          painpoint: typeof flags.painpoint === "string" ? flags.painpoint : "",
          derived: derivedResult?.ticket?.id || "",
          inboxId: derivedResult?.item?.id || "",
        })
      )
    );
  }

  saveTicketsFile(filePath, doc);

  let reflectResult = null;
  if (reflectText) {
    reflectResult = addMemoryItem(workspaceRoot, config, {
      text: reflectText, category: rawReflectCat || "pattern", sourceTicket: ticket.id,
    });
    if (reflectResult.action === "added") {
      appendEvent(workspaceRoot, config, {
        type: "memory_add", agent_id: identity.id, agent_label: identity.label, agent_color: identity.color,
        session_id: sessionId, ticket_id: ticket.id, memory_id: reflectResult.item.id, to_status: "new",
        summary: `Captured memory ${reflectResult.item.id} (${reflectResult.item.category}): ${reflectResult.item.text}`,
      });
    }
  }

  let relRes = null;
  if (hasAgentContext) {
    relRes = releaseAgentTicket(workspaceRoot, config, {
      agent: identity.id,
      label: identity.label,
      color: identity.color,
      sessionId,
      ticketId: ticket.id,
      ticketTitle: ticket.title,
      outcomeStatus: "DONE",
      summary: completionSummary,
      touchedFiles: diff.isGitRepo ? diff.touchedFiles : [],
      unregister: Boolean(flags.unregister),
    });
  }
  if (hasAgentContext || screenshotProof) {
    appendEvent(workspaceRoot, config, {
      type: "complete",
      agent_id: identity.id,
      agent_label: identity.label,
      agent_color: identity.color,
      session_id: relRes?.handover?.session_id ?? sessionId,
      ticket_id: ticket.id,
      ticket_title: ticket.title,
      from_status: prevStatus,
      to_status: "DONE",
      duration_ms: verifyRes.durationMs,
      summary: completionSummary,
      ...(walkthrough ? { walkthrough } : {}),
      ...(screenshotProof ? { proof_screenshot: screenshotProof.relPath } : {}),
    });
    emitAgentUnregisterEvent(workspaceRoot, config, relRes, sessionId, ticket.id, "completion");
  }

  const payload = {
    ok: true,
    action: "completed",
    ticket,
    ticketsFile: filePath,
    proof,
    walkthrough: walkthrough || null,
    proof_screenshot: screenshotProof ? screenshotProof.relPath : null,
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
    unregistered: Boolean(relRes?.unregistered),
    derived: derivedResult,
    reflected: reflectResult,
  };

  if (flags.json) {
    printJson(payload);
  } else {
    console.log(`Completed ${ticket.id} [DONE] · ${ticket.title}`);
    console.log(`  proof: ${proof}`);
    if (relRes?.unregistered) console.log(`  agent: unregistered ${relRes.identity.id}`);
    if (screenshotProof) {
      console.log(`  screenshot: ${screenshotProof.relPath}`);
    }
    if (reflectResult?.item) {
      const badge = reflectResult.item.status === "new" ? "[New]" : `[${reflectResult.item.status}]`;
      console.log(`  memory: ${reflectResult.item.id} ${badge} (${reflectResult.item.category}) ${reflectResult.item.text}`);
    }
  }
}

function cmdMemory(workspaceRoot, args, flags) {
  const sub = (args[0] || "list").toLowerCase();
  const config = loadConfig(workspaceRoot);
  const fail = (msg) => { if (flags.json) printJson({ ok: false, error: msg }); else console.error(`Error: ${msg}`); process.exit(1); };

  if (sub === "list") {
    const memory = loadMemory(workspaceRoot, config);
    const items = flags.all ? memory.items : memory.items.filter((it) => it.status !== "pruned");
    const counts = {
      total: memory.items.length,
      new: memory.items.filter((it) => it.status === "new").length,
      approved: memory.items.filter((it) => it.status === "approved").length,
      pruned: memory.items.filter((it) => it.status === "pruned").length,
    };
    if (flags.json) return printJson({ workspace: workspaceRoot, items, counts });
    if (items.length === 0) return console.log("Project memory is empty.");
    for (const it of items) console.log(`${it.id} ${it.status === "new" ? "[New]" : `[${it.status}]`} (${[it.category, it.source_ticket].filter(Boolean).join(" · ")}) ${it.text}`);
    return;
  }

  if (sub === "add") {
    const text = typeof flags.text === "string" ? flags.text.trim() : "";
    if (!text) fail("--text is required.");
    const rawCat = typeof flags.category === "string" ? flags.category.trim().toLowerCase() : "";
    if (flags.category !== undefined && !VALID_MEMORY_CATEGORIES.includes(rawCat)) fail(`invalid --category "${rawCat}". Use: ${VALID_MEMORY_CATEGORIES.join(", ")}.`);
    const res = addMemoryItem(workspaceRoot, config, {
      text, category: normalizeMemoryCategory(rawCat, "pattern"),
      sourceTicket: typeof flags.ticket === "string" && flags.ticket.trim() ? flags.ticket.trim().toUpperCase() : null,
    });
    if (res.action === "added") {
      const identity = resolveAgentIdentity({ agent: flags.agent, label: flags.label });
      appendEvent(workspaceRoot, config, {
        type: "memory_add", agent_id: identity.id, agent_label: identity.label, agent_color: identity.color,
        ticket_id: res.item.source_ticket || undefined, memory_id: res.item.id, to_status: "new",
        summary: `Captured memory ${res.item.id} (${res.item.category}): ${res.item.text}`,
      });
    }
    const badge = res.item.status === "new" ? "[New]" : `[${res.item.status}]`;
    if (flags.json) printJson({ ok: true, action: res.action, item: res.item });
    else console.log(`${res.action === "added" ? "Added" : "Existing"} ${res.item.id} ${badge} (${res.item.category}): ${res.item.text}`);
    return;
  }

  if (sub === "approve" || sub === "prune") {
    const memId = (args[1] || "").trim().toUpperCase();
    if (!memId) fail("memory ID (e.g. MEM-001) is required.");
    const nextStatus = sub === "approve" ? "approved" : "pruned";
    const item = updateMemoryItem(workspaceRoot, config, memId, { status: nextStatus });
    if (!item) fail(`memory entry ${memId} not found.`);
    appendEvent(workspaceRoot, config, {
      type: sub === "approve" ? "memory_approve" : "memory_prune",
      agent_id: "user", agent_label: "User", agent_color: "#0f172a",
      ticket_id: item.source_ticket || undefined, memory_id: item.id, to_status: nextStatus,
      summary: `Memory ${item.id} marked ${nextStatus}`,
    });
    if (flags.json) printJson({ ok: true, action: nextStatus, item });
    else console.log(`Marked ${item.id} [${nextStatus}]: ${item.text}`);
    return;
  }

  if (sub === "meditate") {
    let staleDays = 14;
    if (flags["stale-days"] !== undefined) {
      const rawDays = typeof flags["stale-days"] === "string" ? flags["stale-days"].trim() : "";
      const parsedDays = rawDays !== "" ? Number(rawDays) : NaN;
      if (!Number.isFinite(parsedDays) || parsedDays < 0) fail("--stale-days must be a non-negative number.");
      staleDays = parsedDays;
    }
    const result = meditateMemory(workspaceRoot, config, {
      apply: Boolean(flags.apply), pruneStale: Boolean(flags["prune-stale"]), staleDays,
    });
    if (result.applied && result.prunedIds.length > 0) {
      appendEvent(workspaceRoot, config, {
        type: "memory_meditate", agent_id: "user", agent_label: "User", agent_color: "#0f172a",
        summary: `Meditated memory: pruned ${result.prunedIds.join(", ")}`,
      });
    }
    if (flags.json) return printJson({ ok: true, workspace: workspaceRoot, ...result });
    console.log(`Memory meditate (${result.activeCount} active): ${result.duplicates.length} duplicate(s), ${result.stale.length} stale [New], ${result.promotionCandidates.length} promotion candidate(s)${result.prunedIds.length ? ` · pruned: ${result.prunedIds.join(", ")}` : ""}`);
    for (const d of result.duplicates) console.log(`  dup (${d.reason}): ${d.id} overlaps ${d.duplicate_of} — ${d.text}`);
    for (const s of result.stale) console.log(`  stale (${s.age_days}d): ${s.id} — ${s.text}`);
    for (const p of result.promotionCandidates) console.log(`  promote -> ${p.target}: ${p.id} (${p.category}) — ${p.text}`);
    return;
  }

  fail(`Unknown memory subcommand: ${sub}. Use list | add | approve | prune | meditate.`);
}

function cmdInitKnowledge(workspaceRoot, flags) {
  let slug = null;
  if (flags.feature !== undefined) {
    const raw = typeof flags.feature === "string" ? flags.feature.trim().toLowerCase() : "";
    if (!raw || raw.includes("..") || raw.includes("/") || raw.includes("\\") || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(raw)) {
      const msg = "--feature must be a clean slug (a-z, 0-9, -, _).";
      if (flags.json) printJson({ ok: false, error: msg }); else console.error(`Error: ${msg}`);
      process.exit(1);
    }
    slug = raw;
  }
  const projectName = path.basename(workspaceRoot) || "Project";
  const featureRow = slug
    ? `| \`${slug}\` | Planned | Short one-line summary of ${slug}. | [features/${slug}.md](features/${slug}.md) |`
    : `<!-- | \`auth\` | Planned | User sign-in and session rotation. | [features/auth.md](features/auth.md) | -->`;
  const targets = [
    { rel: "Product.md", content: `# ${projectName}\n\n## Vision\n- **[PG-001] Core Vision:** Describe the core problem this project solves and the target outcome in 1-2 sentences.\n\n## Target Users\n- **[PG-002] Primary Operator:** Primary user or operator persona and what they accomplish.\n\n## Core Differentiators\n1. **[PG-003] Core Capability:** Key capability or invariant that differentiates this project and must never regress.\n2. **[PG-004] Operational Edge:** Second core advantage or workflow guarantee for users and agents.\n\n## Success Metrics\n- **[PG-005] Primary Outcome:** Measurable signal proving the product delivers on \`PG-001\`.\n\n## Non-Goals\n- Explicitly out-of-scope features or abstractions to avoid.\n` },
    { rel: "Principles.md", content: `# Engineering Principles\n\n> Keep rules short and actionable. Stable \`PR-NNN\` IDs let tickets and feature docs cite guardrails directly. Graduate recurring \`.tickets/memory.json\` lessons here or into mechanical checks.\n\n- **[PR-001] Deterministic Verification:** Verify every change deterministically before marking work \`DONE\`.\n- **[PR-002] Mechanical Checks Over Prose:** Prefer mechanical checks (types, linters, contract tests) over prose documentation.\n- **[PR-003] Focused Diffs, Zero Slop:** Keep diffs focused, bounded, and free of unsolicited scratch files or comment dumps.\n- **[PR-004] Test Integrity:** Never weaken tests or suppress diagnostics to make a gate pass.\n- **[PR-005] Real Human Gates:** Escalate genuine product/UX trade-offs via \`NEEDS_DECISION\` with concrete options.\n- **[PR-006] Crisp UI Copy (Zero Surface Slop):** Every visible label, badge, or subtitle must inform a decision or trigger an action — never leak internal plumbing/enums (e.g. backend adapter names, protocol names) or filler descriptions into primary chrome; move low-frequency metadata to secondary tabs or tooltips.\n` },
    { rel: "Features.md", content: `# Features\n\n> Index of project features. Load \`features/<slug>.md\` only when working on a ticket for that feature.\n\n| Feature | Status | Summary | Doc |\n| --- | --- | --- | --- |\n${featureRow}\n` },
  ];
  if (slug) {
    const title = slug.split(/[-_]+/).filter(Boolean).map((p) => p[0].toUpperCase() + p.slice(1)).join(" ");
    targets.push({ rel: `features/${slug}.md`, content: `# ${title}\n\n## Justification\nJustifies this feature against \`PG-001\` / \`PR-001\` in \`Product.md\` and \`Principles.md\`, and states the user or operator problem it solves.\n\n## Statechart (Operator POV)\n\`\`\`mermaid\nstateDiagram-v2\n  [*] --> Idle\n  Idle --> Active : trigger\n  Active --> Done : verify\n  Active --> Error : fail\n  Error --> Idle : retry\n\`\`\`\n\n## Walkthrough\n1. Exercise the primary flow and confirm the expected state transition.\n2. Exercise the failure path and confirm clean recovery.\n\n## Gotchas\n- Record non-obvious invariants or edge cases discovered during implementation.\n` });
  }
  const created = [], skipped = [], overwritten = [];
  for (const t of targets) {
    const abs = path.join(workspaceRoot, t.rel);
    const existed = fs.existsSync(abs);
    if (existed && !flags.force) { skipped.push(t.rel); continue; }
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, t.content, "utf8");
    (existed ? overwritten : created).push(t.rel);
  }
  const payload = { ok: true, workspace: workspaceRoot, created, skipped, overwritten };
  if (flags.json) return printJson(payload);
  console.log(`Knowledge scaffold — ${[created.length && `created: ${created.join(", ")}`, overwritten.length && `overwritten: ${overwritten.join(", ")}`, skipped.length && `skipped existing: ${skipped.join(", ")}`].filter(Boolean).join(" · ")}`);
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
          goal: `Resolve ${blame} for ${f.title || f.scenario_id}${route} so Yanluo passes`,
          constraints:
            "Do not weaken Yanluo @case/@http/@ui.action/@state/@story/@cleanup contracts or suppress assertions",
          verify: verifyCmd,
          budget: "45 min · diff <= 500 lines",
          notes: checksText,
        },
        decisions: [],
        logs: [],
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
          goal: `Close coverage gap (${category}) for ${target} in domain ${g.domain} with a co-located Yanluo contract`,
          constraints:
            "Co-locate contracts in source files; do not alter existing passing contracts",
          verify: verifyCmd,
          budget: "30 min · diff <= 250 lines",
          ref: g.path ? `file: ${g.path} · domain: ${g.domain}` : `domain: ${g.domain}`,
          notes: `Imported from yanluo map --json --with-status (priority: ${g.priority})`,
        },
        decisions: [],
        logs: [],
        extraLines: [],
      };
      doc.tickets.push(ticket);
      added.push(ticket.id);
    }
  }

  for (const t of doc.tickets) {
    const src = t.fields.source || "";
    if (
      !src.startsWith("yanluo:") ||
      src.startsWith("yanluo:gap:") ||
      src.startsWith("yanluo:audit-tests:") ||
      src.startsWith("yanluo:snapshot:") ||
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
      delete t.fields.owner;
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
  list [--cwd <dir>] [--status RESEARCH,NEEDS_DECISION,OPEN,PARKED,...] [--json]
  next [--research] [--cwd <dir>] [--json]
  add --title <text> [--feature <slug>] [--goal <text>] [--outcome <text>]
      [--decisions <q1 ;; q2>] [--question <text>] [--options <A | B>]
      [--constraints <text>] [--forbid_paths <paths>] [--verify <cmd>] [--budget <text>]
      [--priority P0..P3] [--status <status>] [--source <src>] [--derived-from <T-NNN>]
      [--notes <text>] [--ref <text>] [--cwd <dir>] [--json]
  claim <T-NNN> --agent <id> [--session-id <id>] [--label <name>] [--phase <phase>]
      [--scope <paths>] [--summary <text>] [--force] [--cwd <dir>] [--json]
  log <T-NNN> --agent <id> --summary <1-2 sentences> [--session-id <id>] [--phase <phase>]
      [--files <paths>] [--painpoint <text>] [--painpoint-verify <cmd>]
      [--painpoint-title <text>] [--painpoint-priority P0..P3] [--derive-decision]
      [--cwd <dir>] [--json]
  release <T-NNN> [--agent <id>] [--session-id <id>] [--status RESEARCH|OPEN|PARKED|NEEDS_DECISION]
      [--feature <slug>] [--goal <text>] [--verify <cmd>] [--question <text>] [--options <A | B>]
      [--summary <text>] [--painpoint <text>] [--notes <text>] [--files <paths>] [--unregister]
      [--cwd <dir>] [--json]
  decide <T-NNN> --answer <text> [--question <substr>] [--verify <cmd>] [--goal <text>]
      [--keep-status] [--cwd <dir>] [--json]
  agents [list|unregister <agent-id>] [--prune] [--force] [--reason <text>] [--cwd <dir>] [--json]
  inbox [list|approve <PP-NNN>|dismiss <PP-NNN>] [--verify <cmd>] [--feature <slug>]
      [--question <text>] [--options <A | B>] [--decisions <q>] [--status <status>]
      [--priority P0..P3] [--title <text>] [--goal <text>] [--all] [--cwd <dir>] [--json]
  update <T-NNN> [--status <status>] [--priority P0..P3] [--feature <slug>] [--notes <text>]
      [--goal <text>] [--verify <cmd>] [--outcome <text>] [--constraints <text>]
      [--forbid_paths <paths>] [--ref <text>] [--force-done] [--cwd <dir>] [--json]
  complete <T-NNN> [--agent <id>] [--session-id <id>] [--notes <text>] [--ref <text>]
      [--walkthrough <text>] [--screenshot <img-path>] [--ui] [--review-verdict PASS]
      [--reflect <lesson>] [--reflect-category pattern|principle|gotcha|verification]
      [--painpoint <text>] [--painpoint-verify <cmd>] [--unregister] [--timeout <sec>]
      [--require-walkthrough] [--skip-walkthrough] [--skip-screenshot] [--allow-new-docs]
      [--allow-comments] [--skip-diff-budget] [--allow-test-changes] [--skip-constraints]
      [--skip-yanluo] [--cwd <dir>] [--json]
  memory [list|add|approve <MEM-NNN>|prune <MEM-NNN>|meditate]
      [--text <lesson>] [--category pattern|principle|gotcha|verification] [--ticket <T-NNN>]
      [--apply] [--prune-stale] [--stale-days <N>] [--all] [--cwd <dir>] [--json]
  init-knowledge [--feature <slug>] [--force] [--cwd <dir>] [--json]
  sync-yanluo [--cwd <dir>] [--include-gaps] [--resolve-passing] [--dry-run] [--json]
`);
}

const { command, args, flags, multi } = parseArgs(process.argv.slice(2));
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
    cmdAdd(workspaceRoot, flags, multi);
    break;
  case "claim":
    cmdClaim(workspaceRoot, args, flags);
    break;
  case "release":
    cmdRelease(workspaceRoot, args, flags, multi);
    break;
  case "log":
    cmdLog(workspaceRoot, args, flags);
    break;
  case "decide":
    cmdDecide(workspaceRoot, args, flags);
    break;
  case "agents":
    cmdAgents(workspaceRoot, args, flags);
    break;
  case "inbox":
    cmdInbox(workspaceRoot, args, flags, multi);
    break;
  case "update":
    cmdUpdate(workspaceRoot, args, flags, multi);
    break;
  case "complete":
    cmdComplete(workspaceRoot, args, flags);
    break;
  case "memory":
    cmdMemory(workspaceRoot, args, flags);
    break;
  case "init-knowledge":
    cmdInitKnowledge(workspaceRoot, flags);
    break;
  case "sync-yanluo":
    cmdSyncYanluo(workspaceRoot, flags);
    break;
  default:
    printHelp();
    break;
}
