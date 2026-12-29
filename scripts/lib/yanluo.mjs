import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { safeReadJson } from "./workspace.mjs";

const MAP_MARKER_START = "<!-- yanluo:map:start -->";

function findInjectedCodebaseMap(workspaceRoot) {
  for (const name of ["AGENTS.md", "GEMINI.md"]) {
    const p = path.join(workspaceRoot, name);
    try {
      if (fs.existsSync(p)) {
        const text = fs.readFileSync(p, "utf8");
        if (text.includes(MAP_MARKER_START)) {
          return p;
        }
      }
    } catch {
      // Ignore unreadable files.
    }
  }
  return null;
}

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
  const codebaseMapPath =
    mapCandidates.find((p) => fs.existsSync(p)) ||
    findInjectedCodebaseMap(workspaceRoot) ||
    null;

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
    const baseUrl =
      typeof eng.base_url === "string" && eng.base_url.trim()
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
    hasConfig ||
    hasSnapshot ||
    hasLastRun ||
    hasFailuresMd ||
    Boolean(paths.codebaseMapPath);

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
    failure.scenario_id || failure.target || failure.route || failure.title || "unknown"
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
    return `\`${
      yanluoInfo?.hasSnapshot && !repro.includes("--snapshot")
        ? `${repro} --snapshot`
        : repro
    }\``;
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
    return { ran: false, reason: "not_a_yanluo_project", diagnostics: [] };
  }
  if (config?.yanluo?.stopCheckGate === false) {
    return { ran: false, reason: "disabled_by_config", diagnostics: [] };
  }
  if (!yanluoInfo.binaryAvailable) {
    return { ran: false, reason: "binary_not_found", diagnostics: [] };
  }

  return runYanluoCheckRaw(workspaceRoot, yanluoInfo, config);
}

/**
 * Runs `yanluo check . [--snapshot] --json` unconditionally (ignoring stopCheckGate)
 * and returns both a human summary and structured error diagnostics for ticket syncing.
 */
export function runYanluoCheckRaw(workspaceRoot, yanluoInfo, config) {
  if (!yanluoInfo?.detected || !yanluoInfo.binaryAvailable) {
    return { ran: false, reason: "unavailable", diagnostics: [] };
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
    return { ran: true, passed: true, command: displayCmd, diagnostics: [] };
  } catch (err) {
    // If timed out or spawn error (not exit failure), fail open cleanly.
    if (err?.code === "ENOENT" || err?.killed) {
      return {
        ran: false,
        reason: err.killed ? "timeout" : "spawn_error",
        diagnostics: [],
      };
    }

    const stdout = typeof err.stdout === "string" ? err.stdout.trim() : "";
    const stderr = typeof err.stderr === "string" ? err.stderr.trim() : "";

    let summary = "";
    let primaryBlame = null;
    let errors = [];
    try {
      const parsed = JSON.parse(stdout);
      primaryBlame = parsed?.primary_blame || null;

      const diags =
        parsed?.model_report?.diagnostics ||
        parsed?.diagnostics ||
        parsed?.failures ||
        [];
      errors = Array.isArray(diags)
        ? diags.filter(
            (d) => !d.severity || String(d.severity).toLowerCase() === "error"
          )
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
            const hint = d.hint ? ` [hint: ${d.hint}]` : "";
            return `${code}${loc}: ${msg}${hint}`;
          })
          .join("; ");
        summary = `${errors.length} error(s): ${top}`;
      } else if (
        parsed?.snapshot_diff &&
        parsed.snapshot_diff.identical === false &&
        Array.isArray(parsed.snapshot_diff.changes) &&
        parsed.snapshot_diff.changes.length > 0
      ) {
        const changes = parsed.snapshot_diff.changes
          .slice(0, 3)
          .map((c) => `[${c.kind}] ${c.target}: ${c.detail}`)
          .join("; ");
        summary = `SNAPSHOT_DRIFT (${parsed.snapshot_diff.changes.length} change(s)): ${changes}`;
        errors = parsed.snapshot_diff.changes.map((c) => ({
          code: "YANLUO_SNAP",
          blame: "SNAPSHOT_DRIFT",
          message: `${c.target}: ${c.detail}`,
          hint: "Review the contract change and run `yanluo snapshot --update`",
        }));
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
      primaryBlame,
      summary,
      diagnostics: errors,
    };
  }
}

/**
 * Runs `yanluo map . --json --with-status` (Yanluo 1.3+) to obtain hydrated
 * codebase map metadata (domains, commands, coverage top_gaps, and failures).
 * Returns null if `yanluo map` is unavailable or fails.
 */
export function runYanluoMapJson(workspaceRoot, yanluoInfo, maxGaps = 15) {
  if (!yanluoInfo?.detected || !yanluoInfo.binaryAvailable) {
    return null;
  }

  try {
    const out = execYanluo(
      yanluoInfo.bin,
      ["map", ".", "--json", "--with-status", "--max-gaps", String(maxGaps)],
      {
        cwd: workspaceRoot,
        timeout: 12000,
        stdio: ["ignore", "pipe", "ignore"],
      }
    );
    const parsed = JSON.parse(out);
    if (parsed && typeof parsed === "object" && parsed.schema_version) {
      return parsed;
    }
  } catch {
    // Older Yanluo without `map` subcommand or failure.
  }
  return null;
}

function pickVerifyCommandForGap(category, cmds, fallbackCmd) {
  const cat = String(category || "").toLowerCase();
  if (Array.isArray(cmds) && cmds.length > 0) {
    if (cat === "page" || cat === "story") {
      const m = cmds.find((c) => c.includes("--driver browser"));
      if (m) return m;
    } else if (cat === "api" || cat === "http") {
      const m = cmds.find((c) => c.includes("--driver http"));
      if (m) return m;
    } else if (cat === "interactive" || cat === "ui" || cat === "logic") {
      const m = cmds.find((c) => c.includes("--driver code-ui"));
      if (m) return m;
    }
    return cmds[0];
  }
  return fallbackCmd || null;
}

/**
 * Extracts coverage gaps (with category-matched domain verify commands) from
 * `yanluo map . --json --with-status`.
 */
export function discoverYanluoGaps(workspaceRoot, yanluoInfo, mapData = null) {
  const map = mapData || runYanluoMapJson(workspaceRoot, yanluoInfo);
  if (!map) return [];

  const domainCmds = new Map();
  if (Array.isArray(map.domains)) {
    for (const d of map.domains) {
      if (d?.name && Array.isArray(d.verify_commands) && d.verify_commands.length > 0) {
        domainCmds.set(String(d.name).toLowerCase(), d.verify_commands);
      }
    }
  }

  const fallbackCmd = map?.commands?.check_snapshot || map?.commands?.check || null;
  const rawGaps = Array.isArray(map?.status?.top_gaps)
    ? map.status.top_gaps
    : Array.isArray(map?.coverage?.gaps)
    ? map.coverage.gaps
    : [];

  return rawGaps.map((g) => {
    const domainKey = String(g.domain || "").toLowerCase();
    const cmds = domainCmds.get(domainKey) || [];
    const category = g.category || "coverage";
    return {
      priority: g.priority || "medium",
      category,
      domain: g.domain || "General",
      title: g.title || `Add Yanluo contract for ${g.path || "target"}`,
      path: g.path || g.target || g.route || g.file_path || "",
      verifyCommand: pickVerifyCommandForGap(category, cmds, fallbackCmd),
    };
  });
}
