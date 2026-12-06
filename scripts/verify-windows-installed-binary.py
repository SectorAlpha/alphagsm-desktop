#!/usr/bin/env python3
"""Verify candidate bytes, allowing only Tauri's exact NSIS bundle marker.

Pinned Tauri bundler 2.11.0 patches UNK to NSS inside each NSIS payload, then
restores the raw executable after bundling. No other byte changes are accepted.
https://github.com/tauri-apps/tauri/blob/tauri-bundler-v2.11.0/crates/tauri-bundler/src/bundle.rs
"""
import argparse
import hashlib
import json
from pathlib import Path


def verify_candidate(built, installed):
    digest = lambda value: hashlib.sha256(value).hexdigest()
    report = {"builtSha256": digest(built), "installedSha256": digest(installed)}
    if built == installed:
        return {**report, "method": "byte-identical", "expectedInstalledSha256": digest(built)}
    original = b"__TAURI_BUNDLE_TYPE_VAR_UNK"
    target = b"__TAURI_BUNDLE_TYPE_VAR_NSS"
    if built.count(original) != 1:
        raise ValueError("The installed executable differs and its raw candidate has no unique Tauri bundle marker.")
    expected = built.replace(original, target, 1)
    if installed != expected:
        raise ValueError("The installed executable differs beyond Tauri's exact NSIS bundle marker patch.")
    return {**report, "method": "tauri-nsis-marker", "expectedInstalledSha256": digest(expected)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--built", required=True, type=Path)
    parser.add_argument("--installed", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    report = {"result": "failed", "method": None, "built": str(args.built), "installed": str(args.installed)}
    try:
        built, installed = args.built.read_bytes(), args.installed.read_bytes()
        report.update(builtSha256=hashlib.sha256(built).hexdigest(), installedSha256=hashlib.sha256(installed).hexdigest())
        report.update(verify_candidate(built, installed), result="verified")
    except (OSError, ValueError) as error:
        report["error"] = str(error)
    args.output.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report))
    raise SystemExit(0 if report["result"] == "verified" else 1)
