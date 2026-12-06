#!/bin/sh
# Copia fuera del servidor, CIFRADA con restic, al Storage Box (SFTP, puerto 23, ruta restic-fanlink/).
# No imprime secretos. Clave SSH: /root/.ssh/storagebox_ed25519. Contraseña del repo: /root/.restic/fanlink-offsite.pass (600).
# Nunca sube .env* ni fanlink-env* (las copias del .env viven en /root/fanlink-env-backups).
# El rsync antiguo (sin cifrar) queda DESACTIVADO (LEGACY_RSYNC=0). Lo que ya había en backups/ del Storage Box
# no se borra aquí: lo decide el dueño. Un rsync --delete al home borraría .ssh/authorized_keys.
# Política: 7 diarias y 4 semanales (forget --prune). Los domingos: restic check (estructura + 5 % de los datos).
set -eu
umask 077
export TZ=Europe/Madrid

CREDS=/opt/fanlink-ops/storagebox
LOG=/opt/fanlink-ops/backup-offsite.log
SRC=/opt/fanlink-backups
LOCK=/opt/fanlink-ops/backup.lock
LEGACY_RSYNC=0
RESTIC_REPO_PATH=restic-fanlink
export RESTIC_PASSWORD_FILE=/root/.restic/fanlink-offsite.pass

ts() { date "+%Y-%m-%d %H:%M:%S %Z"; }

touch "$LOG"
chmod 600 "$LOG"

# Extraer solo campos de conexión (nunca escribe el password al log)
HOST=$(awk -F= '/^HOST=/{print $2; exit}' "$CREDS")
USER=$(awk -F= '/^USER=/{print $2; exit}' "$CREDS")
PORT=$(awk -F= '/^PORT=/{print $2; exit}' "$CREDS")
KEY=$(awk -F= '/^KEY=/{print $2; exit}' "$CREDS")
PORT=${PORT:-23}
KEY=${KEY:-/root/.ssh/storagebox_ed25519}

if [ -z "$HOST" ] || [ -z "$USER" ] || [ ! -r "$KEY" ] || [ ! -r "$RESTIC_PASSWORD_FILE" ]; then
  echo "$(ts) ERROR: faltan HOST/USER, la clave SSH o la contraseña de restic" >>"$LOG"
  exit 1
fi

# Evitar solaparse con la copia local
exec 9>"$LOCK"
if ! flock -w 7200 9; then
  echo "$(ts) ERROR: no se pudo tomar el lock" >>"$LOG"
  exit 1
fi

echo "$(ts) inicio restic ${RESTIC_REPO_PATH}/" >>"$LOG"

# Si el DNS aún no está, reintentar un poco (TTL/neg-cache cortos)
i=1
while [ "$i" -le 8 ]; do
  if getent hosts "$HOST" >/dev/null 2>&1; then
    break
  fi
  echo "$(ts) DNS pendiente de $HOST, reintento $i" >>"$LOG"
  i=$((i + 1))
  sleep 15
done
if ! getent hosts "$HOST" >/dev/null 2>&1; then
  echo "$(ts) ERROR: no resuelve $HOST" >>"$LOG"
  exit 2
fi

SSH_OPTS="-p ${PORT} -i ${KEY} -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=30"
SFTP_CMD="ssh ${SSH_OPTS} ${USER}@${HOST} -s sftp"
rs() { restic -r "sftp:${USER}@${HOST}:${RESTIC_REPO_PATH}" -o sftp.command="$SFTP_CMD" "$@"; }

run() { # descripcion, comando...
  desc=$1; shift
  set +e
  "$@" >>"$LOG" 2>&1
  rc=$?
  set -e
  if [ "$rc" -ne 0 ]; then
    echo "$(ts) ERROR: ${desc} código ${rc}" >>"$LOG"
    exit "$rc"
  fi
}

# 1) Copia cifrada. Mismos ficheros que antes (todo /opt/fanlink-backups) salvo .env* y fanlink-env*.
run "restic backup" rs backup "$SRC" \
  --exclude 'fanlink-env*' --exclude '.env*' \
  --tag offsite --host fanlink-crm-1 --one-file-system

# 2) Retención: 7 diarias y 4 semanales
run "restic forget --prune" rs forget --tag offsite --group-by host,tags \
  --keep-daily 7 --keep-weekly 4 --prune

# 3) Domingos: comprobación del repositorio
if [ "$(date +%u)" = "7" ]; then
  run "restic check" rs check --read-data-subset=5%
  echo "$(ts) restic check correcto" >>"$LOG"
fi

# 4) Rsync antiguo (sin cifrar): DESACTIVADO. No borra nada en remoto.
if [ "$LEGACY_RSYNC" = "1" ]; then
  RSH="ssh ${SSH_OPTS}"
  set +e
  rsync -a --delete --exclude="fanlink-env*" --exclude=".env*" --exclude="restic-fanlink" --numeric-ids --timeout=600 -e "$RSH" "${SRC}/" "${USER}@${HOST}:backups/" >>"$LOG" 2>&1
  set -e
fi

echo "$(ts) fin" >>"$LOG"
