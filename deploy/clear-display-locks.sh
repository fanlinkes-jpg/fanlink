#!/bin/sh
# Limpia locks/pids huérfanos de Xvfb, x11vnc y noVNC. Se puede sourcer o ejecutar.
# X_RUNTIME_DIR apunta al directorio de locks (por defecto /tmp), para las pruebas.

x_runtime_dir() {
  echo "${X_RUNTIME_DIR:-/tmp}"
}

x_lock_path() {
  echo "$(x_runtime_dir)/.X${1}-lock"
}

x_sock_path() {
  echo "$(x_runtime_dir)/.X11-unix/X${1}"
}

pid_of_file() {
  file=$1
  if [ ! -f "$file" ]; then
    return 0
  fi
  awk 'NR==1 {
    for (i = 1; i <= NF; i++) {
      if ($i ~ /^[0-9]+$/) { print $i; exit }
    }
  }' "$file"
}

process_alive() {
  pid=$1
  [ -n "$pid" ] || return 1
  kill -0 "$pid" 2>/dev/null
}

process_comm() {
  pid=$1
  if [ -r "/proc/$pid/comm" ]; then
    tr -d "\n\r" < "/proc/$pid/comm"
    return 0
  fi
  ps -p "$pid" -o comm= 2>/dev/null | awk '{ print $1 }'
}

process_cmdline() {
  pid=$1
  if [ -r "/proc/$pid/cmdline" ]; then
    tr "\0" " " < "/proc/$pid/cmdline"
  fi
}

process_exe_base() {
  pid=$1
  exe=$(readlink "/proc/$pid/exe" 2>/dev/null || true)
  [ -n "$exe" ] || return 0
  echo "${exe##*/}"
}

is_expected_process() {
  pid=$1
  expected=$2
  comm=$(process_comm "$pid")
  case "$comm" in
    "$expected") return 0 ;;
  esac
  case "$(process_exe_base "$pid")" in
    "$expected") return 0 ;;
  esac
  case "$(process_cmdline "$pid")" in
    *"$expected"*) return 0 ;;
  esac
  return 1
}

# Si el lock existe y su PID no está vivo o no es Xvfb, borra lock y socket.
clear_stale_x_locks() {
  display=${1:-99}
  lock=$(x_lock_path "$display")
  sock=$(x_sock_path "$display")
  if [ -e "$lock" ]; then
    pid=$(pid_of_file "$lock")
    if [ -n "$pid" ] && process_alive "$pid" && is_expected_process "$pid" Xvfb; then
      return 0
    fi
    echo "[entrypoint] quito lock huérfano de X${display}${pid:+ pid=$pid}"
    rm -f "$lock"
    rm -f "$sock"
    return 0
  fi
  if [ -e "$sock" ]; then
    echo "[entrypoint] quito socket huérfano de X${display}"
    rm -f "$sock"
  fi
}

# Si el pidfile existe y el proceso no está vivo o no es el esperado, lo borra.
clear_stale_pidfile() {
  file=$1
  expected=$2
  [ -f "$file" ] || return 0
  pid=$(pid_of_file "$file")
  if [ -n "$pid" ] && process_alive "$pid" && is_expected_process "$pid" "$expected"; then
    return 0
  fi
  echo "[entrypoint] quito pid huérfano de ${expected}${pid:+ pid=$pid}"
  rm -f "$file"
}

# Espera a que el display de Xvfb responda (socket, o xdpyinfo si está).
wait_for_x_display() {
  display=${1:-99}
  timeout=${2:-10}
  sock=$(x_sock_path "$display")
  n=0
  max=$((timeout * 5))
  if [ "$max" -lt 1 ]; then
    max=1
  fi
  real_display=0
  if [ "$(x_runtime_dir)" = "/tmp" ]; then
    real_display=1
  fi
  while [ "$n" -lt "$max" ]; do
    if [ "$real_display" -eq 1 ] && command -v xdpyinfo >/dev/null 2>&1; then
      if DISPLAY=":$display" xdpyinfo >/dev/null 2>&1; then
        return 0
      fi
    elif [ -S "$sock" ] || [ -e "$sock" ]; then
      return 0
    fi
    if [ "$real_display" -eq 1 ] && { [ -S "$sock" ] || [ -e "$sock" ]; } && ! command -v xdpyinfo >/dev/null 2>&1; then
      return 0
    fi
    n=$((n + 1))
    if [ "$n" -ge "$max" ]; then
      break
    fi
    sleep 0.2
  done
  echo "[entrypoint] Xvfb no respondió en :${display}"
  return 1
}

clear_display_leftovers() {
  display=${1:-99}
  run=$(x_runtime_dir)
  clear_stale_x_locks "$display"
  clear_stale_pidfile "$run/xvfb.pid" Xvfb
  clear_stale_pidfile "$run/x11vnc.pid" x11vnc
  clear_stale_pidfile "$run/novnc.pid" websockify
  clear_stale_pidfile "$run/websockify.pid" websockify
}

if [ "${0##*/}" = "clear-display-locks.sh" ]; then
  cmd=${1:-}
  if [ "$#" -gt 0 ]; then
    shift
  fi
  case "$cmd" in
    clear)
      clear_display_leftovers "${1:-99}"
      ;;
    wait)
      wait_for_x_display "${1:-99}" "${2:-10}"
      ;;
    x-locks)
      clear_stale_x_locks "${1:-99}"
      ;;
    pidfile)
      clear_stale_pidfile "$1" "$2"
      ;;
    *)
      echo "uso: clear-display-locks.sh clear [display] | wait [display] [segundos] | x-locks [display] | pidfile <fichero> <proceso>" >&2
      exit 2
      ;;
  esac
fi
