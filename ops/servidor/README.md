# Operación del servidor CRM Fanlink

Scripts de copias, monitorización y medición usados en el box del bot Servidor CRM Fanlink. No es código de la aplicación.

Rama `ops/servidor-scripts`, sobre `main` `8b0b19b`. No fusionar en `main` ni desplegar desde aquí sin OK del dueño.

Los secretos no van en este directorio: se leen de variables de entorno o de ficheros en el servidor (`/opt/fanlink-ops/*`, `/root/.restic/`, `/root/.ssh/`). No imprimir esos ficheros ni el `.env`.

El volcado PGlite→Postgres canónico está en `deploy/pglite-to-postgres.mjs` de `main`. La copia local más antigua no se incluye aquí.

## backup/

- `backup-nightly.sh` — copia local (pg_dump y volumen data). En el servidor: `/opt/fanlink-ops/backup-nightly.sh`, cron 03:15 Europe/Madrid.
- `backup-offsite.sh` — copia cifrada con restic al Storage Box. Credenciales en `/opt/fanlink-ops/storagebox` y contraseña de restic en fichero 600. El rsync antiguo sin cifrar queda desactivado.

## setup/

- `kuma-setup.cjs` — alta de monitores de Uptime Kuma. Usuario y contraseña por stdin (`KEY=VALUE`), nunca se imprimen.
- `install-mac-session-key.py` — sustituye `FANLINK_SESSION_KEY` en `/opt/fanlink/.env` desde un fichero 600 de origen. No lleva la clave.
- `write-decodo-proxies.mjs` — escribe proxies de cuenta cifrados. Usuario, contraseña y clave de sesión salen del entorno.

Uptime Kuma (`fanlink-kuma-1`, perfil `observability`) solo escucha en `127.0.0.1:3001`. Acceso: `ssh -L 3001:127.0.0.1:3001 fanlink-crm-1`. Credenciales en `/opt/fanlink-ops/kuma-admin` (600). Arranque seguro: `docker compose --profile observability up -d --no-deps --no-recreate kuma`.

## monitor/

- `medir-latencia.mjs` — medición de latencia.
- `vigilar.sh` — vigilancia puntual de registros de la app (filtra cookies, tokens y contraseñas).

## medidas/

Guiones de un solo uso, pensados para ejecutarse en el servidor (no incluyen volcados ni salidas).

- `deploy-6a39b18/` — comprobaciones tras el despliegue de `6a39b18`.
- `medidas-1945/` — mediciones del 5 dic 2026 (cola, proxy, registros).
- `diag-lentitud/` — diagnóstico de lentitud (solo scripts; las salidas `out-*.txt` no se suben).
- `pgtune/` — lectura de parámetros de Postgres.
- `perf-diag-measure/` — medición de tiempos de la API/app.
