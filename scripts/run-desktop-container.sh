#!/usr/bin/env bash
# Build a native Linux package into an interactive, disposable review desktop.
set -euo pipefail
if (( $# != 2 )); then
  echo "Usage: $0 INSTALLER.deb VNC_PASSWORD_FILE" >&2
  exit 2
fi
package=$(realpath "$1")
password_file=$(realpath "$2")
root=$(cd "$(dirname "$0")/.." && pwd)
image=${ALPHAGSM_REVIEW_IMAGE:-alphagsm-desktop-review:local}
context=$(mktemp -d)
trap 'rm -rf "$context"' EXIT
cp "$package" "$context/desktop.deb"
cp "$root/docker/desktop/"{Dockerfile,entrypoint.sh} "$context/"
cp "$root/LICENSE" "$root/NOTICE" "$root/docs/legal/third-party-images.md" "$context/"
docker build -t "$image" "$context"
docker volume create "${ALPHAGSM_REVIEW_VOLUME:-alphagsm-desktop-review}" >/dev/null
echo "Open http://127.0.0.1:${ALPHAGSM_REVIEW_PORT:-6080}/vnc.html"
docker run --rm --name "${ALPHAGSM_REVIEW_CONTAINER:-alphagsm-desktop-review}" \
  -p "127.0.0.1:${ALPHAGSM_REVIEW_PORT:-6080}:6080" \
  --mount "type=bind,source=$password_file,target=/run/secrets/vnc-password,readonly" \
  --mount "type=volume,source=${ALPHAGSM_REVIEW_VOLUME:-alphagsm-desktop-review},target=/home/operator" \
  --shm-size=512m "$image"
