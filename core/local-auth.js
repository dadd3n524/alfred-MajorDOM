"use strict";
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const FILE_PATH = path.join(__dirname, "..", "data", "local_auth.json");
const SCRYPT_OPTS = { N: 16384, r: 8, p: 1 };
const VERIFY_TTL_MS = 24 * 60 * 60 * 1000;
const RESET_TTL_MS = 30 * 60 * 1000;
const MAX_FAILS = 5;
const LOCK_MS = 15 * 60 * 1000;
const MIN_PASS_LEN = 10;
const DUMMY_SALT = "00112233445566778899aabbccddeeff";
const DUMMY_HASH = "0".repeat(128);

function normalizeEmail(raw) {
  const e = String(raw || "").trim().toLowerCase();
  if (!e || e.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e)) return null;
  return e;
}

function sha256(val) {
  return crypto.createHash("sha256").update(String(val || ""), "utf8").digest("hex");
}

function genId() {
  return "local:" + (typeof crypto.randomUUID === "function" ? crypto.randomUUID() : crypto.randomBytes(16).toString("hex"));
}

function hashPassword(password, saltHex) {
  return new Promise((resolve, reject) => {
    const salt = saltHex || crypto.randomBytes(16).toString("hex");
    crypto.scrypt(String(password), salt, 64, SCRYPT_OPTS, (err, derived) => {
      if (err) return reject(err);
      resolve({ salt, hash: derived.toString("hex") });
    });
  });
}

async function verifyPassword(password, salt, expectedHashHex) {
  const { hash } = await hashPassword(password, salt);
  const a = Buffer.from(hash, "hex");
  const b = Buffer.from(String(expectedHashHex || ""), "hex");
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
}

function loadStore() {
  try {
    if (!fs.existsSync(FILE_PATH)) return { users: {}, tokens: {} };
    const parsed = JSON.parse(fs.readFileSync(FILE_PATH, "utf8"));
    return {
      users: parsed && typeof parsed.users === "object" && parsed.users ? parsed.users : {},
      tokens: parsed && typeof parsed.tokens === "object" && parsed.tokens ? parsed.tokens : {},
    };
  } catch (_) {
    return { users: {}, tokens: {} };
  }
}

function pruneTokens(store) {
  const now = Date.now();
  for (const [k, v] of Object.entries(store.tokens)) {
    if (!v || typeof v.expiresAt !== "number" || v.expiresAt <= now) {
      delete store.tokens[k];
    }
  }
}

function saveStore(store) {
  pruneTokens(store);
  fs.mkdirSync(path.dirname(FILE_PATH), { recursive: true });
  const tmp = FILE_PATH + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2), { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tmp, FILE_PATH);
}

function getByAccountId(accountId) {
  const id = String(accountId || "").trim();
  if (!id) return null;
  const store = loadStore();
  for (const rec of Object.values(store.users)) {
    if (rec && rec.accountId === id) {
      return {
        email: rec.email,
        name: rec.name || "",
        emailVerified: Boolean(rec.emailVerified),
        provider: rec.provider || "local",
        updatedAt: rec.updatedAt || null,
      };
    }
  }
  return null;
}

async function setPasswordForAuthenticated({ accountId, email, name, newPassword, currentPassword }) {
  const normEmail = normalizeEmail(email);
  const id = String(accountId || "").trim();
  if (!id || !normEmail) return { ok: false, status: 400, error: "Compte invalide." };
  if (typeof newPassword !== "string" || newPassword.length < MIN_PASS_LEN) {
    return { ok: false, status: 400, error: `Le mot de passe doit contenir au moins ${MIN_PASS_LEN} caractères.` };
  }

  const store = loadStore();
  const existing = store.users[normEmail];
  if (existing && existing.accountId !== id) {
    return { ok: false, status: 409, error: "Cette adresse est déjà associée à un autre compte." };
  }
  if (existing) {
    if (!currentPassword) {
      return { ok: false, status: 400, error: "Mot de passe actuel requis pour le modifier." };
    }
    const okCurr = await verifyPassword(currentPassword, existing.salt, existing.hash);
    if (!okCurr) {
      return { ok: false, status: 403, error: "Mot de passe actuel incorrect." };
    }
  }

  const { salt, hash } = await hashPassword(newPassword);
  const now = new Date().toISOString();
  store.users[normEmail] = {
    accountId: id,
    email: normEmail,
    name: String(name || (existing && existing.name) || normEmail.split("@")[0]).trim().slice(0, 80),
    salt,
    hash,
    emailVerified: true,
    provider: existing ? existing.provider : (id.startsWith("local:") ? "local" : "linked"),
    failedAttempts: 0,
    lockUntil: 0,
    createdAt: existing ? existing.createdAt : now,
    updatedAt: now,
  };
  saveStore(store);
  return { ok: true, email: normEmail, updatedAt: now };
}

async function registerLocal({ email, name, password, blockedEmails }) {
  const normEmail = normalizeEmail(email);
  if (!normEmail) return { ok: false, status: 400, error: "Adresse e-mail invalide." };
  if (typeof password !== "string" || password.length < MIN_PASS_LEN) {
    return { ok: false, status: 400, error: `Le mot de passe doit contenir au moins ${MIN_PASS_LEN} caractères.` };
  }

  const blocked = blockedEmails instanceof Set ? blockedEmails : new Set();
  const store = loadStore();
  const existing = store.users[normEmail];

  if (blocked.has(normEmail) && !existing) {
    return { ok: true, sendEmail: false };
  }
  if (existing && existing.emailVerified) {
    return { ok: true, sendEmail: false };
  }

  const { salt, hash } = await hashPassword(password);
  const now = new Date().toISOString();
  const accountId = existing ? existing.accountId : genId();
  const displayName = String(name || (existing && existing.name) || normEmail.split("@")[0]).trim().slice(0, 80);

  store.users[normEmail] = {
    accountId,
    email: normEmail,
    name: displayName,
    salt,
    hash,
    emailVerified: false,
    provider: "local",
    failedAttempts: 0,
    lockUntil: 0,
    createdAt: existing ? existing.createdAt : now,
    updatedAt: now,
  };

  for (const [k, v] of Object.entries(store.tokens)) {
    if (v && v.type === "verify" && v.email === normEmail) delete store.tokens[k];
  }
  const rawToken = crypto.randomBytes(32).toString("hex");
  store.tokens[sha256(rawToken)] = {
    type: "verify",
    email: normEmail,
    accountId,
    expiresAt: Date.now() + VERIFY_TTL_MS,
  };
  saveStore(store);
  return { ok: true, sendEmail: true, token: rawToken, email: normEmail, name: displayName };
}

function verifyEmailToken(rawToken) {
  const tok = String(rawToken || "").trim();
  if (!tok || tok.length < 32) return { ok: false, error: "Jeton invalide." };
  const store = loadStore();
  pruneTokens(store);
  const key = sha256(tok);
  const entry = store.tokens[key];
  if (!entry || entry.type !== "verify") {
    saveStore(store);
    return { ok: false, error: "Lien de vérification invalide ou expiré." };
  }
  const user = store.users[entry.email];
  if (!user) {
    delete store.tokens[key];
    saveStore(store);
    return { ok: false, error: "Compte introuvable." };
  }
  user.emailVerified = true;
  user.updatedAt = new Date().toISOString();
  delete store.tokens[key];
  saveStore(store);
  return { ok: true, accountId: user.accountId, email: user.email, name: user.name };
}

async function loginLocal({ email, password }) {
  const normEmail = normalizeEmail(email);
  const pass = typeof password === "string" ? password : "";
  if (!normEmail || !pass) {
    await verifyPassword(pass || "x", DUMMY_SALT, DUMMY_HASH);
    return { ok: false, status: 401, error: "Identifiants invalides." };
  }

  const store = loadStore();
  const user = store.users[normEmail];
  if (!user) {
    await verifyPassword(pass, DUMMY_SALT, DUMMY_HASH);
    return { ok: false, status: 401, error: "Identifiants invalides." };
  }

  if (user.lockUntil && user.lockUntil > Date.now()) {
    await verifyPassword(pass, DUMMY_SALT, DUMMY_HASH);
    return { ok: false, status: 429, error: "Trop d'essais. Réessayez dans 15 minutes." };
  }

  const match = await verifyPassword(pass, user.salt, user.hash);
  if (!match) {
    user.failedAttempts = (Number(user.failedAttempts) || 0) + 1;
    if (user.failedAttempts >= MAX_FAILS) {
      user.lockUntil = Date.now() + LOCK_MS;
      user.failedAttempts = 0;
    }
    saveStore(store);
    return { ok: false, status: 401, error: "Identifiants invalides." };
  }

  if (!user.emailVerified) {
    return { ok: false, status: 403, error: "Veuillez vérifier votre adresse e-mail avant de vous connecter." };
  }

  user.failedAttempts = 0;
  user.lockUntil = 0;
  saveStore(store);
  return {
    ok: true,
    user: { accountId: user.accountId, email: user.email, name: user.name || user.email.split("@")[0] },
  };
}

function createResetToken(email) {
  const normEmail = normalizeEmail(email);
  if (!normEmail) return { ok: true, sendEmail: false };
  const store = loadStore();
  const user = store.users[normEmail];
  if (!user) return { ok: true, sendEmail: false };

  for (const [k, v] of Object.entries(store.tokens)) {
    if (v && v.type === "reset" && v.email === normEmail) delete store.tokens[k];
  }
  const rawToken = crypto.randomBytes(32).toString("hex");
  store.tokens[sha256(rawToken)] = {
    type: "reset",
    email: normEmail,
    accountId: user.accountId,
    expiresAt: Date.now() + RESET_TTL_MS,
  };
  saveStore(store);
  return { ok: true, sendEmail: true, token: rawToken, email: normEmail };
}

async function resetPasswordWithToken({ rawToken, newPassword }) {
  if (typeof newPassword !== "string" || newPassword.length < MIN_PASS_LEN) {
    return { ok: false, status: 400, error: `Le mot de passe doit contenir au moins ${MIN_PASS_LEN} caractères.` };
  }
  const tok = String(rawToken || "").trim();
  if (!tok || tok.length < 32) {
    return { ok: false, status: 400, error: "Lien de réinitialisation invalide ou expiré." };
  }
  const store = loadStore();
  pruneTokens(store);
  const key = sha256(tok);
  const entry = store.tokens[key];
  if (!entry || entry.type !== "reset") {
    saveStore(store);
    return { ok: false, status: 400, error: "Lien de réinitialisation invalide ou expiré." };
  }
  const user = store.users[entry.email];
  if (!user) {
    delete store.tokens[key];
    saveStore(store);
    return { ok: false, status: 400, error: "Compte introuvable." };
  }

  const { salt, hash } = await hashPassword(newPassword);
  user.salt = salt;
  user.hash = hash;
  user.emailVerified = true;
  user.failedAttempts = 0;
  user.lockUntil = 0;
  user.updatedAt = new Date().toISOString();
  for (const [k, v] of Object.entries(store.tokens)) {
    if (v && v.type === "reset" && v.email === entry.email) delete store.tokens[k];
  }
  saveStore(store);
  return { ok: true, accountId: user.accountId, email: user.email };
}

module.exports = {
  MIN_PASS_LEN,
  getByAccountId,
  setPasswordForAuthenticated,
  registerLocal,
  verifyEmailToken,
  loginLocal,
  createResetToken,
  resetPasswordWithToken,
};
