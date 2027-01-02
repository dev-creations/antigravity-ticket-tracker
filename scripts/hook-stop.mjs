import fs from "node:fs";
import path from "node:path";
import {
  getGitStatus,
  getTicketsFilePath,
  hasUnresolvedFollowUpCues,
  loadConfig,
  readLastAssistantMessage,
  readStdinJson,
  resolveWorkspaceRoot,
} from "./lib/workspace.mjs";
import {
  hasConcreteVerify,
  loadTicketsFile,
  parseOwnerField,
  parseTicketsMarkdown,
} from "./lib/parser.mjs";
import {
  detectYanluo,
  findUnsyncedFailures,
  readLastRun,
  runYanluoCheckGate,
} from "./lib/yanluo.mjs";
import {
  hasVerificationProof,
  readTicketsAtGitHead,
} from "./lib/verify.mjs";
import {
  loadAgentsRegistry,
  releaseAgentTicket,
} from "./lib/agents.mjs";

function wasRecentlyModified(filePath, windowMs = 90_000) {
  try {
    if (!fs.existsSync(filePath)) return false;
    const stat = fs.statSync(filePath);
    return Date.now() - stat.mtimeMs <= windowMs;
  } catch {
    return false;
  }
}

function findUnverifiedNewlyDoneTickets(workspaceRoot, ticketsRelPath, currentDoc) {
  const headContent = readTicketsAtGitHead(workspaceRoot, ticketsRelPath);
  const alreadyDoneInHead = new Set();

  if (headContent !== null) {
    const headDoc = parseTicketsMarkdown(headContent);
    for (const t of headDoc.tickets) {
      if (t.fields.status === "DONE") {
        alreadyDoneInHead.add(t.id.toUpperCase());
      }
    }
  }

  return currentDoc.tickets.filter((t) => {
    if (t.fields.status !== "DONE") return false;
    if (alreadyDoneInHead.has(t.id.toUpperCase())) return false;
    if (!hasConcreteVerify(t)) return false;
    return !hasVerificationProof(t);
  });
}

function main() {
  const payload = readStdinJson();

  // Never loop: if a Stop hook already forced one continuation in this turn, allow stop.
  if (payload.continuationActive === true) {
    process.stdout.write("{}\n");
    return;
  }

  // Only inspect normal turn completions, never cancellations, errors, or budget stops.
  if (
    payload.terminationReason &&
    payload.terminationReason !== "NO_TOOL_CALL"
  ) {
    process.stdout.write("{}\n");
    return;
  }

  const workspaceRoot = resolveWorkspaceRoot(payload);
  if (!workspaceRoot) {
    process.stdout.write("{}\n");
    return;
  }

  const config = loadConfig(workspaceRoot);
  const ticketsPath = getTicketsFilePath(workspaceRoot, config);
  const ticketsFileName = path.basename(ticketsPath);
  const ticketsRelPath = path.relative(workspaceRoot, ticketsPath);
  const { exists, doc } = loadTicketsFile(ticketsPath);
  const git = getGitStatus(workspaceRoot, ticketsFileName);
  const yanluo = detectYanluo(workspaceRoot, config);

  const reasons = [];

  // 1. Optional Yanluo static/snapshot gate when code or contracts changed.
  let gateFailed = false;
  if (yanluo.detected && git.codeChangedFiles.length > 0) {
    const gate = runYanluoCheckGate(workspaceRoot, yanluo, config);
    if (gate.ran && !gate.passed) {
      gateFailed = true;
      const blameTag = gate.primaryBlame ? ` [${gate.primaryBlame}]` : "";
      reasons.push(
        `Yanluo gate failed${blameTag} (\`${gate.command}\`): ${gate.summary}. ` +
          `Fix the upstream defect without weakening contracts, or sync/park it in ${ticketsFileName} (via /tickets-sync-yanluo).`
      );
    }
  }

  // 2. Unsynced Yanluo failures from a fresh run (skip duplicate nag when step 1 already triggered).
  if (yanluo.detected && !gateFailed) {
    const lastRun = readLastRun(yanluo);
    const unsynced = findUnsyncedFailures(doc.tickets, lastRun);
    const freshLog = wasRecentlyModified(yanluo.lastRunJsonPath, 180_000);
    if (unsynced.length > 0 && (freshLog || git.codeChangedFiles.length > 0)) {
      reasons.push(
        `Yanluo recorded ${unsynced.length} failing check(s) in .yanluo/logs/last-run.json not yet tracked in ${ticketsFileName}. ` +
          `Sync them into ${ticketsFileName} (via /tickets-sync-yanluo or scripts/tickets.mjs sync-yanluo) before finishing.`
      );
    }
  }

  // 3. Catch tickets manually marked DONE without deterministic verification proof.
  if (exists && config.requireCompleteProof) {
    const unverifiedDone = findUnverifiedNewlyDoneTickets(
      workspaceRoot,
      ticketsRelPath,
      doc
    );
    if (unverifiedDone.length > 0) {
      const ids = unverifiedDone.map((t) => t.id).join(", ");
      reasons.push(
        `Ticket(s) ${ids} were marked DONE in ${ticketsFileName} without running deterministic verification. ` +
          `Run \`tickets.mjs complete <ID>\` so the verify command, diff budget, forbidden paths, and test-integrity checks execute in code.`
      );
    }
  }

  // 4. Reconcile any dangling active agent locks whose ticket is no longer IN_PROGRESS.
  if (exists) {
    try {
      const registry = loadAgentsRegistry(workspaceRoot, config);
      for (const a of registry.agents) {
        if (a.status !== "idle" && a.ticket_id) {
          const t = doc.tickets.find(
            (item) => item.id.toUpperCase() === String(a.ticket_id).toUpperCase()
          );
          if (!t || t.fields.status !== "IN_PROGRESS") {
            releaseAgentTicket(workspaceRoot, config, {
              agent: a.id,
              ticketId: a.ticket_id,
              ticketTitle: t?.title || a.ticket_title || "",
              outcomeStatus: t?.fields?.status || "CLOSED",
              summary: t?.fields?.notes || `Reconciled lock on ${a.ticket_id}`,
            });
          }
        }
      }
    } catch {
      // Non-fatal reconciliation.
    }
  }

  // 5. Ticket hygiene checks (low-noise).
  if (config.stopReminder) {
    const turnSessionId =
      [payload.conversationId, payload.sessionId]
        .find((v) => typeof v === "string" && v.trim())
        ?.trim() || null;
    const inProgress = exists
      ? doc.tickets.filter((t) => {
          if (t.fields.status !== "IN_PROGRESS") return false;
          if (!turnSessionId) return true;
          const ownerSession = parseOwnerField(t.fields.owner)?.sessionId || null;
          return !ownerSession || ownerSession === turnSessionId;
        })
      : [];

    if (inProgress.length > 0) {
      const ids = inProgress.map((t) => t.id).join(", ");
      reasons.push(
        `Ticket(s) ${ids} are still marked IN_PROGRESS (locked) in ${ticketsFileName}. ` +
          `Log your work via \`tickets.mjs log <ID>\` and close via \`tickets.mjs complete <ID>\` ` +
          `(or release/park via \`tickets.mjs release <ID> --status PARKED|RESEARCH|OPEN\`) before stopping.`
      );
    } else if (
      git.changedFiles.length > 0 &&
      !wasRecentlyModified(ticketsPath, 90_000)
    ) {
      const lastMsg = readLastAssistantMessage(payload.transcriptPath);
      if (hasUnresolvedFollowUpCues(lastMsg)) {
        reasons.push(
          `Your response mentions follow-up items, TODOs, or blockers while code changed, ` +
            `but ${ticketsFileName} was not updated. Persist any real open items into ${ticketsFileName} in the 4-field format (or conclude if none remain).`
        );
      }
    }
  }

  if (reasons.length === 0) {
    process.stdout.write("{}\n");
    return;
  }

  const out = {
    decision: "continue",
    reason: reasons.join("\n\n"),
  };
  process.stdout.write(`${JSON.stringify(out)}\n`);
}

try {
  main();
} catch {
  process.stdout.write("{}\n");
}
