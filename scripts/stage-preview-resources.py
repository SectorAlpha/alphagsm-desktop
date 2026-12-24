#!/usr/bin/env python3
"""Stage an unpublished, source-built AlphaGSM core archive for an unsigned preview build.

This is used only by .github/workflows/desktop-preview.yml. It never reads or
writes the published-core release lock: release installers keep requiring
scripts/alphagsm-release-lock.v1.json through stage-binary-resources.py.

The archive must be the output of AlphaGSM's own scripts/package_binary_release.py
for the native target. The staged layout matches the release layout so the
packaged application installs and runs it the same way.
"""
import argparse
import json
from pathlib import Path
import shutil
import sys
import tempfile
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parent))

from binary_release import archive_name, digest, native_target, replace_directory, validate_archive

REPO = Path(__file__).resolve().parents[1]


def runtime_pack(archive, version, revision, target):
    """Validate a locally built core ZIP and describe it as a schema-two pack."""
    archive = Path(archive)
    if archive.name != archive_name(version, target):
        raise ValueError(f"Expected {archive_name(version, target)}, got {archive.name}")
    details = validate_archive(archive, version, revision, target)
    sha256 = digest(archive)
    identity = {"version": version, "revision": revision, "protocolVersion": 1,
                "asset": archive.name, "sha256": sha256}
    return {"target": target, "version": version, "archive": archive.name, "sha256": sha256,
            "archiveBytes": archive.stat().st_size, **details, "alphaGsm": identity}


def stage(archive, version, revision, resources, pack_output=None, *, target=None, repository=REPO):
    target = target or native_target()
    archive = Path(archive)
    pack = runtime_pack(archive, version, revision, target)
    manifest = json.dumps({"schemaVersion": 2, "packs": [pack]}, indent=2) + "\n"
    if pack_output is not None:
        pack_output = Path(pack_output).absolute()
        pack_output.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(archive, pack_output / archive.name)
        (pack_output / "manifest.json").write_text(manifest, encoding="utf-8")
    resources = Path(resources).absolute()
    resources.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".stage-preview-", dir=resources.parent) as temporary:
        prepared = Path(temporary, "resources")
        archives = prepared / "runtime-packs"
        archives.mkdir(parents=True)
        shutil.copyfile(archive, archives / archive.name)
        if digest(archives / archive.name) != pack["sha256"]:
            raise ValueError("Copied runtime archive differs from the validated archive")
        (archives / "manifest.json").write_text(manifest, encoding="utf-8")
        helpers = prepared / "scripts"
        helpers.mkdir()
        for helper in sorted((repository / "src-tauri/scripts").glob("*.py")):
            if helper.is_symlink():
                raise ValueError("Source compatibility helpers must be regular checked-in files")
            shutil.copyfile(helper, helpers / helper.name)
        fallback = prepared / "runtime/AlphaGSM"
        fallback.mkdir(parents=True)
        with zipfile.ZipFile(archive) as upstream:
            for name in ("LICENSE", "CREDITS", "alphagsm.conf-template", "release.json"):
                (fallback / name).write_bytes(upstream.read(name))
        replace_directory(prepared, resources)
    return pack


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", required=True, type=Path)
    parser.add_argument("--version", required=True)
    parser.add_argument("--revision", required=True)
    parser.add_argument("--resources", required=True, type=Path)
    parser.add_argument("--pack-output", type=Path)
    args = parser.parse_args()
    print(json.dumps(stage(args.archive, args.version, args.revision, args.resources, args.pack_output), indent=2))
