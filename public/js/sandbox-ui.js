(function () {
  "use strict";

  if (window.__alfredSandboxUiLoaded) return;
  window.__alfredSandboxUiLoaded = true;

  const state = {
    open: false,
    wide: false,
    tab: "preview",
    apps: [],
    currentSlug: "",
    currentApp: null,
    currentFile: "",
    createOpen: false,
  };

  const els = {};

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === undefined || v === null) continue;
        if (k === "class") node.className = v;
        else if (k === "text") node.textContent = String(v);
        else if (k.startsWith("on") && typeof v === "function") {
          node.addEventListener(k.slice(2), v);
        } else {
          node.setAttribute(k, String(v));
        }
      }
    }
    if (Array.isArray(children)) {
      for (const c of children) {
        if (c) node.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
      }
    }
    return node;
  }

  function showMsg(text, isErr) {
    if (!text) {
      els.msg.style.display = "none";
      els.msg.textContent = "";
      return;
    }
    els.msg.style.display = "block";
    els.msg.className = "sbx-msg" + (isErr ? " is-err" : "");
    els.msg.textContent = text;
  }

  async function api(path, opts) {
    const cfg = Object.assign({ credentials: "same-origin" }, opts || {});
    try {
      const res = await fetch("/api/sandbox" + path, cfg);
      const data = await res.json().catch(() => ({}));
      return { ok: res.ok, status: res.status, data };
    } catch (e) {
      return { ok: false, status: 0, data: { error: e.message || "Erreur réseau" } };
    }
  }

  function setHealth(ok, text) {
    const cls = "sbx-dot " + (ok === true ? "is-ok" : ok === false ? "is-err" : "");
    els.toggleDot.className = cls;
    els.headDot.className = cls;
    els.healthTxt.textContent = text;
  }

  async function checkHealth() {
    const r = await api("/health");
    if (r.ok && r.data && r.data.ok) {
      setHealth(true, `tv OK · ${r.data.apps || 0} app(s)`);
      return true;
    }
    if (r.status === 401) {
      setHealth(false, "Session requise");
      showMsg("Reconnectez-vous à Alfred pour accéder à la sandbox.", true);
      return false;
    }
    setHealth(false, "tv indisponible");
    return false;
  }

  function updateToolbarButtons() {
    const app = state.currentApp;
    const has = Boolean(app && state.currentSlug);
    els.visBtn.disabled = !has;
    els.delBtn.disabled = !has;
    if (els.copyLinkBtn) els.copyLinkBtn.disabled = !has;
    els.openExtBtn.style.pointerEvents = has ? "auto" : "none";
    els.openExtBtn.style.opacity = has ? "1" : "0.45";
    els.dlBtn.style.pointerEvents = has ? "auto" : "none";
    els.dlBtn.style.opacity = has ? "1" : "0.45";

    if (!has) {
      els.visBtn.textContent = "Privé";
      els.visBtn.className = "sbx-btn";
      els.openExtBtn.href = "#";
      els.dlBtn.href = "#";
      return;
    }
    const isPub = app.visibility === "public";
    els.visBtn.textContent = isPub ? "Public" : "Privé";
    els.visBtn.className = "sbx-btn" + (isPub ? " sbx-btn-public" : "");
    els.visBtn.title = isPub
      ? "Accessible sans session — cliquer pour passer en privé"
      : "Comptes autorisés uniquement — cliquer pour passer en public";
    els.openExtBtn.href = `/s/${encodeURIComponent(state.currentSlug)}/`;
    els.dlBtn.href = `/api/sandbox/apps/${encodeURIComponent(state.currentSlug)}/bundle`;
  }

  function resolveLocalFile(contents, rawRef) {
    const clean = String(rawRef || "").trim().split(/[?#]/)[0].replace(/^\.\//, "").replace(/^\/+/, "");
    return clean && Object.prototype.hasOwnProperty.call(contents, clean) ? contents[clean] : null;
  }

  function renderPreview() {
    if (!state.currentSlug || !state.currentApp) {
      els.previewUrl.textContent = "Aucune sandbox sélectionnée";
      els.iframe.removeAttribute("srcdoc");
      els.iframe.src = "about:blank";
      return;
    }
    const contents = state.currentApp.contents || {};
    const files = state.currentApp.files || [];
    const hasIndex = files.some((f) => f.path === "index.html");
    const url = `/s/${encodeURIComponent(state.currentSlug)}/`;
    if (!hasIndex) {
      els.previewUrl.textContent = `${url} (pas d'index.html — voir onglet Code)`;
      els.iframe.removeAttribute("srcdoc");
      els.iframe.src = "about:blank";
      return;
    }
    els.previewUrl.textContent = `${url} (${state.currentApp.visibility})`;
    if (typeof contents["index.html"] === "string") {
      let html = contents["index.html"];
      html = html.replace(/<link\b[^>]*rel=["']stylesheet["'][^>]*>/gi, (tag) => {
        const hm = tag.match(/href=["']([^"']+)["']/i);
        const cssTxt = hm ? resolveLocalFile(contents, hm[1]) : null;
        return cssTxt !== null ? `<style>${cssTxt.replace(/<\/style/gi, "<\\/style")}</style>` : tag;
      });
      html = html.replace(/<script\b([^>]*)src=["']([^"']+)["']([^>]*)>\s*<\/script>/gi, (tag, a, src, b) => {
        const jsTxt = resolveLocalFile(contents, src);
        if (jsTxt === null) return tag;
        const attrs = (a + " " + b).replace(/\s+/g, " ").trim();
        return `${attrs ? `<script ${attrs}>` : "<script>"}${jsTxt.replace(/<\/script/gi, "<\\/script")}</script>`;
      });
      els.iframe.removeAttribute("src");
      els.iframe.srcdoc = html;
      return;
    }
    els.iframe.removeAttribute("srcdoc");
    els.iframe.src = `${url}?t=${Date.now()}`;
  }

  function renderCode() {
    while (els.filesBar.firstChild) els.filesBar.removeChild(els.filesBar.firstChild);
    const app = state.currentApp;
    if (!app || !app.files || !app.files.length) {
      els.codePre.textContent = "Aucun fichier à afficher.";
      els.copyBtn.disabled = true;
      return;
    }
    const contents = app.contents || {};
    if (!state.currentFile || !app.files.some((f) => f.path === state.currentFile)) {
      const idx = app.files.find((f) => f.path === "index.html");
      state.currentFile = idx ? idx.path : app.files[0].path;
    }
    for (const f of app.files) {
      const btn = el("button", {
        type: "button",
        class: "sbx-file-pill" + (f.path === state.currentFile ? " is-active" : ""),
        text: f.path,
        onclick: () => {
          state.currentFile = f.path;
          renderCode();
        },
      });
      els.filesBar.appendChild(btn);
    }
    const copyBtn = el("button", {
      type: "button",
      class: "sbx-btn",
      text: "Copier",
      style: "margin-left:auto;",
      onclick: async () => {
        const txt = contents[state.currentFile];
        if (txt === undefined) return;
        try {
          await navigator.clipboard.writeText(txt);
        } catch (_) {
          const ta = el("textarea", { style: "position:fixed;opacity:0;" });
          ta.value = txt;
          document.body.appendChild(ta);
          ta.select();
          try { document.execCommand("copy"); } catch (__) {}
          document.body.removeChild(ta);
        }
        copyBtn.textContent = "Copié";
        setTimeout(() => { copyBtn.textContent = "Copier"; }, 1200);
      },
    });
    els.copyBtn = copyBtn;
    els.filesBar.appendChild(copyBtn);

    const text = contents[state.currentFile];
    if (text === undefined) {
      els.copyBtn.disabled = true;
      els.codePre.textContent = "(Fichier binaire ou trop volumineux — téléchargez le bundle .tar.gz)";
    } else {
      els.copyBtn.disabled = false;
      els.codePre.textContent = text;
    }
  }

  async function loadAppDetail(slug) {
    if (!slug) {
      state.currentSlug = "";
      state.currentApp = null;
      updateToolbarButtons();
      renderPreview();
      renderCode();
      return;
    }
    state.currentSlug = slug;
    const r = await api(`/apps/${encodeURIComponent(slug)}?content=1`);
    if (!r.ok) {
      showMsg(r.data.error || "Impossible de charger la sandbox.", true);
      state.currentApp = null;
      updateToolbarButtons();
      renderPreview();
      renderCode();
      return;
    }
    showMsg("");
    state.currentApp = r.data;
    state.currentFile = "";
    updateToolbarButtons();
    renderCode();
    if (state.tab === "preview") renderPreview();
  }

  async function loadApps(preferredSlug) {
    const r = await api("/apps");
    if (!r.ok) {
      if (r.status === 401) {
        showMsg("Session expirée ou non connectée : reconnectez-vous à Alfred.", true);
      } else {
        showMsg(r.data.error || "Erreur lors du chargement des sandboxes.", true);
      }
      return;
    }
    state.apps = Array.isArray(r.data.apps) ? r.data.apps : [];
    while (els.appSelect.firstChild) els.appSelect.removeChild(els.appSelect.firstChild);

    if (!state.apps.length) {
      els.appSelect.appendChild(el("option", { value: "", text: "(aucune sandbox active)" }));
      await loadAppDetail("");
      return;
    }

    for (const a of state.apps) {
      const label = `${a.slug} [${a.visibility === "public" ? "public" : "privé"}]`;
      els.appSelect.appendChild(el("option", { value: a.slug, text: label }));
    }

    const want = preferredSlug || state.currentSlug;
    const pick = state.apps.some((a) => a.slug === want) ? want : state.apps[0].slug;
    els.appSelect.value = pick;
    await loadAppDetail(pick);
  }

  function setTab(name) {
    state.tab = name;
    for (const [k, btn] of Object.entries(els.tabBtns)) {
      btn.className = "sbx-tab" + (k === name ? " is-active" : "");
    }
    for (const [k, pane] of Object.entries(els.panes)) {
      pane.className = "sbx-pane" + (k === name ? " is-active" : "");
    }
    if (name === "preview" && state.currentApp) renderPreview();
  }

  function openDrawer(slug, tab) {
    state.open = true;
    els.drawer.classList.add("is-open");
    els.backdrop.classList.add("is-open");
    if (tab) setTab(tab);
    checkHealth();
    loadApps(slug || undefined);
  }

  function closeDrawer() {
    state.open = false;
    els.drawer.classList.remove("is-open");
    els.backdrop.classList.remove("is-open");
  }

  function toggleDrawer() {
    if (state.open) closeDrawer();
    else openDrawer();
  }

  async function onToggleVisibility() {
    if (!state.currentApp || !state.currentSlug) return;
    const next = state.currentApp.visibility === "public" ? "private" : "public";
    els.visBtn.disabled = true;
    const r = await api(`/apps/${encodeURIComponent(state.currentSlug)}/visibility`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ visibility: next }),
    });
    if (!r.ok) {
      showMsg(r.data.error || "Échec du changement de visibilité.", true);
      els.visBtn.disabled = false;
      return;
    }
    showMsg(`Sandbox "${state.currentSlug}" passée en ${next === "public" ? "public" : "privé (404 hors session admin)"}.`);
    await loadApps(state.currentSlug);
  }

  async function onDeleteApp() {
    if (!state.currentSlug) return;
    if (!window.confirm(`Supprimer la sandbox "${state.currentSlug}" sur tv ?`)) return;
    const r = await api(`/apps/${encodeURIComponent(state.currentSlug)}`, { method: "DELETE" });
    if (!r.ok) {
      showMsg(r.data.error || "Échec de la suppression.", true);
      return;
    }
    showMsg(`Sandbox "${state.currentSlug}" supprimée.`);
    state.currentSlug = "";
    await checkHealth();
    await loadApps();
  }

  async function onCreateSubmit() {
    const slug = els.createSlug.value.trim();
    const visibility = els.createVis.value;
    const ttlHours = Number(els.createTtl.value || 24);
    const html = els.createHtml.value;
    if (!html.trim()) {
      showMsg("Ajoutez du contenu HTML avant d'enregistrer.", true);
      return;
    }
    els.createSaveBtn.disabled = true;
    const payload = {
      visibility,
      ttlHours,
      files: { "index.html": html },
    };
    if (slug) payload.slug = slug;
    const r = await api("/apps", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    els.createSaveBtn.disabled = false;
    if (!r.ok) {
      showMsg(r.data.error || "Échec de la création.", true);
      return;
    }
    state.createOpen = false;
    els.createPanel.style.display = "none";
    showMsg(`Sandbox "${r.data.slug}" prête (${r.data.visibility}).`);
    await checkHealth();
    await loadApps(r.data.slug);
    setTab("preview");
  }

  async function onRunScript() {
    const script = els.termScript.value;
    const mode = els.termMode.value;
    const image = els.termImage.value.trim();
    if (!script.trim()) {
      els.termOut.textContent = "Entrez un script shell à exécuter.";
      return;
    }
    els.termRunBtn.disabled = true;
    els.termOut.textContent = `Exécution (${mode}) en cours sur tv...`;
    const body = { mode, script };
    if (mode === "podman" && image) body.image = image;
    const r = await api("/exec", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    els.termRunBtn.disabled = false;
    if (!r.ok) {
      els.termOut.textContent = `Erreur (${r.status}): ${r.data.error || "Échec"}`;
      return;
    }
    const d = r.data;
    const parts = [
      `[${d.mode}] exit=${d.exitCode}${d.timedOut ? " (TIMEOUT)" : ""}`,
    ];
    if (d.stdout) parts.push("--- stdout ---\n" + d.stdout);
    if (d.stderr) parts.push("--- stderr ---\n" + d.stderr);
    els.termOut.textContent = parts.join("\n\n");
  }

  function mount() {
    if (document.getElementById("sbx-drawer")) return;

    // Bouton toggle dans le header d'Alfred
    els.toggleDot = el("span", { class: "sbx-dot" });
    els.toggleBtn = el("button", {
      type: "button",
      id: "sbx-toggle-btn",
      class: "sbx-toggle-btn",
      title: "Ouvrir / fermer la Sandbox (tv)",
      onclick: toggleDrawer,
    }, [els.toggleDot, "Sandbox"]);

    const hdrRight = document.querySelector(".alfred-header-right");
    const refreshBtn = document.getElementById("alfred-refresh-btn");
    if (hdrRight && refreshBtn) {
      hdrRight.insertBefore(els.toggleBtn, refreshBtn);
    } else if (hdrRight) {
      hdrRight.appendChild(els.toggleBtn);
    } else {
      els.toggleBtn.classList.add("sbx-toggle-fallback");
      document.body.appendChild(els.toggleBtn);
    }

    // Backdrop + tiroir
    els.backdrop = el("div", { class: "sbx-backdrop", onclick: closeDrawer });
    els.headDot = el("span", { class: "sbx-dot" });
    els.healthTxt = el("span", { class: "sbx-health-txt", text: "…" });

    els.wideBtn = el("button", {
      type: "button",
      class: "sbx-btn",
      title: "Élargir / réduire",
      text: "⤢",
      onclick: () => {
        state.wide = !state.wide;
        els.drawer.classList.toggle("is-wide", state.wide);
      },
    });
    const closeBtn = el("button", {
      type: "button",
      class: "sbx-btn",
      title: "Fermer (Échap)",
      text: "✕",
      onclick: closeDrawer,
    });
    const head = el("div", { class: "sbx-head" }, [
      el("div", { class: "sbx-head-title" }, [els.headDot, "Sandbox", els.healthTxt]),
      el("div", { class: "sbx-head-actions" }, [els.wideBtn, closeBtn]),
    ]);

    els.appSelect = el("select", {
      id: "sbx-app-select",
      class: "sbx-select",
      onchange: () => loadAppDetail(els.appSelect.value),
    });
    const reloadBtn = el("button", {
      type: "button",
      class: "sbx-btn",
      title: "Actualiser",
      text: "↻",
      onclick: () => { checkHealth(); loadApps(state.currentSlug); },
    });
    const newBtn = el("button", {
      type: "button",
      class: "sbx-btn sbx-btn-primary",
      title: "Créer ou remplacer une page",
      text: "+ Test",
      onclick: () => {
        state.createOpen = !state.createOpen;
        els.createPanel.style.display = state.createOpen ? "flex" : "none";
      },
    });
    els.visBtn = el("button", { type: "button", class: "sbx-btn", text: "Privé", onclick: onToggleVisibility });
    els.openExtBtn = el("a", { class: "sbx-btn", target: "_blank", rel: "noopener noreferrer", title: "Ouvrir /s/<slug>/", text: "↗" });
    els.copyLinkBtn = el("button", {
      type: "button",
      class: "sbx-btn",
      title: "Copier l'URL complète de la sandbox",
      text: "Copier lien",
      onclick: () => {
        if (!state.currentSlug) return;
        const url = `${window.location.origin}/s/${encodeURIComponent(state.currentSlug)}/`;
        const ok = () => {
          els.copyLinkBtn.textContent = "Copié ✓";
          showMsg(`Lien copié : ${url}`);
          setTimeout(() => { els.copyLinkBtn.textContent = "Copier lien"; }, 1500);
        };
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(url).then(ok).catch(() => showMsg("Copie impossible.", true));
          return;
        }
        const ta = document.createElement("textarea");
        ta.value = url;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        try { document.execCommand("copy"); ok(); } catch (_) { showMsg("Copie impossible.", true); }
        ta.remove();
      },
    });
    els.dlBtn = el("a", { class: "sbx-btn", title: "Télécharger le bundle .tar.gz", text: "⬇ .tar.gz" });
    els.delBtn = el("button", { type: "button", class: "sbx-btn sbx-btn-danger", title: "Supprimer", text: "🗑", onclick: onDeleteApp });

    const toolbar = el("div", { class: "sbx-toolbar" }, [
      els.appSelect, reloadBtn, newBtn, els.visBtn, els.copyLinkBtn, els.openExtBtn, els.dlBtn, els.delBtn,
    ]);

    // Formulaire rapide de création
    els.createSlug = el("input", { class: "sbx-input", placeholder: "slug (ex: test-ui)", type: "text" });
    els.createVis = el("select", { class: "sbx-select", style: "flex:0 0 110px;min-width:100px;" }, [
      el("option", { value: "private", text: "Privé" }),
      el("option", { value: "public", text: "Public" }),
    ]);
    els.createTtl = el("input", { class: "sbx-input", type: "number", min: "1", max: "72", value: "24", style: "max-width:76px;", title: "TTL en heures (1-72)" });
    els.createHtml = el("textarea", { class: "sbx-textarea", rows: "4" });
    els.createHtml.value = "<!doctype html>\n<html lang=\"fr\">\n<body style=\"font-family:sans-serif;padding:24px;\">\n  <h1>Sandbox prête</h1>\n  <button onclick=\"this.textContent='Cliqué !'\">Tester</button>\n</body>\n</html>";
    els.createSaveBtn = el("button", { type: "button", class: "sbx-btn sbx-btn-primary", text: "Déployer sur tv", onclick: onCreateSubmit });
    els.createPanel = el("div", { class: "sbx-create-panel", style: "display:none;" }, [
      el("div", { class: "sbx-create-row" }, [els.createSlug, els.createVis, els.createTtl, els.createSaveBtn]),
      els.createHtml,
    ]);

    // Onglets internes
    els.tabBtns = {
      preview: el("button", { type: "button", class: "sbx-tab is-active", text: "Aperçu", onclick: () => setTab("preview") }),
      code: el("button", { type: "button", class: "sbx-tab", text: "Code", onclick: () => setTab("code") }),
      terminal: el("button", { type: "button", class: "sbx-tab", text: "Terminal", onclick: () => setTab("terminal") }),
    };
    const tabs = el("div", { class: "sbx-tabs" }, [els.tabBtns.preview, els.tabBtns.code, els.tabBtns.terminal]);

    els.msg = el("div", { class: "sbx-msg", style: "display:none;" });

    // Pane Aperçu
    els.previewUrl = el("span", { class: "sbx-preview-url", text: "Aucune sandbox sélectionnée" });
    const iframeReload = el("button", { type: "button", class: "sbx-btn", text: "↻", style: "min-height:26px;padding:2px 8px;", onclick: renderPreview });
    els.iframe = el("iframe", {
      class: "sbx-iframe",
      sandbox: "allow-scripts allow-forms",
      referrerpolicy: "no-referrer",
      title: "Aperçu Sandbox",
    });
    const previewPane = el("div", { class: "sbx-pane is-active" }, [
      el("div", { class: "sbx-preview-bar" }, [els.previewUrl, iframeReload]),
      els.iframe,
    ]);

    // Pane Code
    els.filesBar = el("div", { class: "sbx-files-bar" });
    els.copyBtn = el("button", { type: "button", class: "sbx-btn", text: "Copier" });
    els.codePre = el("pre", { class: "sbx-code-wrap", text: "Sélectionnez une sandbox." });
    const codePane = el("div", { class: "sbx-pane" }, [els.filesBar, els.codePre]);

    // Pane Terminal
    els.termMode = el("select", {
      class: "sbx-select",
      style: "flex:0 0 175px;",
      onchange: () => {
        els.termImage.style.display = els.termMode.value === "podman" ? "inline-block" : "none";
      },
    }, [
      el("option", { value: "bwrap", text: "bwrap (rapide, isolé)" }),
      el("option", { value: "podman", text: "podman (conteneur)" }),
    ]);
    els.termImage = el("input", {
      class: "sbx-input",
      placeholder: "docker.io/library/alpine:latest",
      style: "display:none;flex:1 1 180px;",
    });
    els.termRunBtn = el("button", { type: "button", class: "sbx-btn sbx-btn-primary", text: "Exécuter", onclick: onRunScript });
    els.termScript = el("textarea", { class: "sbx-textarea", rows: "6", placeholder: "echo OK && uname -a" });
    els.termScript.value = "echo \"OK depuis $(uname -s)\"\nid";
    els.termOut = el("pre", { class: "sbx-term-out", text: "Sortie prête." });
    const termPane = el("div", { class: "sbx-pane" }, [
      el("div", { class: "sbx-term-wrap" }, [
        el("div", { class: "sbx-term-controls" }, [els.termMode, els.termImage, els.termRunBtn]),
        els.termScript,
        els.termOut,
      ]),
    ]);

    els.panes = { preview: previewPane, code: codePane, terminal: termPane };
    const body = el("div", { class: "sbx-body" }, [previewPane, codePane, termPane]);

    els.drawer = el("aside", { id: "sbx-drawer", class: "sbx-drawer", "aria-label": "Panneau Sandbox" }, [
      head, toolbar, els.createPanel, tabs, els.msg, body,
    ]);

    document.body.appendChild(els.backdrop);
    document.body.appendChild(els.drawer);

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && state.open) closeDrawer();
    });

    updateToolbarButtons();
    checkHealth();
  }

  window.AlfredSandbox = {
    open: openDrawer,
    close: closeDrawer,
    toggle: toggleDrawer,
    refresh: () => { checkHealth(); return loadApps(state.currentSlug); },
    openPreview: (slug) => openDrawer(slug, "preview"),
    runCode: (script, mode) => {
      openDrawer(undefined, "terminal");
      if (mode === "podman" || mode === "bwrap") {
        els.termMode.value = mode;
        els.termImage.style.display = mode === "podman" ? "inline-block" : "none";
      }
      if (typeof script === "string") els.termScript.value = script;
    },
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", mount);
  } else {
    mount();
  }
})();
