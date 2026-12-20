"use strict";

const { URL } = require("node:url");

const USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

const SKIP_HOST_RE =
  /(^|\.)(facebook|instagram|tiktok|linkedin|twitter|x|youtube|youtu|pinterest|reddit)\./i;
const BINARY_EXT_RE =
  /\.(pdf|docx?|xlsx?|pptx?|zip|rar|7z|tar|gz|png|jpe?g|gif|webp|svg|ico|mp3|mp4|wav|avi|mov)(\?|#|$)/i;

const STOPWORDS = new Set([
  "les", "des", "une", "uns", "pour", "dans", "sur", "avec", "sans", "par", "plus",
  "quel", "quels", "quelle", "quelles", "sont", "est", "etre", "avoir", "chez",
  "vers", "entre", "comment", "quand", "pourquoi", "quoi", "qui", "que", "dont",
  "mais", "donc", "car", "aux", "cet", "cette", "ces", "son", "ses", "leur", "leurs",
  "the", "and", "for", "with", "from", "what", "how", "why", "when", "where", "who",
  "are", "was", "were", "can", "will", "this", "that", "your", "our", "not", "into"
]);

// Motifs utilisés uniquement lorsque l'intention correspondante est présente dans la requête
const PHONE_RE = /(?:\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}\b/;
const POSTAL_CA_RE = /\b[A-Za-z]\d[A-Za-z]\s?\d[A-Za-z]\d\b/;
const STREET_RE =
  /\b\d{1,5},?\s+(?:rue|avenue|av\.?|boul\.?|boulevard|chemin|ch\.?|place|route|rang|mont[eé]e|street|st\.?|ave\.?|road|rd\.?|blvd\.?|drive|dr\.?)\b/i;
const TIME_RANGE_RE =
  /\b\d{1,2}\s?(?:h|:)\s?(?:\d{2})?\s*(?:à|a|-|–|—|au)\s*\d{1,2}\s?(?:h|:)\s?(?:\d{2})?\b/i;
const DAY_RE =
  /\b(lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i;
const PRICE_RE =
  /(?:\$\s?\d|\d+(?:[.,]\d{2})?\s?(?:\$|€|£|CAD|USD|EUR)\b)/i;
const DATE_RE =
  /\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}\s+(?:janv|f[eé]vr|mars|avr|mai|juin|juil|ao[uû]t|sept|oct|nov|d[eé]c)[a-z.]*\s+\d{4}\b|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z.]*\s+\d{1,2},?\s+\d{4}\b/i;
const CLI_CODE_RE =
  /(?:^|\s)--?[a-z][a-z0-9-]+|\b[a-z_][a-z0-9_]*\([^)]*\)|^\$\s+\S|^[A-Za-z_][A-Za-z0-9_]*=\S+/i;

const NOISE_LINE_RE =
  /^(annuler|fermer|aller au contenu|aide à la navigation|menu principal|rechercher|close|skip to content|tout voir)$/i;
const BOILERPLATE_RE =
  /(fichiers témoins|nous utilisons des témoins|en apprendre plus sur les cookies|politique de confidentialité|en continuant votre navigation|cookie policy|privacy policy|all rights reserved|tous droits réservés|partager cette page|share this page)/i;

const NAMED_ENTITIES = {
  nbsp: " ", apos: "'", rsquo: "'", lsquo: "'", quot: '"', rdquo: '"', ldquo: '"',
  ndash: "-", mdash: "-", hellip: "...", lt: "<", gt: ">", amp: "&", deg: "°",
  rsaquo: ">", lsaquo: "<", raquo: "»", laquo: "«", middot: "·", euro: "€",
  copy: "©", reg: "®", times: "×",
  eacute: "é", egrave: "è", ecirc: "ê", euml: "ë",
  agrave: "à", acirc: "â", auml: "ä",
  icirc: "î", iuml: "ï", ocirc: "ô", ouml: "ö",
  ugrave: "ù", ucirc: "û", uuml: "ü", ccedil: "ç",
  oelig: "œ", aelig: "æ",
  Eacute: "É", Egrave: "È", Ecirc: "Ê", Agrave: "À", Acirc: "Â",
  Icirc: "Î", Ocirc: "Ô", Ugrave: "Ù", Ucirc: "Û", Ccedil: "Ç", OElig: "Œ"
};

const SKIP_LD_KEYS = new Set([
  "@context", "@id", "url", "image", "logo", "sameAs", "potentialAction",
  "mainEntityOfPage", "isPartOf", "breadcrumb", "inLanguage", "encodingFormat",
  "contentUrl", "thumbnailUrl", "identifier", "position"
]);

const TRUNCATION_MARKER = "[...extrait tronqué...]";

function stripAccents(s) {
  return String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

function normalizeUrlKey(rawUrl) {
  try {
    const u = new URL(String(rawUrl || "").trim());
    u.hash = "";
    return u.toString().replace(/\/+$/, "").toLowerCase();
  } catch (_) {
    return String(rawUrl || "").trim().replace(/\/+$/, "").toLowerCase();
  }
}

function decodeHtmlEntities(input) {
  return String(input || "").replace(
    /&#(\d+);|&#x([0-9a-fA-F]+);|&([a-zA-Z]+);/g,
    (full, dec, hex, name) => {
      if (dec) {
        const code = parseInt(dec, 10);
        return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : " ";
      }
      if (hex) {
        const code = parseInt(hex, 16);
        return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : " ";
      }
      return name in NAMED_ENTITIES ? NAMED_ENTITIES[name] : full;
    }
  );
}

function stemToken(t) {
  if (t.length >= 4 && t.endsWith("s") && !/(ss|us|is|os|ys)$/.test(t)) {
    return t.slice(0, -1);
  }
  return t;
}

function tokenize(text) {
  const cleaned = stripAccents(text)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, " ");
  const out = [];
  for (const raw of cleaned.split(/\s+/)) {
    const tok = raw.replace(/^-+|-+$/g, "");
    if (!tok) continue;
    if (tok.includes("-")) {
      const parts = tok.split("-").filter((p) => p.length >= 2);
      if (parts.length >= 2) {
        out.push(stemToken(tok));
      }
      for (const p of parts) {
        if (p.length >= 3 && !STOPWORDS.has(p)) {
          out.push(stemToken(p));
        }
      }
    } else if (tok.length >= 3 && !STOPWORDS.has(tok)) {
      out.push(stemToken(tok));
    }
  }
  return out;
}

function uniqueQueryTerms(query) {
  return [...new Set(tokenize(query))];
}

function detectQueryIntents(query) {
  const norm = stripAccents(query).toLowerCase();
  return {
    wantsPhone:
      /numero\s+de\s+tel|\b(telephon\w*|tel|phone|joindre|contact\w*|coordonn\w*|appeler|call)\b/.test(norm),
    wantsAddress:
      /\b(adresse\w*|address\w*|situe\w*|localisation|code\s+postal|postal\s+code|emplacement|coordonn\w*|location|where\s+is)\b|\bou\s+(?:est|se\s+trouve)\b/.test(norm),
    wantsHours:
      /\b(horaires?|heures?\s+d[' ]?ouverture|ouverture|ouvert\w*|fermeture|hours|opening|open\s+hours|schedule)\b/.test(norm),
    wantsPrice:
      /\b(prix|cout\w*|tarifs?|combien|gratuit\w*|price\w*|cost\w*|fee\w*|budget)\b/.test(norm),
    wantsDate:
      /\b(dates?|quand|echeance\w*|deadline\w*|calendrier|sortie|release|when)\b/.test(norm),
    wantsCliCode:
      /(?:^|\s)--[a-z0-9-]+|\b(commandes?|options?|flags?|arguments?|syntaxe|config\w*|erreurs?|errors?|api|cli|systemd|bwrap|bubblewrap|docker|podman|bash|shell|linux|node\.?js|python|javascript|json|yaml|yml|sql)\b/.test(norm)
  };
}

function isSafePublicUrl(rawUrl) {
  let u;
  try { u = new URL(rawUrl); } catch (_) { return false; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return false;
  if (BINARY_EXT_RE.test(u.pathname)) return false;

  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host || host === "localhost" || host.endsWith(".local") || host.endsWith(".internal") || host.endsWith(".ts.net")) {
    return false;
  }
  if (SKIP_HOST_RE.test(host)) return false;

  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    if (a === 0 || a === 10 || a === 127) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
  }
  if (host === "::" || host === "::1" || /^f[cd][0-9a-f]{2}:/i.test(host) || /^fe80:/i.test(host)) {
    return false;
  }
  return true;
}

async function readTextWithLimit(res, maxBytes = 500000) {
  if (!res.body || typeof res.body.getReader !== "function") {
    return (await res.text()).slice(0, maxBytes);
  }
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      const slice = total + value.byteLength > maxBytes
        ? value.subarray(0, maxBytes - total)
        : value;
      chunks.push(Buffer.from(slice));
      total += slice.byteLength;
      if (total >= maxBytes) {
        await reader.cancel().catch(() => {});
        break;
      }
    }
  } catch (_) {}
  return Buffer.concat(chunks, total).toString("utf8");
}

function stripTagBlocks(html) {
  const tagRe = /<(\/?)(nav|aside|form|button|select|dialog|menu)\b(?:"[^"]*"|'[^']*'|[^>"'])*>/gi;
  const stack = [];
  const spans = [];
  let m;

  while ((m = tagRe.exec(html)) !== null) {
    const isClose = m[1] === "/";
    const tag = m[2].toLowerCase();
    const isSelfClose = m[0].endsWith("/>");
    if (!isClose) {
      if (!isSelfClose) stack.push({ tag, start: m.index });
    } else {
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i].tag === tag) {
          spans.push([stack[i].start, m.index + m[0].length]);
          stack.length = i;
          break;
        }
      }
    }
  }

  if (spans.length === 0) return html;
  spans.sort((a, b) => a[0] - b[0] || b[1] - a[1]);

  const merged = [spans[0]];
  for (let i = 1; i < spans.length; i++) {
    const last = merged[merged.length - 1];
    if (spans[i][0] <= last[1]) {
      if (spans[i][1] > last[1]) last[1] = spans[i][1];
    } else {
      merged.push(spans[i]);
    }
  }

  const parts = [];
  let cursor = 0;
  for (const [start, end] of merged) {
    parts.push(html.slice(cursor, start));
    parts.push(" ");
    cursor = end;
  }
  parts.push(html.slice(cursor));
  return parts.join("");
}

function formatLdValue(val) {
  if (val == null) return "";
  if (typeof val === "string" || typeof val === "number" || typeof val === "boolean") {
    return decodeHtmlEntities(String(val)).replace(/^https?:\/\/schema\.org\//i, "").replace(/\s+/g, " ").trim().slice(0, 140);
  }
  if (Array.isArray(val)) {
    const flat = val.map(formatLdValue).filter(Boolean);
    if (flat.length === 0) return "";
    if (flat.length <= 2) return flat.join(", ");
    return `${flat.slice(0, 2).join(", ")} (+${flat.length - 2})`;
  }
  if (typeof val === "object") {
    const t = String(val["@type"] || "");
    if (/PostalAddress/i.test(t) || val.streetAddress || val.postalCode) {
      return [val.streetAddress, val.addressLocality, val.addressRegion, val.postalCode]
        .filter((x) => typeof x === "string" && x.trim())
        .map((x) => x.trim())
        .join(", ");
    }
    if (/OpeningHoursSpecification/i.test(t) || (val.dayOfWeek && (val.opens || val.closes))) {
      const days = formatLdValue(val.dayOfWeek);
      return `${days}: ${val.opens || ""}${val.closes ? "-" + val.closes : ""}`.trim();
    }
    if (/Offer/i.test(t) || val.price != null) {
      return [val.price, val.priceCurrency, formatLdValue(val.availability)].filter(Boolean).join(" ");
    }
    if (val.text && typeof val.text === "string") {
      return formatLdValue(val.text);
    }
    if (val.name && typeof val.name === "string") {
      return formatLdValue(val.name);
    }
  }
  return "";
}

function parseLdJsonGeneric(rawJson) {
  let root;
  try {
    root = JSON.parse(rawJson);
  } catch (_) {
    try { root = JSON.parse(decodeHtmlEntities(rawJson)); } catch (__) { return []; }
  }

  const lines = [];
  const seen = new Set();
  let usedChars = 0;

  const pushLine = (text) => {
    if (lines.length >= 12 || usedChars >= 1200) return;
    const clean = text.replace(/\s+/g, " ").trim().slice(0, 260);
    if (clean.length < 10) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    lines.push(clean);
    usedChars += clean.length;
  };

  const walk = (node, depth = 0) => {
    if (!node || depth > 5 || lines.length >= 12 || usedChars >= 1200) return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1);
      return;
    }
    if (typeof node !== "object") return;

    const typeRaw = Array.isArray(node["@type"]) ? node["@type"][0] : node["@type"];
    const typeLabel = typeRaw ? String(typeRaw).replace(/^https?:\/\/schema\.org\//i, "") : "Data";
    const pairs = [];

    for (const [k, v] of Object.entries(node)) {
      if (SKIP_LD_KEYS.has(k) || k === "@type" || k === "@graph") continue;
      const formatted = formatLdValue(v);
      if (formatted) pairs.push(`${k}: ${formatted}`);
      if (pairs.length >= 6) break;
    }

    if (pairs.length > 0) {
      pushLine(`[JSON-LD ${typeLabel}] ${pairs.join(" | ")}`);
    }

    for (const v of Object.values(node)) {
      if (v && typeof v === "object") walk(v, depth + 1);
    }
  };

  walk(root);
  return lines;
}

function extractReadableText(html) {
  const parts = [];
  const raw = String(html || "");

  const metaDesc = raw.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i)
    || raw.match(/<meta[^>]+content=["']([^"']+)["'][^>]+name=["']description["']/i);
  if (metaDesc && metaDesc[1]) {
    parts.push(decodeHtmlEntities(metaDesc[1]).trim());
  }

  const ldRe = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = ldRe.exec(raw)) !== null) {
    for (const line of parseLdJsonGeneric(m[1].trim())) {
      parts.push(line);
    }
  }

  let cleaned = raw
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|template|iframe)\b[\s\S]*?<\/\1>/gi, " ");
  cleaned = stripTagBlocks(cleaned);
  cleaned = cleaned
    .replace(/<(br|\/p|\/div|\/li|\/tr|\/td|\/th|\/h[1-6]|\/section|\/article|\/dt|\/dd|\/footer|\/pre)\b[^>]*>/gi, "\n")
    .replace(/<\/?[a-zA-Z!][^>"']*(?:(?:"[^"]*"|'[^']*')[^>"']*)*>/g, " ");

  const lines = decodeHtmlEntities(cleaned)
    .split(/\n+/)
    .map((l) => l.replace(/[ \t\r]+/g, " ").trim())
    .filter((l) => l.length >= 2 && !NOISE_LINE_RE.test(l));

  const dedup = [];
  let prev = "";
  for (const line of lines) {
    if (line === prev) continue;
    dedup.push(line);
    prev = line;
  }

  parts.push(dedup.join("\n"));
  return parts.join("\n").trim();
}

function scoreLinesBM25(lines, query) {
  const N = lines.length;
  if (N === 0) return [];

  const qTerms = uniqueQueryTerms(query);
  const qSet = new Set(qTerms);
  const intents = detectQueryIntents(query);

  const docData = lines.map((line) => {
    const tokens = tokenize(line);
    const tfMap = new Map();
    for (const t of tokens) {
      if (qSet.has(t)) tfMap.set(t, (tfMap.get(t) || 0) + 1);
    }
    return { len: tokens.length, tfMap };
  });

  const df = new Map();
  let totalLen = 0;
  for (const d of docData) {
    totalLen += d.len;
    for (const t of d.tfMap.keys()) {
      df.set(t, (df.get(t) || 0) + 1);
    }
  }
  const avgdl = Math.max(1, totalLen / N);
  const k1 = 1.2;
  const b = 0.35;

  return lines.map((line, idx) => {
    const { len, tfMap } = docData[idx];
    let score = 0;

    for (const [t, tf] of tfMap.entries()) {
      const idf = Math.log(1 + (N - (df.get(t) || 0) + 0.5) / ((df.get(t) || 0) + 0.5));
      const weight = t.includes("-") ? 1.25 : 1.0;
      score += weight * idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + b * (len / avgdl))));
    }

    if (tfMap.size >= 2) {
      score += 0.8 * (tfMap.size - 1);
    }

    // Bonus activés exclusivement si la requête exprime le besoin correspondant
    if (intents.wantsPhone && PHONE_RE.test(line)) score += 3.5;
    if (intents.wantsAddress) {
      if (POSTAL_CA_RE.test(line)) score += 3.0;
      if (STREET_RE.test(line)) score += 3.0;
    }
    if (intents.wantsHours) {
      if (TIME_RANGE_RE.test(line)) score += 2.8;
      if (DAY_RE.test(line)) score += 1.8;
    }
    if (intents.wantsPrice && PRICE_RE.test(line)) score += 3.0;
    if (intents.wantsDate && DATE_RE.test(line)) score += 2.5;
    if (intents.wantsCliCode && CLI_CODE_RE.test(line)) score += 2.2;

    if (BOILERPLATE_RE.test(line)) score -= 3.5;

    return { idx, line, score };
  });
}

function measureLinesLength(rawLines, chosenSet) {
  if (chosenSet.size === 0) return 0;
  const ordered = [...chosenSet].sort((a, b) => a - b);
  let total = 0;
  let lastIdx = -2;
  for (let i = 0; i < ordered.length; i++) {
    const idx = ordered[i];
    if (i > 0) total += 1;
    if (i > 0 && idx > lastIdx + 1) total += 4;
    total += rawLines[idx].length;
    lastIdx = idx;
  }
  return total;
}

function pickRelevantWindow(text, query, maxChars = 2400) {
  const cleanFull = String(text || "")
    .split("\n")
    .filter((l) => l.trim() !== "..." && l.trim() !== TRUNCATION_MARKER)
    .join("\n")
    .trim();
  if (cleanFull.length <= maxChars) return cleanFull;

  const rawLines = cleanFull.split("\n");
  const intents = detectQueryIntents(query);
  const scored = scoreLinesBM25(rawLines, query);

  const chosen = new Set();
  const chosenTexts = new Set();
  let wasTruncated = false;

  // Prioriser les lignes à forte densité locale sans laisser des lignes isolées de menu passer avant un bloc dense
  const byScore = [...scored].sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.idx - b.idx;
  });

  const tryAdd = (idx) => {
    if (idx < 0 || idx >= scored.length || chosen.has(idx)) return "skip";
    if (scored[idx].score < -1) return "stop";
    const normLine = scored[idx].line.toLowerCase();
    if (normLine.length >= 12 && chosenTexts.has(normLine)) return "skip";
    chosen.add(idx);
    if (measureLinesLength(rawLines, chosen) > maxChars) {
      chosen.delete(idx);
      return "full";
    }
    if (normLine.length >= 12) chosenTexts.add(normLine);
    return "added";
  };

  for (const item of byScore) {
    if (item.score <= 0) break;
    // Dès qu'on a déjà du contenu pertinent, ignorer le bruit marginal
    if (chosen.size > 0 && item.score < 1.2) break;

    const baseRes = tryAdd(item.idx);
    if (baseRes === "full") {
      if (item.score >= 2.0) wasTruncated = true;
      continue;
    }
    if (baseRes !== "added") continue;

    if (item.score >= 3.5) {
      const prevRes = tryAdd(item.idx - 1);
      if (prevRes === "full") wasTruncated = true;
    }

    const isStructuredRun =
      (intents.wantsHours && (DAY_RE.test(item.line) || TIME_RANGE_RE.test(item.line) || /horaire|ouverture|hours/i.test(item.line))) ||
      (intents.wantsCliCode && CLI_CODE_RE.test(item.line));
    const forward = isStructuredRun ? 8 : 2;

    for (let step = 1; step <= forward; step++) {
      const next = scored[item.idx + step];
      if (!next || next.score < 0) break;
      if (!isStructuredRun && step >= 2 && next.line.length > 140 && next.score < 1.5) break;
      if (isStructuredRun && step >= 2 && next.line.length > 120 && next.score < 1.5) break;
      const stepRes = tryAdd(item.idx + step);
      if (stepRes === "stop") break;
      if (stepRes === "full") {
        if (next.score >= 1.5) wasTruncated = true;
        break;
      }
    }
  }

  if (chosen.size === 0) {
    const top = byScore[0];
    if (top && top.score > 0) return top.line.slice(0, maxChars);
    return cleanFull.slice(0, maxChars);
  }

  const ordered = [...chosen].sort((a, b) => a - b);
  const out = [];
  let lastIdx = -2;
  for (const idx of ordered) {
    if (idx > lastIdx + 1 && out.length > 0) out.push("...");
    out.push(rawLines[idx]);
    lastIdx = idx;
  }

  let result = out.join("\n");
  if (wasTruncated && result.length + TRUNCATION_MARKER.length + 1 <= maxChars) {
    result += "\n" + TRUNCATION_MARKER;
  }
  return result;
}

function scoreExcerptQuality(body, query) {
  const qTerms = uniqueQueryTerms(query);
  const lines = String(body || "")
    .split("\n")
    .filter((l) => l.trim().length > 0 && l.trim() !== "..." && l.trim() !== TRUNCATION_MARKER);
  if (lines.length === 0 || qTerms.length === 0) return 1;

  const intents = detectQueryIntents(query);
  const bodyTokens = new Set(tokenize(lines.join(" ")));
  let hits = 0;
  for (const t of qTerms) {
    if (bodyTokens.has(t)) hits++;
  }
  const coverage = hits / qTerms.length;

  const topLinesSum = scoreLinesBM25(lines, query)
    .map((x) => Math.max(0, x.score))
    .sort((a, b) => b - a)
    .slice(0, 8)
    .reduce((a, b) => a + b, 0);

  let q = coverage * 25 + topLinesSum;
  if (intents.wantsPhone && PHONE_RE.test(body)) q += 6;
  if (intents.wantsAddress && (POSTAL_CA_RE.test(body) || STREET_RE.test(body))) q += 6;
  if (intents.wantsHours) {
    const tm = body.match(new RegExp(TIME_RANGE_RE.source, "gi")) || [];
    q += Math.min(12, tm.length * 2);
  }
  if (intents.wantsPrice && PRICE_RE.test(body)) q += 5;
  if (intents.wantsDate && DATE_RE.test(body)) q += 4;
  if (intents.wantsCliCode && CLI_CODE_RE.test(body)) q += 5;

  return Math.max(1, q);
}

async function fetchPageSnippet(url, query, { timeoutMs = 8000, maxChars = 2400 } = {}) {
  if (!isSafePublicUrl(url)) return "";
  try {
    const res = await fetch(url, {
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        "User-Agent": USER_AGENT,
        "Accept": "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5",
        "Accept-Language": "fr-CA,fr;q=0.9,en;q=0.8"
      }
    });
    if (!res.ok) {
      console.warn(`[WEB-FETCH] ${url} -> HTTP ${res.status}`);
      return "";
    }
    if (res.url && !isSafePublicUrl(res.url)) return "";
    const ctype = String(res.headers.get("content-type") || "").toLowerCase();
    if (!ctype.includes("text/html") && !ctype.includes("text/plain") && !ctype.includes("xhtml")) {
      return "";
    }
    const html = await readTextWithLimit(res, 500000);
    const text = extractReadableText(html);
    if (text.length < 80) {
      console.warn(`[WEB-FETCH] ${url} -> texte trop court (${text.length} chars)`);
      return "";
    }
    return pickRelevantWindow(text, query, maxChars);
  } catch (err) {
    console.warn(`[WEB-FETCH] ${url} -> ${err.message}`);
    return "";
  }
}

async function searchWebWithSearxng(
  query,
  { baseUrl, maxResults = 6, maxPages = 3, timeoutMs = 15000, pageChars = 2400, excludeUrls = [], extractQuery = "" } = {}
) {
  const cleanBase = String(baseUrl || "").trim().replace(/\/+$/, "");
  if (!cleanBase) return { ok: false, text: "", resultCount: 0, pagesFetched: 0, fetchedUrls: [] };

  const searchUrl = `${cleanBase}/search?q=${encodeURIComponent(query)}&format=json`;
  const res = await fetch(searchUrl, {
    signal: AbortSignal.timeout(timeoutMs),
    headers: { "Accept": "application/json" }
  });
  if (!res.ok) throw new Error(`SearXNG HTTP ${res.status}`);

  const data = await res.json();
  const rawResults = Array.isArray(data?.results) ? data.results : [];

  const seenUrls = new Set();
  const excluded = new Set((excludeUrls || []).map(normalizeUrlKey));
  const results = [];
  for (const r of rawResults) {
    const url = String(r?.url || "").trim();
    const key = normalizeUrlKey(url);
    if (!url || !/^https?:\/\//i.test(url) || seenUrls.has(key)) continue;
    seenUrls.add(key);
    results.push({
      url,
      key,
      title: decodeHtmlEntities(String(r?.title || "").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim(),
      content: decodeHtmlEntities(String(r?.content || "").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim().slice(0, 320),
      engines: Array.isArray(r?.engines) ? r.engines.join(",") : ""
    });
  }

  if (results.length === 0) {
    return { ok: true, text: "", resultCount: 0, pagesFetched: 0, fetchedUrls: [] };
  }

  const qTerms = uniqueQueryTerms(query);
  const candidates = results
    .slice(0, 10)
    .filter((r) => isSafePublicUrl(r.url) && !excluded.has(r.key))
    .map((r, pos) => {
      const hayTokens = new Set(tokenize(`${r.url} ${r.title} ${r.content}`));
      let overlap = 0;
      for (const t of qTerms) {
        if (hayTokens.has(t)) overlap += t.includes("-") ? 2.5 : 1.5;
      }
      const multiEngine = r.engines.includes(",") ? 1.5 : 0;
      return { ...r, score: (10 - pos) + overlap + multiEngine };
    })
    .sort((a, b) => b.score - a.score);

  const pickedUrls = [];
  const seenHosts = new Set();
  for (const c of candidates) {
    let host = "";
    try { host = new URL(c.url).hostname.replace(/^www\./, ""); } catch (_) { continue; }
    if (seenHosts.has(host)) continue;
    seenHosts.add(host);
    pickedUrls.push(c);
    if (pickedUrls.length >= maxPages) break;
  }

  const fetched = await Promise.allSettled(
    pickedUrls.map((c) => fetchPageSnippet(c.url, String(extractQuery || query).trim() || query, { maxChars: pageChars }))
  );

  const blocks = [];
  const summaryLines = results.slice(0, maxResults).map((r, i) => {
    const snip = r.content ? ` — ${r.content}` : "";
    return `${i + 1}. ${r.title || r.url} (${r.url})${snip}`;
  });
  blocks.push(`Résultats de recherche (SearXNG) :\n${summaryLines.join("\n")}`);

  let pagesFetched = 0;
  const fetchedUrls = [];
  pickedUrls.forEach((c, idx) => {
    const f = fetched[idx];
    if (f.status === "fulfilled" && f.value) {
      pagesFetched++;
      fetchedUrls.push(c.url);
      blocks.push(`Extrait de page : ${c.url}\n${f.value}`);
    }
  });

  return {
    ok: true,
    text: blocks.join("\n\n---\n\n"),
    resultCount: results.length,
    pagesFetched,
    fetchedUrls
  };
}

function compactWebContexts(contexts, maxChars = 6400, query = "") {
  const arr = Array.isArray(contexts) ? contexts : [contexts];
  const seenSnippetUrls = new Set();
  const snippetLines = [];
  const pageMap = new Map();
  const miscSet = new Set();
  const miscBlocks = [];

  for (const ctx of arr) {
    const blocks = String(ctx || "").split(/\n\n---\n\n/);
    for (const rawBlock of blocks) {
      const block = rawBlock.trim();
      if (!block) continue;

      if (block.startsWith("Résultats de recherche (SearXNG) :\n")) {
        const lines = block.split("\n").slice(1);
        for (const line of lines) {
          const clean = line.replace(/^\d+\.\s*/, "").trim();
          if (!clean) continue;
          const mUrl = clean.match(/\((https?:\/\/[^)\s]+)\)(?:\s+—|$)/);
          const uKey = mUrl ? normalizeUrlKey(mUrl[1]) : clean.toLowerCase();
          if (seenSnippetUrls.has(uKey)) continue;
          seenSnippetUrls.add(uKey);
          snippetLines.push(clean);
        }
      } else {
        const mExt = block.match(/^Extrait de page(?:\s*\[\d+\])?\s*:\s*/);
        if (mExt) {
          const nl = block.indexOf("\n");
          if (nl === -1) continue;
          const url = block.slice(mExt[0].length, nl).trim();
          const body = block.slice(nl + 1).trim();
          if (!url || !body) continue;
          const uKey = normalizeUrlKey(url);
          const prev = pageMap.get(uKey);
          if (!prev || body.length > prev.body.length) {
            pageMap.set(uKey, { url, body });
          }
        } else {
          const key = block.slice(0, 120).toLowerCase();
          if (!miscSet.has(key)) {
            miscSet.add(key);
            miscBlocks.push(block);
          }
        }
      }
    }
  }

  const out = [];
  const snippetCap = Math.min(1200, Math.floor(maxChars * 0.22));
  if (snippetLines.length > 0) {
    const kept = [];
    let used = "Résultats de recherche (SearXNG) :\n".length;
    for (let i = 0; i < Math.min(8, snippetLines.length); i++) {
      const formatted = `${i + 1}. ${snippetLines[i]}`;
      if (used + formatted.length + 1 > snippetCap && kept.length > 0) break;
      kept.push(formatted);
      used += formatted.length + 1;
    }
    out.push(`Résultats de recherche (SearXNG) :\n${kept.join("\n")}`);
  }

  const miscBlock = miscBlocks.length > 0 ? miscBlocks.join("\n\n").slice(0, 800) : "";

  // Allocation gloutonne par priorité : protège les meilleures sources en entier plutôt que de tout tronquer
  const entries = [...pageMap.values()]
    .map((e) => ({ ...e, quality: scoreExcerptQuality(e.body, query) }))
    .sort((a, b) => b.quality - a.quality || b.body.length - a.body.length);

  if (entries.length > 0) {
    const sepOverhead = 7; // "\n\n---\n\n"
    let left = maxChars - out.join("\n\n---\n\n").length - (miscBlock ? miscBlock.length + sepOverhead : 0);
    const perPageCap = Math.min(2400, Math.max(1400, Math.floor(left * 0.50)));

    let sourceIdx = 0;
    for (const e of entries) {
      if (sourceIdx >= 4) break;
      const header = `Extrait de page [${sourceIdx + 1}] : ${e.url}\n`;
      const neededOverhead = sepOverhead + header.length;
      const availableForBody = left - neededOverhead;
      if (availableForBody < (sourceIdx === 0 ? 150 : 300)) break;

      const alloc = Math.min(e.body.length, perPageCap, availableForBody);
      const body = e.body.length <= alloc
        ? e.body
        : query
          ? pickRelevantWindow(e.body, query, alloc)
          : e.body.slice(0, alloc);

      if (!body) continue;
      out.push(header + body);
      left -= (sepOverhead + header.length + body.length);
      sourceIdx++;
    }
  }

  if (miscBlock) out.push(miscBlock);
  return out.join("\n\n---\n\n").slice(0, maxChars);
}

module.exports = {
  searchWebWithSearxng,
  fetchPageSnippet,
  compactWebContexts,
  extractReadableText,
  pickRelevantWindow,
  detectQueryIntents
};
