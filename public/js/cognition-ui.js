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
            .cog-status-badge { display:inline-flex; align-items:center; gap:5px; padding:2px 7px; border-radius:999px; font-size:0.66rem; font-weight:700; letter-spacing:0.02em; }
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
                <span id="cognition-dock-label">🧠 Tunnels & Réflexion</span>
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

        // 1. Référence primaire : traitement en cours -> ne retourne jamais "vert" ("prêt")
        if (isTreatmentActive) {
            if (!aiPingOk) {
                return { key: "rouge", text: "erreur ia" };
            }
            const stepStr = String((scopedQuery && scopedQuery.step) || "").toLowerCase();
            const isOtherProcess = /gervais|audit|vérif|mission|tunnel|ssd|rag|curiosit|outil|tool|recherche/i.test(stepStr) && !/rédaction finale|réponse d'alfred|alfred écrit|formule sa réponse/i.test(stepStr);
            if (isOtherProcess) {
                return { key: "mauve", text: "autre processus en cours" };
            }
            return { key: "orange", text: "alfred réfléchit" };
        }

        // 2. Traitement terminé : si l'IA est en erreur, afficher rouge, sinon vérifier autres processus en cours
        if (!aiPingOk) {
            return { key: "rouge", text: "erreur ia" };
        }
        const hasOtherProcess = Boolean(
            (activeThreads && activeThreads.length > 0) ||
            (curiosityStats && (curiosityStats.queuedCount > 0 || curiosityStats.readyToConsolidateCount > 0 || curiosityStats.isConsolidating))
        );
        if (hasOtherProcess) {
            return { key: "mauve", text: "autre processus en cours" };
        }

        // 3. Aucun traitement en cours : retour au statut vert "prêt"
        return { key: "vert", text: "prêt" };
    }
    function renderDock(queryStatus, threads, curiosityStats = null, telemetry = null) {
        const dock = document.getElementById("cognition-dock");
        const btn = document.getElementById("cognition-dock-btn");
        const label = document.getElementById("cognition-dock-label");
        const panel = document.getElementById("cognition-dock-panel");
        if (!dock || !btn || !label || !panel) return;

        const isQueryRunning = Boolean(
            queryStatus &&
            queryStatus.running &&
            (!window._stoppedUntil || Date.now() > window._stoppedUntil)
        );
        const activeConvoId = typeof getActiveConvoId === "function" ? getActiveConvoId() : "";
        const rawQuery = queryStatus || null;
        const queryConvo = rawQuery && (rawQuery.conversationId || rawQuery.threadId || rawQuery.conversation_id) ? String(rawQuery.conversationId || rawQuery.threadId || rawQuery.conversation_id) : "";
        const scopedQuery = (rawQuery && activeConvoId && queryConvo && queryConvo !== String(activeConvoId)) ? null : rawQuery;
        const activeThreads = (threads || []).filter(t => t.state !== "DONE" && (!t.conversationId || !activeConvoId || String(t.conversationId) === String(activeConvoId)));
        const waitingThreads = activeThreads.filter(t => t.state === "WAITING_USER" || t.state === "SPECULATING");

        const hasCuriosityWork = curiosityStats && (curiosityStats.queuedCount > 0 || curiosityStats.readyToConsolidateCount > 0 || curiosityStats.isConsolidating);
        if (isBlankChatWindow() && !isQueryRunning && activeThreads.length === 0) {
            dock.classList.remove("visible");
            return;
        }
        dock.classList.add("visible");
        const stateInfo = resolveDockState(scopedQuery, activeThreads, curiosityStats);
        dock.classList.remove("dock-state-mauve", "dock-state-orange", "dock-state-gris", "dock-state-vert", "dock-state-rouge");
        dock.classList.add("dock-state-" + stateInfo.key);
        dock.classList.add("visible");
        const qCount = curiosityStats ? (curiosityStats.queuedCount + curiosityStats.readyToConsolidateCount) : 0;
        const toggleHtml = ` <button type="button" class="dock-1s-toggle ${fast1sEnabled ? "active" : ""}" onclick="event.stopPropagation(); window._toggleDock1s();" title="Actualisation chaque seconde">1s</button>`;

        dock.classList.add("visible");
        btn.classList.toggle("has-question", waitingThreads.length > 0);

        const extraInfo = waitingThreads.length > 0 ? ` · question (${waitingThreads.length})` : (activeThreads.length > 0 ? ` · tunnels (${activeThreads.length})` : "");
        label.innerHTML = `<span class="dock-led"></span>${stateInfo.text}${extraInfo} · file (${qCount})${toggleHtml}`;

        let html = "";

        if (isQueryRunning) {
            html += `
                <div class="cog-card active" style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
                    <div style="flex:1;">
                        <div style="font-weight:bold;color:#c4b5fd;font-size:0.75rem;">REQUÊTE EN COURS</div>
                        <div>${escapeHtml((scopedQuery && scopedQuery.step) || "Traitement en cours...")}</div>
                    </div>
                    <button type="button" class="cog-stop-btn" onclick="window._stopAllCognition()">⏹ Stop</button>
                </div>
            `;
        }

        for (const t of activeThreads) {
            const isWait = t.state === "WAITING_USER" && typeof t.pendingQuestion === "string" && t.pendingQuestion.trim().length > 0;
            html += `
                <div class="cog-card ${isWait ? "waiting" : "active"}">
                    <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
                        <strong style="font-size:0.78rem;color:${isWait ? "#fdba74" : "#cbd5e1"};">
                            ${isWait ? "💬 Question d'éclaircissement" : "⚙️ Tunnel (" + t.stepCount + "/" + t.maxSteps + ")"} — ${escapeHtml(t.title)}
                        </strong>
                        <button type="button" style="background:transparent;border:none;color:#94a3b8;cursor:pointer;font-size:0.9rem;" onclick="window._delCogThread('${t.id}')">✕</button>
                    </div>
                    ${t.pendingQuestion
                        ? `<div style="margin-top:6px;color:#f8fafc;line-height:1.4;">${escapeHtml(t.pendingQuestion)}</div>`
                        : `<div style="margin-top:6px;color:#94a3b8;font-style:italic;display:flex;align-items:center;gap:6px;"><span class="cog-dot-pulse"></span><span>Préparation de la réponse en cours…</span></div>`}
                    ${isWait ? `
                        <div class="cog-reply-row">
                            <input type="text" id="cog-reply-${t.id}" placeholder="Ta précision pour Alfred..." onkeydown="if(event.key==='Enter') window._replyCogThread('${t.id}')" />
                            <button type="button" onclick="window._replyCogThread('${t.id}')">Répondre</button>
                        </div>
                    ` : ""}
                </div>
            `;
        }

        if (curiosityStats && (curiosityStats.queuedCount > 0 || curiosityStats.readyToConsolidateCount > 0 || curiosityStats.consolidatedTotal > 0)) {
            html += `
                <div class="cog-card" style="border-left: 3px solid #10b981;">
                    <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
                        <div style="display:flex;align-items:center;gap:6px;">
                            <strong style="font-size:0.76rem;color:#6ee7b7;">🌱 Curiosité & Mémoire RAG</strong>
                            
                        </div>
                        <button type="button" onclick="window._triggerCuriosityConsolidate()" style="background:#065f46;color:#ecfdf5;border:none;border-radius:5px;padding:3px 8px;font-size:0.72rem;cursor:pointer;">Consolider</button>
                    </div>
                    <div style="font-size:0.75rem;color:#cbd5e1;margin-top:4px;">
                        En file : <b>${curiosityStats.queuedCount}</b> · Prêts : <b>${curiosityStats.readyToConsolidateCount}</b> · Fiches RAG : <b>${curiosityStats.consolidatedTotal}</b>
                    </div>
                </div>
            `;
        }
        if (telemetry) {
            const diskTxt = (telemetry.server && typeof telemetry.server.diskFreeGB === "number" && !Number.isNaN(telemetry.server.diskFreeGB)) ? telemetry.server.diskFreeGB + " Go libres" : "SSD M.2 actif";
            const throttleTxt = telemetry.policy && telemetry.policy.throttleBackground
                ? "<span style=\"color:#fbbf24;\">⚠ Frein actif (" + escapeHtml(telemetry.policy.throttleReasons.join(", ")) + ")</span>"
                : "<span style=\"color:#34d399;\">✓ Nominal · PC gamer préservé</span>";
            html += `
                <div class="cog-card" style="border-left: 3px solid #3b82f6;">
                    <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
                        <strong style="font-size:0.76rem;color:#93c5fd;">💾 Stockage & Ressources</strong>
                        <button type="button" onclick="window._toggleCogLogs()" style="background:#1e3a8a;color:#dbeafe;border:none;border-radius:5px;padding:3px 8px;font-size:0.72rem;cursor:pointer;">📋 Journaux</button>
                    </div>
                    <div style="font-size:0.74rem;color:#cbd5e1;margin-top:4px;">
                        Cible : <b>server (${escapeHtml(diskTxt)})</b> · RAM passerelle : <b>${telemetry.gateway ? telemetry.gateway.usedMemPct : "?"}%</b><br/>
                        ${throttleTxt}
                    </div>
                    <div id="cog-logs-box" style="display:${window._cogLogsOpen ? "block" : "none"};margin-top:8px;border-top:1px solid #334155;padding-top:6px;">
                        <div style="display:flex;gap:4px;margin-bottom:6px;">
                            <button type="button" onclick="window._loadCogLogs('ALL')" style="background:#334155;color:#fff;border:none;border-radius:4px;padding:2px 6px;font-size:0.7rem;cursor:pointer;">Tous</button>
                            <button type="button" onclick="window._loadCogLogs('ERROR')" style="background:#7f1d1d;color:#fecaca;border:none;border-radius:4px;padding:2px 6px;font-size:0.7rem;cursor:pointer;">Erreurs</button>
                            <button type="button" onclick="window._loadCogLogs('TASK')" style="background:#064e3b;color:#a7f3d0;border:none;border-radius:4px;padding:2px 6px;font-size:0.7rem;cursor:pointer;">Tâches</button>
                        </div>
                        <div id="cog-logs-list" style="max-height:150px;overflow-y:auto;font-family:monospace;font-size:0.7rem;color:#cbd5e1;">${window._cogLogsHtml || "Chargement des journaux..."}</div>
                    </div>
                </div>
            `;
        }
        if (activeThreads.length > 0 || isQueryRunning) {
            html += `
                <div style="display:flex;justify-content:flex-end;margin-top:6px;">
                    <button type="button" class="cog-stop-btn" onclick="window._stopAllCognition()">⏹ Tout stopper</button>
                </div>
            `;
        }

        // Ne pas écraser le DOM si l'utilisateur tape dans un champ, lit les journaux ou si le HTML n'a pas changé
        const activeEl = document.activeElement;
        const isTyping = activeEl && panel.contains(activeEl) && (activeEl.tagName === "INPUT" || activeEl.tagName === "TEXTAREA");
        if (!isTyping && !window._cogLogsOpen) {
            if (!html || !html.trim()) {
                const convTxt = (typeof currentConversationId !== "undefined" && currentConversationId) ? String(currentConversationId) : "aucune";
                html = `<div class="cog-card"><div><strong>État :</strong> ${escapeHtml((stateInfo && stateInfo.text) || "Prêt")}</div><div style="opacity:0.8;margin-top:4px;">Discussion : ${escapeHtml(convTxt)} · Aucun tunnel actif.</div></div>`;
            }
            if (window._lastDockPanelHtml !== html) {
                window._lastDockPanelHtml = html;
                panel.innerHTML = html;
            }
        } else if (!isTyping && window._cogLogsOpen) {
            // Si les journaux sont ouverts, ne jamais réinitialiser le conteneur ni le scroll
            const logsList = document.getElementById("cog-logs-list");
            const savedScroll = logsList ? logsList.scrollTop : 0;
            if (!logsList) {
                window._lastDockPanelHtml = html;
                panel.innerHTML = html;
            } else {
                logsList.scrollTop = savedScroll;
            }
        }
    }

    window._replyCogThread = async function (id) {
        const input = document.getElementById("cog-reply-" + id);
        if (!input || !input.value.trim()) return;
        const msg = input.value.trim();
        input.value = "";
        input.disabled = true;

        // 1. Afficher immédiatement la bulle verte utilisateur dans le chat principal
        const chatBox = document.getElementById("alfred-messages");
        if (chatBox) {
            const bubble = document.createElement("div");
            bubble.className = "alfred-message user";
            bubble.innerHTML = escapeHtml(msg).replace(/\n/g, "<br>");
            chatBox.appendChild(bubble);
            bubble.scrollIntoView({ behavior: "smooth", block: "end" });
        }

        // 2. Récupérer l ID de conversation courant pour persister dans historique_chat.csv
        const convSelect = document.getElementById("conversation-select") || document.querySelector("select");
        const conversationId = convSelect && convSelect.value ? convSelect.value : null;

        try {
            const res = await fetch(`/api/threads/${id}/wake`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ message: msg, conversationId })
            });
            if (res.ok) {
                window._waitingTunnelId = id;
            }
        } catch (_) {}
        input.disabled = false;
        pollState();
    };

    window._cogLogsOpen = false;
    window._cogLogsHtml = "";
    window._toggleCogLogs = async function () {
        window._cogLogsOpen = !window._cogLogsOpen;
        window._lastDockPanelHtml = null;
        const box = document.getElementById("cog-logs-box");
        if (box) box.style.display = window._cogLogsOpen ? "block" : "none";
        if (window._cogLogsOpen) await window._loadCogLogs("ALL");
    };
    window._loadCogLogs = async function (level = "ALL") {
        try {
            const res = await fetch("/api/logs?level=" + encodeURIComponent(level) + "&limit=40");
            const data = await res.json();
            const logs = data.logs || [];
            window._cogLogsHtml = logs.length === 0
                ? "<div style=\"color:#64748b;\">Aucune entrée enregistrée.</div>"
                : logs.map(l => {
                    const color = l.level === "ERROR" ? "#f87171" : (l.level === "WARN" ? "#fbbf24" : (l.level === "TASK" ? "#34d399" : "#94a3b8"));
                    const time = (l.ts || "").slice(11, 19);
                    return `<div style="margin-bottom:4px;border-bottom:1px solid rgba(51,65,85,0.4);padding-bottom:2px;"><span style="color:#64748b;">[${time}]</span> <b style="color:${color};">[${l.level}]</b> <span style="color:#a5b4fc;">${escapeHtml(l.category)}</span>: ${escapeHtml(l.message)}</div>`;
                }).join("");
            const list = document.getElementById("cog-logs-list");
            if (list) list.innerHTML = window._cogLogsHtml;
        } catch (_) {}
    };

    window._triggerCuriosityConsolidate = async function () {
        await fetch("/api/curiosity/consolidate", { method: "POST" }).catch(() => {});
        pollState();
    };

    window._delCogThread = async function (id) {
        await fetch(`/api/threads/${id}`, { method: "DELETE" }).catch(() => {});
        pollState();
    };

    window._stopAllCognition = async function () {
        const convId = getActiveConversationId();
        if (window._activeQueryControllers) {
            for (const c of window._activeQueryControllers) { try { c.abort(); } catch (_) {} }
            window._activeQueryControllers.clear();
        }
        try { window.stop(); } catch (_) {}

        window._stoppedUntil = Date.now() + 15000;
        document.querySelectorAll(".status-message, #status-container, .typing-indicator, .alfred-typing, .loader-container").forEach(el => el.remove());

        if (convId) {
            setInterruptedFlag(convId, true);
            ensureInterruptedMessageVisible();
        }

        renderDock({ running: false }, []);

        try {
            window._waitingTunnelId = null;
            await fetch("/api/threads/stop-all", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ conversationId: convId, logInterrupted: true })
            });
        } catch (_) {}
        pollState();
    };

    function escapeHtml(str) {
        return String(str || "")
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;");
    }

    async function pollState() {
        try {
            initCognitionUI();
            initCodeCopyObserver();
            ensureInterruptedMessageVisible();

            let qStatus = { running: false };
            try {
                const stRes = await fetch("/api/query-status");
                if (stRes.ok) qStatus = await stRes.json();
            } catch (_) {}

            let threads = [];
            try {
                const thRes = await fetch("/api/threads");
                if (thRes.ok) {
                    const data = await thRes.json();
                    const allThreads = (data.threads || []).filter(belongsToCurrentChat);
                    window._deliveredThreadIds = window._deliveredThreadIds || new Set();
                    for (const t of allThreads) {
                        if (t.state === "DONE" && t.finalConclusion && !t.chatDelivered && !window._deliveredThreadIds.has(t.id)) {
                            window._deliveredThreadIds.add(t.id);
                            const chatBox = document.getElementById("alfred-messages");
                            if (chatBox) {
                                const msgEl = document.createElement("div");
                                msgEl.className = "alfred-message bot";
                                chatBox.appendChild(msgEl);
                                if (typeof streamMessage === "function") {
                                    streamMessage(msgEl, t.finalConclusion);
                                } else {
                                    msgEl.innerHTML = escapeHtml(t.finalConclusion).replace(/\n/g, "<br>");
                                }
                                msgEl.scrollIntoView({ behavior: "smooth", block: "end" });
                            }
                            fetch(`/api/threads/${t.id}/ack`, {
                                method: "POST",
                                headers: { "Content-Type": "application/json" },
                                body: JSON.stringify({})
                            }).catch(() => {});
                        }
                    }
                    threads = allThreads;
                }
            } catch (_) {}

            try {
                const pingRes = await fetch("/api/brain-status", { cache: "no-store" });
                aiPingOk = pingRes.ok;
            } catch (_) {
                aiPingOk = false;
            }
            let curiosityStats = null;
            try {
                const curRes = await fetch("/api/curiosity");
                if (curRes.ok) curiosityStats = await curRes.json();
            } catch (_) {}
            let telemetry = null;
            try {
                const telRes = await fetch("/api/telemetry");
                if (telRes.ok) telemetry = await telRes.json();
            } catch (_) {}
            renderDock(qStatus, threads, curiosityStats, telemetry);
            const activeTunnel = (threads || []).find(th => th.state === "RUNNING" || (th.state !== "DONE" && th.state !== "WAITING_USER" && th.state !== "SPECULATING" && th.stepCount < th.maxSteps));
            if (!activeTunnel && window._waitingTunnelId) {
                window._waitingTunnelId = null;
            }
        } catch (_) {}
    }

    

    async function copyTextToClipboard(text, btnEl, defaultIcon = "📎") {
        let ok = false;
        try {
            if (navigator.clipboard && window.isSecureContext) {
                await navigator.clipboard.writeText(text);
                ok = true;
            }
        } catch (_) {}
        if (!ok) {
            const ta = document.createElement("textarea");
            ta.value = text;
            ta.style.position = "fixed";
            ta.style.opacity = "0";
            document.body.appendChild(ta);
            ta.select();
            try { ok = document.execCommand("copy"); } catch (_) {}
            ta.remove();
        }
        if (ok && btnEl) {
            btnEl.textContent = "✓";
            btnEl.style.background = "#065f46";
            btnEl.style.borderColor = "#10b981";
            btnEl.style.color = "#ecfdf5";
            setTimeout(() => {
                btnEl.textContent = defaultIcon;
                btnEl.style.background = "#1e293b";
                btnEl.style.borderColor = "rgba(148,163,184,0.35)";
                btnEl.style.color = "#e2e8f0";
            }, 1800);
        }
    }

    // Bouton "📎" et affichage du langage (data-lang) dans l'en-tête des blocs <pre><code>
    function enhanceCodeBlocksWithCopy() {
        const chatBox = document.getElementById("alfred-messages");
        if (!chatBox) return;

        chatBox.querySelectorAll("pre").forEach(pre => {
            const codeEl = pre.querySelector("code") || pre;

            if (pre.dataset.copyEnhanced !== "1") {
                pre.dataset.copyEnhanced = "1";
                pre.style.position = "relative";
                pre.style.paddingTop = "34px";

                const bar = document.createElement("div");
                bar.className = "alfred-code-header";
                bar.style.cssText = "position:absolute;top:0;left:0;right:0;height:28px;display:flex;align-items:center;justify-content:space-between;padding:0 10px;background:rgba(15,23,42,0.85);border-bottom:1px solid rgba(148,163,184,0.2);border-top-left-radius:inherit;border-top-right-radius:inherit;font-family:sans-serif;font-size:0.72rem;";

                const langSpan = document.createElement("span");
                langSpan.className = "alfred-code-lang";
                langSpan.style.cssText = "color:#94a3b8;text-transform:uppercase;font-weight:600;letter-spacing:0.04em;";
                langSpan.textContent = "CODE";

                const copyBtn = document.createElement("button");
                copyBtn.type = "button";
                copyBtn.title = "Copier le code";
                copyBtn.textContent = "📎";
                copyBtn.style.cssText = "background:#1e293b;color:#e2e8f0;border:1px solid rgba(148,163,184,0.35);border-radius:5px;padding:1px 7px;font-size:0.78rem;line-height:1.3;cursor:pointer;transition:all 0.15s ease;";

                copyBtn.addEventListener("click", (e) => {
                    e.stopPropagation();
                    const textToCopy = (codeEl.textContent || "").replace(/^\r?\n+|\r?\n+$/g, "");
                    copyTextToClipboard(textToCopy, copyBtn, "📎");
                });

                bar.appendChild(langSpan);
                bar.appendChild(copyBtn);
                pre.insertBefore(bar, pre.firstChild);
            }

            const langSpan = pre.querySelector(".alfred-code-lang");
            const dataLang = pre.getAttribute("data-lang");
            if (dataLang && langSpan) {
                langSpan.textContent = dataLang.toUpperCase();
            }
        });
    }

    // Rendre les adresses courriels (avec bouton 📎) et les URLs brutes cliquables dans les bulles
    function enhanceEmailsAndLinks() {
        const chatBox = document.getElementById("alfred-messages");
        if (!chatBox) return;

        const walker = document.createTreeWalker(chatBox, NodeFilter.SHOW_TEXT, {
            acceptNode(node) {
                if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
                const parent = node.parentElement;
                if (!parent) return NodeFilter.FILTER_REJECT;
                if (parent.closest("pre, code, a, button, input, textarea, script, style, .alfred-email-wrap")) {
                    return NodeFilter.FILTER_REJECT;
                }
                if (/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}|https?:\/\/[^\s<>"')]+/.test(node.nodeValue)) {
                    return NodeFilter.FILTER_ACCEPT;
                }
                return NodeFilter.FILTER_REJECT;
            }
        });

        const textNodes = [];
        let current;
        while ((current = walker.nextNode())) textNodes.push(current);

        const tokenRegex = /([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})|(https?:\/\/[^\s<>"')]+)/g;

        for (const textNode of textNodes) {
            const text = textNode.nodeValue;
            let lastIdx = 0;
            let match;
            tokenRegex.lastIndex = 0;
            const frag = document.createDocumentFragment();

            while ((match = tokenRegex.exec(text)) !== null) {
                if (match.index > lastIdx) {
                    frag.appendChild(document.createTextNode(text.slice(lastIdx, match.index)));
                }

                if (match[1]) {
                    // Adresse courriel : lien mailto cliquable + bouton 📎
                    const email = match[1];
                    const wrap = document.createElement("span");
                    wrap.className = "alfred-email-wrap";
                    wrap.style.cssText = "display:inline-flex;align-items:center;gap:4px;vertical-align:baseline;";

                    const mailLink = document.createElement("a");
                    mailLink.href = "mailto:" + email;
                    mailLink.textContent = email;
                    mailLink.style.cssText = "color:#38bdf8;text-decoration:underline;word-break:break-all;";

                    const copyBtn = document.createElement("button");
                    copyBtn.type = "button";
                    copyBtn.title = "Copier l adresse courriel";
                    copyBtn.textContent = "📎";
                    copyBtn.style.cssText = "background:#1e293b;color:#e2e8f0;border:1px solid rgba(148,163,184,0.35);border-radius:4px;padding:0 5px;font-size:0.72rem;line-height:1.35;cursor:pointer;vertical-align:middle;";
                    copyBtn.addEventListener("click", (e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        copyTextToClipboard(email, copyBtn, "📎");
                    });

                    wrap.appendChild(mailLink);
                    wrap.appendChild(copyBtn);
                    frag.appendChild(wrap);
                } else if (match[2]) {
                    // URL brute : nettoyer une éventuelle ponctuation finale (.,;)
                    let rawUrl = match[2];
                    let trailing = "";
                    const punctMatch = rawUrl.match(/[.,;:!?]+$/);
                    if (punctMatch) {
                        trailing = punctMatch[0];
                        rawUrl = rawUrl.slice(0, -trailing.length);
                    }
                    const urlLink = document.createElement("a");
                    urlLink.href = rawUrl;
                    urlLink.target = "_blank";
                    urlLink.rel = "noopener noreferrer";
                    urlLink.textContent = rawUrl;
                    urlLink.style.cssText = "color:#38bdf8;text-decoration:underline;word-break:break-all;";
                    frag.appendChild(urlLink);
                    if (trailing) frag.appendChild(document.createTextNode(trailing));
                }
                lastIdx = tokenRegex.lastIndex;
            }

            if (lastIdx < text.length) {
                frag.appendChild(document.createTextNode(text.slice(lastIdx)));
            }
            if (textNode.parentNode) {
                textNode.parentNode.replaceChild(frag, textNode);
            }
        }
    }

    function initCodeCopyObserver() {
        enhanceCodeBlocksWithCopy();
        enhanceEmailsAndLinks();
        const chatBox = document.getElementById("alfred-messages");
        if (chatBox && !chatBox.dataset.copyObserved) {
            chatBox.dataset.copyObserved = "1";
            let scheduled = false;
            const obs = new MutationObserver(() => {
                if (scheduled) return;
                scheduled = true;
                requestAnimationFrame(() => {
                    scheduled = false;
                    enhanceCodeBlocksWithCopy();
                    enhanceEmailsAndLinks();
                });
            });
            obs.observe(chatBox, { childList: true, subtree: true, characterData: true });
        }
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", () => {
            initCognitionUI();
            pollState();
        });
    } else {
        initCognitionUI();
        pollState();
    }
    let lastPollTick = 0;
    setInterval(() => {
        const delay = fast1sEnabled ? 1000 : 2500;
        if (Date.now() - lastPollTick >= delay) {
            lastPollTick = Date.now();
            pollState();
        }
    }, 500);
})();

window.addEventListener("load", () => { try { pollState(); } catch (_) {} });
document.addEventListener("change", (e) => { if (e && e.target && e.target.id === "conversation-switcher") { try { pollState(); } catch (_) {} } });

window.addEventListener("alfred:query-state", () => { if (typeof pollState === "function") pollState(); });
