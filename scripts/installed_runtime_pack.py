"""Verify runtime resources at their installed location before native acceptance."""
import argparse
import json
from pathlib import Path
import re

from binary_release import digest, read_lock, validate_archive


def verify_installed_pack(manifest_path, target, release_lock=None):
    manifest_path = Path(manifest_path)
    if manifest_path.is_symlink() or not manifest_path.is_file():
        raise ValueError("Installed runtime manifest must be a regular file")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8-sig"))
    packs = manifest.get("packs")
    schema = manifest.get("schemaVersion")
    if schema not in (1, 2) or not isinstance(packs, list) or len(packs) != 1:
        raise ValueError("Expected exactly one installed native runtime pack")
    pack = packs[0]
    if not isinstance(pack, dict) or pack.get("target") != target:
        raise ValueError("Installed runtime target differs from this native runner")
    name = pack.get("archive")
    if (not isinstance(name, str) or not name or name in (".", "..")
            or any(char in name for char in "\\/:") or any(ord(char) < 32 for char in name)):
        raise ValueError("Unsafe installed runtime archive name")
    archive = manifest_path.parent / name
    if archive.is_symlink() or not archive.is_file():
        raise ValueError("Installed runtime archive must be a regular file")
    if (type(pack.get("archiveBytes")) is not int or archive.stat().st_size != pack["archiveBytes"]
            or not re.fullmatch("[a-f0-9]{64}", pack.get("sha256", ""))
            or digest(archive) != pack["sha256"]):
        raise ValueError("Installed runtime archive size or checksum mismatch")
    report = {"schemaVersion": schema, "manifest": str(manifest_path), "archive": str(archive),
              "target": target, "version": pack.get("version"), "sha256": pack["sha256"]}
    if schema == 2:
        if not release_lock:
            raise ValueError("Installed schema-two runtime requires its published release lock")
        lock = read_lock(release_lock)
        asset = lock["assets"][target]
        expected_identity = {"version": lock["version"], "revision": lock["revision"],
                             "protocolVersion": 1, "asset": asset["name"], "sha256": asset["sha256"]}
        if (name != asset["name"] or pack.get("version") != lock["version"]
                or pack["sha256"] != asset["sha256"] or pack["archiveBytes"] != asset["size"]
                or pack.get("alphaGsm") != expected_identity):
            raise ValueError("Installed runtime identity differs from its published release lock")
        details = validate_archive(archive, lock["version"], lock["revision"], target)
        if any(pack.get(key) != value for key, value in details.items()):
            raise ValueError("Installed runtime entrypoint or extraction identity differs")
        report["alphaGsm"] = expected_identity
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", required=True, type=Path)
    parser.add_argument("--expected-target", required=True)
    parser.add_argument("--release-lock", type=Path)
    args = parser.parse_args()
    print(json.dumps(verify_installed_pack(args.manifest, args.expected_target, args.release_lock)))
