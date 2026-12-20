"use strict";

require("dotenv").config({ path: require("path").join(__dirname, "..", ".env") });
const { perceiveAndPlan } = require("./reasoning-engine");

const args = process.argv.slice(2);
let targetUrl = process.env.OLLAMA_URL;
let targetModel = "qwen2.5:7b";
const promptParts = [];

for (let i = 0; i < args.length; i++) {
  if (args[i] === "--node" && args[i + 1] === "gervais") {
    targetUrl = process.env.GERVAIS_OLLAMA_URL;
    targetModel = process.env.MODEL_PLANNER || "qwen2.5:3b";
    i++;
  } else if (args[i] === "--node" && args[i + 1] === "rx580") {
    targetUrl = process.env.OLLAMA_URL;
    targetModel = "qwen2.5:7b";
    i++;
  } else if (args[i] === "--model" && args[i + 1]) {
    targetModel = args[i + 1];
    i++;
  } else {
    promptParts.push(args[i]);
  }
}

const prompts = promptParts.length
  ? [promptParts.join(" ")]
  : [
      "Je veux déployer une petite webapp Node.js sur un futur VPS Linux avec un score de crédibilité stocké en SQLite, sans framework externe lourd. Par quoi je commence ?",
      "Peux-tu vérifier si le livre Antkind de Charlie Kaufman est actuellement disponible en rayon à la bibliothèque Lisette-Morin de Rimouski ?"
    ];

(async () => {
  console.log(`=== TEST V3 (JSON SCHEMA) | URL: ${targetUrl} | MODÈLE: ${targetModel} ===\n`);

  for (let i = 0; i < prompts.length; i++) {
    const p = prompts[i];
    console.log(`>>> [CAS ${i + 1}] ${p}`);
    const res = await perceiveAndPlan({
      userPrompt: p,
      baseUrl: targetUrl,
      model: targetModel
    });
    const t = res.timing || {};
    console.log(
      `Total: ${res.durationMs} ms | load=${t.loadMs ?? "?"}ms | prompt=${t.promptMs ?? "?"}ms (${t.promptTokens ?? "?"} tok @ ${t.promptTps ?? "?"}/s) | gen=${t.genMs ?? "?"}ms (${t.completionTokens ?? "?"} tok @ ${t.genTps ?? "?"}/s)`
    );
    console.log(`ok=${res.ok} | needsRetrieval=${res.needsRetrieval}`);
    if (res.guardrailsTriggered.length) {
      console.log("Garde-fous JS déclenchés:", res.guardrailsTriggered);
    }
    console.log(JSON.stringify({ perception: res.perception, blueprint: res.blueprint }, null, 2));
    if (res.rawFallback) {
      console.log("RAW FALLBACK:", res.rawFallback);
    }
    console.log("");
  }
})().catch((err) => {
  console.error("Erreur test-reasoning :", err.message);
  process.exit(1);
});
