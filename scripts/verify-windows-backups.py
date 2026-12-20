#!/usr/bin/env python3
"""Exercise the installed release's real CLI archives on a disposable Windows profile."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile

from binary_release import digest, native_target
from installed_runtime_pack import verify_installed_pack

TIMESTAMP_FORMAT = "%Y.%m.%d %H-%M-%S.%f"
SERVER = "archivefixture"


def regular_file(path):
    return path.is_file() and not path.is_symlink()


def stage_archive_tools(msys_root, destination):
    """Copy only the two real archivers and their MSYS DLLs, never host executables."""
    source = Path(msys_root) / "usr/bin"
    names = ("zip.exe", "unzip.exe")
    if not all(regular_file(source / name) for name in names):
        raise ValueError("Archive prerequisites missing: provide compatible zip and unzip through MSYS2")
    licenses = {name: Path(msys_root) / "usr/share/licenses" / name / "LICENSE"
                for name in ("zip", "unzip")}
    if not all(regular_file(file) for file in licenses.values()):
        raise ValueError("The archiver prerequisite license notices are missing")
    destination.mkdir()
    files = [source / name for name in names] + sorted(source.glob("msys-*.dll"))
    if not any(file.name == "msys-2.0.dll" for file in files):
        raise ValueError("MSYS2 archiver runtime prerequisite is missing")
    hashes = {}
    for file in files:
        if not regular_file(file):
            raise ValueError("Archive prerequisites must be regular files")
        shutil.copy2(file, destination / file.name)
        hashes[file.name] = digest(destination / file.name)
    # This runs the package manager by absolute path outside the core's isolated
    # PATH. It records the exact signed packages supplied by setup-msys2/pacman.
    packages = subprocess.run([source / "pacman.exe", "-Q", "zip", "unzip", "msys2-runtime", "libbz2", "libiconv"],
                              check=True, capture_output=True, text=True, timeout=30)
    return {"provider": "MSYS2 signed packages", "packages": packages.stdout.strip().splitlines(),
            "files": hashes, "licenses": {name: digest(file) for name, file in licenses.items()},
            "source": "https://github.com/msys2/MSYS2-packages"}


def isolated_environment(profile, tools, base):
    env = {key: value for key, value in base.items()
           if not key.upper().startswith(("ALPHAGSM_", "PYTHON", "SNAP"))
           and key.upper() not in ("PATH", "LD_LIBRARY_PATH", "GIO_MODULE_DIR", "VIRTUAL_ENV")}
    search = [str(tools)]
    if sys.platform == "win32":
        windows = Path(next(value for key, value in base.items() if key.upper() == "SYSTEMROOT"))
        search.extend([str(windows / "System32"), str(windows)])
        env.update(APPDATA=str(profile / "appdata"), LOCALAPPDATA=str(profile / "localdata"))
    env.update(PATH=os.pathsep.join(search),
               ALPHAGSM_CONFIG_LOCATION=str(profile / "alphagsm.conf"),
               ALPHAGSM_USERCONFIG_LOCATION=str(profile / "user.conf"),
               XDG_CONFIG_HOME=str(profile / "config"), XDG_DATA_HOME=str(profile / "data"),
               XDG_CACHE_HOME=str(profile / "cache"))
    for name in ("python", "python3", "alphagsm"):
        if shutil.which(name, path=env["PATH"]):
            raise ValueError("Tested PATH unexpectedly exposes host Python or AlphaGSM")
    return env


def exercise_archives(executable, profile, env):
    """Use actual CLI/archiver processes; a missing target provokes real zip failure."""
    home = profile / "game-data"
    conf = home / "conf"
    game = home / "servers/archivefixture"
    for directory in (conf, game):
        directory.mkdir(parents=True)
    config = (f"[core]\nalphagsm_path={home}\nuserconf={profile / 'user'}\n"
              f"[server]\ndatapath={conf}\n[runtime]\nbackend=process\n"
              f"[process]\nbackend=subprocess\n[downloader]\n"
              f"target_path={home / 'downloads'}\ndb_path={home / 'downloads.txt'}\n")
    Path(env["ALPHAGSM_CONFIG_LOCATION"]).write_text(config, encoding="utf-8")
    Path(env["ALPHAGSM_USERCONFIG_LOCATION"]).write_text(
        f"[backup]\ntimestamptformat={TIMESTAMP_FORMAT}\n", encoding="utf-8")
    config_before = {file: digest(Path(env[file])) for file in
                     ("ALPHAGSM_CONFIG_LOCATION", "ALPHAGSM_USERCONFIG_LOCATION")}
    commands = []

    def cli(*args, success=True):
        result = subprocess.run([executable, SERVER, *args], cwd=profile, env=env,
                                capture_output=True, encoding="utf-8", errors="replace", timeout=60)
        commands.append({"command": args[0], "exitCode": result.returncode})
        if success and result.returncode != 0:
            raise RuntimeError(f"Fixture {args[0]} failed ({result.returncode}): {result.stdout[-4096:]}{result.stderr[-4096:]}")
        return result

    cli("create", "terraria.vanilla")
    definition = conf / (SERVER + ".json")
    data = json.loads(definition.read_text(encoding="utf-8"))
    data.update(dir=str(game), backup={"profiles": {"snapshot": {
        "targets": ["world.wld", "serverconfig.txt"], "lifetime": [1, "day"]}},
        "schedule": [["snapshot", 0, "day"]]})
    definition.write_text(json.dumps(data), encoding="utf-8")
    expected = {"world.wld": b"original tiny world\x00\xff\r\n",
                "serverconfig.txt": b"world=world.wld\nworldname=Archive fixture\n"}
    for name, contents in expected.items():
        (game / name).write_bytes(contents)
    cli("backup")
    archives = sorted((game / "backup").iterdir())
    if len(archives) != 1 or not archives[0].is_file():
        raise AssertionError("A successful backup must publish exactly one archive")
    archive = archives[0]
    if not re.fullmatch(r"snapshot \d{4}\.\d{2}\.\d{2} \d{2}-\d{2}-\d{2}\.\d{6}\.zip", archive.name):
        raise AssertionError("The real backup did not use the documented Windows-safe timestamp")
    previous = archive.read_bytes()
    with zipfile.ZipFile(archive) as zipped:
        for name, contents in expected.items():
            if zipped.read(name) != contents:
                raise AssertionError("Real backup bytes differ from the original fixture")
    listing = cli("restore").stdout
    if listing.count(archive.name) != 1:
        raise AssertionError("The actual CLI did not list the exact created archive once")
    for name in expected:
        (game / name).write_bytes(b"changed fixture")
    cli("restore", archive.name)
    for name, contents in expected.items():
        if (game / name).read_bytes() != contents:
            raise AssertionError("The exact archive restore did not recover original bytes")
    # No targets remain, so the actual external zip process must fail. No stub,
    # replacement executable or fabricated success output participates here.
    for name in expected:
        (game / name).unlink()
    failed = cli("backup", success=False)
    if failed.returncode == 0 or "Error backing up" not in failed.stdout + failed.stderr:
        raise AssertionError("Real archiver failure was not propagated by the compiled CLI")
    if sorted((game / "backup").iterdir()) != archives or archive.read_bytes() != previous:
        raise AssertionError("Failed backup changed prior archives or left selectable partial output")
    if cli("restore").stdout.count(archive.name) != 1:
        raise AssertionError("Failed backup changed the selectable archive list")
    cli("restore", archive.name)
    for name, contents in expected.items():
        if (game / name).read_bytes() != contents:
            raise AssertionError("The previous archive stopped restoring after backup failure")
    if any(digest(Path(env[key])) != value for key, value in config_before.items()):
        raise AssertionError("The archive journey changed its system/user configuration")
    return {"serverId": SERVER, "moduleId": "terraria.vanilla", "timestampFormat": TIMESTAMP_FORMAT,
            "archive": archive.name, "archiveSha256": hashlib.sha256(previous).hexdigest(),
            "fixtureSha256": {name: hashlib.sha256(value).hexdigest() for name, value in expected.items()},
            "commands": commands, "restoredBytesVerified": True, "failedBackupExitCode": failed.returncode,
            "previousArchivePreserved": True, "configurationPreserved": True}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--desktop-binary", required=True, type=Path)
    parser.add_argument("--release-lock", required=True, type=Path)
    parser.add_argument("--msys2-root", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    report = {"result": "failed", "platform": sys.platform, "execution": "installed-core-cli"}
    try:
        if (os.environ.get("ALPHAGSM_WINDOWS_ARCHIVE_TEST") != "1"
                or sys.platform != "win32" or native_target() != "windows-x86_64"):
            raise ValueError("Opt in with ALPHAGSM_WINDOWS_ARCHIVE_TEST=1 on native Windows x64")
        if not regular_file(args.desktop_binary):
            raise ValueError("Installed desktop executable is missing")
        installed = args.desktop_binary.resolve().parent
        manifests = [installed / prefix / "runtime-packs/manifest.json" for prefix in ("resources", "")]
        manifests = [file for file in manifests if regular_file(file)]
        if len(manifests) != 1:
            raise ValueError("Expected exactly one runtime manifest beside the installed desktop")
        pack = verify_installed_pack(manifests[0], "windows-x86_64", args.release_lock)
        if pack["schemaVersion"] != 2:
            raise ValueError("Native archive acceptance requires the published standalone core distribution")
        report["runtimePack"] = pack
        report["desktopSha256"] = digest(args.desktop_binary)
        with tempfile.TemporaryDirectory(prefix="alphagsm-windows-archives-") as temporary:
            profile = Path(temporary)
            tools = profile / "archive-tools"
            report["archiverPrerequisites"] = stage_archive_tools(args.msys2_root, tools)
            env = isolated_environment(profile, tools, os.environ)
            report["testedPath"] = env["PATH"]
            for name in ("zip", "unzip"):
                version = subprocess.run([tools / (name + ".exe"), "-v"], cwd=profile, env=env,
                                         check=True, capture_output=True, text=True, timeout=30)
                report["archiverPrerequisites"][name + "Version"] = version.stdout.splitlines()[0]
            runtime = profile / "runtime"
            with zipfile.ZipFile(pack["archive"]) as archive:
                archive.extractall(runtime)  # All members validated against the release pin above.
            executable = runtime / "bin/alphagsm.exe"
            report["coreBinarySha256"] = digest(executable)
            report["archiveAcceptance"] = exercise_archives(executable, profile, env)
        report["result"] = "passed"
    except Exception as error:
        report["error"] = str(error)
        raise
    finally:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
