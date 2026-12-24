#!/usr/bin/env python3
"""Collect unsigned preview installers and describe them in PREVIEW-README.txt.

Used only by .github/workflows/desktop-preview.yml. Preview bundles are not
releases: they are unsigned, carry no updater signatures and are never attached
to a GitHub release.
"""
import argparse
import hashlib
from pathlib import Path
import shutil

# Installer formats Tauri produces for each OS. Unpacked .app directories and
# updater archives are deliberately not collected.
PATTERNS = ("msi/*.msi", "nsis/*-setup.exe", "deb/*.deb", "rpm/*.rpm",
            "appimage/*.AppImage", "dmg/*.dmg")


def sha256(path):
    checksum = hashlib.sha256()
    with Path(path).open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            checksum.update(block)
    return checksum.hexdigest()


def collect(bundle_root, output):
    bundle_root, output = Path(bundle_root), Path(output)
    found = sorted(path for pattern in PATTERNS for path in bundle_root.glob(pattern) if path.is_file())
    if not found:
        raise SystemExit(f"No installers were produced under {bundle_root}")
    output.mkdir(parents=True, exist_ok=True)
    copied = []
    for path in found:
        destination = output / path.name
        if destination.exists():
            raise SystemExit(f"Duplicate installer name: {path.name}")
        shutil.copyfile(path, destination)
        copied.append(destination)
    return copied


def readme(files, *, target, desktop_revision, core_revision, core_version, run_url, acceptance):
    checksums = "\n".join(f"{sha256(path)}  {path.name}" for path in files)
    verify = {"windows": "   PowerShell: Get-FileHash -Algorithm SHA256 <file>\n",
              "macos": "   Terminal:   shasum -a 256 -c SHA256SUMS\n"}.get(
                  target.split("-")[0], "   Terminal:   sha256sum -c SHA256SUMS\n")
    return f"""AlphaGSM Desktop - UNSIGNED PREVIEW BUILD ({target})
=====================================================

THIS IS NOT A RELEASE.

* These installers are unsigned. Windows SmartScreen and macOS Gatekeeper will
  warn about an unknown publisher; Linux packages carry no package signature.
* They contain no updater signatures and are not served by the in-app updater.
  Install a published release from
  https://github.com/SectorAlpha/alphagsm-desktop/releases once one exists.
* The bundled AlphaGSM core was built from source by this workflow. It is not a
  published, signed or attested AlphaGSM release.
* Use them for testing only, on machines and game servers you can afford to reset.

Build identity
--------------
Desktop commit:          {desktop_revision}
  https://github.com/SectorAlpha/alphagsm-desktop/commit/{desktop_revision}
Bundled AlphaGSM commit: {core_revision}
  https://github.com/SectorAlpha/AlphaGSM/commit/{core_revision}
Bundled core version:    {core_version}
Target:                  {target}
Workflow run:            {run_url}
Runtime installer check: {acceptance}
  (installs the bundled core into a clean profile with an empty PATH and runs
  create, settings, mod-state, module-commands and connection probes)

SHA-256
-------
{checksums}

How to verify
-------------
1. Download this artifact only from the workflow run linked above, while signed
   in to GitHub. Artifacts expire; ask for a new preview build if it has gone.
2. Compare each installer's SHA-256 with the list above (also in SHA256SUMS):
{verify}3. The checksum only proves the file matches what this run produced. It does not
   identify a publisher: anyone who can run workflows or label pull requests
   in the repository can start a preview build.
"""


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bundle-root", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--target", required=True)
    parser.add_argument("--desktop-revision", required=True)
    parser.add_argument("--core-revision", required=True)
    parser.add_argument("--core-version", required=True)
    parser.add_argument("--run-url", required=True)
    parser.add_argument("--acceptance", default="not run")
    args = parser.parse_args()
    files = collect(args.bundle_root, args.output)
    (args.output / "SHA256SUMS").write_text(
        "".join(f"{sha256(path)}  {path.name}\n" for path in files), encoding="utf-8")
    (args.output / "PREVIEW-README.txt").write_text(readme(
        files, target=args.target, desktop_revision=args.desktop_revision,
        core_revision=args.core_revision, core_version=args.core_version,
        run_url=args.run_url, acceptance=args.acceptance), encoding="utf-8")
    for path in files:
        print(f"{sha256(path)}  {path.stat().st_size:>12}  {path.name}")


if __name__ == "__main__":
    main()
