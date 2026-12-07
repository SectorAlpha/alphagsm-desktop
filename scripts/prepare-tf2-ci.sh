#!/usr/bin/env bash
set -euo pipefail

# These removals are permitted only for an explicit real-game dispatch on an
# ephemeral GitHub-hosted Ubuntu x64 VM. Never run them on a developer machine
# or a self-hosted runner. No game binaries enter artifacts or native caches.
if [[ "${GITHUB_ACTIONS:-}" != true || "${RUNNER_ENVIRONMENT:-}" != github-hosted \
   || "${RUNNER_OS:-}" != Linux || "${RUNNER_ARCH:-}" != X64 \
   || "${GITHUB_EVENT_NAME:-}" != workflow_dispatch || "${ALPHAGSM_REAL_TF2_TEST:-}" != 1 ]]; then
  echo 'Real TF2 runner preparation requires an explicit dispatch on hosted Linux x64.' >&2
  exit 1
fi
source /etc/os-release
if [[ "$ID" != ubuntu || "$VERSION_ID" != 24.04 || "$(uname -m)" != x86_64 ]]; then
  echo 'This cleanup is limited to the pinned Ubuntu 24.04 x64 runner image.' >&2
  exit 1
fi

mode="${1:-}"
if [[ "$mode" != prepare && "$mode" != check ]]; then
  echo 'Usage: prepare-tf2-ci.sh prepare|check' >&2
  exit 1
fi
runner_temporary="$(realpath -e -- "$RUNNER_TEMP")"
test_root="$(realpath -m -- "$ALPHAGSM_GAME_TEST_ROOT")"
if [[ "$test_root" != "$runner_temporary/"* ]]; then
  echo 'The real game test directory must be inside this runner temporary directory.' >&2
  exit 1
fi
mkdir -p -- "$test_root"
record_storage() {
  TF2_STORAGE_PHASE="$1" python3 - <<'PY'
import json, os, pathlib, shutil
report = pathlib.Path(os.environ["TF2_CI_STORAGE_REPORT"])
measurements = json.loads(report.read_text()) if report.exists() else {"measurements": []}
space = shutil.disk_usage(os.environ["ALPHAGSM_GAME_TEST_ROOT"])
measurements["measurements"].append({"phase": os.environ["TF2_STORAGE_PHASE"], "freeBytes": space.free, "totalBytes": space.total})
report.write_text(json.dumps(measurements, indent=2) + "\n")
print(f'{os.environ["TF2_STORAGE_PHASE"]}: {space.free / 1024**3:.2f} GiB free')
if os.environ["TF2_STORAGE_PHASE"] == "before-real-tf2" and space.free <= 40 * 1024**3:
    raise SystemExit("The hosted runner cannot meet the unchanged >40 GiB TF2 acceptance budget after allowed cleanup. No game download was started.")
PY
}

if [[ "$mode" == prepare ]]; then
  record_storage before-allowed-cleanup
  # Fixed preinstalled toolchains, unused by this Rust/Node/Python desktop job.
  # Do not expand this list to home directories, the workspace or OS libraries.
  for toolchain in /usr/local/lib/android /usr/share/dotnet /opt/ghc /usr/local/.ghcup /opt/hostedtoolcache/CodeQL; do
    if [[ -e "$toolchain" || -L "$toolchain" ]]; then
      sudo rm -rf --one-file-system -- "$toolchain"
    fi
  done
  # Ubuntu's AMD64 compatibility packages provide the 32-bit libraries required
  # by Valve's Linux SteamCMD. AlphaGSM downloads SteamCMD from Valve itself;
  # no distribution Steam package or account credentials are installed here.
  sudo apt-get update
  sudo apt-get install -y --no-install-recommends lib32gcc-s1 lib32stdc++6
  record_storage after-allowed-cleanup
else
  record_storage before-real-tf2
fi
