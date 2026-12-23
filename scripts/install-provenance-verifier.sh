#!/usr/bin/env bash
# GitHub hosted Linux x64 release/contract jobs only; not an end-user dependency.
set -euo pipefail
version=2.83.2
checksum=ca6e7641214fbd0e21429cec4b64a7ba626fd946d8f9d6d191467545b092015e
# Hash reviewed from cli/cli's published gh_2.83.2_checksums.txt.
tool_dir="$(mktemp -d "$RUNNER_TEMP/alphagsm-gh.XXXXXX")"
archive="$tool_dir/gh.tar.gz"
curl --proto '=https' --tlsv1.2 --fail --location --retry 3 \
  --output "$archive" "https://github.com/cli/cli/releases/download/v${version}/gh_${version}_linux_amd64.tar.gz"
printf '%s  %s\n' "$checksum" "$archive" | sha256sum --check --strict -
tar -xzf "$archive" -C "$tool_dir" "gh_${version}_linux_amd64/bin/gh"
printf '%s\n' "$tool_dir/gh_${version}_linux_amd64/bin" >> "$GITHUB_PATH"
