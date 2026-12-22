"use strict";
const crypto = require("crypto");
const path = require("path");

const SYSTEM_HINT = `

[OUTIL SANDBOX DISPONIBLE — DÉPLOIEMENT AUTOMATIQUE]
Pour créer une page ou application web pour l'utilisateur, fournis les fichiers avec ces balises exactes (sans JSON) :
[[sbx-file: index.html]]
...contenu complet...
[[/sbx-file]]
Privilégie un seul fichier index.html (avec <style> et <script> intégrés) pour les mini-apps simples ; sinon utilise exactement ./style.css et ./app.js.
Ne mets JAMAIS les balises [[sbx-file: ...]] à l'intérieur de blocs de code Markdown (pas de triple backtick autour).
Produis du code 100% complet et immédiatement fonctionnel : INTERDIT d'écrire un brouillon, un squelette, un TODO, 'à définir' ou des commentaires remplaçant du code (écris chaque bouton, style et fonction JS en entier). Inclus *, *::before, *::after { box-sizing: border-box; } et html, body { margin: 0; max-width: 100%; overflow-x: hidden; }. Autonome, sans backend ni CDN obligatoire.
N'invente aucune URL et ne demande JAMAIS à l'utilisateur de créer les fichiers ou d'ouvrir index.html : le serveur déploie automatiquement et ajoutera le lien /s/<slug>/.
Termine par une courte explication en français.`;

function isSandboxIntent(prompt) {
  const p = String(prompt || "").trim();
  if (!p) return false;
  if (/^\/sandbox(\s|$)/i.test(p)) return true;
  const isQuestion = /^(c['’]est quoi|qu['’]est[- ]ce|explique|comment fonctionne|pourquoi|d[ée]finis|quelle? est)\b/i.test(p);
  if (isQuestion) return false;
  if (/\b(sandbox|d[ée]ploie[rz]?|aper[cç]u\s+live|pr[ée]visualis\w*)\b/i.test(p)) return true;
  const verb = /\b(cr[ée]e[rz]?|fais|faire|g[ée]n[èe]re[rz]?|construi[st]|d[ée]veloppe[rz]?|code[rz]?|fabrique[rz]?|con[cç]oi[st]|b[âa]ti[st]|build|create|make)\b/i;
  const target = /\b(web\s*app|app\s+web|application\s+web|mini[- ]?app|mini[- ]?site|site\s+web|page\s+web|page\s+html|interface\s+web|dashboard|tableau\s+de\s+bord|calculatrice|minuteur|chronom[èe]tre|timer|pomodoro|convertisseur|todo|to-do|kanban|landing\s+page|formulaire|prototype\s+web|jeu\s+(?:web|html|en\s+js|javascript))\b/i;
  return verb.test(p) && target.test(p);
}

function cleanRelPath(raw) {
  const p = String(raw || "").trim().replace(/^["'`]+|["'`]+$/g, "").replace(/\\/g, "/").replace(/^(\.\/|\/)+/, "");
  if (!p || p.includes("..") || p === ".sandbox.json" || p.length > 100) return null;
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/.test(p)) return null;
  return p;
}

function unwrapFence(txt) {
  const s = String(txt || "").trim();
  const m = s.match(/^```[a-zA-Z0-9_+-]*[ \t]*\r?\n([\s\S]*?)\r?\n```$/);
  return m ? m[1] : String(txt || "").replace(/^\r?\n+|\r?\n+$/g, "");
}

function wrapHtml(code, lang) {
  const t = String(code || "").trim();
  if (lang === "svg" || (/^<svg\b/i.test(t) && !/<html\b/i.test(t))) {
    return `<!doctype html>\n<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0f172a;}</style></head><body>${t}</body></html>`;
  }
  if (/<!doctype\b|<html\b/i.test(t)) return code;
  return `<!doctype html>\n<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{font-family:system-ui,sans-serif;padding:16px;}</style></head><body>\n${code}\n</body></html>`;
}

function extractFiles(text) {
  const src = String(text || "");
  const files = {};
  const tagRe = /\[\[sbx-file:\s*([^\]]+?)\s*\]\][ \t]*\r?\n?([\s\S]*?)\r?\n?[ \t]*\[\[\/sbx-file\]\]/gi;
  let m;
  while ((m = tagRe.exec(src)) !== null) {
    const rel = cleanRelPath(m[1]);
    if (!rel) continue;
    const content = unwrapFence(m[2]);
    if (content.trim()) files[rel] = content;
  }
  if (Object.keys(files).length) return { files, usedTags: true };

  // Fallback : balise [[sbx-file: ...]] non fermée
  const openRe = /\[\[sbx-file:\s*([^\]]+?)\s*\]\][ \t]*\r?\n?([\s\S]*?)(?=\n[ \t]*\[\[sbx-file:|\n[ \t]*```[ \t]*(?:\r?\n|$)|$)/gi;
  while ((m = openRe.exec(src)) !== null) {
    const rel = cleanRelPath(m[1]);
    if (!rel) continue;
    let content = unwrapFence(m[2]).replace(/^\s*```[a-zA-Z0-9_+-]*[ \t]*\r?\n/, "");
    if (/\.html?$/i.test(rel)) {
      const end = content.search(/<\/html>/i);
      if (end !== -1) content = content.slice(0, end + 7);
    }
    if (content.trim().length >= 30) files[rel] = content;
  }
  if (Object.keys(files).length) return { files, usedTags: true };

  // Fallback : plus gros bloc ```html / ```htm / ```svg
  const blockRe = /```(html|htm|svg)[ \t]*\r?\n([\s\S]*?)```/gi;
  let best = null;
  while ((m = blockRe.exec(src)) !== null) {
    const lang = m[1].toLowerCase();
    const code = m[2];
    const minLen = lang === "svg" ? 40 : 80;
    if (code.trim().length >= minLen && (!best || code.length > best.code.length)) {
      best = { lang, code };
    }
  }
  if (best) return { files: { "index.html": wrapHtml(best.code, best.lang) }, usedTags: false };
  return null;
}

function replaceTags(text, replacement = "") {
  const rep = replacement === "" ? "\n\n" : replacement;
  return String(text || "")
    .replace(/\n{0,2}(?:```[a-zA-Z0-9_+-]*[ \t]*\r?\n[ \t]*)?\[\[sbx-file:\s*[^\]]+?\]\][\s\S]*?\[\[\/sbx-file\]\](?:[ \t]*\r?\n[ \t]*```[ \t]*)?\n{0,2}/gi, rep)
    .replace(/\[\[sbx-file:\s*[^\]]+?\]\][ \t]*\r?\n?(?:```[a-zA-Z0-9_+-]*[ \t]*\r?\n)?(?:<!doctype[\s\S]*?<\/html>|<html[\s\S]*?<\/html>)(?:[ \t]*\r?\n```[ \t]*)?/gi, rep)
    .replace(/\[\[\/?sbx-file(?::[^\]]*)?\]\]/gi, "")
    .replace(/```[a-zA-Z0-9_+-]*[ \t]*\r?\n\s*```/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function tagsToMarkdown(text) {
  return String(text || "").replace(/\[\[sbx-file:\s*([^\]]+?)\s*\]\][ \t]*\r?\n?([\s\S]*?)\r?\n?[ \t]*\[\[\/sbx-file\]\]/gi, (_, rawName, body) => {
    const name = cleanRelPath(rawName) || "fichier.txt";
    const ext = path.extname(name).slice(1).toLowerCase() || "txt";
    return `\n\n**${name}**\n\`\`\`${ext}\n${unwrapFence(body)}\n\`\`\`\n`;
  });
}

function makeSlug() {
  return crypto.randomUUID();
}

async function deployApp(prompt, files, opts = {}) {
  const baseUrl = String(process.env.SANDBOX_URL || "http://100.107.131.95:4100").replace(/\/+$/, "");
  const token = String(process.env.SANDBOX_TOKEN || "").trim();
  if (!token) return { ok: false, error: "SANDBOX_TOKEN manquant" };
  const slug = opts.slug || makeSlug(prompt);
  const visibility = opts.visibility === "public" ? "public" : "private";
  const ttlHours = Math.min(72, Math.max(1, Number(opts.ttlHours || 24)));
  try {
    const res = await fetch(`${baseUrl}/api/apps`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ slug, visibility, ttlHours, files }),
      signal: AbortSignal.timeout(10000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.slug) return { ok: false, error: data.error || `HTTP ${res.status}` };
    return { ok: true, ...data };
  } catch (e) {
    return { ok: false, error: e.message || "Sandbox indisponible" };
  }
}

module.exports = { SYSTEM_HINT, isSandboxIntent, extractFiles, replaceTags, tagsToMarkdown, deployApp };
