"use strict";
const crypto = require("crypto");

const MAX_PENDING = 20;
const MAX_WAITERS = 50;
const MAX_OUTPUT_CHARS = 32000;
const DEFAULT_CLAIM_TIMEOUT_MS = 4000;
const DEFAULT_RUN_TIMEOUT_MS = 60000;

const jobs = new Map();
const waiters = new Set();

function clampInt(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function sanitizeMessages(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const m of raw.slice(-16)) {
    if (!m || typeof m !== "object") continue;
    const role = m.role === "assistant" || m.role === "system" ? m.role : "user";
    const content = String(m.content || "").slice(0, 8000);
    if (content) out.push({ role, content });
  }
  return out;
}

function cleanupExpired() {
  const now = Date.now();
  for (const [id, job] of jobs.entries()) {
    if (job.status === "queued" && now >= job.claimDeadline) {
      finishJob(id, { ok: false, reason: "no_worker" });
    } else if (job.status === "leased" && now >= job.runDeadline) {
      finishJob(id, { ok: false, reason: "worker_timeout" });
    }
  }
}

function finishJob(id, result) {
  const job = jobs.get(id);
  if (!job) return null;
  if (job.timer) clearTimeout(job.timer);
  job.timer = null;
  jobs.delete(id);
  try {
    job.resolve(result);
  } catch (_) {}
  return job;
}

function notifyWaiters() {
  if (!waiters.size || !jobs.size) return;
  for (const w of Array.from(waiters)) {
    if (!jobs.size) break;
    w.tryClaim();
  }
}

function enqueue(spec) {
  cleanupExpired();
  if (jobs.size >= MAX_PENDING) {
    return Promise.resolve({ ok: false, reason: "queue_full" });
  }
  const s = spec && typeof spec === "object" ? spec : {};
  const messages = sanitizeMessages(s.messages);
  if (!messages.length) {
    return Promise.resolve({ ok: false, reason: "empty_messages" });
  }

  const id = typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : crypto.randomBytes(16).toString("hex");
  const now = Date.now();
  const claimTimeoutMs = clampInt(s.claimTimeoutMs, 50, 30000, DEFAULT_CLAIM_TIMEOUT_MS);
  const runTimeoutMs = clampInt(s.runTimeoutMs, 500, 180000, DEFAULT_RUN_TIMEOUT_MS);

  return new Promise((resolve) => {
    const job = {
      id,
      model: String(s.model || "").trim().slice(0, 80),
      system: String(s.system || "").slice(0, 4000),
      messages,
      maxTokens: clampInt(s.maxTokens, 32, 2048, 512),
      excludeAccountId: s.excludeAccountId ? String(s.excludeAccountId) : null,
      status: "queued",
      assignedTo: null,
      assignedLabel: null,
      maxThreads: 1,
      createdAt: now,
      leasedAt: 0,
      claimDeadline: now + claimTimeoutMs,
      runDeadline: now + claimTimeoutMs + runTimeoutMs,
      runTimeoutMs,
      timer: null,
      resolve,
    };
    job.timer = setTimeout(() => {
      finishJob(id, { ok: false, reason: "no_worker" });
    }, claimTimeoutMs);
    jobs.set(id, job);
    notifyWaiters();
  });
}

function claimNext({ accountId, label, models, maxThreads }) {
  cleanupExpired();
  const idStr = String(accountId || "").trim();
  if (!idStr) return null;
  const availableModels = Array.isArray(models)
    ? models.map((m) => String(m || "").trim()).filter(Boolean)
    : [];

  for (const job of jobs.values()) {
    if (job.status !== "queued") continue;
    if (job.excludeAccountId && job.excludeAccountId === idStr) continue;
    if (job.model && availableModels.length > 0 && !availableModels.includes(job.model)) continue;

    if (job.timer) clearTimeout(job.timer);
    const now = Date.now();
    job.status = "leased";
    job.assignedTo = idStr;
    job.assignedLabel = String(label || "pc-local").slice(0, 40);
    job.maxThreads = clampInt(maxThreads, 1, 128, 1);
    job.leasedAt = now;
    job.runDeadline = now + job.runTimeoutMs;
    job.timer = setTimeout(() => {
      finishJob(job.id, { ok: false, reason: "worker_timeout" });
    }, job.runTimeoutMs);

    return {
      id: job.id,
      model: job.model,
      system: job.system,
      messages: job.messages,
      maxTokens: job.maxTokens,
      maxThreads: job.maxThreads,
      timeoutMs: job.runTimeoutMs,
    };
  }
  return null;
}

function waitForJob({ accountId, label, models, maxThreads, waitMs } = {}) {
  const immediate = claimNext({ accountId, label, models, maxThreads });
  if (immediate) {
    return { promise: Promise.resolve(immediate), cancel: () => {} };
  }
  const ms = clampInt(waitMs, 0, 25000, 0);
  if (ms <= 0 || waiters.size >= MAX_WAITERS) {
    return { promise: Promise.resolve(null), cancel: () => {} };
  }

  let settled = false;
  let timer = null;
  let waiter = null;
  let resolveFn = null;

  const done = (job) => {
    if (settled) return;
    settled = true;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (waiter) {
      waiters.delete(waiter);
      waiter = null;
    }
    resolveFn(job || null);
  };

  const promise = new Promise((resolve) => {
    resolveFn = resolve;
    waiter = {
      tryClaim: () => {
        if (settled) return false;
        const job = claimNext({ accountId, label, models, maxThreads });
        if (job) {
          done(job);
          return true;
        }
        return false;
      },
    };
    waiters.add(waiter);
    timer = setTimeout(() => done(null), ms);
  });

  return { promise, cancel: () => done(null) };
}

function completeJob({ jobId, accountId, ok, content, model, error }) {
  cleanupExpired();
  const id = String(jobId || "").trim();
  const who = String(accountId || "").trim();
  const job = jobs.get(id);
  if (!job || job.status !== "leased") {
    return { ok: false, status: 404, error: "Job introuvable ou expiré." };
  }
  if (job.assignedTo !== who) {
    return { ok: false, status: 403, error: "Job assigné à un autre nœud." };
  }

  const durationSec = Math.min(300, Math.max(0.1, Math.round(((Date.now() - job.leasedAt) / 1000) * 10) / 10));
  if (ok) {
    const cleanText = String(content || "").slice(0, MAX_OUTPUT_CHARS);
    finishJob(id, {
      ok: true,
      content: cleanText,
      model: String(model || job.model || "").slice(0, 80),
      nodeLabel: job.assignedLabel,
      durationSec,
    });
  } else {
    finishJob(id, {
      ok: false,
      reason: "worker_error",
      error: String(error || "Erreur worker").slice(0, 200),
      durationSec,
    });
  }
  return { ok: true, durationSec };
}

function stats() {
  cleanupExpired();
  let queued = 0;
  let leased = 0;
  for (const job of jobs.values()) {
    if (job.status === "queued") queued++;
    else if (job.status === "leased") leased++;
  }
  return { queued, leased, total: queued + leased, waiters: waiters.size };
}

module.exports = { enqueue, claimNext, waitForJob, completeJob, stats };
