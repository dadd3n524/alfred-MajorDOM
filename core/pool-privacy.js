"use strict";

const DEFAULT_SYSTEM_PROMPT =
  "Tu es un assistant IA généraliste concis et utile. Réponds en français sauf demande contraire.";

const SECRET_RE = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/i,
  /\bsk-[A-Za-z0-9_-]{16,}\b/,
  /\bAIza[0-9A-Za-z_-]{20,}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
  /\balfred_agt_[0-9a-f]{16,}\b/i,
  /\bBearer\s+[A-Za-z0-9._-]{16,}\b/i,
  /(?:^|[\s"'`])\.env\b/i,
  /\b(?:LOCAL_ADMIN_KEY|SANDBOX_TOKEN|GOOGLE_CLIENT_SECRET|EMAIL_PASS|sessions\.json|local_auth\.json|pairings\.json)\b/i,
  /\b(?:mot\s+de\s+passe|password|passwd|cl[eé]\s*api|api[_ -]?key|secret|iban|cvv|carte\s+de\s+cr[eé]dit|identifiant|confidentiel)\b/i,
];

const PII_RE = [
  /[^\s@]+@[^\s@]+\.[^\s@]{2,}/,
  /(?:\+\d{1,3}[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]\d{3}[\s.-]\d{4}\b/,
  /\+\d{9,15}\b/,
  /\b(?:127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)\d{1,3}\.\d{1,3}\b/,
  /(?:~\/|\/home\/|\/Users\/|\/data\/data\/com\.termux)/,
];

const REASON_FR = {
  ok: "éligible au pool",
  not_opted_in: "mode local par défaut",
  empty_prompt: "prompt vide",
  unsupported_sheet: "assistant spécialisé (local uniquement)",
  has_files: "pièce jointe présente",
  has_conversation_history: "historique de conversation présent",
  sandbox_local_only: "déploiement Sandbox réservé au local",
  sensitive_content: "contenu potentiellement sensible détecté",
  pii_detected: "donnée personnelle ou réseau local détectée",
  no_worker: "aucun nœud pool disponible",
  worker_timeout: "délai dépassé sur le nœud pool",
  worker_error: "erreur sur le nœud pool",
  queue_full: "file du pool saturée",
};

function parseBool(val) {
  if (val === true || val === 1) return true;
  if (typeof val === "string") {
    return ["true", "1", "yes", "on", "oui"].includes(val.trim().toLowerCase());
  }
  return false;
}

function stripPoolPrefix(rawPrompt) {
  const txt = String(rawPrompt || "");
  const m = txt.match(/^\/pool(?:\s+([\s\S]*))?$/i);
  if (!m) return { matched: false, prompt: txt };
  return { matched: true, prompt: String(m[1] || "").trim() };
}

function detectSensitiveReason(text) {
  const s = String(text || "");
  for (const rx of SECRET_RE) {
    if (rx.test(s)) return "sensitive_content";
  }
  for (const rx of PII_RE) {
    if (rx.test(s)) return "pii_detected";
  }
  return null;
}

function evaluateDelegation({
  prompt,
  allowPool,
  selectedSheet,
  filesCount,
  hasHistory,
  sandboxEnabled,
  isAdmin,
  allowSelf,
} = {}) {
  const prefix = stripPoolPrefix(prompt);
  const optedIn = prefix.matched || parseBool(allowPool);
  const cleanPrompt = prefix.prompt.trim();

  if (!optedIn) {
    return { allowed: false, optedIn: false, reason: "not_opted_in", cleanPrompt: String(prompt || "").trim() };
  }
  if (!cleanPrompt) {
    return { allowed: false, optedIn: true, reason: "empty_prompt", cleanPrompt: "" };
  }
  const sheet = String(selectedSheet || "").trim();
  if (sheet && sheet !== "alfred - MajorDOM") {
    return { allowed: false, optedIn: true, reason: "unsupported_sheet", cleanPrompt };
  }
  if (Number(filesCount) > 0) {
    return { allowed: false, optedIn: true, reason: "has_files", cleanPrompt };
  }
  if (Boolean(hasHistory)) {
    return { allowed: false, optedIn: true, reason: "has_conversation_history", cleanPrompt };
  }
  if (Boolean(sandboxEnabled)) {
    return { allowed: false, optedIn: true, reason: "sandbox_local_only", cleanPrompt };
  }
  const sens = detectSensitiveReason(cleanPrompt);
  if (sens) {
    return { allowed: false, optedIn: true, reason: sens, cleanPrompt };
  }
  return {
    allowed: true,
    optedIn: true,
    reason: "ok",
    cleanPrompt,
    allowSelf: Boolean(isAdmin) && allowSelf !== false,
  };
}

function buildSafePoolJob({
  cleanPrompt,
  model,
  maxTokens,
  excludeAccountId,
  claimTimeoutMs,
  runTimeoutMs,
} = {}) {
  return {
    model: String(model || "").trim().slice(0, 80),
    system: DEFAULT_SYSTEM_PROMPT,
    messages: [{ role: "user", content: String(cleanPrompt || "").slice(0, 8000) }],
    maxTokens: Number.isFinite(Number(maxTokens)) ? Math.min(1024, Math.max(64, Number(maxTokens))) : 512,
    excludeAccountId: excludeAccountId ? String(excludeAccountId) : null,
    claimTimeoutMs: Number.isFinite(Number(claimTimeoutMs)) ? Number(claimTimeoutMs) : 12000,
    runTimeoutMs: Number.isFinite(Number(runTimeoutMs)) ? Number(runTimeoutMs) : 60000,
  };
}

function reasonToFr(code) {
  return REASON_FR[code] || String(code || "repli local");
}

module.exports = {
  parseBool,
  stripPoolPrefix,
  detectSensitiveReason,
  evaluateDelegation,
  buildSafePoolJob,
  reasonToFr,
};
