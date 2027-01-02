import fs from "node:fs";

export const VALID_STATUSES = [
  "RESEARCH",
  "NEEDS_DECISION",
  "OPEN",
  "IN_PROGRESS",
  "PARKED",
  "DONE",
];

export const VALID_PRIORITIES = ["P0", "P1", "P2", "P3"];

const STANDARD_FIELD_ORDER = [
  "status",
  "priority",
  "source",
  "owner",
  "derived_from",
  "feature",
  "goal",
  "outcome",
  "decisions",
  "constraints",
  "forbid_paths",
  "verify",
  "budget",
  "ref",
  "proof",
  "notes",
  "log",
];

export const DEFAULT_HEADER = [
  "# Tickets",
  "",
  "> Managed by Antigravity `ticket-tracker`. Keep tickets small, verifiable, and bounded.",
  "> Status values: `RESEARCH` | `NEEDS_DECISION` | `OPEN` | `IN_PROGRESS` | `PARKED` | `DONE`",
  "",
].join("\n");

const HEADING_RE = /^##\s+(T-\d+)\s*(?:·|-|:|—|\|)\s*(.+?)\s*$/;
const FIELD_RE = /^-\s+(?:\*\*([A-Za-z0-9_-]+):\*\*|([A-Za-z0-9_-]+):)\s*(.*)$/;
const SUB_BULLET_RE = /^\s+-\s+(.*)$/;

export function normalizeStatus(value, fallback = "OPEN") {
  if (!value) return fallback;
  const up = String(value).trim().toUpperCase().replace(/[\s-]+/g, "_");
  return VALID_STATUSES.includes(up) ? up : fallback;
}

export function normalizePriority(value, fallback = "P2") {
  if (!value) return fallback;
  const up = String(value).trim().toUpperCase();
  return VALID_PRIORITIES.includes(up) ? up : fallback;
}

export function parseDecisionLine(raw) {
  const s = String(raw || "").trim();
  const resolvedMatch = /^\[(?:resolved|done|x)\]\s*(.+?)(?:\s*(?:->|→)\s*(.+))?$/i.exec(s);
  if (resolvedMatch) {
    return {
      state: "resolved",
      question: resolvedMatch[1].trim(),
      answer: (resolvedMatch[2] || "").trim(),
      raw: s,
    };
  }
  const openMatch = /^\[(?:open\??|\s*)\]\s*(.+)$/i.exec(s);
  if (openMatch) {
    return {
      state: "open",
      question: openMatch[1].trim(),
      answer: "",
      raw: s,
    };
  }
  const arrowSplit = /^(.+?)\s*(?:->|→)\s*(.+)$/.exec(s);
  if (arrowSplit) {
    return {
      state: "resolved",
      question: arrowSplit[1].trim(),
      answer: arrowSplit[2].trim(),
      raw: s,
    };
  }
  return {
    state: "open",
    question: s,
    answer: "",
    raw: s,
  };
}

export function formatDecisionLine(decision) {
  if (typeof decision === "string") {
    return formatDecisionLine(parseDecisionLine(decision));
  }
  if (decision.state === "resolved") {
    return decision.answer
      ? `[resolved] ${decision.question} -> ${decision.answer}`
      : `[resolved] ${decision.question}`;
  }
  return `[open?] ${decision.question}`;
}

export function parseLogLine(raw) {
  const s = String(raw || "").trim();
  // Format: `2027-01-01T21:15Z` · `agent-1` · Summary... · **painpoint:** ... → **derived:** `T-002`
  let rest = s;
  let timestamp = "";
  let agent = "";

  const headMatch = /^`([^`]+)`\s*·\s*`([^`]+)`\s*·\s*(.*)$/.exec(rest);
  if (headMatch) {
    timestamp = headMatch[1].trim();
    agent = headMatch[2].trim();
    rest = headMatch[3].trim();
  }

  let derived = "";
  let inboxId = "";
  const derivedMatch = /\s*(?:→|->)\s*\*\*derived:\*\*\s*`?([A-Z]+-\d+)`?\s*$/i.exec(rest);
  if (derivedMatch) {
    derived = derivedMatch[1].toUpperCase();
    rest = rest.slice(0, derivedMatch.index).trim();
  } else {
    const inboxMatch = /\s*(?:→|->)\s*\*\*inbox:\*\*\s*`?([A-Z]+-\d+)`?\s*$/i.exec(rest);
    if (inboxMatch) {
      inboxId = inboxMatch[1].toUpperCase();
      rest = rest.slice(0, inboxMatch.index).trim();
    }
  }

  let painpoint = "";
  const painMatch = /\s*·\s*\*\*painpoint:\*\*\s*(.*)$/i.exec(rest);
  if (painMatch) {
    painpoint = painMatch[1].trim();
    rest = rest.slice(0, painMatch.index).trim();
  }

  return {
    timestamp,
    agent,
    summary: rest,
    painpoint,
    derived,
    inboxId,
    raw: s,
  };
}

export function formatLogLine({
  timestamp,
  agent,
  summary,
  painpoint = "",
  derived = "",
  inboxId = "",
}) {
  const ts =
    timestamp ||
    new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  const cleanSummary = String(summary || "").replace(/\s+/g, " ").trim();
  const parts = [`\`${ts}\``, `\`${agent || "agent"}\``, cleanSummary];
  let out = parts.join(" · ");
  if (painpoint && String(painpoint).trim()) {
    out += ` · **painpoint:** ${String(painpoint).replace(/\s+/g, " ").trim()}`;
  }
  if (derived) {
    out += ` → **derived:** \`${String(derived).toUpperCase()}\``;
  } else if (inboxId) {
    out += ` → **inbox:** \`${String(inboxId).toUpperCase()}\``;
  }
  return out;
}

export function formatOwnerField({ id, lockedAt, phase, sessionId }) {
  if (!id) return "";
  const meta = [];
  if (lockedAt) meta.push(`locked: ${String(lockedAt).replace(/\.\d{3}Z$/, "Z")}`);
  if (phase) meta.push(`phase: ${phase}`);
  const cleanSession = typeof sessionId === "string" ? sessionId.trim() : "";
  if (cleanSession) meta.push(`session: ${cleanSession}`);
  return meta.length > 0 ? `${id} (${meta.join(" · ")})` : id;
}

export function parseOwnerField(raw) {
  const s = String(raw || "").trim();
  if (!s || s === "—" || s === "-") return null;
  const m = /^([^\s(]+)(?:\s*\((.+)\))?$/.exec(s);
  if (!m) return { id: s, lockedAt: null, phase: null, sessionId: null };
  const id = m[1].trim();
  const inside = m[2] || "";
  const lockedMatch = /locked:\s*([^·)]+)/i.exec(inside);
  const phaseMatch = /phase:\s*([^·)]+)/i.exec(inside);
  const sessionMatch = /session:\s*([^·)]+)/i.exec(inside);
  return {
    id,
    lockedAt: lockedMatch ? lockedMatch[1].trim() : null,
    phase: phaseMatch ? phaseMatch[1].trim() : null,
    sessionId: sessionMatch ? sessionMatch[1].trim() : null,
  };
}

export function parseTicketsMarkdown(content) {
  if (!content || !content.trim()) {
    return { preamble: DEFAULT_HEADER, tickets: [] };
  }

  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const preambleLines = [];
  const tickets = [];
  let current = null;
  let activeListKey = null;

  for (const line of lines) {
    const headingMatch = line.match(HEADING_RE);
    if (headingMatch) {
      if (current) tickets.push(current);
      current = {
        id: headingMatch[1].toUpperCase(),
        title: headingMatch[2].trim(),
        fields: {},
        decisions: [],
        logs: [],
        extraLines: [],
      };
      activeListKey = null;
      continue;
    }

    if (!current) {
      preambleLines.push(line);
      continue;
    }

    const fieldMatch = line.match(FIELD_RE);
    if (fieldMatch) {
      const key = (fieldMatch[1] || fieldMatch[2]).trim().toLowerCase();
      const val = (fieldMatch[3] || "").trim();
      if (key === "decisions") {
        activeListKey = "decisions";
        if (val && val !== "—" && val !== "-") {
          current.decisions.push(parseDecisionLine(val));
        }
      } else if (key === "log") {
        activeListKey = "log";
        if (val && val !== "—" && val !== "-") {
          current.logs.push(parseLogLine(val));
        }
      } else {
        activeListKey = null;
        current.fields[key] = val;
      }
      continue;
    }

    if (activeListKey) {
      const subMatch = line.match(SUB_BULLET_RE);
      if (subMatch) {
        if (activeListKey === "decisions") {
          current.decisions.push(parseDecisionLine(subMatch[1]));
        } else if (activeListKey === "log") {
          current.logs.push(parseLogLine(subMatch[1]));
        }
        continue;
      }
      if (line.trim() === "") {
        activeListKey = null;
        continue;
      }
    }

    if (line.trim() !== "") {
      activeListKey = null;
      current.extraLines.push(line);
    }
  }

  if (current) tickets.push(current);

  for (const t of tickets) {
    t.fields.status = normalizeStatus(t.fields.status, "OPEN");
    t.fields.priority = normalizePriority(t.fields.priority, "P2");
    if (!t.fields.source) t.fields.source = "manual";
  }

  let preamble = preambleLines.join("\n").trimEnd();
  if (!preamble) {
    preamble = DEFAULT_HEADER.trimEnd();
  }

  return { preamble: `${preamble}\n`, tickets };
}

export function serializeTicket(ticket) {
  const lines = [`## ${ticket.id} · ${ticket.title}`];
  const fields = { ...ticket.fields };
  fields.status = normalizeStatus(fields.status, "OPEN");
  fields.priority = normalizePriority(fields.priority, "P2");
  if (!fields.source) fields.source = "manual";

  const decisions = Array.isArray(ticket.decisions) ? ticket.decisions : [];
  const logs = Array.isArray(ticket.logs) ? ticket.logs : [];

  const emitted = new Set();
  for (const key of STANDARD_FIELD_ORDER) {
    if (key === "decisions") {
      if (decisions.length > 0) {
        lines.push("- **decisions:**");
        for (const d of decisions) {
          lines.push(`  - ${formatDecisionLine(d)}`);
        }
      }
      emitted.add(key);
      continue;
    }
    if (key === "log") {
      if (logs.length > 0) {
        lines.push("- **log:**");
        for (const l of logs) {
          lines.push(`  - ${typeof l === "string" ? l : formatLogLine(l)}`);
        }
      }
      emitted.add(key);
      continue;
    }
    if (fields[key] !== undefined && fields[key] !== "") {
      lines.push(`- **${key}:** ${fields[key]}`);
      emitted.add(key);
    }
  }

  for (const [key, val] of Object.entries(fields)) {
    if (!emitted.has(key) && val !== undefined && val !== "") {
      lines.push(`- **${key}:** ${val}`);
    }
  }

  if (Array.isArray(ticket.extraLines) && ticket.extraLines.length > 0) {
    for (const extra of ticket.extraLines) {
      lines.push(extra);
    }
  }

  return lines.join("\n");
}

export function serializeTicketsMarkdown(doc) {
  const preamble = (doc.preamble || DEFAULT_HEADER).trimEnd();
  if (!doc.tickets || doc.tickets.length === 0) {
    return `${preamble}\n`;
  }
  const body = doc.tickets.map(serializeTicket).join("\n\n");
  return `${preamble}\n\n${body}\n`;
}

export function loadTicketsFile(filePath) {
  if (!fs.existsSync(filePath)) {
    return { exists: false, doc: { preamble: DEFAULT_HEADER, tickets: [] } };
  }
  const raw = fs.readFileSync(filePath, "utf8");
  return { exists: true, doc: parseTicketsMarkdown(raw) };
}

export function saveTicketsFile(filePath, doc) {
  const serialized = serializeTicketsMarkdown(doc);
  fs.writeFileSync(filePath, serialized, "utf8");
}

export function nextTicketId(tickets) {
  let maxNum = 0;
  for (const t of tickets) {
    const m = /^T-(\d+)$/i.exec(t.id);
    if (m) {
      const n = Number.parseInt(m[1], 10);
      if (Number.isFinite(n) && n > maxNum) maxNum = n;
    }
  }
  return `T-${String(maxNum + 1).padStart(3, "0")}`;
}

export function countByStatus(tickets) {
  const counts = {
    total: tickets.length,
    RESEARCH: 0,
    OPEN: 0,
    IN_PROGRESS: 0,
    PARKED: 0,
    NEEDS_DECISION: 0,
    DONE: 0,
  };
  for (const t of tickets) {
    const s = normalizeStatus(t.fields.status, "OPEN");
    counts[s] = (counts[s] || 0) + 1;
  }
  return counts;
}

const STATUS_RANK = {
  NEEDS_DECISION: 0,
  RESEARCH: 1,
  PARKED: 2,
  IN_PROGRESS: 3,
  OPEN: 4,
  DONE: 5,
};

const PRIORITY_RANK = {
  P0: 0,
  P1: 1,
  P2: 2,
  P3: 3,
};

function ticketNum(id) {
  const m = /^T-(\d+)$/i.exec(id);
  return m ? Number.parseInt(m[1], 10) : 999999;
}

export function sortTicketsForTriage(tickets) {
  return [...tickets].sort((a, b) => {
    const sa = STATUS_RANK[normalizeStatus(a.fields.status)] ?? 99;
    const sb = STATUS_RANK[normalizeStatus(b.fields.status)] ?? 99;
    if (sa !== sb) return sa - sb;

    const pa = PRIORITY_RANK[normalizePriority(a.fields.priority)] ?? 99;
    const pb = PRIORITY_RANK[normalizePriority(b.fields.priority)] ?? 99;
    if (pa !== pb) return pa - pb;

    return ticketNum(a.id) - ticketNum(b.id);
  });
}

export function hasConcreteVerify(ticket) {
  const v = (ticket.fields.verify || "").trim();
  if (!v || v === "—" || v === "-" || v.toLowerCase() === "none" || v.toLowerCase() === "tbd") {
    return false;
  }
  return true;
}

export function hasOpenDecisions(ticket) {
  return (
    Array.isArray(ticket?.decisions) &&
    ticket.decisions.some((d) => d.state === "open")
  );
}

export function getTicketGoal(ticket) {
  return (ticket?.fields?.goal || ticket?.fields?.outcome || "").trim();
}
