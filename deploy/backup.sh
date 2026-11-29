#!/bin/sh
# Backup diario: pg_dump de Postgres + tar del volumen data (profiles, sessions, proxies).
# Uso en el host, desde el directorio del compose (o FANLINK_COMPOSE_DIR).
# Probar la restauración en un proyecto aparte antes de confiar en él.
set -eu
COMPOSE_DIR="${FANLINK_COMPOSE_DIR:-/opt/fanlink}"
DEST_ROOT="${BACKUP_DIR:-/var/backups/fanlink}"
STAMP="$(TZ=Europe/Madrid date +%Y%m%d-%H%M)"
DEST="${DEST_ROOT}/${STAMP}"
mkdir -p "$DEST"

cd "$COMPOSE_DIR"
docker compose exec -T postgres pg_dump -U "${POSTGRES_USER:-fanlink}" -d "${POSTGRES_DB:-fanlink}" -Fc > "${DEST}/fanlink.dump"

PROJECT="$(basename "$(pwd)")"
VOL="${PROJECT}_fanlink-data"
docker run --rm -v "${VOL}:/data:ro" -v "${DEST}:/backup" alpine \
  tar czf /backup/fanlink-data.tgz -C /data .

# Retención: 7 diarios (por fecha). Ajustar si se añaden copias semanales a otro sitio.
find "$DEST_ROOT" -mindepth 1 -maxdepth 1 -type d -mtime +7 -exec rm -rf {} +

echo "backup listo: $DEST"
