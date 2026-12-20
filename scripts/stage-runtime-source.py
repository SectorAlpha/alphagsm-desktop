#!/usr/bin/env python3
"""Stage desktop fallback source with build-only Python; never an end-user step."""
from __future__ import annotations

import argparse
import importlib.util
import json
from pathlib import Path
import shutil
import stat
import tempfile
import zipfile

REPO = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("runtime_pack_source_staging", REPO / "scripts/build-runtime-pack.py")
builder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(builder)

SOURCE_FILES = {"alphagsm", "alphagsm.conf-template", "requirements-runtime.txt", "LICENSE", "CREDITS",
                "runtime-sources.json", "DESKTOP-PATCHES.md"}
REQUIRED_SOURCE_FILES = {"alphagsm", "alphagsm.conf-template", "requirements-runtime.txt", "LICENSE", "CREDITS"}


def selected_source(relative: Path) -> bool:
    return relative.as_posix() in SOURCE_FILES or relative.parts[0] in ("src", "runtime-patches")


def stage_archive(archive_path: Path, expected_size: int, expected_digest: str,
                  source_output: Path, helper_output: Path) -> None:
    if archive_path.stat().st_size != expected_size or builder.digest(archive_path) != expected_digest:
        raise ValueError("Runtime pack size or checksum mismatch during source staging")
    with zipfile.ZipFile(archive_path) as archive:
        files = {}
        seen = set()
        for entry in archive.infolist():
            relative = builder.safe_path(entry.orig_filename.rstrip("/"))
            if builder.private_runtime_path(relative):
                raise ValueError(f"Private runtime file cannot be staged: {relative.as_posix()}")
            kind = stat.S_IFMT(entry.external_attr >> 16)
            if kind not in (0, stat.S_IFREG, stat.S_IFDIR) or (kind == stat.S_IFDIR and not entry.is_dir()):
                raise ValueError(f"Unsupported runtime archive entry: {relative.as_posix()}")
            key = relative.as_posix().casefold()
            if key in seen:
                raise ValueError(f"Duplicate runtime archive path: {relative.as_posix()}")
            seen.add(key)
            if not entry.is_dir():
                files[relative.as_posix()] = entry
        required = REQUIRED_SOURCE_FILES | {"scripts/" + name for name in builder.RUNTIME_HELPERS}
        if not required.issubset(files) or not any(name.startswith("src/") for name in files):
            raise ValueError("Runtime archive is missing fallback source or desktop helpers")
        source_output.mkdir(parents=True, exist_ok=True)
        helper_output.mkdir(parents=True, exist_ok=True)
        for name, entry in files.items():
            relative = Path(name)
            if selected_source(relative):
                target = source_output / relative
            elif name in {"scripts/" + helper for helper in builder.RUNTIME_HELPERS}:
                target = helper_output / relative.name
            else:
                continue
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(archive.read(entry))
            mode = stat.S_IMODE(entry.external_attr >> 16)
            if mode:
                target.chmod(mode)

    # Folder guards track the app contract, so use this desktop revision's
    # helpers even when the verified interpreter/CLI pack predates the feature.
    for name in builder.DESKTOP_HELPERS:
        shutil.copy2(REPO / "src-tauri/scripts" / name, helper_output / name)


def stage_source_only(repository: Path, source_output: Path, helper_output: Path) -> None:
    sources = json.loads((repository / "scripts/runtime-pack-sources.v1.json").read_text(encoding="utf-8"))
    with tempfile.TemporaryDirectory(prefix="alphagsm-source-only-export-") as temporary:
        exported = Path(temporary)
        builder.export_cli_source(repository / "AlphaGSM", sources["cliSource"]["revision"], exported)
        builder.apply_desktop_patches(exported, sources)
        source_output.mkdir(parents=True, exist_ok=True)
        for path in exported.rglob("*"):
            relative = path.relative_to(exported)
            if path.is_file() and selected_source(relative) and not builder.private_runtime_path(relative):
                if not path.resolve().is_relative_to(exported.resolve()):
                    raise ValueError(f"External source link cannot be staged: {relative.as_posix()}")
                target = source_output / relative
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(path, target)
    helper_output.mkdir(parents=True, exist_ok=True)
    for name in builder.HELPERS:
        shutil.copy2(repository / "src-tauri/scripts" / name, helper_output / name)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--archive", type=Path)
    mode.add_argument("--source-only", action="store_true")
    parser.add_argument("--repository", type=Path, default=REPO)
    parser.add_argument("--archive-bytes", type=int)
    parser.add_argument("--sha256")
    parser.add_argument("--source-output", type=Path, required=True)
    parser.add_argument("--helper-output", type=Path, required=True)
    args = parser.parse_args()
    if args.archive:
        if args.archive_bytes is None or not args.sha256:
            parser.error("Archive staging requires its verified size and SHA-256")
        stage_archive(args.archive, args.archive_bytes, args.sha256, args.source_output, args.helper_output)
    else:
        stage_source_only(args.repository, args.source_output, args.helper_output)
