"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

const DEFAULT_DB_PATH =
  process.env.EPISTEMIC_DB_PATH ||
  path.join(__dirname, "..", "data", "epistemic_memory.sqlite");

const DEFAULT_OLLAMA_URL = (
  process.env.EMBED_OLLAMA_URL ||
  process.env.OLLAMA_URL ||
  "http://127.0.0.1:11434"
).replace(/\/+$/, "");

const DEFAULT_EMBED_MODEL = process.env.EMBED_MODEL || "bge-m3:latest";
const DEFAULT_KEEP_ALIVE = process.env.OLLAMA_KEEP_ALIVE || "30m";

const SOURCE_PRIORS = {
  verified_fact: 0.85,
  web_verified: 0.85,
  local_doc: 0.82,
  user_stated: 0.80,
  archived_synthesis: 0.62,
  llm_inferred: 0.45
};

const KIND_HALF_LIFE_DAYS = {
  user_preference: 365,
  project_constraint: 365,
  infra_config: 180,
  local_doc: 240,
  verified_fact: 60,
  fact: 90,
  hypothesis: 30
};

const STOP_WORDS = new Set([
  "le", "la", "les", "un", "une", "des", "du", "de", "d", "l",
  "et", "ou", "en", "dans", "sur", "sous", "pour", "par", "vers",
  "au", "aux", "ce", "cet", "cette", "ces", "son", "sa", "ses",
  "mon", "ma", "mes", "ton", "ta", "tes", "il", "elle", "ils", "elles",
  "qui", "que", "quoi", "est", "sont", "ete", "etre", "avoir", "a",
  "ai", "as", "ont", "plus", "moins", "tres", "tout", "tous", "utilisateur"
]);

const NEGATIVE_RE =
  /\b(ne|pas|jamais|aucun|aucune|sans|refuse|refuser|evite|eviter|rejette|rejeter|interdit|interdire|deteste|detester|bannit|bannir|abandonne|abandonner|n'utilise|n'aime|ne\s+veut|ne\s+souhaite|non|faux|invalide|indisponible|inactif|desactive|incompatible|hors\s+ligne|absent|impossible)\b/;

const EXPLICIT_UPDATE_RE =
  /\b(desormais|maintenant|finalement|remplace|bascule|migre|passe\s+a|nouveau|nouvelle|update|a\s+partir\s+de)\b/;

const EPHEMERAL_PATTERNS = [
  /^l['’]utilisateur\s+(souhaite|veut|demande|cherche|voudrait|se\s+demande|essaie\s+de|tente\s+de|a\s+besoin\s+de)\s+(verifier|savoir|connaitre|trouver|comparer|consulter|lire|reserver|acheter|obtenir|voir|comprendre|rechercher)\b/,
  /^(recherche|verification|demande)\s+(de|d['’]|du|de\s+la)\s+(disponibilite|prix|horaire|information|statut|renseignement|stock)\b/,
  /^question\s+(sur|a\s+propos|concernant|ponctuelle)\b/,
  /\b(actuellement\s+disponible|en\s+ce\s+moment|en\s+rayon|est[- ]ce\s+que)\b/
];

function stripAccents(str) {
  return String(str || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function normalizeForMatch(str) {
  return stripAccents(str)
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    .replace(/[^a-z0-9':.\-\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokenize(str) {
  return normalizeForMatch(str)
    .split(/[\s'.,;:!?()[\]{}"/]+/)
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
}

function hashText(str) {
  const norm = normalizeForMatch(str).replace(/[':.\-\s]+/g, " ").trim();
  return crypto.createHash("sha256").update(norm).digest("hex");
}

function round4(n) {
  return Number(Number(n).toFixed(4));
}

function clamp01(n) {
  return Math.max(0, Math.min(1, Number(n) || 0));
}

function normalizeVector(vec) {
  const f32 = vec instanceof Float32Array ? new Float32Array(vec) : new Float32Array(vec);
  let sumSq = 0;
  for (let i = 0; i < f32.length; i++) sumSq += f32[i] * f32[i];
  const norm = Math.sqrt(sumSq);
  if (norm > 0) {
    for (let i = 0; i < f32.length; i++) f32[i] /= norm;
  }
  return f32;
}

function vecToBlob(vec) {
  if (!vec) return null;
  const f32 = vec instanceof Float32Array ? vec : new Float32Array(vec);
  return new Uint8Array(f32.buffer, f32.byteOffset, f32.byteLength);
}

function blobToVec(blob) {
  if (!blob || !(blob instanceof Uint8Array) || blob.byteLength === 0) return null;
  if (blob.byteLength % 4 !== 0) return null;
  const aligned = new Uint8Array(blob.byteLength);
  aligned.set(blob);
  return new Float32Array(aligned.buffer);
}

function cosineSimilarity(a, b) {
  if (!a || !b || a.length !== b.length || a.length === 0) return null;
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return Math.max(-1, Math.min(1, dot));
}

function lexicalJaccard(textA, textB) {
  const setA = new Set(tokenize(textA));
  const setB = new Set(tokenize(textB));
  if (setA.size === 0 || setB.size === 0) return 0;
  let inter = 0;
  for (const t of setA) {
    if (setB.has(t)) inter++;
  }
  return inter / (setA.size + setB.size - inter);
}

function extractValueSignatures(text) {
  const norm = normalizeForMatch(text);
  const matches = norm.match(/\b[a-z]*\d+[a-z0-9.:_-]*\b/g) || [];
  return [...new Set(matches)].sort();
}

function hasPolarityConflict(textA, textB) {
  const aNeg = NEGATIVE_RE.test(normalizeForMatch(textA));
  const bNeg = NEGATIVE_RE.test(normalizeForMatch(textB));
  return aNeg !== bNeg;
}

function hasValueConflict(textA, textB) {
  const aVals = extractValueSignatures(textA);
  const bVals = extractValueSignatures(textB);
  if (aVals.length === 0 || bVals.length === 0) return false;
  return aVals.join("|") !== bVals.join("|");
}

function isEphemeralMemoryCandidate(text) {
  const clean = String(text || "").trim();
  if (clean.length < 18) {
    return { rejected: true, reason: "trop court (< 18 caractères)" };
  }
  const words = clean.split(/\s+/).filter(Boolean);
  if (words.length < 4) {
    return { rejected: true, reason: "moins de 4 mots" };
  }
  if (clean.endsWith("?")) {
    return { rejected: true, reason: "question directe" };
  }
  const norm = normalizeForMatch(clean);
  for (const rx of EPHEMERAL_PATTERNS) {
    if (rx.test(norm)) {
      return { rejected: true, reason: "requête ponctuelle reformulée" };
    }
  }
  return { rejected: false, reason: null };
}

function computeEffectiveCredibility(row, nowMs = Date.now()) {
  const base = clamp01(row.credibility_score);
  const refTime = Date.parse(row.last_confirmed_at || row.updated_at || row.created_at) || nowMs;
  const ageDays = Math.max(0, (nowMs - refTime) / 86400000);
  const halfLife = Math.max(1, Number(row.half_life_days) || 90);
  const decay = Math.pow(0.5, ageDays / halfLife);
  const recencyMultiplier = 0.55 + 0.45 * decay;
  const statusMultiplier = row.status === "disputed" ? 0.5 : row.status === "retracted" ? 0.1 : 1.0;
  return round4(clamp01(base * recencyMultiplier * statusMultiplier));
}

class EpistemicMemory {
  constructor(options = {}) {
    this.dbPath = options.dbPath || DEFAULT_DB_PATH;
    this.ollamaUrl = String(options.ollamaUrl || DEFAULT_OLLAMA_URL).replace(/\/+$/, "");
    this.embedModel = options.embedModel || DEFAULT_EMBED_MODEL;
    this.keepAlive = options.keepAlive || DEFAULT_KEEP_ALIVE;
    this.numCtx = options.numCtx || 1024;
    this.embedTimeoutMs = options.embedTimeoutMs || 30000;

    this.dupThreshold = options.dupThreshold ?? 0.84;
    this.conflictThreshold = options.conflictThreshold ?? 0.68;
    this.valueConflictThreshold = options.valueConflictThreshold ?? 0.80;

    fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    this.db = new DatabaseSync(this.dbPath);
    this._initSchema();
  }

  _initSchema() {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS memories (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        canonical_text TEXT NOT NULL,
        normalized_hash TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'fact',
        domain TEXT NOT NULL DEFAULT 'general',
        source_type TEXT NOT NULL DEFAULT 'user_stated',
        source_ref TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'active',
        credibility_score REAL NOT NULL,
        confirmations INTEGER NOT NULL DEFAULT 1,
        contradictions INTEGER NOT NULL DEFAULT 0,
        use_count INTEGER NOT NULL DEFAULT 0,
        half_life_days REAL NOT NULL DEFAULT 90,
        embedding BLOB,
        embedding_model TEXT DEFAULT '',
        embedding_dim INTEGER DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_confirmed_at TEXT NOT NULL,
        last_used_at TEXT,
        superseded_by INTEGER REFERENCES memories(id)
      );

      CREATE INDEX IF NOT EXISTS idx_memories_hash ON memories(normalized_hash);
      CREATE INDEX IF NOT EXISTS idx_memories_status ON memories(status);
      CREATE INDEX IF NOT EXISTS idx_memories_kind ON memories(kind);

      CREATE TABLE IF NOT EXISTS memory_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        memory_id INTEGER NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
        event_type TEXT NOT NULL,
        delta_score REAL NOT NULL DEFAULT 0,
        new_score REAL NOT NULL,
        note TEXT NOT NULL DEFAULT '',
        related_memory_id INTEGER,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_events_memory_id ON memory_events(memory_id);
    `);
  }

  _logEvent(memoryId, eventType, deltaScore, newScore, note = "", relatedMemoryId = null) {
    const now = new Date().toISOString();
    this.db
      .prepare(`
        INSERT INTO memory_events (memory_id, event_type, delta_score, new_score, note, related_memory_id, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `)
      .run(memoryId, eventType, round4(deltaScore), round4(newScore), String(note || ""), relatedMemoryId, now);
  }

  _publicRow(row) {
    if (!row) return null;
    const { embedding, ...rest } = row;
    return {
      ...rest,
      effective_score: computeEffectiveCredibility(row)
    };
  }

  async embedText(text) {
    const res = await fetch(`${this.ollamaUrl}/api/embed`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: this.embedModel,
        input: String(text || "").trim(),
        keep_alive: this.keepAlive,
        options: { num_ctx: this.numCtx }
      }),
      signal: AbortSignal.timeout(this.embedTimeoutMs)
    });

    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      throw new Error(`HTTP ${res.status} /api/embed : ${detail.slice(0, 160)}`);
    }

    const data = await res.json();
    const rawVec = Array.isArray(data?.embeddings) ? data.embeddings[0] : data?.embedding;
    if (!Array.isArray(rawVec) || rawVec.length === 0) {
      throw new Error("Réponse /api/embed sans vecteur valide.");
    }
    return normalizeVector(rawVec);
  }

  async remember({
    text,
    kind = "fact",
    domain = "general",
    sourceType = "user_stated",
    sourceRef = "",
    allowNoEmbedding = true,
    force = false
  }) {
    const cleanText = String(text || "").replace(/\s+/g, " ").trim();
    if (!force) {
      const filter = isEphemeralMemoryCandidate(cleanText);
      if (filter.rejected) {
        return { stored: false, status: "rejected_ephemeral", reason: filter.reason, text: cleanText };
      }
    }

    const now = new Date().toISOString();
    const normHash = hashText(cleanText);
    const basePrior = SOURCE_PRIORS[sourceType] ?? 0.65;
    const halfLifeDays = KIND_HALF_LIFE_DAYS[kind] ?? 90;

    // 1. Dédoublonnage exact par hash normalisé
    const exact = this.db
      .prepare(`SELECT * FROM memories WHERE normalized_hash = ? AND status IN ('active', 'disputed') ORDER BY id DESC LIMIT 1`)
      .get(normHash);

    if (exact) {
      const oldScore = Number(exact.credibility_score);
      const targetPrior = Math.max(oldScore, basePrior);
      const newScore = round4(Math.min(0.98, targetPrior + (0.98 - targetPrior) * 0.18));
      this.db
        .prepare(`
          UPDATE memories
          SET confirmations = confirmations + 1,
              credibility_score = ?,
              updated_at = ?,
              last_confirmed_at = ?
          WHERE id = ?
        `)
        .run(newScore, now, now, exact.id);
      this._logEvent(exact.id, "duplicate_merged", newScore - oldScore, newScore, `Doublon exact (${sourceType})`);
      const updated = this.db.prepare(`SELECT * FROM memories WHERE id = ?`).get(exact.id);
      return { stored: false, status: "duplicate_merged", similarity: 1.0, metric: "hash", memory: this._publicRow(updated) };
    }

    // 2. Calcul de l'embedding bge-m3 (avec repli lexical si hors ligne)
    let vec = null;
    let embeddingError = null;
    try {
      vec = await this.embedText(cleanText);
    } catch (err) {
      embeddingError = err.message;
      if (!allowNoEmbedding) {
        throw err;
      }
    }

    // 3. Comparaison avec la mémoire active & contestée
    const candidates = this.db
      .prepare(`SELECT * FROM memories WHERE status IN ('active', 'disputed')`)
      .all();

    let best = null;
    for (const row of candidates) {
      let sim = 0;
      let metric = "lexical";
      const rowVec = blobToVec(row.embedding);
      if (vec && rowVec && vec.length === rowVec.length) {
        sim = cosineSimilarity(vec, rowVec);
        metric = "cosine";
      } else {
        sim = lexicalJaccard(cleanText, row.canonical_text);
      }

      if (!best || sim > best.sim) {
        best = { row, sim, metric };
      }
    }

    const blob = vecToBlob(vec);
    const dim = vec ? vec.length : 0;

    if (best) {
      const { row: prev, sim, metric } = best;
      const isCosine = metric === "cosine";
      const polarityConflict = hasPolarityConflict(cleanText, prev.canonical_text);
      const valueConflict = hasValueConflict(cleanText, prev.canonical_text);
      const effConflictThresh = isCosine ? this.conflictThreshold : 0.55;
      const effValThresh = isCosine ? this.valueConflictThreshold : 0.65;
      const effDupThresh = isCosine ? this.dupThreshold : 0.72;

      const isConflict =
        (sim >= effConflictThresh && polarityConflict) ||
        (sim >= effValThresh && valueConflict);

      if (isConflict) {
        const conflictReason = polarityConflict ? "polarité opposée" : "valeur/version divergente";
        const explicitUpdate = EXPLICIT_UPDATE_RE.test(normalizeForMatch(cleanText));
        const prevPrior = SOURCE_PRIORS[prev.source_type] ?? 0.65;

        if (explicitUpdate && basePrior >= prevPrior) {
          const insertRes = this.db
            .prepare(`
              INSERT INTO memories (
                canonical_text, normalized_hash, kind, domain, source_type, source_ref,
                status, credibility_score, half_life_days, embedding, embedding_model, embedding_dim,
                created_at, updated_at, last_confirmed_at
              ) VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?)
            `)
            .run(
              cleanText, normHash, kind, domain, sourceType, sourceRef,
              round4(basePrior), halfLifeDays, blob, vec ? this.embedModel : "", dim,
              now, now, now
            );
          const newId = Number(insertRes.lastInsertRowid);
          this.db
            .prepare(`UPDATE memories SET status = 'superseded', superseded_by = ?, updated_at = ? WHERE id = ?`)
            .run(newId, now, prev.id);
          this._logEvent(prev.id, "superseded", -prev.credibility_score, 0, `Remplacé par #${newId} (${conflictReason})`, newId);
          this._logEvent(newId, "created", basePrior, basePrior, `Remplace #${prev.id} (${conflictReason})`, prev.id);
          const newRow = this.db.prepare(`SELECT * FROM memories WHERE id = ?`).get(newId);
          return {
            stored: true,
            status: "superseded_previous",
            conflictReason,
            similarity: round4(sim),
            metric,
            supersededId: prev.id,
            memory: this._publicRow(newRow),
            embeddingError
          };
        }

        const oldScore = Number(prev.credibility_score);
        const trustWeight = basePrior / (basePrior + prevPrior);
        const confirmDamp = 1 / (1 + Math.max(0, Number(prev.confirmations) - 1) * 0.15);
        const penaltyRatio = Math.min(0.45, trustWeight * 0.68 * confirmDamp);
        const penalizedOld = round4(Math.max(0.05, oldScore * (1 - penaltyRatio)));
        const newContradictions = Number(prev.contradictions) + 1;
        const nextOldStatus = newContradictions >= 2 || penalizedOld < 0.35 ? "disputed" : "active";

        this.db
          .prepare(`
            UPDATE memories
            SET contradictions = ?, credibility_score = ?, status = ?, updated_at = ?
            WHERE id = ?
          `)
          .run(newContradictions, penalizedOld, nextOldStatus, now, prev.id);

        const newScore = round4(clamp01(basePrior * 0.85));
        const insertRes = this.db
          .prepare(`
            INSERT INTO memories (
              canonical_text, normalized_hash, kind, domain, source_type, source_ref,
              status, credibility_score, contradictions, half_life_days, embedding, embedding_model, embedding_dim,
              created_at, updated_at, last_confirmed_at
            ) VALUES (?, ?, ?, ?, ?, ?, 'disputed', ?, 1, ?, ?, ?, ?, ?, ?, ?)
          `)
          .run(
            cleanText, normHash, kind, domain, sourceType, sourceRef,
            newScore, halfLifeDays, blob, vec ? this.embedModel : "", dim,
            now, now, now
          );
        const newId = Number(insertRes.lastInsertRowid);

        this._logEvent(prev.id, "conflict_detected", penalizedOld - oldScore, penalizedOld, `Conflit avec #${newId} (${conflictReason})`, newId);
        this._logEvent(newId, "conflict_detected", newScore, newScore, `Conflit avec #${prev.id} (${conflictReason})`, prev.id);

        const newRow = this.db.prepare(`SELECT * FROM memories WHERE id = ?`).get(newId);
        const prevRow = this.db.prepare(`SELECT * FROM memories WHERE id = ?`).get(prev.id);
        return {
          stored: true,
          status: "conflict_detected",
          conflictReason,
          similarity: round4(sim),
          metric,
          memory: this._publicRow(newRow),
          conflictingMemory: this._publicRow(prevRow),
          embeddingError
        };
      }

      if (sim >= effDupThresh && prev.status === "active") {
        const oldScore = Number(prev.credibility_score);
        const targetPrior = Math.max(oldScore, basePrior);
        const newScore = round4(Math.min(0.98, targetPrior + (0.98 - targetPrior) * 0.18));
        this.db
          .prepare(`
            UPDATE memories
            SET confirmations = confirmations + 1,
                credibility_score = ?,
                updated_at = ?,
                last_confirmed_at = ?
            WHERE id = ?
          `)
          .run(newScore, now, now, prev.id);
        this._logEvent(prev.id, "duplicate_merged", newScore - oldScore, newScore, `Paraphrase (${metric}=${round4(sim)})`);
        const updated = this.db.prepare(`SELECT * FROM memories WHERE id = ?`).get(prev.id);
        return {
          stored: false,
          status: "semantic_duplicate_merged",
          similarity: round4(sim),
          metric,
          memory: this._publicRow(updated),
          embeddingError
        };
      }
    }

    // 4. Nouveau fait distinct
    const insertRes = this.db
      .prepare(`
        INSERT INTO memories (
          canonical_text, normalized_hash, kind, domain, source_type, source_ref,
          status, credibility_score, half_life_days, embedding, embedding_model, embedding_dim,
          created_at, updated_at, last_confirmed_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        cleanText, normHash, kind, domain, sourceType, sourceRef,
        round4(basePrior), halfLifeDays, blob, vec ? this.embedModel : "", dim,
        now, now, now
      );
    const newId = Number(insertRes.lastInsertRowid);
    this._logEvent(newId, "created", basePrior, basePrior, `Créé (${sourceType})`);
    const created = this.db.prepare(`SELECT * FROM memories WHERE id = ?`).get(newId);

    return {
      stored: true,
      status: "created",
      nearestSimilarity: best ? round4(best.sim) : null,
      metric: best ? best.metric : null,
      memory: this._publicRow(created),
      embeddingError
    };
  }

  async recall({
    query,
    limit = 5,
    minSimilarity = 0.42,
    minEffectiveScore = 0.15,
    includeDisputed = true,
    touchUsage = true
  }) {
    const cleanQuery = String(query || "").trim();
    if (!cleanQuery) return [];

    let queryVec = null;
    try {
      queryVec = await this.embedText(cleanQuery);
    } catch (_) {}

    const statuses = includeDisputed ? "('active', 'disputed')" : "('active')";
    const rows = this.db.prepare(`SELECT * FROM memories WHERE status IN ${statuses}`).all();
    const nowMs = Date.now();
    const scored = [];

    for (const row of rows) {
      let sim = 0;
      let metric = "lexical";
      const rowVec = blobToVec(row.embedding);
      if (queryVec && rowVec && queryVec.length === rowVec.length) {
        sim = cosineSimilarity(queryVec, rowVec);
        metric = "cosine";
      } else {
        sim = lexicalJaccard(cleanQuery, row.canonical_text);
      }

      const effective = computeEffectiveCredibility(row, nowMs);
      const effMinSim = metric === "cosine" ? minSimilarity : 0.15;
      if (sim < effMinSim || effective < minEffectiveScore) continue;

      const rankScore = round4(sim * 0.68 + effective * 0.32);
      scored.push({
        ...this._publicRow(row),
        similarity: round4(sim),
        metric,
        rank_score: rankScore
      });
    }

    scored.sort((a, b) => b.rank_score - a.rank_score);
    const top = scored.slice(0, limit);

    if (touchUsage && top.length > 0) {
      const now = new Date().toISOString();
      const stmt = this.db.prepare(`UPDATE memories SET use_count = use_count + 1, last_used_at = ? WHERE id = ?`);
      for (const item of top) stmt.run(now, item.id);
    }

    return top;
  }

  confirm(id, note = "confirmation explicite") {
    const row = this.db.prepare(`SELECT * FROM memories WHERE id = ?`).get(id);
    if (!row) return null;
    const oldScore = Number(row.credibility_score);
    const newScore = round4(Math.min(0.98, oldScore + (0.98 - oldScore) * 0.2));
    const now = new Date().toISOString();
    this.db
      .prepare(`
        UPDATE memories
        SET confirmations = confirmations + 1,
            credibility_score = ?,
            status = CASE WHEN status = 'disputed' AND ? >= 0.55 THEN 'active' ELSE status END,
            updated_at = ?,
            last_confirmed_at = ?
        WHERE id = ?
      `)
      .run(newScore, newScore, now, now, id);
    this._logEvent(id, "confirmed", newScore - oldScore, newScore, note);
    return this._publicRow(this.db.prepare(`SELECT * FROM memories WHERE id = ?`).get(id));
  }

  contradict(id, note = "contradiction signalée") {
    const row = this.db.prepare(`SELECT * FROM memories WHERE id = ?`).get(id);
    if (!row) return null;
    const oldScore = Number(row.credibility_score);
    const newScore = round4(Math.max(0.05, oldScore * 0.62));
    const contradictions = Number(row.contradictions) + 1;
    const status = contradictions >= 2 || newScore < 0.35 ? "disputed" : row.status;
    const now = new Date().toISOString();
    this.db
      .prepare(`UPDATE memories SET contradictions = ?, credibility_score = ?, status = ?, updated_at = ? WHERE id = ?`)
      .run(contradictions, newScore, status, now, id);
    this._logEvent(id, "contradicted", newScore - oldScore, newScore, note);
    return this._publicRow(this.db.prepare(`SELECT * FROM memories WHERE id = ?`).get(id));
  }

  retract(id, note = "rétracté") {
    const row = this.db.prepare(`SELECT * FROM memories WHERE id = ?`).get(id);
    if (!row) return null;
    const now = new Date().toISOString();
    this.db
      .prepare(`UPDATE memories SET status = 'retracted', credibility_score = 0.05, updated_at = ? WHERE id = ?`)
      .run(now, id);
    this._logEvent(id, "retracted", 0.05 - Number(row.credibility_score), 0.05, note);
    return this._publicRow(this.db.prepare(`SELECT * FROM memories WHERE id = ?`).get(id));
  }

  formatForPrompt(items = []) {
    if (!Array.isArray(items) || items.length === 0) return "";
    const lines = items.map((m) => {
      const flag = m.status === "disputed" ? "[CONTESTÉ] " : "";
      return `- ${flag}${m.canonical_text} (crédibilité=${m.effective_score}, source=${m.source_type}, confirmé=${m.confirmations}x, conflits=${m.contradictions})`;
    });
    return `[MÉMOIRE ÉPISTÉMIQUE (les faits [CONTESTÉ] exigent prudence ou vérification) :\n${lines.join("\n")}]`;
  }

  getStats() {
    const byStatus = this.db
      .prepare(`SELECT status, COUNT(*) AS count FROM memories GROUP BY status`)
      .all();
    const totalEvents = this.db
      .prepare(`SELECT COUNT(*) AS count FROM memory_events`)
      .get().count;
    return { dbPath: this.dbPath, byStatus, totalEvents };
  }

  close() {
    this.db.close();
  }
}

module.exports = {
  EpistemicMemory,
  isEphemeralMemoryCandidate,
  computeEffectiveCredibility,
  hasPolarityConflict,
  hasValueConflict,
  cosineSimilarity
};
