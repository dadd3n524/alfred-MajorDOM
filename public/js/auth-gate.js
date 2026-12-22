(function () {
  "use strict";
  if (window.__alfredAuthGateInstalled) return;
  window.__alfredAuthGateInstalled = true;

  const nativeFetch = window.fetch.bind(window);
  const PUBLIC_ANY = new Set([
    "/api/auth/google",
    "/api/auth/google/callback",
    "/api/auth/logout",
    "/api/session/status",
    "/api/session/set-sid",
    "/api/session/logout",
    "/api/auth/local/login",
    "/api/link/claim",
    "/api/curiosity/common-contributions",
    "/api/curiosity/state",
    "/api/auth/local/login",
    "/api/auth/local/register",
    "/api/auth/local/verify",
    "/api/auth/local/forgot",
    "/api/auth/local/reset",
  ]);
  const PUBLIC_GET = new Set([
    "/api/news",
    "/api/initial-data",
    "/api/article",
    "/api/app-settings",
  ]);
  const MEMBER_PATHS = new Set([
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
    "/api/me/agent-token",
    "/api/pool/status",
    "/api/me/local-password",
  ]);
  const REFRESH_AFTER = new Set([
    "/api/session/logout",
    "/api/session/set-sid",
    "/api/me/ai-server",
    "/api/session/pair-tunnel",
  ]);

  let cachedSession = null;
  let sessionTs = 0;
  let inflight = null;

  function fetchSession(force) {
    if (!force && cachedSession && Date.now() - sessionTs < 15000) {
      return Promise.resolve(cachedSession);
    }
    if (!force && inflight) return inflight;
    inflight = nativeFetch("/api/session/status", { credentials: "same-origin" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        cachedSession = d && typeof d === "object"
          ? d
          : { authenticated: false, isAdmin: false, hasOwnAi: false, user: null };
        sessionTs = Date.now();
        window.__alfredSession = cachedSession;
        return cachedSession;
      })
      .catch(() => {
        cachedSession = { authenticated: false, isAdmin: false, hasOwnAi: false, user: null };
        sessionTs = Date.now();
        window.__alfredSession = cachedSession;
        return cachedSession;
      })
      .finally(() => {
        inflight = null;
      });
    window.__alfredSessionPromise = inflight;
    return inflight;
  }

  function syntheticJson(status, msg) {
    return new Response(
      JSON.stringify({ success: false, skippedByAuthGate: true, error: msg }),
      { status, headers: { "Content-Type": "application/json" } }
    );
  }

  fetchSession(true);
  window.alfredRefreshSession = () => fetchSession(true);

  window.fetch = async function (input, init) {
    const rawUrl = typeof input === "string"
      ? input
      : (input && typeof input.url === "string" ? input.url : String(input || ""));
    let url;
    try {
      url = new URL(rawUrl, window.location.origin);
    } catch (_) {
      return nativeFetch(input, init);
    }
    if (url.origin !== window.location.origin || !url.pathname.startsWith("/api/")) {
      return nativeFetch(input, init);
    }

    const p = url.pathname;
    const method = String((init && init.method) || (input && input.method) || "GET").toUpperCase();

    if (PUBLIC_ANY.has(p) || ((method === "GET" || method === "HEAD") && PUBLIC_GET.has(p))) {
      const res = await nativeFetch(input, init);
      if (REFRESH_AFTER.has(p)) await fetchSession(true);
      return res;
    }

    const sess = await fetchSession(false);
    if (sess && sess.isAdmin) {
      return nativeFetch(input, init);
    }
    if (!sess || !sess.authenticated) {
      return syntheticJson(401, "Authentification Google requise.");
    }
    if (MEMBER_PATHS.has(p) || (method === "GET" && p.startsWith("/api/conversation/"))) {
      const res = await nativeFetch(input, init);
      if (REFRESH_AFTER.has(p)) await fetchSession(true);
      return res;
    }
    if (method === "POST" && p === "/api/query") {
      if (sess.hasOwnAi) return nativeFetch(input, init);
      return syntheticJson(403, "Pour protéger le serveur partagé, liez votre PC dans Paramètres → Mon PC & IA.");
    }
    return syntheticJson(403, "Accès administrateur requis.");
  };
})();
