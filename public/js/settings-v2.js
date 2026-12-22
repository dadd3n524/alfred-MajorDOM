(function () {
  "use strict";
  if (window.__alfredSettingsV2Loaded) return;
  window.__alfredSettingsV2Loaded = true;

  const STORAGE_KEY = "alfred_node_sharing_enabled";
  const GROUPS = [
    { id: "account", label: "Compte", items: [{ tab: "account", label: "Compte" }] },
    {
      id: "node",
      label: "Mon PC & IA",
      items: [
        { tab: "link", label: "Liaison PC" },
        { tab: "resources", label: "Ressources & horaire" },
      ],
    },
    {
      id: "alfred",
      label: "Alfred",
      items: [
        { tab: "app", label: "Application" },
        { tab: "prompts", label: "System prompts" },
        { tab: "favorites", label: "Favoris & liens" },
      ],
    },
    { id: "themes", label: "Apparence", items: [{ tab: "themes", label: "Thèmes" }] },
    {
      id: "system",
      label: "Système",
      items: [
        { tab: "ntfy", label: "Notifications" },
        { tab: "pipelog", label: "Journal live" },
        { tab: "maintenance", label: "Entretien" },
      ],
    },
  ];

  const lastSubByGroup = {};
  const els = {};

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

  function findGroup(tabName) {
    return GROUPS.find((g) => g.items.some((it) => it.tab === tabName)) || GROUPS[0];
  }

  function getActiveLegacyTab() {
    const active = els.legacyTabs.querySelector(".settings-tab-btn.active");
    return (active && active.getAttribute("data-tab")) || "account";
  }

  function clickLegacyTab(tabName) {
    const btn = els.legacyTabs.querySelector(`.settings-tab-btn[data-tab="${tabName}"]`);
    if (btn) btn.click();
    syncFromLegacy();
  }

  function syncFromLegacy() {
    const tab = getActiveLegacyTab();
    const grp = findGroup(tab);
    lastSubByGroup[grp.id] = tab;

    for (const [id, b] of Object.entries(els.topBtns)) {
      const isAct = id === grp.id;
      b.className = "sv2-tab" + (isAct ? " is-active" : "");
      if (isAct && b.scrollIntoView) b.scrollIntoView({ block: "nearest", inline: "nearest" });
    }

    while (els.subBar.firstChild) els.subBar.removeChild(els.subBar.firstChild);
    if (grp.items.length <= 1) {
      els.subBar.className = "sv2-subtabs is-empty";
      return;
    }
    els.subBar.className = "sv2-subtabs";
    for (const it of grp.items) {
      els.subBar.appendChild(
        el("button", {
          type: "button",
          class: "sv2-subtab" + (it.tab === tab ? " is-active" : ""),
          text: it.label,
          onclick: () => clickLegacyTab(it.tab),
        })
      );
    }
  }

  function makeNumField(labelText, min, max, step, val) {
    const input = el("input", {
      type: "number",
      class: "sv2-input",
      min: String(min),
      max: String(max),
      step: String(step),
      value: String(val),
    });
    const wrap = el("label", { class: "sv2-field" }, [
      el("span", { class: "sv2-field-lbl", text: labelText }),
      input,
    ]);
    return { wrap, input };
  }

  function buildNodeCard() {
    const saved = localStorage.getItem(STORAGE_KEY);
    const initialOn = saved === null ? true : saved === "1";

    const badge = el("span", {
      class: "sv2-badge" + (initialOn ? "" : " is-paused"),
      text: initialOn ? "Partage actif" : "Pause / Mode jeu",
    });
    const checkbox = el("input", { type: "checkbox", "aria-label": "Activer le partage PC" });
    checkbox.checked = initialOn;

    const status = el("div", { class: "sv2-card-desc", text: "Chargement des réglages…" });

    const fPct = makeNumField("Budget cible (%)", 0, 20, 0.5, 1);
    const fCores = makeNumField("Cœurs max (0 = auto)", 0, 128, 1, 0);
    const fThreads = makeNumField("Threads max (0 = auto)", 0, 256, 1, 0);
    const fRam = makeNumField("RAM max Go (0 = auto)", 0, 512, 0.5, 0);
    const fVram = makeNumField("VRAM max Go (0 = auto)", 0, 256, 0.5, 0);

    const idleCb = el("input", { type: "checkbox" });
    idleCb.checked = true;
    const schedCb = el("input", { type: "checkbox" });
    schedCb.checked = false;
    const tStart = el("input", { type: "time", class: "sv2-input", value: "07:00" });
    const tEnd = el("input", { type: "time", class: "sv2-input", value: "23:30" });

    function applyBadge(on) {
      badge.className = "sv2-badge" + (on ? "" : " is-paused");
      badge.textContent = on ? "Partage actif" : "Pause / Mode jeu";
    }

    function applyPrefs(p) {
      if (!p) return;
      checkbox.checked = Boolean(p.sharingEnabled);
      localStorage.setItem(STORAGE_KEY, checkbox.checked ? "1" : "0");
      applyBadge(checkbox.checked);
      fPct.input.value = String(p.sharePercent ?? 1);
      fCores.input.value = String(p.maxCores ?? 0);
      fThreads.input.value = String(p.maxThreads ?? 0);
      fRam.input.value = String(p.maxRamGb ?? 0);
      fVram.input.value = String(p.maxVramGb ?? 0);
      idleCb.checked = p.idleOnly !== false;
      schedCb.checked = Boolean(p.pauseOutsideSchedule);
      if (p.activeHoursStart) tStart.value = p.activeHoursStart;
      if (p.activeHoursEnd) tEnd.value = p.activeHoursEnd;
    }

    async function loadPrefs() {
      try {
        const res = await fetch("/api/me/node-prefs", { credentials: "same-origin" });
        if (res.status === 401) {
          status.textContent = "Non connecté : choix mémorisé localement (connexion Google requise pour synchroniser).";
          return;
        }
        const d = await res.json().catch(() => ({}));
        if (res.ok && d.prefs) {
          applyPrefs(d.prefs);
          status.textContent = "Synchronisé avec votre compte — priorité propriétaire toujours active.";
        } else {
          status.textContent = d.error || "Impossible de lire les réglages serveur.";
        }
      } catch (_) {
        status.textContent = "Serveur injoignable — mode local actif.";
      }
    }

    async function savePrefs(payload, triggerBtn) {
      if (triggerBtn) triggerBtn.disabled = true;
      status.textContent = "Enregistrement…";
      try {
        const res = await fetch("/api/me/node-prefs", {
          method: "PUT",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (res.status === 401) {
          status.textContent = "Mode invité : enregistré localement uniquement.";
          return false;
        }
        const d = await res.json().catch(() => ({}));
        if (!res.ok || !d.prefs) {
          status.textContent = d.error || "Erreur lors de la sauvegarde.";
          return false;
        }
        applyPrefs(d.prefs);
        const h = new Date().toLocaleTimeString("fr-CA", { hour: "2-digit", minute: "2-digit" });
        status.textContent = `Enregistré sur votre compte (${h}).`;
        return true;
      } catch (_) {
        status.textContent = "Erreur réseau — non synchronisé.";
        return false;
      } finally {
        if (triggerBtn) triggerBtn.disabled = false;
      }
    }

    checkbox.addEventListener("change", () => {
      const on = Boolean(checkbox.checked);
      localStorage.setItem(STORAGE_KEY, on ? "1" : "0");
      applyBadge(on);
      window.dispatchEvent(new CustomEvent("alfred:node-sharing-change", { detail: { enabled: on } }));
      savePrefs({ sharingEnabled: on });
    });

    const saveBtn = el("button", {
      type: "button",
      class: "sv2-btn",
      text: "Enregistrer les limites PC",
      onclick: () =>
        savePrefs(
          {
            sharingEnabled: Boolean(checkbox.checked),
            sharePercent: Number(fPct.input.value),
            maxCores: Number(fCores.input.value),
            maxThreads: Number(fThreads.input.value),
            maxRamGb: Number(fRam.input.value),
            maxVramGb: Number(fVram.input.value),
            idleOnly: Boolean(idleCb.checked),
            activeHoursStart: tStart.value,
            activeHoursEnd: tEnd.value,
            pauseOutsideSchedule: Boolean(schedCb.checked),
          },
          saveBtn
        ),
    });

    const details = el("details", { class: "sv2-details" }, [
      el("summary", { text: "Limites matérielles & budget 1 % (agent local)" }),
      el("div", { class: "sv2-grid" }, [fPct.wrap, fCores.wrap, fThreads.wrap, fRam.wrap, fVram.wrap]),
      el("label", { class: "sv2-check" }, [idleCb, el("span", { text: "Uniquement quand le PC est inactif" })]),
      el("label", { class: "sv2-check" }, [schedCb, el("span", { text: "Mettre en pause hors de la plage horaire :" })]),
      el("div", { class: "sv2-grid" }, [
        el("label", { class: "sv2-field" }, [el("span", { class: "sv2-field-lbl", text: "Début" }), tStart]),
        el("label", { class: "sv2-field" }, [el("span", { class: "sv2-field-lbl", text: "Fin" }), tEnd]),
      ]),
      el("div", { class: "sv2-card-desc", text: "Ces plafonds seront appliqués automatiquement par l'agent local (Phase 3)." }),
      el("div", { class: "sv2-card-row" }, [saveBtn]),
    ]);

    const jumpBtn = el("button", {
      type: "button",
      class: "sv2-btn",
      text: "Code de liaison (sans F12) ↓",
      onclick: () => {
        const target = document.getElementById("menu-gen-link-btn");
        if (!target) return;
        target.scrollIntoView({ behavior: "smooth", block: "center" });
        target.classList.add("sv2-pulse");
        setTimeout(() => target.classList.remove("sv2-pulse"), 1800);
      },
    });

    els.refreshNodePrefs = loadPrefs;

    return el("div", { class: "sv2-card", id: "sv2-node-card" }, [
      el("div", { class: "sv2-card-row" }, [
        el("div", {}, [
          el("div", { class: "sv2-card-title", text: "Partage communautaire (1 %)" }),
          badge,
        ]),
        el("label", { class: "sv2-switch", title: "Mode jeu / pause partage" }, [
          checkbox,
          el("span", { class: "sv2-slider" }),
        ]),
      ]),
      status,
      details,
      el("div", { class: "sv2-card-row" }, [jumpBtn]),
    ]);
  }

  function buildSandboxCard() {
    const status = el("span", { class: "sv2-card-desc", text: "Vérification de tv…" });
    const openBtn = el("button", {
      type: "button",
      class: "sv2-btn",
      text: "Ouvrir la Sandbox",
      onclick: () => {
        if (window.AlfredSandbox && typeof window.AlfredSandbox.open === "function") {
          window.AlfredSandbox.open();
        }
      },
    });
    const card = el("div", { class: "sv2-card", id: "sv2-sbx-card" }, [
      el("div", { class: "sv2-card-row" }, [
        el("div", { class: "sv2-card-title", text: "Sandbox (nœud tv)" }),
        openBtn,
      ]),
      status,
    ]);
    els.refreshSandbox = async () => {
      try {
        const res = await fetch("/api/sandbox/health", { credentials: "same-origin" });
        if (res.status === 401 || res.status === 403) {
          status.textContent = "Réservée à l'administrateur.";
          openBtn.style.display = "none";
          return;
        }
        const d = await res.json().catch(() => ({}));
        status.textContent = res.ok && d.ok ? `tv en ligne · ${d.apps || 0} app(s) active(s) (TTL 24h par défaut)` : "tv indisponible.";
        openBtn.style.display = "";
      } catch (_) {
        status.textContent = "tv injoignable.";
      }
    };
    return card;
  }

  function mount() {
    if (document.getElementById("sv2-tabs")) return;
    els.legacyTabs = document.getElementById("unified-settings-tabs");
    if (!els.legacyTabs || !els.legacyTabs.parentNode) return;

    els.legacyTabs.classList.add("sv2-hidden");
    els.topBtns = {};

    const topBar = el("div", { id: "sv2-tabs", class: "sv2-tabs", role: "tablist" });
    for (const grp of GROUPS) {
      const btn = el("button", {
        type: "button",
        class: "sv2-tab",
        role: "tab",
        text: grp.label,
        onclick: () => {
          const target = lastSubByGroup[grp.id] || grp.items[0].tab;
          clickLegacyTab(target);
          if (target === "link" && els.refreshNodePrefs) els.refreshNodePrefs();
          if (target === "resources" && els.refreshSandbox) els.refreshSandbox();
        },
      });
      els.topBtns[grp.id] = btn;
      topBar.appendChild(btn);
    }

    els.subBar = el("div", { id: "sv2-subtabs", class: "sv2-subtabs is-empty" });
    els.legacyTabs.parentNode.insertBefore(topBar, els.legacyTabs);
    els.legacyTabs.parentNode.insertBefore(els.subBar, els.legacyTabs);

    const linkPanel = document.querySelector('#unified-settings-panels .unified-tab-panel[data-panel="link"]');
    if (linkPanel && !document.getElementById("sv2-node-card")) {
      linkPanel.insertBefore(buildNodeCard(), linkPanel.firstChild);
    }
    const resPanel = document.querySelector('#unified-settings-panels .unified-tab-panel[data-panel="resources"]');
    if (resPanel && !document.getElementById("sv2-sbx-card")) {
      resPanel.insertBefore(buildSandboxCard(), resPanel.firstChild);
    }

    const themesPanel = document.querySelector('#unified-settings-panels .unified-tab-panel[data-panel="themes"]');
    const tabTheme = document.getElementById("tab-theme");
    if (themesPanel && tabTheme && tabTheme.parentNode !== themesPanel) {
      themesPanel.appendChild(tabTheme);
    }
    const favPanel = document.querySelector('#unified-settings-panels .unified-tab-panel[data-panel="favorites"]');
    const tabLinks = document.getElementById("tab-links");
    if (favPanel && tabLinks && tabLinks.parentNode !== favPanel) {
      favPanel.querySelectorAll('button[onclick*="switchSettingsTab"]').forEach((b) => {
        b.style.display = "none";
      });
      favPanel.appendChild(tabLinks);
    }

    new MutationObserver(syncFromLegacy).observe(els.legacyTabs, {
      attributes: true,
      subtree: true,
      attributeFilter: ["class"],
    });

    syncFromLegacy();
    if (els.refreshNodePrefs) els.refreshNodePrefs();
    if (els.refreshSandbox) els.refreshSandbox();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount);
  else mount();
})();
