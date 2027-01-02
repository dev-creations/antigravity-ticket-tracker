import fs from "node:fs";
import path from "node:path";
import {
  getTicketsFilePath,
  loadConfig,
  readStdinJson,
  resolveWorkspaceRoot,
} from "./lib/workspace.mjs";
import {
  countByStatus,
  loadTicketsFile,
  sortTicketsForTriage,
} from "./lib/parser.mjs";
import {
  detectYanluo,
  findUnsyncedFailures,
  readLastRun,
} from "./lib/yanluo.mjs";
import {
  computePathOverlaps,
  isAgentStale,
  loadAgentsRegistry,
  loadInbox,
  loadMemory,
} from "./lib/agents.mjs";

function inspectProjectKnowledge(workspaceRoot) {
  const docs = ["Product.md", "Principles.md", "Features.md"].filter((f) => fs.existsSync(path.join(workspaceRoot, f)));
  const slugs = new Set();
  const hasFeaturesIndex = docs.includes("Features.md");
  if (hasFeaturesIndex) {
    try {
      for (const rawLine of fs.readFileSync(path.join(workspaceRoot, "Features.md"), "utf8").split(/\r?\n/)) {
        const t = rawLine.trim();
        if (!t.startsWith("|")) continue;
        const cols = t.replace(/^\|+|\|+$/g, "").split("|").map((c) => c.trim());
        const slug = cols.length >= 3 ? cols[0].replace(/^`+|`+$/g, "").trim() : "";
        if (slug && !/^feature$/i.test(slug) && !/^[-:\s]+$/.test(slug)) slugs.add(slug.toLowerCase());
      }
    } catch {}
  }
  try {
    for (const e of fs.readdirSync(path.join(workspaceRoot, "features"), { withFileTypes: true })) {
      if (e.isFile() && e.name.toLowerCase().endsWith(".md")) slugs.add(e.name.slice(0, -3).toLowerCase());
    }
  } catch {}
  if (!hasFeaturesIndex && slugs.size > 0) docs.push("features/");
  return { docs, hasFeaturesIndex, featureCount: slugs.size };
}

function main() {
  const payload = readStdinJson();
  const workspaceRoot = resolveWorkspaceRoot(payload);
  if (!workspaceRoot) {
    process.stdout.write("{}\n");
    return;
  }

  const config = loadConfig(workspaceRoot);
  if (!config.sessionStartContext) {
    process.stdout.write("{}\n");
    return;
  }

  const ticketsPath = getTicketsFilePath(workspaceRoot, config);
  const { exists, doc } = loadTicketsFile(ticketsPath);
  const yanluo = detectYanluo(workspaceRoot, config);
  const registry = loadAgentsRegistry(workspaceRoot, config);
  const inbox = loadInbox(workspaceRoot, config);
  const memory = loadMemory(workspaceRoot, config);
  const knowledge = inspectProjectKnowledge(workspaceRoot);
  const timeoutMin = config.agentLockTimeoutMin ?? 30;
  const activeAgents = registry.agents.filter(
    (a) => a.status !== "idle" && !isAgentStale(a, timeoutMin)
  );
  const pendingInbox = inbox.items.filter((it) => it.status === "pending");
  const newMemoryCount = memory.items.filter((it) => it.status === "new").length;
  const approvedMemoryCount = memory.items.filter((it) => it.status === "approved").length;
  const activeMemoryCount = newMemoryCount + approvedMemoryCount;

  if (!exists && !yanluo.detected && activeAgents.length === 0 && knowledge.docs.length === 0 && activeMemoryCount === 0) {
    process.stdout.write("{}\n");
    return;
  }

  const lines = [];
  if (exists) {
    const counts = countByStatus(doc.tickets);
    const fileName = path.basename(ticketsPath);
    const researchPart = counts.RESEARCH > 0 ? `${counts.RESEARCH} RESEARCH, ` : "";
    lines.push(
      `[ticket-tracker] ${fileName}: ${researchPart}${counts.OPEN} OPEN, ${counts.IN_PROGRESS} IN_PROGRESS, ` +
        `${counts.PARKED} PARKED, ${counts.NEEDS_DECISION} NEEDS_DECISION, ${counts.DONE} DONE` +
        (pendingInbox.length > 0 ? ` · ${pendingInbox.length} pending painpoint(s) in inbox.` : ".")
    );

    const active = sortTicketsForTriage(doc.tickets)
      .filter((t) => t.fields.status !== "DONE")
      .slice(0, 4);
    if (active.length > 0) {
      const preview = active
        .map((t) => `${t.id} [${t.fields.status}/${t.fields.priority}] ${t.title}`)
        .join(" | ");
      lines.push(`[ticket-tracker] Top items: ${preview}`);
    }
  }

  if (activeAgents.length > 0) {
    const overlaps = computePathOverlaps(registry.agents, timeoutMin);
    const agentPreview = activeAgents
      .slice(0, 5)
      .map((a) => {
        const meta = [];
        if (a.session_id) meta.push(`session: ${a.session_id}`);
        if (a.claimed_paths?.length) meta.push(a.claimed_paths.slice(0, 2).join(", "));
        const suffix = meta.length ? ` (${meta.join(" · ")})` : "";
        return `${a.id} -> ${a.ticket_id || "—"} [${a.phase}]${suffix}`;
      })
      .join(" | ");
    lines.push(
      `[ticket-tracker] Active agents (${activeAgents.length}): ${agentPreview}` +
        (overlaps.length > 0 ? ` · WARNING ${overlaps.length} path overlap(s)!` : "")
    );
  }

  if (registry.recent_handovers.length > 0) {
    const recent = registry.recent_handovers
      .slice(0, 2)
      .map((h) => `${h.agent_id} finished ${h.ticket_id} [${h.outcome_status}]: ${h.summary.slice(0, 72)}`)
      .join(" | ");
    lines.push(`[ticket-tracker] Recent handovers: ${recent}`);
  }

  if (knowledge.docs.length > 0) {
    const featLabel = knowledge.featureCount === 1 ? "1 feature" : `${knowledge.featureCount} features`;
    const suffix = knowledge.hasFeaturesIndex || knowledge.featureCount > 0
      ? ` (${featLabel} — load features/<slug>.md only for your active ticket).` : ".";
    lines.push(`[ticket-tracker] Project docs: ${knowledge.docs.join(", ")}${suffix}`);
  }

  if (activeMemoryCount > 0) {
    const memParts = [approvedMemoryCount && `${approvedMemoryCount} approved`, newMemoryCount && `${newMemoryCount} [New]`].filter(Boolean);
    lines.push(`[ticket-tracker] Curated memory: ${memParts.join(", ")} (review in yanluo tickets or tickets.mjs memory list).`);
  }

  if (yanluo.detected) {
    const lastRun = readLastRun(yanluo);
    const parts = ["[ticket-tracker] Yanluo workspace detected"];
    if (yanluo.hasSnapshot) parts.push("snapshot active (yanluo.snapshot.json)");
    if (yanluo.codebaseMapPath) {
      parts.push(
        `codebase map: ${path.relative(workspaceRoot, yanluo.codebaseMapPath).replace(/\\/g, "/")}`
      );
    } else if (yanluo.binaryAvailable) {
      parts.push("run `yanluo map .` for a compact codebase map");
    }
    if (lastRun) {
      const failed = Number(lastRun.failed_checks || 0);
      const total = Number(lastRun.total_checks || 0);
      const unsynced = findUnsyncedFailures(doc.tickets, lastRun);
      if (failed > 0) {
        parts.push(
          `last run FAILED (${failed}/${total}${lastRun.primary_blame ? `, ${lastRun.primary_blame}` : ""}; ` +
            `${unsynced.length} unsynced — use /tickets-sync-yanluo or read .yanluo/logs/failures.md)`
        );
      } else {
        parts.push(`last run VERIFIED (${total}/${total})`);
      }
    }
    lines.push(`${parts.join(" · ")}.`);
  }

  if (lines.length === 0) {
    process.stdout.write("{}\n");
    return;
  }

  const out = {
    injectSteps: [
      {
        systemMessage: {
          systemMessage: lines.slice(0, 8).join("\n"),
        },
      },
    ],
  };
  process.stdout.write(`${JSON.stringify(out)}\n`);
}

try {
  main();
} catch {
  process.stdout.write("{}\n");
}
