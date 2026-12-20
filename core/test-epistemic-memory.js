"use strict";

require("dotenv").config({ path: require("path").join(__dirname, "..", ".env") });
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { EpistemicMemory } = require("./epistemic-memory");

(async () => {
  const tmpDb = path.join(os.tmpdir(), `alfred-epistemic-test-${Date.now()}.sqlite`);
  const mem = new EpistemicMemory({ dbPath: tmpDb });

  try {
    console.log("=== TEST EPISTEMIC MEMORY (node:sqlite + bge-m3) ===\n");

    const cases = [
      { label: "1. Bruit ponctuel (cas Antkind)", input: { text: "L'utilisateur souhaite vérifier la disponibilité d'un livre spécifique à une bibliothèque", kind: "user_preference" } },
      { label: "2. Fait trop court", input: { text: "Antkind Rimouski", kind: "fact" } },
      { label: "3. Préférence initiale", input: { text: "L'utilisateur refuse les frameworks externes lourds pour ses applications Node.js.", kind: "project_constraint", sourceType: "user_stated" } },
      { label: "4. Doublon exact", input: { text: "L'utilisateur refuse les frameworks externes lourds pour ses applications Node.js.", kind: "project_constraint", sourceType: "user_stated" } },
      { label: "5. Paraphrase proche", input: { text: "L'utilisateur évite les gros frameworks lourds dans ses projets Node.js.", kind: "project_constraint", sourceType: "user_stated" } },
      { label: "6. Contradiction (polarité)", input: { text: "L'utilisateur accepte les frameworks externes lourds pour ses applications Node.js.", kind: "project_constraint", sourceType: "llm_inferred" } },
      { label: "7. Infra initiale (3b)", input: { text: "Le moteur de raisonnement utilise le modèle qwen2.5:3b sur Ollama.", kind: "infra_config", sourceType: "user_stated" } },
      { label: "8. Remplacement explicite (7b)", input: { text: "Le moteur de raisonnement utilise désormais le modèle qwen2.5:7b sur Ollama.", kind: "infra_config", sourceType: "user_stated" } },
      { label: "9. Fait port 11434", input: { text: "Le serveur Ollama local écoute sur le port 11434 via Tailscale.", kind: "infra_config", sourceType: "verified_fact" } },
      { label: "10. Conflit port 11435", input: { text: "Le serveur Ollama local écoute sur le port 11435 via Tailscale.", kind: "infra_config", sourceType: "llm_inferred" } }
    ];

    for (const c of cases) {
      const t0 = Date.now();
      const res = await mem.remember(c.input);
      const dt = Date.now() - t0;
      console.log(`${c.label} [${dt}ms] ->`, res.status,
        res.reason ? `(${res.reason})` : "",
        res.conflictReason ? `| conflit=${res.conflictReason}` : "",
        res.similarity !== undefined ? `| sim=${res.similarity} (${res.metric})` : "",
        res.nearestSimilarity != null ? `| nearest=${res.nearestSimilarity}` : "",
        res.memory ? `| id=${res.memory.id} score=${res.memory.credibility_score} status=${res.memory.status}` : ""
      );
    }

    console.log("\n=== RECALL : 'quel modèle et quel framework pour Node.js ?' ===");
    const recalled = await mem.recall({ query: "quel modèle et quel framework utiliser pour Node.js ?", limit: 5 });
    console.log(mem.formatForPrompt(recalled));
    console.log("\nScores détaillés:", recalled.map(r => ({ id: r.id, sim: r.similarity, eff: r.effective_score, rank: r.rank_score, status: r.status })));
    console.log("\nStats:", mem.getStats());

    const ps = await fetch(`${process.env.OLLAMA_URL.replace(/\/+$/, "")}/api/ps`).then(r => r.json());
    console.log("\nVRAM /api/ps:", (ps.models || []).map(m => ({ name: m.name, vram_mb: Math.round((m.size_vram || 0) / 1e6), ram_mb: Math.round((m.size || 0) / 1e6) })));
  } finally {
    mem.close();
    for (const suffix of ["", "-wal", "-shm"]) {
      if (fs.existsSync(tmpDb + suffix)) fs.unlinkSync(tmpDb + suffix);
    }
  }
})().catch((err) => {
  console.error("Erreur test-epistemic-memory:", err);
  process.exit(1);
});
