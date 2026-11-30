const fs = require("fs");
const path = require("path");
const { sanitizeInsightForCommonCore } = require("./common-core-sanitizer");

const DEFAULT_QUOTA = Object.freeze({
  targetSharePercent: 1.0,
  windowMinutes: 60,
  maxTicksPerWindow: 6,
  maxComputeSecondsPerWindow: 36,
  maxSpawnedQuestionsPerTick: 2,
  cooldownSecondsAfterBurst: 300
});

const DEFAULT_GUARDRAILS = Object.freeze({
  maxLoadRatio: 0.80,
  maxVramRatio: 0.80,
  computeSoftLimitRatio: 0.85
});

class CommonPotPolicy {
  constructor(dataDir, options = {}) {
    this.dataDir = dataDir || path.join(process.env.HOME, "blog", "data", "curiosity-pot");
    this.quota = { ...DEFAULT_QUOTA, ...(options.quota || {}) };
    this.guardrails = { ...DEFAULT_GUARDRAILS, ...(options.guardrails || {}) };
  }

  getFilePath(scopeId) {
    const safeId = String(scopeId || "common-core").replace(/[^a-zA-Z0-9_-]/g, "_");
    return path.join(this.dataDir, `${safeId}.pot.json`);
  }

  defaultRecord(scopeId, nowIso = new Date().toISOString()) {
    const safeId = String(scopeId || "common-core").replace(/[^a-zA-Z0-9_-]/g, "_");
    return {
      scopeId: safeId,
      consent: {
        enabled: false,
        allowCommonPotContribution: false,
        allowLocalPcCompute: false,
        allowGpu: false,
        updatedAt: nowIso,
        reason: "Opt-in requis avant tout cycle partagé ou calcul local"
      },
      quota: { ...this.quota },
      guardrails: { ...this.guardrails },
      usage: {
        windowStartedAt: nowIso,
        ticksInWindow: 0,
        computeSecondsInWindow: 0,
        lastTickAt: null,
        pausedUntil: null
      }
    };
  }

  load(scopeId, nowIso = new Date().toISOString()) {
    const file = this.getFilePath(scopeId);
    if (!fs.existsSync(file)) {
      return this.defaultRecord(scopeId, nowIso);
    }
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    const base = this.defaultRecord(scopeId, nowIso);
    return {
      scopeId: base.scopeId,
      consent: { ...base.consent, ...(raw.consent || {}) },
      quota: { ...base.quota, ...(raw.quota || {}) },
      guardrails: { ...base.guardrails, ...(raw.guardrails || {}) },
      usage: { ...base.usage, ...(raw.usage || {}) }
    };
  }

  save(record) {
    if (!fs.existsSync(this.dataDir)) {
      fs.mkdirSync(this.dataDir, { recursive: true });
    }
    const file = this.getFilePath(record.scopeId);
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(record, null, 2), "utf8");
    fs.renameSync(tmp, file);
    return record;
  }

  refreshWindow(record, nowIso = new Date().toISOString()) {
    const nowMs = Date.parse(nowIso);
    const startMs = Date.parse(record.usage.windowStartedAt || nowIso);
    const windowMs = (record.quota.windowMinutes || 60) * 60000;

    if (Number.isNaN(startMs) || nowMs - startMs >= windowMs) {
      record.usage.windowStartedAt = nowIso;
      record.usage.ticksInWindow = 0;
      record.usage.computeSecondsInWindow = 0;
    }
    return record;
  }

  setConsent(scopeId, patch = {}, nowIso = new Date().toISOString()) {
    const record = this.load(scopeId, nowIso);
    record.consent = {
      ...record.consent,
      enabled: typeof patch.enabled === "boolean" ? patch.enabled : record.consent.enabled,
      allowCommonPotContribution:
        typeof patch.allowCommonPotContribution === "boolean"
          ? patch.allowCommonPotContribution
          : record.consent.allowCommonPotContribution,
      allowLocalPcCompute:
        typeof patch.allowLocalPcCompute === "boolean"
          ? patch.allowLocalPcCompute
          : record.consent.allowLocalPcCompute,
      allowGpu: typeof patch.allowGpu === "boolean" ? patch.allowGpu : record.consent.allowGpu,
      reason: typeof patch.reason === "string" && patch.reason.trim()
        ? patch.reason.trim().slice(0, 180)
        : record.consent.reason,
      updatedAt: nowIso
    };
    return this.save(record);
  }

  evaluateHardwareCircuit(record, opts = {}) {
    const telemetry = opts.telemetry || {};
    const needsLocal = Boolean(opts.needsLocalCompute);
    const needsGpu = Boolean(opts.needsGpu);
    if (!needsLocal && !needsGpu) return null;

    const maxLoad = Number.isFinite(Number(record.guardrails.maxLoadRatio))
      ? Number(record.guardrails.maxLoadRatio)
      : DEFAULT_GUARDRAILS.maxLoadRatio;
    const maxVram = Number.isFinite(Number(record.guardrails.maxVramRatio))
      ? Number(record.guardrails.maxVramRatio)
      : DEFAULT_GUARDRAILS.maxVramRatio;
    const softRatio = Number.isFinite(Number(record.guardrails.computeSoftLimitRatio))
      ? Number(record.guardrails.computeSoftLimitRatio)
      : DEFAULT_GUARDRAILS.computeSoftLimitRatio;

    if (typeof telemetry.loadRatio === "number" && telemetry.loadRatio >= maxLoad) {
      return {
        code: needsGpu ? "GPU_LOAD_THRESHOLD" : "PC_LOAD_THRESHOLD",
        message: `Charge système (${Math.round(telemetry.loadRatio * 100)} %) au seuil max (${Math.round(maxLoad * 100)} %) : calcul ${needsGpu ? "GPU" : "PC"} bloqué.`
      };
    }

    if (needsGpu && typeof telemetry.vramRatio === "number" && telemetry.vramRatio >= maxVram) {
      return {
        code: "GPU_VRAM_THRESHOLD",
        message: `Occupation VRAM (${Math.round(telemetry.vramRatio * 100)} %) au seuil max (${Math.round(maxVram * 100)} %) : usage GPU bloqué.`
      };
    }

    const tickRatio = record.quota.maxTicksPerWindow > 0
      ? record.usage.ticksInWindow / record.quota.maxTicksPerWindow
      : 0;
    const secRatio = record.quota.maxComputeSecondsPerWindow > 0
      ? record.usage.computeSecondsInWindow / record.quota.maxComputeSecondsPerWindow
      : 0;

    if (tickRatio >= softRatio || secRatio >= softRatio) {
      return {
        code: needsGpu ? "GPU_BUDGET_THRESHOLD" : "PC_BUDGET_THRESHOLD",
        message: `Seuil de budget (${Math.round(softRatio * 100)} %) atteint avant épuisement : exécution ${needsGpu ? "GPU" : "PC"} coupée.`
      };
    }

    return null;
  }

  canRunTick(scopeId, opts = {}, nowIso = new Date().toISOString()) {
    const record = this.refreshWindow(this.load(scopeId, nowIso), nowIso);
    const nowMs = Date.parse(nowIso);

    if (!record.consent.enabled) {
      return { allowed: false, code: "CONSENT_REQUIRED", message: "Consentement non activé pour cet espace.", record };
    }

    if (opts.requireCommonPot && !record.consent.allowCommonPotContribution) {
      return { allowed: false, code: "COMMON_POT_DENIED", message: "Contribution au pot commun non autorisée.", record };
    }

    if (opts.needsLocalCompute && !record.consent.allowLocalPcCompute) {
      return { allowed: false, code: "PC_COMPUTE_DENIED", message: "Calcul sur le PC local bloqué par garde-fou.", record };
    }

    if (opts.needsGpu && !record.consent.allowGpu) {
      return { allowed: false, code: "GPU_DENIED", message: "Usage GPU bloqué par garde-fou.", record };
    }

    const hwTrip = this.evaluateHardwareCircuit(record, opts);
    if (hwTrip) {
      return { allowed: false, code: hwTrip.code, message: hwTrip.message, record };
    }

    if (record.usage.pausedUntil && Date.parse(record.usage.pausedUntil) > nowMs) {
      return {
        allowed: false,
        code: "COOLDOWN_ACTIVE",
        message: `Fenêtre en pause jusqu'à ${record.usage.pausedUntil}.`,
        record
      };
    }

    if (record.usage.ticksInWindow >= record.quota.maxTicksPerWindow) {
      return {
        allowed: false,
        code: "TICK_QUOTA_REACHED",
        message: `Quota de ${record.quota.maxTicksPerWindow} ticks atteint pour la fenêtre de ${record.quota.windowMinutes} min.`,
        record
      };
    }

    if (record.usage.computeSecondsInWindow >= record.quota.maxComputeSecondsPerWindow) {
      return {
        allowed: false,
        code: "COMPUTE_QUOTA_REACHED",
        message: `Budget de ${record.quota.maxComputeSecondsPerWindow}s atteint pour la fenêtre en cours.`,
        record
      };
    }

    return { allowed: true, code: "OK", record };
  }

  recordTickUsage(scopeId, elapsedSeconds = 0.05, nowIso = new Date().toISOString()) {
    const record = this.refreshWindow(this.load(scopeId, nowIso), nowIso);
    const sec = Math.max(0, Number(elapsedSeconds) || 0);
    record.usage.ticksInWindow += 1;
    record.usage.computeSecondsInWindow = Number(
      (record.usage.computeSecondsInWindow + sec).toFixed(3)
    );
    record.usage.lastTickAt = nowIso;

    if (
      record.usage.ticksInWindow >= record.quota.maxTicksPerWindow &&
      record.quota.cooldownSecondsAfterBurst > 0
    ) {
      const pauseMs = Date.parse(nowIso) + record.quota.cooldownSecondsAfterBurst * 1000;
      record.usage.pausedUntil = new Date(pauseMs).toISOString();
    }

    return this.save(record);
  }
  getContributionsFilePath() {
    return path.join(this.dataDir, "common-core.contributions.json");
  }

  loadContributions() {
    const file = this.getContributionsFilePath();
    if (!fs.existsSync(file)) return [];
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return Array.isArray(parsed) ? parsed : [];
  }

  saveContributions(items) {
    if (!fs.existsSync(this.dataDir)) {
      fs.mkdirSync(this.dataDir, { recursive: true });
    }
    const file = this.getContributionsFilePath();
    const tmp = file + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(items, null, 2), "utf8");
    fs.renameSync(tmp, file);
    return items;
  }

  publishToCommonCore(sourceScopeId, payload = {}, options = {}) {
    const nowIso = options.nowIso || new Date().toISOString();
    const gate = this.canRunTick(sourceScopeId, {
      requireCommonPot: true,
      needsLocalCompute: false,
      needsGpu: false
    }, nowIso);

    if (!gate.allowed) {
      return { ok: false, code: gate.code, error: gate.message };
    }

    const sanitized = sanitizeInsightForCommonCore(
      { ...payload, workspaceId: sourceScopeId },
      { nowIso, salt: options.salt, maxLen: options.maxLen || 240 }
    );

    if (!sanitized.ok) {
      return { ok: false, code: sanitized.reason, error: "Contenu rejeté par le filtre d'anonymisation." };
    }

    const list = this.loadContributions();
    const sig = `${sanitized.entry.kind}|${sanitized.entry.topic}|${sanitized.entry.summary}`.toLowerCase();
    const exists = list.some(
      item => `${item.kind}|${item.topic}|${item.summary}`.toLowerCase() === sig
    );

    if (exists) {
      return { ok: true, deduplicated: true, entry: sanitized.entry, totalContributions: list.length };
    }

    list.push(sanitized.entry);
    const maxItems = typeof options.maxItems === "number" ? options.maxItems : 500;
    if (list.length > maxItems) {
      list.splice(0, list.length - maxItems);
    }
    this.saveContributions(list);

    return { ok: true, deduplicated: false, entry: sanitized.entry, totalContributions: list.length };
  }
}

module.exports = { CommonPotPolicy, DEFAULT_QUOTA, DEFAULT_GUARDRAILS };
