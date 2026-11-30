#!/usr/bin/env bash
MODE="text"
if [ "${1:-}" = "--json" ]; then
  MODE="json"
  shift
fi

QUERY="${1:-intelligence artificielle}"
ENCODED=$(node -e 'console.log(encodeURIComponent(process.argv[1]))' "$QUERY")
XML=$(curl -L -s -m 10 -A "Mozilla/5.0" \
  "https://news.google.com/rss/search?q=${ENCODED}&hl=fr-CA&gl=CA&ceid=CA:fr")

node -e '
const fs = require("fs");
const xml = fs.readFileSync(0, "utf8");
const mode = process.argv[1];
const decode = (s) => String(s || "")
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
  .replace(/&lt;/g, "<")
  .replace(/&gt;/g, ">")
  .replace(/&quot;/g, "\"")
  .replace(/&#39;|&apos;/g, "\x27")
  .replace(/&amp;/g, "&")
  .replace(/<[^>]+>/g, " ")
  .replace(/\s+/g, " ")
  .trim();

const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)]
  .slice(0, 6)
  .map(m => {
    const block = m[1];
    const rawTitle = decode((block.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1]);
    const link = decode((block.match(/<link[^>]*>([\s\S]*?)<\/link>/i) || [])[1]) || "#";
    const desc = decode((block.match(/<description[^>]*>([\s\S]*?)<\/description>/i) || [])[1]);
    const idx = rawTitle.lastIndexOf(" - ");
    const title = idx > 0 ? rawTitle.slice(0, idx).trim() : rawTitle;
    const source = idx > 0 ? rawTitle.slice(idx + 3).trim() : "Google Actualités";
    const cleanDesc = desc && desc !== title && !desc.startsWith(title) ? desc : `Source : ${source}`;
    return { title, source, url: link, imageUrl: "", description: cleanDesc };
  });

if (mode === "json") {
  console.log(JSON.stringify(items));
} else {
  for (const it of items) console.log(`${it.title} - ${it.source}`);
}
' "$MODE" <<< "$XML"
