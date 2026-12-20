const fs = require("fs");
const path = require("path");
const { EventEmitter } = require("events");

const WEEKDAYS_FR = {
  dimanche: 0,
  lundi: 1,
  mardi: 2,
  mercredi: 3,
  jeudi: 4,
  vendredi: 5,
  samedi: 6,
};

const ACTIVE_STATUSES = new Set(["awaiting_info", "pending"]);

function cleanStringList(val, max = 6) {
  if (!Array.isArray(val)) return [];
  const seen = new Set();
  const out = [];
  for (const item of val) {
    const s = String(item || "").trim();
    if (!s) continue;
    const key = s.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(s.slice(0, 140));
    if (out.length >= max) break;
  }
  return out;
}

class InterestEngine extends EventEmitter {
  constructor(options = {}) {
    super();
    this.dataFile =
      options.dataFile || path.join(__dirname, "data", "interest.json");
    this.tickIntervalMs = options.tickIntervalMs || 60000;
    this.maxItems = options.maxItems || 200;
    this._timer = null;
    this._ensureStore();
  }

  _ensureStore() {
    const dir = path.dirname(this.dataFile);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    if (!fs.existsSync(this.dataFile)) {
      fs.writeFileSync(
        this.dataFile,
        JSON.stringify({ items: [] }, null, 2),
        "utf8"
      );
    }
  }

  _readStore() {
    this._ensureStore();
    try {
      const raw = fs.readFileSync(this.dataFile, "utf8");
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed.items) ? parsed : { items: [] };
    } catch {
      return { items: [] };
    }
  }

  _writeStore(store) {
    this._ensureStore();
    const items = Array.isArray(store.items) ? store.items : [];
    let trimmedItems = items;
    if (items.length > this.maxItems) {
      const active = items.filter((i) => ACTIVE_STATUSES.has(i.status));
      const closed = items.filter((i) => !ACTIVE_STATUSES.has(i.status));
      const closedKeep = Math.max(0, this.maxItems - active.length);
      trimmedItems = [...active, ...closed.slice(-closedKeep)];
    }
    const tmpFile = `${this.dataFile}.tmp.${process.pid}`;
    fs.writeFileSync(
      tmpFile,
      JSON.stringify({ items: trimmedItems }, null, 2),
      "utf8"
    );
    fs.renameSync(tmpFile, this.dataFile);
  }

  _normalize(text) {
    return String(text || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "");
  }

  _extractTimeOfDay(msg, fallback = { h: 9, m: 0, explicit: false }) {
    const hmH = msg.match(/(?:^|[\s,:(])([01]?\d|2[0-3])\s*h\s*([0-5]\d)?\b/);
    if (hmH) {
      return {
        h: Number(hmH[1]),
        m: hmH[2] ? Number(hmH[2]) : 0,
        explicit: true,
      };
    }
    const hmColon = msg.match(/(?:^|[\s,(])([01]?\d|2[0-3]):([0-5]\d)(?!\d|:)/);
    if (hmColon) {
      return {
        h: Number(hmColon[1]),
        m: Number(hmColon[2]),
        explicit: true,
      };
    }
    if (/\bmidi\b/.test(msg)) return { h: 12, m: 0, explicit: true };
    if (/\b(?:apres[- ]midi|pm)\b/.test(msg)) {
      return { h: 14, m: 0, explicit: true };
    }
    if (/\b(?:soir|soiree)\b/.test(msg)) return { h: 18, m: 30, explicit: true };
    if (/\bmatin\b/.test(msg)) return { h: 9, m: 0, explicit: true };
    return fallback;
  }

  _isValidDateParts(year, monthIdx, day) {
    const d = new Date(year, monthIdx, day, 12, 0, 0, 0);
    return (
      !Number.isNaN(d.getTime()) &&
      d.getFullYear() === year &&
      d.getMonth() === monthIdx &&
      d.getDate() === day
    );
  }

  /**
   * Estime une date ISO à partir d'un repère temporel (explicite, relatif ou flou).
   * Retourne null si aucun repère temporel exploitable n'apparaît.
   */
  inferTriggerDate(text, now = new Date()) {
    if (!text || typeof text !== "string") return null;
    const msg = this._normalize(text);
    const target = new Date(now.getTime());
    const tod = this._extractTimeOfDay(msg, { h: 9, m: 0, explicit: false });
    if (/\b(?:idealement|de\s+preference|plutot)\s+(?:le\s+)?matin\b/.test(msg) && tod.h >= 12) {
      tod.h = 9;
      tod.m = 0;
    }

    // 1. Date explicite YYYY-MM-DD ou DD/MM(/YYYY)
    const isoMatch = msg.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/);
    if (isoMatch) {
      const y = Number(isoMatch[1]);
      const m = Number(isoMatch[2]) - 1;
      const dNum = Number(isoMatch[3]);
      if (this._isValidDateParts(y, m, dNum)) {
        return new Date(y, m, dNum, tod.h, tod.m, 0, 0).toISOString();
      }
      return null;
    }

    const frMatch = msg.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(20\d{2}))?\b/);
    if (frMatch) {
      const dNum = Number(frMatch[1]);
      const m = Number(frMatch[2]) - 1;
      const y = frMatch[3] ? Number(frMatch[3]) : target.getFullYear();
      if (this._isValidDateParts(y, m, dNum)) {
        return new Date(y, m, dNum, tod.h, tod.m, 0, 0).toISOString();
      }
      return null;
    }

    // 2. Durées relatives ("dans 3 heures", "dans 2 jours", "dans 1 semaine")
    const relMatch = msg.match(
      /\bdans\s+(\d+)\s+(heure|heures|h|jour|jours|j|semaine|semaines)\b/
    );
    if (relMatch) {
      const amount = Math.min(Math.max(Number(relMatch[1]), 1), 365);
      const unit = relMatch[2];
      if (unit.startsWith("h")) {
        target.setHours(target.getHours() + amount);
      } else if (unit.startsWith("j")) {
        target.setDate(target.getDate() + amount);
      } else if (unit.startsWith("semaine")) {
        target.setDate(target.getDate() + amount * 7);
      }
      return target.toISOString();
    }

    // 3. Jours relatifs combinables avec moment de la journée ("demain matin", "après-demain soir")
    if (/\bapres[- ]demain\b/.test(msg)) {
      target.setDate(target.getDate() + 2);
      target.setHours(tod.h, tod.m, 0, 0);
      return target.toISOString();
    }

    if (/\bdemain\b/.test(msg)) {
      target.setDate(target.getDate() + 1);
      target.setHours(tod.h, tod.m, 0, 0);
      return target.toISOString();
    }

    // 4. Jours de la semaine ("avant jeudi", "au plus tard jeudi", "jeudi matin", "vendredi prochain")
    const dayEntries = Object.entries(WEEKDAYS_FR);
    const collectDayHits = (mode) => {
      const hits = [];
      for (const [dayName, dayIdx] of dayEntries) {
        const rx = mode === "before"
          ? new RegExp(`\\bavant\\s+(?:le\\s+)?${dayName}(?:\\s+prochain)?\\b`)
          : mode === "deadline"
            ? new RegExp(`\\b(?:au\\s+plus\\s+tard|pas\\s+plus\\s+tard\\s+que|d['’]ici|jusqu['’](?:a|au))\\s+(?:le\\s+)?${dayName}(?:\\s+prochain)?\\b`)
            : new RegExp(`\\b${dayName}(?:\\s+prochain)?\\b`);
        if (!rx.test(msg)) continue;
        const d = new Date(now.getTime());
        const currentIdx = d.getDay();
        let delta = (dayIdx - currentIdx + 7) % 7;
        const isNext = new RegExp(`\\b${dayName}\\s+prochain\\b`).test(msg);
        if (isNext && delta === 0) delta = 7;
        if (mode === "plain" && delta === 0) delta = 7;
        if (mode === "before" && delta === 0) delta = 7;
        d.setDate(d.getDate() + delta);
        if (mode === "before") d.setDate(d.getDate() - 1);
        d.setHours(tod.h, tod.m, 0, 0);
        if ((mode === "before" || mode === "deadline") && d.getTime() <= now.getTime()) {
          const soon = new Date(now.getTime() + 2 * 60 * 60 * 1000);
          soon.setMinutes(0, 0, 0);
          hits.push({ ms: soon.getTime(), iso: soon.toISOString() });
        } else {
          hits.push({ ms: d.getTime(), iso: d.toISOString() });
        }
      }
      return hits;
    };
    const urgentHits = [...collectDayHits("before"), ...collectDayHits("deadline")];
    if (urgentHits.length > 0) {
      urgentHits.sort((a, b) => a.ms - b.ms);
      return urgentHits[0].iso;
    }
    const plainHits = collectDayHits("plain");
    if (plainHits.length > 0) return plainHits[0].iso;

    // 5. Périodes floues (tester les plus spécifiques avant "cette semaine")
    if (/\b(ce week[- ]?end|en fin de semaine|cette fin de semaine)\b/.test(msg)) {
      const day = target.getDay();
      const diff = day === 6 ? 0 : (6 - day + 7) % 7 || 7;
      target.setDate(target.getDate() + diff);
      target.setHours(tod.explicit ? tod.h : 10, tod.explicit ? tod.m : 0, 0, 0);
      if (target.getTime() <= now.getTime()) {
        target.setDate(target.getDate() + 7);
      }
      return target.toISOString();
    }

    if (/\b(la semaine prochaine|semaine prochaine)\b/.test(msg)) {
      target.setDate(target.getDate() + 7);
      target.setHours(tod.h, tod.m, 0, 0);
      return target.toISOString();
    }

    if (/\b(le mois prochain|mois prochain)\b/.test(msg)) {
      target.setMonth(target.getMonth() + 1);
      target.setHours(tod.h, tod.m, 0, 0);
      return target.toISOString();
    }

    if (/\b(cette semaine|d'ici la fin de la semaine|avant la fin de la semaine)\b/.test(msg)) {
      const day = target.getDay();
      // Jours Mon-Wed -> +2j ; Thu-Sun -> lendemain matin (suggestion raisonnable)
      const delta = day >= 1 && day <= 3 ? 2 : 1;
      target.setDate(target.getDate() + delta);
      target.setHours(tod.h, tod.m, 0, 0);
      return target.toISOString();
    }

    // 6. Moments de la journée seuls ("aujourd'hui", "ce soir", "cet après-midi", "ce matin")
    if (/\b(aujourd'hui|ce soir|cet apres[- ]midi|ce matin)\b/.test(msg)) {
      const fallbackH = /\bce soir\b/.test(msg)
        ? 20
        : /\bcet apres[- ]midi\b/.test(msg)
          ? 15
          : 9;
      target.setHours(tod.explicit ? tod.h : fallbackH, tod.explicit ? tod.m : 0, 0, 0);
      if (target.getTime() <= now.getTime()) {
        target.setDate(target.getDate() + 1);
      }
      return target.toISOString();
    }

    if (
      /\b(apres le test|une fois le test|quand j'aurai fini|apres avoir teste|a la fin de la session)\b/.test(
        msg
      )
    ) {
      target.setHours(target.getHours() + 4);
      return target.toISOString();
    }

    return null;
  }

  _resolveIsoDate(rawIso) {
    if (!rawIso) return null;
    const ms = Date.parse(rawIso);
    return Number.isNaN(ms) ? null : new Date(ms).toISOString();
  }

  /**
   * Compatibilité descendante : désactive l'ancien armement aveugle par regex
   * (le cycle de vie passe désormais par upsertDraft / confirmReminder après perceiveAndPlan).
   */
  observeExchange() {
    return null;
  }

  upsertDraft({
    id = null,
    sessionId = null,
    summary = "",
    rawUserText = "",
    missingFields = [],
    horizonText = "",
    suggestedTriggerAt = null,
    followUpQuestion = "",
    knownContext = "",
    meta = {},
  } = {}) {
    const cleanSummary = String(summary || rawUserText || "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 160);
    if (!cleanSummary) return null;

    const cleanSession = sessionId ? String(sessionId) : null;
    const cleanMissing = cleanStringList(missingFields, 6);
    const cleanHorizon = String(horizonText || "").trim().slice(0, 80);
    const inferred =
      this._resolveIsoDate(suggestedTriggerAt) ||
      this.inferTriggerDate(cleanHorizon || rawUserText || cleanSummary);

    const store = this._readStore();
    const normSummary = this._normalize(cleanSummary);

    let existing = null;
    if (id) {
      existing = store.items.find(
        (i) => i.id === id && i.status === "awaiting_info"
      );
    }
    if (!existing && cleanSession) {
      const draftStop = new Set(["pour","dans","avec","sans","cette","avant","apres","plus","tout","faire","avoir","etre","chez","vers","entre","comme","bien","tres","veux","dois","faut"]);
      const sigToks = (s) => new Set(
        this._normalize(s).replace(/[^a-z0-9-]+/g, " ").split(/\s+/).filter((t) => t.length >= 4 && !draftStop.has(t))
      );
      const newToks = sigToks(cleanSummary);
      existing = store.items.find((i) => {
        if (i.status !== "awaiting_info" || i.meta?.sessionId !== cleanSession) return false;
        if (this._normalize(i.summary) === normSummary) return true;
        const oldToks = sigToks(i.summary);
        const denom = Math.min(newToks.size, oldToks.size);
        if (denom < 2) return false;
        let common = 0;
        for (const t of newToks) if (oldToks.has(t)) common++;
        return common >= 2 && (common / denom) >= 0.6;
      });
    }

    const nowIso = new Date().toISOString();
    if (existing) {
      existing.updatedAt = nowIso;
      if (cleanSummary.length >= (existing.summary || "").length || !existing.summary) {
        existing.summary = cleanSummary;
      }
      if (Array.isArray(missingFields)) existing.missingFields = cleanMissing;
      if (cleanHorizon) existing.horizonText = cleanHorizon;
      if (inferred) existing.suggestedTriggerAt = inferred;
      if (followUpQuestion) {
        existing.followUpQuestion = String(followUpQuestion).trim().slice(0, 300);
      } else if (!existing.followUpQuestion || existing.followUpQuestion.startsWith("Tu voulais préciser :")) {
        existing.followUpQuestion = `Tu voulais préciser : "${existing.summary}" — veux-tu que je te le rappelle ?`;
      }
      if (knownContext) {
        existing.knownContext = String(knownContext).trim().slice(0, 300);
      }
      existing.ntfyReady = false;
      existing.meta = { ...(existing.meta || {}), ...(meta || {}), sessionId: cleanSession || existing.meta?.sessionId || null };
      this._writeStore(store);
      this.emit("interest:updated", existing);
      return existing;
    }

    const entry = {
      id: `int_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      createdAt: nowIso,
      updatedAt: nowIso,
      status: "awaiting_info",
      triggerAt: null,
      suggestedTriggerAt: inferred,
      horizonText: cleanHorizon || null,
      summary: cleanSummary,
      rawUserText: String(rawUserText || "").replace(/\s+/g, " ").trim().slice(0, 300),
      missingFields: cleanMissing,
      knownContext: knownContext ? String(knownContext).trim().slice(0, 300) : null,
      followUpQuestion: followUpQuestion
        ? String(followUpQuestion).trim().slice(0, 300)
        : `Tu voulais préciser : "${cleanSummary}" — veux-tu que je te le rappelle ?`,
      ntfyReady: false,
      meta: {
        hasExplicitOrRelativeTime: Boolean(inferred),
        sessionId: cleanSession,
        ...(meta || {}),
      },
    };

    store.items.push(entry);
    this._writeStore(store);
    this.emit("interest:recorded", entry);
    return entry;
  }

  updateThread(id, patch = {}) {
    if (!id) return null;
    const store = this._readStore();
    const item = store.items.find((i) => i.id === id);
    if (!item || !ACTIVE_STATUSES.has(item.status)) return null;

    item.updatedAt = new Date().toISOString();
    if (typeof patch.summary === "string" && patch.summary.trim()) {
      const nextSum = patch.summary.replace(/\s+/g, " ").trim().slice(0, 160);
      if (nextSum.length >= (item.summary || "").length || !item.summary) {
        item.summary = nextSum;
      }
    }
    if (Array.isArray(patch.missingFields)) {
      item.missingFields = cleanStringList(patch.missingFields, 6);
    }
    if (typeof patch.horizonText === "string") {
      item.horizonText = patch.horizonText.trim().slice(0, 80) || null;
      const inferred = this.inferTriggerDate(item.horizonText);
      if (inferred) {
        if (item.status === "awaiting_info") item.suggestedTriggerAt = inferred;
        if (item.status === "pending") item.triggerAt = inferred;
      }
    }
    if (typeof patch.followUpQuestion === "string" && patch.followUpQuestion.trim()) {
      item.followUpQuestion = patch.followUpQuestion.trim().slice(0, 300);
    }
    if (typeof patch.knownContext === "string") {
      item.knownContext = patch.knownContext.trim().slice(0, 300) || null;
    }
    if (patch.meta && typeof patch.meta === "object") {
      item.meta = { ...(item.meta || {}), ...patch.meta };
    }

    this._writeStore(store);
    this.emit("interest:updated", item);
    return item;
  }

  /**
   * Choisit la meilleure date de rappel entre l'horizon fourni par le planificateur
   * et le message utilisateur brut (un repère précis l'emporte sur un horizon flou).
   */
  resolveTriggerDate(horizonText = "", fallbackText = "", now = new Date()) {
    const dayNames = Object.keys(WEEKDAYS_FR).join("|");
    const classify = (text) => {
      const raw = String(text || "").trim();
      if (!raw) return null;
      const iso = this.inferTriggerDate(raw, now);
      if (!iso) return null;
      const norm = this._normalize(raw);
      const specificPatterns = [
        /\b(20\d{2})-(\d{2})-(\d{2})\b/,
        /\b(\d{1,2})\/(\d{1,2})(?:\/(20\d{2}))?\b/,
        /\bdans\s+\d+\s+(heure|heures|h|jour|jours|j|semaine|semaines)\b/,
        /\bapres[- ]demain\b/,
        /\bdemain\b/,
        new RegExp(`\\bavant\\s+(?:le\\s+)?(?:${dayNames})(?:\\s+prochain)?\\b`),
        new RegExp(`\\b(?:au\\s+plus\\s+tard|pas\\s+plus\\s+tard\\s+que|d['’]ici|jusqu['’](?:a|au))\\s+(?:le\\s+)?(?:${dayNames})(?:\\s+prochain)?\\b`),
        new RegExp(`\\b(?:${dayNames})(?:\\s+prochain)?\\b`),
        /\b(aujourd'hui|ce soir|cet apres[- ]midi|ce matin)\b/,
      ];
      for (const rx of specificPatterns) {
        const m = norm.match(rx);
        if (m) return { iso, matchedText: m[0], specificity: 3 };
      }
      const fuzzyPatterns = [
        /\b(ce week[- ]?end|en fin de semaine|cette fin de semaine)\b/,
        /\b(la semaine prochaine|semaine prochaine)\b/,
        /\b(le mois prochain|mois prochain)\b/,
        /\b(cette semaine|d'ici la fin de la semaine|avant la fin de la semaine)\b/,
      ];
      for (const rx of fuzzyPatterns) {
        const m = norm.match(rx);
        if (m) return { iso, matchedText: m[0], specificity: 1 };
      }
      return { iso, matchedText: raw.slice(0, 80), specificity: 1 };
    };

    const hMeta = classify(horizonText);
    const fMeta = classify(fallbackText);
    if (hMeta && hMeta.specificity >= 3) return hMeta;
    if (fMeta && fMeta.specificity > (hMeta?.specificity || 0)) return fMeta;
    return hMeta || fMeta || { iso: null, matchedText: "", specificity: 0 };
  }

  confirmReminder({
    id = null,
    sessionId = null,
    summary = "",
    triggerAt = null,
    horizonText = "",
    followUpQuestion = "",
    meta = {},
  } = {}) {
    const store = this._readStore();
    const cleanSession = sessionId ? String(sessionId) : null;
    const now = new Date();
    const nowIso = now.toISOString();

    let item = null;
    if (id) {
      item = store.items.find((i) => i.id === id && ACTIVE_STATUSES.has(i.status));
    }
    if (!item && cleanSession) {
      const drafts = store.items.filter(
        (i) => i.status === "awaiting_info" && i.meta?.sessionId === cleanSession
      );
      if (drafts.length > 0) item = drafts[drafts.length - 1];
    }

    const cleanSummary = String(summary || item?.summary || "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 160);
    if (!cleanSummary) return null;

    const cleanHorizon = String(horizonText || item?.horizonText || "").trim().slice(0, 80);
    const parsedFromInput =
      this._resolveIsoDate(triggerAt) ||
      this.inferTriggerDate(horizonText || "", now) ||
      this.inferTriggerDate(summary || "", now) ||
      this._resolveIsoDate(item?.suggestedTriggerAt) ||
      this.inferTriggerDate(cleanHorizon, now);

    const usedDefaultDelay = !parsedFromInput;
    const finalTriggerAt =
      parsedFromInput || new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString();

    if (item) {
      item.status = "pending";
      item.ntfyReady = true;
      item.updatedAt = nowIso;
      item.confirmedAt = nowIso;
      if (cleanSummary.length >= (item.summary || "").length || !item.summary) {
        item.summary = cleanSummary;
      }
      item.triggerAt = finalTriggerAt;
      item.horizonText = cleanHorizon || null;
      item.missingFields = [];
      item.followUpQuestion = followUpQuestion
        ? String(followUpQuestion).trim().slice(0, 300)
        : `Rappel : ${cleanSummary}`;
      item.meta = {
        ...(item.meta || {}),
        ...(meta || {}),
        sessionId: cleanSession || item.meta?.sessionId || null,
        hasExplicitOrRelativeTime: !usedDefaultDelay,
        usedDefaultDelay,
      };
      this._writeStore(store);
      this.emit("interest:confirmed", item);
      return item;
    }

    const entry = {
      id: `int_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      createdAt: nowIso,
      updatedAt: nowIso,
      confirmedAt: nowIso,
      status: "pending",
      triggerAt: finalTriggerAt,
      suggestedTriggerAt: finalTriggerAt,
      horizonText: cleanHorizon || null,
      summary: cleanSummary,
      rawUserText: cleanSummary,
      missingFields: [],
      knownContext: null,
      followUpQuestion: followUpQuestion
        ? String(followUpQuestion).trim().slice(0, 300)
        : `Rappel : ${cleanSummary}`,
      ntfyReady: true,
      meta: {
        hasExplicitOrRelativeTime: !usedDefaultDelay,
        usedDefaultDelay,
        sessionId: cleanSession,
        ...(meta || {}),
      },
    };

    store.items.push(entry);
    this._writeStore(store);
    this.emit("interest:confirmed", entry);
    return entry;
  }

  _closeThread(id, status) {
    if (!id) return null;
    const store = this._readStore();
    const item = store.items.find((i) => i.id === id);
    if (!item) return null;
    item.status = status;
    item.ntfyReady = false;
    item.closedAt = new Date().toISOString();
    item.updatedAt = item.closedAt;
    this._writeStore(store);
    this.emit(`interest:${status}`, item);
    return item;
  }

  resolveThread(id) {
    return this._closeThread(id, "resolved");
  }

  dismissThread(id) {
    return this._closeThread(id, "dismissed");
  }

  recordOutboundAttempt(id, { ok = false, status = null, target = "", error = null, skippedReason = null } = {}) {
    if (!id) return null;
    const store = this._readStore();
    const item = store.items.find((i) => i.id === id);
    if (!item) return null;
    item.delivery = {
      at: new Date().toISOString(),
      ok: Boolean(ok),
      status: status ?? null,
      target: target ? String(target).slice(0, 180) : null,
      error: error ? String(error).slice(0, 200) : null,
      skippedReason: skippedReason ? String(skippedReason).slice(0, 120) : null,
    };
    this._writeStore(store);
    return item;
  }

  getActiveForSession(sessionId, limit = 5) {
    if (!sessionId) return [];
    const targetSession = String(sessionId);
    const items = this._readStore().items || [];
    const scoped = items.filter(
      (i) => ACTIVE_STATUSES.has(i.status) && i.meta?.sessionId === targetSession
    );
    scoped.sort((a, b) => {
      if (a.status !== b.status) return a.status === "awaiting_info" ? -1 : 1;
      return Date.parse(b.updatedAt || b.createdAt || 0) - Date.parse(a.updatedAt || a.createdAt || 0);
    });
    return scoped.slice(0, limit);
  }

  formatContextForPlanner(sessionId, limit = 4) {
    const active = this.getActiveForSession(sessionId, limit);
    if (active.length === 0) return "";
    const lines = active.map((i) => {
      const missing = Array.isArray(i.missingFields) && i.missingFields.length > 0
        ? ` | manquants: ${i.missingFields.join(", ")}`
        : "";
      const horizon = i.horizonText ? ` | horizon: "${i.horizonText}"` : "";
      const when = i.triggerAt ? ` | rappel_arme: ${i.triggerAt}` : " | rappel_arme: non";
      return `- [id=${i.id}] (${i.status}) "${i.summary}"${horizon}${missing}${when}`;
    });
    return `[FILS D'INTÉRÊT ACTIFS DANS CETTE CONVERSATION]\n${lines.join("\n")}`;
  }

  tickDueTriggers(now = new Date()) {
    const nowMs = now.getTime();
    const store = this._readStore();
    const due = [];

    for (const item of store.items) {
      if (item.status === "pending" && item.ntfyReady === true) {
        const dueMs = Date.parse(item.triggerAt);
        if (!Number.isNaN(dueMs) && dueMs <= nowMs) {
          item.status = "fired";
          item.firedAt = now.toISOString();
          item.updatedAt = item.firedAt;
          due.push(item);
        }
      }
    }

    if (due.length > 0) {
      this._writeStore(store);
      for (const item of due) {
        this.emit("interest:triggered", item);
      }
    }

    return due;
  }

  startLoop() {
    if (this._timer) return;
    this._timer = setInterval(() => {
      this.tickDueTriggers();
    }, this.tickIntervalMs);
    if (typeof this._timer.unref === "function") {
      this._timer.unref();
    }
  }

  stopLoop() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }

  listPending() {
    return this._readStore().items.filter((i) => i.status === "pending");
  }

  _filterByOwner(items, ownerEmail = null) {
    if (!ownerEmail) return items;
    const normOwner = String(ownerEmail).trim().toLowerCase();
    return items.filter((i) => {
      const io = String(i.meta?.ownerEmail || "").trim().toLowerCase();
      return io === normOwner || (normOwner === "local-admin@localhost" && !io);
    });
  }

  listByStatus(status = "all", ownerEmail = null) {
    const items = this._filterByOwner(this._readStore().items || [], ownerEmail);
    if (!status || status === "all") return items;
    if (status === "active") return items.filter((i) => ACTIVE_STATUSES.has(i.status));
    return items.filter((i) => i.status === status);
  }

  getSnapshot(status = "all", ownerEmail = null) {
    const items = this._filterByOwner(this._readStore().items || [], ownerEmail);
    const awaiting = items.filter((i) => i.status === "awaiting_info");
    const pending = items.filter((i) => i.status === "pending");
    const fired = items.filter((i) => i.status === "fired");
    const resolved = items.filter((i) => i.status === "resolved");
    const dismissed = items.filter((i) => i.status === "dismissed");
    return {
      counts: {
        total: items.length,
        awaiting_info: awaiting.length,
        pending: pending.length,
        active: awaiting.length + pending.length,
        fired: fired.length,
        resolved: resolved.length,
        dismissed: dismissed.length,
      },
      items: this.listByStatus(status, ownerEmail),
    };
  }
}

module.exports = { InterestEngine };
