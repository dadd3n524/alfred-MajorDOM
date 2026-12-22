(function () {
  "use strict";
  if (window.__alfredSandboxHooksLoaded) return;
  window.__alfredSandboxHooksLoaded = true;

  function uniqueDelim(code, base) {
    let d = base;
    while (code.includes(d)) d += "_X";
    return d;
  }

  function wrapHtml(code, lang) {
    const t = code.trim();
    if (lang === "svg" || (/^<svg\b/i.test(t) && !/<html\b/i.test(t))) {
      return `<!doctype html>\n<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0f172a;}</style></head><body>${t}</body></html>`;
    }
    if (/<!doctype\b|<html\b/i.test(t)) return code;
    return `<!doctype html>\n<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{font-family:system-ui,sans-serif;padding:16px;}</style></head><body>\n${code}\n</body></html>`;
  }

  function wrapExec(code, lang) {
    if (["py", "python", "python3"].includes(lang)) {
      const d = uniqueDelim(code, "SBX_PY");
      return `cat > run.py << '${d}'\n${code}\n${d}\npython3 run.py`;
    }
    if (["js", "javascript", "node", "mjs"].includes(lang)) {
      const d = uniqueDelim(code, "SBX_JS");
      return `cat > run.mjs << '${d}'\n${code}\n${d}\nnode run.mjs`;
    }
    if (lang === "bash") {
      const d = uniqueDelim(code, "SBX_SH");
      return `cat > script.sh << '${d}'\n${code}\n${d}\nbash script.sh`;
    }
    return code;
  }

  function isHtmlLike(lang, code) {
    if (["html", "htm", "svg"].includes(lang)) return true;
    return !lang && /<!doctype\s+html|<html\b|<svg\b/i.test(code);
  }

  function isExecLike(lang) {
    return ["sh", "bash", "shell", "zsh", "py", "python", "python3", "js", "javascript", "node", "mjs"].includes(lang);
  }

  function makeBtn(label, cls, onClick) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "sbx-chat-btn" + (cls ? " " + cls : "");
    b.textContent = label;
    b.addEventListener("click", onClick);
    return b;
  }

  async function copyText(text, btn) {
    try {
      await navigator.clipboard.writeText(text);
    } catch (_) {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.cssText = "position:fixed;opacity:0;";
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand("copy"); } catch (__) {}
      document.body.removeChild(ta);
    }
    const old = btn.textContent;
    btn.textContent = "Copié";
    setTimeout(() => { btn.textContent = old; }, 1200);
  }

  async function deployPreview(pre, code, lang, btn) {
    const orig = btn.textContent;
    btn.disabled = true;
    btn.textContent = "Envoi...";
    const slug = pre.dataset.sbxSlug || `chat-${Date.now().toString(36)}`;
    try {
      const res = await fetch("/api/sandbox/apps", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slug,
          visibility: "private",
          ttlHours: 24,
          files: { "index.html": wrapHtml(code, lang) },
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.slug) {
        btn.textContent = "Erreur";
        btn.title = data.error || `HTTP ${res.status}`;
        setTimeout(() => { btn.textContent = orig; btn.disabled = false; }, 1800);
        return;
      }
      pre.dataset.sbxSlug = data.slug;
      btn.textContent = orig;
      btn.disabled = false;
      if (window.AlfredSandbox && typeof window.AlfredSandbox.openPreview === "function") {
        window.AlfredSandbox.openPreview(data.slug);
      }
    } catch (e) {
      btn.textContent = "Erreur";
      btn.title = e.message || "Réseau";
      setTimeout(() => { btn.textContent = orig; btn.disabled = false; }, 1800);
    }
  }

  function enhance(root) {
    for (const pre of root.querySelectorAll("pre")) {
      if (pre.dataset.sbxBound === "1") continue;
      const codeEl = pre.querySelector("code");
      const rawLang = (pre.getAttribute("data-lang") || "").trim().toLowerCase();
      const clsMatch = codeEl ? (codeEl.className || "").match(/language-([a-z0-9_+-]+)/i) : null;
      const lang = rawLang || (clsMatch ? clsMatch[1].toLowerCase() : "");
      const code = codeEl ? codeEl.textContent : pre.textContent;
      if (!code || !code.trim()) continue;

      pre.dataset.sbxBound = "1";
      const bar = document.createElement("div");
      bar.className = "sbx-codebar";

      if (isHtmlLike(lang, code)) {
        bar.appendChild(makeBtn("▶ Aperçu Sandbox", "is-accent", (e) => deployPreview(pre, code, lang, e.currentTarget)));
      }
      if (isExecLike(lang)) {
        const label = ["py", "python", "python3"].includes(lang)
          ? "▶ Python (bwrap)"
          : ["js", "javascript", "node", "mjs"].includes(lang)
            ? "▶ Node (bwrap)"
            : "▶ Terminal (bwrap)";
        bar.appendChild(makeBtn(label, "is-accent", () => {
          if (window.AlfredSandbox && typeof window.AlfredSandbox.runCode === "function") {
            window.AlfredSandbox.runCode(wrapExec(code, lang), "bwrap");
          }
        }));
      }
      bar.appendChild(makeBtn("Copier", "", (e) => copyText(code, e.currentTarget)));
      pre.insertAdjacentElement("afterend", bar);
    }
  }


  function enhanceDeployCards(root) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const re = /Sandbox\s+(?:d[ée]ploy[ée]e|pr[êe]te)\s*:\s*\/s\/([a-z0-9][a-z0-9_-]{1,40})\/?/i;
    const targets = [];
    let node;
    while ((node = walker.nextNode())) {
      const parent = node.parentElement;
      if (!parent || parent.closest("pre, code, .sbx-deploy-card")) continue;
      const m = (node.nodeValue || "").match(re);
      if (m) targets.push({ parent, slug: m[1] });
    }
    for (const { parent, slug } of targets) {
      if (parent.querySelector(`.sbx-deploy-card[data-slug="${slug}"]`)) continue;
      const card = document.createElement("div");
      card.className = "sbx-deploy-card";
      card.dataset.slug = slug;
      const title = document.createElement("span");
      title.className = "sbx-deploy-title";
      title.textContent = `Sandbox · ${slug}`;
      card.appendChild(title);
      card.appendChild(makeBtn("▶ Aperçu", "is-accent", () => window.AlfredSandbox && window.AlfredSandbox.openPreview(slug)));
      card.appendChild(makeBtn("Code", "", () => window.AlfredSandbox && window.AlfredSandbox.open(slug, "code")));
      const ext = document.createElement("a");
      ext.className = "sbx-chat-btn";
      ext.href = `/s/${encodeURIComponent(slug)}/`;
      ext.target = "_blank";
      ext.rel = "noopener noreferrer";
      ext.textContent = "↗";
      card.appendChild(ext);
      const dl = document.createElement("a");
      dl.className = "sbx-chat-btn";
      dl.href = `/api/sandbox/apps/${encodeURIComponent(slug)}/bundle`;
      dl.textContent = "⬇ .tar.gz";
      card.appendChild(dl);
      parent.appendChild(card);
    }
  }

  function init() {
    const box = document.getElementById("alfred-messages");
    if (!box) return;
    enhance(box);
    enhanceDeployCards(box);
    let timer = null;
    new MutationObserver(() => {
      if (timer) return;
      timer = setTimeout(() => { timer = null; enhance(box); enhanceDeployCards(box); }, 120);
    }).observe(box, { childList: true, subtree: true });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
