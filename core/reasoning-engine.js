"use strict";

const DEFAULT_OLLAMA_URL = (
  process.env.REASONING_OLLAMA_URL ||
  process.env.OLLAMA_URL ||
  process.env.GERVAIS_OLLAMA_URL ||
  "http://127.0.0.1:11434"
).replace(/\/+$/, "");

const DEFAULT_MODEL = process.env.REASONING_MODEL || "qwen2.5:7b";

const MODES = [
  "FACTUEL",
  "ANALYTIQUE",
  "PROCEDURAL",
  "EXPLORATOIRE",
  "CODE_EXECUTION",
  "CONVERSATIONNEL"
];

const ACTIONS = ["CONVERSATION", "LOCAL", "WEB", "CODE", "CLARIFIER"];
const RISKS = ["FAIBLE", "MOYEN", "ELEVE"];

const ALLOWED_MODES = new Set(MODES);
const ALLOWED_ACTIONS = new Set(ACTIONS);
const ALLOWED_RISKS = new Set(RISKS);
const SUIVI_OPS = ["NONE", "CREATE", "UPDATE", "CONFIRM", "DISMISS"];
const RAPPEL_STATES = ["NON", "A_PROPOSER", "CONFIRME"];
const ALLOWED_SUIVI_OPS = new Set(SUIVI_OPS);
const ALLOWED_RAPPEL = new Set(RAPPEL_STATES);

const STR_ARRAY = { type: "array", items: { type: "string" } };

const UNIFIED_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "intention",
    "variables",
    "epistemologie",
    "strategie",
    "criteres_succes",
    "memoire",
    "suivi",
    "deliberation"
  ],
  properties: {
    intention: {
      type: "object",
      additionalProperties: false,
      required: ["surface", "profonde", "mode_raisonnement"],
      properties: {
        surface: { type: "string" },
        profonde: { type: "string" },
        mode_raisonnement: { type: "string", enum: MODES }
      }
    },
    variables: {
      type: "object",
      additionalProperties: false,
      required: ["invariantes", "contraintes", "implicites", "manquantes"],
      properties: {
        invariantes: STR_ARRAY,
        contraintes: STR_ARRAY,
        implicites: STR_ARRAY,
        manquantes: STR_ARRAY
      }
    },
    epistemologie: {
      type: "object",
      additionalProperties: false,
      required: ["a_verifier", "hors_acces", "niveau_risque_hallucination"],
      properties: {
        a_verifier: STR_ARRAY,
        hors_acces: { type: "string" },
        niveau_risque_hallucination: { type: "string", enum: RISKS }
      }
    },
    strategie: {
      type: "object",
      additionalProperties: false,
      required: ["action", "hypotheses_recherche"],
      properties: {
        action: { type: "string", enum: ACTIONS },
        hypotheses_recherche: STR_ARRAY
      }
    },
    criteres_succes: STR_ARRAY,
    memoire: {
      type: "object",
      additionalProperties: false,
      required: ["faits_a_retenir"],
      properties: {
        faits_a_retenir: STR_ARRAY
      }
    },
    suivi: {
      type: "object",
      additionalProperties: false,
      required: ["operation", "thread_id", "tache", "horizon_temporel", "rappel"],
      properties: {
        operation: { type: "string", enum: SUIVI_OPS },
        thread_id: { type: "string" },
        tache: { type: "string" },
        horizon_temporel: { type: "string" },
        rappel: { type: "string", enum: RAPPEL_STATES }
      }
    },
    deliberation: {
      type: "object",
      additionalProperties: false,
      required: ["these_centrale", "etapes_logiques", "limites_honnetes", "angle_evite"],
      properties: {
        these_centrale: { type: "string" },
        etapes_logiques: STR_ARRAY,
        limites_honnetes: STR_ARRAY,
        angle_evite: { type: "string" }
      }
    }
  }
};

const DELIBERATION_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["these_centrale", "etapes_logiques", "limites_honnetes", "angle_evite"],
  properties: {
    these_centrale: { type: "string" },
    etapes_logiques: STR_ARRAY,
    limites_honnetes: STR_ARRAY,
    angle_evite: { type: "string" }
  }
};

function cleanArr(val, max = 6) {
  if (!Array.isArray(val)) return [];
  const seen = new Set();
  const out = [];
  for (const item of val) {
    const s = String(item || "").trim();
    if (!s) continue;
    const key = s.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(s);
    if (out.length >= max) break;
  }
  return out;
}

function extractJson(rawText = "") {
  const text = String(rawText || "")
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .trim();
  if (!text) return null;

  try {
    return JSON.parse(text);
  } catch (_) {}

  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) {
    try {
      return JSON.parse(fenced[1].trim());
    } catch (_) {}
  }

  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start !== -1 && end > start) {
    try {
      return JSON.parse(text.slice(start, end + 1));
    } catch (_) {}
  }
  return null;
}

async function callOllamaChat({
  baseUrl = DEFAULT_OLLAMA_URL,
  model = DEFAULT_MODEL,
  systemPrompt,
  userPrompt,
  schema = null,
  temperature = 0.1,
  numPredict = 650,
  numCtx = 4096,
  keepAlive = "30m",
  timeoutMs = 90000
}) {
  const endpoint = `${baseUrl.replace(/\/+$/, "")}/api/chat`;
  const payload = {
    model,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt }
    ],
    stream: false,
    keep_alive: keepAlive,
    options: {
      temperature,
      num_predict: numPredict,
      num_ctx: numCtx
    }
  };
  if (schema) {
    payload.format = schema;
  }

  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs)
  });

  if (!res.ok) {
    const errTxt = await res.text().catch(() => "");
    throw new Error(`HTTP ${res.status} sur ${endpoint} : ${errTxt.slice(0, 200)}`);
  }

  const data = await res.json();
  const nsToMs = (ns) => (ns ? Math.round(ns / 1e6) : null);
  const tps = (count, ns) =>
    count && ns > 0 ? Number((count / (ns / 1e9)).toFixed(1)) : null;

  return {
    content: data?.message?.content || "",
    timing: {
      loadMs: nsToMs(data?.load_duration),
      promptMs: nsToMs(data?.prompt_eval_duration),
      promptTokens: data?.prompt_eval_count ?? null,
      promptTps: tps(data?.prompt_eval_count, data?.prompt_eval_duration),
      genMs: nsToMs(data?.eval_duration),
      completionTokens: data?.eval_count ?? null,
      genTps: tps(data?.eval_count, data?.eval_duration)
    }
  };
}

function normalizeUnified(raw, userPrompt) {
  const obj = raw && typeof raw === "object" ? raw : {};
  const guardrails = [];

  const rawMode = String(obj?.intention?.mode_raisonnement || "").toUpperCase().trim();
  const mode = ALLOWED_MODES.has(rawMode) ? rawMode : "ANALYTIQUE";
  if (!ALLOWED_MODES.has(rawMode)) {
    guardrails.push(`mode_raisonnement invalide (${rawMode || "vide"}) -> ANALYTIQUE`);
  }

  let action = String(obj?.strategie?.action || "").toUpperCase().trim();
  if (!ALLOWED_ACTIONS.has(action)) {
    guardrails.push(`action invalide (${action || "vide"}) -> CONVERSATION`);
    action = "CONVERSATION";
  }

  const rawRisk = String(obj?.epistemologie?.niveau_risque_hallucination || "").toUpperCase().trim();
  const risk = ALLOWED_RISKS.has(rawRisk) ? rawRisk : "MOYEN";
  if (!ALLOWED_RISKS.has(rawRisk)) {
    guardrails.push(`niveau_risque_hallucination invalide (${rawRisk || "vide"}) -> MOYEN`);
  }

  const aVerifier = cleanArr(obj?.epistemologie?.a_verifier, 4);
  const horsAcces = String(obj?.epistemologie?.hors_acces || "aucune").trim();
  let hypotheses = cleanArr(obj?.strategie?.hypotheses_recherche, 2);

  if (action === "CONVERSATION" && aVerifier.length > 0 && risk === "ELEVE") {
    guardrails.push("action=CONVERSATION incohérent avec a_verifier + risque ELEVE -> WEB");
    action = "WEB";
  }

  if (action === "WEB" && aVerifier.length === 0 && mode !== "FACTUEL") {
    const fallbackAction = mode === "CODE_EXECUTION" ? "CODE" : "CONVERSATION";
    guardrails.push(`action=WEB sans a_verifier (mode=${mode}) -> ${fallbackAction}`);
    action = fallbackAction;
  }

  if (action !== "WEB" && hypotheses.length > 0) {
    guardrails.push(`hypotheses_recherche vidé car action=${action} (pas WEB)`);
    hypotheses = [];
  }

  const manquantes = cleanArr(obj?.variables?.manquantes, 4);
  if (action === "CLARIFIER" && manquantes.length === 0) {
    guardrails.push("action=CLARIFIER mais variables.manquantes vide");
  }

  const invariantes = cleanArr(obj?.variables?.invariantes, 6);
  const invSet = new Set(invariantes.map((x) => x.toLowerCase()));
  const rawFaits = cleanArr(obj?.memoire?.faits_a_retenir, 4);
  const faitsARetenir = rawFaits.filter((f) => {
    const words = f.split(/\s+/).filter(Boolean).length;
    return words >= 4 && !invSet.has(f.toLowerCase());
  });
  if (faitsARetenir.length !== rawFaits.length) {
    guardrails.push(`memoire.faits_a_retenir nettoyé (${rawFaits.length - faitsARetenir.length} mot-clé/doublon ignoré)`);
  }

  const rawSuiviOp = String(obj?.suivi?.operation || "NONE").toUpperCase().trim();
  let suiviOp = ALLOWED_SUIVI_OPS.has(rawSuiviOp) ? rawSuiviOp : "NONE";
  let suiviThreadId = String(obj?.suivi?.thread_id || "").trim() || null;
  let suiviTache = String(obj?.suivi?.tache || "").trim().slice(0, 160);
  let suiviHorizon = String(obj?.suivi?.horizon_temporel || "").trim().slice(0, 80);
  const rawRappel = String(obj?.suivi?.rappel || "NON").toUpperCase().trim();
  let suiviRappel = ALLOWED_RAPPEL.has(rawRappel) ? rawRappel : "NON";
  if (suiviOp === "NONE") {
    suiviThreadId = null;
    suiviTache = "";
    suiviHorizon = "";
    suiviRappel = "NON";
  } else if (suiviOp === "CREATE" && suiviThreadId) {
    suiviOp = suiviRappel === "CONFIRME" ? "CONFIRM" : "UPDATE";
    guardrails.push(`suivi.operation=CREATE avec thread_id -> ${suiviOp}`);
  } else if (suiviOp === "CREATE" && !suiviTache) {
    suiviOp = "NONE";
    suiviRappel = "NON";
    guardrails.push("suivi.operation=CREATE sans tâche -> NONE");
  } else if (suiviOp === "UPDATE" && suiviRappel === "CONFIRME") {
    suiviOp = "CONFIRM";
    guardrails.push("suivi.operation=UPDATE avec rappel=CONFIRME -> CONFIRM");
  }

  const _normPlain = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  let filteredFaits = faitsARetenir.filter((f) => {
    const nf = _normPlain(f);
    return !/(credibilite\s*=|source\s*=|confirme\s*=|conflits\s*=|\[conteste\]|memoire epistemique)/.test(nf);
  });
  if (filteredFaits.length !== faitsARetenir.length) {
    guardrails.push(`memoire.faits_a_retenir nettoyé (${faitsARetenir.length - filteredFaits.length} métadonnée mémoire filtrée)`);
  }
  const _afterMetaLen = filteredFaits.length;
  if (suiviOp !== "NONE" && filteredFaits.length > 0) {
    const normPlain = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    const sigTokens = (s) => [...new Set(normPlain(s).replace(/[^a-z0-9-]+/g, " ").split(/\s+/).filter((t) => t.length >= 4))];
    const tacheToks = new Set(sigTokens(suiviTache));
    const normHz = normPlain(suiviHorizon).trim();
    filteredFaits = filteredFaits.filter((f) => {
      const nf = normPlain(f);
      if (normHz.length >= 4 && nf.includes(normHz)) return false;
      if (/\b\d{1,2}\s*h(?:\s*\d{2})?\b|\b\d{1,2}:\d{2}\b/.test(nf)) return false;
      if (/\b(prevu|prevue|passage|ce soir|demain|apres-demain|cette semaine|avant\s+(?:lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche))\b/.test(nf)) return false;
      const fToks = sigTokens(f);
      if (fToks.length >= 2 && tacheToks.size >= 2) {
        const overlap = fToks.filter((t) => tacheToks.has(t)).length / fToks.length;
        if (overlap >= 0.65) return false;
      }
      return true;
    });
    if (filteredFaits.length !== _afterMetaLen) {
      guardrails.push(`memoire.faits_a_retenir nettoyé (${faitsARetenir.length - filteredFaits.length} tâche temporaire filtrée)`);
    }
  }

  const perception = {
    intention: {
      surface: String(obj?.intention?.surface || userPrompt).trim(),
      profonde: String(obj?.intention?.profonde || userPrompt).trim(),
      mode_raisonnement: mode
    },
    variables: {
      invariantes,
      contraintes: cleanArr(obj?.variables?.contraintes, 5),
      implicites: cleanArr(obj?.variables?.implicites, 4),
      manquantes
    },
    epistemologie: {
      a_verifier: aVerifier,
      hors_acces: horsAcces,
      niveau_risque_hallucination: risk
    },
    criteres_succes: cleanArr(obj?.criteres_succes, 3),
    strategie: {
      action,
      hypotheses_recherche: hypotheses
    },
    memoire: {
      faits_a_retenir: filteredFaits
    },
    suivi: {
      operation: suiviOp,
      thread_id: suiviThreadId,
      tache: suiviTache,
      horizon_temporel: suiviHorizon,
      rappel: suiviRappel
    }
  };

  const delib = obj?.deliberation && typeof obj.deliberation === "object" ? obj.deliberation : {};
  const blueprint = {
    these_centrale: String(delib.these_centrale || "").trim(),
    etapes_logiques: cleanArr(delib.etapes_logiques, 5),
    limites_honnetes: cleanArr(delib.limites_honnetes, 3),
    angle_evite: String(delib.angle_evite || "").trim()
  };

  return {
    perception,
    blueprint,
    needsRetrieval: action === "WEB" || action === "LOCAL",
    guardrailsTriggered: guardrails
  };
}

async function perceiveAndPlan({
  userPrompt,
  conversationContext = "",
  localCatalog = "",
  currentDate = new Date().toISOString().slice(0, 10),
  baseUrl = DEFAULT_OLLAMA_URL,
  model = DEFAULT_MODEL
}) {
  const systemPrompt = `Tu es le moteur de Perception & Délibération d'Alfred.
Réponds EXCLUSIVEMENT en français, de façon concise (éléments courts, max 3 à 5 items par liste). Ne réponds pas à la requête : déconstruis-la selon le schéma JSON.

CATALOGUE LOCAL DISPONIBLE : [${localCatalog || "aucun"}]

RÈGLES :
1. mode_raisonnement :
   - PROCEDURAL : "par quoi commencer", "comment faire", étapes de mise en place.
   - FACTUEL : vérifier un fait, prix, date, disponibilité ou horaire exact.
   - ANALYTIQUE : comparer des options, diagnostiquer, peser des compromis.
   - EXPLORATOIRE : recommander ou concevoir selon des goûts/contraintes ouverts.
   - CODE_EXECUTION : écrire, déboguer, refactorer ou déployer du code.
   - CONVERSATIONNEL : échange social ou reformulation simple.
2. variables :
   - invariantes : noms propres, titres, technologies, lieux ou faits explicites interdits à altérer.
   - contraintes : UNIQUEMENT les limites explicitement formulées par l'utilisateur (budget, matériel, version, format, langue). Laisse [] si aucune.
   - manquantes : UNIQUEMENT les informations BLOQUANTES indispensables pour identifier quel lieu, établissement, produit ou version chercher (n'y mets JAMAIS un détail personnel secondaire comme le titre d'un objet à rapporter, l'heure exacte de passage souhaitée, un motif privé, ni une date précise si un horizon comme "cette semaine" est déjà indiqué).
3. epistemologie :
   - Si une donnée dépend d'un inventaire temps réel, catalogue privé ou système externe inaccessible, mets-le dans hors_acces et niveau_risque_hallucination = "ELEVE".
4. strategie.action :
   - CLARIFIER (avec hypotheses_recherche = []) si la requête mentionne un lieu, établissement, service, version ou choix ambigu sans le nommer alors qu'il est indispensable pour agir ou chercher des infos pratiques (et qu'il n'est PAS déjà résolu dans [HISTORIQUE] ou [MÉMOIRE]). Liste ces éléments dans variables.manquantes. Ne lance jamais de recherche WEB sur un terme générique seul.
   - Si [HISTORIQUE] ou la mémoire épistémique contient déjà les informations confirmées du lieu évoqué, réutilise-les directement (CONVERSATION) sans deviner ni obliger l'utilisateur à répéter.
   - Dès qu'un lieu/organisme/service et sa ville (ou son nom propre) sont précisés pour une démarche concrète (y aller, déposer, retourner, appeler, réserver) et que ses infos pratiques ne sont PAS en [MÉMOIRE] ou [HISTORIQUE] : choisis WEB (et JAMAIS CLARIFIER sur des détails secondaires comme le titre d'un objet ou l'heure de passage), renseigne dans epistemologie.a_verifier les infos pratiques à vérifier (uniquement les infos indispensables à la démarche — par ex. adresse et horaires d'ouverture pour un déplacement — sans ajouter d'infos optionnelles non demandées comme téléphone, courriel ou tarifs) et génère 1 à 2 requêtes courtes dans hypotheses_recherche avec les entités de variables.invariantes.
   - WEB uniquement si a_verifier contient une info externe publique/actuelle avec entités précises, en 1 à 2 requêtes courtes (3 à 6 mots) incluant les noms propres clés de variables.invariantes.
   - LOCAL uniquement si le sujet figure dans le CATALOGUE LOCAL ci-dessus.
   - Sinon CONVERSATION ou CODE, avec hypotheses_recherche = [].
5. memoire.faits_a_retenir : UNIQUEMENT des faits, préférences ou contraintes durables exprimés par l'utilisateur (phrases complètes de 4 mots ou plus, jamais de mots-clés isolés). Laisse [] pour toute recherche ou tâche ponctuelle.
5b. suivi (tâches, démarches et rappels utilisateur) :
   - operation="CREATE" si l'utilisateur mentionne une tâche personnelle à effectuer (ex. retourner un objet, faire une démarche, appeler un lieu, rendez-vous), avec tache courte, horizon_temporel brut LE PLUS PRÉCIS s'il est cité (ex. "au plus tard jeudi", "avant mardi", "mercredi matin" plutôt que "cette semaine" si les deux apparaissent), thread_id="", et rappel="A_PROPOSER" (ou "CONFIRME" s'il demande explicitement un rappel).
   - operation="UPDATE" s'il existe DÉJÀ un fil sur la même tâche dans [FILS D'INTÉRÊT ACTIFS] et que l'utilisateur apporte une précision sans confirmer de rappel (mets son id exact dans thread_id — ne crée JAMAIS un doublon CREATE pour une tâche déjà ouverte).
   - operation="CONFIRM" uniquement si l'utilisateur demande explicitement ou accepte un rappel ("oui", "rappelle-moi", "programme un rappel", etc.) — une simple urgence ("je ne veux pas de retard") reste "A_PROPOSER". Mets l'id du fil dans thread_id s'il existe, rappel="CONFIRME", horizon_temporel LE PLUS PRÉCIS cité (ex. "au plus tard jeudi", "avant mercredi", "demain matin" — ne laisse pas "cette semaine" si un jour précis est donné).
   - operation="DISMISS" s'il annule ou dit que c'est déjà fait.
   - Sinon operation="NONE", thread_id="", tache="", horizon_temporel="", rappel="NON".
6. deliberation :
   - etapes_logiques doit respecter strictement toutes les contraintes.
   - angle_evite = l'erreur ou affirmation interdite propre à cette requête (ex: "Affirmer un fait précis sans preuve vérifiée").`;

  let userContent = `[DATE : ${currentDate}]\n`;
  if (conversationContext && conversationContext.trim()) {
    userContent += `[HISTORIQUE]\n${conversationContext.trim()}\n\n`;
  }
  userContent += `[REQUÊTE]\n${userPrompt}`;

  const t0 = Date.now();
  const res = await callOllamaChat({
    baseUrl,
    model,
    systemPrompt,
    userPrompt: userContent,
    schema: UNIFIED_SCHEMA,
    temperature: 0.1,
    numPredict: 800
  });
  const durationMs = Date.now() - t0;

  const parsed = extractJson(res.content);
  const normalized = normalizeUnified(parsed, userPrompt);

  if (normalized.perception?.strategie?.action === "WEB") {
    const inv = normalized.perception.variables?.invariantes || [];
    const genericWords = /^(bibliotheque|site|local|locale|adresse|horaire|horaires|numero|telephone|officiel|officielle|livre|information|informations|annuaire)$/;
    const stripAcc = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    const invTokens = inv
      .flatMap((x) => stripAcc(x).toLowerCase().replace(/[^a-z0-9-]+/g, " ").split(/[\s-]+/))
      .filter((t) => t.length >= 4 && !genericWords.test(t));
    const hyps = normalized.perception.strategie.hypotheses_recherche || [];
    const hasAnchor = (q) => {
      if (invTokens.length === 0) return true;
      const nq = stripAcc(q).toLowerCase();
      return invTokens.some((tok) => nq.includes(tok));
    };
    if (inv.length > 0 && (hyps.length === 0 || hyps.every((q) => !hasAnchor(q)))) {
      const focus = (normalized.perception.epistemologie?.a_verifier || []).slice(0, 2).join(" ");
      const anchored = `${inv.slice(0, 3).join(" ")} ${focus}`.replace(/\s+/g, " ").trim().split(" ").slice(0, 7).join(" ");
      normalized.perception.strategie.hypotheses_recherche = [anchored, ...hyps.filter(hasAnchor)].slice(0, 2);
      normalized.guardrailsTriggered.push("hypotheses_recherche réancrées sur variables.invariantes");
    }
  }

  return {
    ok: Boolean(parsed),
    durationMs,
    tokensPerSec: res.timing.genTps,
    timing: res.timing,
    model,
    baseUrl,
    ...normalized,
    rawFallback: parsed ? null : res.content.slice(0, 400)
  };
}

async function deliberate({
  userPrompt,
  perception,
  retrievedContext = "",
  baseUrl = DEFAULT_OLLAMA_URL,
  model = DEFAULT_MODEL
}) {
  const systemPrompt = `Tu es le module de Révision de Délibération d'Alfred.
Mets à jour le squelette de pensée en français à partir des sources récupérées, sans rédiger la réponse finale et sans rien inventer hors des sources.`;

  const userContent = `[REQUÊTE]\n${userPrompt}\n\n[PERCEPTION]\n${JSON.stringify(perception)}\n\n[SOURCES]\n${retrievedContext ? retrievedContext.slice(0, 4000) : "(Aucune source externe trouvée)"}`;

  const t0 = Date.now();
  const res = await callOllamaChat({
    baseUrl,
    model,
    systemPrompt,
    userPrompt: userContent,
    schema: DELIBERATION_SCHEMA,
    temperature: 0.1,
    numPredict: 400
  });
  const durationMs = Date.now() - t0;

  const parsed = extractJson(res.content);
  return {
    ok: Boolean(parsed),
    durationMs,
    tokensPerSec: res.timing.genTps,
    timing: res.timing,
    model,
    baseUrl,
    blueprint: parsed
      ? {
          these_centrale: String(parsed.these_centrale || "").trim(),
          etapes_logiques: cleanArr(parsed.etapes_logiques, 5),
          limites_honnetes: cleanArr(parsed.limites_honnetes, 3),
          angle_evite: String(parsed.angle_evite || "").trim()
        }
      : {
          these_centrale: "Répondre en distinguant strictement ce qui est vérifié de ce qui reste inconnu.",
          etapes_logiques: [],
          limites_honnetes: ["Parse JSON de délibération échoué"],
          angle_evite: "Toute affirmation non sourcée"
        }
  };
}

const EVAL_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["is_sufficient", "reason", "next_search_query"],
  properties: {
    is_sufficient: { type: "boolean" },
    reason: { type: "string" },
    next_search_query: { type: "string" }
  }
};

async function evaluateSearch({
  targetInfo = "",
  entities = [],
  expansions = [],
  accumulatedContext = "",
  attemptedQueries = [],
  currentDate = new Date().toISOString().slice(0, 10),
  baseUrl = DEFAULT_OLLAMA_URL,
  model = DEFAULT_MODEL,
  keepAlive = process.env.OLLAMA_KEEP_ALIVE || "30m",
  timeoutMs = 45000
}) {
  const systemPrompt = `Tu es l'évaluateur de preuves Web d'Alfred.
Vérifie strictement si le TEXTE EXTRAIT suffit à répondre à l'INFORMATION CIBLE et aux DÉTAILS EXIGÉS, selon le schéma JSON.

RÈGLES :
1. is_sufficient = true si les informations PRINCIPALES de [INFORMATION CIBLE] sont explicitement prouvées dans le TEXTE EXTRAIT et attribuées à l'entité cible de [ENTITÉS OBLIGATOIRES] — y compris quand l'utilisateur emploie un libellé générique (ex. "bibliothèque municipale de X", "hôtel de ville de X") et que la page officielle de cette ville/institution lui donne son nom propre exact (ex. une succursale nommée). En revanche, rejette toujours une autre municipalité, un organisme tiers ou un événement hébergé au même lieu. Un détail secondaire non demandé (ex. téléphone, courriel) ne doit pas bloquer is_sufficient = true si l'essentiel (ex. adresse et horaires) est confirmé.
2. reason : une phrase courte et factuelle en français indiquant ce qui est confirmé ou ce qui manque exactement.
3. next_search_query :
   - "" si is_sufficient = true.
   - Si is_sufficient = false, une seule requête très courte (3 à 6 mots clés précis) différente de celles déjà essayées, qui DOIT conserver les noms propres de [ENTITÉS OBLIGATOIRES] (jamais de terme générique seul comme "bibliothèque locale"). Ne pose pas de question.`;

  const entArr = Array.isArray(entities) ? entities.map((e) => String(e || "").trim()).filter(Boolean) : [];
  const expArr = Array.isArray(expansions) ? expansions.filter(Boolean) : [];
  const triedArr = Array.isArray(attemptedQueries)
    ? attemptedQueries.map((q) => String(q || "").trim()).filter(Boolean)
    : [];
  const triedSet = new Set(triedArr.map((q) => q.toLowerCase().replace(/\s+/g, " ")));

  const userContent = `[DATE : ${currentDate}]
[ENTITÉS OBLIGATOIRES]
${entArr.length ? entArr.join(" | ") : "Aucune"}

[INFORMATION CIBLE]
${String(targetInfo || "").trim()}

[DÉTAILS EXIGÉS]
${expArr.length ? expArr.join(" ; ") : "Aucun détail supplémentaire"}

[REQUÊTES DÉJÀ ESSAYÉES]
${triedArr.length ? triedArr.join(" | ") : "Aucune"}

[TEXTE EXTRAIT]
${(() => { const s = String(accumulatedContext || ""); return s.length <= 8200 ? s : s.slice(0, 3800) + "\n\n[...]\n\n" + s.slice(-4200); })()}`;

  const t0 = Date.now();
  const res = await callOllamaChat({
    baseUrl,
    model,
    systemPrompt,
    userPrompt: userContent,
    schema: EVAL_SCHEMA,
    temperature: 0.0,
    numPredict: 220,
    keepAlive,
    timeoutMs
  });
  const durationMs = Date.now() - t0;

  const parsed = extractJson(res.content);
  if (!parsed || typeof parsed !== "object") {
    return {
      ok: false,
      durationMs,
      timing: res.timing,
      model,
      baseUrl,
      is_sufficient: false,
      reason: "JSON d'évaluation invalide",
      next_search_query: "",
      guardrailsTriggered: ["parse_failed"]
    };
  }

  const guardrails = [];
  const isSufficient = Boolean(parsed.is_sufficient);
  const reason =
    String(parsed.reason || "").trim() ||
    (isSufficient ? "Informations suffisantes." : "Informations incomplètes.");
  let nextQuery = isSufficient
    ? ""
    : String(parsed.next_search_query || "").replace(/\s+/g, " ").trim();

  if (!isSufficient && nextQuery) {
    const norm = nextQuery.toLowerCase();
    if (triedSet.has(norm)) {
      guardrails.push("next_search_query identique à une requête déjà essayée -> vidé");
      nextQuery = "";
    }
  }

  return {
    ok: true,
    durationMs,
    tokensPerSec: res.timing.genTps,
    timing: res.timing,
    model,
    baseUrl,
    is_sufficient: isSufficient,
    reason,
    next_search_query: nextQuery,
    guardrailsTriggered: guardrails
  };
}

module.exports = {
  perceiveAndPlan,
  deliberate,
  evaluateSearch,
  extractJson,
  normalizeUnified,
  UNIFIED_SCHEMA,
  DELIBERATION_SCHEMA,
  EVAL_SCHEMA
};
