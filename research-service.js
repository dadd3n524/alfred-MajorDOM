const CACHE_TTL_MS = 20 * 60 * 1000;
const searchCache = new Map();

function resolveGeminiKey(explicitKey) {
  if (typeof explicitKey === "string" && explicitKey.trim().length > 0) {
    return { key: explicitKey.trim(), source: "request_personal_key" };
  }
  if (typeof process.env.GEMINI_API_KEY === "string" && process.env.GEMINI_API_KEY.trim().length > 0) {
    return { key: process.env.GEMINI_API_KEY.trim(), source: "server_free_env" };
  }
  if (typeof process.env.USER_GEMINI_API_KEY === "string" && process.env.USER_GEMINI_API_KEY.trim().length > 0) {
    return { key: process.env.USER_GEMINI_API_KEY.trim(), source: "server_user_env" };
  }
  return { key: "", source: "none" };
}


function decodeHtmlEntities(str = "") {
  return String(str)
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

async function duckDuckGoHtmlFallback(query, maxResults = 5) {
  const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
  const res = await fetch(url, {
    headers: {
      "User-Agent": "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36"
    },
    signal: AbortSignal.timeout(10000)
  });

  if (!res.ok) {
    return [];
  }

  const html = await res.text();
  const linkMatches = [...html.matchAll(/<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)];
  const snippetMatches = [...html.matchAll(/<a[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>|<div[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/div>/gi)];

  const items = [];
  for (let i = 0; i < Math.min(linkMatches.length, maxResults); i++) {
    let rawUrl = decodeHtmlEntities(linkMatches[i][1] || "");
    const uddgMatch = rawUrl.match(/[?&]uddg=([^&]+)/);
    if (uddgMatch) {
      try {
        rawUrl = decodeURIComponent(uddgMatch[1]);
      } catch (_) {}
    }
    const title = decodeHtmlEntities((linkMatches[i][2] || "").replace(/<[^>]+>/g, " "));
    const rawSnippet = snippetMatches[i] ? (snippetMatches[i][1] || snippetMatches[i][2] || "") : "";
    const snippet = decodeHtmlEntities(rawSnippet.replace(/<[^>]+>/g, " "));
    const combined = [title, snippet].filter(Boolean).join(" — ");
    if (combined) {
      items.push({ snippet: combined, url: rawUrl });
    }
  }
  return items;
}

async function duckDuckGoSearch(query, maxResults = 5) {
  const cleanQuery = String(query || "").trim();
  if (!cleanQuery) {
    return { ok: false, error: "empty_query", results: [] };
  }

  const cacheKey = cleanQuery.toLowerCase();
  const cached = searchCache.get(cacheKey);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
    return { ...cached.payload, cached: true };
  }

  const url = `https://api.duckduckgo.com/?q=${encodeURIComponent(cleanQuery)}&format=json&no_html=1&skip_disambig=1`;
  const res = await fetch(url, {
    headers: { "User-Agent": "GervaisBaseService/1.0" },
    signal: AbortSignal.timeout(8000)
  });

  if (!res.ok) {
    return { ok: false, error: `ddg_http_${res.status}`, results: [], cached: false };
  }

  const data = await res.json();
  const flatTopics = Array.isArray(data.RelatedTopics)
    ? data.RelatedTopics.flatMap((item) => (Array.isArray(item.Topics) ? item.Topics : [item]))
    : [];

  const results = flatTopics
    .filter((item) => item && typeof item.Text === "string" && item.Text.trim())
    .slice(0, maxResults)
    .map((item) => ({
      snippet: item.Text.trim(),
      url: item.FirstURL || ""
    }));

  let finalResults = results;
  let sourceMode = "instant_json";
  if (!finalResults.length && !data.AbstractText) {
    const htmlResults = await duckDuckGoHtmlFallback(cleanQuery, maxResults);
    if (htmlResults.length) {
      finalResults = htmlResults;
      sourceMode = "html_fallback";
    }
  }

  const payload = {
    ok: true,
    provider: "duckduckgo",
    query: cleanQuery,
    heading: data.Heading || "",
    abstract: data.AbstractText || "",
    abstractUrl: data.AbstractURL || "",
    results: finalResults,
    sourceMode
  };

  searchCache.set(cacheKey, { at: Date.now(), payload });
  return { ...payload, cached: false };
}

async function callGemini({ prompt, systemInstruction = "", explicitKey = "" } = {}) {
  const { key, source } = resolveGeminiKey(explicitKey);
  if (!key) {
    return { ok: false, skipped: true, reason: "no_gemini_key", keySource: source };
  }

  const primaryModel = process.env.GEMINI_MODEL || "gemini-3.8-flash";
  const fallbackList = (process.env.GEMINI_FALLBACK_MODELS || "gemini-2.5-flash,gemini-flash-latest")
    .split(",")
    .map((m) => m.trim())
    .filter(Boolean);
  const candidateModels = process.env.GEMINI_MODEL
    ? [primaryModel]
    : [...new Set([primaryModel, ...fallbackList])];

  const body = {
    contents: [{ parts: [{ text: String(prompt || "") }] }]
  };
  if (systemInstruction) {
    body.systemInstruction = { parts: [{ text: String(systemInstruction) }] };
  }

  let lastFailure = {
    ok: false,
    provider: "gemini",
    model: primaryModel,
    keySource: source,
    error: "gemini_no_model_attempted"
  };

  for (const modelName of candidateModels) {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:generateContent?key=${encodeURIComponent(key)}`;

    let res, rawText;
    try {
      res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(Number(process.env.GEMINI_TIMEOUT_MS) || 60000)
      });
      rawText = await res.text();
    } catch (err) {
      lastFailure = {
        ok: false,
        provider: "gemini",
        model: modelName,
        keySource: source,
        error: "gemini_network_or_timeout: " + (err && (err.name || err.message) ? (err.name + ": " + err.message) : "unknown")
      };
      continue;
    }

    if (!res.ok) {
      lastFailure = {
        ok: false,
        provider: "gemini",
        model: modelName,
        status: res.status,
        keySource: source,
        error: rawText.slice(0, 300)
      };
      if (res.status === 503 || res.status === 404 || res.status === 429) {
        continue;
      }
      return lastFailure;
    }

    let parsed = null;
    try {
      parsed = JSON.parse(rawText);
    } catch (_) {
      parsed = null;
    }

    const reply =
      parsed?.candidates?.[0]?.content?.parts
        ?.map((p) => p.text || "")
        .join("")
        .trim() || "";

    return {
      ok: true,
      provider: "gemini",
      model: modelName,
      keySource: source,
      text: reply
    };
  }

  return lastFailure;
}

module.exports = {
  resolveGeminiKey,
  duckDuckGoSearch,
  callGemini
};
