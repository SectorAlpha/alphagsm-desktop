#!/usr/bin/env python3
"""Pin all six ZIPs from a published AlphaGSM release, after validating their bytes."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import tempfile
import urllib.parse
from core_provenance import verify_subject
from binary_release import validate_release_manifest

from binary_release import (MAX_BYTES, ORIGIN, REPOSITORY, TARGETS, archive_name, fetch_url,
                            identity, validate_archive, validate_lock, write_json)


def pin_release(tag, revision, output, *, fetch=fetch_url, source_ref="refs/heads/master"):
    version = tag.removeprefix("v")
    identity(version, revision)
    if tag != "v" + version:
        raise ValueError("Use the published core vMAJOR.MINOR.PATCH release tag")
    metadata = json.loads(fetch("https://api.github.com/repos/" + REPOSITORY + "/releases/tags/" +
                                urllib.parse.quote(tag, safe=""), 4 * 1024**2))
    if (metadata.get("draft") is not False or metadata.get("tag_name") != tag
            or metadata.get("html_url") != ORIGIN + "/releases/tag/" + tag):
        raise ValueError("The requested release is not published at the expected upstream tag")
    assets = {}
    for asset in metadata.get("assets", []):
        name = asset.get("name")
        if name in assets:
            raise ValueError("Duplicate published release asset")
        assets[name] = asset
    base = ORIGIN + "/releases/download/" + tag + "/"
    proof_names = ("release-manifest.json", "release-manifest.sigstore.json")
    if any(name not in assets or assets[name].get("browser_download_url") != base + name for name in proof_names):
        raise ValueError("Published release manifest/provenance proof is required")
    proof_bytes = {name: fetch(base + name, 16 * 1024**2) for name in proof_names}
    if any(len(proof_bytes[name]) != assets[name].get("size") for name in proof_names):
        raise ValueError("Published manifest/proof size mismatch")
    lock = {"schemaVersion": 1, "repository": REPOSITORY, "tag": tag, "version": version,
            "revision": revision, "protocolVersion": 1, "releaseUrl": metadata["html_url"], "assets": {}}
    with tempfile.TemporaryDirectory(prefix="alphagsm-release-pin-") as directory:
        manifest_path = Path(directory, proof_names[0])
        bundle_path = Path(directory, proof_names[1])
        for name, data in proof_bytes.items():
            Path(directory, name).write_bytes(data)
        verify_subject(manifest_path, bundle_path, revision=revision, source_ref=source_ref, version=version)
        manifest = validate_release_manifest(json.loads(manifest_path.read_bytes()), version, revision)
        records = {record["name"]: record for record in manifest["files"]}
        for target in sorted(TARGETS):
            name = archive_name(version, target)
            url = ORIGIN + "/releases/download/" + tag + "/" + name
            asset, sidecar = assets.get(name), assets.get(name + ".sha256")
            if not asset or not sidecar or asset.get("browser_download_url") != url or sidecar.get("browser_download_url") != url + ".sha256":
                raise ValueError("Missing or invalid published release archive/sidecar: " + target)
            checksum = fetch(url + ".sha256", 1024).decode("ascii").strip()
            match = re.fullmatch(r"([0-9a-f]{64})\s+" + re.escape(name), checksum)
            data = fetch(url, MAX_BYTES)
            if not match or hashlib.sha256(data).hexdigest() != match[1] or len(data) != asset.get("size"):
                raise ValueError("Published archive size or checksum mismatch: " + name)
            path = Path(directory, name)
            path.write_bytes(data)
            record = records[name]
            if record["sha256"] != match[1] or record["size"] != len(data):
                raise ValueError("Archive differs from authenticated release manifest: " + name)
            verify_subject(path, bundle_path, revision=revision, source_ref=source_ref, version=version)
            validate_archive(path, version, revision, target)
            lock["assets"][target] = {"name": name, "url": url, "sha256": match[1], "size": len(data)}
    lock["provenance"] = {"manifestSha256": hashlib.sha256(proof_bytes[proof_names[0]]).hexdigest(),
                          "bundleSha256": hashlib.sha256(proof_bytes[proof_names[1]]).hexdigest(),
                          "sourceRef": source_ref, "workflow": "SectorAlpha/AlphaGSM/.github/workflows/release.yml"}
    validate_lock(lock)
    write_json(output, lock, reject_older=True)
    return lock


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--tag", required=True)
    parser.add_argument("--revision", required=True)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--source-ref", required=True, help="Trusted master branch or matching version tag")
    args = parser.parse_args()
    pin_release(args.tag, args.revision, args.output, source_ref=args.source_ref)
    print("Pinned six verified published AlphaGSM archives to " + str(args.output))
