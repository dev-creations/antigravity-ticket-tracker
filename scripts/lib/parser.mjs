import fs from "node:fs";

export const VALID_STATUSES = [
  "OPEN",
  "IN_PROGRESS",
  "PARKED",
  "NEEDS_DECISION",
  "DONE",
];

export const VALID_PRIORITIES = ["P0", "P1", "P2", "P3"];

const STANDARD_FIELD_ORDER = [
  "status",
  "priority",
  "source",
  "outcome",
  "constraints",
  "forbid_paths",
  "verify",
  "budget",
  "ref",
  "proof",
  "notes",
];

export const DEFAULT_HEADER = [
  "# Tickets",
  "",
  "> Managed by Antigravity `ticket-tracker`. Keep tickets small, verifiable, and bounded.",
  "> Status values: `OPEN` | `IN_PROGRESS` | `PARKED` | `NEEDS_DECISION` | `DONE`",
  "",
].join("\n");

const HEADING_RE = /^##\s+(T-\d+)\s*(?:·|-|:|—|\|)\s*(.+?)\s*$/;
const FIELD_RE = /^-\s+(?:\*\*([A-Za-z0-9_-]+):\*\*|([A-Za-z0-9_-]+):)\s*(.*)$/;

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

export function parseTicketsMarkdown(content) {
  if (!content || !content.trim()) {
    return { preamble: DEFAULT_HEADER, tickets: [] };
  }

  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const preambleLines = [];
  const tickets = [];
  let current = null;

  for (const line of lines) {
    const headingMatch = line.match(HEADING_RE);
    if (headingMatch) {
      if (current) tickets.push(current);
      current = {
        id: headingMatch[1].toUpperCase(),
        title: headingMatch[2].trim(),
        fields: {},
        extraLines: [],
      };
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
      current.fields[key] = val;
    } else if (line.trim() !== "") {
      current.extraLines.push(line);
    }
  }

  if (current) tickets.push(current);

  // Normalize core fields on each parsed ticket.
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

  const emitted = new Set();
  for (const key of STANDARD_FIELD_ORDER) {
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
  PARKED: 1,
  IN_PROGRESS: 2,
  OPEN: 3,
  DONE: 4,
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
