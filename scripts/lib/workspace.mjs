import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const DEFAULT_CONFIG = {
  file: "Tickets.md",
  runtimeDir: ".tickets",
  agentLockTimeoutMin: 30,
  agentIdleTtlMin: 15,
  sessionStartContext: true,
  stopReminder: true,
  requireCompleteProof: true,
  antiSlopGates: true,
  requireUiScreenshot: true,
  requireWalkthrough: false,
  yanluo: {
    enabled: "auto",
    stopCheckGate: true,
    snapshotGate: "auto",
    bin: "yanluo",
  },
};

function stripJsonComments(text) {
  let out = "";
  let inString = false;
  let escaped = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];

    if (inLineComment) {
      if (ch === "\n") {
        inLineComment = false;
        out += ch;
      }
      continue;
    }
    if (inBlockComment) {
      if (ch === "*" && next === "/") {
        inBlockComment = false;
        i++;
      }
      continue;
    }
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === "/" && next === "/") {
      inLineComment = true;
      i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      inBlockComment = true;
      i++;
      continue;
    }
    out += ch;
  }
  return out.replace(/,\s*([}\]])/g, "$1");
}

export function safeReadJson(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, "utf8");
    return JSON.parse(stripJsonComments(raw));
  } catch {
    return null;
  }
}

export function isIgnoredWorkspace(dirPath) {
  if (!dirPath || typeof dirPath !== "string") return true;
  const resolved = path.resolve(dirPath);
  if (!fs.existsSync(resolved)) return true;
  const norm = resolved.replace(/\\/g, "/").toLowerCase();

  // Never track tickets inside Antigravity internal brain/config dirs or the bare scratch container.
  if (
    norm.includes("/.gemini/antigravity/brain/") ||
    norm.endsWith("/.gemini/antigravity/brain") ||
    norm.endsWith("/.gemini/antigravity/scratch") ||
    norm.includes("/.gemini/config/")
  ) {
    return true;
  }

  // Ignore bare OS temp root unless it is an explicit git repo or already has Tickets.md/yanluo.
  const tmpNorm = path.resolve(os.tmpdir()).replace(/\\/g, "/").toLowerCase();
  if (norm === tmpNorm) {
    return true;
  }

  return false;
}

export function resolveWorkspaceRoot(input = {}) {
  const candidates = [];
  if (Array.isArray(input.workspacePaths)) {
    for (const p of input.workspacePaths) {
      if (typeof p === "string" && p.trim()) candidates.push(p.trim());
    }
  }
  if (typeof input.cwd === "string" && input.cwd.trim()) {
    candidates.push(input.cwd.trim());
  }

  for (const candidate of candidates) {
    const abs = path.resolve(candidate);
    if (!isIgnoredWorkspace(abs)) {
      return abs;
    }
  }
  return null;
}

function parseBoolEnv(name, fallback) {
  const val = process.env[name];
  if (val === undefined || val === "") return fallback;
  const norm = String(val).trim().toLowerCase();
  if (["0", "false", "no", "off"].includes(norm)) return false;
  if (["1", "true", "yes", "on"].includes(norm)) return true;
  return fallback;
}

function parseNonNegativeNumber(raw, fallback) {
  if (typeof raw === "number") return Number.isFinite(raw) && raw >= 0 ? raw : fallback;
  if (typeof raw === "string" && raw.trim() !== "") {
    const n = Number(raw.trim());
    return Number.isFinite(n) && n >= 0 ? n : fallback;
  }
  return fallback;
}

export function loadConfig(workspaceRoot) {
  const fileConfig = workspaceRoot
    ? safeReadJson(path.join(workspaceRoot, ".ticket-tracker.json")) || {}
    : {};

  const parsedLockTimeout = Number.parseInt(
    process.env.TICKET_TRACKER_LOCK_TIMEOUT_MIN ||
      String(fileConfig.agentLockTimeoutMin ?? DEFAULT_CONFIG.agentLockTimeoutMin),
    10
  );
  const fileIdleTtl = parseNonNegativeNumber(fileConfig.agentIdleTtlMin, DEFAULT_CONFIG.agentIdleTtlMin);
  const envIdleTtl = process.env.TICKET_TRACKER_IDLE_TTL_MIN;
  const agentIdleTtlMin = envIdleTtl ? parseNonNegativeNumber(envIdleTtl, fileIdleTtl) : fileIdleTtl;

  const merged = {
    file: process.env.TICKET_TRACKER_FILE || fileConfig.file || DEFAULT_CONFIG.file,
    runtimeDir:
      process.env.TICKET_TRACKER_RUNTIME_DIR ||
      fileConfig.runtimeDir ||
      DEFAULT_CONFIG.runtimeDir,
    agentLockTimeoutMin:
      Number.isFinite(parsedLockTimeout) && parsedLockTimeout > 0
        ? parsedLockTimeout
        : DEFAULT_CONFIG.agentLockTimeoutMin,
    agentIdleTtlMin,
    sessionStartContext: parseBoolEnv(
      "TICKET_TRACKER_SESSION_START",
      fileConfig.sessionStartContext ?? DEFAULT_CONFIG.sessionStartContext
    ),
    stopReminder: parseBoolEnv(
      "TICKET_TRACKER_STOP_REMINDER",
      fileConfig.stopReminder ?? DEFAULT_CONFIG.stopReminder
    ),
    requireCompleteProof: parseBoolEnv(
      "TICKET_TRACKER_REQUIRE_PROOF",
      fileConfig.requireCompleteProof ?? DEFAULT_CONFIG.requireCompleteProof
    ),
    antiSlopGates: parseBoolEnv(
      "TICKET_TRACKER_ANTI_SLOP",
      fileConfig.antiSlopGates ?? DEFAULT_CONFIG.antiSlopGates
    ),
    requireUiScreenshot: parseBoolEnv(
      "TICKET_TRACKER_REQUIRE_SCREENSHOT",
      fileConfig.requireUiScreenshot ?? DEFAULT_CONFIG.requireUiScreenshot
    ),
    requireWalkthrough: parseBoolEnv(
      "TICKET_TRACKER_REQUIRE_WALKTHROUGH",
      fileConfig.requireWalkthrough ?? DEFAULT_CONFIG.requireWalkthrough
    ),
    yanluo: {
      enabled:
        process.env.TICKET_TRACKER_YANLUO !== undefined
          ? parseBoolEnv("TICKET_TRACKER_YANLUO", "auto")
          : fileConfig.yanluo?.enabled ?? DEFAULT_CONFIG.yanluo.enabled,
      stopCheckGate: parseBoolEnv(
        "TICKET_TRACKER_YANLUO_GATE",
        fileConfig.yanluo?.stopCheckGate ?? DEFAULT_CONFIG.yanluo.stopCheckGate
      ),
      snapshotGate:
        fileConfig.yanluo?.snapshotGate ?? DEFAULT_CONFIG.yanluo.snapshotGate,
      bin: process.env.YANLUO_BIN || fileConfig.yanluo?.bin || DEFAULT_CONFIG.yanluo.bin,
    },
  };

  return merged;
}

export function getTicketsFilePath(workspaceRoot, config) {
  return path.resolve(workspaceRoot, config?.file || "Tickets.md");
}

export function getGitStatus(workspaceRoot, ticketsFileName = "Tickets.md") {
  const result = {
    isGitRepo: false,
    changedFiles: [],
    codeChangedFiles: [],
    ticketsTouched: false,
  };
  if (!workspaceRoot) return result;

  try {
    const out = execFileSync("git", ["status", "--porcelain"], {
      cwd: workspaceRoot,
      encoding: "utf8",
      timeout: 3000,
      stdio: ["ignore", "pipe", "ignore"],
    });
    result.isGitRepo = true;
    const normTickets = ticketsFileName.replace(/\\/g, "/").toLowerCase();

    for (const rawLine of out.split(/\r?\n/)) {
      if (!rawLine || rawLine.length < 4) continue;
      let filePart = rawLine.slice(3).trim();
      if (filePart.includes(" -> ")) {
        filePart = filePart.split(" -> ").pop().trim();
      }
      filePart = filePart.replace(/^"|"$/g, "");
      const norm = filePart.replace(/\\/g, "/");
      const lower = norm.toLowerCase();

      result.changedFiles.push(norm);
      if (lower === normTickets || lower.endsWith(`/${normTickets}`)) {
        result.ticketsTouched = true;
        continue;
      }
      if (
        lower.startsWith(".yanluo/") ||
        lower.startsWith(".tickets/") ||
        lower.endsWith(".md") ||
        lower.endsWith(".txt")
      ) {
        continue;
      }
      result.codeChangedFiles.push(norm);
    }
  } catch {
    // Not a git repository or git unavailable.
  }

  return result;
}

export function readLastAssistantMessage(transcriptPath) {
  if (!transcriptPath || typeof transcriptPath !== "string") return "";
  try {
    if (!fs.existsSync(transcriptPath)) return "";
    const stat = fs.statSync(transcriptPath);
    const maxBytes = 131072; // Last 128 KB is plenty for the final turn.
    const start = Math.max(0, stat.size - maxBytes);
    const fd = fs.openSync(transcriptPath, "r");
    try {
      const buf = Buffer.alloc(stat.size - start);
      fs.readSync(fd, buf, 0, buf.length, start);
      const text = buf.toString("utf8");
      const lines = text.split(/\r?\n/).filter(Boolean);
      for (let i = lines.length - 1; i >= 0; i--) {
        try {
          const entry = JSON.parse(lines[i]);
          if (
            entry?.type === "PLANNER_RESPONSE" &&
            typeof entry.content === "string" &&
            entry.content.trim()
          ) {
            return entry.content;
          }
        } catch {
          // Ignore partial first line if sliced mid-line.
        }
      }
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return "";
  }
  return "";
}

const FOLLOWUP_PATTERNS = [
  /\bTODO\b/,
  /\bFIXME\b/,
  /\bfollow[- ]?up(?:s)?\b/i,
  /\bnext steps?\b/i,
  /\bremaining (?:tasks?|items?|work|issues?)\b/i,
  /\bopen (?:items?|issues?|questions?)\b/i,
  /\bblocked by\b/i,
  /\boffene[rn]? punkte?\b/i,
  /\bnoch offen\b/i,
  /\bnächste schritte\b/i,
  /\boffen geblieben\b/i,
];

export function hasUnresolvedFollowUpCues(text) {
  if (!text || typeof text !== "string") return false;
  return FOLLOWUP_PATTERNS.some((re) => re.test(text));
}

export function readStdinJson() {
  try {
    const raw = fs.readFileSync(0, "utf8").trim();
    if (!raw) return {};
    return JSON.parse(raw);
  } catch {
    return {};
  }
}
