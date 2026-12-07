#!/usr/bin/env bash
# Exercise release files on their native CPU without installing anything on the host.
set -euo pipefail

if [[ ${1:-} == --display ]]; then
  shift
  # D-Bus activation inherits its environment at startup. A new bus with the
  # workstation runtime dir can still find that desktop's existing keyring.
  session=$(mktemp -d)
  cleanup_session() {
    # The document portal can release its FUSE mount after D-Bus has exited.
    for attempt in {1..20}; do
      if ! mountpoint -q -- "$session/runtime/doc" && rm -rf --one-file-system -- "$session"; then
        return 0
      fi
      sleep 0.25
    done
    echo "Could not remove the private desktop session at $session" >&2
    return 1
  }
  trap cleanup_session EXIT
  mkdir -m 700 "$session/home" "$session/runtime"
  HOME="$session/home" XDG_RUNTIME_DIR="$session/runtime" \
    xvfb-run -a -s '-screen 0 1440x1000x24 -nolisten tcp' dbus-run-session -- \
    python3 "$(dirname "$0")/linux_release_gui.py" "$@"
  exit
fi

if [[ ${1:-} == --container ]]; then
  shift
  format=$1 target=$2 archive=$3
  binary=/usr/bin/alphagsm-desktop
  case "$format" in
    deb)
      export DEBIAN_FRONTEND=noninteractive
      apt-get update
      apt-get install -y --no-install-recommends python3 xvfb xauth xdotool imagemagick \
        tesseract-ocr tesseract-ocr-eng dbus-daemon fonts-dejavu-core passwd util-linux "$archive"
      package=$(dpkg-deb -f "$archive" Package)
      [[ $(dpkg-deb -f "$archive" Architecture) == "$(dpkg --print-architecture)" ]]
      [[ $(dpkg-deb -f "$archive" Version) == "$(dpkg-query -W -f='${Version}' "$package")" ]]
      dpkg-query -L "$package" | grep -Fx "$binary"
      ;;
    rpm)
      dnf -y install python3 xorg-x11-server-Xvfb xorg-x11-xauth xdotool ImageMagick \
        tesseract tesseract-langpack-eng dbus-daemon dejavu-sans-fonts shadow-utils util-linux "$archive"
      [[ $(rpm -qp --queryformat '%{ARCH}' "$archive") == "$(uname -m)" ]]
      [[ $(rpm -qf --queryformat '%{NEVRA}' "$binary") == "$(rpm -qp --queryformat '%{NEVRA}' "$archive")" ]]
      ;;
    *) echo "Unsupported installed package: $format" >&2; exit 2 ;;
  esac
  useradd --create-home launchcheck
  if ! runuser -u launchcheck -- bash "$0" --display "$format" "$archive" "$target" /home/launchcheck/evidence; then
    failed="/home/launchcheck/evidence/$format.failed.png"
    if [[ -f $failed ]]; then cp "$failed" /evidence/; fi
    exit 1
  fi
  cp /home/launchcheck/evidence/"$format".{json,png} /evidence/
  exit
fi

if (( $# != 3 )); then
  echo "Usage: $0 BUNDLE_DIR linux-{x86_64,aarch64} EVIDENCE_DIR" >&2
  exit 2
fi
bundle=$(realpath "$1")
target=$2
[[ $target == "linux-$(uname -m)" ]] || { echo "Expected a native runner for $target" >&2; exit 2; }
mkdir -p "$3"
evidence=$(realpath "$3")
probe=$(cd "$(dirname "$0")" && pwd)
shopt -s nullglob
for format in deb rpm appimage; do
  case "$format" in
    deb) packages=("$bundle"/deb/*.deb); image=ubuntu:24.04 ;;
    rpm) packages=("$bundle"/rpm/*.rpm); image=fedora:44 ;;
    appimage) packages=("$bundle"/appimage/*.AppImage) ;;
  esac
  if (( ${#packages[@]} != 1 )); then
    echo "Expected exactly one $format release file, found ${#packages[@]}" >&2; exit 1
  fi
  archive=${packages[0]}
  [[ ! -e "$evidence/$format.json" && ! -e "$evidence/$format.png" ]] || {
    echo "Use fresh evidence paths for $format" >&2; exit 2
  }
  if [[ $format == appimage ]]; then
    chmod u+x "$archive"
    bash "$0" --display "$format" "$archive" "$target" "$evidence"
  else
    package_path="/package/${archive##*/}"
    docker run --rm --mount "type=bind,source=$archive,target=$package_path,readonly" \
      --mount "type=bind,source=$probe,target=/probe,readonly" \
      --mount "type=bind,source=$evidence,target=/evidence" \
      "$image" bash /probe/linux-release-startup.sh --container "$format" "$target" "$package_path"
  fi
done
