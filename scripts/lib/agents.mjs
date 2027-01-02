import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { loadConfig } from "./workspace.mjs";

export const AGENT_PALETTE = [
  "#2563eb", // cobalt
  "#059669", // emerald
  "#7c3aed", // violet
  "#d97706", // amber
  "#e11d48", // rose
  "#0891b2", // cyan
  "#4f46e5", // indigo
  "#ea580c", // orange
];

export const VALID_PHASES = [
  "planning",
  "researching",
  "implementing",
  "verifying",
  "reviewing",
  "blocked",
  "idle",
];

function sleepSync(ms) {
  const sab = new SharedArrayBuffer(4);
  const view = new Int32Array(sab);
  Atomics.wait(view, 0, 0, ms);
}

export function getRuntimeDir(workspaceRoot, config) {
  const rel = config?.runtimeDir || ".tickets";
  return path.resolve(workspaceRoot, rel);
}

export function ensureRuntimeDir(workspaceRoot, config) {
  const dir = getRuntimeDir(workspaceRoot, config);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const gitignorePath = path.join(dir, ".gitignore");
  if (!fs.existsSync(gitignorePath)) {
    fs.writeFileSync(gitignorePath, "*\n", "utf8");
  }
  return dir;
}

export function withRuntimeLock(runtimeDir, fn) {
  const lockPath = path.join(runtimeDir, ".lock");
  const deadline = Date.now() + 2500;
  let fd = null;

  while (Date.now() < deadline) {
    try {
      fd = fs.openSync(lockPath, "wx");
      fs.writeFileSync(fd, `${process.pid}:${Date.now()}\n`, "utf8");
      break;
    } catch (err) {
      if (err?.code !== "EEXIST") throw err;
      try {
        const stat = fs.statSync(lockPath);
        if (Date.now() - stat.mtimeMs > 15_000) {
          fs.unlinkSync(lockPath);
          continue;
        }
      } catch {
        continue;
      }
      sleepSync(25);
    }
  }

  try {
    return fn();
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close error.
      }
      try {
        fs.unlinkSync(lockPath);
      } catch {
        // Ignore unlink error.
      }
    }
  }
}

function colorForAgentId(agentId) {
  const s = String(agentId || "agent");
  let hash = 0;
  for (let i = 0; i < s.length; i++) {
    hash = (hash * 31 + s.charCodeAt(i)) >>> 0;
  }
  return AGENT_PALETTE[hash % AGENT_PALETTE.length];
}

function defaultLabelForAgentId(agentId) {
  return String(agentId || "agent")
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

export function resolveSessionId(explicit) {
  for (const candidate of [
    explicit,
    process.env.TICKET_TRACKER_SESSION_ID,
    process.env.AGY_CONVERSATION_ID,
  ]) {
    if (typeof candidate === "string" && candidate.trim()) {
      return candidate.trim();
    }
  }
  return null;
}

export function resolveAgentIdentity({ id, agent, label, color } = {}) {
  const rawId =
    (typeof agent === "string" && agent.trim()) ||
    (typeof id === "string" && id.trim()) ||
    process.env.TICKET_TRACKER_AGENT ||
    process.env.AGY_AGENT_ID ||
    `agent-${os.hostname().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 12) || "local"}`;

  const resolvedId = rawId.trim().replace(/\s+/g, "-");
  return {
    id: resolvedId,
    label:
      typeof label === "string" && label.trim()
        ? label.trim()
        : defaultLabelForAgentId(resolvedId),
    color:
      typeof color === "string" && /^#[0-9a-fA-F]{6}$/.test(color.trim())
        ? color.trim()
        : colorForAgentId(resolvedId),
  };
}

export function normalizePathList(input) {
  if (!input) return [];
  const arr = Array.isArray(input)
    ? input
    : String(input).split(/[,\n;]+/);
  const seen = new Set();
  const out = [];
  for (const raw of arr) {
    const clean = String(raw || "")
      .trim()
      .replace(/^['"`]+|['"`]+$/g, "")
      .replace(/\\/g, "/")
      .replace(/^\.\//, "");
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

export function isAgentStale(agent, timeoutMin = 30, nowMs = Date.now()) {
  if (!agent || agent.status === "idle") return false;
  const ts = Date.parse(agent.heartbeat_at || agent.started_at || "");
  if (!Number.isFinite(ts)) return true;
  const limitMs = Math.max(1, Number(timeoutMin) || 30) * 60_000;
  return nowMs - ts > limitMs;
}

function pathsOverlap(a, b) {
  const na = String(a || "").replace(/\\/g, "/").replace(/\/+$/, "");
  const nb = String(b || "").replace(/\\/g, "/").replace(/\/+$/, "");
  if (!na || !nb) return false;
  if (na === nb) return true;
  return na.startsWith(`${nb}/`) || nb.startsWith(`${na}/`);
}

export function computePathOverlaps(agents, timeoutMin = 30) {
  const active = (agents || []).filter(
    (a) => a.status !== "idle" && !isAgentStale(a, timeoutMin)
  );
  const overlaps = [];
  for (let i = 0; i < active.length; i++) {
    for (let j = i + 1; j < active.length; j++) {
      const a = active[i];
      const b = active[j];
      const pathsA = normalizePathList([...(a.claimed_paths || []), ...(a.recent_changes || [])]);
      const pathsB = normalizePathList([...(b.claimed_paths || []), ...(b.recent_changes || [])]);
      const matched = [];
      for (const pa of pathsA) {
        for (const pb of pathsB) {
          if (pathsOverlap(pa, pb)) {
            matched.push(pa.length >= pb.length ? pa : pb);
          }
        }
      }
      if (matched.length > 0) {
        overlaps.push({
          agents: [a.id, b.id],
          tickets: [a.ticket_id, b.ticket_id].filter(Boolean),
          paths: Array.from(new Set(matched)),
        });
      }
    }
  }
  return overlaps;
}

function writeJsonAtomic(filePath, obj) {
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(obj, null, 2)}\n`, "utf8");
  fs.renameSync(tmp, filePath);
}

function readJsonOrDefault(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : fallback;
  } catch {
    return fallback;
  }
}

export function isIdleAgentExpired(agent, ttlMin = 15, nowMs = Date.now()) {
  if (!agent || agent.status !== "idle" || (agent.ticket_id != null && String(agent.ticket_id).trim() !== "")) return false;
  const ttlMs = (typeof ttlMin === "number" && Number.isFinite(ttlMin) && ttlMin >= 0 ? ttlMin : 15) * 60_000;
  const ts = Date.parse(agent.heartbeat_at || agent.last_seen || agent.updated_at || agent.started_at || "");
  return !Number.isFinite(ts) || (ttlMs === 0 ? nowMs >= ts : nowMs - ts > ttlMs);
}

export function pruneExpiredIdleAgents(registry, ttlMin = 15, nowMs = Date.now()) {
  if (!registry || !Array.isArray(registry.agents)) return [];
  const evicted = [], kept = [];
  for (const a of registry.agents) (isIdleAgentExpired(a, ttlMin, nowMs) ? evicted : kept).push(a);
  if (evicted.length > 0) registry.agents = kept;
  return evicted;
}

export function loadAgentsRegistry(workspaceRoot, config, { pruneIdle = true, nowMs = Date.now() } = {}) {
  const dir = getRuntimeDir(workspaceRoot, config);
  const filePath = path.join(dir, "agents.json");
  const data = readJsonOrDefault(filePath, {
    schema_version: 1,
    updated_at: null,
    agents: [],
    recent_handovers: [],
  });
  if (!Array.isArray(data.agents)) data.agents = [];
  if (!Array.isArray(data.recent_handovers)) data.recent_handovers = [];
  if (pruneIdle) pruneExpiredIdleAgents(data, config?.agentIdleTtlMin ?? 15, nowMs);
  return data;
}

export function saveAgentsRegistry(workspaceRoot, config, registry, { pruneIdle = true, nowMs = Date.now() } = {}) {
  const dir = ensureRuntimeDir(workspaceRoot, config);
  const filePath = path.join(dir, "agents.json");
  if (pruneIdle) pruneExpiredIdleAgents(registry, config?.agentIdleTtlMin ?? 15, nowMs);
  registry.schema_version = 1;
  registry.updated_at = new Date().toISOString();
  writeJsonAtomic(filePath, registry);
  return filePath;
}

export function evictExpiredIdleAgents(workspaceRoot, config, nowMs = Date.now()) {
  const dir = getRuntimeDir(workspaceRoot, config);
  if (!fs.existsSync(path.join(dir, "agents.json"))) return [];
  return withRuntimeLock(dir, () => {
    const registry = loadAgentsRegistry(workspaceRoot, config, { pruneIdle: false });
    const evicted = pruneExpiredIdleAgents(registry, config?.agentIdleTtlMin ?? 15, nowMs);
    if (evicted.length > 0) saveAgentsRegistry(workspaceRoot, config, registry, { pruneIdle: false, nowMs });
    return evicted;
  });
}

export function appendEvent(workspaceRoot, config, event) {
  const dir = ensureRuntimeDir(workspaceRoot, config);
  const eventsPath = path.join(dir, "events.jsonl");
  const entry = {
    id: `evt_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`,
    ts: new Date().toISOString(),
    ...event,
  };
  fs.appendFileSync(eventsPath, `${JSON.stringify(entry)}\n`, "utf8");
  return entry;
}

export function readRecentEvents(workspaceRoot, config, limit = 50) {
  const dir = getRuntimeDir(workspaceRoot, config);
  const eventsPath = path.join(dir, "events.jsonl");
  try {
    if (!fs.existsSync(eventsPath)) return [];
    const lines = fs
      .readFileSync(eventsPath, "utf8")
      .split(/\r?\n/)
      .filter(Boolean);
    const out = [];
    for (const line of lines.slice(-Math.max(1, limit))) {
      try {
        out.push(JSON.parse(line));
      } catch {
        // Ignore malformed event line.
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function claimAgentTicket(
  workspaceRoot,
  config,
  {
    agent,
    label,
    color,
    sessionId = null,
    ticketId,
    ticketTitle,
    phase = "implementing",
    claimedPaths = [],
    summary = "",
    force = false,
  }
) {
  const dir = ensureRuntimeDir(workspaceRoot, config);
  const timeoutMin = config?.agentLockTimeoutMin ?? 30;
  const identity = resolveAgentIdentity({ agent, label, color });
  const resolvedSessionId = resolveSessionId(sessionId);
  const normPhase = VALID_PHASES.includes(String(phase).toLowerCase())
    ? String(phase).toLowerCase()
    : "implementing";
  const normPaths = normalizePathList(claimedPaths);
  const nowIso = new Date().toISOString();

  return withRuntimeLock(dir, () => {
    const registry = loadAgentsRegistry(workspaceRoot, config);
    const upperId = String(ticketId).toUpperCase();

    const holder = registry.agents.find(
      (a) =>
        a.id !== identity.id &&
        a.status !== "idle" &&
        String(a.ticket_id || "").toUpperCase() === upperId
    );

    let previousStaleOwner = null;
    if (holder) {
      const stale = isAgentStale(holder, timeoutMin);
      if (!stale && !force) {
        return {
          ok: false,
          conflict: holder,
          identity,
        };
      }
      previousStaleOwner = holder.id;
      holder.status = "idle";
      holder.ticket_id = null;
      holder.ticket_title = null;
      holder.phase = "idle";
      holder.session_id = null;
      holder.claimed_paths = [];
      holder.heartbeat_at = nowIso;
    }

    let entry = registry.agents.find((a) => a.id === identity.id);
    if (!entry) {
      entry = {
        id: identity.id,
        label: identity.label,
        color: identity.color,
        session_id: resolvedSessionId,
        status: "working",
        ticket_id: upperId,
        ticket_title: ticketTitle || "",
        phase: normPhase,
        claimed_paths: normPaths,
        recent_changes: [],
        last_log: summary || `Claimed ${upperId}`,
        started_at: nowIso,
        heartbeat_at: nowIso,
      };
      registry.agents.push(entry);
    } else {
      entry.label = identity.label;
      entry.color = identity.color;
      entry.session_id = resolvedSessionId;
      entry.status = normPhase === "blocked" ? "blocked" : "working";
      entry.ticket_id = upperId;
      entry.ticket_title = ticketTitle || entry.ticket_title || "";
      entry.phase = normPhase;
      entry.claimed_paths = normPaths;
      if (summary) entry.last_log = summary;
      if (!entry.started_at || entry.status === "idle") entry.started_at = nowIso;
      entry.heartbeat_at = nowIso;
    }

    saveAgentsRegistry(workspaceRoot, config, registry);

    const overlaps = computePathOverlaps(registry.agents, timeoutMin).filter((o) =>
      o.agents.includes(identity.id)
    );
    const otherActive = registry.agents.filter(
      (a) =>
        a.id !== identity.id &&
        a.status !== "idle" &&
        !isAgentStale(a, timeoutMin)
    );
    const relevantHandovers = registry.recent_handovers
      .filter((h) => {
        if (normPaths.length === 0) return true;
        return (h.touched_files || []).some((f) =>
          normPaths.some((p) => pathsOverlap(f, p))
        );
      })
      .slice(0, 5);

    return {
      ok: true,
      agent: entry,
      overlaps,
      otherActive,
      relevantHandovers,
      previousStaleOwner,
    };
  });
}

export function heartbeatAgent(
  workspaceRoot,
  config,
  {
    agent,
    label,
    color,
    sessionId = null,
    ticketId,
    ticketTitle,
    phase,
    summary,
    touchedFiles = [],
  }
) {
  const dir = ensureRuntimeDir(workspaceRoot, config);
  const identity = resolveAgentIdentity({ agent, label, color });
  const explicitSessionId = typeof sessionId === "string" ? sessionId.trim() : "";
  const files = normalizePathList(touchedFiles);
  const nowIso = new Date().toISOString();

  return withRuntimeLock(dir, () => {
    const registry = loadAgentsRegistry(workspaceRoot, config);
    const upperId = ticketId ? String(ticketId).toUpperCase() : null;
    let entry = registry.agents.find((a) => a.id === identity.id);
    if (!entry) {
      entry = {
        id: identity.id,
        label: identity.label,
        color: identity.color,
        session_id: resolveSessionId(explicitSessionId),
        status: "working",
        ticket_id: upperId,
        ticket_title: ticketTitle || "",
        phase: phase && VALID_PHASES.includes(phase) ? phase : "implementing",
        claimed_paths: files,
        recent_changes: files,
        last_log: summary || "",
        started_at: nowIso,
        heartbeat_at: nowIso,
      };
      registry.agents.push(entry);
    } else {
      entry.label = identity.label;
      entry.color = identity.color;
      if (explicitSessionId) entry.session_id = explicitSessionId;
      else if (!entry.session_id) entry.session_id = resolveSessionId();
      if (upperId) entry.ticket_id = upperId;
      if (ticketTitle) entry.ticket_title = ticketTitle;
      if (phase && VALID_PHASES.includes(phase)) {
        entry.phase = phase;
        entry.status = phase === "blocked" ? "blocked" : phase === "idle" ? "idle" : "working";
      } else if (entry.status === "idle" && upperId) {
        entry.status = "working";
      }
      if (summary) entry.last_log = summary;
      if (files.length > 0) {
        entry.recent_changes = normalizePathList([...(entry.recent_changes || []), ...files]);
        entry.claimed_paths = normalizePathList([...(entry.claimed_paths || []), ...files]);
      }
      entry.heartbeat_at = nowIso;
    }

    saveAgentsRegistry(workspaceRoot, config, registry);
    return entry;
  });
}

export function releaseAgentTicket(
  workspaceRoot,
  config,
  {
    agent,
    label,
    color,
    sessionId = null,
    ticketId,
    ticketTitle,
    outcomeStatus = "OPEN",
    summary = "",
    touchedFiles = [],
    unregister = false,
  }
) {
  const dir = ensureRuntimeDir(workspaceRoot, config);
  const nowIso = new Date().toISOString();
  const upperId = ticketId ? String(ticketId).toUpperCase() : null;
  const extraFiles = normalizePathList(touchedFiles);

  return withRuntimeLock(dir, () => {
    const registry = loadAgentsRegistry(workspaceRoot, config);
    const identity = agent
      ? resolveAgentIdentity({ agent, label, color })
      : null;

    let entry =
      (identity && registry.agents.find((a) => a.id === identity.id)) ||
      (upperId &&
        registry.agents.find(
          (a) =>
            a.status !== "idle" &&
            String(a.ticket_id || "").toUpperCase() === upperId
        )) ||
      null;

    const handoverFiles = normalizePathList([
      ...(entry?.recent_changes || []),
      ...(entry?.claimed_paths || []),
      ...extraFiles,
    ]);

    const resolvedIdentity = entry
      ? { id: entry.id, label: entry.label, color: entry.color }
      : identity || resolveAgentIdentity();
    const explicitSessionId = typeof sessionId === "string" ? sessionId.trim() : "";
    const resolvedSessionId = resolveSessionId(explicitSessionId || entry?.session_id);

    const unregistered = Boolean(entry && unregister);
    if (unregistered) {
      registry.agents = registry.agents.filter((a) => a !== entry);
    } else if (entry) {
      entry.status = "idle";
      entry.phase = "idle";
      entry.session_id = null;
      entry.ticket_id = null;
      entry.ticket_title = null;
      entry.claimed_paths = [];
      if (summary) entry.last_log = summary;
      entry.heartbeat_at = nowIso;
    }

    let handover = null;
    if (upperId) {
      handover = {
        agent_id: resolvedIdentity.id,
        agent_label: resolvedIdentity.label,
        agent_color: resolvedIdentity.color,
        session_id: resolvedSessionId,
        ticket_id: upperId,
        ticket_title: ticketTitle || "",
        outcome_status: outcomeStatus,
        finished_at: nowIso,
        summary: summary || `Updated ${upperId} -> ${outcomeStatus}`,
        touched_files: handoverFiles.slice(0, 20),
      };
      registry.recent_handovers.unshift(handover);
      registry.recent_handovers = registry.recent_handovers.slice(0, 30);
    }

    saveAgentsRegistry(workspaceRoot, config, registry);
    return { agent: unregistered ? null : entry, unregistered, identity: resolvedIdentity, handover };
  });
}

export function unregisterAgent(workspaceRoot, agentId, { force = false, reason = "", config = null } = {}) {
  const cleanId = String(agentId || "").trim();
  if (!cleanId) return { ok: false, error: "Agent ID is required." };
  const cfg = config || loadConfig(workspaceRoot);
  const dir = getRuntimeDir(workspaceRoot, cfg);
  if (!fs.existsSync(path.join(dir, "agents.json"))) return { ok: false, notFound: true, error: `Agent ${cleanId} not found in registry.` };
  return withRuntimeLock(dir, () => {
    const registry = loadAgentsRegistry(workspaceRoot, cfg, { pruneIdle: false });
    const idx = registry.agents.findIndex((a) => a.id === cleanId);
    if (idx === -1) return { ok: false, notFound: true, error: `Agent ${cleanId} not found in registry.` };
    const entry = registry.agents[idx];
    const hasTicket = entry.ticket_id != null && String(entry.ticket_id).trim() !== "";
    const isActive = entry.status !== "idle" || hasTicket;
    if (isActive && !force) {
      return { ok: false, conflict: entry, error: `Agent ${entry.id} is currently ${entry.status || "active"}${hasTicket ? ` on ${entry.ticket_id}` : ""}. Release/complete its ticket first or pass --force.` };
    }
    registry.agents.splice(idx, 1);
    saveAgentsRegistry(workspaceRoot, cfg, registry);
    appendEvent(workspaceRoot, cfg, {
      type: "agent_unregister", agent_id: entry.id, agent_label: entry.label, agent_color: entry.color,
      session_id: entry.session_id || undefined, ticket_id: entry.ticket_id || undefined,
      summary: String(reason || "").trim() || `Unregistered agent ${entry.id}${force && isActive ? " (forced)" : ""}`,
    });
    return { ok: true, agent: entry, forced: Boolean(force && isActive) };
  });
}

export function pruneStaleAgents(workspaceRoot, config) {
  const dir = getRuntimeDir(workspaceRoot, config);
  if (!fs.existsSync(path.join(dir, "agents.json"))) return [];
  const timeoutMin = config?.agentLockTimeoutMin ?? 30;
  const nowIso = new Date().toISOString();

  return withRuntimeLock(dir, () => {
    const registry = loadAgentsRegistry(workspaceRoot, config, { pruneIdle: false });
    const pruned = [];
    for (const a of registry.agents) {
      if (a.status !== "idle" && isAgentStale(a, timeoutMin)) {
        pruned.push({ id: a.id, ticket_id: a.ticket_id });
        a.status = "idle";
        a.phase = "idle";
        a.session_id = null;
        a.ticket_id = null;
        a.ticket_title = null;
        a.claimed_paths = [];
        a.heartbeat_at = nowIso;
      }
    }
    if (pruned.length > 0) {
      saveAgentsRegistry(workspaceRoot, config, registry, { pruneIdle: false });
    }
    return pruned;
  });
}

export function loadInbox(workspaceRoot, config) {
  const dir = getRuntimeDir(workspaceRoot, config);
  const filePath = path.join(dir, "inbox.json");
  const data = readJsonOrDefault(filePath, {
    schema_version: 1,
    updated_at: null,
    items: [],
  });
  if (!Array.isArray(data.items)) data.items = [];
  return data;
}

export function saveInbox(workspaceRoot, config, inbox) {
  const dir = ensureRuntimeDir(workspaceRoot, config);
  const filePath = path.join(dir, "inbox.json");
  inbox.schema_version = 1;
  inbox.updated_at = new Date().toISOString();
  writeJsonAtomic(filePath, inbox);
  return filePath;
}

function nextInboxId(items) {
  let maxNum = 0;
  for (const it of items) {
    const m = /^PP-(\d+)$/i.exec(String(it.id || ""));
    if (m) {
      const n = Number.parseInt(m[1], 10);
      if (Number.isFinite(n) && n > maxNum) maxNum = n;
    }
  }
  return `PP-${String(maxNum + 1).padStart(3, "0")}`;
}

export function addInboxItem(
  workspaceRoot,
  config,
  {
    ticketId,
    agent,
    title,
    painpoint,
    suggestedPriority = "P2",
    suggestedVerify = null,
  }
) {
  const dir = ensureRuntimeDir(workspaceRoot, config);
  const identity = resolveAgentIdentity(
    typeof agent === "string" ? { agent } : agent || {}
  );
  const cleanPainpoint = String(painpoint || "").trim();
  const cleanTitle =
    String(title || "").trim() ||
    cleanPainpoint.split(/[.!?](?:\s|$)|\r?\n/)[0].trim().slice(0, 88) ||
    `Address painpoint from ${ticketId || "session"}`;

  return withRuntimeLock(dir, () => {
    const inbox = loadInbox(workspaceRoot, config);
    const normPain = cleanPainpoint.toLowerCase();
    const existing = inbox.items.find(
      (it) =>
        it.status === "pending" &&
        (String(it.painpoint || "").trim().toLowerCase() === normPain ||
          String(it.title || "").trim().toLowerCase() === cleanTitle.toLowerCase())
    );
    if (existing) {
      return { action: "existing", item: existing };
    }

    const item = {
      id: nextInboxId(inbox.items),
      ticket_id: ticketId ? String(ticketId).toUpperCase() : null,
      agent_id: identity.id,
      agent_label: identity.label,
      agent_color: identity.color,
      created_at: new Date().toISOString(),
      title: cleanTitle,
      painpoint: cleanPainpoint,
      suggested_priority: suggestedPriority || "P2",
      suggested_verify: suggestedVerify || null,
      status: "pending",
      promoted_ticket_id: null,
    };
    inbox.items.push(item);
    saveInbox(workspaceRoot, config, inbox);
    return { action: "added", item };
  });
}

export function updateInboxItem(workspaceRoot, config, id, patch) {
  const dir = ensureRuntimeDir(workspaceRoot, config);
  const upperId = String(id || "").trim().toUpperCase();
  return withRuntimeLock(dir, () => {
    const inbox = loadInbox(workspaceRoot, config);
    const item = inbox.items.find((it) => String(it.id).toUpperCase() === upperId);
    if (!item) return null;
    Object.assign(item, patch);
    saveInbox(workspaceRoot, config, inbox);
    return item;
  });
}

export const VALID_MEMORY_CATEGORIES = ["principle", "pattern", "gotcha", "verification"];
export const VALID_MEMORY_STATUSES = ["new", "approved", "pruned"];

export function normalizeMemoryCategory(raw, fallback = "pattern") {
  const norm = String(raw || "").trim().toLowerCase();
  return VALID_MEMORY_CATEGORIES.includes(norm) ? norm : fallback;
}

const normalizeMemoryText = (text) =>
  String(text || "").trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

const memoryToken = (w) => (w.length >= 5 && w.endsWith("s") ? w.slice(0, -1) : w);

function isNearDuplicateMemory(a, b) {
  const na = normalizeMemoryText(a), nb = normalizeMemoryText(b);
  if (!na || !nb) return false;
  if (na === nb) return "exact";
  const ta = new Set(na.split(" ").filter((w) => w.length >= 3).map(memoryToken));
  const tb = new Set(nb.split(" ").filter((w) => w.length >= 3).map(memoryToken));
  if (ta.size < 3 || tb.size < 3) return false;
  let inter = 0;
  for (const w of ta) if (tb.has(w)) inter++;
  return inter / (ta.size + tb.size - inter) >= 0.72 ? "overlap" : false;
}

function nextMemoryId(items) {
  let maxNum = 0;
  for (const it of items) {
    const m = /^MEM-(\d+)$/i.exec(String(it.id || ""));
    if (m) maxNum = Math.max(maxNum, Number.parseInt(m[1], 10) || 0);
  }
  return `MEM-${String(maxNum + 1).padStart(3, "0")}`;
}

export function loadMemory(workspaceRoot, config) {
  const data = readJsonOrDefault(path.join(getRuntimeDir(workspaceRoot, config), "memory.json"), {
    schema_version: 1, updated_at: null, items: [],
  });
  if (!Array.isArray(data.items)) data.items = Array.isArray(data.entries) ? data.entries : [];
  return data;
}

export function saveMemory(workspaceRoot, config, memory) {
  const filePath = path.join(ensureRuntimeDir(workspaceRoot, config), "memory.json");
  writeJsonAtomic(filePath, {
    schema_version: 1, updated_at: new Date().toISOString(), items: Array.isArray(memory.items) ? memory.items : [],
  });
  return filePath;
}

export function addMemoryItem(workspaceRoot, config, { text, category = "pattern", sourceTicket = null }) {
  const cleanText = String(text || "").trim().replace(/\s+/g, " ");
  if (!cleanText) throw new Error("Memory text cannot be empty.");
  const dir = ensureRuntimeDir(workspaceRoot, config);
  const normText = normalizeMemoryText(cleanText);
  const normCat = normalizeMemoryCategory(category, "pattern");
  const ticketRef = typeof sourceTicket === "string" && sourceTicket.trim() ? sourceTicket.trim().toUpperCase() : null;
  return withRuntimeLock(dir, () => {
    const memory = loadMemory(workspaceRoot, config);
    const existing = memory.items.find(
      (it) => it.status !== "pruned" && (normText ? normalizeMemoryText(it.text) === normText : it.text.toLowerCase() === cleanText.toLowerCase())
    );
    if (existing) return { action: "existing", item: existing };
    const nowIso = new Date().toISOString();
    const item = {
      id: nextMemoryId(memory.items), text: cleanText, category: normCat, status: "new",
      source_ticket: ticketRef, created_at: nowIso, updated_at: nowIso,
    };
    memory.items.push(item);
    saveMemory(workspaceRoot, config, memory);
    return { action: "added", item };
  });
}

export function updateMemoryItem(workspaceRoot, config, id, patch) {
  const dir = ensureRuntimeDir(workspaceRoot, config);
  const upperId = String(id || "").trim().toUpperCase();
  return withRuntimeLock(dir, () => {
    const memory = loadMemory(workspaceRoot, config);
    const item = memory.items.find((it) => String(it.id).toUpperCase() === upperId);
    if (!item) return null;
    Object.assign(item, patch, { updated_at: new Date().toISOString() });
    saveMemory(workspaceRoot, config, memory);
    return item;
  });
}

export function meditateMemory(workspaceRoot, config, { apply = false, pruneStale = false, staleDays = 14, nowMs = Date.now() } = {}) {
  const validDays =
    typeof staleDays === "number"
      ? staleDays
      : typeof staleDays === "string" && staleDays.trim() !== ""
      ? Number(staleDays)
      : NaN;
  const thresholdMs = (Number.isFinite(validDays) && validDays >= 0 ? validDays : 14) * 86_400_000;
  const run = () => {
    const memory = loadMemory(workspaceRoot, config);
    const active = memory.items
      .map((item, index) => ({ item, index }))
      .filter(({ item }) => item.status !== "pruned")
      .sort((a, b) => (a.item.status === "approved" ? 0 : 1) - (b.item.status === "approved" ? 0 : 1) || a.index - b.index);
    const kept = [], duplicates = [], stale = [], promotionCandidates = [], categoryCounts = {};
    for (const { item } of active) {
      const match = kept.find((k) => isNearDuplicateMemory(item.text, k.text));
      if (match) duplicates.push({ id: item.id, duplicate_of: match.id, text: item.text, reason: isNearDuplicateMemory(item.text, match.text) });
      else kept.push(item);
    }
    for (const item of kept) {
      const cat = normalizeMemoryCategory(item.category, "pattern");
      categoryCounts[cat] = (categoryCounts[cat] || 0) + 1;
      if (item.status === "new") {
        const ts = Date.parse(item.updated_at || item.created_at || "");
        if (Number.isFinite(ts) && nowMs - ts >= thresholdMs) stale.push({ id: item.id, text: item.text, age_days: Math.floor((nowMs - ts) / 86_400_000) });
      } else if (item.status === "approved" && (cat === "principle" || cat === "verification")) {
        promotionCandidates.push({ id: item.id, text: item.text, category: cat, target: cat === "principle" ? "Principles.md" : "mechanical_check" });
      }
    }
    const recurringCategories = Object.entries(categoryCounts).filter(([, c]) => c >= 2).sort((a, b) => b[1] - a[1])
      .map(([category, count]) => ({ category, count, suggestion: category === "verification" || category === "gotcha" ? "mechanical_check" : "Principles.md" }));
    const prunedIds = [];
    if (apply) {
      const toPrune = new Set([...duplicates.map((d) => d.id), ...(pruneStale ? stale.map((s) => s.id) : [])]);
      const nowIso = new Date(nowMs).toISOString();
      for (const item of memory.items) {
        if (toPrune.has(item.id) && item.status !== "pruned") { item.status = "pruned"; item.updated_at = nowIso; prunedIds.push(item.id); }
      }
      if (prunedIds.length > 0) saveMemory(workspaceRoot, config, memory);
    }
    return {
      applied: Boolean(apply), prunedIds, duplicates, stale, categoryCounts, recurringCategories,
      promotionCandidates, activeCount: memory.items.filter((it) => it.status !== "pruned").length, totalCount: memory.items.length,
    };
  };
  const dir = getRuntimeDir(workspaceRoot, config);
  return apply && fs.existsSync(path.join(dir, "memory.json")) ? withRuntimeLock(dir, run) : run();
}
