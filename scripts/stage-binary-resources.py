#!/usr/bin/env python3
"""Stage a release-locked native ZIP and source-install compatibility helpers."""
import argparse
import json
from pathlib import Path
import shutil
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parent))

from binary_release import digest, native_target, read_lock, replace_directory, validate_archive

REPO = Path(__file__).resolve().parents[1]


def stage(pack_input, release_lock, resources, repository=REPO):
    lock = read_lock(release_lock)
    target = native_target()
    asset = lock["assets"][target]
    manifest = json.loads((pack_input / "manifest.json").read_text(encoding="utf-8"))
    if manifest.get("schemaVersion") != 2 or len(manifest.get("packs", [])) != 1:
        raise ValueError("Production resources require exactly one schema-two binary pack")
    pack = manifest["packs"][0]
    identity = {"version": lock["version"], "revision": lock["revision"], "protocolVersion": 1,
                "asset": asset["name"], "sha256": asset["sha256"]}
    if (pack.get("target") != target or pack.get("version") != lock["version"]
            or pack.get("archive") != asset["name"] or pack.get("sha256") != asset["sha256"]
            or pack.get("archiveBytes") != asset["size"] or pack.get("alphaGsm") != identity):
        raise ValueError("Runtime pack does not match the explicit published release lock")
    resources = resources.absolute()
    resources.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".stage-binary-", dir=resources.parent) as temporary:
        prepared = Path(temporary, "resources")
        archives = prepared / "runtime-packs"
        archives.mkdir(parents=True)
        archive = archives / asset["name"]
        shutil.copyfile(pack_input / asset["name"], archive)
        if archive.stat().st_size != asset["size"] or digest(archive) != asset["sha256"]:
            raise ValueError("Runtime archive differs from the release lock")
        details = validate_archive(archive, lock["version"], lock["revision"], target)
        if pack.get("entryPoints") != details["entryPoints"] or pack.get("unpackedBytes") != details["unpackedBytes"]:
            raise ValueError("Runtime archive contents differ from its manifest")
        expected = {"target": target, "version": lock["version"], "archive": asset["name"],
                    "sha256": asset["sha256"], "archiveBytes": asset["size"], **details, "alphaGsm": identity}
        if pack != expected:
            raise ValueError("Unexpected runtime pack metadata")
        (archives / "manifest.json").write_text(json.dumps({"schemaVersion": 2, "packs": [expected]}, indent=2) + "\n", encoding="utf-8")
        # External source installations continue using the existing helper seam.
        helpers = prepared / "scripts"
        helpers.mkdir()
        for helper in sorted((repository / "src-tauri/scripts").glob("*.py")):
            if helper.is_symlink():
                raise ValueError("Source compatibility helpers must be regular checked-in files")
            shutil.copyfile(helper, helpers / helper.name)
        # Tauri's resource glob retains the upstream license and template
        # directory alongside the native binary pack.
        import zipfile
        fallback = prepared / "runtime/AlphaGSM"
        fallback.mkdir(parents=True)
        with zipfile.ZipFile(archive) as upstream:
            for name in ("LICENSE", "CREDITS", "alphagsm.conf-template", "release.json"):
                (fallback / name).write_bytes(upstream.read(name))
        replace_directory(prepared, resources)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pack-input", required=True, type=Path)
    parser.add_argument("--release-lock", required=True, type=Path)
    parser.add_argument("--resources", required=True, type=Path)
    args = parser.parse_args()
    stage(args.pack_input, args.release_lock, args.resources)
