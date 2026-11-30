const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const DATA_DIR = path.join(__dirname, "data");
const ARTICLES_DIR = path.join(DATA_DIR, "articles");
const ARCHIVES_CSV = path.join(DATA_DIR, "Archives.csv");

function slugify(input) {
  return String(input || "article")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "article";
}

function csvEscape(value) {
  return `"${String(value ?? "").replace(/"/g, '""')}"`;
}

function ensureArchiveStorage() {
  fs.mkdirSync(ARTICLES_DIR, { recursive: true });
  if (!fs.existsSync(ARCHIVES_CSV)) {
    fs.writeFileSync(ARCHIVES_CSV, "", "utf8");
  }
}

function hasArchiveEntry(fileName) {
  if (!fs.existsSync(ARCHIVES_CSV)) return false;
  const raw = fs.readFileSync(ARCHIVES_CSV, "utf8");
  return raw.split(/\r?\n/).some((line) => line.includes(`"article","${fileName}"`) || line.endsWith(`,"${fileName}"`));
}

async function publishResearchToArchive({
  title,
  content,
  query = "",
  tags = ["memoire_alfred", "auto_apprentissage"],
  brainUrl = process.env.BRAIN_URL || process.env.GERVAIS_URL || "",
  timeoutMs = 5000
}) {
  const cleanTitle = String(title || "").trim();
  const cleanContent = String(content || "").trim();
  if (!cleanTitle || !cleanContent) {
    throw new Error("Titre et contenu requis pour publier dans les archives.");
  }

  ensureArchiveStorage();

  const shortHash = crypto
    .createHash("sha1")
    .update(`${cleanTitle}\n${cleanContent}`)
    .digest("hex")
    .slice(0, 6);
  const fileName = `${slugify(cleanTitle)}-${shortHash}.csv`;
  const articlePath = path.join(ARTICLES_DIR, fileName);

  const csvBody = `${csvEscape(cleanTitle)}\n${csvEscape(cleanContent)}\n`;
  fs.writeFileSync(articlePath, csvBody, "utf8");

  const indexRow = `${csvEscape(cleanTitle)},${csvEscape("article")},${csvEscape(fileName)}`;
  if (!hasArchiveEntry(fileName)) {
    const existing = fs.existsSync(ARCHIVES_CSV) ? fs.readFileSync(ARCHIVES_CSV, "utf8") : "";
    const prefix = existing.length === 0 || existing.endsWith("\n") ? "" : "\n";
    fs.appendFileSync(ARCHIVES_CSV, `${prefix}${indexRow}\n`, "utf8");
  }

  let gervais = { indexed: false, skipped: true, error: null };
  const cleanBrainUrl = String(brainUrl || "").trim().replace(/\/+$/, "");

  if (cleanBrainUrl) {
    try {
      const fetchFn = typeof fetch === "function" ? fetch : null;
      if (!fetchFn) {
        throw new Error("fetch global indisponible dans cet environnement Node.");
      }
      const res = await fetchFn(`${cleanBrainUrl}/archive_knowledge`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(timeoutMs),
        body: JSON.stringify({
          sujet: String(query || cleanTitle).trim(),
          synthese_validee: cleanContent,
          tags: Array.isArray(tags) && tags.length > 0 ? tags : ["memoire_alfred", "auto_apprentissage"]
        })
      });
      if (!res.ok) {
        let detail = "";
        try {
          const errJson = await res.json();
          detail = errJson.detail || errJson.error || "";
        } catch (_) {}
        throw new Error(detail || `HTTP ${res.status}`);
      }
      gervais = { indexed: true, skipped: false, error: null };
    } catch (err) {
      gervais = { indexed: false, skipped: false, error: err.message };
      console.error("[ArchivePublisher] Indexation Gervais ignorée :", err.message);
    }
  }

  return {
    success: true,
    fileName,
    articlePath,
    archivesCsv: ARCHIVES_CSV,
    gervais
  };
}

module.exports = { publishResearchToArchive };

function clearDirectoryContents(dirPath) {
  if (!fs.existsSync(dirPath)) return 0;
  let removed = 0;
  for (const entry of fs.readdirSync(dirPath)) {
    const full = path.join(dirPath, entry);
    fs.rmSync(full, { recursive: true, force: true });
    removed += 1;
  }
  return removed;
}

function resetOptionalMemory() {
  ensureArchiveStorage();
  const memDir = path.join(__dirname, "documents", "memoire_alfred");
  fs.mkdirSync(memDir, { recursive: true });
  const alfredMemDir = path.join(DATA_DIR, "alfred_memory");
  fs.mkdirSync(alfredMemDir, { recursive: true });

  const cleared = {
    memoireSyntheses: clearDirectoryContents(memDir),
    alfredMemoryEntries: clearDirectoryContents(alfredMemDir),
    articleFiles: clearDirectoryContents(ARTICLES_DIR),
    archivesCsvReset: false,
    resetFiles: []
  };

  fs.writeFileSync(ARCHIVES_CSV, "", "utf8");
  cleared.archivesCsvReset = true;

  const resets = [
    { file: path.join(DATA_DIR, "threads.json"), content: "{}\n" },
    { file: path.join(DATA_DIR, "historique_chat.csv"), content: "" },
    { file: path.join(DATA_DIR, "messages.csv"), content: "" },
    { file: path.join(DATA_DIR, "alfred_activity.jsonl"), content: "" },
    { file: path.join(DATA_DIR, "curiosity_buffer.json"), content: "{}\n" },
    { file: path.join(DATA_DIR, "indexed_manifest.json"), content: "{}\n" }
  ];

  for (const item of resets) {
    if (fs.existsSync(item.file)) {
      fs.writeFileSync(item.file, item.content, "utf8");
      cleared.resetFiles.push(path.basename(item.file));
    }
  }

  return {
    success: true,
    cleared,
    timestamp: new Date().toISOString()
  };
}

module.exports.resetOptionalMemory = resetOptionalMemory;

function clearDirectoryContents(dirPath) {
  if (!fs.existsSync(dirPath)) return 0;
  let removed = 0;
  for (const entry of fs.readdirSync(dirPath)) {
    const full = path.join(dirPath, entry);
    fs.rmSync(full, { recursive: true, force: true });
    removed += 1;
  }
  return removed;
}

function resetOptionalMemory() {
  ensureArchiveStorage();
  const memDir = path.join(__dirname, "documents", "memoire_alfred");
  fs.mkdirSync(memDir, { recursive: true });
  const alfredMemDir = path.join(DATA_DIR, "alfred_memory");
  fs.mkdirSync(alfredMemDir, { recursive: true });

  const cleared = {
    memoireSyntheses: clearDirectoryContents(memDir),
    alfredMemoryEntries: clearDirectoryContents(alfredMemDir),
    articleFiles: clearDirectoryContents(ARTICLES_DIR),
    archivesCsvReset: false,
    resetFiles: []
  };

  fs.writeFileSync(ARCHIVES_CSV, "", "utf8");
  cleared.archivesCsvReset = true;

  const resets = [
    { file: path.join(DATA_DIR, "threads.json"), content: "{}\n" },
    { file: path.join(DATA_DIR, "historique_chat.csv"), content: "" },
    { file: path.join(DATA_DIR, "messages.csv"), content: "" },
    { file: path.join(DATA_DIR, "alfred_activity.jsonl"), content: "" },
    { file: path.join(DATA_DIR, "curiosity_buffer.json"), content: "{}\n" },
    { file: path.join(DATA_DIR, "indexed_manifest.json"), content: "{}\n" }
  ];

  for (const item of resets) {
    if (fs.existsSync(item.file)) {
      fs.writeFileSync(item.file, item.content, "utf8");
      cleared.resetFiles.push(path.basename(item.file));
    }
  }

  return {
    success: true,
    cleared,
    timestamp: new Date().toISOString()
  };
}

module.exports.resetOptionalMemory = resetOptionalMemory;
