(function () {
  "use strict";
  if (window.__alfredPoolUiLoaded) return;
  window.__alfredPoolUiLoaded = true;

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === undefined || v === null) continue;
        if (k === "class") node.className = v;
        else if (k === "text") node.textContent = String(v);
        else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2), v);
        else node.setAttribute(k, String(v));
      }
    }
    if (Array.isArray(children)) {
      for (const c of children) {
        if (c) node.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
      }
    }
    return node;
  }

  function reasonLabel(code) {
    const map = {
      ok: "Éligible",
      sharing_paused: "En pause (Mode jeu)",
      budget_zero: "Budget à 0 %",
      owner_active: "Pause (PC actif)",
      outside_schedule: "Hors plage horaire",
      high_local_load: "Pause (CPU local chargé)",
      budget_exhausted: "Budget horaire atteint",
    };
    return map[code] || code || "—";
  }

  function buildInstallCmd(token) {
    const origin = window.location.origin;
    return [
      "mkdir -p ~/.config/alfred-link ~/.config/systemd/user",
      `curl -fsSL "${origin}/downloads/alfred_agent.py" -o ~/.config/alfred-link/alfred_agent.py && chmod 700 ~/.config/alfred-link/alfred_agent.py`,
      `umask 077 && printf 'ALFRED_BASE_URL=${origin}\\nAGENT_TOKEN=${token}\\nOLLAMA_URL=http://127.0.0.1:11434\\nHEARTBEAT_INTERVAL_SEC=30\\n' > ~/.config/alfred-link/agent.env`,
      `printf '[Unit]\\nDescription=Alfred Local Pool Agent\\nAfter=network-online.target\\n\\n[Service]\\nType=simple\\nEnvironmentFile=%%h/.config/alfred-link/agent.env\\nExecStart=/usr/bin/env python3 %%h/.config/alfred-link/alfred_agent.py\\nRestart=on-failure\\nRestartSec=10\\n\\n[Install]\\nWantedBy=default.target\\n' > ~/.config/systemd/user/alfred-agent.service`,
      "systemctl --user daemon-reload && systemctl --user enable --now alfred-agent.service",
    ].join(" && ");
  }

  function copyText(text, btn, defaultLabel) {
    const done = () => {
      btn.textContent = "Copié ✓";
      setTimeout(() => { btn.textContent = defaultLabel; }, 1500);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(() => { btn.textContent = "Erreur copie"; });
      return;
    }
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand("copy"); done(); } catch (_) {}
    ta.remove();
  }

  function mount(sess) {
    if (!sess || !sess.authenticated || document.getElementById("pui-card")) return;
    const linkPanel = document.querySelector('#unified-settings-panels .unified-tab-panel[data-panel="link"]');
    if (!linkPanel) return;

    const poolSummary = el("div", { class: "sv2-card-desc", text: "Chargement du pool…" });
    const myNodeLine = el("div", { class: "sv2-card-desc", text: "" });
    const tokenInfo = el("div", { class: "sv2-card-desc", text: "Aucun jeton agent actif." });
    const cmdBox = el("textarea", {
      readonly: "readonly",
      rows: "3",
      class: "sv2-input",
      style: "display:none;font-family:monospace;font-size:11px;min-height:66px;",
    });
    const copyBtn = el("button", {
      type: "button",
      class: "sv2-btn",
      style: "display:none;",
      text: "Copier la commande",
      onclick: () => copyText(cmdBox.value, copyBtn, "Copier la commande"),
    });
    const revokeBtn = el("button", {
      type: "button",
      class: "sv2-btn",
      style: "display:none;border-color:rgba(248,113,113,0.55);color:#fca5a5;background:rgba(127,29,29,0.25);",
      text: "Révoquer",
      onclick: async () => {
        if (!window.confirm("Révoquer le jeton de l'agent local ?")) return;
        const r = await fetch("/api/me/agent-token", { method: "DELETE", credentials: "same-origin" });
        if (r.ok) {
          cmdBox.style.display = "none";
          cmdBox.value = "";
          copyBtn.style.display = "none";
          revokeBtn.style.display = "none";
          tokenInfo.textContent = "Jeton révoqué.";
          refresh();
        }
      },
    });
    const genBtn = el("button", {
      type: "button",
      class: "sv2-btn",
      text: "Générer clé agent & commande",
      onclick: async () => {
        genBtn.disabled = true;
        try {
          const r = await fetch("/api/me/agent-token", {
            method: "POST",
            credentials: "same-origin",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ label: "pc-local" }),
          });
          const d = await r.json().catch(() => ({}));
          if (!r.ok || !d.token) {
            tokenInfo.textContent = d.error || "Erreur de génération.";
            return;
          }
          cmdBox.value = buildInstallCmd(d.token);
          cmdBox.style.display = "";
          copyBtn.style.display = "";
          revokeBtn.style.display = "";
          tokenInfo.textContent = "Clé affichée une seule fois — copiez et lancez la commande sur votre PC Linux.";
          refresh();
        } finally {
          genBtn.disabled = false;
        }
      },
    });

    async function refresh() {
      try {
        const [rp, rt] = await Promise.all([
          fetch("/api/pool/status", { credentials: "same-origin" }),
          fetch("/api/me/agent-token", { credentials: "same-origin" }),
        ]);
        if (rp.ok) {
          const dp = await rp.json();
          const pool = dp.pool || {};
          const q = pool.queue || {};
          poolSummary.textContent = `Pool : ${pool.onlineNodes || 0} nœud(s) en ligne · ${pool.eligibleNodes || 0} éligible(s) · poids ${pool.totalWeight || 0} · file ${q.queued || 0}/${q.leased || 0}`;
          if (pool.myNode) {
            const e = pool.myNode.effective || {};
            const stateTxt = pool.myNode.online ? reasonLabel(e.reason) : "Hors ligne";
            myNodeLine.textContent = `Votre PC : ${stateTxt} · budget ${e.usedSecThisHour || 0}/${e.hourlyBudgetSec || 0} s/h · plafond ${e.maxThreads || "?"} thread(s)`;
          } else {
            myNodeLine.textContent = "Votre PC n'a pas encore envoyé de heartbeat.";
          }
        }
        if (rt.ok) {
          const dt = await rt.json();
          revokeBtn.style.display = dt.hasToken ? "" : "none";
          if (!cmdBox.value) {
            tokenInfo.textContent = dt.hasToken
              ? `Jeton actif (${dt.label || "pc-local"})${dt.lastUsedAt ? " · dernier contact " + new Date(dt.lastUsedAt).toLocaleTimeString("fr-CA", { hour: "2-digit", minute: "2-digit" }) : ""}.`
              : "Aucun jeton agent actif.";
          }
        }
      } catch (_) {
        poolSummary.textContent = "Statut du pool indisponible.";
      }
    }

    const card = el("div", { class: "sv2-card", id: "pui-card" }, [
      el("div", { class: "sv2-card-row" }, [
        el("div", { class: "sv2-card-title", text: "Agent local & statut du pool (1 %)" }),
        el("button", { type: "button", class: "sv2-btn", text: "Actualiser", onclick: refresh }),
      ]),
      poolSummary,
      myNodeLine,
      tokenInfo,
      el("div", { class: "sv2-card-row" }, [
        genBtn,
        copyBtn,
        revokeBtn,
        sess.isAdmin ? el("button", {
          type: "button",
          class: "sv2-btn",
          text: "Tester le pool",
          onclick: async (ev) => {
            const b = ev.currentTarget;
            b.disabled = true;
            myNodeLine.textContent = "Envoi d'un test au pool (max 15 s)…";
            try {
              const r = await fetch("/api/pool/test-job", {
                method: "POST",
                credentials: "same-origin",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ prompt: "Réponds uniquement OK.", allowSelf: true }),
              });
              const d = await r.json().catch(() => ({}));
              const res = d.result || {};
              myNodeLine.textContent = res.ok
                ? `Test OK via ${res.nodeLabel} (${res.durationSec} s) : ${String(res.content || "").slice(0, 60)}`
                : `Test non exécuté : ${res.reason || res.error || d.error || r.status}`;
              refresh();
            } finally {
              b.disabled = false;
            }
          },
        }) : null,
      ]),
      cmdBox,
    ]);

    const nodeCard = document.getElementById("sv2-node-card");
    if (nodeCard && nodeCard.nextSibling) linkPanel.insertBefore(card, nodeCard.nextSibling);
    else if (nodeCard) linkPanel.appendChild(card);
    else linkPanel.insertBefore(card, linkPanel.firstChild);

    window.addEventListener("alfred:node-sharing-change", () => setTimeout(refresh, 350));
    refresh();
  }

  async function init() {
    let s = window.__alfredSession || null;
    if (!s && window.__alfredSessionPromise) {
      try { s = await window.__alfredSessionPromise; } catch (_) {}
    }
    if (!s) {
      try {
        const r = await fetch("/api/session/status", { credentials: "same-origin" });
        if (r.ok) s = await r.json();
      } catch (_) {}
    }
    mount(s);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
