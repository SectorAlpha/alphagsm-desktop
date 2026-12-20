#!/usr/bin/env python3
"""Build a pinned, relocatable runtime on its native CI target (Python 3.12+).

Build tools are used only here. The resulting pack needs no Python, pip, compiler,
package manager or shell on the user's computer.
"""
from __future__ import annotations
import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import platform
import re
import shutil
import stat
import subprocess
import tarfile
import tempfile
import urllib.request
import urllib.parse
import zipfile

REPO = Path(__file__).resolve().parents[1]
SOURCES = REPO / "scripts/runtime-pack-sources.v1.json"
RUNTIME_HELPERS = ("runtime_catalog_smoke.py", "server_mod_state_helper.py",
           "server_module_commands_helper.py", "server_settings_helper.py", "server_connection_helper.py", "game_requirements_helper.py", "first_start_helper.py")
# These helpers implement the desktop version's folder contract, independently
# of the bundled CLI runtime version. Existing verified runtime packs stay usable.
DESKTOP_HELPERS = ("installation_folder_guard.py", "installation_folder_helper.py")
HELPERS = RUNTIME_HELPERS + DESKTOP_HELPERS
CLI_SOURCE_PATHS = ("src", "docker", "scripts", "docs", "alphagsm", "alphagsm.conf-template",
                    "requirements-runtime.txt", "disabled_servers.conf", "enabled_byo_servers.conf",
                    "enabled_auth_servers.conf", "LICENSE", "CREDITS", "alphagsm-docker",
                    "alphagsm-internal", "alphagsm-downloads")


def digest(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def fetch(url: str, sha256: str, target: Path) -> None:
    if not target.is_file() or digest(target) != sha256:
        temporary = target.with_suffix(target.suffix + ".part")
        with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "AlphaGSMRuntimePack/1"}), timeout=120) as response:
            with temporary.open("wb") as output:
                shutil.copyfileobj(response, output)
        if digest(temporary) != sha256:
            temporary.unlink()
            raise ValueError(f"Source checksum mismatch: {url}")
        temporary.replace(target)


def native_target() -> str:
    system = {"Linux": "linux", "Darwin": "macos", "Windows": "windows"}[platform.system()]
    arch = {"x86_64": "x86_64", "amd64": "x86_64", "arm64": "aarch64", "aarch64": "aarch64"}[platform.machine().lower()]
    return f"{system}-{arch}"


def safe_path(name: str) -> Path:
    path = Path(name)
    if not name or "\\" in name or ":" in name or path.is_absolute() or ".." in path.parts:
        raise ValueError(f"Unsafe archive path: {name}")
    return path


def private_runtime_path(relative: Path) -> bool:
    """Exclude local planning and machine-path bytecode on every platform."""
    parts = tuple(part.casefold() for part in relative.parts)
    return (parts[:2] == ("docs", "superpowers") or "__pycache__" in parts
            or relative.suffix.casefold() in (".pyc", ".pyo"))


def export_cli_source(repository: Path, revision: str, destination: Path) -> None:
    """Export selected tracked blobs and modes from the exact pinned commit."""
    if not re.fullmatch(r"[0-9a-f]{40}", revision):
        raise ValueError("CLI source revision must be a full pinned Git commit")
    contents = subprocess.check_output(["git", "-C", str(repository), "archive", "--format=tar",
                                        revision, "--", *CLI_SOURCE_PATHS])
    with tarfile.open(fileobj=io.BytesIO(contents)) as archive:
        members = [member for member in archive.getmembers()
                   if not private_runtime_path(safe_path(member.name.rstrip("/")))]
        archive.extractall(destination, members=members, filter="data")


def clean_runtime_tree(root: Path) -> None:
    """Remove private files again after helpers and lifecycle smoke checks run."""
    for directory, directories, filenames in os.walk(root, followlinks=False):
        for name in list(directories):
            path = Path(directory) / name
            if private_runtime_path(path.relative_to(root)):
                directories.remove(name)
                if path.is_symlink():
                    path.unlink()
                else:
                    shutil.rmtree(path)
        for name in filenames:
            path = Path(directory) / name
            if private_runtime_path(path.relative_to(root)):
                path.unlink()


def write_runtime_archive(root: Path, archive_path: Path) -> int:
    """Publish only cleaned runtime files, preserving portable modes and dates."""
    clean_runtime_tree(root)
    unpacked = 0
    seen_paths = {}
    temporary_archive = archive_path.with_suffix(".zip.part")
    with zipfile.ZipFile(temporary_archive, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as archive:
        for path in sorted(root.rglob("*")):
            if not path.is_file():
                continue
            if not path.resolve().is_relative_to(root.resolve()):
                raise ValueError(f"External symlink in runtime pack: {path}")
            relative = path.relative_to(root)
            if path.name.startswith(".smoke-") or private_runtime_path(relative):
                continue
            name = relative.as_posix()
            info = zipfile.ZipInfo(name, (2026, 12, 5, 0, 0, 0))
            info.create_system = 3
            info.external_attr = (stat.S_IFREG | stat.S_IMODE(path.stat().st_mode)) << 16
            info.compress_type = zipfile.ZIP_DEFLATED
            data = path.read_bytes()
            key = name.casefold()
            if key in seen_paths:
                if seen_paths[key] != hashlib.sha256(data).digest():
                    raise ValueError(f"Conflicting case-insensitive runtime paths: {name}")
                continue
            seen_paths[key] = hashlib.sha256(data).digest()
            unpacked += len(data)
            archive.writestr(info, data)
    temporary_archive.replace(archive_path)
    return unpacked


def run(command: list[str], *, root: Path, empty_path: bool = False, environment: dict[str, str] | None = None, expect_failure: bool = False) -> str:
    env = dict(os.environ)
    for name in ("PYTHONHOME", "PYTHONPATH"):
        env.pop(name, None)
    env.update(ALPHAGSM_CONFIG_LOCATION=str(root / "alphagsm.conf-template"),
               ALPHAGSM_USERCONFIG_LOCATION=str(root / ".smoke-user.conf"),
               PYTHONNOUSERSITE="1", PYTHONDONTWRITEBYTECODE="1")
    if environment:
        env.update(environment)
    if empty_path:
        env["PATH"] = ""
    result = subprocess.run(command, cwd=root, env=env, check=False, capture_output=True, text=True, timeout=60)
    if expect_failure and result.returncode == 0:
        raise RuntimeError("Runtime smoke check unexpectedly overwrote an existing server definition")
    if not expect_failure and result.returncode:
        raise RuntimeError(f"Runtime smoke check failed: {command[0]}\n{result.stdout}\n{result.stderr}")
    return result.stdout


def apply_desktop_patches(root: Path, sources: dict) -> list[dict]:
    applied = []
    for expected in sources.get("desktopPatches", []):
        patch_path = REPO / safe_path(expected["path"])
        if digest(patch_path) != expected["sha256"]:
            raise ValueError(f"Desktop source patch checksum mismatch: {expected['id']}")
        patch = json.loads(patch_path.read_text())
        if patch["schemaVersion"] != 1 or patch["id"] != expected["id"]:
            raise ValueError("Desktop source patch identity does not match its source lock")
        target = root / safe_path(patch["path"])
        original = target.read_text(encoding="utf-8")
        if not patch["find"] or original.count(patch["find"]) != 1:
            raise ValueError(f"Desktop source patch must match exactly one anchor: {patch['id']}")
        source_hash = digest(target)
        target.write_text(original.replace(patch["find"], patch["replace"], 1), encoding="utf-8")
        provenance = {"id": patch["id"], "path": patch["path"], "reason": patch["reason"],
                      "sourceSha256": source_hash, "patchedSha256": digest(target),
                      "patchSha256": expected["sha256"]}
        applied.append(provenance)
        directory = root / "runtime-patches"
        directory.mkdir(exist_ok=True)
        shutil.copy2(patch_path, directory / (patch["id"] + ".json"))
    if applied:
        (root / "runtime-patches/applied.json").write_text(json.dumps(applied, indent=2) + "\n")
        notes = ["# Desktop runtime source patches", "", "These changes apply only to the copied runtime source; the pinned upstream checkout remains clean.", ""]
        for patch in applied:
            notes.extend([f"- `{patch['id']}`: {patch['reason']}"])
        (root / "DESKTOP-PATCHES.md").write_text("\n".join(notes) + "\n")
    return applied


def build(output: Path, version: str, cache: Path, python_archive: Path | None = None) -> Path:
    sources = json.loads(SOURCES.read_text())
    revision = subprocess.check_output(["git", "-C", str(REPO / "AlphaGSM"), "rev-parse", "HEAD"], text=True).strip()
    if revision != sources["cliSource"]["revision"]:
        raise ValueError("AlphaGSM checkout does not match the pinned CLI source revision")
    subprocess.run(["git", "-C", str(REPO / "AlphaGSM"), "diff", "--quiet", "HEAD", "--"], check=True)
    target = native_target()
    runtime = sources["targets"][target]
    cache.mkdir(parents=True, exist_ok=True)
    output.mkdir(parents=True, exist_ok=True)
    pinned = cache / f"cpython-{target}-{sources['pythonBuild']}.tar.gz"
    if python_archive:
        if digest(python_archive) != runtime["sha256"]:
            raise ValueError("Provided Python archive does not match the pinned digest")
        pinned = python_archive
    else:
        fetch(runtime["url"], runtime["sha256"], pinned)
    with tempfile.TemporaryDirectory(prefix="alphagsm-runtime-pack-") as temporary:
        root = Path(temporary) / "runtime"
        root.mkdir()
        export_cli_source(REPO / "AlphaGSM", revision, root)
        required = {line.strip() for line in (root / "requirements-runtime.txt").read_text().splitlines()
                    if line.strip() and not line.startswith("#")}
        locked = {f"{item['package']}=={item['version']}" for item in sources["wheels"]}
        if not required.issubset(locked):
            raise ValueError(f"Unpinned runtime dependencies: {required - locked}")
        with tarfile.open(pinned) as archive:
            # PBS symlinks are accepted only by tarfile's data filter. Final zip
            # dereferences internal file links so the installer accepts no links.
            archive.extractall(root, filter="data")
        # Headers and static link archives belong to a Python development SDK;
        # neither CLI nor helpers link native extensions on the end user's host.
        shutil.rmtree(root / "python/include", ignore_errors=True)
        for static_library in (root / "python").rglob("*.a"):
            static_library.unlink()
        # AlphaGSM does not use curses. PBS terminfo carries distinct terminal
        # definitions whose names differ only by case; omit this optional
        # terminal database so every pack has portable filesystem semantics.
        shutil.rmtree(root / "python/share/terminfo", ignore_errors=True)
        python = root / runtime["python"]
        if not python.is_file():
            raise ValueError(f"Python entry point missing: {runtime['python']}")
        sites = root / ("python/Lib/site-packages" if target.startswith("windows") else "python/lib/python3.12/site-packages")
        sites.mkdir(parents=True, exist_ok=True)
        for wheel in sources["wheels"]:
            path = cache / wheel["filename"]
            fetch(wheel["url"], wheel["sha256"], path)
            with zipfile.ZipFile(path) as archive:
                for entry in archive.infolist():
                    relative = safe_path(entry.filename.rstrip("/"))
                    destination = sites / relative
                    if entry.is_dir():
                        destination.mkdir(parents=True, exist_ok=True)
                    else:
                        destination.parent.mkdir(parents=True, exist_ok=True)
                        destination.write_bytes(archive.read(entry))
                if not any("license" in name.lower() or "copying" in name.lower() for name in archive.namelist()) and not any(notice["package"] == wheel["package"] for notice in sources["additionalNotices"]):
                    raise ValueError(f"Wheel has no redistribution notice: {wheel['filename']}")
        for notice in sources["additionalNotices"]:
            path = cache / notice["filename"]
            fetch(notice["url"], notice["sha256"], path)
            contents = path.read_bytes()
            notices = root / "licenses"
            notices.mkdir(exist_ok=True)
            (notices / (notice["package"] + "-LICENSE")).write_bytes(contents)
        for name in HELPERS:
            shutil.copy2(REPO / "src-tauri/scripts" / name, root / "scripts" / name)
        for name in ("alphagsm-internal", "alphagsm-downloads"):
            (root / name).replace(root / (name + ".py"))
        shutil.copy2(REPO / "scripts/runtime-launcher.rs", root / "scripts/desktop-runtime-launcher.rs")
        applied_patches = apply_desktop_patches(root, sources)
        # Stamp matching source, without modifying the checkout or relying on git
        # being installed on a clean end user's computer.
        (root / "src/core/_build_version.py").write_text(f"VERSION = {version!r}\n")
        (root / "runtime-sources.json").write_text(json.dumps(sources, indent=2) + "\n")
        (root / "RUNTIME-NOTICES.txt").write_text(
            "AlphaGSM source: GPL-3.0-or-later; complete matching source is included in this pack.\n"
            "CPython and linked components: see python/LICENSE* and python/share/licenses.\n"
            "Python dependencies: see python/**/site-packages/*.dist-info licenses.\n"
            "Provenance and pinned source digests: runtime-sources.json.\n"
            "Desktop source patches and before/after hashes: runtime-patches/applied.json and DESKTOP-PATCHES.md.\n")
        licenses = [path for path in (root / "python").rglob("*")
                    if path.is_file() and ("license" in path.name.lower() or "copying" in path.name.lower())]
        if not licenses:
            raise ValueError("Portable Python archive has no redistribution notices")
        binary = "bin/alphagsm.exe" if target.startswith("windows") else "bin/alphagsm"
        (root / "bin").mkdir()
        subprocess.run(["rustc", "--edition=2021", "-O", str(REPO / "scripts/runtime-launcher.rs"),
                        "-o", str(root / binary)], check=True)
        for name in ("alphagsm-internal", "alphagsm-downloads"):
            alias = name + (".exe" if target.startswith("windows") else "")
            shutil.copy2(root / binary, root / alias)
        if "AlphaGSM" not in run([str(root / binary), "--version"], root=root, empty_path=True):
            raise ValueError("CLI smoke check did not return AlphaGSM")
        catalog = json.loads(run([str(python), "-I", "-B", str(root / "scripts/runtime_catalog_smoke.py")], root=root, empty_path=True))
        if not catalog.get("modules"):
            raise ValueError("Private interpreter catalog is empty")
        internal = root / ("alphagsm-internal.exe" if target.startswith("windows") else "alphagsm-internal")
        if "AlphaGSM" not in run([str(internal), "0", "alphagsm", "--version"], root=root, empty_path=True):
            raise ValueError("Private internal command launcher failed")
        profile = Path(temporary) / "smoke-profile"
        profile.mkdir()
        config = profile / "alphagsm.conf"
        data = (profile / "data").as_posix()
        config.write_text(f"[core]\nalphagsm_path={data}\nuserconf={profile.as_posix()}\n[runtime]\nbackend=process\n")
        source = profile / "fixture.bin"
        source.write_bytes(b"AlphaGSM private runtime download fixture\n")
        environment = {"ALPHAGSM_CONFIG_LOCATION":str(config), "ALPHAGSM_USERCONFIG_LOCATION":str(profile / "user.conf")}
        downloads = root / ("alphagsm-downloads.exe" if target.startswith("windows") else "alphagsm-downloads")
        location = run([str(downloads), "url", source.as_uri(), "sample.bin"], root=root, empty_path=True, environment=environment)
        destination = Path(urllib.parse.unquote(location.strip())) / "sample.bin"
        if not destination.is_file() or destination.read_bytes() != source.read_bytes():
            raise ValueError("Private downloader did not write the expected fixture payload")
        primary_download = run([str(root / binary), "--_download", "url", source.as_uri(), "sample.bin"],
                               root=root, empty_path=True, environment=environment)
        if Path(urllib.parse.unquote(primary_download.strip())) != destination.parent:
            raise ValueError("Main CLI downloader did not reuse its verified sample payload")
        instance = "desktop-pack-smoke"
        create = [str(root / binary), instance, "create", "minecraft.vanilla"]
        run(create, root=root, empty_path=True, environment=environment)
        definition = profile / "data/conf" / (instance + ".json")
        payload = json.loads(definition.read_text())
        payload["desktopPackSentinel"] = "existing configuration must survive a repeated create"
        definition.write_text(json.dumps(payload, indent=2) + "\n")
        sentinel = definition.read_bytes()
        run(create, root=root, empty_path=True, environment=environment, expect_failure=True)
        if definition.read_bytes() != sentinel:
            raise ValueError("Repeated create changed the existing server definition")
        run([str(python), "-I", "-B", str(REPO / "scripts/verify-packaged-process.py"),
             "--runtime-root", str(root), "--output", str(output / "process-verification.json")],
            root=root, empty_path=True, environment=environment)
        archive_path = output / f"alphagsm-runtime-{version}-{target}.zip"
        unpacked = write_runtime_archive(root, archive_path)
        pack = {"target": target, "version": version, "archive": archive_path.name,
                "sha256": digest(archive_path), "archiveBytes": archive_path.stat().st_size,
                "unpackedBytes": unpacked, "desktopPatches": [item["id"] for item in applied_patches], "entryPoints": {"cli": binary, "python": runtime["python"],
                "catalog": "scripts/runtime_catalog_smoke.py"}}
        (output / "manifest.json").write_text(json.dumps({"schemaVersion": 1, "packs": [pack]}, indent=2) + "\n")
        print(json.dumps({"archive": str(archive_path), "modules": len(catalog["modules"]), **pack}, indent=2))
        return archive_path


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--version", required=True)
    parser.add_argument("--cache", type=Path, default=Path(tempfile.gettempdir()) / "alphagsm-runtime-sources")
    parser.add_argument("--python-archive", type=Path)
    parser.add_argument("--expected-target", choices=json.loads(SOURCES.read_text())["targets"])
    args = parser.parse_args()
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._+-]{0,127}", args.version):
        parser.error("version must be a safe artifact identifier")
    if args.expected_target and args.expected_target != native_target():
        parser.error("build interpreter architecture does not match the release target")
    build(args.output.resolve(), args.version, args.cache.resolve(), args.python_archive)
