const crypto = require("crypto");

const SENSITIVE_PATTERNS = [
  /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi,
  /(?:\/data\/|\/home\/|\/Users\/|[A-Za-z]:\\|~\s*\/)[^\s"'`)]*/g,
  /(?:bearer\s+|api[_-]?key\s*[:=]\s*|token\s*[:=]\s*|secret\s*[:=]\s*|password\s*[:=]\s*)\S+/gi,
  /\b(?:\+?\d{1,3}[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}\b/g
];

function anonymizeWorkspaceId(workspaceId, salt = "alfred-common-core") {
  const raw = String(workspaceId || "anonymous");
  const digest = crypto.createHash("sha256").update(`${salt}:${raw}`).digest("hex");
  return `peer-${digest.slice(0, 10)}`;
}

function scrubText(input, maxLen = 240) {
  let text = String(input || "").replace(/\s+/g, " ").trim();
  if (!text) return "";

  for (const pattern of SENSITIVE_PATTERNS) {
    text = text.replace(pattern, "[REDACTED]");
  }

  // Supprime les guillemets entourant des libellés bruts potentiellement personnels
  text = text.replace(/"([^"]{1,80})"/g, "$1");

  if (text.length > maxLen) {
    text = `${text.slice(0, maxLen - 1).trim()}…`;
  }
  return text;
}

function isSafeForCommonCore(text) {
  const clean = String(text || "").trim();
  if (!clean || clean.length < 8) return false;
  if (clean.includes("[REDACTED]")) return false;
  return true;
}

function sanitizeInsightForCommonCore(payload = {}, options = {}) {
  const nowIso = options.nowIso || new Date().toISOString();
  const sourcePeer = anonymizeWorkspaceId(payload.workspaceId, options.salt);

  const kind = ["topic_insight", "question_synthesis", "cross_link"].includes(payload.kind)
    ? payload.kind
    : "question_synthesis";

  const cleanSummary = scrubText(payload.summary || "", options.maxLen || 240);
  if (!isSafeForCommonCore(cleanSummary)) {
    return { ok: false, reason: "UNSAFE_OR_EMPTY_CONTENT" };
  }

  const cleanTopic = scrubText(payload.topicLabel || payload.topicId || "sujet-general", 80);
  const salience = Number.isFinite(Number(payload.salience))
    ? Number(Math.max(0.05, Math.min(1.0, Number(payload.salience))).toFixed(4))
    : 0.5;

  return {
    ok: true,
    entry: {
      kind,
      sourcePeer,
      topic: cleanTopic,
      summary: cleanSummary,
      salience,
      sharedAt: nowIso
    }
  };
}

module.exports = {
  anonymizeWorkspaceId,
  scrubText,
  isSafeForCommonCore,
  sanitizeInsightForCommonCore
};
