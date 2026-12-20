#!/usr/bin/env python3
"""Pin all six ZIPs from a published AlphaGSM release, after validating their bytes."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import tempfile
import urllib.parse

from binary_release import (MAX_BYTES, ORIGIN, REPOSITORY, TARGETS, archive_name, fetch_url,
                            identity, validate_archive, validate_lock, write_json)


def pin_release(tag, revision, output, *, fetch=fetch_url):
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
    lock = {"schemaVersion": 1, "repository": REPOSITORY, "tag": tag, "version": version,
            "revision": revision, "protocolVersion": 1, "releaseUrl": metadata["html_url"], "assets": {}}
    with tempfile.TemporaryDirectory(prefix="alphagsm-release-pin-") as directory:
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
            validate_archive(path, version, revision, target)
            lock["assets"][target] = {"name": name, "url": url, "sha256": match[1], "size": len(data)}
    validate_lock(lock)
    write_json(output, lock)
    return lock


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--tag", required=True)
    parser.add_argument("--revision", required=True)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    pin_release(args.tag, args.revision, args.output)
    print("Pinned six verified published AlphaGSM archives to " + str(args.output))
