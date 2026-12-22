const { CognitionEngine } = require("./cognition");
const { NtfyPrefsStore } = require("./core/ntfy-prefs");
const sandboxClient = require("./core/sandbox-client");
const nodePrefs = require("./core/node-prefs");
const localAuth = require("./core/local-auth");
const nodePool = require("./core/node-pool");
const nodeQueue = require("./core/node-queue");
const ntfyPrefs = new NtfyPrefsStore();
let QRCode = null;
try { QRCode = require("qrcode"); } catch (_) {}
const _ntfyTestCooldown = new Map();
const { publishResearchToArchive, resetOptionalMemory } = require("./archive-publisher");
// ========================================
// 1. IMPORTATIONS ET CONFIGURATION
// ========================================
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '.env') });
const express = require('express');
const fs = require('fs');
const csv = require('csv-parser');
const bcrypt = require('bcryptjs');
const fetch = require('node-fetch');
const nodemailer = require('nodemailer');
const crypto = require('crypto');
const { Parser } = require('json2csv');
const multer = require('multer');
const { v4: uuidv4 } = require('uuid');
const { exec } = require('child_process');
const FormData = require('form-data');
const upload = multer({ dest: 'uploads/' });

// DÉTECTEUR GLOBAL D'ERREURS ASYNCHRONES
process.on('unhandledRejection', (reason, promise) => {
  console.error('ERREUR ASYNCHONE NON GÉRÉE:', reason);
});

const app = express();
const PORT = process.env.PORT || 3000;

// Middleware
app.use(express.json({ limit: '2mb' }));
// === ALFRED SITE ACCESS GUARD ===
const ADMIN_EMAILS_LIST = String(process.env.ADMIN_GOOGLE_EMAILS || "dadd3n@gmail.com")
  .split(",")
  .map((e) => e.trim().toLowerCase())
  .filter(Boolean);

function isAdminSession(sess) {
  if (!sess) return false;
  if (sess.localAdmin === true) return true;
  if (sess.role === "admin" || (sess.user && sess.user.role === "admin")) return true;
  const email = String((sess.user && sess.user.email) || sess.email || "").trim().toLowerCase();
  return Boolean(email && ADMIN_EMAILS_LIST.includes(email));
}

function isValidLocalAdminRequest(req) {
  const configuredKey = String(process.env.LOCAL_ADMIN_KEY || "").trim();
  if (!configuredKey) return false;
  const rawIp = String(req.ip || (req.socket && req.socket.remoteAddress) || "").replace(/^::ffff:/, "");
  if (rawIp !== "127.0.0.1" && rawIp !== "::1") return false;
  const provided = String(req.headers["x-local-admin-key"] || "").trim();
  if (!provided) return false;
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(configuredKey, "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function hasOwnAiServer(sess) {
  if (!sess || !sess.user || typeof loadPairings !== "function") return false;
  const pairings = loadPairings();
  const users = pairings && pairings.users ? pairings.users : {};
  const rec = (sess.user.googleSub && users[sess.user.googleSub]) || null;
  const urlStr = rec && rec.aiServer && rec.aiServer.enabled ? rec.aiServer.tunnelUrl : "";
  if (!urlStr) return false;
  try {
    const host = new URL(urlStr).hostname.toLowerCase();
    return host !== "alfred-majordom.site" && host !== "www.alfred-majordom.site";
  } catch (_) {
    return false;
  }
}

const PUBLIC_AUTH_PATHS = new Set([
  "/api/auth/google",
  "/api/auth/google/callback",
  "/api/auth/logout",
  "/api/session/status",
  "/api/session/set-sid",
  "/api/session/logout",
  "/api/curiosity/common-contributions",
  "/api/curiosity/state",
  "/api/auth/local/login",
  "/api/auth/local/register",
  "/api/auth/local/verify",
  "/api/auth/local/forgot",
  "/api/auth/local/reset"
]);

const PUBLIC_GET_API_PATHS = new Set([
  "/api/news",
  "/api/initial-data",
  "/api/article"
]);

const ACCOUNT_SELF_SERVICE_PATHS = new Set([
  "/api/me",
  "/api/me/profile",
  "/api/me/ai-server",
  "/api/me/devices/touch",
  "/api/me/secondary-memory/reset",
  "/api/me/node-prefs",
  "/api/me/link-token",
  "/api/session/pair-tunnel",
  "/api/interest",
  "/api/interest/ntfy",
  "/api/interest/ntfy/toggle",
  "/api/interest/ntfy/rotate",
  "/api/interest/ntfy/test",
  "/api/conversations",
  "/api/me/local-password",
  "/api/me/agent-token",
  "/api/pool/status"
]);

app.use((req, res, next) => {
  let sess = typeof getSessionFromReq === "function" ? getSessionFromReq(req) : null;
  if (!sess && isValidLocalAdminRequest(req)) {
    sess = { localAdmin: true, user: { id: "local-admin", email: "local-admin@localhost", role: "admin" } };
  }
  const isAdmin = isAdminSession(sess);
  req.alfredSession = sess || null;
  req.alfredIsAdmin = isAdmin;

  const p = req.path || "/";

  // Bloquer fichiers cachés, .bak et generated_files pour les non-admins
  if (!isAdmin) {
    if (p === "/generated_files" || p.startsWith("/generated_files/")) {
      return res.status(403).send("Accès réservé à l'administrateur.");
    }
    if (/\.bak([.\-_]|$)/i.test(p)) {
      return res.status(404).send("Introuvable.");
    }
    if (/\/\./.test(p) && !p.startsWith("/.well-known/")) {
      return res.status(404).send("Introuvable.");
    }
  }

  // Pages publiques, assets statiques et proxy /s (vérifié dans son handler)
  if (!p.startsWith("/api/")) {
    return next();
  }

  // Routes API publiques
  if (PUBLIC_AUTH_PATHS.has(p)) return next();
  if (req.method === "POST" && p === "/api/link/claim") return next();
  if (p === "/api/agent/heartbeat" || p === "/api/agent/config" || p === "/api/agent/poll" || p === "/api/agent/result") return next();
  if ((req.method === "GET" || req.method === "HEAD") && PUBLIC_GET_API_PATHS.has(p)) return next();
  if (req.method === "GET" && p === "/api/app-settings" && !isAdmin) {
    return res.json({ success: true, settings: {} });
  }

  // Tout le reste sous /api/* requiert une session valide
  if (!sess) {
    return res.status(401).json({ success: false, error: "Authentification Google requise." });
  }

  // Admin : accès complet
  if (isAdmin) return next();

  // Membre : uniquement ses propres routes isolées
  if (ACCOUNT_SELF_SERVICE_PATHS.has(p) || (req.method === "GET" && p.startsWith("/api/conversation/"))) {
    return next();
  }

  // Chat : membre autorisé uniquement avec son propre PC IA lié
  if (req.method === "POST" && p === "/api/query") {
    if (!hasOwnAiServer(sess)) {
      return res.status(403).json({
        success: false,
        error: "Pour protéger le serveur partagé, liez votre PC dans Paramètres → Mon PC & IA."
      });
    }
    return next();
  }

  // Fermé par défaut : réservé admin
  return res.status(403).json({ success: false, error: "Accès administrateur requis." });
});
// === END ALFRED SITE ACCESS GUARD ===

// Reverse-proxy éphémère vers la sandbox sur tv (/s/<slug>/)
const SANDBOX_UPSTREAM = process.env.SANDBOX_URL || 'http://100.107.131.95:4100';
// Pont API authentifié vers la sandbox sur tv (/api/sandbox/*)
app.use('/api/sandbox', async (req, res) => {
  const token = String(process.env.SANDBOX_TOKEN || '').trim();
  const slugRe = /^[a-z0-9][a-z0-9_-]{1,40}$/;

  if (req.method === 'GET' && req.path === '/health') {
    try {
      const r = await fetch(`${SANDBOX_UPSTREAM}/health`, { signal: AbortSignal.timeout(5000) });
      return res.status(r.status).json(await r.json());
    } catch (_) {
      return res.status(502).json({ ok: false, error: 'Sandbox indisponible' });
    }
  }

  if (!token) return res.status(503).json({ error: 'SANDBOX_TOKEN non configuré' });

  const forwardJson = async (method, targetPath, body, timeoutMs = 10000) => {
    try {
      const opts = {
        method,
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(timeoutMs),
      };
      if (body !== undefined) {
        opts.headers['Content-Type'] = 'application/json';
        opts.body = JSON.stringify(body);
      }
      const r = await fetch(`${SANDBOX_UPSTREAM}${targetPath}`, opts);
      const data = await r.json().catch(() => ({ error: 'Réponse invalide' }));
      return res.status(r.status).json(data);
    } catch (e) {
      const code = e && e.name === 'TimeoutError' ? 504 : 502;
      return res.status(code).json({ error: code === 504 ? 'Sandbox timeout' : 'Sandbox indisponible' });
    }
  };

  if (req.method === 'GET' && req.path === '/apps') {
    return forwardJson('GET', '/api/apps');
  }
  if (req.method === 'POST' && req.path === '/apps') {
    return forwardJson('POST', '/api/apps', req.body || {});
  }
  if (req.method === 'POST' && req.path === '/exec') {
    return forwardJson('POST', '/api/exec', req.body || {}, 35000);
  }

  const vm = req.path.match(/^\/apps\/([^/]+)\/visibility$/);
  if (req.method === 'PATCH' && vm) {
    if (!slugRe.test(vm[1])) return res.status(400).json({ error: 'Slug invalide' });
    return forwardJson('PATCH', `/api/apps/${vm[1]}/visibility`, req.body || {});
  }

  const bm = req.path.match(/^\/apps\/([^/]+)\/bundle$/);
  if (req.method === 'GET' && bm) {
    if (!slugRe.test(bm[1])) return res.status(400).json({ error: 'Slug invalide' });
    const target = new URL(`/api/apps/${bm[1]}/bundle`, SANDBOX_UPSTREAM);
    const httpMod = target.protocol === 'https:' ? require('https') : require('http');
    const upstream = httpMod.request(target, {
      method: 'GET',
      timeout: 15000,
      headers: { Authorization: `Bearer ${token}` },
    }, (upRes) => {
      const hdrs = { 'Cache-Control': 'no-store' };
      if (upRes.headers['content-type']) hdrs['Content-Type'] = upRes.headers['content-type'];
      if (upRes.headers['content-disposition']) hdrs['Content-Disposition'] = upRes.headers['content-disposition'];
      res.writeHead(upRes.statusCode || 502, hdrs);
      upRes.pipe(res);
    });
    upstream.on('timeout', () => { upstream.destroy(); if (!res.headersSent) res.status(504).json({ error: 'Sandbox timeout' }); });
    upstream.on('error', () => { if (!res.headersSent) res.status(502).json({ error: 'Sandbox indisponible' }); });
    return upstream.end();
  }

  const am = req.path.match(/^\/apps\/([^/]+)$/);
  if (am) {
    if (!slugRe.test(am[1])) return res.status(400).json({ error: 'Slug invalide' });
    if (req.method === 'GET') {
      const qs = req.query.content === '1' ? '?content=1' : '';
      return forwardJson('GET', `/api/apps/${am[1]}${qs}`);
    }
    if (req.method === 'DELETE') {
      return forwardJson('DELETE', `/api/apps/${am[1]}`);
    }
  }

  return res.status(404).json({ error: 'Route sandbox inconnue' });
});


app.use('/s', async (req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return res.status(405).json({ error: 'Méthode non autorisée' });
  }
  const cleanPath = req.url.split('?')[0];
  const m = cleanPath.match(/^\/([a-z0-9][a-z0-9_-]{1,40})(\/.*)?$/);
  if (!m) return res.status(400).send('Slug invalide');
  const slug = m[1];
  if (!m[2]) return res.redirect(302, `/s/${slug}/`);

  let isPublic = false;
  try {
    const metaRes = await fetch(`${SANDBOX_UPSTREAM}/meta/${slug}`, { signal: AbortSignal.timeout(3000) });
    if (metaRes.status === 404) return res.status(404).send('Sandbox introuvable ou expirée');
    if (metaRes.ok) {
      const meta = await metaRes.json();
      isPublic = meta && meta.visibility === 'public';
    }
  } catch (_) {
    return res.status(502).send('Sandbox indisponible');
  }

  if (!isPublic) {
    const sess = req.alfredSession || (typeof getSessionFromReq === 'function' ? getSessionFromReq(req) : null);
    if (!sess || (!req.alfredIsAdmin && !isAdminSession(sess))) {
      res.set({
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'X-Robots-Tag': 'noindex, nofollow',
      });
      return res.status(404).type('html').send(
        "<!doctype html><html lang='fr'><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'><title>404 — Sandbox indisponible</title></head>" +
        "<body style='background:#0f172a;color:#f8fafc;font-family:system-ui;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:16px;text-align:center;'>" +
        "<div style='max-width:380px;background:#1e293b;padding:24px;border-radius:12px;border:1px solid #334155;'>" +
        "<h2 style='margin:0 0 8px 0;'>Sandbox introuvable ou privée</h2>" +
        "<p style='margin:0 0 16px 0;color:#94a3b8;font-size:14px;'>Ce lien n'est pas public ou a expiré.</p>" +
        "<a href='/' style='display:inline-block;padding:9px 16px;border-radius:8px;background:#2563eb;color:#fff;text-decoration:none;font-weight:600;font-size:13px;'>Retour à Alfred</a>" +
        "</div></body></html>"
      );
    }
  }

  const target = new URL('/s' + req.url, SANDBOX_UPSTREAM);
  const httpMod = target.protocol === 'https:' ? require('https') : require('http');
  const upstream = httpMod.request(target, { method: req.method, timeout: 10000 }, (upRes) => {
    res.writeHead(upRes.statusCode || 502, {
      'Content-Type': upRes.headers['content-type'] || 'application/octet-stream',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    upRes.pipe(res);
  });
  upstream.on('timeout', () => { upstream.destroy(); if (!res.headersSent) res.status(504).send('Sandbox timeout'); });
  upstream.on('error', () => { if (!res.headersSent) res.status(502).send('Sandbox indisponible'); });
  upstream.end();
});

app.use(express.static(path.join(__dirname, 'public')));



// Configuration de Nodemailer
const transporter = nodemailer.createTransport({
    host: process.env.EMAIL_HOST,
    port: process.env.EMAIL_PORT,
    secure: false,
    auth: {
        user: process.env.EMAIL_USER,
        pass: process.env.EMAIL_PASS,
    },
    tls: {
        rejectUnauthorized: false
    }
});

// Constantes
const USERS_FILE_PATH = path.join(__dirname, 'data', 'users.csv');
const CHAT_HISTORY_PATH = path.join(__dirname, 'data', 'historique_chat.csv');
const SYSTEM_PROMPT_PATH = path.join(__dirname, 'data', 'system_prompt.txt');
const GENERATED_FILES_DIR = path.join(__dirname, 'public', 'generated_files');
const SALT_ROUNDS = 10;
const json2csvParser = new Parser({ header: true });
const inMemoryCache = {};


// ========================================
// 2. CONSTANTES ET TRADUCTIONS (Legacy)
// ========================================
const RESULT_TRANSLATIONS = {
    'french': {
        result: 'Résultat',
        entry: 'Entrée',
        score: 'Score',
        noResults: '❌ Aucun résultat trouvé',
        resultsFound: '✅ **{count} résultat(s) trouvé(s) pour "{prompt}":**',
        serviceLabel: 'Service',
        numberLabel: 'Numéro',
        noEmergencyNumberFound: 'ℹ️ Aucun numéro d\'urgence trouvé pour "{prompt}".',
        availableCountriesList: '✅ **Voici la liste des pays et villes disponibles :**',
        noResultsQuery: '❌ Aucun résultat trouvé',
        noMoreResults: '✅ Il n\'y a pas d\'autres résultats pour votre dernière recherche.',
        noPreviousQuery: 'ℹ️ Veuillez d\'abord effectuer une recherche avant de demander plus de résultats.',
        fuelixPrompt: '\n\nSouhaitez-vous que je lance une recherche sur internet pour approfondir ? (oui/non)',
        fuelixStart: '✅ Parfait, lancement du processus avec l\'IA FUELix.\nVeuillez patienter...',
    },
    'english': {
        result: 'Result',
        entry: 'Entry',
        score: 'Score',
        noResults: '❌ No result found',
        resultsFound: '✅ **{count} result(s) found for "{prompt}":**',
        serviceLabel: 'Service',
        numberLabel: 'Number',
        noEmergencyNumberFound: 'ℹ️ No emergency number found for "{prompt}".',
        availableCountriesList: '✅ **Here is the list of available countries and cities:**',
        noResultsQuery: '❌ Aucun résultat trouvé',
        noMoreResults: '✅ There are no more results for your last search.',
        noPreviousQuery: 'ℹ️ Please perform a search first before asking for more results.',
        fuelixPrompt: '\n\nWould you like me to perform an internet search for more details? (yes/non)',
        fuelixStart: '✅ Perfect, initiating the process with the FUELix AI.\nPlease wait...',
    }
};

// Algorithme de similarité de texte
function levenshtein(s1, s2) {
    s1 = s1.toLowerCase();
    s2 = s2.toLowerCase();
    const costs = [];
    for (let i = 0; i <= s1.length; i++) {
        let lastValue = i;
        for (let j = 0; j <= s2.length; j++) {
            if (i === 0) {
                costs[j] = j;
            } else {
                if (j > 0) {
                    let newValue = costs[j - 1];
                    if (s1.charAt(i - 1) !== s2.charAt(j - 1)) {
                        newValue = Math.min(Math.min(newValue, lastValue), costs[j]) + 1;
                    }
                    costs[j - 1] = lastValue;
                    lastValue = newValue;
                }
            }
        }
        if (i > 0) costs[s2.length] = lastValue;
    }
    return costs[s2.length];
}

// ========================================
// 3. FONCTIONS UTILITAIRES
// ========================================

function normalizeText(text) {
    if (!text) return '';
    return text.toLowerCase().normalize('NFD').replace(/[\u0000-\u001F\u007F-\u009F]/g, "").replace(/[\u0300-\u036f]/g, '').replace(/[^\w\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

function readCsvData(filePath) {
    return new Promise((resolve, reject) => {
        const data = [];
        if (!fs.existsSync(filePath)) {
            console.warn(`Le fichier ${filePath} est introuvable.`);
            return resolve([]);
        }
        fs.createReadStream(filePath)
            .pipe(csv({ headers: false }))
            .on('data', (row) => data.push(Object.values(row)))
            .on('end', () => resolve(data))
            .on('error', (error) => reject(error));
    });
}

function clearDirectory(directoryPath) {
    if (fs.existsSync(directoryPath)) {
        fs.readdir(directoryPath, (err, files) => {
            if (err) { console.error(`Erreur lecture dossier ${directoryPath}:`, err); return; }
            for (const file of files) {
                fs.unlink(path.join(directoryPath, file), unlinkErr => {
                    if (unlinkErr) console.error(`Erreur suppression fichier ${file}:`, unlinkErr);
                });
            }
        });
    } else {
        fs.mkdirSync(directoryPath, { recursive: true });
    }
}

async function generateImageFromPrompt(prompt) {
    const apiKey = process.env.STABILITY_API_KEY;
    if (!apiKey) {
        console.error("La clé API de Stability n'est pas configurée.");
        return { error: "Le service de génération d'images n'est pas configuré." };
    }

    console.log(`🎨 Lancement de la génération d'image pour : "${prompt}"`);

    const formData = new FormData();
    formData.append('prompt', prompt);
    formData.append('output_format', 'png');

    try {
        const response = await fetch(
            `https://api.stability.ai/v2beta/stable-image/generate/core`,
            {
                method: 'POST',
                headers: {
                    ...formData.getHeaders(),
                    'authorization': `Bearer ${apiKey}`,
                    'accept': 'image/*'
                },
                body: formData,
            }
        );

        if (!response.ok) {
            const errorText = await response.text();
            console.error("Erreur de l'API Stability:", errorText);
            return { error: `Erreur du service d'imagerie: ${errorText}` };
        }

        const imageBuffer = await response.buffer();
        const fileName = `${uuidv4()}.png`;
        const filePath = path.join(GENERATED_FILES_DIR, fileName);
        const fileUrl = `/generated_files/${fileName}`;

        fs.writeFileSync(filePath, imageBuffer);
        
        console.log(`✅ Image générée et sauvegardée : ${fileName}`);
        return { url: fileUrl };

    } catch (error) {
        console.error("Erreur dans generateImageFromPrompt:", error);
        return { error: "Impossible de contacter le service de génération d'images." };
    }
}

async function performInternetSearch(query) {
    console.log(`🔎 Lancement de la recherche internet pour : "${query}"`);
    const apiKey = process.env.SERPAPI_KEY;
    if (!apiKey) {
        return "ERREUR : La clé API pour le service de recherche n'est pas configurée.";
    }
    try {
        const response = await fetch(`https://serpapi.com/search.json?q=${encodeURIComponent(query)}&api_key=${apiKey}`);
        if (!response.ok) return "Le service de recherche a retourné une erreur.";
        const results = await response.json();
        if (results.answer_box) {
            return results.answer_box.snippet || results.answer_box.answer || "J'ai trouvé une réponse directe.";
        }
        if (results.organic_results && results.organic_results.length > 0) {
            return results.organic_results.slice(0, 3).map(r => `Titre: ${r.title}\nExtrait: ${r.snippet}`).join('\n\n');
        }
        return "Aucun résultat pertinent trouvé sur internet.";
    } catch (error) {
        console.error("Erreur dans performInternetSearch:", error);
        return "Le service de recherche internet est indisponible.";
    }
}

// ========================================
// 4. NOUVELLE LOGIQUE RAG & AUTO-APPRENTISSAGE
// ========================================

async function queryLocalKnowledgeBase(query, category = null) {
    if (!HAS_EXPLICIT_BRAIN_URL) return "";
    try {
        const response = await fetch(`${BRAIN_URL}/execute_mission`, {
            signal: global.activeQueryAbort ? global.activeQueryAbort.signal : undefined,
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                mission_id: `rag-${Date.now()}`,
                objectif_global: query,
                cible_precise: category ? `Catégorie: ${category} - ${query}` : query,
                outils_suggeres: ["rag_local"]
            }),
            timeout: 120000
        });
        if (!response.ok) return "";
        const data = await response.json();
        return (data.decouvertes || []).map(d => `[${d.source}] ${d.contenu_brut}`).join("\n\n");
    } catch (error) {
        console.error("[Gervais RAG] Erreur:", error.message);
        return "";
    }
}

async function directWikipediaSearch(query) {
    const cleanQuery = String(query || "").replace(/[^\p{L}\p{N}\s-]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 120);
    if (!cleanQuery) return "";
    const langs = ["fr", "en"];
    const blocks = [];
    for (const lang of langs) {
        try {
            const url = `https://${lang}.wikipedia.org/w/api.php?action=query&list=search&srlimit=3&format=json&srsearch=${encodeURIComponent(cleanQuery)}`;
            const r = await fetch(url, {
                timeout: 10000,
                headers: { "User-Agent": "AlfredMajorDOM/1.0 (contact@alfred-majordom.site)" }
            });
            if (!r.ok) continue;
            const j = await r.json();
            const hits = j?.query?.search || [];
            for (const h of hits) {
                const snippet = String(h.snippet || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
                if (h.title && snippet) {
                    blocks.push(`Source: Wikipédia (${lang}) — ${h.title}\nExtrait: ${snippet}`);
                }
            }
            if (blocks.length >= 3) break;
        } catch (_) {}
    }
    return blocks.join("\n\n---\n\n");
}

async function directDuckDuckGoHtmlSearch(query) {
    try {
        const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
        const r = await fetch(url, {
            timeout: 12000,
            headers: {
                "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
                "Accept-Language": "fr-CA,fr;q=0.9,en;q=0.8"
            }
        });
        if (r.status !== 200) return "";
        const html = await r.text();
        if (/anomaly|challenge-form/i.test(html) && !html.includes('result__a')) return "";
        const decodeEntities = (s) => s
            .replace(/&amp;/g, "&")
            .replace(/&lt;/g, "<")
            .replace(/&gt;/g, ">")
            .replace(/&quot;/g, '"')
            .replace(/&#x27;/g, "'")
            .replace(/<[^>]+>/g, " ")
            .replace(/\s+/g, " ")
            .trim();

        const snippets = [];
        const snippetRegex = /class="result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>/gi;
        const titleRegex = /class="result__a"[^>]*>([\s\S]*?)<\/a>/gi;
        const titles = [];
        let tm;
        while ((tm = titleRegex.exec(html)) !== null && titles.length < 5) {
            const t = decodeEntities(tm[1]);
            if (t) titles.push(t);
        }
        let sm;
        let idx = 0;
        while ((sm = snippetRegex.exec(html)) !== null && snippets.length < 5) {
            const s = decodeEntities(sm[1]);
            if (s) {
                const title = titles[idx] ? `Titre: ${titles[idx]}\n` : "";
                snippets.push(`Source: DuckDuckGo Web\n${title}Extrait: ${s}`);
                idx++;
            }
        }
        return snippets.join("\n\n---\n\n");
    } catch (_) {
        return "";
    }
}

async function directGeminiFallback(query) {
    const apiKey = (process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim()) || (process.env.GOOGLE_API_KEY && process.env.GOOGLE_API_KEY.trim()) || "";
    if (!apiKey) return "";
    try {
        const model = (process.env.GEMINI_MODEL && process.env.GEMINI_MODEL.trim()) || "gemini-3.8-flash";
        const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
        const r = await fetch(endpoint, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                contents: [{
                    parts: [{
                        text: `Fournis des informations factuelles, précises et concises pour répondre à la requête suivante (contexte Québec / francophone si pertinent) : ${query}`
                    }]
                }]
            }),
            timeout: 20000
        });
        if (!r.ok) return "";
        const data = await r.json();
        const text = data?.candidates?.[0]?.content?.parts?.map(p => p.text || "").join("").trim();
        return text ? `Source: Gemini (${model})\n${text}` : "";
    } catch (_) {
        return "";
    }
}

async function performAutoWebSearch(query, options = {}) {
    const sxUrl = (process.env.SEARXNG_URL || "").trim();
    if (sxUrl) {
        try {
            const { searchWebWithSearxng } = require("./core/web-search");
            const excludeUrls = options.seenUrls instanceof Set ? Array.from(options.seenUrls) : [];
            const sx = await searchWebWithSearxng(query, { baseUrl: sxUrl, excludeUrls, extractQuery: options.extractQuery || query });
            if (sx && sx.ok) {
                if (options.seenUrls instanceof Set && Array.isArray(sx.fetchedUrls)) {
                    for (const u of sx.fetchedUrls) options.seenUrls.add(u);
                }
                console.log(`[SEARXNG] "${query}" -> ${sx.resultCount} résultats, ${sx.pagesFetched} page(s) lue(s), ${sx.text.length} chars`);
                return sx.text;
            }
        } catch (error) {
            console.error("[SearXNG] Erreur:", error.message);
        }
    }
    if (HAS_EXPLICIT_BRAIN_URL) try {
        const response = await fetch(`${BRAIN_URL}/execute_mission`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                mission_id: `web-${Date.now()}`,
                objectif_global: query,
                cible_precise: query,
                outils_suggeres: ["rag_local", "web_search", "api_gemini"]
            }),
            timeout: 120000
        });
        if (response.ok) {
            const data = await response.json();
            const out = (data.decouvertes || []).map(d => `Source: ${d.source}\n${d.contenu_brut}`).join("\n\n---\n\n");
            if (out && out.trim()) return out;
        }
    } catch (error) {
        console.error("[Gervais Web] Erreur:", error.message);
    }
    const webResults = (await directWikipediaSearch(query)) || (await directDuckDuckGoHtmlSearch(query));
    if (webResults && webResults.trim()) return webResults;
    if (process.env.ALLOW_GEMINI_PARAMETRIC_FALLBACK === "1") {
        return await directGeminiFallback(query);
    }
    return "";
}

/**
 * Apprentissage évolutif
 */
async function saveSynthesisToKnowledgeBase(prompt, synthesizedResponse) {
    try {
        // Anti-pollution : Si la réponse contient un refus, on NE SAUVEGARDE PAS
        const isRefusal = /désolé|pas accès|en tant qu'ia|ne dispose pas|pas en mesure|n'a pas pu être vérifié|impossible de vérifier|n'ai pas trouvé explicitement/i.test(synthesizedResponse);
        if (isRefusal) {
            console.log("🛑 [Apprentissage] Réponse de refus détectée. Sauvegarde annulée pour éviter de polluer la mémoire.");
            return;
        }

        const cleanSlug = normalizeText(prompt)
            .substring(0, 35)
            .trim()
            .replace(/\s+/g, '_');
            
        const fileName = `synth_${cleanSlug}.txt`;
        const saveDirectory = path.join(__dirname, 'documents', 'memoire_alfred');
        const savedFilePath = path.join(saveDirectory, fileName);

        if (!fs.existsSync(saveDirectory)) {
            fs.mkdirSync(saveDirectory, { recursive: true });
        }

        fs.writeFileSync(savedFilePath, `Question : ${prompt}\n\nSynthèse :\n${synthesizedResponse}`, 'utf-8');
        try {
            const archiveRes = await publishResearchToArchive({
                title: String(prompt || "").trim().slice(0, 120),
                query: prompt,
                content: synthesizedResponse,
                tags: ["memoire_alfred", "auto_apprentissage"],
                brainUrl: typeof BRAIN_URL !== "undefined" ? BRAIN_URL : ""
            });
            console.log(`📚 [Archives] Publié : ${archiveRes.fileName} (Gervais indexed: ${archiveRes.gervais.indexed})`);
        } catch (archiveErr) {
            console.error("⚠️ [Archives] Publication ignorée :", archiveErr.message);
        }
        const cleanBrainUrl = String(typeof BRAIN_URL !== "undefined" ? BRAIN_URL : "").trim().replace(/\/+$/, "");
        if (!/^https?:\/\//i.test(cleanBrainUrl)) {
            return;
        }
        console.log(`🧠 [Apprentissage] Mise à jour de la mémoire : ${fileName}...`);

        const response = await fetch(`${cleanBrainUrl}/archive_knowledge`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                sujet: prompt,
                synthese_validee: synthesizedResponse,
                tags: ["memoire_alfred", "auto_apprentissage"]
            })
        });

        if (!response.ok) {
            const errData = await response.json();
            throw new Error(errData.detail || "Erreur d'indexation HTTP " + response.status);
        }

        console.log(`✅ [Apprentissage] Synthèse '${fileName}' actualisée dans l'index sans doublon !`);

    } catch (error) {
        console.error("❌ [Apprentissage] Échec de la sauvegarde de la synthèse :", error.message);
    }
}

// ========================================
// 5. LOGIQUE DE RECHERCHE (Legacy)
// ========================================
const BILINGUAL_MAP = {
    'afghanistan': 'afghanistan', 'afrique du sud': 'south africa', 'albanie': 'albania', 'algerie': 'algeria',
    'allemagne': 'germany', 'andorre': 'andorra', 'angola': 'angola', 'antigua et barbuda': 'antigua and barbuda',
    'arabie saoudite': 'saudi arabia', 'argentine': 'argentina', 'armenie': 'armenia', 'australie': 'australia',
    'autriche': 'austria', 'azerbaidjan': 'azerbaijan', 'bahamas': 'bahamas', 'bahrein': 'bahrain',
    'bangladesh': 'bangladesh', 'barbade': 'barbados', 'beijing': 'pekin', 'belarus': 'bielorussie',
    'belgique': 'belgium', 'belgium': 'belgique', 'belize': 'belize', 'benin': 'benin', 'bhoutan': 'bhutan',
    'bielorussie': 'belarus', 'birmanie': 'myanmar', 'bolivie': 'bolivia', 'bosnie herzegovine': 'bosnia and herzegovina',
    'botswana': 'botswana', 'bresil': 'brazil', 'brazil': 'bresil', 'brunei': 'brunei', 'bulgarie': 'bulgaria',
    'burkina faso': 'burkina faso', 'burundi': 'burundi', 'cambodge': 'cambodia', 'cameroun': 'cameroon',
    'canada': 'canada', 'cap vert': 'cape verde', 'central african republic': 'republique centrafricaine', 'chili': 'chile',
    'chine': 'china', 'china': 'chine', 'chypre': 'cyprus', 'colombie': 'colombia', 'comores': 'comoros',
    'congo': 'congo', 'coree du nord': 'north korea', 'coree du sud': 'south korea', 'costa rica': 'costa rica',
    'cote d\'ivoire': 'ivory coast', 'croatie': 'croatia', 'cuba': 'cuba', 'cyprus': 'chypre',
    'czech republic': 'republique tcheque', 'danemark': 'denmark', 'denmark': 'danemark', 'djibouti': 'djibouti',
    'dominique': 'dominica', 'egypte': 'egypt', 'egypt': 'egypte', 'emirats arabes unis': 'united arab emirates',
    'equateur': 'ecuador', 'erythree': 'eritrea', 'espagne': 'spain', 'estonie': 'estonia', 'eswatini': 'eswatini',
    'etats unis': 'united states', 'ethiopie': 'ethiopia', 'fidji': 'fiji', 'finlande': 'finland', 'france': 'france',
    'gabon': 'gabon', 'gambie': 'gambia', 'georgie': 'georgia', 'germany': 'allemagne', 'ghana': 'ghana',
    'grece': 'greece', 'grenade': 'grenada', 'guatemala': 'guatemala', 'guinee': 'guinea',
    'guinee bissau': 'guinea-bissau', 'guinee equatoriale': 'equatorial guinea', 'guyana': 'guyana',
    'haiti': 'haiti', 'honduras': 'honduras', 'hongrie': 'hungary', 'iles cook': 'cook islands',
    'iles marshall': 'marshall islands', 'iles salomon': 'solomon islands', 'inde': 'india', 'india': 'inde',
    'indonesie': 'indonesia', 'irak': 'iraq', 'iran': 'iran', 'irlande': 'ireland', 'ireland': 'irlande',
    'islande': 'iceland', 'israel': 'israel', 'italie': 'italy', 'ivory coast': 'cote d\'ivoire', 'jamaique': 'jamaica',
    'japon': 'japan', 'japan': 'japon', 'jordanie': 'jordan', 'kazakhstan': 'kazakhstan', 'kenya': 'kenya',
    'kirghizistan': 'kyrgyzstan', 'kiribati': 'kiribati', 'koweit': 'kuwait', 'laos': 'laos', 'lesotho': 'lesotho',
    'lettonie': 'latvia', 'lebanon': 'liban', 'liban': 'lebanon', 'liberia': 'liberia', 'libye': 'libya',
    'liechtenstein': 'liechtenstein', 'lithuania': 'lituanie', 'lituanie': 'lithuania', 'london': 'londres',
    'londres': 'london', 'luxembourg': 'luxembourg', 'macedoine du nord': 'north macedonia', 'madagascar': 'madagascar',
    'malaisie': 'malaysia', 'malawi': 'malawi', 'maldives': 'maldives', 'mali': 'mali', 'malte': 'malta',
    'maroc': 'morocco', 'maurice': 'mauritius', 'mauritius': 'maurice', 'mauritanie': 'mauritania',
    'mexico': 'mexique', 'mexique': 'mexico', 'micronesie': 'micronesia', 'moldavie': 'moldova', 'monaco': 'monaco',
    'mongolie': 'mongolia', 'montenegro': 'montenegro', 'morocco': 'maroc', 'mozambique': 'mozambique',
    'myanmar': 'birmanie', 'namibie': 'namibia', 'nauru': 'nauru', 'nepal': 'nepal', 'netherlands': 'pays bas',
    'new zealand': 'nouvelle zelande', 'nicaragua': 'nicaragua', 'niger': 'niger', 'nigeria': 'nigeria',
    'norvege': 'norway', 'north korea': 'coree du nord', 'nouvelle zelande': 'new zealand', 'oman': 'oman',
    'ouganda': 'uganda', 'ouzbekistan': 'uzbekistan', 'pakistan': 'pakistan', 'palaos': 'palau',
    'panama': 'panama', 'papouasie nouvelle guinee': 'papua new guinea', 'paraguay': 'paraguay',
    'pays bas': 'netherlands', 'pekin': 'beijing', 'perou': 'peru', 'philippines': 'philippines',
    'pologne': 'poland', 'poland': 'pologne', 'portugal': 'portugal', 'qatar': 'qatar',
    'republique centrafricaine': 'central african republic', 'republique dem. du congo': 'democratic republic of the congo',
    'republique dominicaine': 'dominican republic', 'republique tcheque': 'czech republic', 'roumanie': 'romania',
    'royaume uni': 'united kingdom', 'russie': 'russia', 'russia': 'russie', 'rwanda': 'rwanda',
    'saint kitts et nevis': 'saint kitts and nevis', 'saint marin': 'san marino',
    'saint vincent et les grenadines': 'saint vincent and the grenadines', 'sainte lucie': 'saint lucia',
    'salvador': 'el salvador', 'samoa': 'samoa', 'sao tome et principe': 'sao tome and principe',
    'senegal': 'senegal', 'serbie': 'serbia', 'seychelles': 'seychelles', 'sierra leone': 'sierra leone',
    'singapour': 'singapore', 'slovaquie': 'slovakia', 'slovenie': 'slovenia', 'somalie': 'somalia',
    'soudan': 'sudan', 'soudan du sud': 'south sudan', 'south africa': 'afrique du sud',
    'south korea': 'coree du sud', 'spain': 'espagne', 'sri lanka': 'sri lanka', 'suede': 'sweden',
    'suisse': 'switzerland', 'suriname': 'suriname', 'sweden': 'suede', 'switzerland': 'suisse',
    'syrie': 'syria', 'tadjikistan': 'tajikistan', 'taiwan': 'taiwan', 'tanzanie': 'tanzania',
    'tchad': 'chad', 'thailande': 'thailand', 'timor oriental': 'east timor', 'togo': 'togo',
    'tonga': 'tonga', 'trinite et tobago': 'trinidad and tobago', 'tunisie': 'tunisia',
    'turkmenistan': 'turkmenistan', 'turquie': 'turkey', 'turkey': 'turquie', 'tuvalu': 'tuvalu',
    'uk': 'royaume uni', 'ukraine': 'ukraine', 'united arab emirates': 'emirats arabes unis',
    'united kingdom': 'royaume uni', 'united states': 'etats unis', 'uruguay': 'uruguay', 'usa': 'etats unis',
    'vanuatu': 'vanuatu', 'vatican': 'vatican city', 'vatican city': 'vatican', 'venezuela': 'venezuela',
    'vietnam': 'vietnam', 'yemen': 'yemen', 'zambie': 'zambia', 'zimbabwe': 'zimbabwe'
};

async function processRepertoireSearch(prompt, language) {
    const normalizedPrompt = normalizeText(prompt);
    const langKey = (language === 'fr' || language === 'french') ? 'french' : 'english';
    const translations = RESULT_TRANSLATIONS[langKey];
    const data = await readCsvData(path.join(__dirname, 'data', 'Repertoire.csv'));
    if (!data.length) return `ℹ️ La base de données "Repertoire" est vide ou introuvable.`;
    const queryWords = normalizedPrompt.split(' ').filter(word => word.length > 0);
    if (queryWords.length === 0) return "ℹ️ Veuillez saisir un terme de recherche.";
    let scoredResults = [];
    data.forEach((row, index) => {
        if (index === 0) return;
        const [country, city, service, number] = row;
        if (!country && !city) return;
        const normCountry = normalizeText(country);
        const normCity = normalizeText(city);
        let score = 0;
        let allQueryWordsMatched = true;
        for (const qWord of queryWords) {
            let wordHasMatch = false;
            const termsToCheck = new Set([qWord, BILINGUAL_MAP[qWord]].filter(Boolean));
            for (const term of termsToCheck) {
                if (normCountry.includes(term) || normCity.includes(term)) {
                    wordHasMatch = true;
                    score += 50;
                }
            }
            if (!wordHasMatch) {
                allQueryWordsMatched = false;
                break;
            }
        }
        if (allQueryWordsMatched && score > 0) {
            scoredResults.push({ score, country, city, service, number });
        }
    });
    scoredResults.sort((a, b) => b.score - a.score);
    if (scoredResults.length === 0) {
        return translations.noEmergencyNumberFound.replace('{prompt}', prompt);
    }
    let response = translations.resultsFound.replace('{count}', scoredResults.length).replace('{prompt}', prompt) + '\n\n---\n\n';
    scoredResults.slice(0, 5).forEach(res => {
        response += `✅ **📍 ${res.country} - ${res.city}**<br>`;
        response += `**${translations.serviceLabel}:** ${res.service}<br>`;
        response += `**${translations.numberLabel}:** ${res.number}\n\n---\n\n`;
    });
    return response;
}

async function processOSJobAidSearch(prompt, language) {
    const normalizedPrompt = normalizeText(prompt);
    const langKey = (language === 'fr' || language === 'french') ? 'french' : 'english';
    const translations = RESULT_TRANSLATIONS[langKey];
    if (['plus', 'more'].includes(normalizedPrompt) && inMemoryCache.osJobAidState) {
        const state = inMemoryCache.osJobAidState;
        if (state.currentIndex >= state.results.length) return translations.noMoreResults;
        const nextResults = state.results.slice(state.currentIndex, state.currentIndex + 2);
        state.currentIndex += 2;
        return formatResults(nextResults, language, state.currentIndex - 1);
    }
    const data = await readCsvData(path.join(__dirname, 'data', 'Feuille 1.csv'));
    if (!data.length) return `ℹ️ La base de données "Feuille 1" est vide ou introuvable.`;
    const columnOffset = langKey === 'french' ? 0 : 4;
    const titleCol = columnOffset + 1, contentCol = columnOffset + 2;
    const queryWords = normalizedPrompt.split(' ').filter(w => w.length > 1);
    let scoredRows = [];
    data.forEach((row, index) => {
        if (index === 0) return;
        const title = row[titleCol] || '';
        const content = row[contentCol] || '';
        if (!title && !content) return;
        const htmlContent = `<strong>${title}</strong>` + (content ? `<br>${content.replace(/\n/g, '<br>')}` : '');
        const searchableText = normalizeText(`${title} ${content}`);
        let totalScore = 0;
        if (searchableText.includes(normalizedPrompt)) totalScore += 200;
        queryWords.forEach(word => { if (searchableText.includes(word)) totalScore += 50; });
        if (normalizeText(title).includes(normalizedPrompt)) totalScore += 75;
        if (totalScore > 60) scoredRows.push({ score: totalScore, htmlContent });
    });
    scoredRows.sort((a, b) => b.score - a.score);
    if (scoredRows.length === 0) return translations.noResults;
    inMemoryCache.osJobAidState = { results: scoredRows, currentIndex: 2 };
    const initialResults = scoredRows.slice(0, 2);
    return formatResults(initialResults, language);
}

function formatResults(results, language = 'fr', startIndex = 1) {
    const langKey = (language === 'fr' || language === 'french') ? 'french' : 'english';
    const translations = RESULT_TRANSLATIONS[langKey];
    return results.map((r, index) => {
        const resultNumber = startIndex + index;
        return `📌 <strong>${translations.result} ${resultNumber}</strong>\n⭐ ${translations.score}: ${r.score.toFixed(0)}\n\n${r.htmlContent}`;
    }).join('\n\n---\n\n');
}

async function processHelpdeskSearch(prompt, language) {
    const normalizedPrompt = normalizeText(prompt);
    const langKey = (language === 'fr' || language === 'french') ? 'french' : 'english';
    const data = await readCsvData(path.join(__dirname, 'data', 'Feuille 2.csv'));
    if (!data.length) return `ℹ️ La base de données "Feuille 2" est vide ou introuvable.`;
    const keywordCol = langKey === 'french' ? 4 : 10;
    const indexCol = langKey === 'french' ? 0 : 6;
    const helpdeskCol = langKey === 'french' ? 1 : 7;
    const infoCol = langKey === 'french' ? 2 : 8;
    const tamponCol = langKey === 'french' ? 3 : 9;
    const matchingResults = [];
    data.forEach((row, index) => {
        if (index === 0) return;
        const keywords = normalizeText(row[keywordCol] || '');
        if (keywords.includes(normalizedPrompt)) {
            let result = '';
            if (row[indexCol]) result += `<strong>${row[indexCol]}</strong><br>`;
            if (row[helpdeskCol]) result += `${row[helpdeskCol]}<br><br>`;
            if (row[infoCol]) result += `${row[infoCol]}<br><br>`;
            if (row[tamponCol]) result += row[tamponCol];
            if (result.trim()) matchingResults.push(result);
        }
    });
    if (matchingResults.length === 0) return `ℹ️ Aucun résultat trouvé pour "${prompt}".`;
    return matchingResults.join('\n\n---\n\n');
}

// Endpoint pour récupérer l'historique des documents mémorisés dans le manifeste MD5
app.get('/api/documents', (req, res) => {
    const manifestPath = path.join(__dirname, 'data', 'indexed_manifest.json');
    
    if (!fs.existsSync(manifestPath)) {
        return res.json({ success: true, documents: [] });
    }

    try {
        const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
        const docs = Object.entries(manifest).map(([filePath, info]) => {
            const fileName = path.basename(filePath);
            const relativePath = filePath.replace(/\\/g, '/');
            const categoryMatch = relativePath.match(/documents\/([^\/]+)\//);
            const category = categoryMatch ? categoryMatch[1] : 'général';

            return {
                fileName,
                category,
                rawDate: info.indexed_at || '',
                indexedAt: info.indexed_at ? new Date(info.indexed_at).toLocaleString('fr-FR') : 'N/A',
                nodesAdded: info.nodes_added || 'N/A'
            };
        });

        // Trier du plus récent au plus ancien en utilisant la date ISO brute
        docs.sort((a, b) => new Date(b.rawDate) - new Date(a.rawDate));
        res.json({ success: true, documents: docs });
    } catch (error) {
        console.error("Erreur lecture manifeste:", error);
        res.status(500).json({ success: false, message: "Impossible de lire le manifeste." });
    }
});

app.post('/api/upload-document', upload.single('document'), async (req, res) => {
    const { category } = req.body;
    const file = req.file;

    if (!file) return res.status(400).json({ success: false, message: "Fichier manquant." });

    const saveDirectory = path.join(__dirname, 'documents', category || 'general');
    const savedFilePath = path.join(saveDirectory, file.originalname);

    try {
        if (!fs.existsSync(saveDirectory)) fs.mkdirSync(saveDirectory, { recursive: true });
        fs.renameSync(file.path, savedFilePath);

        // 1. Réponse immédiate (libère le canal HTTP)
        res.json({ 
            success: true, 
            fileName: file.originalname,
            message: "Fichier téléversé. Traitement lancé." 
        });

        // 2. Traitement Python autonome en arrière-plan
        fetch(`${BRAIN_URL}/index-document`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ file_path: savedFilePath, category })
        }).then(async (brainRes) => {
            if (brainRes.ok) {
                console.log(`✅ [Async Index] '${file.originalname}' indexé par Alfred Brain !`);
            } else {
                console.error(`❌ [Async Index] Échec d'indexation pour '${file.originalname}'`);
            }
        }).catch(err => {
            console.error("❌ Erreur connexion Python :", err.message);
        });

    } catch (error) {
        console.error("Erreur de sauvegarde :", error);
        if (!res.headersSent) {
            res.status(500).json({ success: false, message: error.message });
        }
    }
});

async function isBrainReady() {
    try {
        const response = await fetch(`${BRAIN_URL}/health`, { timeout: 2000 });
        return response.ok;
    } catch (error) {
        return false;
    }
}

app.get('/api/brain-status', async (req, res) => {
    const ready = await isBrainReady();
    res.json({ ready, status: ready ? "ready" : "warming_up" });
});

app.get('/api/pipeline-matrix', (req, res) => {
    res.json(getPipelineMatrixSnapshot(ACTIVE_MODEL));
});


global.activeQueryStatusByConvo = global.activeQueryStatusByConvo || {};
function setConvoQueryStatus(convoId, statusObj) {
  const key = String(convoId || "__default__");
  if (!statusObj || !statusObj.running) {
    delete global.activeQueryStatusByConvo[key];
  } else {
    const enriched = attachTargetNodeToStatus(statusObj, "planning");
    global.activeQueryStatusByConvo[key] = { ...enriched, conversationId: convoId || null, updatedAt: Date.now() };
  }
  const allRunning = Object.values(global.activeQueryStatusByConvo).filter(s => s && s.running);
  global.activeQueryStatus = allRunning.length > 0 ? allRunning[allRunning.length - 1] : { running: false, step: null, target_node: null, conversationId: null, updatedAt: Date.now() };
}
function getConvoQueryStatus(convoId) {
  const now = Date.now();
  for (const [k, v] of Object.entries(global.activeQueryStatusByConvo)) {
    if (!v || !v.running || (v.updatedAt && now - v.updatedAt > 90000)) {
      delete global.activeQueryStatusByConvo[k];
    }
  }
  if (convoId) {
    return global.activeQueryStatusByConvo[String(convoId)] || { running: false, step: null, conversationId: convoId, updatedAt: now };
  }
  const allRunning = Object.values(global.activeQueryStatusByConvo).filter(s => s && s.running);
  return allRunning.length > 0 ? allRunning[allRunning.length - 1] : { running: false, step: null, conversationId: null, updatedAt: now };
}

function setQueryStep(stepLabel) {
  const cur = global.activeQueryStatus;
  if (cur && cur.running) {
    setConvoQueryStatus(cur.conversationId, { ...cur, step: stepLabel });
  }
}

async function auditEpistemicWithGemini({ userPrompt, alfredDraft, alfredPlan, retrievedContext = "" }) {
    const cleanDraft = String(alfredDraft || "").replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
    if (!cleanDraft) {
        return { finalText: cleanDraft, auditedBy: "none", auditNote: "", curiositySeed: null };
    }

    if (String(userPrompt || "").trim().length < 18 && cleanDraft.length < 120) {
        return { finalText: cleanDraft, auditedBy: "bypass_short", auditNote: "Échange bref", curiositySeed: null };
    }

    const extractTag = (text, tag) => {
        const m = String(text || "").match(new RegExp(`<${tag}>([\\s\\S]*?)<\/${tag}>`, "i"));
        return m ? m[1].trim() : "";
    };

    const systemInstruction = `Tu es l'Auditeur Épistémique et Méta-Cognitif d'Alfred.
Ta mission est universelle et strictement agnostique du sujet.

À partir de la demande utilisateur, des sources réellement récupérées et du brouillon d'Alfred, tu dois :
1. VALIDATION ET RECTIFICATION (<validated_response>) :
   - Tolérance zéro envers l'hallucination : supprime ou corrige tout fait inventé (faux titres, fausses attributions d'auteurs, API/commandes inexistantes, chiffres ou citations fabriqués).
   - Respect des invariants : aucune entité ou prémisse de l'utilisateur ne doit être déformée ou réattribuée à tort.
   - Transparence épistémique : si la demande implique une source externe spécifique (catalogue local, inventaire privé, état temps réel) absente des [SOURCES RÉCUPÉRÉES], interdit de prétendre l'avoir vérifiée ; distingue clairement ce qui est certain de ce qui reste à vérifier.
   - Hiérarchie des sources et adresses : privilégie les fiches officielles de l'établissement/institution sur les pages d'événements ou d'annuaires tiers. N'attribue jamais une adresse de pied de page générique ou de boîte postale (ex. "Case postale", "C.P.") ni les coordonnées d'une activité tierce à la fiche d'un service ou d'une succursale.
   - Divergences et citations : si deux sources se contredisent sur un fait (ex. horaire différent pour un même jour), signale explicitement la divergence avec les numéros [n]. Préserve la section "Sources :" en ne conservant que les URL exactes effectivement présentes dans [SOURCES RÉCUPÉRÉES].
   - Profondeur et ton : relie logiquement chaque proposition aux critères réels de la demande, dans la langue de l'utilisateur, en conservant strictement son registre (tutoiement constant en français par défaut si le brouillon ou l'utilisateur tutoie) et le ton naturel, direct et concis d'Alfred (sans formule de lettre type "Cher/Chère", sans signature finale, ni mention de cet audit ou d'un brouillon).

2. ENSEMENCEMENT MÉTA-COGNITIF (<curiosity_question>) :
   - Formule UNE question ouverte profonde adressée à Alfred pour ses prochains cycles d'introspection autonome (temps libres), portant sur l'angle mort méthodologique ou conceptuel révélé par cette requête.

Réponds EXCLUSIVEMENT en utilisant ces 5 balises exactes :
<epistemic_audit>Diagnostic concis des corrections effectuées ou validation.</epistemic_audit>
<validated_response>Texte final complet, rigoureux et vérifié destiné à l'utilisateur.</validated_response>
<curiosity_domain>Domaine conceptuel concis (2 à 5 mots)</curiosity_domain>
<curiosity_question>Question ouverte profonde pour les temps libres d'Alfred ?</curiosity_question>
<mastery_score>4</mastery_score>`;

    const planSummary = alfredPlan ? JSON.stringify({
        sujet_principal: alfredPlan.sujet_principal,
        entites_invariantes: alfredPlan.entites_invariantes || [],
        action_requise: alfredPlan.action_requise || "CONVERSATION",
        variables_manquantes: alfredPlan.variables_manquantes || [],
        contraintes_ancrage: alfredPlan.contraintes_ancrage || [],
        frontiere_acces: alfredPlan.frontiere_acces || ""
    }) : "{}";

    const contextSnippet = retrievedContext && String(retrievedContext).trim()
        ? String(retrievedContext).slice(0, 12000)
        : "(Aucune donnée externe récupérée — seules les connaissances certaines sont autorisées)";

    const auditPrompt = `[DEMANDE UTILISATEUR]
${userPrompt}

[ANALYSE STRUCTURELLE INITIALE]
${planSummary}

[SOURCES RÉCUPÉRÉES (RAG / WEB)]
${contextSnippet}

[BROUILLON INITIAL D'ALFRED À AUDITER]
${cleanDraft}`;

    try {
        console.log(`[EPISTEMIC-AUDIT] Appel Gemini en cours (ctx=${contextSnippet.length}/${String(retrievedContext || "").length} chars)...`);
        const geminiFn = (typeof callGemini === "function")
            ? callGemini
            : require("./research-service").callGemini;

        const res = await geminiFn({
            prompt: auditPrompt,
            systemInstruction
        });

        console.log("[EPISTEMIC-AUDIT] Retour Gemini:", {
            ok: Boolean(res && res.ok),
            model: res && res.model,
            len: res && res.text ? res.text.length : 0,
            error: res && res.error ? String(res.error).slice(0, 120) : null
        });

        const rawText = res && res.ok && typeof res.text === "string" ? res.text.trim() : "";
        if (rawText) {
            const validated = extractTag(rawText, "validated_response") || rawText;
            const auditNote = extractTag(rawText, "epistemic_audit");
            const curDomain = extractTag(rawText, "curiosity_domain") || (alfredPlan && alfredPlan.sujet_principal) || "Épistémologie";
            const curQuestion = extractTag(rawText, "curiosity_question");
            const rawScore = Number(extractTag(rawText, "mastery_score"));
            const masteryScore = Number.isFinite(rawScore) && rawScore > 0 ? Math.max(1, Math.min(9, rawScore)) : 4;

            if (curQuestion) {
                console.log("[CURIOSITY-SEED] Graine extraite:", curDomain, "->", curQuestion.slice(0, 120));
            }

            return {
                finalText: validated,
                auditedBy: `gemini (${res.model || "api"})`,
                auditNote,
                curiositySeed: curQuestion ? {
                    domain: curDomain,
                    question: curQuestion,
                    masteryScore
                } : null
            };
        }
    } catch (err) {
        console.error("[EPISTEMIC-AUDIT] Repli local suite à erreur Gemini:", err.message);
    }

    try {
        const gervaisRes = await auditWithGervais(userPrompt, retrievedContext, cleanDraft);
        if (gervaisRes && gervaisRes.approved) {
            return { finalText: cleanDraft, auditedBy: "gervais_fallback", auditNote: "Approuvé par Gervais (repli)", curiositySeed: null };
        }
    } catch (_) {}

    return { finalText: cleanDraft, auditedBy: "raw_fallback", auditNote: "Sans audit externe disponible", curiositySeed: null };
}

async function auditWithGervais(userPrompt, context, alfredDraft) {
    const effectiveTarget = String(global.activeLlmTargetRole || process.env.ALFRED_LLM_TARGET || "both").trim().toLowerCase();
    if (effectiveTarget === "alfred") {
        return { approved: true, text: alfredDraft };
    }
    const OLLAMA_URL = GERVAIS_OLLAMA_URL;
    const GERVAIS_MODEL = resolveStageModel("evaluation", ACTIVE_MODEL, userPrompt);

    const systemPrompt = `Tu es Gervais, un vérificateur technique rigoureux.
    Analyse le brouillon d'Alfred et vérifie la logique, le code et l'exactitude des faits.
    
    Règles de rédaction :
    - Rédige ta critique EXCLUSIVEMENT dans la même langue que la question de l'utilisateur.
    - N'introduis aucun mot, idéogramme ou terme dans une autre langue.
    - Si le texte est correct, réponds UNIQUEMENT : [APPROUVÉ]
    - Si le texte contient des erreurs, énumère brièvement les corrections à apporter en texte brut.`;

    const userContent = `Question : ${userPrompt}\n\nBrouillon :\n${alfredDraft}`;

    try {
        const response = await fetch(`${OLLAMA_URL}/api/chat`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                model: GERVAIS_MODEL,
                messages: [
                    { role: 'system', content: systemPrompt },
                    { role: 'user', content: userContent }
                ],
                stream: false
            })
        });

        if (!response.ok) return { approved: true, text: alfredDraft };
        
        const data = await response.json();
        const rawContent = data.message.content || "";
        
        let cleanedContent = rawContent.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();

        if (cleanedContent.includes('{') && cleanedContent.includes('}')) {
            try {
                const parsed = JSON.parse(cleanedContent.substring(cleanedContent.indexOf('{'), cleanedContent.lastIndexOf('}') + 1));
                cleanedContent = parsed.description || parsed.content || parsed.feedback || cleanedContent;
            } catch(e) {
                cleanedContent = cleanedContent.replace(/[\{\}\[\]"]/g, '');
            }
        }

        if (cleanedContent.includes("[APPROUVÉ]")) {
            return { approved: true, text: alfredDraft };
        } else {
            return { approved: false, feedback: cleanedContent };
        }
    } catch (error) {
        console.error("⚠️ Erreur lors du contrôle qualité de Gervais:", error.message);
        return { approved: true, text: alfredDraft };
    }
}

// ========================================
// 6. ENDPOINTS API
// ========================================
app.all(["/api/login", "/api/register"], (req, res) => {
  res.status(410).json({ success: false, error: "Connexion basique retirée : utilisez /api/auth/google." });
});

app.get('/api/verify-email', async (req, res) => {
    try {
        const { token } = req.query;
        if (!token) {
            return res.status(400).send('<h1>Erreur</h1><p>Jeton de vérification manquant.</p>');
        }
        let users = [];
        if (fs.existsSync(USERS_FILE_PATH)) {
            await new Promise((resolve, reject) => {
                fs.createReadStream(USERS_FILE_PATH)
                    .pipe(csv())
                    .on('data', (row) => users.push(row))
                    .on('error', reject)
                    .on('end', resolve);
            });
        }
        const userIndex = users.findIndex(u => u.verificationToken === token && new Date(u.tokenExpires) > Date.now());
        if (userIndex === -1) {
            return res.status(400).send('<h1>Erreur</h1><p>Le lien de vérification est invalide ou a expiré.</p>');
        }
        users[userIndex].isVerified = 'true';
        users[userIndex].verificationToken = '';
        users[userIndex].tokenExpires = '';
        fs.writeFileSync(USERS_FILE_PATH, new Parser({ header: true }).parse(users));
        res.send('<h1>Compte activé !</h1><p>Votre compte a été activé avec succès. Vous pouvez maintenant fermer cette page et vous connecter.</p>');
    } catch (error) {
        console.error("Erreur critique dans /api/verify-email:", error);
        res.status(500).send('<h1>Erreur Serveur</h1><p>Une erreur critique est survenue. Veuillez réessayer.</p>');
    }
});

app.post('/api/resend-verification', async (req, res) => {
    const { email } = req.body;
    if (!email) return res.status(400).json({ message: "Adresse e-mail requise." });
    let users = [];
    if (fs.existsSync(USERS_FILE_PATH)) {
        await new Promise(resolve => {
            fs.createReadStream(USERS_FILE_PATH).pipe(csv()).on('data', (row) => users.push(row)).on('end', resolve);
        });
    }
    const userIndex = users.findIndex(u => u.email === email);
    if (userIndex === -1) return res.status(404).json({ message: "Cet utilisateur n'existe pas." });
    if (users[userIndex].isVerified === 'true') return res.status(400).json({ message: "Ce compte est déjà vérifié." });
    try {
        const verificationToken = crypto.randomBytes(32).toString('hex');
        const tokenExpires = new Date(Date.now() + 3600000).toISOString();
        users[userIndex].verificationToken = verificationToken;
        users[userIndex].tokenExpires = tokenExpires;
        fs.writeFileSync(USERS_FILE_PATH, new Parser({ header: true }).parse(users));
        const verificationUrl = `${process.env.SERVER_URL}/api/verify-email?token=${verificationToken}`;
        await transporter.sendMail({
            from: `"alfred - MajorDOM" <${process.env.EMAIL_USER}>`,
            to: email,
            subject: 'Activez votre compte alfred - MajorDOM (Nouvelle tentative)',
            html: `<h1>Veuillez réactiver votre compte</h1><p>Cliquez sur le nouveau lien ci-dessous pour activer votre compte :</p><a href="${verificationUrl}">Activer mon compte</a><p>Ce lien expirera dans une heure.</p>`,
        });
        res.json({ message: "E-mail de vérification renvoyé." });
    } catch (error) {
        console.error("Erreur lors du renvoi de l'e-mail:", error);
        res.status(500).json({ message: "Erreur du serveur lors du renvoi de l'e-mail." });
    }
});

app.get('/api/initial-data', async (req, res) => {
    const dataPath = path.join(__dirname, 'data');
    const parseLinksFile = (fileName) => new Promise((resolve) => {
        const filePath = path.join(dataPath, fileName);
        if (!fs.existsSync(filePath)) return resolve([]);
        const items = [];
        fs.createReadStream(filePath)
            .pipe(csv({ headers: false }))
            .on('data', (row) => {
                const rowArray = Object.values(row);
                const name = rowArray[0] ? rowArray[0].trim() : '';
                const url = rowArray[1] ? rowArray[1].trim() : '';
                const articleSource = rowArray[2] ? rowArray[2].trim() : null;
                if (name) {
                    if (articleSource && articleSource.endsWith('.csv')) {
                        items.push({ type: 'article', name: name, source: articleSource });
                    } else if (!url || ['titre', 'title'].includes(url.toLowerCase())) {
                        items.push({ type: 'title', name: name });
                    } else if (url.startsWith('http') || url.startsWith('/')) {
                        items.push({ type: 'link', name: name, url: url });
                    }
                }
            })
            .on('end', () => resolve(items));
    });
    const parseMessagesFile = () => new Promise((resolve) => {
        const filePath = path.join(dataPath, 'MESSAGES.csv');
        if (!fs.existsSync(filePath)) return resolve([]);
        const messages = [];
        fs.createReadStream(filePath)
            .pipe(csv({ headers: ['text', 'priority', 'active', 'date', 'home', 'oa', 'ccde', 'ffh', 'helpdesk'] }))
            .on('data', (row) => {
                if (row.active && (row.active.toLowerCase() === 'true' || row.active === '1') && row.text) {
                    messages.push({
                        text: row.text.trim(),
                        priority: row.priority ? row.priority.toLowerCase() : 'low',
                        date: row.date || null,
                        categories: { home: row.home === 'true', news: row.oa === 'true', meteo: row.ccde === 'true', esra: row.ffh === 'true', archives: row.helpdesk === 'true' }
                    });
                }
            })
            .on('end', () => resolve(messages));
    });
    try {
        const [homeLinks, newsLinks, ccdeLinks, ffhLinks, helpdeskLinks, messages] = await Promise.all([
            parseLinksFile('HOME.csv'), parseLinksFile('Actualités.csv'), parseLinksFile('Météo.csv'),
            parseLinksFile('ESRA.csv'), parseLinksFile('Archives.csv'), parseMessagesFile()
        ]);
        res.json({
            links: { categories: { HOME: { name: 'HOME', items: homeLinks }, Actualités: { name: 'Actualités', items: newsLinks }, Météo: { name: 'Météo', items: ccdeLinks }, ESRA: { name: 'ESRA', items: ffhLinks }, Archives: { name: 'Archives', items: helpdeskLinks } } },
            messages: messages
        });
    } catch (error) {
        console.error("Erreur lecture données initiales:", error);
        res.status(500).json({ error: true, message: "Erreur serveur lecture des fichiers." });
    }
});

app.get('/api/article', async (req, res) => {
    const fileName = typeof req.query.file === 'string' ? req.query.file.trim() : '';
    if (!fileName || fileName.includes('..') || fileName.includes('/') || fileName.includes('\\') || !/\.csv$/i.test(fileName)) {
        return res.status(400).json({ message: 'Nom de fichier invalide.' });
    }
    const articlesDir = path.resolve(__dirname, 'data', 'articles');
    const articlePath = path.resolve(articlesDir, fileName);
    if (!articlePath.startsWith(articlesDir + path.sep) || !fs.existsSync(articlePath)) {
        return res.status(404).json({ message: 'Article non trouvé.' });
    }
    const escHtml = (v) => String(v || '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
    try {
        const data = await readCsvData(articlePath);
        if (data.length < 2) throw new Error("Format CSV invalide.");
        const title = escHtml(data[0][0] || 'Sans titre');
        const content = escHtml(data[1][0] || '').replace(/\n/g, '<br>');
        const htmlContent = `<div class="article-view"><button class="article-back-btn" onclick="refreshAllData()">← Retour</button><h2 class="article-title">${title}</h2><div class="article-content"><p>${content}</p></div></div>`;
        res.json({ success: true, htmlContent });
    } catch (e) { res.status(500).json({ message: 'Erreur lecture article.' }); }
});

const { execFile } = require("child_process");
function queryGoogleNews(q) {
    return new Promise((resolve) => {
        const scriptPath = path.join(__dirname, "fetch_news.sh");
        execFile(scriptPath, ["--json", String(q || "Rimouski")], { timeout: 10000 }, (err, stdout) => {
            if (err) return resolve([]);
            try {
                const parsed = JSON.parse(String(stdout || "[]").trim());
                resolve(Array.isArray(parsed) ? parsed : []);
            } catch (_) {
                resolve([]);
            }
        });
    });
}
const NEWS_CACHE_TTL_MS = 10 * 60 * 1000;
const newsCache = new Map();
app.get('/api/news', async (req, res) => {
    const q = String(req.query.q || "Rimouski").trim();
    const now = Date.now();
    const cached = newsCache.get(q);
    if (cached && (now - cached.ts) < NEWS_CACHE_TTL_MS && Array.isArray(cached.articles) && cached.articles.length > 0) {
        return res.json({ success: true, query: q, articles: cached.articles, cached: true });
    }
    const articles = await queryGoogleNews(q);
    if (Array.isArray(articles) && articles.length > 0) {
        newsCache.set(q, { ts: now, articles });
        return res.json({ success: true, query: q, articles, cached: false });
    }
    if (cached && Array.isArray(cached.articles) && cached.articles.length > 0) {
        return res.json({ success: true, query: q, articles: cached.articles, cached: true, stale: true });
    }
    res.json({ success: true, query: q, articles: [], cached: false });
});

app.post('/api/feedback', (req, res) => {
    const { feedbackText } = req.body;
    if (!feedbackText) return res.status(400).json({ error: true, message: 'Le feedback ne peut être vide.' });
    const timestamp = new Date().toISOString();
    const csvLine = `"${timestamp}","${feedbackText.replace(/"/g, '""')}","Nouveau",""\n`;
    const feedbackPath = path.join(__dirname, 'data', 'feedback.csv');
    try {
        fs.appendFileSync(feedbackPath, csvLine);
        res.json({ success: true, message: 'Feedback enregistré.' });
    } catch (error) {
        res.status(500).json({ error: true, message: "Erreur serveur." });
    }
});

app.post('/api/repertoire', (req, res) => {
    const { country, city, service, number } = req.body;
    if (!country || !city || !service || !number) {
        return res.status(400).json({ error: true, message: 'Tous les champs sont requis.' });
    }
    const timestamp = new Date().toISOString();
    const csvLine = `"${country}","${city}","${service}","${number}","${timestamp}"\n`;
    const repertoirePath = path.join(__dirname, 'data', 'Repertoire.csv');
    try {
        const data = fs.readFileSync(repertoirePath, 'utf8');
        const lines = data.split('\n');
        const header = lines.shift();
        const updatedData = [header, csvLine.trim(), ...lines].join('\n');
        fs.writeFileSync(repertoirePath, updatedData);
        res.json({ success: true, message: 'Numéro ajouté.' });
    } catch (error) {
        res.status(500).json({ error: true, message: "Erreur serveur." });
    }
});

function escapeForPrompt(str) {
    if (!str) return '';
    return str.replace(/`/g, '\\`').replace(/\$/g, '\\$').replace(/\\/g, '\\\\');
}

function extractJsonFromString(text) {
    if (!text) return null;

    // 1. Purge impitoyable des blocs de réflexion <think> générés par les LLMs
    const cleanedText = text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();

    // 2. Recherche d'un bloc Markdown JSON
    const markdownMatch = cleanedText.match(/```json\s*([\s\S]*?)\s*```/i);
    if (markdownMatch && markdownMatch[1]) {
        return markdownMatch[1].trim();
    }

    // 3. Secours : on cherche la première et dernière accolade sur le texte nettoyé
    const firstBrace = cleanedText.indexOf('{');
    const lastBrace = cleanedText.lastIndexOf('}');

    if (firstBrace !== -1 && lastBrace > firstBrace) {
        return cleanedText.substring(firstBrace, lastBrace + 1).trim();
    }

    return null;
}


const LLAMA_SERVER_URL = process.env.OLLAMA_URL || "http://127.0.0.1:11434";
const GERVAIS_OLLAMA_URL = (process.env.GERVAIS_OLLAMA_URL && process.env.GERVAIS_OLLAMA_URL.trim()) || LLAMA_SERVER_URL;
const BRAIN_URL = (process.env.BRAIN_URL && process.env.BRAIN_URL.trim()) || (process.env.GERVAIS_URL && process.env.GERVAIS_URL.trim()) || "";
const HAS_EXPLICIT_BRAIN_URL = Boolean((process.env.BRAIN_URL && process.env.BRAIN_URL.trim()) || (process.env.GERVAIS_URL && process.env.GERVAIS_URL.trim()));
const ACTIVE_MODEL = process.env.OLLAMA_MODEL || "qwen2.5:7b";
const { resolveStageModel, resolveFallbackModels, attachTargetNodeToStatus, fetchChatWithModelFallback, getPipelineMatrixSnapshot, isCodeOrTechnicalPrompt } = require("./pipeline-router");

function getFormattedDate() {
    return new Date().toLocaleDateString('fr-FR', {
        weekday: 'long',
        year: 'numeric',
        month: 'long',
        day: 'numeric'
    });
}

function getLocalCatalog() {
    const manifestPath = path.join(__dirname, 'data', 'indexed_manifest.json');
    if (!fs.existsSync(manifestPath)) return "Aucun document local.";
    try {
        const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
        const files = Object.keys(manifest).map(fp => path.basename(fp));
        return files.length > 0 ? files.join(', ') : "Aucun document local.";
    } catch (e) {
        return "Erreur de lecture du catalogue.";
    }
}

async function runAlfredPlanner(userPrompt, conversationContext = "") {
    const plannerModel = resolveStageModel("planning", ACTIVE_MODEL, userPrompt);
    const currentYear = new Date().getFullYear();
    const localCatalog = getLocalCatalog(); // ON LIT LE MANIFESTE

    if (process.env.USE_REASONING_ENGINE === "1") {
        try {
            const { perceiveAndPlan } = require("./core/reasoning-engine");
            const r = await perceiveAndPlan({
                userPrompt,
                conversationContext,
                localCatalog,
                baseUrl: LLAMA_SERVER_URL,
                model: ACTIVE_MODEL
            });
            if (r && r.ok && r.perception) {
                const p = r.perception;
                const rawAction = p.strategie?.action || "CONVERSATION";
                const mappedAction = (rawAction === "WEB" || rawAction === "LOCAL" || rawAction === "CODE" || rawAction === "CLARIFIER") ? rawAction : "CONVERSATION";
                const queries = mappedAction === "WEB"
                    ? ((p.strategie?.hypotheses_recherche || []).length
                        ? p.strategie.hypotheses_recherche
                        : (p.epistemologie?.a_verifier || []).slice(0, 2))
                    : [];
                return {
                    sujet_principal: p.intention?.surface || userPrompt,
                    information_cible: p.intention?.profonde || userPrompt,
                    entites_invariantes: p.variables?.invariantes || [],
                    variables_manquantes: p.variables?.manquantes || [],
                    suivi: p.suivi || { operation: "NONE", thread_id: null, tache: "", horizon_temporel: "", rappel: "NON" },
                    contraintes_ancrage: p.variables?.contraintes || [],
                    frontiere_acces: p.epistemologie?.hors_acces || "aucune",
                    expansion_requise: (p.epistemologie?.a_verifier || []).slice(0, 4),
                    termes_optimaux: queries,
                    action_requise: mappedAction,
                    mode_raisonnement: p.intention?.mode_raisonnement || "ANALYTIQUE",
                    niveau_risque_hallucination: p.epistemologie?.niveau_risque_hallucination || "MOYEN",
                    faits_a_retenir: p.memoire?.faits_a_retenir || [],
                    deliberation: r.blueprint || null,
                    reasoning_meta: {
                        engine: "reasoning-engine-v3",
                        durationMs: r.durationMs,
                        model: r.model,
                        guardrailsTriggered: r.guardrailsTriggered || []
                    }
                };
            }
            console.warn("⚠️ reasoning-engine indisponible/invalide, repli sur le planner legacy.");
        } catch (err) {
            console.warn("⚠️ Erreur reasoning-engine, repli sur le planner legacy :", err.message);
        }
    }


    const systemPrompt = `Tu es Alfred, la Conscience et le Planificateur principal du système.
    Ton rôle est de comprendre la requête, d'identifier le contexte, d'anticiper les besoins et de décider de la stratégie.
    
    CATALOGUE LOCAL DISPONIBLE : [${localCatalog}]
    
    RÈGLES STRICTES :
    1. STRATÉGIE (ACTION_REQUISE) :
       - "CONVERSATION" : Pour le bavardage, les recommandations (livres, films, idées), les conseils, l'aide au code, la rédaction ou toute question résolvable par culture générale sans vérifier un fait précis en ligne.
       - "LOCAL" : Si la requête correspond au sujet d'un document listé dans le CATALOGUE LOCAL.
       - "WEB" : UNIQUEMENT si la requête exige une donnée factuelle récente, un horaire, un prix, une actualité ou un catalogue précis absent du CATALOGUE LOCAL.
    2. REQUÊTES (TERMES_OPTIMAUX) : Si "WEB", génère 1 à 2 requêtes très courtes (3 à 5 mots max, ex: ["catalogue bibliothèque Lisette-Morin Rimouski"]). Ne fusionne JAMAIS tous les goûts ou exemples de l'utilisateur dans une seule requête. Si "CONVERSATION", laisse [].
    3. DÉTAILS (EXPANSION_REQUISE) : Maximum 2 critères factuels simples et vérifiables sur une page web. Si "CONVERSATION", laisse [].
    
    4. EXTRACTION ÉPISTÉMIQUE UNIVERSELLE (quel que soit le domaine) :
       - "entites_invariantes" : Liste les noms propres, concepts, technologies, auteurs, titres ou axiomes fournis dans l'énoncé qu'il est strictement interdit d'altérer ou de réattribuer.
       - "contraintes_ancrage" : Liste les contraintes contextuelles (lieu, système, version, format, cadre temporel ou matériel) qui conditionnent la pertinence de la réponse.
       - "frontiere_acces" : Identifie toute donnée externe non présente dans la discussion (ex: état temps réel d'un inventaire tiers, système privé, mesure non fournie) qu'il ne faut jamais prétendre avoir vérifiée sans source explicite.

    Réponds EXCLUSIVEMENT avec ce format JSON strict :
    {
      "sujet_principal": "Le sujet exact",
      "information_cible": "Ce que l'utilisateur veut savoir",
      "entites_invariantes": ["Entité/Axiome 1", "Entité/Axiome 2"],
      "contraintes_ancrage": ["Contrainte 1"],
      "frontiere_acces": "Limite d'accès éventuelle ou 'aucune'",
      "expansion_requise": ["Détail 1", "Détail 2"],
      "termes_optimaux": ["expression complète 1", "expression complète 2"],
      "action_requise": "LOCAL", "WEB" ou "CONVERSATION"
    }`;

    let userContent = `[DATE ACTUELLE : ${getFormattedDate()}]\n`;
    if (conversationContext && conversationContext.trim().length > 0) {
        userContent += `=== HISTORIQUE DE LA DISCUSSION ===\n${conversationContext}\n===================================\n`;
    }
    userContent += `Demande de l'utilisateur : ${userPrompt}`;

    try {
        const response = await fetchChatWithModelFallback(`${GERVAIS_OLLAMA_URL}/v1/chat/completions`, "planning", ACTIVE_MODEL, userPrompt, {
            signal: global.activeQueryAbort ? global.activeQueryAbort.signal : undefined,
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        model: plannerModel, 
                        messages: [
                            { role: 'system', content: systemPrompt },
                            { role: 'user', content: userContent }
                        ],
                        temperature: 0.1, 
                        response_format: { type: "json_object" }, // Force la syntaxe JSON stricte
                        stream: false
                    })
                });

        if (!response.ok) throw new Error("API hors ligne");
        const data = await response.json();
        const content = data.choices[0].message.content || "{}";
        const cleanJson = extractJsonFromString(content) || content.substring(content.indexOf('{'), content.lastIndexOf('}') + 1);
        return JSON.parse(cleanJson);
        
    } catch (error) {
        console.error("⚠️ Erreur Alfred Planner:", error.message);
        return {
                    sujet_principal: userPrompt,
                    information_cible: userPrompt,
                    contexte_global: "Général",
                    expansion_requise: [],
                    termes_optimaux: [`${userPrompt} official ${currentYear}`],
                    action_requise: "WEB"
                };
    }
}

async function runGervaisRouter(userPrompt, conversationContext = "") {
    const routerModel = resolveStageModel("routing", ACTIVE_MODEL, userPrompt);
    const systemPrompt = `Tu es le routeur d'intention d'Alfred.

RÈGLE CRUCIALE DE SUIVI DE DISCUSSION :
Si la requête est une relance ou demande de précision, tu DOIS utiliser l'historique récent pour identifier le sujet principal et l'injecter explicitement dans les mots-clés.

DIRECTIVES DE MOTS-CLÉS :
- Génère 2 à 4 variantes de MOTS-CLÉS BRUTS ciblés.
- AUCUNE phrase complète, AUCUN mot de liaison, AUCUN point d'interrogation.

Format JSON strict :
{
  "is_conversational": false,
  "needs_rag": false,
  "needs_web": true,
  "search_queries": ["mots clés avec sujet complet 1", "mots clés avec sujet complet 2"],
  "reason": "Explication courte"
}`;

    let userContent = `[DATE : ${getFormattedDate()}]\n`;
    if (conversationContext && conversationContext.trim().length > 0) {
        userContent += `=== HISTORIQUE DE LA DISCUSSION ===\n${conversationContext}\n===================================\n`;
    }
    userContent += `Demande actuelle de l'utilisateur : ${userPrompt}`;

    try {
        const response = await fetchChatWithModelFallback(`${GERVAIS_OLLAMA_URL}/v1/chat/completions`, "routing", ACTIVE_MODEL, userPrompt, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                model: routerModel,
                messages: [
                    { role: 'system', content: systemPrompt },
                    { role: 'user', content: userContent }
                ],
                temperature: 0.0,
                stream: false
            })
        });

        if (!response.ok) throw new Error("API hors ligne"); // ou return {...} selon la fonction
                const data = await response.json();
                const content = data.choices[0].message.content || "{}";
                const cleanJson = extractJsonFromString(content) || content.substring(content.indexOf('{'), content.lastIndexOf('}') + 1);
                return JSON.parse(cleanJson);
                
    } catch (error) {
        return { is_conversational: false, needs_rag: true, needs_web: true, search_queries: [userPrompt] };
    }
}

async function evaluateSearchResult(alfredPlan, accumulatedContext, attemptedQueries = []) {
    const evalModel = resolveStageModel("evaluation", ACTIVE_MODEL, alfredPlan?.information_cible || "");
    const expansions = Array.isArray(alfredPlan?.expansion_requise) ? alfredPlan.expansion_requise.join(", ") : "Aucune";
    const triedQueriesStr = attemptedQueries.length > 0 ? attemptedQueries.join(" | ") : "Aucune";

    if (process.env.USE_REASONING_ENGINE === "1") {
        try {
            const { evaluateSearch } = require("./core/reasoning-engine");
            const r = await evaluateSearch({
                targetInfo: [alfredPlan?.sujet_principal, alfredPlan?.information_cible].filter(Boolean).join(" — "),
                entities: Array.isArray(alfredPlan?.entites_invariantes) ? alfredPlan.entites_invariantes : [],
                expansions: Array.isArray(alfredPlan?.expansion_requise) ? alfredPlan.expansion_requise : [],
                accumulatedContext,
                attemptedQueries,
                currentDate: getFormattedDate(),
                baseUrl: LLAMA_SERVER_URL,
                model: ACTIVE_MODEL,
                keepAlive: process.env.OLLAMA_KEEP_ALIVE || "30m"
            });
            if (r && r.ok) {
                console.log(`[EVAL-V3] ${r.durationMs}ms | sufficient=${r.is_sufficient} | next="${r.next_search_query}"`);
                return {
                    is_sufficient: r.is_sufficient,
                    reason: r.reason,
                    next_search_query: r.next_search_query,
                    eval_meta: {
                        engine: "reasoning-engine-v3",
                        durationMs: r.durationMs,
                        model: r.model,
                        guardrailsTriggered: r.guardrailsTriggered || []
                    }
                };
            }
            console.warn("⚠️ evaluateSearch V3 invalide, repli sur l'évaluateur legacy.");
        } catch (err) {
            console.warn("⚠️ Erreur evaluateSearch V3, repli sur l'évaluateur legacy :", err.message);
        }
    }

    const systemPrompt = `Tu es Gervais, l'évaluateur de données Web.
        Ton rôle est de vérifier si le texte extrait contient TOUTES les informations exigées par le planificateur.

        PLAN À VALIDER :
        - Information cible : ${alfredPlan?.information_cible || ""}
        - Détails satellites exigés : ${expansions}

        RÈGLES D'ÉVALUATION :
        1. "is_sufficient": true UNIQUEMENT si l'information cible ET les détails satellites majeurs sont présents.
        2. "next_search_query": Si c'est false, génère UNE SEULE expression de recherche très courte (max 4-5 mots) dans la langue la plus susceptible de trouver l'information manquante. Ne pose pas de question.
        3. Requêtes déjà essayées : [${triedQueriesStr}]. Propose une formulation différente si nécessaire.

        Format JSON strict :
        {
          "is_sufficient": true ou false,
          "reason": "Explication de ce qui manque exactement",
          "next_search_query": "mots clés optimisés"
        }`;

    const userContent = `[DATE ACTUELLE : ${getFormattedDate()}]\nTexte extrait :\n${String(accumulatedContext || "").substring(0, 3500)}`;

    try {
        const response = await fetchChatWithModelFallback(`${GERVAIS_OLLAMA_URL}/v1/chat/completions`, "evaluation", ACTIVE_MODEL, alfredPlan?.information_cible || "", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            signal: AbortSignal.timeout(90000),
            body: JSON.stringify({
                model: evalModel,
                messages: [
                    { role: "system", content: systemPrompt },
                    { role: "user", content: userContent }
                ],
                temperature: 0.0,
                response_format: { type: "json_object" },
                stream: false
            })
        });

        if (!response.ok) throw new Error("API hors ligne (" + response.status + ")");
        const data = await response.json();
        const content = data?.choices?.[0]?.message?.content || "{}";
        const startBrace = content.indexOf("{");
        const endBrace = content.lastIndexOf("}");
        const rawSlice = (startBrace !== -1 && endBrace > startBrace) ? content.substring(startBrace, endBrace + 1) : "";
        const cleanJson = extractJsonFromString(content) || rawSlice;
        if (!cleanJson) {
            throw new Error("Aucun JSON détecté: " + String(content).slice(0, 140));
        }
        const parsed = JSON.parse(cleanJson);
        return {
            is_sufficient: Boolean(parsed.is_sufficient),
            reason: typeof parsed.reason === "string" && parsed.reason.trim() ? parsed.reason.trim() : "Évaluation incomplète",
            next_search_query: typeof parsed.next_search_query === "string" ? parsed.next_search_query.trim() : ""
        };
    } catch (error) {
        console.error("[Évaluation Gervais] Repli activé:", error.message);
        const baseWords = String(alfredPlan?.information_cible || attemptedQueries[0] || "")
            .replace(/[^\p{L}\p{N}\s-]/gu, " ")
            .split(/\s+/)
            .filter(w => w.length > 3)
            .slice(0, 3);
        const fallbackQuery = baseWords.length ? baseWords.join(" ") : "";
        return {
            is_sufficient: false,
            reason: "Évaluation en mode repli (" + error.message + ")",
            next_search_query: fallbackQuery
        };
    }
}

/**
 * Gervais Auditor - Transmet le texte web brut directement à Alfred sans intermédiaire
 */
async function runGervaisAuditor(userPrompt, rawWebContext) {
    if (!rawWebContext || rawWebContext.trim().length === 0) return "";
    // Retour direct : Alfred analysera lui-même les sources web brutes
    return rawWebContext;
}

// ===================================================================
// ENDPOINT /api/query
// ===================================================================

app.post('/api/query', upload.array('files'), async (req, res) => {
    console.log(`[QUERY] Requête reçue pour selectedSheet: ${req.body.selectedSheet}`);

    let { prompt: originalPrompt, language, selectedSheet, userEmail, conversation_id, category } = req.body;
    if (!req.alfredIsAdmin && req.alfredSession && req.alfredSession.user && req.alfredSession.user.email) {
        userEmail = String(req.alfredSession.user.email).trim().toLowerCase();
    }
    const files = req.files || [];
    let prompt = originalPrompt;

    // --- PONT CONSCIENCE ACTIVE (TUNNELS + SPÉCULATION) ---
    if (typeof isAiPaused === "function" && isAiPaused()) {
        return res.json({
            success: false,
            paused: true,
            response: "⏸️ Alfred IA est actuellement en pause (stop-alfred). Utilisez start-alfred pour réactiver les tâches IA.",
            message: "Alfred IA est actuellement en pause."
        });
    }
    let cognitionSystemHint = "";
    if (typeof cognition !== "undefined" && originalPrompt && (!selectedSheet || selectedSheet === "alfred - MajorDOM")) {
        const cleanMsg = originalPrompt.trim();
        const uid = userEmail || "admin";

        const wokeEvent = cognition.handleIncomingChatMessage(cleanMsg, uid);
        if (wokeEvent && wokeEvent.thread) {
            const t = wokeEvent.thread;
            const prep = (t.predictedBranches || []).map((b, i) => `- Scénario ${i+1} (${b.predicted_user_reply}) : ${b.prepared_strategy}`).join("\n");
            cognitionSystemHint = `\n\n[CONSCIENCE ACTIVE - Tunnel "${t.title}" réveillé]\nQuestion posée précédemment : ${t.pendingQuestion || "Précision"}\nScénarios pré-calculés pendant l’attente :\n${prep || "Aucun"}\nIntègre immédiatement la réponse de l’utilisateur à cette préparation.`;
        } else if (cleanMsg.startsWith("/think ")) {
            const goal = cleanMsg.slice(7).trim();
            const newThr = cognition.createThread({ title: goal.slice(0, 42), goal, priority: 2, userId: uid, maxSteps: 5, sourceChat: true, conversationId: conversation_id || null });
            cognitionSystemHint = `\n\n[CONSCIENCE ACTIVE] Un tunnel autonome en arrière-plan (ID: ${newThr.id}) vient d’être lancé sur : "${goal}". Confirme-le brièvement et donne une première piste immédiate.`;
        } else if (cleanMsg.length > 90 && /(analyse|compare|planifie|approfondis|recherche|stratégie|architecture|étudie|prépare)/i.test(cleanMsg) && !cognition.listThreads().some(t => t.goal === cleanMsg && t.state !== "DONE")) {
            cognition.createThread({
                title: cleanMsg.slice(0, 42),
                goal: cleanMsg,
                priority: 4,
                userId: uid,
                maxSteps: 5,
                sourceChat: true,
                conversationId: conversation_id || null
            });
        }
    }
    // -------------------------------------------------------

    try {
        const isGuest = !userEmail;
        if (!conversation_id && !isGuest) {
            conversation_id = uuidv4();
        }

        // 1. TRAITEMENT DES FICHIERS EN PREMIER
        if (files.length > 0) {
            let fileContentStrings = [];
            if (selectedSheet === 'alfred - MajorDOM' || selectedSheet === 'code-analysis') {
                for (const file of files) {
                    try {
                        const content = fs.readFileSync(file.path, 'utf-8');
                        fs.unlinkSync(file.path);
                        fileContentStrings.push(`\n\n--- Contenu du fichier joint : ${file.originalname} ---\n${content}\n--- Fin du fichier ---`);
                    } catch (fileError) { 
                        console.error(`Erreur lors du traitement du fichier ${file.originalname}:`, fileError); 
                    }
                }
            }
            if (fileContentStrings.length > 0) {
                prompt += fileContentStrings.join('');
            }
        }

        // 2. SAUVEGARDE DANS LE CSV
        const historyFileExists = fs.existsSync(CHAT_HISTORY_PATH) && fs.statSync(CHAT_HISTORY_PATH).size > 0;
        if (!isGuest) {
            const userMessageRecord = {
                conversation_id,
                timestamp: new Date().toISOString(),
                user_email: userEmail,
                role: 'user',
                content: prompt
            };
            const parser = new Parser({ header: !historyFileExists });
            fs.appendFileSync(CHAT_HISTORY_PATH, parser.parse([userMessageRecord]) + '\n');
        }

         // ==========================================================
        // --- LOGIQUE DE STREAMING POUR 'alfred - MajorDOM' ---
        // ==========================================================
        if (selectedSheet === 'alfred - MajorDOM') {

            res.setHeader('Content-Type', 'text/event-stream');
            res.setHeader('Cache-Control', 'no-cache');
            res.setHeader('Connection', 'keep-alive');
            res.setHeader('X-Accel-Buffering', 'no');
            res.flushHeaders();

            const reqAbortController = new AbortController();
            global.activeQueryAbort = reqAbortController;
            res.on("close", () => {
                if (typeof keepAliveInterval !== "undefined" && keepAliveInterval) clearInterval(keepAliveInterval);
                if (global.activeQueryAbort === reqAbortController) global.activeQueryAbort = null;
            });
            setConvoQueryStatus(conversation_id, { running: true, step: "Initialisation de la requête..." });
            const sendSSE = (data) => {
                let payload = data;
                if (payload && typeof payload === "object") {
                    const enrichedStatus = attachTargetNodeToStatus({
                        running: true,
                        step: payload.content || payload.title || "",
                        target_node: payload.target_node || ""
                    }, payload.type === "debug" ? "evaluation" : "planning");
                    if (!payload.target_node) {
                        payload = { ...payload, target_node: enrichedStatus.target_node };
                    }
                    if (payload.type === "status_update" && payload.content) {
                        setConvoQueryStatus(conversation_id, {
                            running: true,
                            step: payload.content,
                            target_node: payload.target_node
                        });
                    }
                }
                res.write(`data: ${JSON.stringify(payload)}\n\n`);
            };

            const keepAliveInterval = setInterval(() => {
                try { res.write(': keepalive\n\n'); } catch (_) {}
                const curStatus = global.activeQueryStatusByConvo && global.activeQueryStatusByConvo[String(conversation_id)];
                if (curStatus && curStatus.running) {
                    curStatus.updatedAt = Date.now();
                    if (global.activeQueryStatus && String(global.activeQueryStatus.conversationId) === String(conversation_id)) {
                        global.activeQueryStatus.updatedAt = curStatus.updatedAt;
                    }
                }
            }, 3000);

            sendSSE({ type: 'conversation_id', id: conversation_id });

            const baseSystemPrompt = fs.existsSync(SYSTEM_PROMPT_PATH) ? fs.readFileSync(SYSTEM_PROMPT_PATH, 'utf-8') : 'Tu es Alfred, un assistant IA précis et serviable.';
            const languageDirective = "\n\nCONSIGNE DE COMPORTEMENT ET DE FORMAT : Tu interagis via une messagerie instantanée rapide. Rédige tes réponses de manière directe, fluide et conversationnelle. N'utilise des sections structurées (comme 'Sources') que si le plan t'a fourni des données réelles à citer. Priorise TOUJOURS les informations fournies dans le 'Contexte validé'. Si la réponse provient de documents locaux, cite la source. Si le contexte local est vide et que tu réponds grâce à tes connaissances générales, précise-le naturellement en début de réponse sans t'excuser. N'étale pas inutilement l'infrastructure interne ou le routage IA sauf lorsque l'utilisateur pose une question technique ou demande l'état du système. N'adresse JAMAIS la parole à 'Gervais' ni à 'Gérard' ni à un nom de module ou d'agent interne : ton seul interlocuteur dans le chat est l'utilisateur. Ne mentionne jamais d'échec de recherche interne ou de source hypothétique si aucune source réelle n'a été fournie.";
            
            const _sbxEnabled = Boolean(req.alfredIsAdmin) && (!selectedSheet || selectedSheet === "alfred - MajorDOM") && sandboxClient.isSandboxIntent(originalPrompt);
            const _sbxSystemHint = _sbxEnabled ? sandboxClient.SYSTEM_HINT : "";
            let messages = [{ role: 'system', content: baseSystemPrompt + languageDirective + cognitionSystemHint + _sbxSystemHint }];

            if (conversation_id && !isGuest && historyFileExists) {
                const historyReader = fs.createReadStream(CHAT_HISTORY_PATH).pipe(csv());
                for await (const row of historyReader) {
                    if (row.conversation_id === conversation_id) {
                        if (row.role === 'model' || (row.role === 'user' && row.content !== prompt)) {
                            messages.push({ role: row.role === 'model' ? 'assistant' : 'user', content: row.content });
                        }
                    }
                }
            }

            const sendDebug = (title, content) => {
                const textContent = typeof content === 'object' ? JSON.stringify(content, null, 2) : content;
                sendSSE({ type: 'debug', title: title, content: textContent });
            };

            // 0. ÉTAPE 0 : Analyse globale et Planification par Alfred
                        sendSSE({ type: 'status_update', content: "Alfred planifie la stratégie de recherche..." });
                        
                        let recentConversationContext = "";
                        if (messages.length > 1) {
                            const recentMessages = messages.slice(-4);
                            recentConversationContext = recentMessages
                                .map(m => `${m.role === 'user' ? 'Utilisateur' : 'Alfred'}: ${m.content.substring(0, 250)}`)
                                .join('\n');
                        }
            
                        curiosity.touchUserActivity();
                        const _activeInterestCtx = (typeof interest !== "undefined" && interest && typeof interest.formatContextForPlanner === "function")
                            ? interest.formatContextForPlanner(conversation_id)
                            : "";
                        if (_activeInterestCtx) {
                            recentConversationContext = _activeInterestCtx + "\n\n" + (recentConversationContext || "");
                        }
                        const selfAwareness = await resourceMonitor.buildSelfAwarenessPrompt();
                        recentConversationContext = selfAwareness + "\n\n" + (recentConversationContext || "");
                        const _epistemicRecall = await recallEpistemicSafe(originalPrompt);
                        if (_epistemicRecall.block) {
                            recentConversationContext = _epistemicRecall.block + "\n\n" + (recentConversationContext || "");
                        }
                        let _interestActionNote = "";
                        let _confirmedReminderInfo = null;
                        const alfredPlan = await runAlfredPlanner(originalPrompt, recentConversationContext);
                        let _extractCtx = originalPrompt;
                        if (alfredPlan) {
                            if (_epistemicRecall.block) alfredPlan._epistemicBlock = _epistemicRecall.block;
                            if (Array.isArray(alfredPlan.faits_a_retenir) && alfredPlan.faits_a_retenir.length > 0) {
                                rememberEpistemicBatchSafe(alfredPlan.faits_a_retenir, originalPrompt);
                            }
                            _extractCtx = [originalPrompt, ...(Array.isArray(alfredPlan.expansion_requise) ? alfredPlan.expansion_requise : [])].filter(Boolean).join(" ").trim();
                            const _s = alfredPlan.suivi || { operation: "NONE" };
                            const _ownerMeta = (typeof userEmail === "string" && userEmail.trim()) ? { ownerEmail: userEmail.trim().toLowerCase() } : {};
                            if (typeof interest !== "undefined" && interest && _s && _s.operation && _s.operation !== "NONE") {
                                try {
                                    if (_s.operation === "CREATE") {
                                        const _d = interest.upsertDraft({
                                            sessionId: conversation_id,
                                            summary: _s.tache || alfredPlan.sujet_principal || originalPrompt,
                                            rawUserText: originalPrompt,
                                            missingFields: alfredPlan.action_requise === "CLARIFIER" ? (alfredPlan.variables_manquantes || []) : [],
                                            horizonText: _s.horizon_temporel || "",
                                            meta: _ownerMeta
                                        });
                                        if (_d) {
                                            console.log(`[INTEREST DRAFT] ${_d.id} | horizon="${_d.horizonText || ""}" | manquants=${JSON.stringify(_d.missingFields || [])}`);
                                            if (_s.rappel === "CONFIRME") {
                                                const _resDate = typeof interest.resolveTriggerDate === "function"
                                                    ? interest.resolveTriggerDate(_s.horizon_temporel || "", originalPrompt)
                                                    : { iso: (_s.horizon_temporel && interest.inferTriggerDate(_s.horizon_temporel)) || interest.inferTriggerDate(originalPrompt), matchedText: _s.horizon_temporel || "" };
                                                const _c = interest.confirmReminder({
                                                    id: _d.id,
                                                    sessionId: conversation_id,
                                                    summary: _d.summary,
                                                    triggerAt: _resDate.iso,
                                                    horizonText: _resDate.matchedText || _s.horizon_temporel || "",
                                                    meta: _ownerMeta
                                                });
                                                if (_c) {
                                                    const _whenFr = new Date(_c.triggerAt).toLocaleString("fr-CA", { dateStyle: "full", timeStyle: "short" });
                                                    _confirmedReminderInfo = { id: _c.id, triggerAt: _c.triggerAt, whenFr: _whenFr, summary: _c.summary, usedDefaultDelay: Boolean(_c.meta?.usedDefaultDelay) };
                                                    console.log(`[INTEREST CONFIRMED] ${_c.id} -> ${_c.triggerAt} (horizon="${_c.horizonText || ""}", default=${Boolean(_c.meta?.usedDefaultDelay)})`);
                                                    _interestActionNote += `[ÉTAT RAPPEL : rappel confirmé et programmé (sortie ntfy prête) pour ${_whenFr} — tâche : "${_c.summary}". Mentionne OBLIGATOIREMENT cette date et cette heure exactes dans ta réponse.${_c.meta?.usedDefaultDelay ? " (Délai par défaut de 24 h : invite l'utilisateur à ajuster le moment si besoin.)" : ""}]\n\n`;
                                                }
                                            } else {
                                                _interestActionNote += `[ÉTAT RAPPEL : brouillon enregistré (statut awaiting_info, rappel NON armé) — tâche : "${_d.summary}". Ne prétends jamais qu'un rappel est déjà programmé ; propose simplement à l'utilisateur de confirmer s'il souhaite un rappel ntfy.]\n\n`;
                                            }
                                        }
                                    } else if (_s.operation === "UPDATE") {
                                        const _u = _s.thread_id
                                            ? interest.updateThread(_s.thread_id, {
                                                summary: _s.tache || undefined,
                                                missingFields: alfredPlan.action_requise === "CLARIFIER" ? (alfredPlan.variables_manquantes || []) : [],
                                                horizonText: _s.horizon_temporel || undefined
                                            })
                                            : interest.upsertDraft({
                                                sessionId: conversation_id,
                                                summary: _s.tache || originalPrompt,
                                                rawUserText: originalPrompt,
                                                missingFields: alfredPlan.action_requise === "CLARIFIER" ? (alfredPlan.variables_manquantes || []) : [],
                                                horizonText: _s.horizon_temporel || "",
                                                meta: _ownerMeta
                                            });
                                        if (_u) {
                                            console.log(`[INTEREST UPDATE] ${_u.id} | status=${_u.status}`);
                                            if (_u.status === "awaiting_info") {
                                                _interestActionNote += `[ÉTAT RAPPEL : fil "${_u.summary}" mis à jour (rappel toujours NON armé). Propose simplement un rappel ntfy si l'utilisateur le souhaite.]\n\n`;
                                            }
                                        }
                                    } else if (_s.operation === "CONFIRM") {
                                        const _resDate = typeof interest.resolveTriggerDate === "function"
                                            ? interest.resolveTriggerDate(_s.horizon_temporel || "", originalPrompt)
                                            : { iso: (_s.horizon_temporel && interest.inferTriggerDate(_s.horizon_temporel)) || interest.inferTriggerDate(originalPrompt), matchedText: _s.horizon_temporel || "" };
                                        const _c = interest.confirmReminder({
                                            id: _s.thread_id || null,
                                            sessionId: conversation_id,
                                            summary: _s.tache || "",
                                            triggerAt: _resDate.iso,
                                            horizonText: _resDate.matchedText || _s.horizon_temporel || "",
                                            meta: _ownerMeta
                                        });
                                        if (_c) {
                                            const _wConf = new Date(_c.triggerAt).toLocaleString("fr-CA", { dateStyle: "full", timeStyle: "short" });
                                            _confirmedReminderInfo = { id: _c.id, triggerAt: _c.triggerAt, whenFr: _wConf, summary: _c.summary, usedDefaultDelay: Boolean(_c.meta?.usedDefaultDelay) };
                                            console.log(`[INTEREST CONFIRMED] ${_c.id} -> ${_c.triggerAt} (horizon="${_c.horizonText || ""}", default=${Boolean(_c.meta?.usedDefaultDelay)})`);
                                            _interestActionNote += `[ÉTAT RAPPEL : rappel confirmé et programmé (sortie ntfy prête) pour ${_wConf} — tâche : "${_c.summary}". Mentionne OBLIGATOIREMENT cette date et cette heure exactes dans ta réponse (ne dis pas juste "bien programmé").${_c.meta?.usedDefaultDelay ? " (Délai par défaut de 24 h : invite l'utilisateur à ajuster le moment si besoin.)" : ""}]\n\n`;
                                        }
                                    } else if (_s.operation === "DISMISS") {
                                        const _activeList = interest.getActiveForSession(conversation_id, 1);
                                        const _targetId = _s.thread_id || (_activeList[0] ? _activeList[0].id : null);
                                        if (_targetId && interest.dismissThread(_targetId)) {
                                            console.log(`[INTEREST DISMISSED] ${_targetId}`);
                                            _interestActionNote += `[ÉTAT RAPPEL : le fil actif a été fermé/annulé à la demande de l'utilisateur.]\n\n`;
                                        }
                                    }
                                } catch (_intErr) {
                                    console.warn("[INTEREST HOOK] Erreur ignorée :", _intErr.message);
                                }
                            }
                            if (_epistemicRecall && _epistemicRecall.block && alfredPlan.action_requise !== "WEB" && alfredPlan.action_requise !== "CLARIFIER" && (alfredPlan.mode_raisonnement === "FACTUEL" || (_s && _s.operation && _s.operation !== "NONE"))) {
                                try {
                                    curiosity.recordCuriosityLeads(
                                        "Vérification mémoire locale",
                                        originalPrompt,
                                        [`Vérifier en temps libre que les infos connues sont toujours à jour : ${alfredPlan.sujet_principal || originalPrompt.slice(0, 80)}`],
                                        6,
                                        "Infos mémoire réutilisées — contrôle différé"
                                    );
                                    _interestActionNote += `[MÉMOIRE RÉUTILISÉE : précise brièvement que tu t'appuies sur les infos connues en mémoire (un contrôle de mise à jour est mis en file de curiosité pour tes temps libres) et laisse la porte ouverte si l'utilisateur parle d'un autre endroit.]\n\n`;
                                } catch (_curMemErr) {
                                    console.warn("[CURIOSITY-CHECK] Erreur ignorée :", _curMemErr.message);
                                }
                            }
                        }
                        const _skipCuriosity = Boolean(alfredPlan && (alfredPlan.action_requise === "CLARIFIER" || (alfredPlan.suivi && alfredPlan.suivi.operation && alfredPlan.suivi.operation !== "NONE")));
                        const curiosityCheck = _skipCuriosity
                            ? null
                            : await curiosity.assessActiveCuriosity(
                                originalPrompt,
                                recentConversationContext,
                                global.activeQueryAbort ? global.activeQueryAbort.signal : null
                            );
                        if (curiosityCheck && curiosityCheck.lacune_critique_immediate && alfredPlan.action_requise === "CONVERSATION") {
                            alfredPlan.action_requise = "WEB";
                            alfredPlan.termes_optimaux = [curiosityCheck.lacune_critique_immediate];
                        }
                        if (global.activeQueryAbort?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
                        sendDebug("0. Planification Globale (Alfred)", alfredPlan);
            
                        let localContext = "";
                        let rawWebContext = "";
                        let webSearchFailed = false;
                        let webSearchPartial = false;
            
                        // Sécurisation de la commande (fallback sur WEB si le JSON est malformé)
                                                    const action = alfredPlan.action_requise || "WEB";
                                        
                                                    if (action === "CONVERSATION") {
                                                        sendSSE({ type: 'status_update', content: "Réponse conversationnelle..." });
                                                        sendDebug("1. RAG & Web", "Aucune recherche requise selon le plan.");
                                                    } else if (action === "CLARIFIER") {
                                                        sendSSE({ type: 'status_update', content: "Précisions nécessaires..." });
                                                        sendDebug("1. RAG & Web", "Recherche suspendue : clarification requise (action=CLARIFIER).");
                                                    } else {
                                                    
                                                        // 1. ÉTAPE 1 : RAG Local
                                                        if (action === "LOCAL") {
                                                            let brainReady = await isBrainReady();
                                                            if (brainReady) {
                                                                sendSSE({ type: 'status_update', content: "Interrogation de la mémoire locale (RAG)..." });
                                                                const ragSearchTerm = `${originalPrompt} ${alfredPlan.sujet_principal}`.trim();
                                                                
                                                                const raw_context_json = await queryLocalKnowledgeBase(ragSearchTerm, category || null);
                                                                
                                                                if (raw_context_json && raw_context_json.length > 0 && raw_context_json !== "[]") {
                                                                    try {
                                                                        const nodes = JSON.parse(raw_context_json);
                                                                        if (nodes.length > 0) {
                                                                            localContext = nodes.map(node => `\n${node.content}`).join('\n\n');
                                                                        }
                                                                    } catch(e) {
                                                                        console.error("Erreur de parsing RAG:", e);
                                                                    }
                                                                }
                                                            }
                                                            sendDebug("1. RAG Local (Mémoire Fast API)", localContext || "Aucune donnée locale trouvée.");
                                                        }
                                        
                                                        // 2. ÉTAPE 2 : Recherche Web guidée par Gervais
                                                                        // Se déclenche si l'action est WEB, ou si l'action était LOCAL mais n'a rien donné
                                                                        if (action === "WEB" || (!localContext && action === "LOCAL")) {
                                                                            const maxAttempts = 4;
                                                                                
                                                                            // Sécurisation stricte et adaptative des termes optimaux
                                                                                    let plannedQueries = [];
                                                                                    if (Array.isArray(alfredPlan.termes_optimaux) && alfredPlan.termes_optimaux.length > 0) {
                                                                                        plannedQueries = [...alfredPlan.termes_optimaux];
                                                                                    } else if (typeof alfredPlan.termes_optimaux === 'string' && alfredPlan.termes_optimaux.trim() !== '') {
                                                                                        // Tolérance : Si le LLM renvoie du texte avec des virgules, on fusionne le tout en UNE seule requête Web complète
                                                                                        const safeQuery = alfredPlan.termes_optimaux.replace(/,/g, ' ').replace(/\s+/g, ' ').trim();
                                                                                        plannedQueries = [safeQuery];
                                                                                    } else {
                                                                                        // Si le planificateur n'a rien fourni de valide
                                                                                        plannedQueries = [`${originalPrompt} détails complets`];
                                                                                    }
            
                                let accumulatedContexts = [];
                                                                let attemptedQueries = new Set();
                                                                let fetchedPageUrls = new Set();
                                                                webSearchFailed = false; // FLAG DE SÉCURITÉ DU GRAFCET
                                
                                                                for (let attempt = 1; attempt <= maxAttempts; attempt++) {
                                                                    let currentQuery = plannedQueries[attempt - 1];
                                                                    
                                                                    // Fallback neutre si pas assez de mots-clés générés
                                                                    if (!currentQuery) {
                                                                        const _ent = Array.isArray(alfredPlan?.entites_invariantes) ? alfredPlan.entites_invariantes.slice(0, 3) : [];
                                                                        const _exp = Array.isArray(alfredPlan?.expansion_requise) ? alfredPlan.expansion_requise.slice(0, 3) : [];
                                                                        const _compact = [..._ent, ..._exp].join(" ").replace(/\s+/g, " ").trim().split(" ").slice(0, 9).join(" ");
                                                                        currentQuery = _compact || String(originalPrompt || "").split(/\s+/).slice(0, 8).join(" ");
                                                                    }
                                
                                                                    let normalized = currentQuery.toLowerCase().trim();
                                
                                                                     // Si la requête a déjà été tentée, on ajoute un suffixe d'itération neutre
                                    if (attemptedQueries.has(normalized)) {
                                        currentQuery = `${currentQuery} details`;
                                        normalized = currentQuery.toLowerCase().trim();
                                    }
                                                                    
                                                                    attemptedQueries.add(normalized);
                                
                                                                    sendSSE({ type: 'status_update', content: `Recherche Web (Pass ${attempt}/${maxAttempts}) : "${currentQuery}"...` });
                                
                                                                    const attemptResult = await performAutoWebSearch(currentQuery, { seenUrls: fetchedPageUrls, extractQuery: _extractCtx });
                                
                                                                    if (attemptResult && attemptResult.trim().length > 0) {
                                                                        accumulatedContexts.push(attemptResult);
                                                                        const { compactWebContexts } = require("./core/web-search");
                                                                        const combinedText = compactWebContexts(accumulatedContexts, 6400, _extractCtx);
                                
                                                                        sendSSE({ type: 'status_update', content: `Évaluation (Pass ${attempt}/${maxAttempts})...` });
                                                                        setQueryStep("Gervais en cours (évaluation recherche)...");
                                                                        const evalDecision = await evaluateSearchResult(alfredPlan, combinedText, Array.from(attemptedQueries));
                                                                        sendDebug(`2. Évaluation Gervais (Pass ${attempt}/${maxAttempts})`, evalDecision);
                                
                                                                        if (evalDecision && evalDecision.is_sufficient) {
                                                                            rawWebContext = combinedText;
                                                                            sendSSE({ type: 'status_update', content: "Information exacte confirmée !" });
                                                                            break; // Sortie de boucle victorieuse
                                                                        } else {
                                                                            // L'information n'est pas là, on prépare la prochaine passe
                                                                            let suggested = "";
                                                                            if (Array.isArray(evalDecision.next_search_query)) {
                                                                                suggested = evalDecision.next_search_query.join(" ");
                                                                            } else {
                                                                                suggested = String(evalDecision.next_search_query);
                                                                            }
                                                                            
                                                                            suggested = suggested.trim();
                                                                            if (suggested) {
                                                                                                                            if (attemptedQueries.has(suggested.toLowerCase())) {
                                                                                                                                plannedQueries[attempt] = `${suggested} update`;
                                                                                                                            } else {
                                                                                                                                plannedQueries[attempt] = suggested;
                                                                                                                            }
                                                                                                                        }
                                
                                                                            // SI MAX ESSAIS ATTEINTS SANS SUCCÈS
                                                                            if (attempt === maxAttempts) {
                                                                                webSearchFailed = true;
                                                                                if (accumulatedContexts.length === 0) {
                                                                                    sendDebug(`2. Échappatoire Web`, `Max essais atteints. L'information exacte est introuvable.`);
                                                                                }
                                                                            }
                                                                        }
                                                                    } else {
                                                                        sendDebug(`2. Web Scraping Infructueux (Pass ${attempt}/${maxAttempts})`, `Aucune donnée pour "${currentQuery}".`);
                                                                        if (attempt === maxAttempts) webSearchFailed = true;
                                                                    }
                                                                }
                                
                                                                if (!rawWebContext && accumulatedContexts.length > 0) {
                                                                    rawWebContext = require("./core/web-search").compactWebContexts(accumulatedContexts, 8000, _extractCtx);
                                                                    if (webSearchFailed) {
                                                                        webSearchPartial = true;
                                                                        webSearchFailed = false;
                                                                        sendDebug("2. Échappatoire Web (Partiel)", `${accumulatedContexts.length} lot(s) de preuves conservé(s) pour synthèse partielle honnête.`);
                                                                        _interestActionNote = `${_interestActionNote || ""}[PREUVES WEB PARTIELLES : certains détails n\'ont pas été confirmés après ${maxAttempts} essais, mais des extraits web pertinents ont été récupérés. Exploite UNIQUEMENT les faits explicitement présents dans ces extraits (ex. adresse officielle, horaires confirmés), signale clairement ce qui manque encore, tutoie l\'utilisateur de façon constante et cite les sources [n].]\n\n`;
                                                                    }
                                                                }
                   } 
            } // <-- ACCOLADE QUI FERME LE 'else' DE ROUTEDECISION

            // Assemblage du contexte final avec injection de la date exacte
            let finalContext = "";
            let _webSourceEntries = [];
            let _epistemicAuditVerified = false;
            if (localContext) finalContext += localContext;
            if (rawWebContext) {
                setQueryStep("Gervais en cours (audit web)..."); const cleanWebContext = await runGervaisAuditor(originalPrompt, rawWebContext);
                finalContext = finalContext 
                    ? `${finalContext}\n\n=== Données Web Validées ===\n${cleanWebContext}`
                    : cleanWebContext;
                const _seenSrc = new Set();
                const _srcRe = /^Extrait de page(?:\s*\[(\d+)\])?\s*:\s*(https?:\/\/\S+)/gm;
                let _sm;
                while ((_sm = _srcRe.exec(String(cleanWebContext || ""))) !== null) {
                    const _u = _sm[2].trim();
                    const _k = _u.replace(/\/+$/, "").toLowerCase();
                    if (_seenSrc.has(_k)) continue;
                    _seenSrc.add(_k);
                    _webSourceEntries.push({ id: _sm[1] || String(_webSourceEntries.length + 1), url: _u });
                }
                console.log(`[WEB-SOURCES] ${_webSourceEntries.length} source(s) prête(s) à citer`);
            }

            // 5. ÉTAPE 5 : Génération finale par Alfred (Vulkan)
            sendSSE({ type: 'status_update', content: "Alfred formule sa réponse..." });
            
            const todayDate = new Date().toLocaleDateString('fr-FR', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
            const user_prompt_escaped = escapeForPrompt(prompt);
            
            let enrichedPrompt = `[Date d'aujourd'hui : ${todayDate}]\n`;
                        
                        if (finalContext) {
                            enrichedPrompt += `Contexte validé :\n${finalContext}\n\n`;
                            // Injection de sécurité assouplie (Alfred garde le jugement final)
                                                        if (typeof webSearchFailed !== 'undefined' && webSearchFailed) {
                                                            enrichedPrompt += `[NOTE INTERNE DE SÉCURITÉ : L'évaluation automatique indique que les informations trouvées pourraient être incomplètes. Analyse le contexte ci-dessus. Si tu y trouves la réponse exacte à la question de l'utilisateur, fournis-la. Si l'information est effectivement absente, avoue ton ignorance avec courtoisie, ne fabrique aucune donnée, et base-toi sur le contexte existant pour proposer une approche alternative.]\n\n`;
                                                        }
                            if (_webSourceEntries.length > 0 && (typeof webSearchFailed === "undefined" || !webSearchFailed)) {
                                const _srcList = _webSourceEntries.map(e => `- [${e.id}] ${e.url}`).join("\n");
                                enrichedPrompt += `[SOURCES WEB CONSULTÉES — OBLIGATION DE CITATION :\n${_srcList}\nRègles strictes :\n1. Appuie-toi uniquement sur les faits explicitement écrits dans les extraits ci-dessus. Ne complète, n'extrapole et ne devine jamais une donnée absente, manquante ou située après "..." ou "[...extrait tronqué...]".\n2. Si deux sources se contredisent sur un même fait, signale explicitement la divergence en précisant ce que dit chaque source ([n]).\n3. Termine ta réponse par une section "Sources :" listant uniquement les URL exactes utilisées (format "- [n] URL"), sans inventer aucune autre URL.\n4. Indique honnêtement toute précision demandée par l'utilisateur qui n'est pas explicitement confirmée par les extraits.\n5. Privilégie la fiche officielle dédiée à l'entité ciblée plutôt qu'une page d'événement ou un pied de page générique (ex. "Case postale", "C.P.").]\n\n`;
                            }
                            enrichedPrompt += `Question : ${user_prompt_escaped}`;
                        } else if (alfredPlan && alfredPlan.action_requise === "CONVERSATION") {
                            enrichedPrompt += `[NOTE INTERNE : Aucune recherche n'a été effectuée car la question relève de l'évidence logique, du bavardage ou de tes connaissances de base. Ne t'excuse pas. Analyse la requête, identifie l'intention de l'utilisateur, et réponds directement.]\n\nQuestion : ${user_prompt_escaped}`;
                        } else if (alfredPlan && alfredPlan.action_requise === "CLARIFIER") {
                            const _missingTxt = Array.isArray(alfredPlan.variables_manquantes) && alfredPlan.variables_manquantes.length
                                ? alfredPlan.variables_manquantes.join(", ")
                                : "précisions nécessaires sur l'entité ou le lieu";
                            enrichedPrompt += `[NOTE INTERNE — CLARIFICATION REQUISE : Aucune recherche web n'a été lancée pour éviter de deviner. Éléments manquants : ${_missingTxt}. Respecte strictement cet ordre :\nTutoie l'utilisateur de façon constante et naturelle (jamais "vous").\n1. Confirme brièvement que la demande est notée.\n2. OBLIGATOIRE : pose des questions courtes et naturelles sur chaque élément manquant (${_missingTxt}) EN EXPLIQUANT pourquoi tu as besoin de ces précisions (pour rechercher les bonnes informations pratiques : horaires, adresse, contacts, etc.).\n3. Seulement ensuite, si aucun rappel n'est encore confirmé, demande simplement si l'utilisateur souhaite un rappel ntfy (sans formulation inversée du type "si vous ne confirmez pas" et sans dire qu'il est déjà programmé). N'invente aucune justification factice.\nN'invente aucune adresse, aucun horaire ni numéro.]\n\nQuestion : ${user_prompt_escaped}`;
                        } else {
                            // Cas d'échec total (zéro RAG, zéro Web)
                            if (typeof webSearchFailed !== 'undefined' && webSearchFailed) {
                                enrichedPrompt += `[NOTE INTERNE DE SÉCURITÉ : Toutes les recherches Web et locales ont échoué. Avoue clairement et poliment que tu n'as pas pu trouver l'information sur le réseau et ne fabrique aucune donnée factuelle.]\n\n`;
                            }
                            enrichedPrompt += `Question : ${user_prompt_escaped}`;
                        }
            
            if (alfredPlan && (alfredPlan.entites_invariantes || alfredPlan.contraintes_ancrage || alfredPlan.frontiere_acces)) {
                const invariants = Array.isArray(alfredPlan.entites_invariantes) && alfredPlan.entites_invariantes.length
                    ? alfredPlan.entites_invariantes.join(", ")
                    : "aucune spécifiée";
                const anchors = Array.isArray(alfredPlan.contraintes_ancrage) && alfredPlan.contraintes_ancrage.length
                    ? alfredPlan.contraintes_ancrage.join(", ")
                    : "aucune spécifiée";
                const boundary = alfredPlan.frontiere_acces || "standard";
                const epistemicHeader = `[CADRE D'ANALYSE RIGOUREUX :
- Entités & prémisses invariantes (ne jamais déformer ni réattribuer) : ${invariants}
- Contraintes d'ancrage à respecter : ${anchors}
- Frontière d'accès aux données externes : ${boundary}
- Règle absolue : N'invente jamais de références, titres, auteurs, fonctions ou faits incertains. Explique le lien logique entre chaque proposition et les critères de la demande, et signale honnêtement toute vérification externe qui reste hors de ton accès direct.]\n\n`;
                let delibHeader = "";
                if (alfredPlan.deliberation && typeof alfredPlan.deliberation === "object") {
                    const d = alfredPlan.deliberation;
                    const dLines = [];
                    if (alfredPlan.mode_raisonnement || alfredPlan.niveau_risque_hallucination) {
                        dLines.push(`- Mode : ${alfredPlan.mode_raisonnement || "ANALYTIQUE"} | Risque d'hallucination : ${alfredPlan.niveau_risque_hallucination || "MOYEN"}`);
                    }
                    if (d.these_centrale) dLines.push(`- Axe directeur : ${d.these_centrale}`);
                    if (Array.isArray(d.etapes_logiques) && d.etapes_logiques.length) {
                        dLines.push(`- Étapes prévues : ${d.etapes_logiques.join(" → ")}`);
                    }
                    if (Array.isArray(d.limites_honnetes) && d.limites_honnetes.length) {
                        dLines.push(`- Limites à signaler : ${d.limites_honnetes.join(" ; ")}`);
                    }
                    if (d.angle_evite) dLines.push(`- Piège/erreur à éviter : ${d.angle_evite}`);
                    if (dLines.length) {
                        delibHeader = `[PLAN DE RAISONNEMENT PRÉLIMINAIRE :\n${dLines.join("\n")}\n- Si des sources web/locales sont jointes ci-dessous, elles priment strictement sur ce plan.]\n\n`;
                    }
                }
                const _epistemicBlock = (alfredPlan && alfredPlan._epistemicBlock) ? `${alfredPlan._epistemicBlock}\n\n` : "";
                const _webFailBlock = (typeof webSearchFailed !== "undefined" && webSearchFailed)
                    ? `[ALERTE VÉRIFICATION WEB : la recherche externe n'a pas permis de confirmer les informations demandées (aucune source suffisante). Interdiction absolue d'inventer des adresses, horaires, numéros de téléphone, prix ou disponibilités, et ne prétends jamais avoir lu ces informations "dans ton contexte". Indique honnêtement à l'utilisateur ce qui n'a pas pu être vérifié. N'ajoute aucune section "Sources" générique ni de référence [1] fictive.]\n\n`
                    : "";
                enrichedPrompt = _webFailBlock + _epistemicBlock + epistemicHeader + delibHeader + enrichedPrompt;
            }
            if (_interestActionNote) {
                enrichedPrompt = (alfredPlan && alfredPlan.action_requise === "CLARIFIER")
                    ? enrichedPrompt + `\n\n${_interestActionNote.trim()}`
                    : _interestActionNote + enrichedPrompt;
            }
            messages.push({ role: 'user', content: enrichedPrompt });
            
                        // Résolution dynamique du serveur IA lié au compte et de l'agent sélectionné
                        const envLlmUrl = (process.env.OLLAMA_URL || "").trim().replace(/\/+$/, "");
                        let targetBaseUrl = envLlmUrl || LLAMA_SERVER_URL;
                        let targetModel = ACTIVE_MODEL;
                        let targetApiKey = null;
                        let llmTargetRole = (process.env.ALFRED_LLM_TARGET || "both").trim().toLowerCase();

                        try {
                            const sess = typeof getSessionFromReq === "function" ? getSessionFromReq(req) : req.alfredSession;
                            const sub = sess && sess.user && sess.user.googleSub ? sess.user.googleSub : null;
                            if (sub && typeof loadPairings === "function") {
                                const pairings = loadPairings();
                                const userRec = pairings && pairings.users ? pairings.users[sub] : null;
                                const aiSrv = userRec && userRec.aiServer ? userRec.aiServer : null;
                                const dedicatedLlmUrl = aiSrv && aiSrv.llmUrl ? String(aiSrv.llmUrl).trim().replace(/\/+$/, "") : "";
                                const tunnel = (aiSrv && aiSrv.tunnelUrl) || (userRec && userRec.tunnelUrl) || null;
                                if (aiSrv && aiSrv.enabled) {
                                    if (dedicatedLlmUrl) {
                                        targetBaseUrl = dedicatedLlmUrl;
                                    } else if (!envLlmUrl && tunnel && (typeof isSafePersonalAiUrl !== "function" || isSafePersonalAiUrl(tunnel))) {
                                        targetBaseUrl = String(tunnel).trim().replace(/\/+$/, "");
                                    }
                                    if (aiSrv.targetRole && ["both", "alfred", "gervais"].includes(String(aiSrv.targetRole).toLowerCase())) {
                                        llmTargetRole = String(aiSrv.targetRole).toLowerCase();
                                    }
                                    if (aiSrv.model && String(aiSrv.model).trim()) {
                                        targetModel = String(aiSrv.model).trim();
                                    }
                                    if (aiSrv.apiKeyEncrypted && typeof decryptAiSecret === "function") {
                                        targetApiKey = decryptAiSecret(aiSrv.apiKeyEncrypted);
                                    }
                                }
                            }
                        } catch (routeErr) {
                            console.error("[AI-LINK] Repli configuration base:", routeErr.message);
                        }
                        global.activeLlmTargetRole = llmTargetRole;

                        if (typeof selectedSheet === "string" && selectedSheet.startsWith("custom:")) {
                            const customId = selectedSheet.slice("custom:".length).trim();
                            try {
                                const pool = typeof readJsonList === "function" && typeof CUSTOM_ASSISTANTS_PATH !== "undefined"
                                    ? readJsonList(CUSTOM_ASSISTANTS_PATH)
                                    : [];
                                const promptsPool = typeof readJsonList === "function" && typeof CUSTOM_PROMPTS_PATH !== "undefined"
                                    ? readJsonList(CUSTOM_PROMPTS_PATH)
                                    : [];
                                const matchedAsst = Array.isArray(pool) ? pool.find((a) => a && String(a.id) === customId) : null;
                                if (matchedAsst) {
                                    const linkedPrompt = matchedAsst.promptId && Array.isArray(promptsPool)
                                        ? promptsPool.find((p) => p && p.id === matchedAsst.promptId)
                                        : null;
                                    const agentPrompt = (linkedPrompt && linkedPrompt.content) || matchedAsst.systemPrompt || matchedAsst.description || "";
                                    if (agentPrompt) {
                                        messages.unshift({
                                            role: "system",
                                            content: `[Agent actif : ${matchedAsst.name || customId}] ${agentPrompt}`
                                        });
                                    }
                                }
                            } catch (asstErr) {
                                console.error("[AI-LINK] Lecture assistant personnalisé:", asstErr.message);
                            }
                        }

                        const chatHeaders = { "Content-Type": "application/json" };
                        if (targetApiKey) {
                            chatHeaders["Authorization"] = `Bearer ${targetApiKey}`;
                        }

                        // Appel streaming compatible OpenAI (serveur IA lié ou repli base)
                        if (global.activeQueryAbort?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
                        const finalStageKey = isCodeOrTechnicalPrompt(prompt) ? "coding" : "synthesis";
                        const useLocalMatrix = !targetApiKey && (!targetModel || targetModel === ACTIVE_MODEL);
                        const effectiveFinalModel = useLocalMatrix
                            ? resolveStageModel(finalStageKey, targetModel || ACTIVE_MODEL, prompt)
                            : targetModel;
                        if (typeof sendSSE === "function") {
                            sendSSE({
                                type: "status_update",
                                content: finalStageKey === "coding"
                                    ? "Génération / analyse technique (RX 580)..."
                                    : "Rédaction finale de la réponse (RX 580)...",
                                target_node: "rx580"
                            });
                        }
                        const finalReqInit = {
                            signal: global.activeQueryAbort ? global.activeQueryAbort.signal : undefined,
                            method: 'POST',
                            headers: chatHeaders,
                            body: JSON.stringify({
                                model: effectiveFinalModel,
                                messages: messages,
                                stream: true,
                                temperature: (finalStageKey === "coding" || (typeof _sbxEnabled !== "undefined" && _sbxEnabled)) ? 0.15 : 0.3,
                                frequency_penalty: (finalStageKey === "coding" || (typeof _sbxEnabled !== "undefined" && _sbxEnabled)) ? 0 : 1.1,
                                presence_penalty: (finalStageKey === "coding" || (typeof _sbxEnabled !== "undefined" && _sbxEnabled)) ? 0 : 0.5
                            })
                        };
                        const finalLlamaResponse = useLocalMatrix
                            ? await fetchChatWithModelFallback(`${targetBaseUrl}/v1/chat/completions`, finalStageKey, ACTIVE_MODEL, prompt, finalReqInit)
                            : await fetch(`${targetBaseUrl}/v1/chat/completions`, finalReqInit);
            
                        if (!finalLlamaResponse.ok) {
                            const errorText = await finalLlamaResponse.text();
                            throw new Error(`Erreur llama-server (${finalLlamaResponse.status}): ${errorText}`);
                        }
            
                        let draftResponseText = '';
                        let fullResponseText = '';
                        let llamaLineBuffer = '';
                        const llamaDecoder = new TextDecoder('utf-8');

                        for await (const chunk of finalLlamaResponse.body) {
                            llamaLineBuffer += typeof chunk === 'string' ? chunk : llamaDecoder.decode(chunk, { stream: true });
                            const lines = llamaLineBuffer.split('\n');
                            llamaLineBuffer = lines.pop() || '';

                            for (const line of lines) {
                                const trimmed = line.trim();
                                if (!trimmed || trimmed.startsWith(':')) continue;
                                if (trimmed === 'data: [DONE]') continue;

                                if (trimmed.startsWith('data: ')) {
                                    try {
                                        const data = JSON.parse(trimmed.substring(6));
                                        const token = data.choices?.[0]?.delta?.content;
                                        if (token) {
                                            draftResponseText += token;
                                        }
                                    } catch (e) {}
                                }
                            }
                        }
                        if (llamaLineBuffer.trim().startsWith('data: ')) {
                            const trimmed = llamaLineBuffer.trim();
                            if (trimmed !== 'data: [DONE]') {
                                try {
                                    const data = JSON.parse(trimmed.substring(6));
                                    const token = data.choices?.[0]?.delta?.content;
                                    if (token) {
                                        draftResponseText += token;
                                    }
                                } catch (e) {}
                            }
                        }

                        if (!draftResponseText || !draftResponseText.trim()) {
                            const fallbackMsg = "Désolé, je n'ai pas pu générer de texte pour cette réponse. Peux-tu reformuler ou réessayer ?";
                            fullResponseText = fallbackMsg;
                            sendSSE({ type: 'token', content: fallbackMsg });
                        } else {
                            if (global.activeQueryAbort?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
                            if (typeof setQueryStep === "function") {
                                setQueryStep("Audit épistémique & cohérence (Gemini)...");
                            }
                            if (typeof sendSSE === "function") {
                                sendSSE({
                                    type: "status_update",
                                    content: "Vérification épistémique et approfondissement (Gemini)...",
                                    target_node: "gervais"
                                });
                            }

                            const availableSources = [
                                (alfredPlan && alfredPlan.action_requise === "CLARIFIER")
                                    ? `[MODE CLARIFICATION ACTIF : ne supprime jamais les questions portant sur les éléments manquants (${Array.isArray(alfredPlan.variables_manquantes) && alfredPlan.variables_manquantes.length ? alfredPlan.variables_manquantes.join(", ") : "précisions nécessaires"}) ni l'explication de leur utilité (horaires, adresse, contacts, etc.).]`
                                    : "",
                                _confirmedReminderInfo
                                    ? `[RAPPEL CONFIRMÉ — AFFICHAGE OBLIGATOIRE : indique explicitement la date, le jour et l'heure exacts du rappel programmé : "${_confirmedReminderInfo.whenFr}" (tâche : "${_confirmedReminderInfo.summary}"${_confirmedReminderInfo.usedDefaultDelay ? " — délai par défaut de 24 h, invite l'utilisateur à ajuster si besoin" : ""}). Ne remplace jamais cette date par une formule vague comme "bien programmé".]`
                                    : "",
                                typeof _interestActionNote !== "undefined" ? _interestActionNote : "",
                                typeof finalContext !== "undefined" ? finalContext : "",
                                typeof localContext !== "undefined" ? localContext : "",
                                typeof rawWebContext !== "undefined" ? rawWebContext : ""
                            ].filter(Boolean).join("\n\n");

                            const _sbxDraftParsed = _sbxEnabled ? sandboxClient.extractFiles(draftResponseText) : null;
                            const _sbxAuditHint = _sbxDraftParsed ? "\n\n[SANDBOX ACTIF : conserve intactes les balises [[sbx-file: ...]] ... [[/sbx-file]] ainsi que le code HTML généré.]" : "";
                            const auditResult = await auditEpistemicWithGemini({
                                userPrompt: originalPrompt,
                                alfredDraft: draftResponseText,
                                alfredPlan,
                                retrievedContext: availableSources + _sbxAuditHint
                            });

                            fullResponseText = (auditResult && auditResult.finalText) ? auditResult.finalText : draftResponseText;
                            _epistemicAuditVerified = Boolean(auditResult && typeof auditResult.auditedBy === "string" && auditResult.auditedBy.startsWith("gemini"));
                            if (_confirmedReminderInfo && _confirmedReminderInfo.triggerAt) {
                                const _dtParts = {};
                                new Intl.DateTimeFormat("fr-CA", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit", hour12: false })
                                    .formatToParts(new Date(_confirmedReminderInfo.triggerAt))
                                    .forEach(p => { if (p.type !== "literal") _dtParts[p.type] = p.value; });
                                const _normOut = String(fullResponseText || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
                                const _mNorm = String(_dtParts.month || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
                                const _dNum = String(_dtParts.day || "");
                                const _hh = String(Number(_dtParts.hour || 0) % 24);
                                const _mm = String(_dtParts.minute || "00").padStart(2, "0");
                                const _hasDate = Boolean(_dNum && _mNorm) && new RegExp(`\\b${_dNum}(?:er)?\\s+${_mNorm}\\b`).test(_normOut);
                                const _hasTime = _mm === "00"
                                    ? new RegExp(`\\b0?${_hh}\\s*(?:h|:)(?:\\s*00\\b|(?!\\s*\\d))`).test(_normOut)
                                    : new RegExp(`\\b0?${_hh}\\s*(?:h|:)\\s*${_mm}\\b`).test(_normOut);
                                if (!(_hasDate && _hasTime)) {
                                    const _remLine = `Rappel programmé : **${_confirmedReminderInfo.whenFr}**${_confirmedReminderInfo.usedDefaultDelay ? " *(délai par défaut de 24 h — dis-moi si tu veux ajuster le jour ou l'heure)*" : ""}.`;
                                    const _srcSplit = fullResponseText.search(/\n\n(?:#{1,4}\s*|\*\*)?(?:Sources|Pages web consultées)(?:\*\*)?\s*:?\s*(?:\n|$)/i);
                                    fullResponseText = _srcSplit !== -1
                                        ? `${fullResponseText.slice(0, _srcSplit).trimEnd()}\n\n${_remLine}\n\n${fullResponseText.slice(_srcSplit + 2)}`
                                        : `${fullResponseText.trimEnd()}\n\n${_remLine}`;
                                }
                            }
                            if (_webSourceEntries.length > 0 && (typeof webSearchFailed === "undefined" || !webSearchFailed)) {
                                const _hasCitedSourceUrl = _webSourceEntries.some(e => fullResponseText.includes(e.url.replace(/\/+$/, "")));
                                if (!_hasCitedSourceUrl) {
                                    const _srcLines = _webSourceEntries.map(e => `- [${e.id}] ${e.url}`).join("\n");
                                    fullResponseText = `${fullResponseText.trimEnd()}\n\nPages web consultées :\n${_srcLines}`;
                                }
                            }

                            if (typeof sendDebug === "function") {
                                sendDebug("3. Audit Épistémique & Curiosité", {
                                    auditeur: auditResult.auditedBy,
                                    diagnostic: auditResult.auditNote,
                                    curiosity_seed: auditResult.curiositySeed
                                });
                            }

                            if (auditResult && auditResult.curiositySeed && auditResult.curiositySeed.question) {
                                try {
                                    curiosity.recordCuriosityLeads(
                                        auditResult.curiositySeed.domain,
                                        originalPrompt,
                                        [auditResult.curiositySeed.question],
                                        auditResult.curiositySeed.masteryScore,
                                        auditResult.auditNote ? `[Audit épistémique] ${auditResult.auditNote}` : null
                                    );
                                } catch (curErr) {
                                    console.error("[CURIOSITY-SEED] Erreur d'enregistrement :", curErr.message);
                                }
                            }

                            if (_sbxEnabled) {
                                const _sbxFinal = sandboxClient.extractFiles(fullResponseText) || _sbxDraftParsed;
                                if (_sbxFinal) {
                                    if (typeof sendSSE === "function") {
                                        sendSSE({ type: "status_update", content: "Déploiement dans la Sandbox (tv)...", target_node: "tv" });
                                    }
                                    const _dep = await sandboxClient.deployApp(originalPrompt, _sbxFinal.files);
                                    if (_dep.ok) {
                                        const _fileList = Object.keys(_sbxFinal.files).join(", ");
                                        if (_sbxFinal.usedTags) {
                                            const _cleaned = sandboxClient.replaceTags(fullResponseText, "");
                                            fullResponseText = `${_cleaned.trimEnd()}\n\nFichiers déployés : ${_fileList}\nSandbox déployée : /s/${_dep.slug}/ (privé · 24h)`;
                                        } else {
                                            fullResponseText = `${fullResponseText.trimEnd()}\n\nSandbox déployée : /s/${_dep.slug}/ (privé · 24h)`;
                                        }
                                    } else {
                                        fullResponseText = `${sandboxClient.tagsToMarkdown(fullResponseText).trimEnd()}\n\n⚠️ Déploiement sandbox impossible (${_dep.error}).`;
                                    }
                                }
                            }

                            // Émission fluide par blocs vers le client SSE après validation complète
                            const chunkSize = 48;
                            for (let i = 0; i < fullResponseText.length; i += chunkSize) {
                                sendSSE({ type: 'token', content: fullResponseText.slice(i, i + chunkSize) });
                            }
                        }


                        if (!isGuest) {
                            const assistantMessageRecord = { conversation_id, timestamp: new Date().toISOString(), user_email: userEmail, role: 'model', content: fullResponseText };
                            const parser = new Parser({ header: false });
                            fs.appendFileSync(CHAT_HISTORY_PATH, parser.parse([assistantMessageRecord]) + '\n');
                        }
            
                        const _auditOkForArchive = (_webSourceEntries.length === 0) || _epistemicAuditVerified;
                        const _webOkForArchive = (typeof webSearchFailed === "undefined" || !webSearchFailed) && _auditOkForArchive;
                        if (finalContext && !_auditOkForArchive && (typeof webSearchFailed === "undefined" || !webSearchFailed) && fullResponseText.length > 250) {
                            console.log("🛑 [Apprentissage] Archivage bloqué : audit Gemini non confirmé sur une synthèse web.");
                        }
                        if (finalContext && _webOkForArchive && fullResponseText.length > 250) {
                            console.log("[Apprentissage] Synthèse à forte valeur détectée. Lancement de la mémorisation...");
                            saveSynthesisToKnowledgeBase(originalPrompt, fullResponseText).catch(err => {
                                console.error("⚠️ [Apprentissage] Erreur ignorée :", err.message);
                            });
                        }
            
                        clearInterval(keepAliveInterval);
            setConvoQueryStatus(conversation_id, { running: false, step: null });
                        sendSSE({ type: 'done' });
                        res.end();
                    } 
            
                    // ========================================================
                    // --- LOGIQUE "ELSE" POUR LES AUTRES FEUILLES ---
                    // ========================================================
                    else {
                        let result;
                        switch (selectedSheet) {
                            case 'DataSheet01': result = await processOSJobAidSearch(prompt, language); break;
                            case 'Contacts': result = await processRepertoireSearch(prompt, language); break;
                            case 'code-analysis': {
                                const finalPrompt = `Analyse le code suivant: ${prompt}`;
                                const coderModel = resolveStageModel("coding", ACTIVE_MODEL, finalPrompt);
                                const response = await fetchChatWithModelFallback(`${LLAMA_SERVER_URL}/v1/chat/completions`, "coding", ACTIVE_MODEL, finalPrompt, {
                                    method: 'POST',
                                    headers: { 'Content-Type': 'application/json' },
                                    body: JSON.stringify({ model: coderModel, messages: [{ role: 'user', content: finalPrompt }], stream: false })
                                });
                                const data = await response.json();
                                result = data.choices[0].message.content || "Erreur lors de l'analyse du code.";
                                break;
                            }
                            default: result = `La recherche pour "${selectedSheet}" n'est pas implémentée.`;
                        }
                        
                        res.json({ results: result });
                    }

    } catch (error) {
        console.error(`Erreur critique dans /api/query:`, error);
        if (res.headersSent) {
            res.write(`data: ${JSON.stringify({ type: 'error', content: error.message })}\n\n`);
            res.end();
        } else {
            res.status(500).json({ results: `Une erreur serveur est survenue: ${error.message}` });
        }
    }
});

app.post('/api/generate-file', (req, res) => {
    const { content } = req.body;
    if (!content) return res.status(400).json({ success: false, message: 'Contenu vide.' });
    const fileName = `${uuidv4()}.txt`;
    const filePath = path.join(GENERATED_FILES_DIR, fileName);
    const fileUrl = `/generated_files/${fileName}`;
    try {
        fs.writeFileSync(filePath, content, 'utf-8');
        res.json({ success: true, url: fileUrl });
    } catch (error) {
        res.status(500).json({ success: false, message: 'Erreur serveur.' });
    }
});

app.get('/api/conversations', async (req, res) => {
    const sessEmail = (req.alfredSession && req.alfredSession.user && req.alfredSession.user.email) || "";
    const userEmail = String((req.alfredIsAdmin && req.query.userEmail) ? req.query.userEmail : sessEmail).trim().toLowerCase();
    if (!userEmail || !fs.existsSync(CHAT_HISTORY_PATH)) return res.json([]);
    const conversations = {};
    fs.createReadStream(CHAT_HISTORY_PATH).pipe(csv())
        .on('data', (row) => {
            const cid = (row.conversation_id || "").trim();
            if (String(row.user_email || '').trim().toLowerCase() === userEmail && cid.length >= 8 && (row.role === "user" || row.role === "model" || row.role === "assistant") && !conversations[cid]) {
                const titleSrc = (row.content || "").replace(/\s+/g, " ").trim();
                conversations[cid] = { id: cid, title: titleSrc.substring(0, 40) + (titleSrc.length > 40 ? "..." : ""), timestamp: row.timestamp };
            }
        })
        .on('end', () => res.json(Object.values(conversations).sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp))));
});

app.get('/api/conversation/:id', async (req, res) => {
    const { id } = req.params;
    const sessEmail = (req.alfredSession && req.alfredSession.user && req.alfredSession.user.email) || "";
    const userEmail = String((req.alfredIsAdmin && req.query.userEmail) ? req.query.userEmail : sessEmail).trim().toLowerCase();
    if (!userEmail) return res.status(403).json({ message: "Non autorisé" });
    if (!fs.existsSync(CHAT_HISTORY_PATH)) return res.json([]);
    const messages = [];
    fs.createReadStream(CHAT_HISTORY_PATH).pipe(csv())
        .on('data', (row) => {
            const cid = (row.conversation_id || "").trim();
            if (String(row.user_email || '').trim().toLowerCase() === userEmail && cid === id && (row.role === "user" || row.role === "model" || row.role === "assistant")) {
                messages.push({ role: row.role === 'model' ? 'assistant' : 'user', content: row.content });
            }
        })
        .on('end', () => res.json(messages));
});

app.post('/api/execute-search', async (req, res) => {
    const { original_prompt, search_query } = req.body;
    try {
        const searchResults = await performInternetSearch(search_query);
        const finalPrompt = `La question originale de l'utilisateur était : "${original_prompt}". J'ai effectué une recherche internet pour "${search_query}" et obtenu les résultats : --- ${searchResults} ---. Utilise ces infos pour répondre.`;
        
        const OLLAMA_URL = process.env.OLLAMA_URL || "http://127.0.0.1:11434";
        const OLLAMA_MODEL = ACTIVE_MODEL; 
        
        const response = await fetch(`${OLLAMA_URL}/api/chat`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: global.activeQueryAbort ? global.activeQueryAbort.signal : undefined,
                body: JSON.stringify({ model: OLLAMA_MODEL, messages: [{ role: 'user', content: finalPrompt }], stream: false, keep_alive: process.env.OLLAMA_KEEP_ALIVE || "30m" })
        });
        const data = await response.json();
        const finalResponse = data.message.content || "Erreur lors de la finalisation de la recherche.";

        res.json({ final_response: finalResponse });
    } catch (error) {
        res.status(500).json({ final_response: "Erreur pendant la recherche." });
    }
});

// ========================================
// GESTION DU PROFIL UTILISATEUR
// ========================================
app.get('/api/profile', async (req, res) => {
    const { email } = req.query;
    if (!email) return res.status(400).json({ success: false, message: "E-mail requis." });

    const profilesPath = path.join(__dirname, 'data', 'profiles.csv');
    if (!fs.existsSync(profilesPath)) {
        return res.json({ success: true, profile: { email, displayName: '', role: '' } });
    }

    try {
        const profiles = await readCsvData(profilesPath);
        // On cherche par e-mail dans profiles.csv
        const userRow = profiles.find(row => row[0] === email);
        if (userRow) {
            return res.json({
                success: true,
                profile: { email: userRow[0], displayName: userRow[1] || '', role: userRow[2] || '' }
            });
        }
        res.json({ success: true, profile: { email, displayName: '', role: '' } });
    } catch (e) {
        console.error("Erreur lecture profil :", e);
        res.status(500).json({ success: false, message: "Erreur serveur." });
    }
});

app.post('/api/profile', async (req, res) => {
    const { email, displayName, role } = req.body;
    if (!email) return res.status(400).json({ success: false, message: "E-mail requis." });

    const profilesPath = path.join(__dirname, 'data', 'profiles.csv');
    let profiles = [];

    try {
        if (fs.existsSync(profilesPath)) {
            profiles = await readCsvData(profilesPath);
        }

        // Vérifier si le profil existe déjà
        const idx = profiles.findIndex(row => row[0] === email);
        const timestamp = new Date().toISOString();
        const updatedRow = [email, displayName || '', role || '', timestamp];

        if (idx !== -1) {
            profiles[idx] = updatedRow;
        } else {
            // Conserver l'en-tête s'il est vide
            if (profiles.length === 0) {
                profiles.push(['email', 'displayName', 'role', 'updatedAt']);
            }
            profiles.push(updatedRow);
        }

        const csvContent = profiles.map(row => row.map(cell => `"${(cell || '').replace(/"/g, '""')}"`).join(',')).join('\n') + '\n';
        fs.writeFileSync(profilesPath, csvContent, 'utf-8');

        res.json({ success: true, message: "Profil enregistré avec succès !" });
    } catch (error) {
        console.error("Erreur sauvegarde profil :", error);
        res.status(500).json({ success: false, message: "Erreur serveur lors de la sauvegarde." });
    }
});

// ========================================
// PARAMÈTRES APPLICATION & GESTION DES LIENS
// ========================================
const SETTINGS_FILE_PATH = path.join(__dirname, 'data', 'app_settings.json');

// 1. Obtenir les préférences d'apparence
app.get('/api/app-settings', (req, res) => {
    if (!fs.existsSync(SETTINGS_FILE_PATH)) {
        return res.json({ success: true, settings: {} });
    }
    try {
        const settings = JSON.parse(fs.readFileSync(SETTINGS_FILE_PATH, 'utf-8'));
        res.json({ success: true, settings });
    } catch (e) {
        res.json({ success: true, settings: {} });
    }
});

// 2. Sauvegarder les préférences d'apparence
app.post('/api/app-settings', (req, res) => {
    const { settings } = req.body;
    try {
        fs.writeFileSync(SETTINGS_FILE_PATH, JSON.stringify(settings || {}, null, 2), 'utf-8');
        res.json({ success: true, message: "Paramètres d'apparence enregistrés." });
    } catch (e) {
        res.status(500).json({ success: false, message: e.message });
    }
});

// 3. Ajouter un lien ou titre dans les fichiers CSV de navigation
app.post('/api/add-navigation-link', (req, res) => {
    const { categoryFile, type, name, url } = req.body;
    if (!categoryFile || !name) {
        return res.status(400).json({ success: false, message: "Fichier et nom requis." });
    }

    const csvPath = path.join(__dirname, 'data', categoryFile);
    try {
        let lineToAdd = '';
        if (type === 'title') {
            lineToAdd = `"${name.replace(/"/g, '""')}",""\n`;
        } else {
            lineToAdd = `"${name.replace(/"/g, '""')}","${(url || '').replace(/"/g, '""')}"\n`;
        }

        fs.appendFileSync(csvPath, lineToAdd, 'utf-8');
        res.json({ success: true, message: `Élément ajouté avec succès dans ${categoryFile} !` });
    } catch (e) {
        res.status(500).json({ success: false, message: e.message });
    }
});


let _epistemicMemory = null;
function getEpistemicMemory() {
    if (process.env.USE_EPISTEMIC_MEMORY !== "1") return null;
    if (!_epistemicMemory) {
        try {
            const { EpistemicMemory } = require("./core/epistemic-memory");
            _epistemicMemory = new EpistemicMemory({
                ollamaUrl: LLAMA_SERVER_URL,
                embedModel: process.env.EMBED_MODEL || "bge-m3:latest",
                keepAlive: process.env.OLLAMA_KEEP_ALIVE || "30m"
            });
            console.log(`🧠 Mémoire épistémique SQLite prête (${_epistemicMemory.dbPath}).`);
        } catch (err) {
            console.warn("⚠️ Impossible d'initialiser epistemic-memory :", err.message);
            return null;
        }
    }
    return _epistemicMemory;
}

async function recallEpistemicSafe(query) {
    const mem = getEpistemicMemory();
    if (!mem || !query || !String(query).trim()) return { items: [], block: "" };
    try {
        const items = await mem.recall({
            query: String(query),
            limit: 4,
            minSimilarity: 0.42,
            minEffectiveScore: 0.15,
            includeDisputed: true
        });
        return { items, block: mem.formatForPrompt(items) };
    } catch (err) {
        console.warn("⚠️ Erreur recall épistémique :", err.message);
        return { items: [], block: "" };
    }
}

function rememberEpistemicBatchSafe(facts, userPrompt = "") {
    const mem = getEpistemicMemory();
    if (!mem || !Array.isArray(facts) || facts.length === 0) return;
    const sourceRef = String(userPrompt || "").replace(/\s+/g, " ").trim().slice(0, 120);
    (async () => {
        for (const fact of facts) {
            const clean = String(fact || "").trim();
            if (!clean) continue;
            try {
                const res = await mem.remember({
                    text: clean,
                    kind: "user_preference",
                    sourceType: "user_stated",
                    sourceRef
                });
                console.log(`[EPISTEMIC-MEM] ${res.status} : "${clean.slice(0, 80)}"${res.reason ? ` (${res.reason})` : ""}${res.conflictReason ? ` [conflit=${res.conflictReason}]` : ""}`);
            } catch (err) {
                console.warn("[EPISTEMIC-MEM] Erreur mémorisation :", err.message);
            }
        }
    })();
}

app.get("/api/epistemic-memory", (req, res) => {
    const mem = getEpistemicMemory();
    if (!mem) {
        return res.json({ enabled: false, message: "USE_EPISTEMIC_MEMORY != 1" });
    }
    try {
        const memories = mem.db.prepare(`
            SELECT id, canonical_text, kind, domain, source_type, source_ref, status,
                   credibility_score, confirmations, contradictions, use_count,
                   created_at, updated_at, last_confirmed_at, superseded_by
            FROM memories
            ORDER BY id DESC
            LIMIT 50
        `).all();
        const recentEvents = mem.db.prepare(`
            SELECT id, memory_id, event_type, delta_score, new_score, note, related_memory_id, created_at
            FROM memory_events
            ORDER BY id DESC
            LIMIT 30
        `).all();
        res.json({ enabled: true, stats: mem.getStats(), memories, recentEvents });
    } catch (err) {
        res.status(500).json({ enabled: true, error: err.message });
    }
});

async function warmUpOllama() {
    const baseUrl = String(LLAMA_SERVER_URL || "").replace(/\/+$/, "");
    const keepAlive = process.env.OLLAMA_KEEP_ALIVE || "30m";
    console.log(`🔥 Préchauffage de ${ACTIVE_MODEL} sur ${baseUrl} (keep_alive=${keepAlive})...`);
    try {
        const response = await fetch(`${baseUrl}/api/chat`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                model: ACTIVE_MODEL,
                messages: [{ role: "user", content: "OK" }],
                stream: false,
                keep_alive: keepAlive,
                options: { num_predict: 1, temperature: 0 }
            }),
            signal: AbortSignal.timeout(45000)
        });

        if (!response.ok) {
            console.log(`⚠️ Échec du préchauffage. Code HTTP: ${response.status}`);
            return { ok: false, status: "http_error", code: response.status };
        }

        const psRes = await fetch(`${baseUrl}/api/ps`, {
            signal: AbortSignal.timeout(5000)
        });
        if (!psRes.ok) {
            console.log(`⚠️ Modèle chargé, mais impossible de vérifier la VRAM (/api/ps HTTP ${psRes.status}).`);
            return { ok: true, status: "unverified_vram", model: ACTIVE_MODEL };
        }

        const psData = await psRes.json();
        const models = Array.isArray(psData?.models) ? psData.models : [];
        const normalizedTarget = ACTIVE_MODEL.includes(":") ? ACTIVE_MODEL : `${ACTIVE_MODEL}:latest`;
        const entry = models.find((m) => {
            const name = String(m?.name || m?.model || "");
            return name === ACTIVE_MODEL || name === normalizedTarget;
        });

        if (!entry) {
            console.log(`⚠️ ${ACTIVE_MODEL} absent de /api/ps après préchauffage.`);
            return { ok: false, status: "not_listed", model: ACTIVE_MODEL };
        }

        const ramMb = Math.round((Number(entry.size) || 0) / 1e6);
        const vramMb = Math.round((Number(entry.size_vram) || 0) / 1e6);
        const gpuPct = ramMb > 0 ? Math.round((vramMb / ramMb) * 100) : 0;

        if (vramMb === 0) {
            console.log(`🚨 ALERTE CPU : ${ACTIVE_MODEL} tourne sans GPU (0 Mo VRAM / ${ramMb} Mo RAM) ! Vérifie ollama-vulkan.`);
            return { ok: false, status: "cpu_only", model: ACTIVE_MODEL, ramMb, vramMb, gpuPct };
        }
        if (gpuPct < 95) {
            console.log(`⚠️ ${ACTIVE_MODEL} partiellement en VRAM : ${vramMb}/${ramMb} Mo (${gpuPct}% GPU).`);
            return { ok: true, status: "partial_vram", model: ACTIVE_MODEL, ramMb, vramMb, gpuPct };
        }

        console.log(`✅ ${ACTIVE_MODEL} verrouillé en VRAM (${vramMb}/${ramMb} Mo, ${gpuPct}% GPU, keep_alive=${keepAlive}).`);
        return { ok: true, status: "vram_locked", model: ACTIVE_MODEL, ramMb, vramMb, gpuPct };
    } catch (e) {
        console.log("⚠️ Impossible de contacter le serveur local :", e.message);
        return { ok: false, status: "error", error: e.message };
    }
}



// ========================================
// 7. DÉMARRAGE DU SERVEUR
// ========================================

// ========================================
// 6. MOTEUR DE CONSCIENCE (TUNNELS COGNITIFS)
// ========================================
const { CuriosityEngine } = require("./curiosity");
const { InterestEngine } = require("./interest");
const { ResourceMonitor } = require("./telemetry");
const { logEvent, getLogs, clearLogs } = require("./logger");
const AI_PAUSED_FLAG = path.join(__dirname, "data", "ai_paused.flag");
function isAiPaused() {
    try { return fs.existsSync(AI_PAUSED_FLAG); } catch (_) { return false; }
}
const cognition = new CognitionEngine({
    ollamaUrl: LLAMA_SERVER_URL,
    ollamaModel: ACTIVE_MODEL,
    brainUrl: BRAIN_URL,
    fetchFn: fetch
});
cognition.start();
const resourceMonitor = new ResourceMonitor({
    brainUrl: BRAIN_URL,
    llamaServerUrl: LLAMA_SERVER_URL
});
const curiosity = new CuriosityEngine({
    resourceMonitor,
    llamaServerUrl: LLAMA_SERVER_URL,
    brainUrl: BRAIN_URL,
    activeModel: ACTIVE_MODEL,
    gpuQueue: cognition.gpuQueue
});
const interest = new InterestEngine();
interest.on("interest:triggered", (item) => {
    // Un rappel explicitement confirmé part même si l'IA est en pause
    console.log("[INTEREST TRIGGER]", item.id, item.followUpQuestion);
    (async () => {
        const ownerEmail = item && item.meta && item.meta.ownerEmail ? String(item.meta.ownerEmail).trim().toLowerCase() : null;
        let ntfyUrl = "";
        let skipReason = "ntfy_unconfigured";
        if (ownerEmail) {
            const pref = ntfyPrefs.getExisting(ownerEmail);
            if (pref) {
                if (pref.enabled === false) skipReason = "ntfy_disabled";
                else ntfyUrl = pref.httpsUrl;
            }
        } else {
            ntfyUrl = (process.env.NTFY_URL || (process.env.NTFY_TOPIC ? `https://ntfy.sh/${process.env.NTFY_TOPIC}` : "")).trim();
        }
        if (!ntfyUrl) {
            console.warn(`[INTEREST NTFY] Sortie ignorée (${skipReason}) pour ${item.id}`);
            if (typeof interest.recordOutboundAttempt === "function") {
                interest.recordOutboundAttempt(item.id, { ok: false, skippedReason: skipReason });
            }
            return;
        }
        try {
            const resp = await fetch(ntfyUrl, {
                method: "POST",
                signal: AbortSignal.timeout(10000),
                headers: { "Title": "Alfred - Rappel" },
                body: item.followUpQuestion || item.summary || "Rappel Alfred"
            });
            console.log(`[INTEREST NTFY] ${item.id} -> HTTP ${resp.status} ok=${resp.ok}`);
            if (typeof interest.recordOutboundAttempt === "function") {
                interest.recordOutboundAttempt(item.id, { ok: resp.ok, status: resp.status, target: (() => { try { return `${new URL(ntfyUrl).origin}/<masqué>`; } catch { return "<configuré>"; } })() });
            }
        } catch (err) {
            console.error(`[INTEREST NTFY ERROR] ${item.id} -> ${err.message}`);
            if (typeof interest.recordOutboundAttempt === "function") {
                interest.recordOutboundAttempt(item.id, { ok: false, target: (() => { try { return `${new URL(ntfyUrl).origin}/<masqué>`; } catch { return "<configuré>"; } })(), error: err.message });
            }
        }
    })();
    if (typeof appendChatMessage === "function" && item && item.followUpQuestion) {
        try {
            const convoId = (item.meta && item.meta.sessionId) || "default";
            appendChatMessage(convoId, "assistant", item.followUpQuestion);
        } catch (e) {
            console.error("[INTEREST CHAT ERROR]", e && e.message ? e.message : e);
        }
    }
});
interest.startLoop();
function isWithinSchedule(sched, now = new Date()) {
  if (!sched || !sched.pauseOutsideSchedule) return true;
  const parseHM = (str, fallback) => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(str || fallback));
    if (!m) return fallback;
    return Number(m[1]) * 60 + Number(m[2]);
  };
  const startMin = parseHM(sched.activeHoursStart, 420);
  const endMin = parseHM(sched.activeHoursEnd, 1410);
  const curMin = now.getHours() * 60 + now.getMinutes();
  if (startMin <= endMin) {
    return curMin >= startMin && curMin <= endMin;
  }
  return curMin >= startMin || curMin <= endMin;
}

setInterval(() => {
    if (isAiPaused()) return;
    const sched = typeof readResourceSchedule === "function" ? readResourceSchedule() : null;
    if (!isWithinSchedule(sched) || !alfredCanRunCuriosity(sched)) return;
    curiosity.runIdleCycle(() => Boolean(global.activeQueryStatus && global.activeQueryStatus.running));
}, 45000);

app.get("/api/query-status", (req, res) => {
    const cid = req.query && req.query.conversationId ? String(req.query.conversationId) : "";
    const st = getConvoQueryStatus(cid);
    res.json({ success: true, ...st });
});

cognition.onThreadComplete = (thread) => {
    if (thread && thread.finalConclusion && typeof appendChatMessage === "function") {
        try {
            appendChatMessage(thread.conversationId || "default", "assistant", thread.finalConclusion);
        } catch (_) {}
    }
};


function alfredParseMinutes(hhmm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || "").trim());
  if (!m) return null;
  const h = Number(m[1]), min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

function alfredIsInWindow(startStr, endStr, nowDate = new Date()) {
  const s = alfredParseMinutes(startStr);
  const e = alfredParseMinutes(endStr);
  if (s === null || e === null) return true;
  const cur = nowDate.getHours() * 60 + nowDate.getMinutes();
  if (s <= e) return cur >= s && cur <= e;
  return cur >= s || cur <= e;
}

function alfredCanRunCuriosity(sched) {
  if (!sched) return true;
  if (sched.curiositySchedule && sched.curiositySchedule.enabled === false) return false;
  if (sched.curiositySchedule && sched.curiositySchedule.start && sched.curiositySchedule.end) {
    return alfredIsInWindow(sched.curiositySchedule.start, sched.curiositySchedule.end);
  }
  return typeof isWithinSchedule === "function" ? isWithinSchedule(sched) : true;
}

function alfredCanRunMaintenance(sched) {
  if (!sched) return true;
  if (sched.maintenanceSchedule && sched.maintenanceSchedule.enabled === false) return false;
  if (sched.maintenanceSchedule && sched.maintenanceSchedule.start && sched.maintenanceSchedule.end) {
    return alfredIsInWindow(sched.maintenanceSchedule.start, sched.maintenanceSchedule.end);
  }
  return true;
}

const RESOURCE_SCHEDULE_FILE = require("path").join(__dirname, "data", "resource_schedule.json");
function readResourceSchedule() {
  try {
    if (!fs.existsSync(RESOURCE_SCHEDULE_FILE)) {
      return {
        maxIdleConcurrency: 1,
        curiosityIntervalMs: 45000,
        activeHoursStart: "07:00",
        activeHoursEnd: "23:30",
        pauseOutsideSchedule: false
      };
    }
    return JSON.parse(fs.readFileSync(RESOURCE_SCHEDULE_FILE, "utf8"));
  } catch (_) {
    return {
      maxIdleConcurrency: 1,
      curiosityIntervalMs: 45000,
      activeHoursStart: "07:00",
      activeHoursEnd: "23:30",
      pauseOutsideSchedule: false
    };
  }
}

app.get("/api/system-prompt", (req, res) => {
  try {
    const content = fs.existsSync(SYSTEM_PROMPT_PATH)
      ? fs.readFileSync(SYSTEM_PROMPT_PATH, "utf-8")
      : "Tu es Alfred, un assistant IA précis et serviable.";
    res.json({ success: true, content });
  } catch (e) {
    res.status(500).json({ success: false, error: e && e.message ? e.message : "Erreur lecture system prompt" });
  }
});

app.post("/api/system-prompt", (req, res) => {
  try {
    const raw = req.body && typeof req.body.content === "string" ? req.body.content : "";
    const trimmed = raw.trim();
    if (!trimmed) {
      return res.status(400).json({ success: false, error: "Le system prompt ne peut pas être vide." });
    }
    if (raw.length > 32000) {
      return res.status(400).json({ success: false, error: "Le system prompt dépasse la limite de 32 000 caractères." });
    }
    if (fs.existsSync(SYSTEM_PROMPT_PATH)) {
      fs.copyFileSync(SYSTEM_PROMPT_PATH, `${SYSTEM_PROMPT_PATH}.bak.${Date.now()}.txt`);
    }
    fs.writeFileSync(SYSTEM_PROMPT_PATH, raw, "utf8");
    res.json({ success: true, length: raw.length });
  } catch (e) {
    res.status(500).json({ success: false, error: e && e.message ? e.message : "Erreur sauvegarde system prompt" });
  }
});

app.get("/api/resources-schedule", (req, res) => {
  res.json({ success: true, schedule: readResourceSchedule() });
});

app.post("/api/resources-schedule", requireGoogleSession, (req, res) => {
  try {
    const current = readResourceSchedule();
    const incoming = req.body && typeof req.body === "object" ? req.body : {};
    const next = {
      maxIdleConcurrency: Math.min(Math.max(Number(incoming.maxIdleConcurrency ?? current.maxIdleConcurrency) || 1, 1), 4),
      curiosityIntervalMs: Math.min(Math.max(Number(incoming.curiosityIntervalMs ?? current.curiosityIntervalMs) || 45000, 10000), 600000),
      activeHoursStart: typeof incoming.activeHoursStart === "string" ? incoming.activeHoursStart : current.activeHoursStart,
      activeHoursEnd: typeof incoming.activeHoursEnd === "string" ? incoming.activeHoursEnd : current.activeHoursEnd,
      pauseOutsideSchedule: Boolean(incoming.pauseOutsideSchedule ?? current.pauseOutsideSchedule)
    };
    fs.writeFileSync(RESOURCE_SCHEDULE_FILE, JSON.stringify(next, null, 2), "utf8");
    res.json({ success: true, schedule: next });
  } catch (e) {
    res.status(500).json({ success: false, error: e && e.message ? e.message : "Erreur sauvegarde horaire" });
  }
});

function getStrictSessionEmail(req) {
    const sess = req.alfredSession || (typeof getSessionFromReq === "function" ? getSessionFromReq(req) : null);
    const email = sess && sess.user && sess.user.email ? String(sess.user.email).trim().toLowerCase() : "";
    return email || null;
}

function isSameOriginRequest(req) {
    const origin = req.get("origin");
    if (!origin) return true;
    try {
        const expected = String(req.get("x-forwarded-host") || req.get("host") || "").split(",")[0].trim().toLowerCase();
        return Boolean(expected) && new URL(origin).host.toLowerCase() === expected;
    } catch (_) { return false; }
}

async function buildNtfyResponse(pref, includeQr = true) {
    let qrDataUrl = null;
    if (includeQr && QRCode && pref && pref.httpsUrl) {
        try {
            const svg = await QRCode.toString(pref.httpsUrl, { type: "svg", margin: 1, width: 168 });
            qrDataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
        } catch (_) {}
    }
    return {
        success: true, enabled: pref.enabled, httpsUrl: pref.httpsUrl,
        deepLink: pref.deepLink, qrDataUrl, lastTestAt: pref.lastTestAt,
        lastTestOk: pref.lastTestOk, lastTestStatus: pref.lastTestStatus
    };
}

app.get("/api/interest", (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
        const ownerEmail = getStrictSessionEmail(req);
        if (!ownerEmail) return res.status(401).json({ success: false, error: "Authentification requise" });
        const rawStatus = req.query && req.query.status ? String(req.query.status).toLowerCase() : "all";
        const allowed = new Set(["all", "active", "awaiting_info", "pending", "fired", "resolved", "dismissed"]);
        const status = allowed.has(rawStatus) ? rawStatus : "all";
        const snapshot = typeof interest !== "undefined" && interest && typeof interest.getSnapshot === "function"
            ? interest.getSnapshot(status, ownerEmail)
            : { counts: { total: 0, pending: 0, fired: 0 }, items: [] };
        res.json({ success: true, status, ...snapshot });
    } catch (e) {
        res.status(500).json({ success: false, error: e && e.message ? e.message : "Erreur lecture Interest" });
    }
});

app.get("/api/interest/ntfy", async (req, res) => {
    res.set("Cache-Control", "no-store");
    const ownerEmail = getStrictSessionEmail(req);
    if (!ownerEmail) return res.status(401).json({ success: false, error: "Authentification requise" });
    try { return res.json(await buildNtfyResponse(ntfyPrefs.getOrCreate(ownerEmail), true)); }
    catch (_) { return res.status(500).json({ success: false, error: "Impossible de charger la configuration ntfy" }); }
});

app.post("/api/interest/ntfy/toggle", async (req, res) => {
    res.set("Cache-Control", "no-store");
    if (!isSameOriginRequest(req)) return res.status(403).json({ success: false, error: "Origine invalide" });
    const ownerEmail = getStrictSessionEmail(req);
    if (!ownerEmail) return res.status(401).json({ success: false, error: "Authentification requise" });
    try { return res.json(await buildNtfyResponse(ntfyPrefs.setEnabled(ownerEmail, Boolean(req.body && req.body.enabled)), true)); }
    catch (_) { return res.status(500).json({ success: false, error: "Impossible de modifier l'état ntfy" }); }
});

app.post("/api/interest/ntfy/rotate", async (req, res) => {
    res.set("Cache-Control", "no-store");
    if (!isSameOriginRequest(req)) return res.status(403).json({ success: false, error: "Origine invalide" });
    const ownerEmail = getStrictSessionEmail(req);
    if (!ownerEmail) return res.status(401).json({ success: false, error: "Authentification requise" });
    try { return res.json(await buildNtfyResponse(ntfyPrefs.rotate(ownerEmail), true)); }
    catch (_) { return res.status(500).json({ success: false, error: "Impossible de régénérer le canal ntfy" }); }
});

app.post("/api/interest/ntfy/test", async (req, res) => {
    res.set("Cache-Control", "no-store");
    if (!isSameOriginRequest(req)) return res.status(403).json({ success: false, error: "Origine invalide" });
    const ownerEmail = getStrictSessionEmail(req);
    if (!ownerEmail) return res.status(401).json({ success: false, error: "Authentification requise" });
    const now = Date.now();
    if (now - (_ntfyTestCooldown.get(ownerEmail) || 0) < 5000) {
        return res.status(429).json({ success: false, error: "Attends quelques secondes avant un nouvel essai." });
    }
    _ntfyTestCooldown.set(ownerEmail, now);
    try {
        const pref = ntfyPrefs.getOrCreate(ownerEmail);
        const resp = await fetch(pref.httpsUrl, {
            method: "POST", signal: AbortSignal.timeout(10000),
            headers: { "Title": "Alfred - Test" },
            body: "Test depuis l'interface web Alfred : tes rappels mobiles sont bien branchés."
        });
        const updated = ntfyPrefs.recordTestResult(ownerEmail, { ok: resp.ok, status: resp.status });
        return res.status(resp.ok ? 200 : 502).json({
            success: resp.ok, httpStatus: resp.status,
            lastTestAt: updated ? updated.lastTestAt : new Date().toISOString(),
            error: resp.ok ? null : `Réponse HTTP ${resp.status} de ntfy`
        });
    } catch (e) {
        ntfyPrefs.recordTestResult(ownerEmail, { ok: false, status: null });
        return res.status(502).json({ success: false, error: e && e.message ? e.message : "Échec de l'envoi ntfy" });
    }
});

app.get("/api/threads", (req, res) => {
    res.json({ success: true, threads: cognition.listThreads() });
});

app.post("/api/threads", (req, res) => {
    const { title, goal, priority } = req.body;
    if (!goal) return res.status(400).json({ success: false, message: "Objectif requis" });
    const thread = cognition.createThread({
        title,
        goal,
        priority: Number(priority) || 5,
        userId: req.session?.user?.email || "admin"
    });
    res.json({ success: true, thread });
});

app.post("/api/threads/stop-all", (req, res) => {
    const stopped = typeof cognition !== "undefined" ? cognition.stopAll() : 0;
    if (typeof curiosity !== "undefined") curiosity.purgeRecentUnconsolidated();
    const stopConvoId = (req.body && req.body.conversationId) || null;
    logEvent("WARN", "STOP", "Interruption manuelle déclenchée par l utilisateur", { conversationId: stopConvoId });
    if (global.activeQueryAbort) {
        try { global.activeQueryAbort.abort(); } catch (_) {}
        global.activeQueryAbort = null;
    }
    if (global.activeQueryStatus) {
        global.activeQueryStatus = { running: false, step: null, conversationId: null, updatedAt: Date.now() };
    }
    res.json({ success: true, stopped });
});

app.post("/api/threads/:id/wake", (req, res) => {
    const { message, conversationId } = req.body;
    const thread = cognition.wakeThread(req.params.id, message || "Réveil manuel");
    if (!thread) return res.status(404).json({ success: false, message: "Tunnel introuvable" });
    if (message && typeof appendChatMessage === "function") {
        try {
            appendChatMessage(conversationId || thread.conversationId || "default", "user", message);
        } catch (_) {}
    }
    res.json({ success: true, thread });
});

app.post("/api/threads/:id/ack", (req, res) => {
    const t = cognition.threads.get(req.params.id);
    if (!t) return res.status(404).json({ success: false });
    t.chatDelivered = true;
    cognition.save();
    res.json({ success: true });
});

app.delete("/api/threads/:id", (req, res) => {
    const ok = cognition.deleteThread(req.params.id);
    res.json({ success: ok });
});

app.get("/api/curiosity", (req, res) => {
    res.json({ success: true, ...curiosity.getStats() });
});

app.post("/api/curiosity/consolidate", async (req, res) => {
    curiosity.lastUserActivityAt = 0; // Force le seuil d inactivité pour tester immédiatement
    curiosity.runIdleCycle(() => false);
    res.json({ success: true, message: "Cycle de consolidation mémoire lancé en arrière-plan." });
});

app.get("/api/telemetry", async (req, res) => {
    const snapshot = await resourceMonitor.getSystemSnapshot(req.query.force === "1");
    res.json({ success: true, ...snapshot });
});

app.get("/api/logs", (req, res) => {
    const level = req.query.level || "ALL";
    const limit = Math.min(Number(req.query.limit) || 60, 200);
    res.json({ success: true, logs: getLogs({ level, limit }) });
});

app.post("/api/logs/clear", (req, res) => {
    clearLogs();
    logEvent("INFO", "SYSTEM", "Journaux d activité effacés par l administrateur");
    res.json({ success: true });
});


// ========================================
// SERGE - AUTHENTIFICATION GOOGLE OAUTH & SESSION TUNNEL
// ========================================
const PAIRINGS_FILE = path.join(__dirname, "data", "pairings.json");
const SESSION_COOKIE_NAME = "alfred_sid";
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 jours
const OAUTH_STATE_TTL_MS = 1000 * 60 * 10;     // 10 minutes

const activeSessions = new Map();     // sessionId -> { user, createdAt, expiresAt }
const SESSIONS_FILE = path.join(__dirname, "data", "sessions.json");

function loadSessionsFromDisk() {
  try {
    if (!fs.existsSync(SESSIONS_FILE)) return;
    const raw = JSON.parse(fs.readFileSync(SESSIONS_FILE, "utf8"));
    if (!Array.isArray(raw)) return;
    const now = Date.now();
    for (const entry of raw) {
      if (Array.isArray(entry) && entry.length === 2) {
        const [sid, sess] = entry;
        if (sid && sess && typeof sess.expiresAt === "number" && sess.expiresAt > now) {
          activeSessions.set(sid, sess);
        }
      }
    }
  } catch (err) {
    console.error("⚠️ Impossible de charger sessions.json :", err.message);
  }
}

function saveSessionsToDisk() {
  try {
    const dir = path.dirname(SESSIONS_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const now = Date.now();
    const validEntries = [];
    for (const [k, v] of activeSessions.entries()) {
      if (v && typeof v.expiresAt === "number" && v.expiresAt > now) {
        validEntries.push([k, v]);
      } else {
        activeSessions.delete(k);
      }
    }
    const tmp = SESSIONS_FILE + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(validEntries, null, 2), "utf8");
    fs.renameSync(tmp, SESSIONS_FILE);
  } catch (err) {
    console.error("⚠️ Impossible de sauvegarder sessions.json :", err.message);
  }
}

loadSessionsFromDisk();

const pendingOAuthStates = new Map(); // state -> { createdAt, expiresAt }
const authRateBuckets = new Map();    // ip -> { count, windowStart }

function ensurePairingsFile() {
    const dir = path.dirname(PAIRINGS_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    if (!fs.existsSync(PAIRINGS_FILE)) {
        fs.writeFileSync(PAIRINGS_FILE, JSON.stringify({ users: {} }, null, 2), "utf8");
    }
}

function loadPairings() {
    ensurePairingsFile();
    try {
        const parsed = JSON.parse(fs.readFileSync(PAIRINGS_FILE, "utf8"));
        return parsed && typeof parsed === "object" && parsed.users ? parsed : { users: {} };
    } catch (_) {
        return { users: {} };
    }
}

function savePairings(data) {
    ensurePairingsFile();
    const tmp = PAIRINGS_FILE + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf8");
    fs.renameSync(tmp, PAIRINGS_FILE);
}

function parseCookies(req) {
    const header = req.headers.cookie || "";
    const out = {};
    for (const part of header.split(";")) {
        const idx = part.indexOf("=");
        if (idx > 0) {
            const k = part.slice(0, idx).trim();
            const v = part.slice(idx + 1).trim();
            try {
                out[k] = decodeURIComponent(v);
            } catch (_) {
                out[k] = v;
            }
        }
    }
    return out;
}

function getClientIp(req) {
    const forwarded = req.headers["x-forwarded-for"];
    if (typeof forwarded === "string" && forwarded.trim()) {
        return forwarded.split(",")[0].trim();
    }
    return req.ip || (req.socket && req.socket.remoteAddress) || "unknown";
}

function rateLimitAuth(req, res, next) {
    const ip = getClientIp(req);
    const now = Date.now();
    const windowMs = 60 * 1000;
    const maxReq = 25;
    let bucket = authRateBuckets.get(ip);
    if (!bucket || now - bucket.windowStart > windowMs) {
        bucket = { count: 0, windowStart: now };
    }
    bucket.count += 1;
    authRateBuckets.set(ip, bucket);
    if (bucket.count > maxReq) {
        return res.status(429).json({ success: false, error: "Trop de requêtes, réessayez plus tard." });
    }
    next();
}

function getSessionFromReq(req) {
    const cookies = parseCookies(req);
    const sid = cookies[SESSION_COOKIE_NAME];
    if (!sid) return null;
    const sess = activeSessions.get(sid);
    if (!sess) return null;
    if (Date.now() > sess.expiresAt) {
        activeSessions.delete(sid);
        return null;
    }
    return { sid, ...sess };
}

function requireGoogleSession(req, res, next) {
    const sess = getSessionFromReq(req);
    if (!sess) {
        return res.status(401).json({ success: false, error: "Authentification Google requise." });
    }
    req.alfredSession = sess;
    next();
}







function isValidHttpsTunnelUrl(rawUrl) {
    if (typeof rawUrl !== "string") return false;
    const trimmed = rawUrl.trim();
    if (!trimmed) return false;
    let parsed;
    try {
        parsed = new URL(trimmed);
    } catch (_) {
        return false;
    }
    if (parsed.protocol !== "https:") return false;
    if (parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase();
    if (!host || host === "localhost" || host === "127.0.0.1" || host === "::1") return false;
    if (/^(10.|192.168.|172.(1[6-9]|2[0-9]|3[0-1]).)/.test(host)) return false;
    return true;
}

// === ALFRED USER ACCOUNT & AI SERVER MODULE ===
app.get("/api/me", requireGoogleSession, (req, res) => {
    const sub = req.alfredSession.user.googleSub;
    const pairings = loadPairings();
    const record = pairings.users[sub];
    if (!record) {
        return res.status(404).json({ success: false, error: "Compte introuvable." });
    }
    return res.json({ success: true, account: sanitizeAccountForClient(record) });
});


app.post("/api/me/memory/reset", rateLimitAuth, (req, res) => {
  const sess = req.alfredSession;
  if (!sess || (!sess.localAdmin && !sess.user)) {
    return res.status(401).json({ success: false, error: "Authentification requise." });
  }
  if (!req.alfredIsAdmin && !isAdminSession(sess)) {
    return res.status(403).json({ success: false, error: "Accès administrateur requis." });
  }
  try {
    const result = resetOptionalMemory();
    return res.json(result);
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

app.post("/api/me/secondary-memory/reset", rateLimitAuth, requireGoogleSession, (req, res) => {
  try {
    const sub = req.alfredSession.user.googleSub;
    const dataDir = path.join(__dirname, "data");
    const clearedFiles = [];
    for (const [fname, emptyVal] of [
      ["historique_chat.csv", ""],
      ["messages.csv", ""],
      ["threads.json", "{}\n"]
    ]) {
      const fpath = path.join(dataDir, fname);
      if (fs.existsSync(fpath)) {
        fs.writeFileSync(fpath, emptyVal, "utf8");
        clearedFiles.push(fname);
      }
    }

    let clearedCognitiveThreads = 0;
    if (typeof cognition !== "undefined" && cognition) {
      if (cognition.threads instanceof Map) {
        clearedCognitiveThreads = cognition.threads.size;
      } else if (Array.isArray(cognition.threads)) {
        clearedCognitiveThreads = cognition.threads.length;
      } else if (cognition.threads && typeof cognition.threads === "object") {
        clearedCognitiveThreads = Object.keys(cognition.threads).length;
      }
      if (typeof cognition.stopAll === "function") {
        try { cognition.stopAll(); } catch (_) {}
      } else if (cognition.threads instanceof Map) {
        cognition.threads.clear();
      }
      if (typeof cognition.save === "function") {
        try { cognition.save(); } catch (_) {}
      }
    }

    let tunnelCleared = false;
    if (sub && typeof loadPairings === "function" && typeof savePairings === "function") {
      const pairings = loadPairings();
      if (pairings && pairings.users && pairings.users[sub]) {
        const current = typeof normalizeUserAccount === "function"
          ? normalizeUserAccount(pairings.users[sub], null, null)
          : pairings.users[sub];
        current.tunnelUrl = null;
        if (current.aiServer && typeof current.aiServer === "object") {
          current.aiServer.enabled = false;
          current.aiServer.tunnelUrl = null;
          current.aiServer.updatedAt = new Date().toISOString();
        }
        current.updatedAt = new Date().toISOString();
        pairings.users[sub] = current;
        savePairings(pairings);
        tunnelCleared = true;
      }
    }

    return res.json({
      success: true,
      clearedFiles,
      clearedCognitiveThreads,
      tunnelCleared,
      timestamp: new Date().toISOString()
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});


// === END ALFRED USER ACCOUNT & AI SERVER MODULE ===

// === ALFRED ACCOUNT & OPTIONAL AI LINK MODULE ===
function isSafePersonalAiUrl(rawUrl) {
    if (typeof isValidHttpsTunnelUrl === "function" && !isValidHttpsTunnelUrl(rawUrl)) {
        return false;
    }
    try {
        const parsed = new URL(String(rawUrl).trim());
        const host = parsed.hostname.toLowerCase();
        if (
            host === "0.0.0.0" ||
            host.startsWith("169.254.") ||
            host.endsWith(".local") ||
            host.endsWith(".localhost") ||
            host.endsWith(".internal")
        ) {
            return false;
        }
        return parsed.protocol === "https:";
    } catch (_) {
        return false;
    }
}

function getAccountCipherKey() {
    const raw =
        process.env.ALFRED_ACCOUNT_SECRET ||
        process.env.SESSION_SECRET ||
        process.env.GOOGLE_CLIENT_SECRET ||
        null;
    if (!raw) return null;
    return crypto.createHash("sha256").update(String(raw)).digest();
}

function encryptAiSecret(plainText) {
    if (!plainText || typeof plainText !== "string") return null;
    const key = getAccountCipherKey();
    if (!key) return null;
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    const enc = Buffer.concat([cipher.update(plainText, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return {
        alg: "aes-256-gcm",
        iv: iv.toString("base64"),
        tag: tag.toString("base64"),
        data: enc.toString("base64")
    };
}

function decryptAiSecret(payload) {
    if (!payload || typeof payload !== "string") return null;
    const key = typeof getAccountCipherKey === "function" ? getAccountCipherKey() : null;
    if (!key) return null;
    try {
        const parts = payload.split(":");
        if (parts.length !== 3) return null;
        const iv = Buffer.from(parts[0], "base64");
        const tag = Buffer.from(parts[1], "base64");
        const enc = Buffer.from(parts[2], "base64");
        const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
        decipher.setAuthTag(tag);
        return Buffer.concat([decipher.update(enc), decipher.final()]).toString("utf8");
    } catch (_) {
        return null;
    }
}

function hasAiSecretConfigured(secretObj) {
    return Boolean(secretObj && secretObj.data && secretObj.iv && secretObj.tag);
}

function buildDeviceIdFromReq(req, deviceLabel) {
    const ua = String(req.headers["user-agent"] || "unknown-device").slice(0, 120);
    const seed = deviceLabel && typeof deviceLabel === "string" && deviceLabel.trim()
        ? deviceLabel.trim().slice(0, 60)
        : ua;
    return crypto.createHash("sha256").update(seed).digest("hex").slice(0, 16);
}

function resolveAccountRole(existing, profile) {
    const prevRole = existing && existing.role;
    if (prevRole === "admin") return "admin";
    const email = ((profile && profile.email) || (existing && existing.email) || "").toLowerCase().trim();
    const sub = ((profile && profile.sub) || (existing && existing.googleSub) || "").trim();
    const adminEmails = (process.env.ADMIN_GOOGLE_EMAILS || "dadd3n@gmail.com")
        .split(",")
        .map(x => x.trim().toLowerCase())
        .filter(Boolean);
    const adminSubs = (process.env.ADMIN_GOOGLE_SUBS || "")
        .split(",")
        .map(x => x.trim())
        .filter(Boolean);
    if ((email && adminEmails.includes(email)) || (sub && adminSubs.includes(sub))) {
        return "admin";
    }
    return prevRole || "user";
}

function normalizeUserAccount(existing, profile, defaultTunnelUrl) {
    const nowIso = new Date().toISOString();
    const prev = existing && typeof existing === "object" ? existing : {};
    const prevProfile = prev.profile && typeof prev.profile === "object" ? prev.profile : {};
    const prevPrefs = prevProfile.preferences && typeof prevProfile.preferences === "object" ? prevProfile.preferences : {};
    const prevAi = prev.aiServer && typeof prev.aiServer === "object" ? prev.aiServer : {};
    const prevDevices = prev.devices && typeof prev.devices === "object" && !Array.isArray(prev.devices) ? prev.devices : {};
    const prevExt = prev.extensions && typeof prev.extensions === "object" && !Array.isArray(prev.extensions) ? prev.extensions : {};

    const googleSub = (profile && profile.sub) || prev.googleSub;
    const email = (profile && profile.email) || prev.email || "";
    const name = (profile && profile.name) || prev.name || "";

    const resolvedTunnel =
        prev.tunnelUrl ||
        prevAi.tunnelUrl ||
        (defaultTunnelUrl && isSafePersonalAiUrl(defaultTunnelUrl) ? defaultTunnelUrl : null);

    return {
        googleSub,
        email,
        name,
        role: resolveAccountRole(prev, profile),
        workspaceId: prev.workspaceId || crypto.randomUUID(),
        tunnelUrl: resolvedTunnel,
        createdAt: prev.createdAt || nowIso,
        lastLoginAt: profile ? nowIso : (prev.lastLoginAt || nowIso),
        updatedAt: nowIso,
        profile: {
            displayName: prevProfile.displayName || name || email || "Utilisateur",
            locale: prevProfile.locale || "fr-CA",
            timezone: prevProfile.timezone || "America/Toronto",
            bio: typeof prevProfile.bio === "string" ? prevProfile.bio : "",
            preferences: prevPrefs
        },
        aiServer: {
            enabled: typeof prevAi.enabled === "boolean" ? prevAi.enabled : Boolean(resolvedTunnel),
            tunnelUrl: prevAi.tunnelUrl || resolvedTunnel || null,
            mainUrl: prevAi.mainUrl || prevAi.tunnelUrl || resolvedTunnel || null,
            alfredUrl: prevAi.alfredUrl || null,
            gervaisUrl: prevAi.gervaisUrl || null,
            provider: prevAi.provider || "custom-https",
            model: prevAi.model || "",
            redirectMode: prevAi.redirectMode || "direct-https",
            apiKeyEncrypted: hasAiSecretConfigured(prevAi.apiKeyEncrypted) ? prevAi.apiKeyEncrypted : null,
            updatedAt: prevAi.updatedAt || null
        },
        devices: prevDevices,
        extensions: prevExt
    };
}

function sanitizeAccountForClient(record) {
    const acc = normalizeUserAccount(record, null, null);
    return {
        googleSub: acc.googleSub,
        email: acc.email,
        name: acc.name,
        role: acc.role,
        workspaceId: acc.workspaceId,
        tunnelUrl: acc.tunnelUrl,
        createdAt: acc.createdAt,
        lastLoginAt: acc.lastLoginAt,
        updatedAt: acc.updatedAt,
        profile: acc.profile,
        aiServer: {
            enabled: acc.aiServer.enabled,
            tunnelUrl: acc.aiServer.tunnelUrl,
            mainUrl: acc.aiServer.mainUrl || acc.aiServer.tunnelUrl || null,
            alfredUrl: acc.aiServer.alfredUrl || null,
            gervaisUrl: acc.aiServer.gervaisUrl || null,
            provider: acc.aiServer.provider,
            model: acc.aiServer.model,
            redirectMode: acc.aiServer.redirectMode,
            hasApiKey: hasAiSecretConfigured(acc.aiServer.apiKeyEncrypted),
            updatedAt: acc.aiServer.updatedAt
        },
        devices: acc.devices,
        extensions: acc.extensions
    };
}



app.patch("/api/me/profile", rateLimitAuth, requireGoogleSession, (req, res) => {
    const sub = req.alfredSession.user.googleSub;
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const pairings = loadPairings();
    const current = normalizeUserAccount(pairings.users[sub], null, null);

    if (typeof body.displayName === "string") {
        current.profile.displayName = body.displayName.trim().slice(0, 80);
    }
    if (typeof body.locale === "string") {
        current.profile.locale = body.locale.trim().slice(0, 20);
    }
    if (typeof body.timezone === "string") {
        current.profile.timezone = body.timezone.trim().slice(0, 64);
    }
    if (typeof body.bio === "string") {
        current.profile.bio = body.bio.trim().slice(0, 300);
    }
    if (body.preferences && typeof body.preferences === "object" && !Array.isArray(body.preferences)) {
        current.profile.preferences = Object.assign({}, current.profile.preferences, body.preferences);
    }
    if (body.extensions && typeof body.extensions === "object" && !Array.isArray(body.extensions)) {
        current.extensions = Object.assign({}, current.extensions, body.extensions);
    }

    current.updatedAt = new Date().toISOString();
    pairings.users[sub] = current;
    savePairings(pairings);

    return res.json({ success: true, account: sanitizeAccountForClient(current) });
});

app.post("/api/me/ai-server", rateLimitAuth, requireGoogleSession, (req, res) => {
    const sub = req.alfredSession.user.googleSub;
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const nowIso = new Date().toISOString();
    const pairings = loadPairings();
    const current = normalizeUserAccount(pairings.users[sub], null, null);

    if (body.enabled === false || body.clear === true) {
        current.aiServer.enabled = false;
        current.aiServer.tunnelUrl = null;
        current.aiServer.updatedAt = nowIso;
        current.updatedAt = nowIso;
        pairings.users[sub] = current;
        savePairings(pairings);
        return res.json({ success: true, account: sanitizeAccountForClient(current) });
    }

    const isValidNodeEndpoint = (u) => {
        if (!u || typeof u !== "string") return false;
        const s = u.trim();
        if (!s) return false;
        try {
            const parsed = new URL(s);
            if (!["http:", "https:"].includes(parsed.protocol)) return false;
            if (parsed.username || parsed.password) return false;
            return true;
        } catch (_) {
            return false;
        }
    };

    const rawMain = body.mainUrl !== undefined ? String(body.mainUrl || "").trim() : (body.tunnelUrl || body.aiServerUrl || "");
    const rawAlfred = body.alfredUrl !== undefined ? String(body.alfredUrl || "").trim() : null;
    const rawGervais = body.gervaisUrl !== undefined ? String(body.gervaisUrl || "").trim() : null;

    if (rawAlfred !== null && rawAlfred !== "") {
        if (!isValidNodeEndpoint(rawAlfred)) {
            return res.status(400).json({ success: false, error: "URL du nœud Alfred invalide (http/https requis, sans identifiants)." });
        }
        current.aiServer.alfredUrl = new URL(rawAlfred).toString().replace(/\/+$/, "");
    }
    if (rawGervais !== null && rawGervais !== "") {
        if (!isValidNodeEndpoint(rawGervais)) {
            return res.status(400).json({ success: false, error: "URL du nœud Gervais invalide (http/https requis, sans identifiants)." });
        }
        current.aiServer.gervaisUrl = new URL(rawGervais).toString().replace(/\/+$/, "");
    }

    const effectiveMainRaw = rawMain || current.aiServer.mainUrl || current.aiServer.tunnelUrl || current.tunnelUrl;
    const rawUrl = effectiveMainRaw;
    if (!isSafePersonalAiUrl(rawUrl)) {
        return res.status(400).json({
            success: false,
            error: "URL du serveur IA invalide : HTTPS public obligatoire, sans identifiants ni adresse locale/interne."
        });
    }

    const cleanUrl = new URL(String(rawUrl).trim()).toString().replace(/\/+$/, "");
    current.aiServer.enabled = true;
    current.tunnelUrl = cleanUrl;
    current.aiServer.tunnelUrl = cleanUrl;
    current.aiServer.mainUrl = cleanUrl;

    if (typeof body.provider === "string" && body.provider.trim()) {
        current.aiServer.provider = body.provider.trim().slice(0, 40);
    }
    if (typeof body.model === "string") {
        current.aiServer.model = body.model.trim().slice(0, 100);
    }
    if (body.redirectMode === "direct-https" || body.redirectMode === "proxy") {
        current.aiServer.redirectMode = body.redirectMode;
    }
    if (typeof body.apiKey === "string" && body.apiKey.trim()) {
        const encrypted = encryptAiSecret(body.apiKey.trim());
        if (!encrypted) {
            return res.status(503).json({
                success: false,
                error: "Chiffrement indisponible : clé secrète serveur non configurée."
            });
        }
        current.aiServer.apiKeyEncrypted = encrypted;
    }

    current.aiServer.updatedAt = nowIso;
    current.updatedAt = nowIso;
    pairings.users[sub] = current;
    savePairings(pairings);

    return res.json({ success: true, account: sanitizeAccountForClient(current) });
});

app.post("/api/me/devices/touch", rateLimitAuth, requireGoogleSession, (req, res) => {
    const sub = req.alfredSession.user.googleSub;
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const deviceLabel = typeof body.label === "string" ? body.label.trim().slice(0, 60) : "";
    const deviceId = buildDeviceIdFromReq(req, deviceLabel);
    const nowIso = new Date().toISOString();

    const pairings = loadPairings();
    const current = normalizeUserAccount(pairings.users[sub], null, null);
    const prevDev = current.devices[deviceId] || {};

    current.devices[deviceId] = {
        id: deviceId,
        label: deviceLabel || prevDev.label || "Appareil connecté",
        userAgent: String(req.headers["user-agent"] || "").slice(0, 140),
        linkedAt: prevDev.linkedAt || nowIso,
        lastSeenAt: nowIso,
        lastTunnelUrl: current.aiServer.tunnelUrl || current.tunnelUrl || null
    };
    current.updatedAt = nowIso;

    pairings.users[sub] = current;
    savePairings(pairings);

    return res.json({ success: true, device: current.devices[deviceId], account: sanitizeAccountForClient(current) });
});


const pendingAccountLinkTokens = new Map();
function pruneExpiredLinkTokens() {
  const now = Date.now();
  for (const [k, v] of pendingAccountLinkTokens.entries()) {
    if (!v || v.expiresAt <= now || v.used) pendingAccountLinkTokens.delete(k);
  }
}

app.get("/api/me/node-prefs", rateLimitAuth, requireGoogleSession, (req, res) => {
  const sub = req.alfredSession && req.alfredSession.user && req.alfredSession.user.googleSub;
  if (!sub) return res.status(401).json({ success: false, error: "Session invalide." });
  return res.json({ success: true, prefs: nodePrefs.get(sub) });
});

app.put("/api/me/node-prefs", rateLimitAuth, requireGoogleSession, (req, res) => {
  const sub = req.alfredSession && req.alfredSession.user && req.alfredSession.user.googleSub;
  if (!sub) return res.status(401).json({ success: false, error: "Session invalide." });
  try {
    const prefs = nodePrefs.update(sub, req.body && typeof req.body === "object" ? req.body : {});
    return res.json({ success: true, prefs });
  } catch (e) {
    return res.status(500).json({ success: false, error: e && e.message ? e.message : "Erreur sauvegarde préférences PC." });
  }
});


const _agentRateMap = new Map();
function rateLimitAgent(req, res, next) {
  const ip = String(req.ip || (req.socket && req.socket.remoteAddress) || "unknown");
  const now = Date.now();
  const entry = _agentRateMap.get(ip);
  if (!entry || entry.resetAt <= now) {
    _agentRateMap.set(ip, { count: 1, resetAt: now + 60000 });
    return next();
  }
  entry.count++;
  if (entry.count > 60) {
    return res.status(429).json({ success: false, error: "Trop de heartbeats." });
  }
  return next();
}

app.get("/api/me/agent-token", rateLimitAuth, requireGoogleSession, (req, res) => {
  const sub = req.alfredSession && req.alfredSession.user && req.alfredSession.user.googleSub;
  if (!sub) return res.status(401).json({ success: false, error: "Session invalide." });
  return res.json({ success: true, ...nodePool.getTokenMeta(sub) });
});

app.post("/api/me/agent-token", rateLimitAuth, requireGoogleSession, (req, res) => {
  const sub = req.alfredSession && req.alfredSession.user && req.alfredSession.user.googleSub;
  if (!sub) return res.status(401).json({ success: false, error: "Session invalide." });
  try {
    const label = req.body && typeof req.body.label === "string" ? req.body.label : "pc-local";
    const issued = nodePool.issueToken(sub, label);
    return res.json({ success: true, ...issued });
  } catch (e) {
    return res.status(500).json({ success: false, error: e.message || "Erreur génération jeton agent." });
  }
});

app.delete("/api/me/agent-token", rateLimitAuth, requireGoogleSession, (req, res) => {
  const sub = req.alfredSession && req.alfredSession.user && req.alfredSession.user.googleSub;
  if (!sub) return res.status(401).json({ success: false, error: "Session invalide." });
  return res.json({ success: true, ...nodePool.revokeToken(sub) });
});

app.get("/api/pool/status", (req, res) => {
  if (!req.alfredSession) return res.status(401).json({ success: false, error: "Authentification requise." });
  const sub = req.alfredSession.user && req.alfredSession.user.googleSub;
  const status = nodePool.getStatus({
    requesterId: sub,
    isAdmin: Boolean(req.alfredIsAdmin || isAdminSession(req.alfredSession)),
    getPrefs: (id) => nodePrefs.get(id),
  });
  return res.json({ success: true, pool: { ...status, queue: nodeQueue.stats() } });
});

app.post("/api/agent/heartbeat", rateLimitAgent, (req, res) => {
  const auth = nodePool.verifyAgentToken(req);
  if (!auth) return res.status(401).json({ success: false, error: "Jeton agent invalide." });
  try {
    const prefs = nodePrefs.get(auth.accountId);
    const out = nodePool.recordHeartbeat({
      tokenHash: auth.hash,
      accountId: auth.accountId,
      label: auth.label,
      payload: req.body,
      prefs,
    });
    return res.json({ success: true, prefs, ...out });
  } catch (e) {
    return res.status(500).json({ success: false, error: e.message || "Erreur heartbeat." });
  }
});

app.get("/api/agent/config", rateLimitAgent, (req, res) => {
  const auth = nodePool.verifyAgentToken(req);
  if (!auth) return res.status(401).json({ success: false, error: "Jeton agent invalide." });
  return res.json({ success: true, prefs: nodePrefs.get(auth.accountId) });
});

app.get("/api/agent/poll", rateLimitAgent, (req, res) => {
  const auth = nodePool.verifyAgentToken(req);
  if (!auth) return res.status(401).json({ success: false, error: "Jeton agent invalide." });
  const node = nodePool.getNode(auth.accountId);
  if (!node || !node.lastSeenAt || (Date.now() - node.lastSeenAt) > nodePool.ONLINE_TTL_MS) {
    return res.json({ success: true, job: null, effective: null, reason: "heartbeat_required" });
  }
  const prefs = nodePrefs.get(auth.accountId);
  const eff = nodePool.evaluateNode(node, prefs, Date.now());
  if (!eff.eligible) {
    return res.json({ success: true, job: null, effective: eff });
  }
  const job = nodeQueue.claimNext({
    accountId: auth.accountId,
    label: auth.label,
    models: (node.metrics && node.metrics.models) || [],
    maxThreads: eff.maxThreads,
  });
  return res.json({ success: true, job, effective: eff });
});

app.post("/api/agent/result", rateLimitAgent, (req, res) => {
  const auth = nodePool.verifyAgentToken(req);
  if (!auth) return res.status(401).json({ success: false, error: "Jeton agent invalide." });
  const body = req.body && typeof req.body === "object" ? req.body : {};
  const done = nodeQueue.completeJob({
    jobId: body.jobId,
    accountId: auth.accountId,
    ok: Boolean(body.ok),
    content: body.content,
    model: body.model,
    error: body.error,
  });
  if (!done.ok) {
    return res.status(done.status || 400).json({ success: false, error: done.error });
  }
  const prefs = nodePrefs.get(auth.accountId);
  const eff = nodePool.recordUsage(auth.accountId, done.durationSec, prefs);
  return res.json({ success: true, durationSec: done.durationSec, effective: eff });
});

app.post("/api/pool/test-job", rateLimitAuth, async (req, res) => {
  if (!req.alfredSession) {
    return res.status(401).json({ success: false, error: "Authentification requise." });
  }
  if (!req.alfredIsAdmin && !isAdminSession(req.alfredSession)) {
    return res.status(403).json({ success: false, error: "Accès administrateur requis." });
  }
  const body = req.body && typeof req.body === "object" ? req.body : {};
  const prompt = String(body.prompt || "Réponds uniquement OK.").trim().slice(0, 400);
  const model = typeof body.model === "string" ? body.model.trim().slice(0, 80) : "";
  const allowSelf = body.allowSelf !== false;
  const sub = req.alfredSession && req.alfredSession.user && req.alfredSession.user.googleSub;
  const claimTimeoutMs = Math.min(20000, Math.max(100, Number(body.claimTimeoutMs || 15000)));
  const result = await nodeQueue.enqueue({
    model,
    system: "Tu exécutes une vérification technique brève et sans contexte privé.",
    messages: [{ role: "user", content: prompt }],
    maxTokens: 64,
    excludeAccountId: allowSelf ? null : sub,
    claimTimeoutMs,
    runTimeoutMs: 30000,
  });
  return res.json({ success: Boolean(result.ok), result });
});

app.post("/api/me/link-token", rateLimitAuth, requireGoogleSession, (req, res) => {
  pruneExpiredLinkTokens();
  const sub = req.alfredSession.user.googleSub;
  const body = req.body && typeof req.body === "object" ? req.body : {};
  const pairings = loadPairings();
  const current = normalizeUserAccount(pairings.users[sub], null, null);
  const rawUrl = body.tunnelUrl || current.aiServer.tunnelUrl || current.tunnelUrl || "https://alfred-majordom.site";
  if (!isSafePersonalAiUrl(rawUrl)) {
    return res.status(400).json({
      success: false,
      error: "URL invalide : HTTPS public obligatoire, sans identifiants ni adresse locale/interne."
    });
  }
  const cleanUrl = new URL(String(rawUrl).trim()).toString().replace(/\/+$/, "");
  const provider = typeof body.provider === "string" && body.provider.trim() ? body.provider.trim().slice(0, 40) : (current.aiServer.provider || "custom-https");
  const model = typeof body.model === "string" ? body.model.trim().slice(0, 80) : (current.aiServer.model || "");
  const token = "alfred_lnk_" + crypto.randomBytes(18).toString("hex");
  const expiresAt = Date.now() + 15 * 60 * 1000;
  pendingAccountLinkTokens.set(token, {
    sub,
    tunnelUrl: cleanUrl,
    provider,
    model,
    expiresAt,
    used: false
  });
  const rawLlmUrl = typeof body.llmUrl === "string" ? body.llmUrl.trim() : "";
  let cleanLlmUrl = "";
  if (rawLlmUrl) {
    try {
      const parsedLlm = new URL(rawLlmUrl);
      if (parsedLlm.protocol === "http:" || parsedLlm.protocol === "https:") {
        cleanLlmUrl = parsedLlm.toString().replace(/\/+$/, "");
      }
    } catch (_) {}
  }
  const targetRole = ["both", "alfred", "gervais"].includes(body.targetRole) ? body.targetRole : "both";
  const distro = body.distro === "arch" ? "arch" : "debian";
  const bgMode = body.bgMode === "foreground" ? "foreground" : "service";

  const baseOrigin = (process.env.PUBLIC_BASE_URL || ("https://" + (req.get("host") || "alfred-majordom.site"))).replace(/\/+$/, "");
  const pkgCmd = distro === "arch" ? "sudo pacman -Syu --needed curl" : "sudo apt-get update && sudo apt-get install -y curl";
  const envPrefix = cleanLlmUrl ? `OLLAMA_URL="${cleanLlmUrl}" ALFRED_LLM_TARGET="${targetRole}" ` : `ALFRED_LLM_TARGET="${targetRole}" `;
  const claimReq = `${envPrefix}curl -sS -X POST "${baseOrigin}/api/link/claim" -H "Content-Type: application/json" -d '{"token":"${token}","tunnelUrl":"${cleanUrl}"}'`;
  const envFileBlock = `mkdir -p ~/.config/alfred-link && umask 077 && cat <<'EOF' > ~/.config/alfred-link/link.env\nALFRED_BASE_URL=${baseOrigin}\nTUNNEL_URL=${cleanUrl}\nOLLAMA_URL=${cleanLlmUrl}\nALFRED_LLM_TARGET=${targetRole}\nEOF`;
  const claimCommand = bgMode === "service"
    ? `${pkgCmd} && ${claimReq} && ${envFileBlock} && echo "Liaison enregistrée : ~/.config/alfred-link/link.env prêt pour l'agent local."`
    : `${pkgCmd} && ${claimReq}`;

  return res.json({
    success: true,
    token,
    tunnelUrl: cleanUrl,
    llmUrl: cleanLlmUrl || null,
    targetRole,
    distro,
    bgMode,
    expiresAt: new Date(expiresAt).toISOString(),
    claimCommand
  });
});

app.post("/api/link/claim", rateLimitAuth, (req, res) => {
  pruneExpiredLinkTokens();
  const body = req.body && typeof req.body === "object" ? req.body : {};
  const token = String(body.token || "").trim();
  const entry = pendingAccountLinkTokens.get(token);
  if (!entry || entry.used || entry.expiresAt <= Date.now()) {
    return res.status(400).json({ success: false, error: "Clé de liaison invalide ou expirée." });
  }
  const candidateUrl = body.tunnelUrl || entry.tunnelUrl;
  if (!isSafePersonalAiUrl(candidateUrl)) {
    return res.status(400).json({
      success: false,
      error: "URL du serveur IA invalide : HTTPS public obligatoire."
    });
  }
  const cleanUrl = new URL(String(candidateUrl).trim()).toString().replace(/\/+$/, "");
  const pairings = loadPairings();
  const current = normalizeUserAccount(pairings.users[entry.sub], null, null);
  const nowIso = new Date().toISOString();
  current.tunnelUrl = cleanUrl;
  current.aiServer = {
    enabled: true,
    tunnelUrl: cleanUrl,
    provider: typeof body.provider === "string" && body.provider.trim() ? body.provider.trim().slice(0, 40) : entry.provider,
    model: typeof body.model === "string" ? body.model.trim().slice(0, 80) : entry.model,
    redirectMode: "direct-https",
    apiKeyEncrypted: typeof body.apiKey === "string" && body.apiKey.trim() && typeof encryptAiSecret === "function"
      ? encryptAiSecret(body.apiKey.trim())
      : current.aiServer.apiKeyEncrypted,
    updatedAt: nowIso
  };
  current.updatedAt = nowIso;
  pairings.users[entry.sub] = current;
  savePairings(pairings);
  entry.used = true;
  pendingAccountLinkTokens.delete(token);
  return res.json({
    success: true,
    message: "Liaison enregistrée et activée sur le compte.",
    account: sanitizeAccountForClient(current)
  });
});

app.post("/api/curiosity/resolve", (req, res) => {
  try {
    const scopeId = resolveCuriosityScopeId(req);
    const questionId = typeof req.body?.questionId === "string" ? req.body.questionId.trim() : "";
    const synthesis = typeof req.body?.synthesis === "string" ? req.body.synthesis.trim() : "";

    if (!questionId || !synthesis) {
      return res.status(400).json({ ok: false, error: "questionId et synthesis sont requis." });
    }

    const { file, engine } = loadCuriosityEngineForScope(scopeId);
    const resolver = typeof engine.synthesizeAndResolve === "function"
      ? engine.synthesizeAndResolve.bind(engine)
      : (typeof engine.resolveQuestion === "function" ? engine.resolveQuestion.bind(engine) : null);

    if (!resolver) {
      return res.status(501).json({ ok: false, error: "Méthode de résolution absente sur CuriosityEngine." });
    }

    const resolved = resolver(questionId, synthesis);
    if (!resolved || resolved.ok === false) {
      return res.status(404).json({ ok: false, error: resolved?.error || "Question introuvable ou déjà résolue." });
    }

    engine.saveToFile(file);

    const snap = engine.getStateSnapshot({ timelineLimit: 10, questionsLimit: 8 });
    const topicObj = Array.isArray(snap.map?.prioritaire)
      ? [...snap.map.prioritaire, ...(snap.map.accessoire || []), ...(snap.map.optionnel || [])].find(t => t.id === resolved.topicId)
      : null;

    const pub = curiosityPot.publishToCommonCore(scopeId, {
      kind: "question_synthesis",
      topicId: resolved.topicId || null,
      topicLabel: topicObj?.label || resolved.topicId || "sujet-general",
      summary: synthesis,
      salience: topicObj?.salience ?? 0.6
    });

    return res.json({
      ok: true,
      scopeId,
      resolved,
      commonCore: pub.ok
        ? { shared: true, deduplicated: Boolean(pub.deduplicated), entry: pub.entry, totalContributions: pub.totalContributions }
        : { shared: false, code: pub.code, reason: pub.error }
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message || "Erreur résolution question" });
  }
});

app.get("/api/curiosity/common-contributions", (req, res) => {
  try {
    const topicFilter = typeof req.query.topic === "string" ? req.query.topic.trim().toLowerCase() : "";
    const rawLimit = Number(req.query.limit);
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(200, Math.floor(rawLimit))) : 50;

    const all = typeof curiosityPot.loadContributions === "function" ? curiosityPot.loadContributions() : [];
    const filtered = topicFilter
      ? all.filter(item => String(item.topic || "").toLowerCase().includes(topicFilter))
      : all;

    const items = filtered.slice(-limit).reverse();
    return res.json({
      ok: true,
      total: all.length,
      matched: filtered.length,
      returned: items.length,
      contributions: items
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message || "Erreur lecture contributions pot commun" });
  }
});

app.get("/api/curiosity/state", (req, res) => {
  try {
    const scopeId = resolveCuriosityScopeId(req);
    const { engine } = loadCuriosityEngineForScope(scopeId);
    const snap = engine.getStateSnapshot({
      timelineLimit: 12,
      questionsLimit: 10
    });
    res.json({
      ok: true,
      scopeId,
      readOnly: true,
      curiosity: snap
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message || "Erreur lecture curiosité" });
  }
});
// === END CURIOSITY ENGINE (READ-ONLY STATE PREVIEW) ===


app.post("/api/curiosity/tick", (req, res) => {
  try {
    const scopeId = resolveCuriosityScopeId(req);
    const requestedSteps = Number(req.body && req.body.steps);
    const steps = Number.isFinite(requestedSteps)
      ? Math.max(1, Math.min(2, Math.floor(requestedSteps)))
      : 1;

    const gate = curiosityPot.canRunTick(scopeId, {
      requireCommonPot: scopeId === "common-core",
      needsLocalCompute: false,
      needsGpu: false
    });

    if (!gate.allowed) {
      const status = gate.code === "CONSENT_REQUIRED" || gate.code === "COMMON_POT_DENIED" ? 403 : 429;
      return res.status(status).json({
        ok: false,
        scopeId,
        code: gate.code,
        error: gate.message,
        usage: gate.record.usage,
        quota: gate.record.quota
      });
    }

    const { file, engine } = loadCuriosityEngineForScope(scopeId);
    const t0 = Date.now();
    const results = [];
    for (let i = 0; i < steps; i += 1) {
      results.push(engine.tick());
    }
    engine.saveToFile(file);
    const elapsedSec = Math.max(0.01, (Date.now() - t0) / 1000);
    const updatedPot = curiosityPot.recordTickUsage(scopeId, elapsedSec);

    return res.json({
      ok: true,
      scopeId,
      stepsExecuted: results.length,
      curiosity: engine.getStateSnapshot({ timelineLimit: 10, questionsLimit: 8 }),
      pot: {
        consent: updatedPot.consent,
        quota: updatedPot.quota,
        usage: updatedPot.usage
      }
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message || "Erreur exécution tick curiosité" });
  }
});



const { duckDuckGoSearch, callGemini } = require("./research-service");

app.post("/api/curiosity/research", async (req, res) => {
  try {
    const sess = req.alfredSession || (typeof getSessionFromReq === "function" ? getSessionFromReq(req) : null);
    const sessionEmail = String(sess?.user?.email || sess?.email || "").trim().toLowerCase();
    const adminEmails = (process.env.ADMIN_GOOGLE_EMAILS || "dadd3n@gmail.com")
      .split(",")
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean);
    const isAdmin =
      sess?.user?.role === "admin" ||
      sess?.role === "admin" ||
      (sessionEmail && adminEmails.includes(sessionEmail));

    if (!isAdmin) {
      return res.status(403).json({ ok: false, error: "curiosity_admin_required" });
    }

    const query = String(req.body?.query || "").trim();
    const useGemini = req.body?.useGemini !== false;
    const personalKey = req.header("x-gemini-api-key") || req.body?.geminiApiKey || "";

    if (!query) {
      return res.status(400).json({ ok: false, error: "missing_query" });
    }

    const search = await duckDuckGoSearch(query, Number(req.body?.limit) || 5);
    let gemini = null;

    if (useGemini) {
      const contextLines = [
        search.abstract ? `Résumé DDG: ${search.abstract}` : "",
        ...search.results.map((r, i) => `[${i + 1}] ${r.snippet} (${r.url})`)
      ].filter(Boolean);

      const prompt = contextLines.length
        ? `Question: ${query}\n\nSources récentes:\n${contextLines.join("\n")}\n\nSynthétise de façon concise et factuelle.`
        : `Question: ${query}\n\nAucune source web structurée retournée. Réponds de façon concise en précisant les limites.`;

      gemini = await callGemini({
        prompt,
        systemInstruction: "Tu es l'assistant du serveur gervais. Sois précis, concis et factuel.",
        explicitKey: personalKey
      });
    }

    return res.json({
      ok: true,
      query,
      search,
      gemini
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message || "research_error" });
  }
});
app.get("/api/auth/google", rateLimitAuth, (req, res) => {
    const clientId = process.env.GOOGLE_CLIENT_ID;
    const redirectUri = process.env.GOOGLE_REDIRECT_URI || ((process.env.APP_BASE_URL || "https://alfred-majordom.site") + "/api/auth/google/callback");
    if (!clientId) {
        return res.status(503).json({ success: false, error: "GOOGLE_CLIENT_ID non configuré dans .env." });
    }
    const now = Date.now();
    for (const [k, v] of pendingOAuthStates.entries()) {
        if (now > v.expiresAt) pendingOAuthStates.delete(k);
    }
    const state = crypto.randomBytes(24).toString("hex");
    pendingOAuthStates.set(state, { createdAt: now, expiresAt: now + OAUTH_STATE_TTL_MS });

    const params = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: "code",
        scope: "openid email profile",
        state,
        prompt: "select_account"
    });
    res.redirect("https://accounts.google.com/o/oauth2/v2/auth?" + params.toString());
});

app.get("/api/auth/google/callback", rateLimitAuth, async (req, res) => {
    const { code, state, error } = req.query || {};
    const baseUrl = process.env.APP_BASE_URL || "https://alfred-majordom.site";
    const redirectUri = process.env.GOOGLE_REDIRECT_URI || (baseUrl + "/api/auth/google/callback");

    if (error || !code || !state) {
        return res.status(400).send("Authentification Google annulée ou invalide.");
    }
    const stateEntry = pendingOAuthStates.get(String(state));
    pendingOAuthStates.delete(String(state));
    if (!stateEntry || Date.now() > stateEntry.expiresAt) {
        return res.status(400).send("Paramètre state OAuth expiré ou invalide.");
    }

    const clientId = process.env.GOOGLE_CLIENT_ID;
    const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
    if (!clientId || !clientSecret) {
        return res.status(503).send("Identifiants Google OAuth manquants côté serveur.");
    }

    try {
        const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
                code: String(code),
                client_id: clientId,
                client_secret: clientSecret,
                redirect_uri: redirectUri,
                grant_type: "authorization_code"
            }).toString()
        });
        if (!tokenRes.ok) {
            return res.status(401).send("Échec de l'échange du code Google OAuth.");
        }
        const tokenJson = await tokenRes.json();
        const userInfoRes = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
            headers: { Authorization: "Bearer " + tokenJson.access_token }
        });
        if (!userInfoRes.ok) {
            return res.status(401).send("Impossible de récupérer le profil Google.");
        }
        const profile = await userInfoRes.json();
        if (!profile || !profile.sub) {
            return res.status(401).send("Profil Google incomplet.");
        }

        const pairings = loadPairings();
        const existing = pairings.users[profile.sub] || {};
        // === ALFRED AUTO APPROVE GOOGLE ===
        const autoApproveEnabled = process.env.AUTO_APPROVE_GOOGLE !== "false";
        const hasVerifiedEmail = Boolean(profile.email && profile.email_verified !== false);
        const approvedTunnelUrl =
            autoApproveEnabled && hasVerifiedEmail && typeof isValidHttpsTunnelUrl === "function" && isValidHttpsTunnelUrl(baseUrl)
                ? new URL(baseUrl.trim()).toString().replace(/\/+$/, "")
                : null;
        if (approvedTunnelUrl && !existing.tunnelUrl) {
            existing.tunnelUrl = approvedTunnelUrl;
        }
        // === END ALFRED AUTO APPROVE GOOGLE ===
        const updatedRecord = {
            googleSub: profile.sub,
            email: profile.email || existing.email || "",
            name: profile.name || existing.name || "",
            tunnelUrl: existing.tunnelUrl || null,
            updatedAt: new Date().toISOString()
        };
        pairings.users[profile.sub] = updatedRecord;
        savePairings(pairings);

        const now = Date.now();
        for (const [k, v] of activeSessions.entries()) {
            if (now > v.expiresAt) activeSessions.delete(k);
        }
        const sid = crypto.randomBytes(32).toString("hex");
        activeSessions.set(sid, {
            user: {
                googleSub: updatedRecord.googleSub,
                email: updatedRecord.email,
                name: updatedRecord.name
            },
            createdAt: now,
            expiresAt: now + SESSION_TTL_MS
        });
        saveSessionsToDisk();

        const isHttps = baseUrl.startsWith("https://") || req.secure || req.headers["x-forwarded-proto"] === "https";
        const cookieParts = [
            SESSION_COOKIE_NAME + "=" + encodeURIComponent(sid),
            "Path=/",
            "HttpOnly",
            "SameSite=Lax",
            "Max-Age=" + Math.floor(SESSION_TTL_MS / 1000)
        ];
        if (isHttps) cookieParts.push("Secure");
        res.setHeader("Set-Cookie", cookieParts.join("; "));
        return res.redirect(baseUrl + "/");
    } catch (err) {
        console.error("[SERGE/OAuth] Erreur callback:", err.message);
        return res.status(500).send("Erreur interne lors de la connexion Google.");
    }
});

app.get("/api/session/status", rateLimitAuth, (req, res) => {
    const sess = getSessionFromReq(req);
    if (!sess) {
        return res.json({ success: true, authenticated: false, isAdmin: false, hasOwnAi: false, user: null, tunnelUrl: null });
    }
    const pairings = loadPairings();
    const record = pairings.users[sess.user.googleSub] || {};
    return res.json({
        success: true,
        authenticated: true,
        isAdmin: isAdminSession(sess),
        hasOwnAi: hasOwnAiServer(sess),
        authProvider: sess.authProvider || "google",
        user: sess.user,
        tunnelUrl: record.tunnelUrl || null
    });
});

app.post("/api/session/pair-tunnel", rateLimitAuth, requireGoogleSession, (req, res) => {
    const { tunnelUrl } = req.body || {};
    if (!isValidHttpsTunnelUrl(tunnelUrl)) {
        return res.status(400).json({
            success: false,
            error: "URL de tunnel invalide : une URL HTTPS publique sans identifiants ni adresse locale est requise."
        });
    }
    const cleanUrl = new URL(tunnelUrl.trim()).toString().replace(/\/+$/, "");
    const pairings = loadPairings();
    const sub = req.alfredSession.user.googleSub;
    const existing = pairings.users[sub] || {
        googleSub: sub,
        email: req.alfredSession.user.email || "",
        name: req.alfredSession.user.name || ""
    };
    existing.tunnelUrl = cleanUrl;
    existing.updatedAt = new Date().toISOString();
    pairings.users[sub] = existing;
    savePairings(pairings);

    return res.json({
        success: true,
        tunnelUrl: existing.tunnelUrl
    });
});

app.post("/api/session/logout", rateLimitAuth, (req, res) => {
    const sess = getSessionFromReq(req);
    if (sess) { activeSessions.delete(sess.sid); saveSessionsToDisk(); }
    res.setHeader("Set-Cookie", SESSION_COOKIE_NAME + "=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0");
    return res.json({ success: true });
});

function getSafePublicOrigin(req) {
    const envBase = String(process.env.PUBLIC_BASE_URL || "").trim().replace(/\/+$/, "");
    if (envBase) return envBase;
    const host = String(req.get("host") || "").toLowerCase();
    const allowed = new Set(["alfred-majordom.site", "www.alfred-majordom.site", "localhost:3000", "127.0.0.1:3000"]);
    if (allowed.has(host)) {
        const proto = (req.secure || req.headers["x-forwarded-proto"] === "https" || (!host.startsWith("127.") && !host.startsWith("localhost"))) ? "https" : "http";
        return `${proto}://${host}`;
    }
    return "https://alfred-majordom.site";
}

function isSameOriginOk(req) {
    const origin = req.headers.origin;
    if (!origin) return true;
    try {
        const oHost = new URL(String(origin)).host.toLowerCase();
        const rHost = String(req.get("host") || "").toLowerCase();
        const pubHost = new URL(getSafePublicOrigin(req)).host.toLowerCase();
        return oHost === rHost || oHost === pubHost;
    } catch (_) {
        return false;
    }
}

function setAlfredSessionCookie(req, res, sid) {
    const baseUrl = getSafePublicOrigin(req);
    const isHttps = baseUrl.startsWith("https://") || req.secure || req.headers["x-forwarded-proto"] === "https";
    const parts = [
        SESSION_COOKIE_NAME + "=" + encodeURIComponent(sid),
        "Path=/",
        "HttpOnly",
        "SameSite=Lax",
        "Max-Age=" + Math.floor(SESSION_TTL_MS / 1000)
    ];
    if (isHttps) parts.push("Secure");
    res.setHeader("Set-Cookie", parts.join("; "));
}

function revokeUserSessions(accountId) {
    let changed = false;
    for (const [sid, sess] of activeSessions.entries()) {
        if (sess && sess.user && sess.user.googleSub === accountId) {
            activeSessions.delete(sid);
            changed = true;
        }
    }
    if (changed) saveSessionsToDisk();
}

function ensureLocalPairingRecord(accountId, email, name) {
    const pairings = loadPairings();
    if (!pairings.users[accountId]) {
        pairings.users[accountId] = normalizeUserAccount(null, { sub: accountId, email, name }, null);
        savePairings(pairings);
    }
    return pairings.users[accountId];
}

app.get("/api/me/local-password", rateLimitAuth, requireGoogleSession, (req, res) => {
    const sess = req.alfredSession;
    if (sess.localAdmin) return res.status(403).json({ success: false, error: "Compte local-admin non modifiable ici." });
    const sub = sess.user && sess.user.googleSub;
    const rec = localAuth.getByAccountId(sub);
    return res.json({
        success: true,
        hasPassword: Boolean(rec),
        email: (rec && rec.email) || (sess.user && sess.user.email) || "",
        updatedAt: rec ? rec.updatedAt : null
    });
});

app.post("/api/me/local-password", rateLimitAuth, requireGoogleSession, async (req, res) => {
    if (!isSameOriginOk(req)) return res.status(403).json({ success: false, error: "Origine refusée." });
    const sess = req.alfredSession;
    if (sess.localAdmin || !sess.user || !sess.user.googleSub || !sess.user.email) {
        return res.status(403).json({ success: false, error: "Session utilisateur requise." });
    }
    try {
        const body = req.body && typeof req.body === "object" ? req.body : {};
        const r = await localAuth.setPasswordForAuthenticated({
            accountId: sess.user.googleSub,
            email: sess.user.email,
            name: sess.user.name || "",
            newPassword: body.newPassword,
            currentPassword: body.currentPassword
        });
        if (!r.ok) return res.status(r.status || 400).json({ success: false, error: r.error });
        return res.json({ success: true, email: r.email, updatedAt: r.updatedAt });
    } catch (err) {
        console.error("[LOCAL-AUTH] setPassword:", err.message);
        return res.status(500).json({ success: false, error: "Erreur serveur." });
    }
});

app.post("/api/auth/local/login", rateLimitAuth, async (req, res) => {
    if (!isSameOriginOk(req)) return res.status(403).json({ success: false, error: "Origine refusée." });
    try {
        const body = req.body && typeof req.body === "object" ? req.body : {};
        const r = await localAuth.loginLocal({ email: body.email, password: body.password });
        if (!r.ok) return res.status(r.status || 401).json({ success: false, error: r.error });

        const rec = ensureLocalPairingRecord(r.user.accountId, r.user.email, r.user.name);
        const sid = crypto.randomBytes(32).toString("hex");
        const now = Date.now();
        activeSessions.set(sid, {
            user: {
                googleSub: r.user.accountId,
                email: r.user.email,
                name: (rec && rec.name) || r.user.name
            },
            authProvider: "local",
            createdAt: now,
            expiresAt: now + SESSION_TTL_MS
        });
        saveSessionsToDisk();
        setAlfredSessionCookie(req, res, sid);
        return res.json({
            success: true,
            user: { email: r.user.email, name: (rec && rec.name) || r.user.name }
        });
    } catch (err) {
        console.error("[LOCAL-AUTH] login:", err.message);
        return res.status(500).json({ success: false, error: "Erreur lors de la connexion." });
    }
});

app.post("/api/auth/local/register", rateLimitAuth, async (req, res) => {
    if (!isSameOriginOk(req)) return res.status(403).json({ success: false, error: "Origine refusée." });
    const genericMsg = "Si cette adresse est disponible, un courriel de vérification vient d'être envoyé.";
    try {
        if (!process.env.EMAIL_HOST || !process.env.EMAIL_USER || !process.env.EMAIL_PASS) {
            return res.status(503).json({ success: false, error: "L'envoi de courriels n'est pas configuré sur le serveur." });
        }
        const body = req.body && typeof req.body === "object" ? req.body : {};
        const blocked = new Set(ADMIN_EMAILS_LIST);
        const pairings = loadPairings();
        for (const rec of Object.values((pairings && pairings.users) || {})) {
            if (rec && rec.email) blocked.add(String(rec.email).trim().toLowerCase());
        }
        const r = await localAuth.registerLocal({
            email: body.email,
            name: body.name,
            password: body.password,
            blockedEmails: blocked
        });
        if (!r.ok) return res.status(r.status || 400).json({ success: false, error: r.error });

        if (r.sendEmail) {
            const verifyUrl = `${getSafePublicOrigin(req)}/api/auth/local/verify?token=${encodeURIComponent(r.token)}`;
            transporter.sendMail({
                from: `"alfred - MajorDOM" <${process.env.EMAIL_USER}>`,
                to: r.email,
                subject: "Vérifiez votre compte Alfred MajorDOM",
                text: `Bonjour ${r.name},\n\nConfirmez votre adresse en ouvrant ce lien (valable 24 h) :\n${verifyUrl}\n\nSi vous n'êtes pas à l'origine de cette demande, ignorez ce courriel.`
            }).catch((e) => console.error("[LOCAL-AUTH] Erreur SMTP verify:", e.message));
        }
        return res.json({ success: true, message: genericMsg });
    } catch (err) {
        console.error("[LOCAL-AUTH] register:", err.message);
        return res.status(500).json({ success: false, error: "Erreur lors de l'inscription." });
    }
});

app.get("/api/auth/local/verify", rateLimitAuth, (req, res) => {
    const r = localAuth.verifyEmailToken(req.query.token);
    if (!r.ok) {
        return res.status(400).send(
            "<!doctype html><html lang='fr'><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'><title>Vérification</title></head>" +
            "<body style='background:#0f172a;color:#f8fafc;font-family:system-ui;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:16px;text-align:center;'>" +
            "<div style='max-width:420px;background:#1e293b;padding:24px;border-radius:12px;border:1px solid #334155;'>" +
            "<h2 style='margin-top:0;color:#fca5a5;'>Lien invalide ou expiré</h2><p>Demandez un nouveau lien depuis le formulaire d'inscription.</p>" +
            "<a href='/' style='display:inline-block;margin-top:12px;padding:10px 18px;border-radius:8px;background:#2563eb;color:#fff;text-decoration:none;font-weight:600;'>Retour à Alfred</a></div></body></html>"
        );
    }
    ensureLocalPairingRecord(r.accountId, r.email, r.name);
    return res.redirect("/?auth_verified=1");
});

app.post("/api/auth/local/forgot", rateLimitAuth, async (req, res) => {
    if (!isSameOriginOk(req)) return res.status(403).json({ success: false, error: "Origine refusée." });
    const genericMsg = "Si un compte local correspond à cette adresse, un lien de réinitialisation a été envoyé.";
    try {
        if (!process.env.EMAIL_HOST || !process.env.EMAIL_USER || !process.env.EMAIL_PASS) {
            return res.status(503).json({ success: false, error: "L'envoi de courriels n'est pas configuré sur le serveur." });
        }
        const body = req.body && typeof req.body === "object" ? req.body : {};
        const r = localAuth.createResetToken(body.email);
        if (r.sendEmail) {
            const resetUrl = `${getSafePublicOrigin(req)}/?reset_token=${encodeURIComponent(r.token)}`;
            transporter.sendMail({
                from: `"alfred - MajorDOM" <${process.env.EMAIL_USER}>`,
                to: r.email,
                subject: "Réinitialisation du mot de passe Alfred MajorDOM",
                text: `Pour choisir un nouveau mot de passe (lien valable 30 min) :\n${resetUrl}\n\nSi vous n'avez rien demandé, ignorez ce courriel.`
            }).catch((e) => console.error("[LOCAL-AUTH] Erreur SMTP reset:", e.message));
        }
        return res.json({ success: true, message: genericMsg });
    } catch (err) {
        console.error("[LOCAL-AUTH] forgot:", err.message);
        return res.status(500).json({ success: false, error: "Erreur serveur." });
    }
});

app.post("/api/auth/local/reset", rateLimitAuth, async (req, res) => {
    if (!isSameOriginOk(req)) return res.status(403).json({ success: false, error: "Origine refusée." });
    try {
        const body = req.body && typeof req.body === "object" ? req.body : {};
        const r = await localAuth.resetPasswordWithToken({ rawToken: body.token, newPassword: body.password });
        if (!r.ok) return res.status(r.status || 400).json({ success: false, error: r.error });
        revokeUserSessions(r.accountId);
        return res.json({ success: true, message: "Mot de passe mis à jour. Vous pouvez vous connecter." });
    } catch (err) {
        console.error("[LOCAL-AUTH] reset:", err.message);
        return res.status(500).json({ success: false, error: "Erreur serveur." });
    }
});

app.post("/api/session/set-sid", rateLimitAuth, (req, res) => {
    const sid = req.body && typeof req.body.sid === "string" ? req.body.sid.trim() : "";
    if (!sid || sid.length < 16 || sid.length > 256 || !/^[a-zA-Z0-9._-]+$/.test(sid)) {
        return res.status(400).json({ success: false, error: "Format de SID invalide." });
    }
    if (typeof loadSessionsFromDisk === "function" && activeSessions.size === 0) {
        try { loadSessionsFromDisk(); } catch (_) {}
    }
    const sess = activeSessions.get(sid);
    if (!sess) {
        return res.status(404).json({ success: false, error: "SID introuvable dans les sessions actives." });
    }
    if (Date.now() > sess.expiresAt) {
        activeSessions.delete(sid);
        if (typeof saveSessionsToDisk === "function") {
            try { saveSessionsToDisk(); } catch (_) {}
        }
        return res.status(401).json({ success: false, error: "Cette session (SID) est expirée." });
    }
    const baseUrl = process.env.APP_BASE_URL || "https://alfred-majordom.site";
    const isHttps = baseUrl.startsWith("https://") || req.secure || req.headers["x-forwarded-proto"] === "https";
    const maxAgeSec = Math.max(60, Math.floor((sess.expiresAt - Date.now()) / 1000));
    const cookieParts = [
        SESSION_COOKIE_NAME + "=" + encodeURIComponent(sid),
        "Path=/",
        "HttpOnly",
        "SameSite=Lax",
        "Max-Age=" + maxAgeSec
    ];
    if (isHttps) cookieParts.push("Secure");
    res.setHeader("Set-Cookie", cookieParts.join("; "));
    return res.json({
        success: true,
        user: sess.user || null,
        expiresAt: sess.expiresAt
    });
});



const _customPath = require("path");
const CUSTOM_PROMPTS_PATH = _customPath.join(__dirname, "data", "custom_prompts.json");
const CUSTOM_ASSISTANTS_PATH = _customPath.join(__dirname, "data", "custom_assistants.json");

function readJsonList(filePath) {
  try {
    if (!fs.existsSync(filePath)) return [];
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

function writeJsonList(filePath, list) {
  fs.mkdirSync(_customPath.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(list, null, 2), "utf8");
}

app.get("/api/custom-prompts", (req, res) => {
  res.json({ success: true, prompts: readJsonList(CUSTOM_PROMPTS_PATH) });
});

app.post("/api/custom-prompts", (req, res) => {
  const { id, name, content } = req.body || {};
  const cleanName = String(name || "").trim();
  const cleanContent = String(content || "").trim();
  if (!cleanName || !cleanContent) {
    return res.status(400).json({ success: false, error: "Nom et contenu requis." });
  }
  const list = readJsonList(CUSTOM_PROMPTS_PATH);
  if (id) {
    const idx = list.findIndex((p) => p.id === id);
    if (idx !== -1) {
      list[idx] = { ...list[idx], name: cleanName, content: cleanContent, updatedAt: new Date().toISOString() };
      writeJsonList(CUSTOM_PROMPTS_PATH, list);
      return res.json({ success: true, prompt: list[idx], prompts: list });
    }
  }
  const item = {
    id: "sp_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 6),
    name: cleanName,
    content: cleanContent,
    updatedAt: new Date().toISOString()
  };
  list.push(item);
  writeJsonList(CUSTOM_PROMPTS_PATH, list);
  res.json({ success: true, prompt: item, prompts: list });
});

app.delete("/api/custom-prompts/:id", (req, res) => {
  const id = req.params.id;
  const list = readJsonList(CUSTOM_PROMPTS_PATH).filter((p) => p.id !== id);
  writeJsonList(CUSTOM_PROMPTS_PATH, list);
  res.json({ success: true, prompts: list });
});

app.get("/api/custom-assistants", (req, res) => {
  res.json({ success: true, assistants: readJsonList(CUSTOM_ASSISTANTS_PATH) });
});

app.post("/api/custom-assistants", (req, res) => {
  const { id, name, description, promptId, systemPrompt } = req.body || {};
  const cleanName = String(name || "").trim();
  if (!cleanName) {
    return res.status(400).json({ success: false, error: "Nom d'assistant requis." });
  }
  const list = readJsonList(CUSTOM_ASSISTANTS_PATH);
  const payload = {
    name: cleanName,
    description: String(description || "").trim(),
    promptId: promptId || "",
    systemPrompt: String(systemPrompt || "").trim(),
    updatedAt: new Date().toISOString()
  };
  if (id) {
    const idx = list.findIndex((a) => a.id === id);
    if (idx !== -1) {
      list[idx] = { ...list[idx], ...payload };
      writeJsonList(CUSTOM_ASSISTANTS_PATH, list);
      return res.json({ success: true, assistant: list[idx], assistants: list });
    }
  }
  const item = {
    id: "as_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 6),
    ...payload
  };
  list.push(item);
  writeJsonList(CUSTOM_ASSISTANTS_PATH, list);
  res.json({ success: true, assistant: item, assistants: list });
});

app.delete("/api/custom-assistants/:id", (req, res) => {
  const id = req.params.id;
  const list = readJsonList(CUSTOM_ASSISTANTS_PATH).filter((a) => a.id !== id);
  writeJsonList(CUSTOM_ASSISTANTS_PATH, list);
  res.json({ success: true, assistants: list });
});

app.get("/api/resource-schedule", (req, res) => {
  try {
    const sched = typeof readResourceSchedule === "function" ? readResourceSchedule() : {};
    res.json({ success: true, schedule: sched });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.put("/api/resource-schedule", requireGoogleSession, (req, res) => {
  try {
    const dataDir = require("path").join(__dirname, "data");
    if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
    const current = typeof readResourceSchedule === "function" ? readResourceSchedule() : {};
    const body = req.body || {};
    const nextSchedule = {
      ...current,
      totalMemoryGb: Number(body.totalMemoryGb ?? current.totalMemoryGb ?? 16),
      userSystemMemoryGb: Number(body.userSystemMemoryGb ?? current.userSystemMemoryGb ?? 6),
      globalSystemMemoryGb: Number(body.globalSystemMemoryGb ?? current.globalSystemMemoryGb ?? 6),
      cpuLimitPercent: Number(body.cpuLimitPercent ?? current.cpuLimitPercent ?? 70),
      communitySharePercent: Math.min(Math.max(Number(body.communitySharePercent ?? current.communitySharePercent ?? 25), 0), 100),
      maxIdleConcurrency: Number(body.maxIdleConcurrency ?? current.maxIdleConcurrency ?? 1),
      curiosityIntervalMs: Number(body.curiosityIntervalMs ?? current.curiosityIntervalMs ?? 45000),
      activeHoursStart: String(body.activeHoursStart || current.activeHoursStart || "07:00"),
      activeHoursEnd: String(body.activeHoursEnd || current.activeHoursEnd || "23:30"),
      curiositySchedule: {
        enabled: Boolean(body.curiositySchedule?.enabled ?? true),
        start: String(body.curiositySchedule?.start || current.curiositySchedule?.start || "08:00"),
        end: String(body.curiositySchedule?.end || current.curiositySchedule?.end || "22:00")
      },
      maintenanceSchedule: {
        enabled: Boolean(body.maintenanceSchedule?.enabled ?? true),
        start: String(body.maintenanceSchedule?.start || current.maintenanceSchedule?.start || "02:00"),
        end: String(body.maintenanceSchedule?.end || current.maintenanceSchedule?.end || "04:00")
      }
    };
    const targetFile = require("path").join(dataDir, "resource_schedule.json");
    fs.writeFileSync(targetFile, JSON.stringify(nextSchedule, null, 2), "utf8");
    res.json({ success: true, schedule: nextSchedule });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get("/api/maintenance/status", (req, res) => {
  try {
    const dataDir = _customPath.join(__dirname, "data");
    const filesToCheck = ["interest.json", "threads.json", "system_prompt.txt", "resource_schedule.json"];
    const files = filesToCheck.map((name) => {
      const full = _customPath.join(dataDir, name);
      if (!fs.existsSync(full)) return { name, exists: false, bytes: 0 };
      const st = fs.statSync(full);
      return { name, exists: true, bytes: st.size, updatedAt: st.mtime.toISOString() };
    });
    const allDataFiles = fs.existsSync(dataDir) ? fs.readdirSync(dataDir) : [];
    const backupCount = allDataFiles.filter((f) => f.includes(".bak.") || f.includes(".backup.")).length;
    let logTail = "";
    const logPath = _customPath.join(__dirname, "server.log");
    if (fs.existsSync(logPath)) {
      const lines = fs.readFileSync(logPath, "utf8").split(/\r?\n/).filter(Boolean);
      logTail = lines.slice(-12).join("\n");
    }
    res.json({ success: true, pid: process.pid, uptimeSec: Math.round(process.uptime()), files, backupCount, logTail });
  } catch (e) {
    res.status(500).json({ success: false, error: e && e.message ? e.message : "Erreur état maintenance" });
  }
});

app.post("/api/maintenance/prune-backups", (req, res) => {
  try {
    const dataDir = _customPath.join(__dirname, "data");
    if (!fs.existsSync(dataDir)) return res.json({ success: true, removed: 0 });
    let removed = 0;
    for (const entry of fs.readdirSync(dataDir)) {
      if (entry.includes(".bak.") || entry.includes(".backup.")) {
        fs.unlinkSync(_customPath.join(dataDir, entry));
        removed += 1;
      }
    }
    res.json({ success: true, removed });
  } catch (e) {
    res.status(500).json({ success: false, error: e && e.message ? e.message : "Erreur nettoyage sauvegardes" });
  }
});

app.listen(PORT, '0.0.0.0', () => {
    console.log(`Le serveur alfred-majordom est en ligne sur le port ${PORT}`);
    console.log("Nettoyage du répertoire des fichiers temporaires...");
    clearDirectory(GENERATED_FILES_DIR);
    warmUpOllama();
});

