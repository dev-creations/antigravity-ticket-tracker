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

  if (!exists && !yanluo.detected) {
    process.stdout.write("{}\n");
    return;
  }

  const lines = [];
  if (exists) {
    const counts = countByStatus(doc.tickets);
    const fileName = path.basename(ticketsPath);
    lines.push(
      `[ticket-tracker] ${fileName}: ${counts.OPEN} OPEN, ${counts.IN_PROGRESS} IN_PROGRESS, ` +
        `${counts.PARKED} PARKED, ${counts.NEEDS_DECISION} NEEDS_DECISION, ${counts.DONE} DONE.`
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
          systemMessage: lines.join("\n"),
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
