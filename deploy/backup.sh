#!/bin/sh
# Backup diario: pg_dump de Postgres + tar del volumen data (profiles, sessions, proxies).
# Uso en el host, desde el directorio del compose (o FANLINK_COMPOSE_DIR).
# Probar la restauración en un proyecto aparte antes de confiar en él.
#
# Códigos: 2 = el volumen no existe; 3 = la copia ha salido vacía.
# Otras fallos (docker, pg_dump) salen con el código del comando.
set -eu
umask 077

COMPOSE_DIR="${FANLINK_COMPOSE_DIR:-/opt/fanlink}"
DEST_ROOT="${BACKUP_DIR:-/var/backups/fanlink}"

require_volume() {
  vol=$1
  if [ -z "$vol" ] || ! docker volume inspect "$vol" >/dev/null 2>&1; then
    echo "backup: el volumen ${vol:-?} no existe. ¿Está el compose en $COMPOSE_DIR y se ha creado fanlink-data?" >&2
    return 2
  fi
}

require_nonempty() {
  file=$1
  label=$2
  if [ ! -s "$file" ]; then
    echo "backup: la copia de ${label} ha salido vacía ($file)" >&2
    return 3
  fi
}

# Nombre fijo del volumen (docker-compose.yml, volumes.fanlink-data.name): no
# depende de la carpeta del compose ni de -p. FANLINK_DATA_VOLUME lo cambia.
DATA_VOLUME="${FANLINK_DATA_VOLUME:-fanlink_fanlink-data}"

resolve_data_volume() {
  app_id=$(docker compose ps -q app 2>/dev/null || true)
  if [ -n "$app_id" ]; then
    vol=$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/app/data"}}{{.Name}}{{end}}{{end}}' "$app_id" 2>/dev/null || true)
    if [ -n "$vol" ]; then
      echo "$vol"
      return 0
    fi
  fi
  echo "$DATA_VOLUME"
}

# Se puede sourcer para las pruebas; el CLI solo corre al ejecutarlo.
if [ "${0##*/}" = "backup.sh" ]; then
  mkdir -p "$DEST_ROOT"
  chmod 700 "$DEST_ROOT"
  STAMP="$(TZ=Europe/Madrid date +%Y%m%d-%H%M)"
  DEST="${DEST_ROOT}/${STAMP}"
  mkdir -p "$DEST"
  chmod 700 "$DEST"

  cd "$COMPOSE_DIR"
  VOL="$(resolve_data_volume)"
  require_volume "$VOL"

  docker compose exec -T postgres pg_dump -U "${POSTGRES_USER:-fanlink}" -d "${POSTGRES_DB:-fanlink}" -Fc > "${DEST}/fanlink.dump"
  require_nonempty "${DEST}/fanlink.dump" "Postgres"

  docker run --rm -v "${VOL}:/data:ro" -v "${DEST}:/backup" alpine \
    tar czf /backup/fanlink-data.tgz --exclude=backups -C /data .
  require_nonempty "${DEST}/fanlink-data.tgz" "volumen data"

  # Retención de estas copias diarias del host: 7 días (por fecha).
  # Las copias de un borrado de creadora viven en el volumen, en data/backups
  # (cuenta-<id>-<fecha Europe/Madrid>), y no entran en este tar. Allí se
  # conservan 30 días o las 30 más recientes, lo que cubra más.
  find "$DEST_ROOT" -mindepth 1 -maxdepth 1 -type d -mtime +7 -exec rm -rf {} +

  echo "backup listo: $DEST"
fi
