#!/usr/bin/env bash
set -euo pipefail
if [[ $(id -u) == 0 ]]; then
  install -d -o operator -g operator /home/operator/.local/share
  install -d -m 700 -o operator -g operator /run/desktop
  chown operator:operator /home/operator
  install -m 600 -o operator -g operator /run/secrets/vnc-password /run/desktop/password
  exec gosu operator "$0"
fi

export HOME=/home/operator DISPLAY=:99
export XDG_RUNTIME_DIR=/run/desktop
export WEBKIT_DISABLE_DMABUF_RENDERER=1 LIBGL_ALWAYS_SOFTWARE=1
password=$(cat /run/desktop/password)
if (( ${#password} < 8 )); then
  echo "The VNC password must contain at least eight characters." >&2
  exit 2
fi
x11vnc -storepasswd "$password" /run/desktop/vnc-auth >/dev/null
unset password
rm /run/desktop/password
children=()
cleanup() {
  [[ -z ${dbus_pid:-} ]] || kill "$dbus_pid" 2>/dev/null || true
  if (( ${#children[@]} )); then
    kill "${children[@]}" 2>/dev/null || true
    wait "${children[@]}" 2>/dev/null || true
  fi
}
trap cleanup EXIT
trap 'exit 0' TERM INT
Xvfb "$DISPLAY" -screen 0 1440x960x24 -nolisten tcp -noreset &
children+=("$!")
for attempt in {1..100}; do
  [[ -S /tmp/.X11-unix/X99 ]] && break
  sleep .1
done
eval "$(dbus-launch --sh-syntax)"
dbus_pid=$DBUS_SESSION_BUS_PID
openbox >/tmp/openbox.log 2>&1 &
children+=("$!")
x11vnc -display "$DISPLAY" -localhost -rfbport 5900 -rfbauth /run/desktop/vnc-auth -forever -shared >/tmp/vnc.log 2>&1 &
children+=("$!")
websockify --web=/usr/share/novnc 6080 localhost:5900 >/tmp/viewer.log 2>&1 &
children+=("$!")
alphagsm-desktop &
children+=("$!")
wait -n "${children[@]}"
