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
    const trimmed = {
      items: store.items.slice(-this.maxItems),
    };
    fs.writeFileSync(this.dataFile, JSON.stringify(trimmed, null, 2), "utf8");
  }

  _normalize(text) {
    return String(text || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "");
  }

  /**
   * Estime implicitement un moment de relance a partir d'un message utilisateur.
   * Retourne une date ISO ou null si aucun repere temporel pertinent n'apparait.
   */
  inferTriggerDate(text, now = new Date()) {
    if (!text || typeof text !== "string") return null;
    const msg = this._normalize(text);
    const target = new Date(now.getTime());

    // 1. Date explicite YYYY-MM-DD ou DD/MM(/YYYY)
    const isoMatch = msg.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/);
    if (isoMatch) {
      const d = new Date(
        Number(isoMatch[1]),
        Number(isoMatch[2]) - 1,
        Number(isoMatch[3]),
        9,
        0,
        0
      );
      if (!Number.isNaN(d.getTime())) return d.toISOString();
    }

    const frMatch = msg.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(20\d{2}))?\b/);
    if (frMatch) {
      const day = Number(frMatch[1]);
      const month = Number(frMatch[2]) - 1;
      const year = frMatch[3] ? Number(frMatch[3]) : target.getFullYear();
      const d = new Date(year, month, day, 9, 0, 0);
      if (!Number.isNaN(d.getTime())) return d.toISOString();
    }

    // 2. Durees relatives ("dans 3 heures", "dans 2 jours", "dans 1 semaine")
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

    // 3. Moments de la journee
    if (/\bce soir\b/.test(msg)) {
      target.setHours(20, 0, 0, 0);
      if (target.getTime() <= now.getTime()) {
        target.setDate(target.getDate() + 1);
      }
      return target.toISOString();
    }

    if (/\bcet apres[- ]midi\b/.test(msg)) {
      target.setHours(15, 0, 0, 0);
      if (target.getTime() <= now.getTime()) {
        target.setDate(target.getDate() + 1);
      }
      return target.toISOString();
    }

    // 4. Jours relatifs et periodes
    if (/\bdemain\b/.test(msg)) {
      target.setDate(target.getDate() + 1);
      target.setHours(9, 0, 0, 0);
      return target.toISOString();
    }

    if (/\bapres[- ]demain\b/.test(msg)) {
      target.setDate(target.getDate() + 2);
      target.setHours(9, 0, 0, 0);
      return target.toISOString();
    }

    if (/\b(ce week[- ]?end|en fin de semaine|cette fin de semaine)\b/.test(msg)) {
      const day = target.getDay();
      const diff = day === 6 ? 0 : (6 - day + 7) % 7 || 7;
      target.setDate(target.getDate() + diff);
      target.setHours(10, 0, 0, 0);
      return target.toISOString();
    }

    if (/\b(la semaine prochaine|semaine prochaine)\b/.test(msg)) {
      target.setDate(target.getDate() + 7);
      target.setHours(9, 0, 0, 0);
      return target.toISOString();
    }

    if (/\b(le mois prochain|mois prochain)\b/.test(msg)) {
      target.setMonth(target.getMonth() + 1);
      target.setHours(9, 0, 0, 0);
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

    // 5. Jours de la semaine ("lundi", "vendredi prochain", etc.)
    for (const [dayName, dayIdx] of Object.entries(WEEKDAYS_FR)) {
      const dayRegex = new RegExp(`\\b${dayName}(?:\\s+prochain)?\\b`);
      if (dayRegex.test(msg)) {
        const currentIdx = target.getDay();
        let delta = (dayIdx - currentIdx + 7) % 7;
        if (delta === 0 || /\bprochain\b/.test(msg)) {
          delta = delta === 0 ? 7 : delta;
        }
        target.setDate(target.getDate() + delta);
        target.setHours(9, 0, 0, 0);
        return target.toISOString();
      }
    }

    return null;
  }

  /**
   * Observe un echange implicitement et enregistre un fil d'interet si pertinent.
   */
  observeExchange({ userText = "", assistantText = "", context = {} } = {}) {
    const cleanText = String(userText || "").trim();
    if (cleanText.length < 10) return null;

    const norm = this._normalize(cleanText);
    const triggerAt = this.inferTriggerDate(cleanText);

    const hasFutureOrThreadSignal =
      /\b(je vais|on va|je dois|j'ai prevu|je compte|on verra|a suivre|a surveiller|bientot|prochainement|objectif|idee|fil|piste|chantier|module|menu|notification|ntfy|curiosite|memoire)\b/.test(
        norm
      );

    if (!triggerAt && !hasFutureOrThreadSignal) return null;

    const store = this._readStore();
    const summary = cleanText.replace(/\s+/g, " ").slice(0, 140);
    const duplicate = store.items.find(
      (item) => item.status === "pending" && item.summary === summary
    );
    if (duplicate) return duplicate;

    const scheduledFor =
      triggerAt || new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

    const entry = {
      id: `int_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      createdAt: new Date().toISOString(),
      triggerAt: scheduledFor,
      status: "pending",
      summary,
      followUpQuestion: `Tu avais évoqué "${summary}" : où en es-tu et qu'est-ce qui a évolué depuis ?`,
      ntfyReady: true,
      meta: {
        hasExplicitOrRelativeTime: Boolean(triggerAt),
        sessionId: context.sessionId || null,
      },
    };

    store.items.push(entry);
    this._writeStore(store);
    this.emit("interest:recorded", entry);
    return entry;
  }

  tickDueTriggers(now = new Date()) {
    const nowMs = now.getTime();
    const store = this._readStore();
    const due = [];

    for (const item of store.items) {
      if (item.status === "pending") {
        const dueMs = Date.parse(item.triggerAt);
        if (!Number.isNaN(dueMs) && dueMs <= nowMs) {
          item.status = "fired";
          item.firedAt = now.toISOString();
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

  listByStatus(status = "all") {
    const items = this._readStore().items || [];
    if (!status || status === "all") return items;
    return items.filter((i) => i.status === status);
  }

  getSnapshot(status = "all") {
    const items = this._readStore().items || [];
    const pending = items.filter((i) => i.status === "pending");
    const fired = items.filter((i) => i.status === "fired");
    return {
      counts: {
        total: items.length,
        pending: pending.length,
        fired: fired.length,
      },
      items: this.listByStatus(status),
    };
  }
}

module.exports = { InterestEngine };
