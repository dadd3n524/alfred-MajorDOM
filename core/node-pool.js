"use strict";
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const FILE_PATH = path.join(__dirname, "..", "data", "node_pool.json");
const TOKEN_PREFIX = "alfred_agt_";
const ONLINE_TTL_MS = 120 * 1000;
const HIGH_LOAD_PCT = 65;

function sha256(val) {
  return crypto.createHash("sha256").update(String(val || ""), "utf8").digest("hex");
}

function safeEqualHex(aHex, bHex) {
  const a = Buffer.from(String(aHex || ""), "utf8");
  const b = Buffer.from(String(bHex || ""), "utf8");
  return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b);
}

function clampNum(v, min, max, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function currentHourWindow(nowMs) {
  return new Date(nowMs).toISOString().slice(0, 13);
}

function parseMinutes(hhmm) {
  const m = String(hhmm || "").match(/^(\d{2}):(\d{2})$/);
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  return hh * 60 + mm;
}

function isInsideSchedule(nowMs, startStr, endStr) {
  const sMin = parseMinutes(startStr);
  const eMin = parseMinutes(endStr);
  if (sMin === null || eMin === null || sMin === eMin) return true;
  const d = new Date(nowMs);
  const cur = d.getHours() * 60 + d.getMinutes();
  return sMin < eMin ? (cur >= sMin && cur < eMin) : (cur >= sMin || cur < eMin);
}

function loadStore() {
  try {
    if (!fs.existsSync(FILE_PATH)) return { tokens: {}, nodes: {} };
    const parsed = JSON.parse(fs.readFileSync(FILE_PATH, "utf8"));
    return {
      tokens: parsed && typeof parsed.tokens === "object" && parsed.tokens ? parsed.tokens : {},
      nodes: parsed && typeof parsed.nodes === "object" && parsed.nodes ? parsed.nodes : {},
    };
  } catch (_) {
    return { tokens: {}, nodes: {} };
  }
}

function saveStore(store) {
  fs.mkdirSync(path.dirname(FILE_PATH), { recursive: true });
  const tmp = FILE_PATH + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2), { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tmp, FILE_PATH);
}

function extractToken(req) {
  const auth = String((req && req.headers && req.headers.authorization) || "").trim();
  if (auth.toLowerCase().startsWith("bearer ")) return auth.slice(7).trim();
  return String((req && req.headers && req.headers["x-alfred-agent-token"]) || "").trim();
}

function issueToken(accountId, label) {
  const id = String(accountId || "").trim();
  if (!id) throw new Error("Identifiant compte manquant.");
  const store = loadStore();
  for (const [h, rec] of Object.entries(store.tokens)) {
    if (rec && rec.accountId === id) delete store.tokens[h];
  }
  const raw = TOKEN_PREFIX + crypto.randomBytes(24).toString("hex");
  const cleanLabel = String(label || "pc-local").trim().replace(/[^\w\- .]/g, "").slice(0, 40) || "pc-local";
  const nowIso = new Date().toISOString();
  store.tokens[sha256(raw)] = {
    accountId: id,
    label: cleanLabel,
    createdAt: nowIso,
    lastUsedAt: null,
  };
  saveStore(store);
  return { token: raw, label: cleanLabel, createdAt: nowIso };
}

function getTokenMeta(accountId) {
  const id = String(accountId || "").trim();
  const store = loadStore();
  for (const rec of Object.values(store.tokens)) {
    if (rec && rec.accountId === id) {
      return { hasToken: true, label: rec.label || "pc-local", createdAt: rec.createdAt || null, lastUsedAt: rec.lastUsedAt || null };
    }
  }
  return { hasToken: false, label: null, createdAt: null, lastUsedAt: null };
}

function revokeToken(accountId) {
  const id = String(accountId || "").trim();
  const store = loadStore();
  let removed = 0;
  for (const [h, rec] of Object.entries(store.tokens)) {
    if (rec && rec.accountId === id) {
      delete store.tokens[h];
      removed++;
    }
  }
  if (removed > 0) saveStore(store);
  return { revoked: removed };
}

function verifyAgentToken(req) {
  const raw = extractToken(req);
  if (!raw || !raw.startsWith(TOKEN_PREFIX) || raw.length < 32) return null;
  const targetHash = sha256(raw);
  const store = loadStore();
  let matched = null;
  for (const [storedHash, rec] of Object.entries(store.tokens)) {
    if (safeEqualHex(storedHash, targetHash) && rec && rec.accountId) {
      matched = { hash: storedHash, accountId: rec.accountId, label: rec.label || "pc-local" };
    }
  }
  return matched;
}

function sanitizeOllamaUrl(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  try {
    const u = new URL(s);
    if (u.protocol !== "http:" && u.protocol !== "https:") return "";
    if (u.username || u.password) return "";
    return u.toString().replace(/\/+$/, "").slice(0, 200);
  } catch (_) {
    return "";
  }
}

function sanitizeMetrics(raw) {
  const m = raw && typeof raw === "object" ? raw : {};
  const models = Array.isArray(m.models)
    ? m.models.map((x) => String(x || "").trim().slice(0, 80)).filter(Boolean).slice(0, 20)
    : [];
  const userIdle = m.userIdle === true ? true : (m.userIdle === false ? false : null);
  const cpuLoadPct = (m.cpuLoadPct === null || m.cpuLoadPct === undefined || m.cpuLoadPct === "")
    ? null
    : Math.round(clampNum(m.cpuLoadPct, 0, 100, 0) * 10) / 10;
  return {
    cpuCores: Math.round(clampNum(m.cpuCores, 0, 256, 0)),
    cpuThreads: Math.round(clampNum(m.cpuThreads, 0, 512, 0)),
    ramGb: Math.round(clampNum(m.ramGb, 0, 1024, 0) * 10) / 10,
    vramGb: Math.round(clampNum(m.vramGb, 0, 512, 0) * 10) / 10,
    cpuLoadPct,
    userIdle,
    models,
  };
}

function evaluateNode(node, prefs, nowMs) {
  const p = prefs || {};
  const m = (node && node.metrics) || {};
  const hourWindow = currentHourWindow(nowMs);
  const prevEff = (node && node.effective) || {};
  const usedSecThisHour = prevEff.hourWindow === hourWindow ? Math.max(0, Number(prevEff.usedSecThisHour) || 0) : 0;
  const sharePercent = clampNum(p.sharePercent ?? 1, 0, 20, 1);
  const hourlyBudgetSec = Math.round(3600 * (sharePercent / 100));

  let reason = "ok";
  if (p.sharingEnabled === false) reason = "sharing_paused";
  else if (hourlyBudgetSec <= 0) reason = "budget_zero";
  else if (p.idleOnly !== false && m.userIdle === false) reason = "owner_active";
  else if (p.pauseOutsideSchedule && !isInsideSchedule(nowMs, p.activeHoursStart, p.activeHoursEnd)) reason = "outside_schedule";
  else if (typeof m.cpuLoadPct === "number" && m.cpuLoadPct > HIGH_LOAD_PCT) reason = "high_local_load";
  else if (usedSecThisHour >= hourlyBudgetSec) reason = "budget_exhausted";

  const eligible = reason === "ok";
  const detectedCores = Number(m.cpuCores) || 2;
  const detectedThreads = Number(m.cpuThreads) || detectedCores;
  const maxCores = Number(p.maxCores) > 0 ? Math.min(Number(p.maxCores), detectedCores) : Math.max(1, Math.floor(detectedCores * 0.25));
  const maxThreads = Number(p.maxThreads) > 0 ? Math.min(Number(p.maxThreads), detectedThreads) : Math.max(1, Math.floor(detectedThreads * 0.25));
  const maxRamGb = Number(p.maxRamGb) > 0 ? Math.min(Number(p.maxRamGb), Number(m.ramGb) || Number(p.maxRamGb)) : 0;
  const maxVramGb = Number(p.maxVramGb) > 0 ? Math.min(Number(p.maxVramGb), Number(m.vramGb) || Number(p.maxVramGb)) : 0;

  const capRam = maxRamGb > 0 ? maxRamGb : Math.min(Number(m.ramGb) || 4, 64);
  const capVram = maxVramGb > 0 ? maxVramGb : (Number(m.vramGb) || 0);
  const capacityScore = maxThreads * 0.5 + capRam * 0.25 + capVram * 2.0;
  const remainingRatio = hourlyBudgetSec > 0 ? Math.max(0, (hourlyBudgetSec - usedSecThisHour) / hourlyBudgetSec) : 0;
  const weight = eligible ? Math.round(capacityScore * sharePercent * remainingRatio * 100) / 100 : 0;

  return {
    eligible,
    reason,
    sharePercent,
    ownerPriority: true,
    maxCores,
    maxThreads,
    maxRamGb,
    maxVramGb,
    hourlyBudgetSec,
    usedSecThisHour: Math.round(usedSecThisHour * 10) / 10,
    hourWindow,
    weight,
  };
}

function recordHeartbeat({ tokenHash, accountId, label, payload, prefs }) {
  const nowMs = Date.now();
  const store = loadStore();
  const existing = store.nodes[accountId] || {};
  const body = payload && typeof payload === "object" ? payload : {};
  const node = {
    accountId,
    label: String(label || existing.label || "pc-local").slice(0, 40),
    hostname: String(body.hostname || existing.hostname || "").replace(/[^\w.\-]/g, "").slice(0, 64),
    ollamaUrl: sanitizeOllamaUrl(body.ollamaUrl ?? existing.ollamaUrl),
    lastSeenAt: nowMs,
    metrics: sanitizeMetrics(body.metrics),
    effective: existing.effective || {},
  };
  node.effective = evaluateNode(node, prefs, nowMs);
  store.nodes[accountId] = node;
  if (tokenHash && store.tokens[tokenHash]) {
    store.tokens[tokenHash].lastUsedAt = new Date(nowMs).toISOString();
  }
  saveStore(store);
  return { effective: node.effective, serverTime: new Date(nowMs).toISOString() };
}

function recordUsage(accountId, durationSec, prefs) {
  const dur = clampNum(durationSec, 0, 3600, 0);
  if (dur <= 0) return null;
  const nowMs = Date.now();
  const store = loadStore();
  const node = store.nodes[accountId];
  if (!node) return null;
  const hw = currentHourWindow(nowMs);
  const prevUsed = node.effective && node.effective.hourWindow === hw ? (Number(node.effective.usedSecThisHour) || 0) : 0;
  node.effective = { ...(node.effective || {}), hourWindow: hw, usedSecThisHour: prevUsed + dur };
  node.effective = evaluateNode(node, prefs, nowMs);
  saveStore(store);
  return node.effective;
}

function pickNode({ model, excludeAccountId, getPrefs }) {
  const nowMs = Date.now();
  const store = loadStore();
  const candidates = [];
  for (const node of Object.values(store.nodes)) {
    if (!node || !node.accountId) continue;
    if (excludeAccountId && node.accountId === excludeAccountId) continue;
    if (!node.lastSeenAt || nowMs - node.lastSeenAt > ONLINE_TTL_MS) continue;
    const prefs = typeof getPrefs === "function" ? getPrefs(node.accountId) : {};
    const eff = evaluateNode(node, prefs, nowMs);
    if (!eff.eligible || eff.weight <= 0) continue;
    if (model && Array.isArray(node.metrics?.models) && node.metrics.models.length > 0) {
      if (!node.metrics.models.includes(model)) continue;
    }
    candidates.push({ node, effective: eff });
  }
  if (!candidates.length) return null;
  const total = candidates.reduce((acc, c) => acc + c.effective.weight, 0);
  let r = Math.random() * total;
  for (const c of candidates) {
    r -= c.effective.weight;
    if (r <= 0) return c;
  }
  return candidates[candidates.length - 1];
}

function formatNodePublic(node, prefs, nowMs) {
  const online = Boolean(node.lastSeenAt && nowMs - node.lastSeenAt <= ONLINE_TTL_MS);
  const eff = evaluateNode(node, prefs, nowMs);
  return {
    label: node.label || "pc-local",
    hostname: node.hostname || "",
    online,
    lastSeenAt: node.lastSeenAt ? new Date(node.lastSeenAt).toISOString() : null,
    modelsCount: Array.isArray(node.metrics?.models) ? node.metrics.models.length : 0,
    metrics: {
      cpuCores: node.metrics?.cpuCores || 0,
      cpuThreads: node.metrics?.cpuThreads || 0,
      ramGb: node.metrics?.ramGb || 0,
      vramGb: node.metrics?.vramGb || 0,
      cpuLoadPct: node.metrics?.cpuLoadPct ?? null,
      userIdle: node.metrics?.userIdle ?? null,
    },
    effective: eff,
  };
}

function getStatus({ requesterId, isAdmin, getPrefs }) {
  const nowMs = Date.now();
  const store = loadStore();
  let onlineNodes = 0;
  let eligibleNodes = 0;
  let totalWeight = 0;
  let myNode = null;
  const nodes = [];

  for (const node of Object.values(store.nodes)) {
    if (!node || !node.accountId) continue;
    const prefs = typeof getPrefs === "function" ? getPrefs(node.accountId) : {};
    const pub = formatNodePublic(node, prefs, nowMs);
    if (pub.online) {
      onlineNodes++;
      if (pub.effective.eligible) {
        eligibleNodes++;
        totalWeight += pub.effective.weight;
      }
    }
    if (requesterId && node.accountId === requesterId) myNode = pub;
    if (isAdmin) nodes.push(pub);
  }

  return {
    onlineNodes,
    eligibleNodes,
    totalWeight: Math.round(totalWeight * 100) / 100,
    myNode,
    ...(isAdmin ? { nodes } : {}),
  };
}

function getNode(accountId) {
  const id = String(accountId || "").trim();
  if (!id) return null;
  const store = loadStore();
  return store.nodes[id] || null;
}

module.exports = {
  getNode,
  ONLINE_TTL_MS,
  issueToken,
  getTokenMeta,
  revokeToken,
  verifyAgentToken,
  evaluateNode,
  recordHeartbeat,
  recordUsage,
  pickNode,
  getStatus,
};
