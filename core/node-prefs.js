"use strict";
const fs = require("fs");
const path = require("path");

const FILE_PATH = path.join(__dirname, "..", "data", "node_prefs.json");

const DEFAULTS = Object.freeze({
  sharingEnabled: true,
  sharePercent: 1,
  idleOnly: true,
  ownerPriority: true,
  maxCores: 0,
  maxThreads: 0,
  maxRamGb: 0,
  maxVramGb: 0,
  activeHoursStart: "07:00",
  activeHoursEnd: "23:30",
  pauseOutsideSchedule: false,
});

function clampNum(val, min, max, fallback, isInt) {
  if (val === "" || val === null || val === undefined) return fallback;
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  const c = Math.min(max, Math.max(min, n));
  return isInt ? Math.round(c) : Math.round(c * 10) / 10;
}

function sanitizeTime(val, fallback) {
  const s = String(val || "").trim();
  const m = s.match(/^(\d{2}):(\d{2})$/);
  if (!m) return fallback;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  return hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59 ? s : fallback;
}

function sanitize(incoming, base) {
  const b = { ...DEFAULTS, ...(base || {}) };
  const src = incoming && typeof incoming === "object" ? incoming : {};
  return {
    sharingEnabled: src.sharingEnabled !== undefined ? Boolean(src.sharingEnabled) : Boolean(b.sharingEnabled),
    sharePercent: clampNum(src.sharePercent, 0, 20, b.sharePercent, false),
    idleOnly: src.idleOnly !== undefined ? Boolean(src.idleOnly) : Boolean(b.idleOnly),
    ownerPriority: true,
    maxCores: clampNum(src.maxCores, 0, 128, b.maxCores, true),
    maxThreads: clampNum(src.maxThreads, 0, 256, b.maxThreads, true),
    maxRamGb: clampNum(src.maxRamGb, 0, 512, b.maxRamGb, false),
    maxVramGb: clampNum(src.maxVramGb, 0, 256, b.maxVramGb, false),
    activeHoursStart: sanitizeTime(src.activeHoursStart, b.activeHoursStart),
    activeHoursEnd: sanitizeTime(src.activeHoursEnd, b.activeHoursEnd),
    pauseOutsideSchedule: src.pauseOutsideSchedule !== undefined ? Boolean(src.pauseOutsideSchedule) : Boolean(b.pauseOutsideSchedule),
  };
}

function loadAll() {
  try {
    if (!fs.existsSync(FILE_PATH)) return {};
    const parsed = JSON.parse(fs.readFileSync(FILE_PATH, "utf8"));
    return parsed && typeof parsed === "object" && parsed.users ? parsed.users : {};
  } catch (_) {
    return {};
  }
}

function saveAll(users) {
  fs.mkdirSync(path.dirname(FILE_PATH), { recursive: true });
  const tmp = FILE_PATH + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify({ users }, null, 2), { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tmp, FILE_PATH);
}

function get(userId) {
  const id = String(userId || "").trim();
  const users = loadAll();
  const rec = id && users[id] ? users[id] : null;
  return { ...sanitize(null, rec), updatedAt: rec && rec.updatedAt ? rec.updatedAt : null };
}

function update(userId, patch) {
  const id = String(userId || "").trim();
  if (!id) throw new Error("Identifiant utilisateur manquant.");
  const users = loadAll();
  const next = { ...sanitize(patch, users[id]), updatedAt: new Date().toISOString() };
  users[id] = next;
  saveAll(users);
  return next;
}

function listAll() {
  return loadAll();
}

module.exports = { DEFAULTS, get, update, listAll };
