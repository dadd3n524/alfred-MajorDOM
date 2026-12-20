(function () {
  const TTL_MS = 30 * 60 * 1000;
  const MAX_ENTRIES = 120;
  const entries = [];

  function prune(now = Date.now()) {
    while (entries.length && now - entries[0].ts > TTL_MS) entries.shift();
    while (entries.length > MAX_ENTRIES) entries.shift();
  }

  function pushEntry(entry) {
    const now = Date.now();
    prune(now);
    entries.push({
      ts: now,
      stage: String(entry?.stage || "pipeline"),
      summary: String(entry?.summary || ""),
      detail: typeof entry?.detail === "string" ? entry.detail : JSON.stringify(entry?.detail || "", null, 2),
    });
    prune(now);
    render();
  }

  function fmtTime(ts) {
    return new Date(ts).toLocaleTimeString("fr-CA", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  }

  function render() {
    const list = document.getElementById("ephemeral-log-list");
    const meta = document.getElementById("ephemeral-log-meta");
    if (!list || !meta) return;
    prune();
    meta.textContent = `${entries.length} entrée(s) · fenêtre 30 min max (mémoire uniquement)`;
    list.innerHTML = "";
    if (!entries.length) {
      const li = document.createElement("li");
      li.textContent = "Aucune trace récente (<= 30 min).";
      list.appendChild(li);
      return;
    }
    for (let i = entries.length - 1; i >= 0; i--) {
      const e = entries[i];
      const li = document.createElement("li");
      li.style.marginBottom = "8px";
      const head = document.createElement("div");
      head.style.cssText = "font-weight:600;font-size:12px;";
      head.textContent = `[${fmtTime(e.ts)}] ${e.stage}${e.summary ? " — " + e.summary : ""}`;
      li.appendChild(head);
      if (e.detail) {
        const pre = document.createElement("pre");
        pre.style.cssText = "margin:4px 0 0;padding:6px;font-size:11px;max-height:140px;overflow:auto;background:rgba(0,0,0,0.25);border-radius:4px;white-space:pre-wrap;word-break:break-word;";
        pre.textContent = e.detail.slice(0, 4000);
        li.appendChild(pre);
      }
      list.appendChild(li);
    }
  }

  window.AlfredEphemeralLog = {
    record: pushEntry,
    clear() { entries.length = 0; render(); },
    snapshot() { prune(); return entries.slice(); },
  };

  function bind() {
    document.getElementById("ephemeral-log-clear")?.addEventListener("click", () => window.AlfredEphemeralLog.clear());
    document.getElementById("ephemeral-log-copy")?.addEventListener("click", async () => {
      const txt = window.AlfredEphemeralLog.snapshot()
        .map((e) => `[${fmtTime(e.ts)}] ${e.stage} ${e.summary}\n${e.detail}`)
        .join("\n---\n");
      try { await navigator.clipboard?.writeText(txt || "(vide)"); } catch (_) {}
    });
    document.querySelector('#unified-settings-tabs .settings-tab-btn[data-tab="pipelog"]')?.addEventListener("click", render);
    render();
  }

  setInterval(() => prune(), 60000);
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", bind);
  else bind();
})();
