"use strict";

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const DEFAULT_SERVER_URL = "https://ntfy.sh";
const DEFAULT_DATA_FILE = path.join(__dirname, "..", "data", "ntfy_prefs.json");

function normalizeEmail(email) {
  const clean = String(email || "").trim().toLowerCase();
  if (!clean || !clean.includes("@") || clean.length > 254) return null;
  return clean;
}

function generateTopic() {
  return `alfred-${crypto.randomBytes(12).toString("hex")}`;
}

class NtfyPrefsStore {
  constructor({ dataFile = DEFAULT_DATA_FILE, serverUrl = DEFAULT_SERVER_URL } = {}) {
    this.dataFile = dataFile;
    this.serverUrl = String(serverUrl || DEFAULT_SERVER_URL).replace(/\/+$/, "");
  }

  _read() {
    try {
      if (!fs.existsSync(this.dataFile)) return { users: {} };
      const raw = JSON.parse(fs.readFileSync(this.dataFile, "utf8"));
      if (!raw || typeof raw !== "object" || !raw.users || typeof raw.users !== "object") {
        return { users: {} };
      }
      return raw;
    } catch (_) {
      return { users: {} };
    }
  }

  _write(store) {
    const dir = path.dirname(this.dataFile);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const tmp = `${this.dataFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(store, null, 2), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, this.dataFile);
    try {
      fs.chmodSync(this.dataFile, 0o600);
    } catch (_) {}
  }

  _decorate(rec) {
    if (!rec || !rec.topic) return null;
    const base = String(rec.serverUrl || this.serverUrl).replace(/\/+$/, "");
    const httpsUrl = `${base}/${rec.topic}`;
    const hostPath = httpsUrl.replace(/^https?:\/\//i, "");
    return {
      topic: rec.topic,
      serverUrl: base,
      enabled: rec.enabled !== false,
      httpsUrl,
      deepLink: `ntfy://${hostPath}`,
      createdAt: rec.createdAt || null,
      updatedAt: rec.updatedAt || null,
      lastTestAt: rec.lastTestAt || null,
      lastTestOk: typeof rec.lastTestOk === "boolean" ? rec.lastTestOk : null,
      lastTestStatus: rec.lastTestStatus ?? null,
    };
  }

  getExisting(email) {
    const key = normalizeEmail(email);
    if (!key) return null;
    const store = this._read();
    return this._decorate(store.users[key] || null);
  }

  getOrCreate(email) {
    const key = normalizeEmail(email);
    if (!key) return null;
    const store = this._read();
    const existing = store.users[key];
    if (existing && existing.topic) return this._decorate(existing);

    const now = new Date().toISOString();
    store.users[key] = {
      topic: generateTopic(),
      serverUrl: this.serverUrl,
      enabled: true,
      createdAt: now,
      updatedAt: now,
      lastTestAt: null,
      lastTestOk: null,
      lastTestStatus: null,
    };
    this._write(store);
    return this._decorate(store.users[key]);
  }

  rotate(email) {
    const key = normalizeEmail(email);
    if (!key) return null;
    const store = this._read();
    const prev = store.users[key] || {};
    const now = new Date().toISOString();
    store.users[key] = {
      topic: generateTopic(),
      serverUrl: this.serverUrl,
      enabled: prev.enabled !== false,
      createdAt: prev.createdAt || now,
      updatedAt: now,
      lastTestAt: null,
      lastTestOk: null,
      lastTestStatus: null,
    };
    this._write(store);
    return this._decorate(store.users[key]);
  }

  setEnabled(email, enabled) {
    const key = normalizeEmail(email);
    if (!key) return null;
    const store = this._read();
    const now = new Date().toISOString();
    const prev = store.users[key] || {
      topic: generateTopic(),
      serverUrl: this.serverUrl,
      createdAt: now,
      lastTestAt: null,
      lastTestOk: null,
      lastTestStatus: null,
    };
    store.users[key] = {
      ...prev,
      enabled: Boolean(enabled),
      updatedAt: now,
    };
    this._write(store);
    return this._decorate(store.users[key]);
  }

  recordTestResult(email, { ok = false, status = null } = {}) {
    const key = normalizeEmail(email);
    if (!key) return null;
    const store = this._read();
    if (!store.users[key]) return null;
    store.users[key].lastTestAt = new Date().toISOString();
    store.users[key].lastTestOk = Boolean(ok);
    store.users[key].lastTestStatus = status;
    this._write(store);
    return this._decorate(store.users[key]);
  }
}

module.exports = { NtfyPrefsStore, normalizeEmail, generateTopic };
