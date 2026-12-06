#!/bin/sh
# Copia diaria de Postgres y del volumen data. No imprime secretos.
# Destino: /opt/fanlink-backups/daily y /opt/fanlink-backups/weekly
set -eu
umask 077
export TZ=Europe/Madrid

COMPOSE_DIR="/opt/fanlink"
ROOT="/opt/fanlink-backups"
DAILY="${ROOT}/daily"
WEEKLY="${ROOT}/weekly"
LOG="${ROOT}/backup.log"
export FANLINK_COMPOSE_DIR="${COMPOSE_DIR}"
export BACKUP_DIR="${DAILY}"

mkdir -p "$DAILY" "$WEEKLY"
chmod 700 "$ROOT" "$DAILY" "$WEEKLY"
touch "$LOG"
chmod 600 "$LOG"

ts() { date "+%Y-%m-%d %H:%M:%S %Z"; }

echo "$(ts) inicio" >>"$LOG"

set +e
sh "${COMPOSE_DIR}/deploy/backup.sh" >>"$LOG" 2>&1
rc=$?
set -e
if [ "$rc" -ne 0 ]; then
  echo "$(ts) ERROR: backup.sh falló (código $rc)" >>"$LOG"
  exit "$rc"
fi

# Permisos: el tar lo escribe el contenedor alpine como root y puede quedar 644
newest=$(find "$DAILY" -mindepth 1 -maxdepth 1 -type d -printf "%T@ %p\n" 2>/dev/null | sort -nr | head -1 | cut -d" " -f2-)
if [ -n "${newest:-}" ]; then
  sudo chown -R fanlink:fanlink "$newest"
  chmod 700 "$newest"
  find "$newest" -type f -exec chmod 600 {} +
  dump_size=$(wc -c < "${newest}/fanlink.dump" 2>/dev/null || echo 0)
  data_size=$(wc -c < "${newest}/fanlink-data.tgz" 2>/dev/null || echo 0)
  echo "$(ts) listo dir=$(basename "$newest") dump_bytes=${dump_size} data_bytes=${data_size}" >>"$LOG"
fi

# Semanal: los domingo, o la primera vez si aún no hay semanal
dow=$(date +%u)
weekly_count=$(find "$WEEKLY" -mindepth 1 -maxdepth 1 -type d 2>/dev/null | wc -l)
if [ "$dow" = "7" ] || [ "$weekly_count" -eq 0 ]; then
  week=$(date +%Y-W%V)
  dest="${WEEKLY}/${week}"
  if [ -n "${newest:-}" ] && [ ! -d "$dest" ]; then
    cp -a "$newest" "$dest"
    sudo chown -R fanlink:fanlink "$dest"
    chmod 700 "$dest"
    find "$dest" -type f -exec chmod 600 {} +
    echo "$(ts) semanal copiada a ${week}" >>"$LOG"
  fi
  # Conservar las 4 semanales más recientes
  find "$WEEKLY" -mindepth 1 -maxdepth 1 -type d -printf "%T@ %p\n" 2>/dev/null \
    | sort -nr | tail -n +5 | cut -d" " -f2- | while IFS= read -r old; do
      [ -n "$old" ] || continue
      rm -rf "$old"
      echo "$(ts) semanal borrada $(basename "$old")" >>"$LOG"
    done
fi

echo "$(ts) fin" >>"$LOG"
