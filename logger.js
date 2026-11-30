const fs = require("fs");
const path = require("path");

const LOG_PATH = path.join(__dirname, "data", "alfred_activity.jsonl");
const MAX_ENTRIES = 400;

function logEvent(level, category, message, meta = null) {
    try {
        const dir = path.dirname(LOG_PATH);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        const entry = {
            ts: new Date().toISOString(),
            level: String(level || "INFO").toUpperCase(), // INFO, WARN, ERROR, TASK
            category: String(category || "SYSTEM"),
            message: String(message || ""),
            meta: meta || undefined
        };
        fs.appendFileSync(LOG_PATH, JSON.stringify(entry) + "\n", "utf8");

        // Rotation légère si le fichier dépasse ~200 Ko
        const stat = fs.statSync(LOG_PATH);
        if (stat.size > 200 * 1024) {
            const lines = fs.readFileSync(LOG_PATH, "utf8").trim().split("\n");
            fs.writeFileSync(LOG_PATH, lines.slice(-MAX_ENTRIES).join("\n") + "\n", "utf8");
        }
    } catch (_) {}
}

function getLogs({ level = null, limit = 80 } = {}) {
    try {
        if (!fs.existsSync(LOG_PATH)) return [];
        const lines = fs.readFileSync(LOG_PATH, "utf8").trim().split("\n").filter(Boolean);
        let parsed = lines.map(l => {
            try { return JSON.parse(l); } catch (_) { return null; }
        }).filter(Boolean).reverse();

        if (level && level !== "ALL") {
            parsed = parsed.filter(e => e.level === level.toUpperCase());
        }
        return parsed.slice(0, limit);
    } catch (_) {
        return [];
    }
}

function clearLogs() {
    try {
        if (fs.existsSync(LOG_PATH)) fs.writeFileSync(LOG_PATH, "", "utf8");
    } catch (_) {}
}

module.exports = { logEvent, getLogs, clearLogs };
