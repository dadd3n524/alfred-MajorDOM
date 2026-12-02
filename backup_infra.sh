#!/usr/bin/env bash
set -euo pipefail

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

# 1. Code, scripts, configs du projet (sans node_modules, logs volumineux ou fichiers temp)
tar -cf - \
  -C ~/blog \
  --exclude='node_modules' \
  --exclude='.git' \
  --exclude='.bak_archive' \
  --exclude='*.log' \
  --exclude='*.bak*' \
  --exclude='*.broken' \
  --exclude='.trash_tmp' \
  --exclude='tmp' \
  --exclude='temp' \
  . | tar -xf - -C "${WORK_DIR}/project"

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

# Configs SSH / Termux utiles si présentes (sans clés privées SSH)
if [ -d ~/.ssh ]; then
  mkdir -p "${WORK_DIR}/system/ssh_dir"
  [ -f ~/.ssh/config ] && cp -a ~/.ssh/config "${WORK_DIR}/system/ssh_dir/" 2>/dev/null || true
  cp -a ~/.ssh/*.pub "${WORK_DIR}/system/ssh_dir/" 2>/dev/null || true
fi
[ -d ~/.termux ] && cp -a ~/.termux "${WORK_DIR}/system/termux_dir" 2>/dev/null || true

# 3. Création de l'archive et transfert vers server:~/backups/alfred/
tar -czf "${ARCHIVE_PATH}" -C "${WORK_DIR}" .
ssh "${DEST_HOST}" "mkdir -p ${DEST_DIR}"
scp "${ARCHIVE_PATH}" "${DEST_HOST}:${DEST_DIR}/${ARCHIVE_NAME}"

echo "Sauvegarde envoyée vers ${DEST_HOST}:${DEST_DIR}/${ARCHIVE_NAME}"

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
