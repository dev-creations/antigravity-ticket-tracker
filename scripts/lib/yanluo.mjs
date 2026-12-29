import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { safeReadJson } from "./workspace.mjs";

function resolveStoragePaths(workspaceRoot, yanluoConfig) {
  const storageDirRel = yanluoConfig?.storage?.dir || ".yanluo";
  const storageDir = path.resolve(workspaceRoot, storageDirRel);
  const logsDir = yanluoConfig?.storage?.logs_dir
    ? path.resolve(workspaceRoot, yanluoConfig.storage.logs_dir)
    : path.join(storageDir, "logs");

  const mapCandidates = [
    path.join(storageDir, "codebase-map.md"),
    path.join(workspaceRoot, "docs", "codebase-map.md"),
  ];
  const codebaseMapPath = mapCandidates.find((p) => fs.existsSync(p)) || null;

  return {
    storageDir,
    logsDir,
    lastRunJsonPath: path.join(logsDir, "last-run.json"),
    failuresMdPath: path.join(logsDir, "failures.md"),
    eventsJsonlPath: path.join(logsDir, "events.jsonl"),
    codebaseMapPath,
  };
}

function extractEngineBaseUrls(yanluoConfig) {
  const urls = { http: null, browser: null };
  const engines = yanluoConfig?.plugins?.engines;
  if (!Array.isArray(engines)) return urls;

  for (const eng of engines) {
    if (!eng || typeof eng !== "object") continue;
    const baseUrl = typeof eng.base_url === "string" && eng.base_url.trim()
      ? eng.base_url.trim()
      : null;
    if (!baseUrl) continue;
    if (eng.kind === "http-api" || eng.id === "http-api") {
      urls.http = urls.http || baseUrl;
    }
    if (eng.kind === "browser" || eng.id === "browser-e2e") {
      urls.browser = urls.browser || baseUrl;
    }
  }
  return urls;
}

function execYanluo(bin, args, opts = {}) {
  const binStr = String(bin);
  if (process.platform === "win32" && /\.(cmd|bat)$/i.test(binStr)) {
    return execFileSync(
      process.env.ComSpec || "cmd.exe",
      ["/d", "/s", "/c", binStr, ...args],
      { encoding: "utf8", ...opts }
    );
  }
  return execFileSync(binStr, args, {
    encoding: "utf8",
    ...opts,
  });
}

export function isYanluoBinaryAvailable(bin = "yanluo") {
  try {
    execYanluo(bin, ["--version"], {
      timeout: 2500,
      stdio: ["ignore", "pipe", "ignore"],
    });
    return true;
  } catch {
    return false;
  }
}

export function detectYanluo(workspaceRoot, config) {
  const empty = {
    detected: false,
    hasConfig: false,
    hasSnapshot: false,
    hasLastRun: false,
    hasFailuresMd: false,
    binaryAvailable: false,
    bin: config?.yanluo?.bin || "yanluo",
    configPath: null,
    snapshotPath: null,
    logsDir: null,
    lastRunJsonPath: null,
    failuresMdPath: null,
    codebaseMapPath: null,
    baseUrls: { http: null, browser: null },
  };

  if (!workspaceRoot || config?.yanluo?.enabled === false) {
    return empty;
  }

  const configPath = path.join(workspaceRoot, "yanluo.config.json");
  const snapshotPath = path.join(workspaceRoot, "yanluo.snapshot.json");
  const hasConfig = fs.existsSync(configPath);
  const hasSnapshot = fs.existsSync(snapshotPath);
  const parsedConfig = hasConfig ? safeReadJson(configPath) : null;

  const paths = resolveStoragePaths(workspaceRoot, parsedConfig);
  const hasLastRun = fs.existsSync(paths.lastRunJsonPath);
  const hasFailuresMd = fs.existsSync(paths.failuresMdPath);

  const detected =
    hasConfig || hasSnapshot || hasLastRun || hasFailuresMd || Boolean(paths.codebaseMapPath);

  if (!detected && config?.yanluo?.enabled !== true) {
    return empty;
  }

  const bin = config?.yanluo?.bin || "yanluo";
  return {
    detected: true,
    hasConfig,
    hasSnapshot,
    hasLastRun,
    hasFailuresMd,
    binaryAvailable: isYanluoBinaryAvailable(bin),
    bin,
    configPath: hasConfig ? configPath : null,
    snapshotPath: hasSnapshot ? snapshotPath : null,
    logsDir: paths.logsDir,
    lastRunJsonPath: paths.lastRunJsonPath,
    failuresMdPath: paths.failuresMdPath,
    codebaseMapPath: paths.codebaseMapPath,
    baseUrls: extractEngineBaseUrls(parsedConfig),
  };
}

export function readLastRun(yanluoInfo) {
  if (!yanluoInfo?.detected || !yanluoInfo.lastRunJsonPath) return null;
  const data = safeReadJson(yanluoInfo.lastRunJsonPath);
  if (!data || typeof data !== "object") return null;
  return data;
}

export function blameToPriority(blame) {
  const b = String(blame || "").toUpperCase();
  if (b.includes("SPEC_DEFECT") || b.includes("SNAPSHOT_DRIFT")) return "P0";
  if (
    b.includes("UI_STATIC_DEFECT") ||
    b.includes("UI_RUNTIME_DEFECT") ||
    b.includes("BACKEND_DEFECT")
  ) {
    return "P1";
  }
  return "P2";
}

export function buildYanluoSyncKey(failure) {
  const engine = String(failure.engine || "yanluo").trim().toLowerCase();
  const idPart = String(
    failure.scenario_id || failure.route || failure.title || "unknown"
  )
    .trim()
    .replace(/\s+/g, "_");
  return `yanluo:${engine}:${idPart}`;
}

export function buildVerifyCommand(failure, yanluoInfo) {
  const checkBase = yanluoInfo?.hasSnapshot
    ? "yanluo check . --snapshot"
    : "yanluo check .";

  let repro =
    typeof failure.repro_command === "string" ? failure.repro_command.trim() : "";

  // Safeguard: enrich --driver http / browser commands with --base-url from yanluo.config.json
  // when older Yanluo builds omit it.
  if (repro && !repro.includes("--base-url")) {
    if (repro.includes("--driver http") && yanluoInfo?.baseUrls?.http) {
      repro = `${repro} --base-url ${yanluoInfo.baseUrls.http}`;
    } else if (repro.includes("--driver browser") && yanluoInfo?.baseUrls?.browser) {
      repro = `${repro} --base-url ${yanluoInfo.baseUrls.browser}`;
    }
  }

  if (!repro) return `\`${checkBase}\``;
  if (repro.startsWith("yanluo check")) {
    return `\`${yanluoInfo?.hasSnapshot && !repro.includes("--snapshot") ? `${repro} --snapshot` : repro}\``;
  }
  return `\`${checkBase} && ${repro}\``;
}

export function findUnsyncedFailures(tickets, lastRun) {
  if (!lastRun || !Array.isArray(lastRun.failures) || lastRun.failures.length === 0) {
    return [];
  }

  const activeSources = new Set();
  for (const t of tickets) {
    const status = (t.fields.status || "").toUpperCase();
    const src = (t.fields.source || "").trim();
    if (src.startsWith("yanluo:") && status !== "DONE") {
      activeSources.add(src);
    }
  }

  return lastRun.failures.filter((f) => !activeSources.has(buildYanluoSyncKey(f)));
}

export function runYanluoCheckGate(workspaceRoot, yanluoInfo, config) {
  if (!yanluoInfo?.detected) {
    return { ran: false, reason: "not_a_yanluo_project" };
  }
  if (config?.yanluo?.stopCheckGate === false) {
    return { ran: false, reason: "disabled_by_config" };
  }
  if (!yanluoInfo.binaryAvailable) {
    return { ran: false, reason: "binary_not_found" };
  }

  const useSnapshot =
    config?.yanluo?.snapshotGate === true ||
    (config?.yanluo?.snapshotGate !== false && yanluoInfo.hasSnapshot);

  const args = ["check", "."];
  if (useSnapshot) args.push("--snapshot");
  args.push("--json");

  const displayCmd = `${yanluoInfo.bin} check .${useSnapshot ? " --snapshot" : ""}`;

  try {
    execYanluo(yanluoInfo.bin, args, {
      cwd: workspaceRoot,
      timeout: 12000,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { ran: true, passed: true, command: displayCmd };
  } catch (err) {
    // If timed out or spawn error (not exit failure), fail open cleanly.
    if (err?.code === "ENOENT" || err?.killed) {
      return { ran: false, reason: err.killed ? "timeout" : "spawn_error" };
    }

    const stdout = typeof err.stdout === "string" ? err.stdout.trim() : "";
    const stderr = typeof err.stderr === "string" ? err.stderr.trim() : "";

    let summary = "";
    try {
      const parsed = JSON.parse(stdout);
      const diags =
        parsed?.model_report?.diagnostics ||
        parsed?.diagnostics ||
        parsed?.failures ||
        [];
      const errors = Array.isArray(diags)
        ? diags.filter((d) => !d.severity || String(d.severity).toLowerCase() === "error")
        : [];
      if (errors.length > 0) {
        const top = errors
          .slice(0, 3)
          .map((d) => {
            const code = d.code || d.blame || "ERROR";
            const msg = d.message || d.title || JSON.stringify(d);
            const loc = d.location?.file
              ? ` (${d.location.file}:${d.location.line || 1})`
              : "";
            return `${code}${loc}: ${msg}`;
          })
          .join("; ");
        summary = `${errors.length} error(s): ${top}`;
      }
    } catch {
      // Fallback to raw output excerpt.
    }

    if (!summary) {
      const raw = (stderr || stdout).replace(/\s+/g, " ").trim();
      summary = raw ? raw.slice(0, 320) : "yanluo check exited non-zero";
    }

    return {
      ran: true,
      passed: false,
      command: displayCmd,
      summary,
    };
  }
}

export function discoverYanluoGaps(workspaceRoot, yanluoInfo) {
  if (!yanluoInfo?.detected || !yanluoInfo.binaryAvailable) {
    return [];
  }

  // Forward-compatible: try `yanluo map . --format json` first (if supported),
  // then fall back to `yanluo discover . --json`.
  const attempts = [
    ["map", ".", "--format", "json"],
    ["discover", ".", "--json"],
  ];

  for (const args of attempts) {
    try {
      const out = execYanluo(yanluoInfo.bin, args, {
        cwd: workspaceRoot,
        timeout: 10000,
        stdio: ["ignore", "pipe", "ignore"],
      });
      const parsed = JSON.parse(out);
      const gaps =
        parsed?.coverage?.gaps ||
        parsed?.gaps ||
        parsed?.coverage_gaps ||
        [];
      if (Array.isArray(gaps) && gaps.length > 0) {
        return gaps;
      }
    } catch {
      // Command unsupported or returned non-JSON; try next.
    }
  }
  return [];
}
