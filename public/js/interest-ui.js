(function () {
  let currentStatus = "active";
  let ntfyState = null;

  function formatDate(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString("fr-CA", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  }

  function extractTopic(data) {
    if (data && data.topic) return data.topic;
    if (data && data.httpsUrl) {
      try { return new URL(data.httpsUrl).pathname.replace(/^\/+/, ""); } catch (_) {}
    }
    return "";
  }

  function setNtfyMsg(text, isErr) {
    const el = document.getElementById("ntfy-status-msg");
    if (!el) return;
    el.textContent = text || "";
    el.style.color = isErr ? "#ff6b6b" : "";
  }

  function renderSnapshot(data) {
    const countsEl = document.getElementById("interest-counts");
    const listEl = document.getElementById("interest-list");
    if (!countsEl || !listEl) return;
    const c = (data && data.counts) || { total: 0, awaiting_info: 0, pending: 0, fired: 0 };
    countsEl.textContent = `À préciser : ${c.awaiting_info || 0} · Armés : ${c.pending} · Déclenchés : ${c.fired} · Total : ${c.total}`;
    listEl.innerHTML = "";
    const items = Array.isArray(data && data.items) ? data.items : [];
    if (!items.length) {
      const li = document.createElement("li");
      li.textContent = currentStatus === "active" ? "Aucun événement en attente." : "Aucun événement déclenché.";
      listEl.appendChild(li);
      return;
    }
    for (const item of items) {
      const li = document.createElement("li");
      li.style.marginBottom = "6px";
      const when = item.status === "awaiting_info"
        ? `À préciser${item.horizonText ? ` · ${item.horizonText}` : ""}`
        : item.status === "fired" ? `Déclenché : ${formatDate(item.firedAt || item.triggerAt)}`
        : item.status === "dismissed" ? `Annulé : ${formatDate(item.closedAt || item.updatedAt)}`
        : item.status === "resolved" ? `Résolu : ${formatDate(item.closedAt || item.updatedAt)}`
        : `Armé : ${formatDate(item.triggerAt)}`;
      li.textContent = `${item.summary || "(sans résumé)"} — ${when}`;
      listEl.appendChild(li);
    }
  }

  async function loadInterest(status) {
    if (status) currentStatus = status;
    try {
      const r = await fetch(`/api/interest?status=${encodeURIComponent(currentStatus)}`, { credentials: "same-origin", cache: "no-store" });
      if (!r.ok) return;
      const d = await r.json();
      if (d && d.success) renderSnapshot(d);
    } catch (_) {}
  }

  function renderNtfy(data) {
    ntfyState = data;
    const topic = extractTopic(data);
    const badge = document.getElementById("ntfy-state-badge");
    const inp = document.getElementById("ntfy-topic-input");
    const lnk = document.getElementById("ntfy-open-link");
    const tog = document.getElementById("ntfy-toggle-btn");
    const qrB = document.getElementById("ntfy-qr-btn");
    const qrI = document.getElementById("ntfy-qr-img");
    const qrW = document.getElementById("ntfy-qr-wrap");
    if (badge) badge.textContent = data.enabled ? "Activé" : "En pause";
    if (inp) inp.value = topic;
    if (lnk) lnk.href = data.deepLink || data.httpsUrl || "#";
    if (tog) tog.textContent = data.enabled ? "Désactiver" : "Activer";
    if (qrB) qrB.disabled = !data.qrDataUrl;
    if (qrI) {
      if (data.qrDataUrl) qrI.src = data.qrDataUrl;
      else { qrI.removeAttribute("src"); if (qrW) qrW.style.display = "none"; }
    }
    if (data.lastTestAt) {
      const ok = data.lastTestOk;
      setNtfyMsg(`${ok ? "Dernier test OK" : "Dernier test échec"}${data.lastTestStatus ? ` (HTTP ${data.lastTestStatus})` : ""} · ${formatDate(data.lastTestAt)}`, !ok);
    }
  }

  async function loadNtfyConfig() {
    const tab = document.querySelector('#unified-settings-tabs .settings-tab-btn[data-tab="ntfy"]');
    try {
      const r = await fetch("/api/interest/ntfy", { credentials: "same-origin", cache: "no-store" });
      if (r.status === 401) { if (tab) tab.style.display = "none"; return; }
      if (!r.ok) { setNtfyMsg("Impossible de charger la config ntfy.", true); return; }
      const d = await r.json();
      if (d && d.success) { if (tab) tab.style.display = ""; renderNtfy(d); }
    } catch (_) { setNtfyMsg("Erreur réseau lors du chargement ntfy.", true); }
  }

  async function copyText(val) {
    if (!val) return false;
    try { if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(val); return true; } } catch (_) {}
    try {
      const ta = document.createElement("textarea");
      ta.value = val; ta.style.cssText = "position:fixed;opacity:0;";
      document.body.appendChild(ta); ta.focus(); ta.select();
      const ok = document.execCommand("copy"); document.body.removeChild(ta); return ok;
    } catch (_) { return false; }
  }

  function init() {
    const inp = document.getElementById("ntfy-topic-input");
    const rev = document.getElementById("ntfy-reveal-btn");
    const qrB = document.getElementById("ntfy-qr-btn");
    const qrW = document.getElementById("ntfy-qr-wrap");
    const tst = document.getElementById("ntfy-test-btn");
    const tog = document.getElementById("ntfy-toggle-btn");
    const rot = document.getElementById("ntfy-rotate-btn");

    document.querySelector('#unified-settings-tabs .settings-tab-btn[data-tab="ntfy"]')?.addEventListener("click", () => {
      loadNtfyConfig();
      loadInterest(currentStatus);
    });
    document.getElementById("interest-settings-details")?.addEventListener("toggle", (e) => {
      if (e.target.open) loadInterest(currentStatus);
    });
    rev?.addEventListener("click", () => {
      const h = inp.type === "password";
      inp.type = h ? "text" : "password";
      rev.textContent = h ? "Masquer" : "Afficher";
    });
    document.getElementById("ntfy-copy-code-btn")?.addEventListener("click", async () => {
      const ok = await copyText(extractTopic(ntfyState) || inp?.value || "");
      setNtfyMsg(ok ? "Code copié — colle-le dans ntfy (+ → Nom du sujet)." : "Copie impossible.", !ok);
    });
    document.getElementById("ntfy-copy-url-btn")?.addEventListener("click", async () => {
      const ok = await copyText((ntfyState && ntfyState.httpsUrl) || "");
      setNtfyMsg(ok ? "URL copiée." : "Copie impossible.", !ok);
    });
    qrB?.addEventListener("click", () => {
      if (!ntfyState?.qrDataUrl) return;
      const shown = qrW.style.display === "flex";
      qrW.style.display = shown ? "none" : "flex";
      qrB.textContent = shown ? "QR code" : "Masquer QR";
    });
    tst?.addEventListener("click", async () => {
      tst.disabled = true; setNtfyMsg("Envoi du test…", false);
      try {
        const r = await fetch("/api/interest/ntfy/test", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: "{}" });
        const d = await r.json().catch(() => ({}));
        setNtfyMsg(r.ok && d.success ? `Test envoyé (HTTP ${d.httpStatus || 200}) · vérifie ton téléphone.` : (d.error || `Échec (HTTP ${r.status}).`), !(r.ok && d.success));
      } catch (_) { setNtfyMsg("Erreur réseau pendant le test.", true); }
      finally { tst.disabled = false; }
    });
    tog?.addEventListener("click", async () => {
      const next = !(ntfyState && ntfyState.enabled); tog.disabled = true;
      try {
        const r = await fetch("/api/interest/ntfy/toggle", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled: next }) });
        const d = await r.json().catch(() => ({}));
        if (r.ok && d.success) { renderNtfy(d); setNtfyMsg(next ? "Notifications activées." : "Notifications en pause.", false); }
        else setNtfyMsg(d.error || "Modification impossible.", true);
      } catch (_) { setNtfyMsg("Erreur réseau.", true); }
      finally { tog.disabled = false; }
    });
    rot?.addEventListener("click", async () => {
      if (!window.confirm("Régénérer le code ? L’ancien canal ntfy ne recevra plus tes rappels.")) return;
      rot.disabled = true;
      try {
        const r = await fetch("/api/interest/ntfy/rotate", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: "{}" });
        const d = await r.json().catch(() => ({}));
        if (r.ok && d.success) { renderNtfy(d); setNtfyMsg("Nouveau code généré — réabonne-toi dans l’app ntfy.", false); }
        else setNtfyMsg(d.error || "Impossible de régénérer.", true);
      } catch (_) { setNtfyMsg("Erreur réseau.", true); }
      finally { rot.disabled = false; }
    });
    document.getElementById("interest-tab-pending")?.addEventListener("click", () => loadInterest("active"));
    document.getElementById("interest-tab-fired")?.addEventListener("click", () => loadInterest("fired"));
    document.getElementById("interest-refresh")?.addEventListener("click", () => loadInterest(currentStatus));
    loadNtfyConfig();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
