#!/bin/sh
set -eu
# Si arrancamos como root, ajustamos el volumen data y bajamos a pwuser
# (Chrome con sandbox, Node). Un volumen ya existente de root quedaría
# ilegible para pwuser si no se hace este chown.
if [ "$(id -u)" = "0" ]; then
  mkdir -p /app/data/profiles /app/data/sessions /app/data/proxies
  chown -R pwuser:pwuser /app/data
  chmod 700 /app/data/profiles /app/data/sessions /app/data/proxies
  # setpriv no cambia HOME: quedaría HOME=/root, que pwuser no puede escribir, y
  # Chrome pierde crashpad ("--database is required"), NSS y la caché de fuentes.
  # docker compose exec -u pwuser sí pone HOME=/home/pwuser: igualamos los dos.
  PW_HOME=$(getent passwd pwuser | cut -d: -f6)
  PW_HOME=${PW_HOME:-/home/pwuser}
  mkdir -p "$PW_HOME"
  chown pwuser:pwuser "$PW_HOME"
  exec env HOME="$PW_HOME" USER=pwuser LOGNAME=pwuser \
    setpriv --reuid=pwuser --regid=pwuser --init-groups --inh-caps=-all -- "$0" "$@"
fi

# Pantalla virtual para Conectar/Reconectar y el supervisor 24/7.
# Si ya hay DISPLAY (raro en el VPS), se respeta al exportar, pero el
# display :99 sigue siendo el de Xvfb en el contenedor.
HERE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
# shellcheck disable=SC1091
. "$HERE/clear-display-locks.sh"

if command -v Xvfb >/dev/null 2>&1; then
  clear_display_leftovers 99
  if ! pgrep -x Xvfb >/dev/null 2>&1; then
    Xvfb :99 -screen 0 1920x1080x24 -ac +extension RANDR >/tmp/xvfb.log 2>&1 &
    echo $! > /tmp/xvfb.pid
  fi
  export DISPLAY="${DISPLAY:-:99}"
  if ! wait_for_x_display 99 10; then
    echo "[entrypoint] no arranco la app: Xvfb no está listo en :99"
    exit 1
  fi
  if command -v x11vnc >/dev/null 2>&1 && ! pgrep -x x11vnc >/dev/null 2>&1; then
    x11vnc -display :99 -rfbport 5900 -localhost -forever -shared -nopw >/tmp/x11vnc.log 2>&1 &
    echo $! > /tmp/x11vnc.pid
  fi
  if command -v websockify >/dev/null 2>&1 && ! pgrep -f "[w]ebsockify" >/dev/null 2>&1; then
    WEB=/usr/share/novnc
    if [ -d "$WEB" ]; then
      websockify --web "$WEB" 6080 127.0.0.1:5900 >/tmp/novnc.log 2>&1 &
      echo $! > /tmp/novnc.pid
    fi
  fi
fi

echo "[entrypoint] aplicando migraciones…"
node scripts/migrate.mjs
echo "[entrypoint] arrancando node .output/server/index.mjs"
exec node .output/server/index.mjs
