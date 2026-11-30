const fs = require("fs");
const { execFile } = require("child_process");
const path = require("path");
const { logEvent } = require("./logger");

const BUFFER_PATH = path.join(__dirname, "data", "curiosity_buffer.json");

class CuriosityEngine {
    constructor({ llamaServerUrl, brainUrl, activeModel, gpuQueue, resourceMonitor = null }) {
        this.llamaServerUrl = llamaServerUrl;
        this.brainUrl = brainUrl;
        this.activeModel = activeModel;
        this.gpuQueue = gpuQueue;
        this.resourceMonitor = resourceMonitor;
        this.lastUserActivityAt = Date.now();
        this.isConsolidating = false;
        this.idleThresholdMs = 3 * 60 * 1000;
        this.state = this.load();
    }

    load() {
        try {
            if (fs.existsSync(BUFFER_PATH)) {
                const parsed = JSON.parse(fs.readFileSync(BUFFER_PATH, "utf8"));
                return {
                    topics: Array.isArray(parsed.topics) ? parsed.topics : [],
                    consolidatedLog: Array.isArray(parsed.consolidatedLog) ? parsed.consolidatedLog : []
                };
            }
        } catch (err) {
            logEvent("ERROR", "CURIOSITY", "Erreur lecture buffer temporaire", { error: err.message });
        }
        return { topics: [], consolidatedLog: [] };
    }

    save() {
        try {
            const dir = path.dirname(BUFFER_PATH);
            if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
            const tmp = BUFFER_PATH + ".tmp";
            fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), "utf8");
            fs.renameSync(tmp, BUFFER_PATH);
        } catch (err) {
            logEvent("ERROR", "CURIOSITY", "Erreur sauvegarde buffer temporaire", { error: err.message });
        }
    }

    touchUserActivity() {
        this.lastUserActivityAt = Date.now();
    }

    purgeRecentUnconsolidated() {
        const before = this.state.topics.length;
        this.state.topics = this.state.topics.filter(t => t.status === "CONSOLIDATED");
        if (this.state.topics.length !== before) {
            logEvent("INFO", "CURIOSITY", "File de curiosité vidée suite à l'arrêt manuel");
        }
        this.save();
    }

    getStats() {
        const queued = this.state.topics.filter(t => t.status === "QUEUED_IDLE");
        const explored = this.state.topics.filter(t => t.status === "READY_TO_CONSOLIDATE");
        return {
            queuedCount: queued.length,
            readyToConsolidateCount: explored.length,
            consolidatedTotal: this.state.consolidatedLog.length,
            isConsolidating: this.isConsolidating,
            storageTarget: "server (SSD M.2)",
            idleSeconds: Math.floor((Date.now() - this.lastUserActivityAt) / 1000),
            recentTopics: this.state.topics.slice(0, 8),
            recentConsolidated: this.state.consolidatedLog.slice(0, 8)
        };
    }

    async assessActiveCuriosity(userPrompt, existingContext = "", abortSignal = null) {
        this.touchUserActivity();
        const clean = (userPrompt || "").trim();
        if (clean.length < 25) return null;
        if (/^(bonjour|salut|hello|merci|ok|oui|non|test|stop|\/|http)/i.test(clean)) return null;
        if (abortSignal && abortSignal.aborted) return null;

        const systemPrompt = `Tu es le module de Curiosité Épistémique d'Alfred.
Analyse la demande de l'utilisateur et le contexte déjà disponible pour évaluer ta compréhension globale du sujet.
Réponds UNIQUEMENT en JSON valide :
{
  "domaine": "Nom court et normalisé du thème",
  "maitrise_actuelle": 1 à 10,
  "lacune_critique_immediate": "Question précise de recherche si une info indispensable manque pour répondre maintenant, sinon null",
  "pistes_approfondissement_passif": [
    "Sous-sujet ou concept connexe à explorer plus tard pendant l'inactivité"
  ]
}`;

        try {
            const res = await fetch(`${this.llamaServerUrl}/v1/chat/completions`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                signal: abortSignal || AbortSignal.timeout(20000),
                body: JSON.stringify({
                    model: this.activeModel,
                    messages: [
                        { role: "system", content: systemPrompt },
                        { role: "user", content: `Demande : ${clean}\nContexte connu : ${existingContext.slice(0, 1500)}` }
                    ],
                    temperature: 0.15,
                    response_format: { type: "json_object" },
                    stream: false
                })
            });

            if (!res.ok) return null;
            const data = await res.json();
            const raw = data.choices?.[0]?.message?.content || "{}";
            const assessment = JSON.parse(raw);

            if (abortSignal && abortSignal.aborted) return null;
            if (assessment.domaine && Array.isArray(assessment.pistes_approfondissement_passif)) {
                this.recordCuriosityLeads(
                    assessment.domaine,
                    clean,
                    assessment.pistes_approfondissement_passif,
                    Number(assessment.maitrise_actuelle) || 5
                );
                logEvent("TASK", "CURIOSITY_ACTIVE", `Sujet évalué : ${assessment.domaine} (${assessment.maitrise_actuelle}/10)`);
            }
            return assessment;
        } catch (err) {
            if (err.name === "AbortError") throw err;
            logEvent("ERROR", "CURIOSITY_ACTIVE", `Échec évaluation : ${err.message}`);
            return null;
        }
    }

    recordCuriosityLeads(domain, originPrompt, leads = [], masteryScore = 5, immediateFinding = null) {
        const cleanDomain = String(domain || "Général").trim();
        let entry = this.state.topics.find(
            t => t.domain.toLowerCase() === cleanDomain.toLowerCase() && t.status !== "CONSOLIDATED" && t.status !== "FAILED"
        );

        if (!entry) {
            entry = {
                id: `cur-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                domain: cleanDomain,
                masteryScore,
                status: "QUEUED_IDLE",
                retryCount: 0,
                leads: [],
                notes: [],
                updatedAt: Date.now()
            };
            this.state.topics.unshift(entry);
        }

        for (const lead of leads) {
            const cleanLead = String(lead || "").trim();
            if (cleanLead && !entry.leads.includes(cleanLead) && entry.leads.length < 5) {
                entry.leads.push(cleanLead);
            }
        }

        if (immediateFinding) {
            entry.notes.push({
                source: "active_query",
                prompt: originPrompt.slice(0, 140),
                content: String(immediateFinding).slice(0, 1600),
                at: Date.now()
            });
        }

        entry.updatedAt = Date.now();
        this.state.topics = this.state.topics.slice(0, 30);
        this.save();
    }

    async runIdleCycle(isUserQueryRunningFn) {
        if (this.isConsolidating) return;
        if (typeof isUserQueryRunningFn === "function" && isUserQueryRunningFn()) return;
        if (Date.now() - this.lastUserActivityAt < this.idleThresholdMs) return;

        const target = this.state.topics.find(
            t => t.status === "QUEUED_IDLE" || t.status === "READY_TO_CONSOLIDATE"
        );
        if (!target) return;

        if (this.resourceMonitor) {
            const snap = await this.resourceMonitor.getSystemSnapshot(true);
            if (snap.policy.throttleBackground) {
                logEvent("WARN", "THROTTLE", `Cycle passif reporté : ${snap.policy.throttleReasons.join(", ")}`);
                return;
            }
        }

        this.isConsolidating = true;
        try {
            if (target.status === "QUEUED_IDLE") {
                logEvent("TASK", "CURIOSITY_IDLE", `Exploration passive lancée : ${target.domain}`);
                const queriesToExplore = target.leads.slice(0, 2);
                for (const q of queriesToExplore) {
                    if (Date.now() - this.lastUserActivityAt < this.idleThresholdMs) break;
                    try {
                        const res = await fetch(`${this.brainUrl}/execute_mission`, {
                            method: "POST",
                            headers: { "Content-Type": "application/json" },
                            signal: AbortSignal.timeout(120000),
                            body: JSON.stringify({
                                mission_id: `curiosity-idle-${Date.now()}`,
                                objectif_global: `Approfondissement autonome sur ${target.domain} : ${q}`,
                                cible_precise: q,
                                outils_suggeres: ["web_search", "rag_local"]
                            })
                        });
                        if (res.ok) {
                            const report = await res.json();
                            const summary = report.synthese || JSON.stringify(report.decouvertes || []).slice(0, 1600);
                            if (summary && summary.length > 30) {
                                target.notes.push({
                                    source: "idle_exploration",
                                    prompt: q,
                                    content: summary,
                                    at: Date.now()
                                });
                            }
                        }
                    } catch (e) {
                        logEvent("ERROR", "CURIOSITY_IDLE", `Sous-requête passive (${q}) : ${e.message}`);
                    }
                }
                try {
                    const scriptPath = path.join(__dirname, "fetch_news.sh");
                    const newsItems = await new Promise((resolve) => {
                        execFile(scriptPath, ["--json", target.domain], { timeout: 10000 }, (err, stdout) => {
                            if (err) return resolve([]);
                            try {
                                const arr = JSON.parse(String(stdout || "[]").trim());
                                resolve(Array.isArray(arr) ? arr : []);
                            } catch (_) { resolve([]); }
                        });
                    });
                    if (newsItems.length > 0) {
                        const formattedNews = newsItems.map(n => `- ${n.title} (${n.source})`).join("\n");
                        target.notes.push({
                            source: "google_news",
                            prompt: target.domain,
                            content: formattedNews,
                            at: Date.now()
                        });
                    }
                } catch (_) {}
                target.status = "READY_TO_CONSOLIDATE";
                target.updatedAt = Date.now();
                this.save();
                logEvent("INFO", "CURIOSITY_IDLE", `Exploration terminée pour ${target.domain}, prêt à consolider`);
                return;
            }

            if (target.status === "READY_TO_CONSOLIDATE") {
                const safeSlug = target.domain
                    .toLowerCase()
                    .normalize("NFD")
                    .replace(/[\u0300-\u036f]/g, "")
                    .replace(/[^a-z0-9]+/g, "_")
                    .replace(/^_|_$/g, "") || "general";
                const filename = `${safeSlug}.md`;

                const rawNotes = target.notes.length > 0
                    ? target.notes.map((n, i) => `### Fragment ${i + 1} (${n.source} — ${n.prompt})\n${n.content}`).join("\n\n")
                    : `Sujet : ${target.domain}\nPistes identifiées : ${(target.leads || []).join(", ")}`;

                const synthPrompt = `Tu es l'archiviste cognitif d'Alfred.
Rédige une fiche de connaissance claire, structurée et exploitable par le moteur RAG sur le SSD M.2 de "server".
Format attendu : Markdown structuré (# ${target.domain}, ## Principes clés, ## Détails techniques, ## Points de vigilance).`;

                const taskFn = async () => {
                    const res = await fetch(`${this.llamaServerUrl}/v1/chat/completions`, {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        signal: AbortSignal.timeout(180000),
                        body: JSON.stringify({
                            model: this.activeModel,
                            messages: [
                                { role: "system", content: synthPrompt },
                                { role: "user", content: `DOMAINE : ${target.domain}\n\nFRAGMENTS :\n${rawNotes.slice(0, 4000)}` }
                            ],
                            temperature: 0.2,
                            stream: false
                        })
                    });
                    if (!res.ok) throw new Error(`LLM HTTP ${res.status}`);
                    const data = await res.json();
                    return data.choices?.[0]?.message?.content || "";
                };

                const consolidatedMarkdown = this.gpuQueue
                    ? await this.gpuQueue.enqueue(taskFn, 15)
                    : await taskFn();

                if (consolidatedMarkdown && consolidatedMarkdown.trim().length > 40) {
                    const content = consolidatedMarkdown.trim() + "\n";

                    // Envoi vers Gervais (/archive_knowledge) au format exact MemoryEntry
                    const archRes = await fetch(`${this.brainUrl}/archive_knowledge`, {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        signal: AbortSignal.timeout(180000),
                        body: JSON.stringify({
                            sujet: target.domain,
                            synthese_validee: content,
                            tags: ["alfred_curiosity", "ssd_m2", safeSlug]
                        })
                    });

                    if (!archRes.ok) {
                        const errBody = await archRes.text().catch(() => "");
                        throw new Error(`Gervais HTTP ${archRes.status} ${errBody.slice(0, 120)}`);
                    }

                    target.status = "CONSOLIDATED";
                    this.state.consolidatedLog.unshift({
                        domain: target.domain,
                        file: filename,
                        storage: "server (SSD M.2)",
                        fragmentsCount: target.notes.length,
                        consolidatedAt: Date.now()
                    });
                    this.state.consolidatedLog = this.state.consolidatedLog.slice(0, 50);
                    this.state.topics = this.state.topics.filter(t => t.id !== target.id);
                    this.save();

                    logEvent("TASK", "RAG_SSD_M2", `Fiche archivée sur SSD M.2 de server : ${filename}`);
                }
            }
        } catch (err) {
            target.retryCount = (target.retryCount || 0) + 1;
            if (target.retryCount >= 2) {
                target.status = "FAILED";
            }
            this.save();
            logEvent("ERROR", "CURIOSITY_CONSOLIDATE", `Échec SSD M.2 (${target.domain}) : ${err.message}`);
        } finally {
            this.isConsolidating = false;
        }
    }
}

module.exports = { CuriosityEngine };
