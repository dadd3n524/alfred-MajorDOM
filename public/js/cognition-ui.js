window._lastDockPanelHtml = null;
(function () {
    // 1. Intercepteur AbortController pour couper /api/query instantanément au clic sur Stop
    const _origFetch = window.fetch.bind(window);
    window._activeQueryControllers = new Set();
    window.fetch = function (resource, init = {}) {
        const url = typeof resource === "string" ? resource : (resource && resource.url) || "";
        if (url.includes("/api/query") && !url.includes("/api/query-status")) {
            const ctrl = new AbortController();
            window._activeQueryControllers.add(ctrl);
            if (init.signal) {
                init.signal.addEventListener("abort", () => ctrl.abort(), { once: true });
            }
            init = { ...init, signal: ctrl.signal };
            return _origFetch(resource, init).finally(() => window._activeQueryControllers.delete(ctrl));
        }
        return _origFetch(resource, init);
    };

    const DRAWER_STATE_KEY = "alfred_cognition_panel_open";
    const INTERRUPTED_KEY = "alfred_interrupted_convs";
    let panelOpen = localStorage.getItem(DRAWER_STATE_KEY) === "true";

    function getActiveConversationId() {
        const sw = document.getElementById("conversation-switcher");
        return (sw && sw.value) ? sw.value : null;
    }

    function belongsToCurrentChat(t) {
        if (!t.conversationId) return true;
        const activeId = getActiveConversationId();
        return Boolean(activeId && t.conversationId === activeId);
    }

    function getInterruptedMap() {
        try { return JSON.parse(localStorage.getItem(INTERRUPTED_KEY) || "{}"); } catch (_) { return {}; }
    }
    function setInterruptedFlag(convId, val) {
        if (!convId) return;
        const map = getInterruptedMap();
        if (val) map[convId] = Date.now();
        else delete map[convId];
        localStorage.setItem(INTERRUPTED_KEY, JSON.stringify(map));
    }

    function injectStyles() {
        if (document.getElementById("cognition-ui-styles")) return;
        const style = document.createElement("style");
        style.id = "cognition-ui-styles";
        style.textContent = `
            #cognition-dock {
                margin: 6px 10px 8px 10px;
                display: none;
            }
            #cognition-dock.visible { display: block; }
            #cognition-dock-btn {
                width: 100%;
                background: rgba(15, 23, 42, 0.88);
                border: 1px solid #334155;
                color: #e2e8f0;
                padding: 7px 12px;
                border-radius: 10px;
                font-size: 0.8rem;
                display: flex;
                align-items: center;
                justify-content: space-between;
                cursor: pointer;
                transition: border-color 0.15s ease;
            }
            #cognition-dock-btn:hover { border-color: #8b5cf6; }
            #cognition-dock-btn.has-question {
                border-color: #ea580c;
                background: rgba(67, 20, 7, 0.72);
            }
            .cog-dot-pulse {
                display: inline-block;
                width: 8px;
                height: 8px;
                border-radius: 50%;
                background: #a855f7;
                margin-right: 7px;
                animation: cogBlink 1.2s infinite;
            }
            @keyframes cogBlink { 0%, 100% { opacity: 1; } 50% { opacity: 0.25; } }
            #cognition-dock-panel {
                display: none;
                background: #0f172a;
                border: 1px solid #334155;
                border-top: none;
                border-radius: 0 0 10px 10px;
                padding: 10px;
                color: #e2e8f0;
                font-size: 0.82rem;
            }
            #cognition-dock-panel.open { display: block; }
            .cog-card {
                background: #1e293b;
                border: 1px solid #334155;
                border-radius: 8px;
                padding: 9px 10px;
                margin-bottom: 8px;
            }
            .cog-card:last-child { margin-bottom: 0; }
            .cog-card.waiting { border-left: 3px solid #ea580c; }
            .cog-card.active { border-left: 3px solid #8b5cf6; }
            .cog-stop-btn {
                background: #dc2626;
                color: #fff;
                border: none;
                padding: 5px 10px;
                border-radius: 6px;
                font-size: 0.76rem;
                font-weight: bold;
                cursor: pointer;
                white-space: nowrap;
            }
            .cog-stop-btn:hover { background: #b91c1c; }
            .cog-status-badge { display:inline-flex; align-items:center; gap:5px; padding:2px 7px; border-radius:999px; font-size:0.66rem; font-weight:700; letter-spacing:0.02em; 
            .cog-status-badge.active { background:rgba(16,185,129,0.16); color:#34d399; border:1px solid rgba(16,185,129,0.4); }
            .cog-status-badge.waiting { background:rgba(245,158,11,0.16); color:#fbbf24; border:1px solid rgba(245,158,11,0.4); }
            .cog-status-badge.standby { background:rgba(100,116,139,0.18); color:#94a3b8; border:1px solid rgba(100,116,139,0.35); }
            .cog-status-dot { width:6px; height:6px; border-radius:50%; background:currentColor; }
            .cog-status-badge.active .cog-status-dot { animation: cogPulse 1.1s infinite ease-in-out; }
            @keyframes cogPulse { 0%, 100% { opacity:1; transform:scale(1); } 50% { opacity:0.35; transform:scale(0.75); } }
            .cog-reply-row {
                display: flex;
                gap: 6px;
                margin-top: 8px;
            }
            .cog-reply-row input {
                flex: 1;
                background: #0f172a;
                border: 1px solid #475569;
                color: #f8fafc;
                border-radius: 6px;
                padding: 6px 8px;
                font-size: 0.8rem;
            }
            .cog-reply-row button {
                background: #2563eb;
                color: #fff;
                border: none;
                border-radius: 6px;
                padding: 6px 10px;
                font-size: 0.78rem;
                font-weight: bold;
                cursor: pointer;
            }
            .cog-interrupted-msg {
                background: rgba(127, 29, 29, 0.28);
                border: 1px solid rgba(239, 68, 68, 0.45);
                color: #fca5a5;
                padding: 9px 13px;
                border-radius: 12px;
                margin: 8px 10px;
                font-size: 0.84rem;
                align-self: flex-start;
            }
        `;
        document.head.appendChild(style);
    }

    function setPanelOpen(open) {
        panelOpen = Boolean(open);
        localStorage.setItem(DRAWER_STATE_KEY, String(panelOpen));
        const panel = document.getElementById("cognition-dock-panel");
        const arrow = document.getElementById("cognition-dock-arrow");
        if (panel) panel.classList.toggle("open", panelOpen);
        if (arrow) arrow.textContent = panelOpen ? "▴" : "▾";
    }

    function ensureInterruptedMessageVisible() {
        const convId = getActiveConversationId();
        const messagesBox = document.getElementById("alfred-messages");
        if (!messagesBox) return;

        const existing = document.getElementById("alfred-interrupted-banner");
        const map = getInterruptedMap();
        const isInterrupted = convId && Boolean(map[convId]);

        if (!isInterrupted) {
            if (existing) existing.remove();
            return;
        }

        // Ne pas dupliquer si déjà présent dans le DOM ou déjà rendu depuis le CSV
        if (existing) return;
        if (messagesBox.textContent && messagesBox.textContent.includes("Cette requête a été interrompue.")) {
            setInterruptedFlag(convId, false);
            return;
        }

        const msg = document.createElement("div");
        msg.id = "alfred-interrupted-banner";
        msg.className = "cog-interrupted-msg";
        msg.textContent = "⏹ Cette requête a été interrompue.";
        messagesBox.appendChild(msg);
        messagesBox.scrollTop = messagesBox.scrollHeight;
    }

    function initCognitionUI() {
        const chatArea = document.getElementById("alfred-messages") || document.querySelector(".chat-messages");
        if (!chatArea || document.getElementById("cognition-dock")) return;

        injectStyles();

        // Supprimer l'ancien bouton Tunnels s'il existait dans l'en-tête
        const oldTopBtn = document.getElementById("cognition-toggle-btn");
        if (oldTopBtn) oldTopBtn.remove();

        const dock = document.createElement("div");
        dock.id = "cognition-dock";
        dock.innerHTML = `
            <button type="button" id="cognition-dock-btn">
                <span id="cognition-dock-label">Tunnels & Réflexion</span>
                <span id="cognition-dock-arrow">${panelOpen ? "▴" : "▾"}</span>
            </button>
            <div id="cognition-dock-panel" class="${panelOpen ? "open" : ""}"></div>
        `;
        chatArea.parentNode.insertBefore(dock, chatArea.nextSibling);

        document.getElementById("cognition-dock-btn").addEventListener("click", () => {
            setPanelOpen(!panelOpen);
        });

        // Effacer le drapeau "interrompu" dès que l'utilisateur envoie un nouveau message
        const sendBtn = document.getElementById("send-button") || document.querySelector("button[type='submit']");
        if (sendBtn) {
            sendBtn.addEventListener("click", () => {
                const convId = getActiveConversationId();
                if (convId) setInterruptedFlag(convId, false);
                const existing = document.getElementById("alfred-interrupted-banner");
                if (existing) existing.remove();
            });
        }
    }


    const dockStyle = document.createElement("style");
    dockStyle.id = "alfred-dock-5state-style";
    dockStyle.textContent = `
        #cognition-dock.dock-state-mauve #cognition-dock-btn { border-color: #a855f7; box-shadow: 0 0 12px rgba(168,85,247,0.35); background: rgba(88,28,135,0.35); }
        #cognition-dock.dock-state-orange #cognition-dock-btn { border-color: #f97316; box-shadow: 0 0 12px rgba(249,115,22,0.35); background: rgba(124,45,18,0.35); }
        #cognition-dock.dock-state-gris #cognition-dock-btn, #cognition-dock.dock-state-gris .dock-1s-toggle, #cognition-dock.dock-state-gris .cog-card { border-color: #6b7280 !important; box-shadow: none !important; background: rgba(55,65,81,0.55) !important; color: #d1d5db !important; }
        #cognition-dock.dock-state-vert #cognition-dock-btn { border-color: #10b981; box-shadow: 0 0 10px rgba(16,185,129,0.22); background: rgba(6,78,59,0.28); }
        #cognition-dock.dock-state-rouge #cognition-dock-btn { border-color: #ef4444; box-shadow: 0 0 14px rgba(239,68,68,0.45); background: rgba(127,29,29,0.42); }
        @keyframes alfredLedBlink {
            0%, 100% { opacity: 1; transform: scale(1); }
            50% { opacity: 0.35; transform: scale(0.86); }
        }
        .dock-led { display:inline-block; width:10px; height:10px; border-radius:50%; margin-right:6px; vertical-align:middle; animation: none; }
        .dock-state-mauve .dock-led { background:#c084fc; box-shadow:0 0 8px #a855f7; animation: alfredLedBlink 1.35s ease-in-out infinite; }
        .dock-state-orange .dock-led { background:#fb923c; box-shadow:0 0 8px #f97316; animation: alfredLedBlink 1.15s ease-in-out infinite; }
        .dock-state-gris .dock-led { background:#9ca3af; animation: none; }
        .dock-state-vert .dock-led { background:#34d399; box-shadow:0 0 6px #10b981; animation: none; }
        .dock-state-rouge .dock-led { background:#f87171; box-shadow:0 0 10px #ef4444; animation: none; }
        .dock-1s-toggle { font-size:0.7rem; padding:2px 7px; border-radius:999px; border:1px solid rgba(255,255,255,0.2); background:rgba(15,23,42,0.7); color:#e2e8f0; cursor:pointer; }
        .dock-1s-toggle.active { border-color:#34d399; color:#6ee7b7; }
    `;
    if (!document.getElementById("alfred-dock-5state-style")) document.head.appendChild(dockStyle);

    let fast1sEnabled = localStorage.getItem("alfred_dock_1s") !== "0";
    let aiPingOk = true;
    window._toggleDock1s = function() {
        fast1sEnabled = !fast1sEnabled;
        localStorage.setItem("alfred_dock_1s", fast1sEnabled ? "1" : "0");
        pollState();
    };
    function getActiveConvoId() {
        const sw = document.getElementById("conversation-switcher");
        if (typeof currentConversationId !== "undefined" && currentConversationId) return String(currentConversationId);
        if (sw && sw.value) return String(sw.value);
        return "";
    }
    function matchesActiveConvo(obj, activeConvoId) {
        if (!obj) return false;
        const itemConvo = obj.conversationId || obj.threadId || "";
        if (!itemConvo) return !activeConvoId;
        return String(itemConvo) === String(activeConvoId);
    }
    function isBlankChatWindow() {
        const box = document.getElementById("alfred-messages");
        const hasMsgDom = Boolean(box && box.querySelectorAll(".alfred-message, .message, .chat-message").length > 0);
        const hasText = Boolean(box && box.textContent && box.textContent.trim().length > 0);
        return !hasMsgDom && !hasText;
    }
    function resolveDockState(scopedQuery, activeThreads, curiosityStats) {
        const localProcessing = Boolean(
            (typeof isProcessingQuery !== "undefined" && isProcessingQuery) ||
            window._alfredQueryProcessing ||
            (Array.isArray(window.messageQueue) && window.messageQueue.length > 0)
        );
        const serverProcessing = Boolean(scopedQuery && scopedQuery.running);
        const isTreatmentActive = localProcessing || serverProcessing;

        if (isTreatmentActive) {
            if (!aiPingOk) {
                return { key: "rouge", text: "erreur ia" };
            }
            const targetNode = String(
                (scopedQuery && (scopedQuery.target_node || scopedQuery.targetNode || scopedQuery.node)) ||
                window._alfredTargetNode ||
                ""
            ).toLowerCase().trim();
            const stepStr = String((scopedQuery && scopedQuery.step) || "").toLowerCase();
            const isOtherProcess = /gervais|audit|vérif|mission|tunnel|ssd|rag|curiosit|outil|tool|recherche|tri|cadrage|règles/i.test(stepStr) &&
                !/rx\s*580|rx580|pc gamer|gamer|coder|qwen2\.5-coder|qwen3\.5|rédaction finale|réponse d'alfred|alfred écrit|formule sa réponse|synthèse/i.test(stepStr);
            if ((targetNode === "gervais" || targetNode === "ulefone" || isOtherProcess) &&
                targetNode !== "rx580" && targetNode !== "gamer" && targetNode !== "gpu") {
                return { key: "mauve", text: "autre processus en cours" };
            }
            const isRx580Active =
                targetNode === "rx580" ||
                targetNode === "gamer" ||
                targetNode === "gpu" ||
                /rx\s*580|rx580|pc gamer|gamer|coder|qwen2\.5-coder|qwen3\.5|rédaction finale|réponse d'alfred|alfred écrit|formule sa réponse|synthèse/i.test(stepStr);
            if (isRx580Active) {
                return { key: "orange", text: "pc gamer (rx 580)" };
            }
            return { key: "mauve", text: "autre processus en cours" };
        }

        if (!aiPingOk) {
            return { key: "rouge", text: "erreur ia" };
        }
        const bgRx580Active = Boolean(
            (Array.isArray(activeThreads) && activeThreads.some(t => t && (t.target_node === "rx580" || t.state === "THINKING"))) ||
            (curiosityStats && curiosityStats.isConsolidating)
        );
        if (bgRx580Active) {
            return { key: "orange", text: "pc gamer (rx 580)" };
        }
        const hasOtherProcess = Boolean(
            (activeThreads && activeThreads.length > 0) ||
            (curiosityStats && (curiosityStats.queuedCount > 0 || curiosityStats.readyToConsolidateCount > 0))
        );
        if (hasOtherProcess) {
            return { key: "mauve", text: "autre processus en cours" };
        }

        return { key: "vert", text: "prêt" };
    }

    let _latestServerQueryStatus = null;
    let _queryStatusFetchInFlight = false;
    let _queryStatusFetchFailed = false;
    let _wasServerRunningPrev = false;

    function resolveCurrentConvoIdForDock() {
        const sw = document.getElementById("conversation-switcher");
        if (sw && sw.value) return String(sw.value);
        if (typeof currentConversationId !== "undefined" && currentConversationId) return String(currentConversationId);
        return "";
    }

    async function refreshServerQueryStatus() {
        if (!window.__alfredSession || !window.__alfredSession.isAdmin) return;
        if (_queryStatusFetchInFlight) return;
        _queryStatusFetchInFlight = true;
        try {
            const convId = resolveCurrentConvoIdForDock();
            const qs = convId ? `?conversationId=${encodeURIComponent(convId)}` : "";
            const resp = await fetch(`/api/query-status${qs}`, { credentials: "include" });
            if (resp && resp.ok) {
                const data = await resp.json();
                _queryStatusFetchFailed = false;
                const nowRunning = Boolean(data && data.running);
                if (_wasServerRunningPrev && !nowRunning && convId && typeof loadConversation === "function") {
                    try { loadConversation(convId); } catch (_) {}
                }
                _wasServerRunningPrev = nowRunning;
                _latestServerQueryStatus = data;
            } else {
                _queryStatusFetchFailed = true;
            }
        } catch (_) {
            _queryStatusFetchFailed = true;
        } finally {
            _queryStatusFetchInFlight = false;
        }
    }

    let _lastAutoSyncAt = 0;

    function hasUnansweredUserMessageInDom() {
        const box = document.getElementById("alfred-messages");
        if (!box) return false;
        const msgs = Array.from(box.children).filter((el) => {
            if (!el || el.nodeType !== 1) return false;
            if (el.id === "alfred-interrupted-banner" || el.classList.contains("cog-interrupted-msg")) return false;
            return true;
        });
        if (msgs.length === 0) return false;

        const last = msgs[msgs.length - 1];
        const isAssistant = last.classList.contains("assistant") || last.classList.contains("bot");
        if (!isAssistant) return true;

        const bodyEl = last.querySelector(".message-body");
        const renderedText = bodyEl ? (bodyEl.textContent || "").trim() : (last.textContent || "").trim();
        return renderedText.length === 0;
    }

function applyDockVisualState() {
        refreshServerQueryStatus();
        const dock = document.getElementById("cognition-dock");
        if (!dock) {
            try { initCognitionUI(); } catch (_) {}
            return;
        }

        const localProcessing = Boolean(
            (typeof isProcessingQuery !== "undefined" && isProcessingQuery) ||
            window._alfredQueryProcessing ||
            (Array.isArray(window.messageQueue) && window.messageQueue.length > 0)
        );
        const serverRunning = Boolean(_latestServerQueryStatus && _latestServerQueryStatus.running);
        const hasActiveServerDetails = Boolean(
            serverRunning &&
            (
                (_latestServerQueryStatus && (_latestServerQueryStatus.step || _latestServerQueryStatus.target_node || _latestServerQueryStatus.targetNode || _latestServerQueryStatus.node))
            )
        );
        const convId = resolveCurrentConvoIdForDock();
        const wasInterruptedByUser = Boolean(convId && getInterruptedMap()[convId]);

        const awaitingResponseRender = !wasInterruptedByUser && hasUnansweredUserMessageInDom();

        let state;
        if (wasInterruptedByUser && !localProcessing) {
            state = { key: "gris", text: "interrompu" };
        } else if (!localProcessing && _queryStatusFetchFailed) {
            state = { key: "gris", text: "statut déconnecté" };
        } else if (!localProcessing && _latestServerQueryStatus === null) {
            state = { key: "gris", text: "chargement statut..." };
        } else if (serverRunning && !localProcessing && !hasActiveServerDetails) {
            state = { key: "gris", text: "reconnexion statut..." };
        } else if (typeof resolveDockState === "function") {
            state = resolveDockState(_latestServerQueryStatus, null, null);
        } else {
            state = { key: "vert", text: "prêt" };
        }

        // Verrou strict : impossible de passer au vert tant que la réponse complète n'est pas affichée
        if (state && state.key === "vert" && awaitingResponseRender) {
            state = { key: "gris", text: "synchronisation de la réponse..." };
            const now = Date.now();
            if (!localProcessing && !serverRunning && convId && typeof loadConversation === "function" && (now - _lastAutoSyncAt > 3000)) {
                _lastAutoSyncAt = now;
                try { loadConversation(convId); } catch (_) {}
            }
        }

        dock.classList.add("visible");
        dock.classList.remove(
            "dock-state-mauve",
            "dock-state-orange",
            "dock-state-gris",
            "dock-state-vert",
            "dock-state-rouge"
        );
        if (state && state.key) {
            dock.classList.add("dock-state-" + state.key);
        }

        const label = document.getElementById("cognition-dock-label");
        if (label && state) {
            label.innerHTML = `<span class="dock-led" aria-hidden="true"></span>`;
        }

        const panel = document.getElementById("cognition-dock-panel");
        if (panel) {
            const activeNode = window._alfredTargetNode || (state && state.key === "orange" ? "rx580" : state && state.key === "mauve" ? "gervais" : "aucun");
            const isRunning = Boolean(
                window._alfredQueryProcessing ||
                (window._activeQueryControllers && window._activeQueryControllers.size > 0) ||
                (_latestServerQueryStatus && _latestServerQueryStatus.running)
            );
            panel.innerHTML = `
                <div class="cog-card" style="display:flex;align-items:center;justify-content:space-between;gap:10px;">
                    <div>
                        <div><strong>État :</strong> ${state && state.text ? state.text : "prêt"} (${state && state.key ? state.key : "vert"})</div>
                        <div><strong>Requête active :</strong> ${isRunning ? "Oui" : "Non"}</div>
                        <div><strong>Nœud cible :</strong> ${activeNode}</div>
                    </div>
                    ${isRunning ? `<button type="button" class="cog-stop-btn" onclick="window._stopActiveAlfredQuery()">⏹ Arrêter</button>` : ""}
                </div>
            `;
        }
    }

    function bootCognitionUI() {
        try { initCognitionUI(); } catch (_) {}
        try { ensureInterruptedMessageVisible(); } catch (_) {}
        try { applyDockVisualState(); } catch (_) {}
    }
    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", bootCognitionUI, { once: true });
    } else {
        bootCognitionUI();
    }
    window.addEventListener("load", bootCognitionUI, { once: true });
    window.addEventListener("alfred:query-state", () => {
        try { applyDockVisualState(); } catch (_) {}
    });
    setInterval(() => {
        try { applyDockVisualState(); } catch (_) {}
    }, 1000);

})();

window.addEventListener("load", () => { try { pollState(); } catch (_) {} });
document.addEventListener("change", (e) => { if (e && e.target && e.target.id === "conversation-switcher") { try { pollState(); } catch (_) {} } });

window.addEventListener("alfred:query-state", () => { if (typeof pollState === "function") pollState(); });
