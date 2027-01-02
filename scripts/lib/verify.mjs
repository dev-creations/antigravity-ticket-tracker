import fs from "node:fs";
import path from "node:path";
import { execFileSync, execSync } from "node:child_process";

const TEST_FILE_RE =
  /(?:^|\/)(?:__tests__|tests?|specs?)\/|\.(?:test|spec)\.[a-z0-9]+$/i;

const UI_FILE_RE = /(?:\.(?:tsx|jsx|html|css|vue|svelte|heex)|_live\.ex)$/i;
const IMAGE_EXT_RE = /\.(?:png|jpe?g|webp)$/i;
const NON_CODE_FILE_RE =
  /\.(?:md|markdown|txt|json|jsonc|lock|svg|png|jpe?g|webp|gif|ico|csv)$/i;
const CONTRACT_ANNOTATION_RE =
  /@(?:case|http|ui\.[a-z0-9_.-]*|state|always|eventually|story|cleanup|effect|param|returns|throws|assumes)\b/i;
const LICENSE_COMMENT_RE =
  /\b(?:SPDX-License-Identifier|Copyright\b|All rights reserved|Licensed under)\b/i;
const RUST_DOC_RE = /^\/\/(?:\/(?!\/)|!)/;
const HASH_DIRECTIVE_RE =
  /^#(?:!|\[|include\b|define\b|ifdef\b|ifndef\b|if\b|else\b|elif\b|endif\b|pragma\b|undef\b|error\b|warning\b|region\b|endregion\b|line\b)/i;
const HASH_COMMENT_FILE_RE =
  /(?:\.(?:py|pyw|rb|sh|bash|zsh|fish|pl|pm|r|yaml|yml|toml|ini|cfg|conf|tf|tfvars|hcl|nix|ex|exs|cr|mk|cmake|ps1|psm1|dockerfile)|(?:^|\/)(?:Makefile|Dockerfile))$/i;
const DASH_COMMENT_FILE_RE = /\.(?:sql|lua|hs|elm|ada|vhd|vhdl)$/i;

const ALLOWED_ROOT_MD = new Set([
  "tickets.md", "product.md", "principles.md", "features.md", "readme.md",
  "changelog.md", "agents.md", "gemini.md", "claude.md", "contributing.md", "license.md",
]);
const ALLOWED_MD_DIRS = ["features/", "docs/", "skills/", "rules/", ".github/", ".tickets/", ".yanluo/"];
const COMMENT_SLOP_MIN_LINES = 25;
const COMMENT_SLOP_MAX_RATIO = 0.35;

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

export function findUnsolicitedMarkdown(newFiles, ticketsFileName = "Tickets.md") {
  if (!Array.isArray(newFiles)) return [];
  const normTickets = String(ticketsFileName || "Tickets.md").replace(/\\/g, "/").toLowerCase();
  return newFiles.reduce((out, file) => {
    const norm = String(file || "").replace(/\\/g, "/").replace(/^\.\//, "");
    const lower = norm.toLowerCase();
    if (!lower.endsWith(".md") || lower === normTickets || lower.endsWith(`/${normTickets}`)) return out;
    const allowed = !lower.includes("/")
      ? ALLOWED_ROOT_MD.has(lower)
      : ALLOWED_MD_DIRS.some((dir) => lower.startsWith(dir));
    if (!allowed) out.push(norm);
    return out;
  }, []);
}

export function detectUiFiles(touchedFiles) {
  if (!Array.isArray(touchedFiles)) return [];
  return touchedFiles.filter((file) => {
    const norm = String(file || "").replace(/\\/g, "/");
    return !TEST_FILE_RE.test(norm) && UI_FILE_RE.test(norm);
  });
}

function hasValidImageHeader(filePath, ext) {
  const fd = fs.openSync(filePath, "r");
  try {
    const buf = Buffer.alloc(12);
    const n = fs.readSync(fd, buf, 0, 12, 0);
    if (ext === ".png") {
      return n >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a;
    }
    if (ext === ".jpg" || ext === ".jpeg") return n >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    if (ext === ".webp") return n >= 12 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP";
    return false;
  } finally {
    fs.closeSync(fd);
  }
}

export function resolveScreenshotSource(rawPath, workspaceRoot) {
  if (typeof rawPath !== "string" || !rawPath.trim()) {
    return { ok: false, error: "--screenshot requires an image path (.png, .jpg, .jpeg, .webp)." };
  }
  const trimmed = rawPath.trim();
  const candidates = path.isAbsolute(trimmed)
    ? [trimmed]
    : [path.resolve(workspaceRoot, trimmed), path.resolve(process.cwd(), trimmed)];
  const resolved = candidates.find((p) => fs.existsSync(p)) || candidates[0];
  if (!IMAGE_EXT_RE.test(resolved)) {
    return { ok: false, error: `Unsupported screenshot format "${path.basename(resolved)}". Use .png, .jpg, .jpeg, or .webp.` };
  }
  if (!fs.existsSync(resolved)) return { ok: false, error: `Screenshot file not found: ${trimmed}` };
  try {
    const stat = fs.statSync(resolved);
    if (!stat.isFile() || stat.size === 0) return { ok: false, error: `Screenshot path must be a non-empty file: ${trimmed}` };
    const ext = path.extname(resolved).toLowerCase();
    if (!hasValidImageHeader(resolved, ext)) {
      return { ok: false, error: `Screenshot file "${path.basename(resolved)}" does not have a valid ${ext.slice(1).toUpperCase()} header.` };
    }
  } catch {
    return { ok: false, error: `Cannot read screenshot file: ${trimmed}` };
  }
  return { ok: true, srcPath: resolved, filename: path.basename(resolved) };
}

export function persistScreenshotProof(srcPath, runtimeDir, ticketId, workspaceRoot) {
  const proofsDir = path.join(runtimeDir, "proofs", ticketId);
  fs.mkdirSync(proofsDir, { recursive: true });
  const filename = path.basename(srcPath);
  const destPath = path.join(proofsDir, filename);
  const norm = (p) => (process.platform === "win32" ? p.toLowerCase() : p);
  let sameFile = norm(path.resolve(srcPath)) === norm(path.resolve(destPath));
  if (!sameFile && fs.existsSync(destPath)) {
    try {
      sameFile = norm(fs.realpathSync(srcPath)) === norm(fs.realpathSync(destPath));
    } catch {
      // Fall back to copy.
    }
  }
  if (!sameFile) fs.copyFileSync(srcPath, destPath);
  return { destPath, relPath: path.relative(workspaceRoot, destPath).replace(/\\/g, "/"), filename };
}

function isExemptComment(t) {
  return CONTRACT_ANNOTATION_RE.test(t) || LICENSE_COMMENT_RE.test(t);
}

function classifyAddedCodeLine(rawLine, state, filePath = "") {
  const t = rawLine.trim();
  if (!t) return "blank";
  if (state.inBlock) {
    if (isExemptComment(t)) state.inExemptBlock = true;
    if (t.includes("*/")) {
      const exempt = state.inExemptBlock;
      state.inBlock = false;
      state.inExemptBlock = false;
      if (t.slice(t.indexOf("*/") + 2).trim()) return "code";
      return exempt || t === "*/" || t === "**/" ? "excluded" : "comment";
    }
    return state.inExemptBlock || t === "*" ? "excluded" : "comment";
  }
  if (t.startsWith("/*")) {
    const isJsDoc = t.startsWith("/**") && !t.startsWith("/***");
    const exempt = isJsDoc || isExemptComment(t);
    if (t.includes("*/")) {
      if (t.slice(t.indexOf("*/") + 2).trim()) return "code";
      return exempt ? "excluded" : "comment";
    }
    state.inBlock = true;
    state.inExemptBlock = exempt;
    return exempt ? "excluded" : "comment";
  }
  if (t.startsWith("//")) return RUST_DOC_RE.test(t) || isExemptComment(t) ? "excluded" : "comment";
  if (t.startsWith("#") && HASH_COMMENT_FILE_RE.test(filePath)) {
    return HASH_DIRECTIVE_RE.test(t) || isExemptComment(t) ? "excluded" : "comment";
  }
  if (/^--(?:\s|$)/.test(t) && DASH_COMMENT_FILE_RE.test(filePath)) {
    return isExemptComment(t) ? "excluded" : "comment";
  }
  return "code";
}

function formatCommentSlopSignal(file, commentLines, codeLines) {
  const total = commentLines + codeLines;
  if (commentLines < COMMENT_SLOP_MIN_LINES || total === 0 || commentLines / total <= COMMENT_SLOP_MAX_RATIO) return null;
  return `${file}: added ${commentLines} non-contract comment lines (${Math.round((commentLines / total) * 100)}% of ${total} added lines)`;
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
    newFiles: [],
    testWeakeningSignals: [],
    commentSlopSignals: [],
  };

  if (!workspaceRoot) return empty;

  let statusOut = "";
  try {
    statusOut = safeGit(["status", "--porcelain", "-uall"], workspaceRoot, 3000);
  } catch {
    return empty;
  }

  const hasHead = hasGitHead(workspaceRoot);
  const touchedSet = new Set();
  const newFilesSet = new Set();
  const untrackedFiles = [];

  for (const rawLine of statusOut.split(/\r?\n/)) {
    if (!rawLine || rawLine.length < 4) continue;
    const xy = rawLine.slice(0, 2);
    let filePart = rawLine.slice(3).trim();
    if (filePart.includes(" -> ")) filePart = filePart.split(" -> ").pop().trim();
    filePart = filePart.replace(/^"|"$/g, "").replace(/\\/g, "/");
    if (isIgnoredForDiffMetrics(filePart, ticketsFileName)) continue;
    touchedSet.add(filePart);
    if (xy === "??") {
      untrackedFiles.push(filePart);
      newFilesSet.add(filePart);
    } else if ((xy[0] === "A" && xy[1] !== "D") || xy === " A") {
      newFilesSet.add(filePart);
    }
  }

  let addedLines = 0;
  let deletedLines = 0;
  const testWeakeningSignals = [];
  const commentSlopSignals = [];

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

  // 2. Count lines & check comment slop in untracked non-ignored files.
  for (const rel of untrackedFiles) {
    try {
      const full = path.join(workspaceRoot, rel);
      const stat = fs.statSync(full);
      if (!stat.isFile() || stat.size > 1_000_000) continue;
      const content = fs.readFileSync(full, "utf8");
      const trimmedContent = content.replace(/\r?\n$/, "");
      const fileLines = trimmedContent ? trimmedContent.split(/\r?\n/) : [];
      addedLines += fileLines.length;
      if (!TEST_FILE_RE.test(rel) && !NON_CODE_FILE_RE.test(rel)) {
        const state = { inBlock: false, inExemptBlock: false };
        let comments = 0;
        let code = 0;
        for (const l of fileLines) {
          const kind = classifyAddedCodeLine(l, state, rel);
          if (kind === "comment") comments++;
          else if (kind === "code") code++;
        }
        const sig = formatCommentSlopSignal(rel, comments, code);
        if (sig) commentSlopSignals.push(sig);
      }
    } catch {
      // Ignore unreadable files.
    }
  }

  // 3. Scan unified diff for test-weakening / suppression & comment-slop patterns.
  if (touchedSet.size > 0) {
    try {
      const patch = safeGit(
        hasHead ? ["diff", "-U0", "HEAD"] : ["diff", "-U0", "--cached"],
        workspaceRoot,
        6000
      );
      let currentFile = "";
      let testAssertionsAdded = 0;
      let testAssertionsRemoved = 0;
      let fileComments = 0;
      let fileCode = 0;
      let commentState = { inBlock: false, inExemptBlock: false };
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
        if (currentFile && !TEST_FILE_RE.test(currentFile) && !NON_CODE_FILE_RE.test(currentFile)) {
          const sig = formatCommentSlopSignal(currentFile, fileComments, fileCode);
          if (sig) commentSlopSignals.push(sig);
        }
        testAssertionsAdded = 0;
        testAssertionsRemoved = 0;
        fileComments = 0;
        fileCode = 0;
        commentState = { inBlock: false, inExemptBlock: false };
      };

      for (const line of patch.split(/\r?\n/)) {
        if (line.startsWith("+++ b/")) {
          flushTestFile();
          currentFile = line.slice(6).replace(/\\/g, "/");
          continue;
        }
        if (line.startsWith("+++ /dev/null")) {
          flushTestFile();
          currentFile = "";
          continue;
        }
        if (line.startsWith("@@ ")) {
          commentState = { inBlock: false, inExemptBlock: false };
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
          } else if (!TEST_FILE_RE.test(currentFile) && !NON_CODE_FILE_RE.test(currentFile)) {
            const kind = classifyAddedCodeLine(added, commentState, currentFile);
            if (kind === "comment") fileComments++;
            else if (kind === "code") fileCode++;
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
    newFiles: Array.from(newFilesSet),
    testWeakeningSignals,
    commentSlopSignals,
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
  walkthrough = false,
  screenshot = null,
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
  if (walkthrough) {
    parts.push("walkthrough=ok");
  }
  if (screenshot) {
    parts.push(`screenshot=${screenshot}`);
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
