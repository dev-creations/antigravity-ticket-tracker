import fs from "node:fs";
import path from "node:path";
import { execFileSync, execSync } from "node:child_process";

const TEST_FILE_RE =
  /(?:^|\/)(?:__tests__|tests?|specs?)\/|\.(?:test|spec)\.[a-z0-9]+$/i;

const WEAKENING_ADDED_PATTERNS = [
  { label: "skipped test (.skip)", re: /\b(?:test|it|describe|suite)\.skip\s*\(/ },
  { label: "focused test (.only)", re: /\b(?:test|it|describe|suite)\.only\s*\(/ },
  { label: "skipped test (xit/xdescribe/xtest)", re: /\b(?:xit|xdescribe|xtest)\s*\(/ },
  { label: "Rust #[ignore]", re: /#\[\s*ignore\b/ },
  { label: "Python pytest skip", re: /@pytest\.mark\.skip\b/ },
  { label: "Go t.Skip()", re: /\bt\.Skip(?:f|Now)?\s*\(/ },
  { label: "TypeScript suppression (@ts-ignore/@ts-nocheck)", re: /@ts-(?:ignore|nocheck)\b/ },
  { label: "ESLint disable comment", re: /eslint-disable(?:-next-line|-line)?\b/ },
];

const ASSERTION_LINE_RE =
  /\b(?:assert|expect|should|rejects|resolves)\b|assert_eq!|assert_ne!|assert!/;

export function stripSurroundingBackticks(raw) {
  const s = String(raw || "").trim();
  if (s.length >= 2 && s.startsWith("`") && s.endsWith("`")) {
    return s.slice(1, -1).trim();
  }
  return s;
}

export function parseDiffBudget(budgetStr) {
  if (!budgetStr || typeof budgetStr !== "string") return null;
  const m =
    /diff\s*(?:<=|≤|<)\s*([\d,]+)\s*(?:lines?)?/i.exec(budgetStr) ||
    /max\s+([\d,]+)\s+lines?/i.exec(budgetStr);
  if (!m) return null;
  const n = Number.parseInt(m[1].replace(/,/g, ""), 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function normalizePathPattern(token) {
  return String(token || "")
    .trim()
    .replace(/^['"`(]+|['"`),.;:]+$/g, "")
    .replace(/\\/g, "/")
    .replace(/^\.\//, "");
}

function looksLikePathToken(token) {
  if (!token) return false;
  if (token.includes("://")) return false;
  if (token.startsWith("@") && !token.includes("/")) return false;
  if (token.includes("/")) return true;
  if (/^\.env(?:\.|$)/i.test(token)) return true;
  if (/^(?:package-lock\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock)$/i.test(token)) {
    return true;
  }
  return false;
}

/**
 * Extracts machine-checkable forbidden path prefixes from either an explicit
 * `forbid_paths` field or natural-language `constraints` text such as
 * "do not touch migrations/ or src/api/".
 */
export function extractForbiddenPaths(ticket) {
  const results = new Set();

  const explicit = ticket?.fields?.forbid_paths || "";
  if (explicit) {
    for (const part of explicit.split(/[,\s;]+/)) {
      const norm = normalizePathPattern(part);
      if (norm) results.add(norm);
    }
  }

  const constraints = ticket?.fields?.constraints || "";
  if (constraints) {
    // Split into clauses and look for clauses mentioning forbidden path edits.
    const clauses = constraints.split(/[;\n]+/);
    for (const clause of clauses) {
      if (
        !/(?:don'?t|do not|never|forbid|must not|nicht)\s+(?:touch|edit|modify|change|alter|anfassen|ändern)/i.test(
          clause
        ) &&
        !/\bno\s+(?:edits?|changes?)\s+(?:in|to)\b/i.test(clause)
      ) {
        continue;
      }
      for (const rawTok of clause.split(/[\s,]+/)) {
        const norm = normalizePathPattern(rawTok);
        if (looksLikePathToken(norm)) {
          results.add(norm);
        }
      }
    }
  }

  return Array.from(results);
}

export function matchForbiddenPaths(changedFiles, forbiddenPatterns) {
  if (!Array.isArray(changedFiles) || !Array.isArray(forbiddenPatterns)) return [];
  const violations = [];
  for (const file of changedFiles) {
    const normFile = file.replace(/\\/g, "/").replace(/^\.\//, "");
    for (const pat of forbiddenPatterns) {
      const cleanPat = pat.replace(/\*+$/g, "");
      if (!cleanPat) continue;
      const isDir = cleanPat.endsWith("/");
      const matched = isDir
        ? normFile.startsWith(cleanPat) || normFile.includes(`/${cleanPat}`)
        : normFile === cleanPat ||
          normFile.startsWith(`${cleanPat}/`) ||
          normFile.endsWith(`/${cleanPat}`);
      if (matched) {
        violations.push({ file: normFile, pattern: pat });
        break;
      }
    }
  }
  return violations;
}

function isIgnoredForDiffMetrics(filePath, ticketsFileName) {
  const norm = filePath.replace(/\\/g, "/").toLowerCase();
  const normTickets = ticketsFileName.replace(/\\/g, "/").toLowerCase();
  return (
    norm === normTickets ||
    norm.endsWith(`/${normTickets}`) ||
    norm.startsWith(".yanluo/") ||
    norm.startsWith(".tickets/")
  );
}

function safeGit(args, workspaceRoot, timeout = 5000) {
  return execFileSync("git", args, {
    cwd: workspaceRoot,
    encoding: "utf8",
    timeout,
    stdio: ["ignore", "pipe", "ignore"],
  });
}

function hasGitHead(workspaceRoot) {
  try {
    safeGit(["rev-parse", "--verify", "HEAD"], workspaceRoot, 2500);
    return true;
  } catch {
    return false;
  }
}

export function inspectGitDiff(workspaceRoot, ticketsFileName = "Tickets.md") {
  const empty = {
    isGitRepo: false,
    hasHead: false,
    addedLines: 0,
    deletedLines: 0,
    totalChangedLines: 0,
    touchedFiles: [],
    testWeakeningSignals: [],
  };

  if (!workspaceRoot) return empty;

  let statusOut = "";
  try {
    statusOut = safeGit(["status", "--porcelain"], workspaceRoot, 3000);
  } catch {
    return empty;
  }

  const hasHead = hasGitHead(workspaceRoot);
  const touchedSet = new Set();
  const untrackedFiles = [];

  for (const rawLine of statusOut.split(/\r?\n/)) {
    if (!rawLine || rawLine.length < 4) continue;
    const xy = rawLine.slice(0, 2);
    let filePart = rawLine.slice(3).trim();
    if (filePart.includes(" -> ")) filePart = filePart.split(" -> ").pop().trim();
    filePart = filePart.replace(/^"|"$/g, "").replace(/\\/g, "/");
    if (isIgnoredForDiffMetrics(filePart, ticketsFileName)) continue;
    touchedSet.add(filePart);
    if (xy === "??") untrackedFiles.push(filePart);
  }

  let addedLines = 0;
  let deletedLines = 0;
  const testWeakeningSignals = [];

  // 1. Tracked diff stats via `git diff --numstat HEAD` (or `--cached` if no HEAD yet).
  try {
    const numstatArgs = hasHead
      ? ["diff", "--numstat", "HEAD"]
      : ["diff", "--numstat", "--cached"];
    const numstat = safeGit(numstatArgs, workspaceRoot, 5000);
    for (const line of numstat.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const parts = line.split("\t");
      if (parts.length < 3) continue;
      const file = parts.slice(2).join("\t").replace(/\\/g, "/");
      if (isIgnoredForDiffMetrics(file, ticketsFileName)) continue;
      touchedSet.add(file);
      const a = Number.parseInt(parts[0], 10);
      const d = Number.parseInt(parts[1], 10);
      if (Number.isFinite(a)) addedLines += a;
      if (Number.isFinite(d)) deletedLines += d;
    }
  } catch {
    // Ignore numstat error.
  }

  // 2. Count lines in untracked non-ignored files so new files count toward diff budget.
  for (const rel of untrackedFiles) {
    try {
      const full = path.join(workspaceRoot, rel);
      const stat = fs.statSync(full);
      if (!stat.isFile() || stat.size > 1_000_000) continue;
      const content = fs.readFileSync(full, "utf8");
      const lines = content ? content.split(/\r?\n/).length : 0;
      addedLines += lines;
    } catch {
      // Ignore unreadable files.
    }
  }

  // 3. Scan unified diff for test-weakening / suppression patterns.
  if (hasHead) {
    try {
      const patch = safeGit(["diff", "-U0", "HEAD"], workspaceRoot, 6000);
      let currentFile = "";
      let testAssertionsAdded = 0;
      let testAssertionsRemoved = 0;
      const fileSignals = new Set();

      const flushTestFile = () => {
        if (
          currentFile &&
          TEST_FILE_RE.test(currentFile) &&
          testAssertionsRemoved > testAssertionsAdded &&
          testAssertionsRemoved - testAssertionsAdded >= 2
        ) {
          testWeakeningSignals.push(
            `${currentFile}: removed ${testAssertionsRemoved} assertion line(s) while adding only ${testAssertionsAdded}`
          );
        }
        testAssertionsAdded = 0;
        testAssertionsRemoved = 0;
      };

      for (const line of patch.split(/\r?\n/)) {
        if (line.startsWith("+++ b/")) {
          flushTestFile();
          currentFile = line.slice(6).replace(/\\/g, "/");
          continue;
        }
        if (
          !currentFile ||
          isIgnoredForDiffMetrics(currentFile, ticketsFileName) ||
          currentFile.toLowerCase().endsWith(".md")
        ) {
          continue;
        }
        if (line.startsWith("+") && !line.startsWith("+++")) {
          const added = line.slice(1);
          for (const pat of WEAKENING_ADDED_PATTERNS) {
            if (pat.re.test(added)) {
              const key = `${currentFile}::${pat.label}`;
              if (!fileSignals.has(key)) {
                fileSignals.add(key);
                testWeakeningSignals.push(`${currentFile}: added ${pat.label}`);
              }
            }
          }
          if (TEST_FILE_RE.test(currentFile) && ASSERTION_LINE_RE.test(added)) {
            testAssertionsAdded++;
          }
        } else if (line.startsWith("-") && !line.startsWith("---")) {
          const removed = line.slice(1);
          if (TEST_FILE_RE.test(currentFile) && ASSERTION_LINE_RE.test(removed)) {
            testAssertionsRemoved++;
          }
        }
      }
      flushTestFile();
    } catch {
      // Ignore diff scan failures.
    }
  }

  return {
    isGitRepo: true,
    hasHead,
    addedLines,
    deletedLines,
    totalChangedLines: addedLines + deletedLines,
    touchedFiles: Array.from(touchedSet),
    testWeakeningSignals,
  };
}

export function runVerifyCommand(rawCommand, workspaceRoot, timeoutMs = 300_000) {
  const command = stripSurroundingBackticks(rawCommand);
  const started = Date.now();

  try {
    const stdout = execSync(command, {
      cwd: workspaceRoot,
      encoding: "utf8",
      timeout: timeoutMs,
      maxBuffer: 10 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return {
      passed: true,
      exitCode: 0,
      command,
      durationMs: Date.now() - started,
      outputTail: (stdout || "").trim().slice(-2000),
    };
  } catch (err) {
    const stdout = typeof err.stdout === "string" ? err.stdout : "";
    const stderr = typeof err.stderr === "string" ? err.stderr : "";
    const combined = [stdout.trim(), stderr.trim()].filter(Boolean).join("\n");
    return {
      passed: false,
      exitCode: typeof err.status === "number" ? err.status : 1,
      timedOut: Boolean(err.killed),
      command,
      durationMs: Date.now() - started,
      outputTail: combined.slice(-2000) || String(err.message || "command failed"),
    };
  }
}

export function formatProofStamp({
  source = "tickets.mjs:complete",
  exitCode = 0,
  durationMs = null,
  diff = null,
  yanluoChecked = false,
  reviewVerdict = null,
}) {
  const parts = [`verified_by=${source}`, `exit=${exitCode}`];
  if (typeof durationMs === "number") {
    parts.push(`${(durationMs / 1000).toFixed(1)}s`);
  }
  if (diff && diff.isGitRepo) {
    parts.push(`diff=+${diff.addedLines}/-${diff.deletedLines}`);
  }
  if (yanluoChecked) {
    parts.push("yanluo=ok");
  }
  if (reviewVerdict) {
    parts.push(`review=${String(reviewVerdict).toUpperCase()}`);
  }
  parts.push(new Date().toISOString());
  return parts.join(" · ");
}

export function hasVerificationProof(ticket) {
  const proof = String(ticket?.fields?.proof || "").trim();
  const notes = String(ticket?.fields?.notes || "").trim();
  return (
    /verified_by=(?:tickets\.mjs:(?:complete|sync-yanluo)|manual:force-done)/.test(
      proof
    ) ||
    /verified_by=(?:tickets\.mjs:(?:complete|sync-yanluo)|manual:force-done)/.test(
      notes
    )
  );
}

/**
 * Reads `Tickets.md` as it existed in `git HEAD` (or null if untracked / non-git).
 */
export function readTicketsAtGitHead(workspaceRoot, ticketsRelPath = "Tickets.md") {
  try {
    const normRel = ticketsRelPath.replace(/\\/g, "/").replace(/^\.\//, "");
    return safeGit(["show", `HEAD:${normRel}`], workspaceRoot, 3000);
  } catch {
    return null;
  }
}
