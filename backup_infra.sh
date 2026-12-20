#!/usr/bin/env bash
set -euo pipefail
umask 077

DEST_HOST="server"
DEST_DIR="~/backups/alfred"
STAMP="$(date +%Y%m%d_%H%M%S)"
WORK_DIR="${TMPDIR:-/tmp}/alfred_infra_${STAMP}"
ARCHIVE_NAME="alfred_infra_${STAMP}.tar.gz"
ARCHIVE_PATH="${TMPDIR:-/tmp}/${ARCHIVE_NAME}"

cleanup() {
  rm -rf "${WORK_DIR}" "${ARCHIVE_PATH}"
}
trap cleanup EXIT

mkdir -p "${WORK_DIR}/project" "${WORK_DIR}/system"

# 1. Code, scripts, configs du projet (sans node_modules, logs volumineux, temp ni SQLite à chaud)
tar -cf - \
  -C ~/blog \
  --exclude='node_modules' \
  --exclude='.git' \
  --exclude='.bak_archive' \
  --exclude='*.log' \
  --exclude='*.bak*' \
  --exclude='*.broken' \
  --exclude='*.sqlite' \
  --exclude='*.sqlite-wal' \
  --exclude='*.sqlite-shm' \
  --exclude='.trash_tmp' \
  --exclude='tmp' \
  --exclude='temp' \
  . | tar -xf - -C "${WORK_DIR}/project"

# 1b. Snapshot atomique WAL-safe de toutes les bases *.sqlite du projet
WORK_DIR="${WORK_DIR}" python3 - << 'PY'
import os, sqlite3
from pathlib import Path

blog = Path.home() / "blog"
out_root = Path(os.environ["WORK_DIR"]) / "project"
skip_dirs = {"node_modules", ".git", ".bak_archive", ".trash_tmp", "tmp", "temp"}

count = 0
for root, dirs, files in os.walk(blog):
    dirs[:] = [d for d in dirs if d not in skip_dirs]
    for fn in sorted(files):
        if not fn.endswith(".sqlite"):
            continue
        src_path = Path(root) / fn
        rel = src_path.relative_to(blog)
        dst_path = out_root / rel
        dst_path.parent.mkdir(parents=True, exist_ok=True)
        src_con = sqlite3.connect(str(src_path), timeout=10.0)
        dst_con = sqlite3.connect(str(dst_path))
        src_con.backup(dst_con)
        dst_con.close()
        src_con.close()
        count += 1
        print(f"Snapshot SQLite atomique : {rel}")
if count == 0:
    print("Snapshot SQLite : aucune base *.sqlite présente.")
PY

# 2. Inventaire système & paquets pour reproduire l'environnement
{
  echo "Date: $(date -Iseconds)"
  echo "Hostname: $(hostname)"
  echo "Kernel/OS: $(uname -a)"
  echo "Node: $(node -v 2>/dev/null || echo 'N/A')"
  echo "NPM: $(npm -v 2>/dev/null || echo 'N/A')"
  echo "Python: $(python3 --version 2>/dev/null || echo 'N/A')"
} > "${WORK_DIR}/system/env_info.txt"

command -v pkg >/dev/null 2>&1 && pkg list-installed > "${WORK_DIR}/system/termux_pkg.txt" 2>/dev/null || true
command -v dpkg >/dev/null 2>&1 && dpkg -l > "${WORK_DIR}/system/dpkg_list.txt" 2>/dev/null || true
command -v npm >/dev/null 2>&1 && npm list -g --depth=0 > "${WORK_DIR}/system/npm_global.txt" 2>/dev/null || true
command -v pip3 >/dev/null 2>&1 && pip3 list > "${WORK_DIR}/system/pip_list.txt" 2>/dev/null || true

# Configs externes Alfred & Termux (sans clés privées SSH ni identifiants de tunnel)
[ -d ~/.config/alfred ] && cp -a ~/.config/alfred "${WORK_DIR}/system/config_alfred" || true
[ -d ~/bin ] && cp -a ~/bin "${WORK_DIR}/system/bin" || true
[ -d ~/.termux ] && cp -a ~/.termux "${WORK_DIR}/system/termux_dir" || true
[ -f ~/.bashrc ] && cp -a ~/.bashrc "${WORK_DIR}/system/bashrc" || true
[ -f ~/alfred-node-start.sh ] && cp -a ~/alfred-node-start.sh "${WORK_DIR}/system/alfred-node-start.sh" || true

if [ -f ~/.pm2/dump.pm2 ]; then
  mkdir -p "${WORK_DIR}/system/pm2"
  cp -a ~/.pm2/dump.pm2 "${WORK_DIR}/system/pm2/dump.pm2"
fi

if [ -f ~/.cloudflared/config.yml ]; then
  mkdir -p "${WORK_DIR}/system/cloudflared"
  cp -a ~/.cloudflared/config.yml "${WORK_DIR}/system/cloudflared/config.yml"
fi

if [ -d ~/.ssh ]; then
  mkdir -p "${WORK_DIR}/system/ssh_dir"
  [ -f ~/.ssh/config ] && cp -a ~/.ssh/config "${WORK_DIR}/system/ssh_dir/" 2>/dev/null || true
  cp -a ~/.ssh/*.pub "${WORK_DIR}/system/ssh_dir/" 2>/dev/null || true
fi

# 3. Création de l'archive sécurisée (600) et transfert vers server:~/backups/alfred/
tar -czf "${ARCHIVE_PATH}" -C "${WORK_DIR}" .
chmod 600 "${ARCHIVE_PATH}"
ssh "${DEST_HOST}" "mkdir -p ${DEST_DIR} && chmod 700 ${DEST_DIR}"
scp "${ARCHIVE_PATH}" "${DEST_HOST}:${DEST_DIR}/${ARCHIVE_NAME}"
ssh "${DEST_HOST}" "chmod 600 ${DEST_DIR}/${ARCHIVE_NAME}"

echo "Sauvegarde envoyée vers ${DEST_HOST}:${DEST_DIR}/${ARCHIVE_NAME} (mode 600)"

# 4. Exportation du projet vers GitHub (origin)
if command -v git >/dev/null 2>&1 && git -C ~/blog rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  if git -C ~/blog remote get-url origin >/dev/null 2>&1; then
    if git -C ~/blog diff --quiet && git -C ~/blog diff --cached --quiet && [ -z "$(git -C ~/blog status --porcelain)" ]; then
      echo "GitHub : aucun changement local à exporter."
    else
      git -C ~/blog add -A
      if ! git -C ~/blog diff --cached --quiet; then
        git -C ~/blog commit -m "Backup infra ${STAMP}"
      fi
      git -C ~/blog push -u origin main
      echo "Projet exporté vers GitHub (origin/main)."
    fi
  else
    echo "GitHub : remote origin non configuré, export ignoré."
  fi
fi
