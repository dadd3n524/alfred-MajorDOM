"use strict";

const PIPELINE_MATRIX = Object.freeze({
    planning: {
        step: "planning",
        label: "Alfred planifie la stratégie de recherche...",
        targetNode: "gervais",
        dockColor: "mauve",
        modelEnv: "MODEL_PLANNER",
        preferredModel: "qwen3.5:4b",
        fallbackModels: ["qwen2.5:7b", "smollm2:1.7b"],
        temperature: 0.1
    },
    routing: {
        step: "routing",
        label: "Routage d'intention et sélection des requêtes...",
        targetNode: "gervais",
        dockColor: "mauve",
        modelEnv: "MODEL_ROUTER",
        preferredModel: "smollm2:1.7b",
        fallbackModels: ["qwen3.5:4b", "qwen2.5:7b"],
        temperature: 0.0
    },
    retrieval: {
        step: "retrieval",
        label: "Recherche locale (RAG) et veille...",
        targetNode: "gervais",
        dockColor: "mauve",
        modelEnv: "MODEL_RETRIEVAL",
        preferredModel: "qwen3.5:4b",
        fallbackModels: ["qwen2.5:7b", "smollm2:1.7b"],
        temperature: 0.1
    },
    evaluation: {
        step: "evaluation",
        label: "Évaluation et audit de contexte...",
        targetNode: "gervais",
        dockColor: "mauve",
        modelEnv: "MODEL_EVALUATOR",
        preferredModel: "qwen3.5:4b",
        fallbackModels: ["qwen2.5:7b", "smollm2:1.7b"],
        temperature: 0.1
    },
    coding: {
        step: "coding",
        label: "Génération / analyse technique (RX 580)...",
        targetNode: "rx580",
        dockColor: "orange",
        modelEnv: "MODEL_CODER",
        preferredModel: "qwen2.5-coder:7b-instruct-q4_K_M",
        fallbackModels: ["qwen2.5-coder:7b", "qwen2.5:7b", "qwen3.5:4b"],
        temperature: 0.2
    },
    synthesis: {
        step: "synthesis",
        label: "Rédaction finale de la réponse (RX 580)...",
        targetNode: "rx580",
        dockColor: "orange",
        modelEnv: "MODEL_SYNTHESIS",
        preferredModel: "qwen2.5:7b",
        fallbackModels: ["qwen3.5:4b", "smollm2:1.7b"],
        temperature: 0.4
    }
});

function isCodeOrTechnicalPrompt(prompt = "") {
    return /\b(code|script|sql|bash|shell|python|node|javascript|typescript|regex|json|yaml|csv|diff|patch|bug|erreur|stacktrace|fonction|classe|api|route|docker|nginx|caddy|git)\b/i.test(
        String(prompt || "")
    );
}

function resolvePipelineStage(stageKeyOrLabel = "", prompt = "") {
    const raw = String(stageKeyOrLabel || "").toLowerCase().trim();
    if (PIPELINE_MATRIX[raw]) {
        const base = PIPELINE_MATRIX[raw];
        if (raw === "synthesis" && isCodeOrTechnicalPrompt(prompt)) {
            return { ...PIPELINE_MATRIX.coding, step: "synthesis" };
        }
        return base;
    }
    if (/planifi|stratégie/i.test(raw)) return PIPELINE_MATRIX.planning;
    if (/rout|intention|mots.?clés/i.test(raw)) return PIPELINE_MATRIX.routing;
    if (/rag|local|doc|mémoire|web|recherche|veille/i.test(raw)) return PIPELINE_MATRIX.retrieval;
    if (/évalu|audit|vérif|qualité/i.test(raw)) return PIPELINE_MATRIX.evaluation;
    if (/coder|code|script|patch|sql|technique/i.test(raw)) return PIPELINE_MATRIX.coding;
    if (/rédact|réponse|synthèse|rx\s*580|pc gamer|token/i.test(raw)) {
        return isCodeOrTechnicalPrompt(prompt) ? PIPELINE_MATRIX.coding : PIPELINE_MATRIX.synthesis;
    }
    return PIPELINE_MATRIX.planning;
}

function resolveStageModel(stageKeyOrLabel, defaultModel = "qwen2.5:7b", prompt = "") {
    const stage = resolvePipelineStage(stageKeyOrLabel, prompt);
    const envVal = process.env[stage.modelEnv];
    if (envVal && String(envVal).trim()) {
        return String(envVal).trim();
    }
    if (String(process.env.PREFER_MATRIX_MODELS || "").trim() === "1") {
        return stage.preferredModel;
    }
    if (defaultModel && String(defaultModel).trim()) {
        return String(defaultModel).trim();
    }
    return stage.preferredModel;
}

function resolveFallbackModels(stageKeyOrLabel, defaultModel = "qwen2.5:7b", prompt = "") {
    const stage = resolvePipelineStage(stageKeyOrLabel, prompt);
    const primary = resolveStageModel(stageKeyOrLabel, defaultModel, prompt);
    const list = [primary, defaultModel, stage.preferredModel, ...(stage.fallbackModels || [])]
        .map((m) => String(m || "").trim())
        .filter(Boolean);
    return Array.from(new Set(list));
}

function attachTargetNodeToStatus(statusObj = {}, fallbackStage = "planning", prompt = "") {
    const stage = resolvePipelineStage(statusObj.target_node || statusObj.step || fallbackStage, prompt);
    return {
        ...statusObj,
        target_node: statusObj.target_node || stage.targetNode,
        pipeline_step: statusObj.pipeline_step || stage.step
    };
}

async function fetchChatWithModelFallback(url, stageKey = "planning", defaultModel = "qwen2.5:7b", prompt = "", init = {}, fetchImpl = globalThis.fetch) {
    let parsedBody = null;
    if (init && typeof init.body === "string") {
        try {
            parsedBody = JSON.parse(init.body);
        } catch (_) {
            parsedBody = null;
        }
    }
    if (!parsedBody || typeof parsedBody !== "object") {
        return fetchImpl(url, init);
    }

    const baseCandidates = resolveFallbackModels(stageKey, defaultModel, prompt);
    const requestedModel = parsedBody.model ? String(parsedBody.model).trim() : "";
    const candidates = Array.from(new Set([requestedModel, ...baseCandidates].filter(Boolean)));
    let lastResponse = null;
    let lastError = null;

    for (let i = 0; i < candidates.length; i++) {
        const candidateModel = candidates[i];
        const nextInit = {
            ...init,
            body: JSON.stringify({ ...parsedBody, model: candidateModel })
        };
        try {
            const res = await fetchImpl(url, nextInit);
            if (res.ok) {
                return res;
            }
            lastResponse = res;
            if (res.status === 401 || res.status === 403) {
                return res;
            }
            if (i < candidates.length - 1) {
                console.warn(`[Pipeline Router] Repli modèle (${stageKey}): '${candidateModel}' -> HTTP ${res.status}, essai '${candidates[i + 1]}'`);
            }
        } catch (err) {
            if (err && (err.name === "AbortError" || err.name === "TimeoutError")) {
                throw err;
            }
            lastError = err;
            const causeCode = err && (err.code || (err.cause && err.cause.code));
            if (causeCode === "ECONNREFUSED" || causeCode === "ENOTFOUND" || causeCode === "EHOSTUNREACH") {
                throw err;
            }
            if (i < candidates.length - 1) {
                console.warn(`[Pipeline Router] Erreur sur '${candidateModel}' (${stageKey}): ${err.message}, essai '${candidates[i + 1]}'`);
            }
        }
    }

    if (lastResponse) return lastResponse;
    throw lastError || new Error(`Échec d'appel LLM pour l'étape ${stageKey}`);
}

function getPipelineMatrixSnapshot(defaultModel = "qwen2.5:7b") {
    const stages = {};
    for (const [key, cfg] of Object.entries(PIPELINE_MATRIX)) {
        stages[key] = {
            ...cfg,
            activeModel: resolveStageModel(key, defaultModel),
            fallbackChain: resolveFallbackModels(key, defaultModel),
            envOverride: process.env[cfg.modelEnv] || null
        };
    }
    return {
        defaultModel,
        preferMatrixModels: String(process.env.PREFER_MATRIX_MODELS || "").trim() === "1",
        stages
    };
}

module.exports = {
    PIPELINE_MATRIX,
    isCodeOrTechnicalPrompt,
    resolvePipelineStage,
    resolveStageModel,
    resolveFallbackModels,
    attachTargetNodeToStatus,
    fetchChatWithModelFallback,
    getPipelineMatrixSnapshot
};
