#!/bin/sh
set -eu
# Pantalla virtual para Conectar/Reconectar. Si ya hay DISPLAY (raro en el VPS), se respeta.
if command -v Xvfb >/dev/null 2>&1; then
  if ! pgrep -x Xvfb >/dev/null 2>&1; then
    Xvfb :99 -screen 0 1440x900x24 -ac +extension RANDR >/tmp/xvfb.log 2>&1 &
  fi
  export DISPLAY="${DISPLAY:-:99}"
  if command -v x11vnc >/dev/null 2>&1 && ! pgrep -x x11vnc >/dev/null 2>&1; then
    x11vnc -display :99 -rfbport 5900 -localhost -forever -shared -nopw >/tmp/x11vnc.log 2>&1 &
  fi
  if command -v websockify >/dev/null 2>&1 && ! pgrep -f websockify >/dev/null 2>&1; then
    WEB=/usr/share/novnc
    if [ -d "$WEB" ]; then
      websockify --web "$WEB" 6080 127.0.0.1:5900 >/tmp/novnc.log 2>&1 &
    fi
  fi
fi

echo "[entrypoint] aplicando migraciones…"
node scripts/migrate.mjs
echo "[entrypoint] arrancando node .output/server/index.mjs"
exec node .output/server/index.mjs
