(function () {
  "use strict";
  if (window.__alfredPublicAuthLoaded) return;
  window.__alfredPublicAuthLoaded = true;

  let currentSession = { authenticated: false, isAdmin: false, hasOwnAi: false, authProvider: null, user: null };
  let modalEls = null;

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

  function makeEyeIcon(showing) {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", "18");
    svg.setAttribute("height", "18");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    const add = (tag, attrs) => {
      const n = document.createElementNS(ns, tag);
      for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
      svg.appendChild(n);
    };
    if (showing) {
      add("path", { d: "M17.94 17.94A10.9 10.9 0 0 1 12 19c-7 0-11-7-11-7a21.8 21.8 0 0 1 5.06-5.94" });
      add("path", { d: "M9.9 4.24A9.1 9.1 0 0 1 12 4c7 0 11 7 11 7a21.8 21.8 0 0 1-3.17 4.35" });
      add("line", { x1: "1", y1: "1", x2: "23", y2: "23" });
    } else {
      add("path", { d: "M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z" });
      add("circle", { cx: "12", cy: "12", r: "3" });
    }
    return svg;
  }

  function wrapPw(input) {
    const btn = el("button", {
      type: "button",
      class: "aui-pw-toggle",
      "aria-label": "Afficher le mot de passe",
      "aria-pressed": "false",
      title: "Afficher / masquer",
    }, [makeEyeIcon(false)]);
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const show = input.type === "password";
      input.type = show ? "text" : "password";
      btn.setAttribute("aria-label", show ? "Masquer le mot de passe" : "Afficher le mot de passe");
      btn.setAttribute("aria-pressed", show ? "true" : "false");
      while (btn.firstChild) btn.removeChild(btn.firstChild);
      btn.appendChild(makeEyeIcon(show));
    });
    return el("div", { class: "aui-pw-wrap" }, [input, btn]);
  }

  async function postJson(url, body) {
    const res = await fetch(url, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body || {}),
    });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data };
  }

  async function doLogout() {
    try {
      await fetch("/api/session/logout", { method: "POST", credentials: "same-origin" });
    } catch (_) {}
    try { sessionStorage.removeItem("userEmail"); } catch (_) {}
    window.location.href = "/";
  }

  function buildModal() {
    if (modalEls) return modalEls;
    const msg = el("div", { class: "aui-msg", role: "status" });
    const title = el("h3", { class: "aui-title", text: "Connexion" });

    const tabLogin = el("button", { type: "button", class: "aui-tab is-active", text: "Connexion" });
    const tabReg = el("button", { type: "button", class: "aui-tab", text: "Créer un compte" });
    const tabsBar = el("div", { class: "aui-tabs" }, [tabLogin, tabReg]);

    const loginEmail = el("input", { type: "email", class: "aui-input", autocomplete: "email", placeholder: "vous@exemple.com" });
    const loginPass = el("input", { type: "password", class: "aui-input", autocomplete: "current-password", placeholder: "••••••••••" });
    const loginBtn = el("button", { type: "submit", class: "aui-btn-primary", text: "Se connecter" });
    const loginForm = el("form", {
      onsubmit: async (e) => {
        e.preventDefault();
        setMsg("");
        loginBtn.disabled = true;
        const r = await postJson("/api/auth/local/login", { email: loginEmail.value.trim(), password: loginPass.value });
        loginBtn.disabled = false;
        if (!r.ok || !r.data.success) {
          setMsg(r.data.error || "Connexion refusée.", true);
          return;
        }
        try {
          if (r.data.user && r.data.user.email) sessionStorage.setItem("userEmail", r.data.user.email);
        } catch (_) {}
        window.location.reload();
      },
    }, [
      el("label", { class: "aui-field" }, [el("span", { class: "aui-label", text: "Adresse e-mail" }), loginEmail]),
      el("label", { class: "aui-field" }, [el("span", { class: "aui-label", text: "Mot de passe" }), wrapPw(loginPass)]),
      loginBtn,
      el("div", { class: "aui-links" }, [
        el("button", { type: "button", class: "aui-link-btn", text: "Mot de passe oublié ?", onclick: () => setView("forgot") }),
      ]),
    ]);

    const regName = el("input", { type: "text", class: "aui-input", autocomplete: "name", placeholder: "Votre nom (optionnel)" });
    const regEmail = el("input", { type: "email", class: "aui-input", autocomplete: "email", placeholder: "vous@exemple.com" });
    const regPass = el("input", { type: "password", class: "aui-input", autocomplete: "new-password", placeholder: "10 caractères minimum" });
    const regPass2 = el("input", { type: "password", class: "aui-input", autocomplete: "new-password", placeholder: "Confirmer le mot de passe" });
    const regBtn = el("button", { type: "submit", class: "aui-btn-primary", text: "Créer mon compte" });
    const regForm = el("form", {
      style: "display:none",
      onsubmit: async (e) => {
        e.preventDefault();
        setMsg("");
        if (regPass.value !== regPass2.value) {
          setMsg("Les deux mots de passe ne correspondent pas.", true);
          return;
        }
        regBtn.disabled = true;
        const r = await postJson("/api/auth/local/register", {
          name: regName.value.trim(),
          email: regEmail.value.trim(),
          password: regPass.value,
        });
        regBtn.disabled = false;
        setMsg(r.data.message || r.data.error || "Erreur.", !r.ok);
        if (r.ok) regForm.reset();
      },
    }, [
      el("label", { class: "aui-field" }, [el("span", { class: "aui-label", text: "Nom affiché" }), regName]),
      el("label", { class: "aui-field" }, [el("span", { class: "aui-label", text: "Adresse e-mail" }), regEmail]),
      el("label", { class: "aui-field" }, [el("span", { class: "aui-label", text: "Mot de passe (10+ car.)" }), wrapPw(regPass)]),
      el("label", { class: "aui-field" }, [el("span", { class: "aui-label", text: "Confirmer" }), wrapPw(regPass2)]),
      regBtn,
    ]);

    const forgotEmail = el("input", { type: "email", class: "aui-input", autocomplete: "email", placeholder: "vous@exemple.com" });
    const forgotBtn = el("button", { type: "submit", class: "aui-btn-primary", text: "Envoyer le lien" });
    const forgotForm = el("form", {
      style: "display:none",
      onsubmit: async (e) => {
        e.preventDefault();
        setMsg("");
        forgotBtn.disabled = true;
        const r = await postJson("/api/auth/local/forgot", { email: forgotEmail.value.trim() });
        forgotBtn.disabled = false;
        setMsg(r.data.message || r.data.error || "Erreur.", !r.ok);
      },
    }, [
      el("label", { class: "aui-field" }, [el("span", { class: "aui-label", text: "Adresse e-mail du compte local" }), forgotEmail]),
      forgotBtn,
      el("div", { class: "aui-links" }, [
        el("button", { type: "button", class: "aui-link-btn", text: "← Retour à la connexion", onclick: () => setView("login") }),
      ]),
    ]);

    let pendingResetToken = "";
    const resetPass = el("input", { type: "password", class: "aui-input", autocomplete: "new-password", placeholder: "10 caractères minimum" });
    const resetPass2 = el("input", { type: "password", class: "aui-input", autocomplete: "new-password", placeholder: "Confirmer le mot de passe" });
    const resetBtn = el("button", { type: "submit", class: "aui-btn-primary", text: "Valider le nouveau mot de passe" });
    const resetForm = el("form", {
      style: "display:none",
      onsubmit: async (e) => {
        e.preventDefault();
        setMsg("");
        if (resetPass.value !== resetPass2.value) {
          setMsg("Les deux mots de passe ne correspondent pas.", true);
          return;
        }
        resetBtn.disabled = true;
        const r = await postJson("/api/auth/local/reset", { token: pendingResetToken, password: resetPass.value });
        resetBtn.disabled = false;
        if (!r.ok) {
          setMsg(r.data.error || "Lien invalide.", true);
          return;
        }
        pendingResetToken = "";
        setView("login");
        setMsg(r.data.message || "Mot de passe mis à jour. Connectez-vous.", false);
      },
    }, [
      el("label", { class: "aui-field" }, [el("span", { class: "aui-label", text: "Nouveau mot de passe (10+ car.)" }), wrapPw(resetPass)]),
      el("label", { class: "aui-field" }, [el("span", { class: "aui-label", text: "Confirmer" }), wrapPw(resetPass2)]),
      resetBtn,
    ]);

    const oauthWrap = el("div", {}, [
      el("div", { class: "aui-sep", text: "ou" }),
      el("a", { class: "aui-btn-google", href: "/api/auth/google", text: "Continuer avec Google" }),
      el("button", { type: "button", class: "aui-btn-ghost", text: "Continuer en invité", onclick: closeModal }),
    ]);

    const overlay = el("div", {
      id: "alfred-auth-overlay",
      class: "aui-overlay",
      onclick: (e) => { if (e.target === overlay) closeModal(); },
    }, [
      el("div", { class: "aui-modal", role: "dialog", "aria-modal": "true" }, [
        el("div", { class: "aui-head" }, [
          title,
          el("button", { type: "button", class: "aui-close", "aria-label": "Fermer", text: "✕", onclick: closeModal }),
        ]),
        tabsBar,
        msg,
        loginForm,
        regForm,
        forgotForm,
        resetForm,
        oauthWrap,
      ]),
    ]);

    function setMsg(text, isErr) {
      msg.textContent = text || "";
      msg.className = "aui-msg" + (isErr ? " is-err" : "");
    }

    function setView(view) {
      setMsg("");
      loginForm.style.display = view === "login" ? "" : "none";
      regForm.style.display = view === "register" ? "" : "none";
      forgotForm.style.display = view === "forgot" ? "" : "none";
      resetForm.style.display = view === "reset" ? "" : "none";
      tabsBar.style.display = (view === "login" || view === "register") ? "" : "none";
      oauthWrap.style.display = view === "reset" ? "none" : "";
      tabLogin.className = "aui-tab" + (view === "login" ? " is-active" : "");
      tabReg.className = "aui-tab" + (view === "register" ? " is-active" : "");
      title.textContent = view === "register" ? "Créer un compte"
        : view === "forgot" ? "Mot de passe oublié"
        : view === "reset" ? "Nouveau mot de passe"
        : "Connexion";
    }

    tabLogin.addEventListener("click", () => setView("login"));
    tabReg.addEventListener("click", () => setView("register"));

    document.body.appendChild(overlay);
    modalEls = { overlay, setView, setMsg, setResetToken: (t) => { pendingResetToken = t; } };
    return modalEls;
  }

  function openModal(view, notice) {
    const m = buildModal();
    m.setView(view || "login");
    if (notice) m.setMsg(notice, false);
    m.overlay.classList.add("is-open");
  }

  function closeModal() {
    if (modalEls) modalEls.overlay.classList.remove("is-open");
  }

  window.alfredOpenAuthModal = openModal;
  window.showLoginScreen = () => openModal("login");
  window.showLoginModal = () => openModal("login");

  function mountFooterToggle(s) {
    const menu = document.getElementById("footer-popup-menu");
    if (!menu) return;
    let btn = document.getElementById("alfred-auth-toggle-btn");
    if (!btn) {
      btn = el("button", { type: "button", id: "alfred-auth-toggle-btn" });
      menu.appendChild(btn);
    }
    if (s.authenticated) {
      btn.textContent = "Se déconnecter";
      btn.onclick = doLogout;
    } else {
      btn.textContent = "Se connecter";
      btn.onclick = () => {
        menu.classList.add("hidden");
        openModal("login");
      };
    }
  }

  function renderAccountSection(s) {
    const panel = document.querySelector('#unified-settings-panels .unified-tab-panel[data-panel="account"]');
    if (!panel || document.getElementById("pau-account-card")) return;

    let badgeText = "Mode invité";
    let badgeCls = "pau-badge";
    let desc = "Connectez-vous (compte Alfred ou Google) pour sauvegarder vos réglages et lier votre PC.";
    const actions = [];

    if (s.authenticated) {
      const via = s.authProvider === "local" ? "mot de passe local" : "Google";
      if (s.isAdmin) {
        badgeText = "Administrateur";
        badgeCls = "pau-badge is-admin";
        desc = `Connecté via ${via}. Accès complet actif (Sandbox tv, entretien, journal live).`;
      } else {
        badgeText = "Membre";
        badgeCls = "pau-badge is-member";
        desc = s.hasOwnAi
          ? `Connecté via ${via}. Votre PC IA est lié et opérationnel.`
          : `Connecté via ${via}. Ouvrez Mon PC & IA → Liaison PC pour lier votre PC sans F12.`;
      }
      actions.push(el("button", { type: "button", class: "pau-btn is-secondary", text: "Se déconnecter", onclick: doLogout }));
    } else {
      actions.push(el("button", { type: "button", class: "pau-btn", text: "Se connecter", onclick: () => openModal("login") }));
    }

    panel.insertBefore(
      el("div", { class: "pau-card", id: "pau-account-card" }, [
        el("div", { class: "pau-row" }, [el("span", { class: badgeCls, text: badgeText }), ...actions]),
        el("div", { class: "pau-desc", text: desc }),
      ]),
      panel.firstChild
    );

    if (s.authenticated && !document.getElementById("pau-local-pw-card")) {
      const info = el("div", { class: "pau-desc", text: "Vérification…" });
      const curr = el("input", { type: "password", class: "aui-input", placeholder: "Mot de passe actuel" });
      const currWrap = el("label", { class: "aui-field", style: "display:none" }, [el("span", { class: "aui-label", text: "Mot de passe actuel" }), wrapPw(curr)]);
      const npw = el("input", { type: "password", class: "aui-input", placeholder: "Nouveau mot de passe (10+ car.)" });
      const npw2 = el("input", { type: "password", class: "aui-input", placeholder: "Confirmer le mot de passe" });
      const pwMsg = el("div", { class: "aui-msg" });
      const saveBtn = el("button", { type: "submit", class: "pau-btn", text: "Enregistrer le mot de passe" });

      const form = el("form", {
        onsubmit: async (e) => {
          e.preventDefault();
          pwMsg.textContent = "";
          if (npw.value !== npw2.value) {
            pwMsg.className = "aui-msg is-err";
            pwMsg.textContent = "Les deux mots de passe ne correspondent pas.";
            return;
          }
          saveBtn.disabled = true;
          const r = await postJson("/api/me/local-password", {
            currentPassword: currWrap.style.display === "none" ? "" : curr.value,
            newPassword: npw.value,
          });
          saveBtn.disabled = false;
          pwMsg.className = "aui-msg" + (r.ok ? "" : " is-err");
          pwMsg.textContent = r.ok ? "Mot de passe local enregistré ! Vous pouvez maintenant vous connecter sans Google." : (r.data.error || ("Erreur HTTP " + r.status));
          if (r.ok) {
            form.reset();
            currWrap.style.display = "";
            info.textContent = `Mot de passe local actif pour ${r.data.email || "votre compte"}.`;
          }
        },
      }, [
        currWrap,
        el("label", { class: "aui-field" }, [el("span", { class: "aui-label", text: "Nouveau mot de passe" }), wrapPw(npw)]),
        el("label", { class: "aui-field" }, [el("span", { class: "aui-label", text: "Confirmer" }), wrapPw(npw2)]),
        saveBtn,
        pwMsg,
      ]);

      const card = el("div", { class: "pau-card", id: "pau-local-pw-card" }, [
        el("div", { class: "aui-label", text: "Connexion sans Google (mot de passe local)" }),
        info,
        form,
      ]);
      panel.appendChild(card);

      fetch("/api/me/local-password", { credentials: "same-origin" })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (!d || !d.success) { info.textContent = "Non disponible pour cette session."; return; }
          if (d.hasPassword) {
            currWrap.style.display = "";
            info.textContent = `Actif pour ${d.email} — permet de se connecter sans Google.`;
          } else {
            currWrap.style.display = "none";
            info.textContent = `Aucun mot de passe défini pour ${d.email}. Créez-en un pour utiliser votre compte sans Google.`;
          }
        })
        .catch(() => { info.textContent = "Erreur de vérification."; });
    }
  }

  function renderGuestBanner(s) {
    if (s.authenticated || document.getElementById("pau-guest-banner")) return;
    const msgBox = document.getElementById("alfred-messages");
    if (!msgBox || !msgBox.parentNode) return;
    msgBox.parentNode.insertBefore(
      el("div", { class: "pau-banner", id: "pau-guest-banner" }, [
        el("span", { text: "Mode invité — connectez-vous pour accéder à votre compte et lier votre PC." }),
        el("button", { type: "button", class: "pau-btn", text: "Se connecter", onclick: () => openModal("login") }),
      ]),
      msgBox
    );
  }

  function hideAdminSubtabs(s) {
    if (s.isAdmin) return;
    const apply = () => {
      const subBar = document.getElementById("sv2-subtabs");
      if (!subBar) return;
      subBar.querySelectorAll(".sv2-subtab").forEach((b) => {
        const t = (b.textContent || "").trim();
        if (t === "Entretien" || t === "Journal live") b.style.display = "none";
      });
    };
    apply();
    const obsTarget = document.getElementById("sv2-subtabs");
    if (obsTarget) new MutationObserver(apply).observe(obsTarget, { childList: true });
  }

  function applySandboxLock(s) {
    if (s.isAdmin) return;
    const drawer = document.getElementById("sbx-drawer");
    const pill = document.getElementById("sbx-toggle-btn");
    if (pill) {
      pill.classList.add("is-locked-pill");
      pill.title = "Sandbox Alfred";
    }
    if (!drawer || document.getElementById("sbx-lock-panel")) return;
    drawer.classList.add("sbx-is-locked");

    const closeDrawer = () => {
      const closeBtn = drawer.querySelector('.sbx-head button[title*="Fermer"], .sbx-head button:last-child');
      if (closeBtn) closeBtn.click();
      else drawer.classList.remove("is-open");
    };

    const action = s.authenticated
      ? el("button", { type: "button", class: "pau-btn is-secondary", text: "Fermer", onclick: closeDrawer })
      : el("button", { type: "button", class: "pau-btn", text: "Se connecter", onclick: () => { closeDrawer(); openModal("login"); } });

    drawer.appendChild(
      el("div", { id: "sbx-lock-panel", class: "sbx-lock-panel" }, [
        el("div", { class: "sbx-lock-head" }, [
          el("strong", { text: "Sandbox" }),
          el("button", { type: "button", class: "aui-close", "aria-label": "Fermer", text: "✕", onclick: closeDrawer }),
        ]),
        el("div", { class: "sbx-lock-body" }, [
          el("div", { class: "sbx-lock-icon", text: s.authenticated ? "🔒" : "🧪" }),
          el("h4", { class: "sbx-lock-title", text: s.authenticated ? "Sandbox réservée à l'administrateur" : "Connectez-vous pour continuer" }),
          el("p", {
            class: "sbx-lock-desc",
            text: s.authenticated
              ? "L'exécution de conteneurs sur le serveur principal est réservée au propriétaire pour des raisons de sécurité."
              : "La Sandbox héberge des mini-applications isolées. Connectez-vous avec votre compte Alfred ou Google pour accéder à vos fonctionnalités.",
          }),
          action,
        ]),
        el("div", { class: "sbx-lock-foot", text: "alfred - MajorDOM" }),
      ])
    );
  }

  function handleUrlNotices() {
    const params = new URLSearchParams(window.location.search);
    if (params.get("auth_verified") === "1") {
      params.delete("auth_verified");
      const qs = params.toString();
      window.history.replaceState({}, "", window.location.pathname + (qs ? "?" + qs : ""));
      openModal("login", "Adresse e-mail vérifiée ! Vous pouvez maintenant vous connecter.");
    } else if (params.get("reset_token")) {
      const tok = params.get("reset_token");
      params.delete("reset_token");
      const qs = params.toString();
      window.history.replaceState({}, "", window.location.pathname + (qs ? "?" + qs : ""));
      const m = buildModal();
      m.setResetToken(tok);
      m.setView("reset");
      m.overlay.classList.add("is-open");
    }
  }

  async function init() {
    try {
      const p = window.__alfredSessionPromise;
      if (p) currentSession = await p;
      else {
        const res = await fetch("/api/session/status", { credentials: "same-origin" });
        if (res.ok) currentSession = await res.json();
      }
    } catch (_) {}

    if (!currentSession.authenticated) {
      try { sessionStorage.removeItem("userEmail"); } catch (_) {}
    }

    mountFooterToggle(currentSession);
    renderAccountSection(currentSession);
    renderGuestBanner(currentSession);
    hideAdminSubtabs(currentSession);
    applySandboxLock(currentSession);
    setTimeout(() => applySandboxLock(currentSession), 400);
    handleUrlNotices();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
