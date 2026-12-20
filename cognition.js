const { resolveStageModel, fetchChatWithModelFallback, isCodeOrTechnicalPrompt } = require("./pipeline-router");
const fs = require('fs');
const path = require('path');

const THREADS_FILE = path.join(__dirname, 'data', 'threads.json');
const AI_PAUSED_FLAG = path.join(__dirname, 'data', 'ai_paused.flag');
const MAX_ACTIVE_SLOTS = 3;
const TICK_INTERVAL_MS = 2000;

class GPUQueue {
    constructor() {
        this.queue = [];
        this.busy = false;
    }

    enqueue(taskFn, priority = 10) {
        return new Promise((resolve, reject) => {
            this.queue.push({ taskFn, priority, resolve, reject });
            this.queue.sort((a, b) => a.priority - b.priority);
            this.processNext();
        });
    }

    async processNext() {
        if (this.busy || this.queue.length === 0) return;
        this.busy = true;
        const { taskFn, resolve, reject } = this.queue.shift();
        try {
            const result = await taskFn();
            resolve(result);
        } catch (err) {
            reject(err);
        } finally {
            this.busy = false;
            setImmediate(() => this.processNext());
        }
    }
}

class CognitionEngine {
    constructor({ ollamaUrl, ollamaModel, brainUrl, fetchFn }) {
        this.ollamaUrl = ollamaUrl;
        this.ollamaModel = ollamaModel;
        this.brainUrl = brainUrl;
        this.fetch = fetchFn;
        this.gpuQueue = new GPUQueue();
        this.threads = new Map();
        this.timer = null;
        this.generationId = 0;
        this.abortController = null;
        this.load();
    }

    getTargetUrl() {
        const envUrl = String(process.env.OLLAMA_URL || "").trim().replace(/\/+$/, "");
        return envUrl || String(this.ollamaUrl || "").trim().replace(/\/+$/, "");
    }

    getTargetRole() {
        const raw = String(process.env.ALFRED_LLM_TARGET || "both").trim().toLowerCase();
        return ["both", "alfred", "gervais"].includes(raw) ? raw : "both";
    }

    shouldRunBackgroundLlm() {
        return this.getTargetRole() !== "alfred";
    }

    load() {
        try {
            if (fs.existsSync(THREADS_FILE)) {
                const text = fs.readFileSync(THREADS_FILE, 'utf8').trim();
                if (text) {
                    const parsed = JSON.parse(text);
                    const list = Array.isArray(parsed)
                        ? parsed
                        : (parsed && Array.isArray(parsed.threads)
                            ? parsed.threads
                            : (parsed && typeof parsed === "object" ? Object.values(parsed) : []));
                    for (const t of list) {
                        if (!t || !t.id) continue;
                        if (t.state === 'THINKING') { t.state = 'ACTIVE'; t.target_node = null; }
                        this.threads.set(t.id, t);
                    }
                }
            }
        } catch (e) {
            console.error('[Cognition] Erreur chargement threads.json:', e.message);
        }
    }

    save() {
        try {
            const tmp = `${THREADS_FILE}.tmp`;
            fs.writeFileSync(tmp, JSON.stringify(Array.from(this.threads.values()), null, 2), 'utf8');
            fs.renameSync(tmp, THREADS_FILE);
        } catch (e) {
            console.error('[Cognition] Erreur sauvegarde threads.json:', e.message);
        }
    }

    createThread({ title, goal, priority = 5, userId = 'system', maxSteps = 5, sourceChat = false, conversationId = null }) {
        const id = `thr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        const thread = {
            id,
            userId,
            title: title || goal.slice(0, 48),
            goal,
            priority,
            sourceChat,
            conversationId,
            state: 'ACTIVE', // ACTIVE | THINKING | WAITING_GERVAIS | SPECULATING | WAITING_USER | SLEEP_CRON | DONE
            target_node: null,
            wakeAt: null,
            pendingQuestion: null,
            predictedBranches: [], // Hypothèses de réponses utilisateur pré-calculées
            speculationCount: 0,
            maxSpeculations: 2,
            finalConclusion: null,
            chatDelivered: false,
            scratchpad: [],
            stepCount: 0,
            maxSteps,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
        };
        this.threads.set(id, thread);
        this.save();
        return thread;
    }

    wakeThread(id, inputPayload = null, boostPriority = false) {
        const t = this.threads.get(id);
        if (!t) return null;
        if (inputPayload) {
            t.scratchpad.push({
                at: new Date().toISOString(),
                type: 'USER_OR_TRIGGER_INPUT',
                content: inputPayload
            });
            if (t.scratchpad.length > 8) t.scratchpad.shift();
        }
        if (boostPriority) t.priority = 1; // Urgence absolue dès que l'utilisateur répond
        t.pendingQuestion = null;
        t.wakeAt = null;
        t.state = 'ACTIVE';
        t.updatedAt = new Date().toISOString();
        this.save();
        return t;
    }

    // Réveille automatiquement le tunnel en attente de réponse humaine lorsqu'un message arrive dans le chat
    handleIncomingChatMessage(message, userId = 'admin') {
        const waitingThreads = this.listThreads().filter(
            t => (t.state === 'SPECULATING' || t.state === 'WAITING_USER') && (t.userId === userId || t.userId === 'admin')
        );
        if (waitingThreads.length > 0) {
            const target = waitingThreads[0];
            this.wakeThread(target.id, `Réponse utilisateur dans le chat : "${message}"`, true);
            return { action: 'WOKE_THREAD', thread: target };
        }
        return null;
    }

    stopAll() {
        this.generationId += 1;
        if (this.abortController) {
            try { this.abortController.abort(); } catch (_) {}
            this.abortController = null;
        }
        const count = this.threads.size;
        this.threads.clear();
        this.gpuQueue.queue = [];
        this.save();
        return count;
    }

    deleteThread(id) {
        const deleted = this.threads.delete(id);
        if (deleted) this.save();
        return deleted;
    }

    listThreads() {
        return Array.from(this.threads.values()).sort((a, b) => a.priority - b.priority);
    }

    isPaused() {
        try { return fs.existsSync(AI_PAUSED_FLAG); } catch (_) { return false; }
    }

    start() {
        if (this.isPaused()) {
            console.log('⏸️ [Cognition] En pause (ai_paused.flag présent) — démarrage différé');
            return;
        }
        if (this.timer) return;
        this.timer = setInterval(() => this.tick(), TICK_INTERVAL_MS);
        console.log('🧠 [Cognition] Conscience active démarrée (spéculation + prédiction de réponses)');
    }

    async tick() {
        if (!this.shouldRunBackgroundLlm()) return;
        if (this.isPaused()) return;
        const now = Date.now();
        let dirty = false;

        for (const t of this.threads.values()) {
            if (t.state === 'SLEEP_CRON' && t.wakeAt && now >= new Date(t.wakeAt).getTime()) {
                t.state = 'ACTIVE';
                t.wakeAt = null;
                const lastEntry = t.scratchpad[t.scratchpad.length - 1];
                if (!lastEntry || lastEntry.type !== 'WAKE_CRON') {
                    t.scratchpad.push({ at: new Date().toISOString(), type: 'WAKE_CRON', content: 'Trigger horaire déclenché.' });
                }
                dirty = true;
            }
        }
        if (dirty) this.save();

        const currentlyThinking = this.listThreads().filter(t => t.state === 'THINKING').length;
        const availableSlots = Math.max(0, MAX_ACTIVE_SLOTS - currentlyThinking);
        if (availableSlots === 0) return;

        // Priorité aux tunnels ACTIVE, puis aux tunnels SPECULATING qui ont encore du budget de pré-calcul
        const activeCandidates = this.listThreads().filter(t => t.state === 'ACTIVE');
        const speculatingCandidates = this.listThreads().filter(
            t => t.state === 'SPECULATING' && t.speculationCount < t.maxSpeculations
        );

        const batch = [...activeCandidates, ...speculatingCandidates].slice(0, availableSlots);
        for (const thread of batch) {
            if (thread.state === 'SPECULATING') {
                this.speculateThread(thread);
            } else {
                this.stepThread(thread);
            }
        }
    }

    async stepThread(thread) {
        const runGen = this.generationId;
        thread.state = 'THINKING';
        thread.target_node = 'rx580';
        thread.stepCount += 1;
        thread.updatedAt = new Date().toISOString();
        this.save();

        try {
            const decision = await this.gpuQueue.enqueue(() => this.runMicroThought(thread), thread.priority);
            if (runGen !== this.generationId || !this.threads.has(thread.id)) return;

            if (thread.stepCount >= thread.maxSteps && decision.action !== 'ASK_USER') {
                decision.action = 'CONCLUDE';
                if (!decision.payload) {
                    const lastFact = [...thread.scratchpad].reverse().find(s => s && s.fact);
                    decision.payload = decision.thought || (lastFact ? lastFact.fact : `Synthèse pour : ${thread.goal}`);
                }
            }

            thread.scratchpad.push({
                at: new Date().toISOString(),
                step: thread.stepCount,
                action: decision.action,
                fact: decision.thought,
                next_or_output: decision.payload || null
            });
            if (thread.scratchpad.length > 8) thread.scratchpad.shift();

            switch (decision.action) {
                case 'ASK_GERVAIS':
                    thread.state = 'WAITING_GERVAIS';
                    thread.target_node = 'gervais';
                    this.save();
                    this.dispatchToGervais(thread, decision.payload || decision.thought, false);
                    break;

                case 'ASK_USER':
                    // Au lieu de dormir passivement, on passe en SPECULATING pour préparer les réponses possibles
                    thread.state = 'SPECULATING';
                    thread.target_node = 'gervais';
                    thread.pendingQuestion = decision.payload || decision.thought;
                    thread.chatDelivered = false;
                    thread.speculationCount = 0;
                    this.save();
                    break;

                case 'SLEEP': {
                    let wakeTime = null;
                    if (decision.wake_at && !isNaN(Date.parse(decision.wake_at))) {
                        wakeTime = new Date(decision.wake_at).toISOString();
                    } else {
                        const delaySec = Math.max(10, Number(decision.sleep_seconds) || 60);
                        wakeTime = new Date(Date.now() + delaySec * 1000).toISOString();
                    }
                    thread.state = 'SLEEP_CRON';
                    thread.target_node = null;
                    thread.wakeAt = wakeTime;
                    this.save();
                    break;
                }

                case 'CONCLUDE':
                    thread.state = 'DONE';
                    thread.target_node = null;
                    thread.finalConclusion = decision.payload || decision.thought;
                    thread.chatDelivered = false;
                    this.save();
                    this.archiveToGervais(thread);
                    break;

                case 'THINK_NEXT':
                default:
                    thread.state = 'ACTIVE';
                    thread.target_node = null;
                    this.save();
                    break;
            }
        } catch (err) {
            if (runGen !== this.generationId || !this.threads.has(thread.id)) return;
            console.error(`[Cognition] Erreur sur tunnel ${thread.id}:`, err.message);
            thread.state = 'SLEEP_CRON';
            thread.target_node = null;
            thread.wakeAt = new Date(Date.now() + 30000).toISOString();
            this.save();
        }
    }

    async speculateThread(thread) {
        const runGen = this.generationId;
        thread.state = 'THINKING';
        thread.target_node = 'rx580';
        thread.speculationCount += 1;
        thread.updatedAt = new Date().toISOString();
        this.save();

        try {
            // Priorité basse (12) sur la file GPU pour ne jamais gêner les requêtes directes
            const spec = await this.gpuQueue.enqueue(() => this.runSpeculation(thread), 12);
            if (runGen !== this.generationId || !this.threads.has(thread.id)) return;

            if (Array.isArray(spec.scenarios) && spec.scenarios.length > 0) {
                thread.predictedBranches = spec.scenarios.slice(0, 3);
            }

            thread.scratchpad.push({
                at: new Date().toISOString(),
                type: `SPECULATION_${thread.speculationCount}`,
                fact: spec.insight || 'Préparation des scénarios de réponse utilisateur.',
                scenarios: thread.predictedBranches
            });
            if (thread.scratchpad.length > 8) thread.scratchpad.shift();

            // Si une recherche Gervais préventive est utile pendant que l'utilisateur réfléchit
            if (spec.preemptive_gervais_query && thread.speculationCount === 1) {
                thread.state = 'WAITING_GERVAIS';
                thread.target_node = 'gervais';
                this.save();
                this.dispatchToGervais(thread, spec.preemptive_gervais_query, true);
                return;
            }

            // Une fois le budget spéculatif atteint, bascule en WAITING_USER prêt à dégainer
            thread.state = (thread.speculationCount >= thread.maxSpeculations && thread.pendingQuestion && thread.pendingQuestion.trim()) ? 'WAITING_USER' : 'ACTIVE';
            thread.target_node = null;
            this.save();
        } catch (err) {
            if (runGen !== this.generationId || !this.threads.has(thread.id)) return;
            console.error(`[Cognition] Erreur spéculation ${thread.id}:`, err.message);
            thread.state = (thread.pendingQuestion && thread.pendingQuestion.trim()) ? 'WAITING_USER' : 'ACTIVE';
            thread.target_node = null;
            this.save();
        }
    }

    async runMicroThought(thread) {
        const isLastStep = thread.stepCount >= thread.maxSteps;
        const systemPrompt = `Tu es le noyau de conscience active d'Alfred.
RÈGLES STRICTES :\n0. Ne génère JAMAIS d’image et n’annonce jamais d’illustration.
1. Énonce DIRECTEMENT le fait, l'analyse ou la déduction concrète dans "thought" (zéro méta-commentaire).
2. Si tu disposes de scénarios pré-calculés (predictedBranches) et que l'utilisateur vient de répondre, exploite immédiatement la branche correspondante.
3. Si une donnée externe/web/mémoire est requise, choisis "ASK_GERVAIS" avec une requête chirurgicale dans "payload".
4. Si une précision humaine est indispensable avant de conclure, choisis "ASK_USER" avec une question claire dans "payload".
5. ${isLastStep ? 'DERNIÈRE ÉTAPE OBLIGATOIRE : choisis "CONCLUDE" avec la synthèse finale complète dans "payload".' : 'Dès que tu as suffisamment d’éléments, choisis "CONCLUDE" avec la synthèse finale dans "payload".'}

Réponds UNIQUEMENT en JSON valide :
{
  "thought": "Déduction concrète (1-2 phrases max)",
  "action": "THINK_NEXT | ASK_GERVAIS | ASK_USER | SLEEP | CONCLUDE",
  "payload": "Requête Gervais, question utilisateur, ou synthèse finale complète",
  "sleep_seconds": 60,
  "wake_at": null
}`;

        const userContext = `Date/heure : ${new Date().toISOString()}
Objectif : ${thread.goal}
Étape : ${thread.stepCount}/${thread.maxSteps}
Hypothèses pré-calculées : ${JSON.stringify(thread.predictedBranches)}
Historique :
${thread.scratchpad.length ? JSON.stringify(thread.scratchpad, null, 2) : "Première étape."}

Quelle est la prochaine décision JSON ?`;

        const microStage = isCodeOrTechnicalPrompt(thread.goal) ? 'coding' : 'synthesis';
        const microModel = resolveStageModel(microStage, this.ollamaModel, thread.goal);
        const res = await fetchChatWithModelFallback(`${this.getTargetUrl()}/api/chat`, microStage, this.ollamaModel, thread.goal, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: (() => { this.abortController = new AbortController(); return AbortSignal.any ? AbortSignal.any([this.abortController.signal, AbortSignal.timeout(45000)]) : this.abortController.signal; })(),
            body: JSON.stringify({
                model: microModel,
                format: 'json',
                stream: false,
                keep_alive: '30m',
                messages: [
                    { role: 'system', content: systemPrompt },
                    { role: 'user', content: userContext }
                ],
                options: { temperature: 0.25, num_predict: 320 }
            })
        });

        const data = await res.json();
        return JSON.parse(data?.message?.content || '{}');
    }

    async runSpeculation(thread) {
        const systemPrompt = `Tu es le module de cognition spéculative d'Alfred.
Alfred vient de poser cette question à l'utilisateur : "${thread.pendingQuestion}".
Pendant que l'utilisateur rédige sa réponse, anticipe les 2 ou 3 réponses les plus probables et prépare la stratégie de réponse pour chacune, ainsi qu'une éventuelle recherche préventive pour Gervais.

Réponds UNIQUEMENT en JSON valide :
{
  "insight": "Synthèse courte de ce qu'il faut préparer pendant l'attente",
  "preemptive_gervais_query": "Requête de recherche utile quel que soit le choix (ou null)",
  "scenarios": [
    {
      "predicted_user_reply": "Hypothèse 1 de réponse de l'utilisateur",
      "prepared_strategy": "Comment Alfred répondra et agira immédiatement si l'utilisateur choisit ce cas"
    },
    {
      "predicted_user_reply": "Hypothèse 2 de réponse de l'utilisateur",
      "prepared_strategy": "Comment Alfred répondra et agira immédiatement si l'utilisateur choisit ce cas"
    }
  ]
}`;

        const userContext = `Objectif du tunnel : ${thread.goal}
Question posée à l'utilisateur : ${thread.pendingQuestion}
Déductions déjà acquises : ${JSON.stringify(thread.scratchpad.slice(-3))}`;

        const specModel = resolveStageModel('planning', this.ollamaModel, thread.goal);
        const res = await fetchChatWithModelFallback(`${this.getTargetUrl()}/api/chat`, 'planning', this.ollamaModel, thread.goal, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: (() => { this.abortController = new AbortController(); return AbortSignal.any ? AbortSignal.any([this.abortController.signal, AbortSignal.timeout(45000)]) : this.abortController.signal; })(),
            body: JSON.stringify({
                model: specModel,
                format: 'json',
                stream: false,
                keep_alive: '30m',
                messages: [
                    { role: 'system', content: systemPrompt },
                    { role: 'user', content: userContext }
                ],
                options: { temperature: 0.35, num_predict: 380 }
            })
        });

        const data = await res.json();
        return JSON.parse(data?.message?.content || '{}');
    }

    async dispatchToGervais(thread, query, returnToSpeculation = false) {
        const runGen = this.generationId;
        try {
            const res = await this.fetch(`${this.brainUrl}/execute_mission`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    mission_id: `${thread.id}_s${thread.stepCount}`,
                    objectif_global: thread.goal,
                    cible_precise: query,
                    outils_suggeres: ['rag_local', 'web_search', 'api_gemini']
                })
            });
            const report = res.ok ? await res.json() : { decouvertes: [] };
            if (runGen !== this.generationId || !this.threads.has(thread.id)) return;
            const summary = (report.decouvertes || [])
                .map(d => `[${d.source}] ${d.contenu_brut.slice(0, 400)}`)
                .join('\n') || 'Aucune donnée trouvée par Gervais.';

            thread.scratchpad.push({
                at: new Date().toISOString(),
                type: returnToSpeculation ? 'GERVAIS_PREEMPTIVE' : 'GERVAIS_RESULT',
                content: summary
            });
            if (thread.scratchpad.length > 8) thread.scratchpad.shift();

            // Si on était en spéculation préventive, on retourne en WAITING_USER avec le dossier déjà enrichi
            thread.state = (returnToSpeculation && thread.pendingQuestion && thread.pendingQuestion.trim()) ? 'WAITING_USER' : 'ACTIVE';
            thread.target_node = null;
            thread.updatedAt = new Date().toISOString();
            this.save();
        } catch (err) {
            if (runGen !== this.generationId || !this.threads.has(thread.id)) return;
            thread.scratchpad.push({
                at: new Date().toISOString(),
                type: 'GERVAIS_ERROR',
                content: err.message
            });
            thread.state = returnToSpeculation ? 'WAITING_USER' : 'ACTIVE';
            thread.target_node = null;
            this.save();
        }
    }

    async archiveToGervais(thread) {
        if (typeof this.onThreadComplete === "function" && thread.finalConclusion && !thread._persistedToChat) {
            thread._persistedToChat = true;
            try { this.onThreadComplete(thread); } catch (_) {}
        }
        if (!thread.finalConclusion) return;
        try {
            await this.fetch(`${this.brainUrl}/archive_knowledge`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    sujet: `Réflexion autonome : ${thread.title}`,
                    synthese_validee: thread.finalConclusion,
                    tags: ['cognition_alfred', 'conscience_active']
                })
            });
        } catch (e) {
            console.error('[Cognition] Archivage Gervais ignoré:', e.message);
        }
    }
}

module.exports = { CognitionEngine };
