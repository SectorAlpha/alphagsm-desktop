#!/usr/bin/env python3
"""Collect a published native core archive using an explicit six-target pin."""
import argparse
import json
from pathlib import Path
import tempfile

from binary_release import (MAX_BYTES, digest, fetch_url, native_target, read_lock,
                            replace_directory, validate_archive)


def collect(release_lock, target, output, *, fetch=fetch_url):
    lock = read_lock(release_lock)
    if target not in lock["assets"]:
        raise ValueError("Target is not pinned by this release")
    asset = lock["assets"][target]
    output = Path(output).absolute()
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".alphagsm-collect-", dir=output.parent) as temporary:
        prepared = Path(temporary, "runtime-pack")
        prepared.mkdir()
        archive = prepared / asset["name"]
        archive.write_bytes(fetch(asset["url"], MAX_BYTES))
        if archive.stat().st_size != asset["size"] or digest(archive) != asset["sha256"]:
            raise ValueError("Pinned core archive size or checksum mismatch")
        details = validate_archive(archive, lock["version"], lock["revision"], target)
        pack = {"target": target, "version": lock["version"], "archive": asset["name"],
                "sha256": asset["sha256"], "archiveBytes": asset["size"], **details,
                "alphaGsm": {"version": lock["version"], "revision": lock["revision"],
                             "protocolVersion": lock["protocolVersion"], "asset": asset["name"],
                             "sha256": asset["sha256"]}}
        # The private staging directory owns its manifest until atomic publication.
        (prepared / "manifest.json").write_text(json.dumps({"schemaVersion": 2, "packs": [pack]}, indent=2) + "\n", encoding="utf-8")
        replace_directory(prepared, output)
    return pack


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--release-lock", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--expected-target", default=native_target())
    args = parser.parse_args()
    if args.expected_target != native_target():
        parser.error("The release collector must run on its expected native target")
    collect(args.release_lock, args.expected_target, args.output)
    print("Collected the pinned published core archive for " + args.expected_target)
