#!/usr/bin/env python3
"""Run read-only import probes from a private runtime at installed path depth."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import zipfile

REPO = Path(__file__).resolve().parents[1]


def run_relative_launch_probes(runtime, environment):
    # Match the game's relative executable + child cwd contract using the exact
    # private interpreter and its adjacent DLLs. The parent remains elsewhere.
    environment = {**environment, "PATH": ""}
    results = []
    for mode, executable in (("relative", "./python.exe"), ("absolute", str(runtime / "python/python.exe"))):
        try:
            process = subprocess.run([executable, "-I", "-B", "-c", "pass"], cwd=runtime / "python",
                                     env=environment, stdin=subprocess.DEVNULL, capture_output=True,
                                     timeout=10, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            results.append({"mode": mode, "result": "passed" if process.returncode == 0 else "failed",
                            "phase": "process-start", "exitCode": process.returncode})
        except subprocess.TimeoutExpired:
            results.append({"mode": mode, "result": "failed", "phase": "process-start", "category": "timeout"})
        except OSError as error:
            report = {"mode": mode, "result": "failed", "phase": "process-start",
                      "category": "missing-file" if isinstance(error, FileNotFoundError) else "os-error"}
            for name in ("errno", "winerror"):
                if type(getattr(error, name, None)) is int:
                    report[name] = getattr(error, name)
            results.append(report)
    return results


def run_probe(python, runtime, config, user_config, stdin, mode, environment):
    environment = dict(environment)
    environment["PATH"] = "" if mode == "empty-path" else str(runtime / "python")
    try:
        process = subprocess.run([str(python), "-I", "-B", str(REPO / "tests/desktop/first-world-import-probe.py"),
                                  str(runtime), str(config), str(user_config)],
                                 env=environment, stdin=stdin, capture_output=True, text=True,
                                 timeout=30, creationflags=subprocess.CREATE_NO_WINDOW)
        result = json.loads(process.stdout)
        # The probe contract contains only fixed identifiers, numeric codes and
        # booleans. Never echo raw stdout/stderr if interpreter startup fails.
        if not isinstance(result, dict) or set(result) - {"result", "phase", "category", "errno", "winerror", "launcherPresent"}:
            raise ValueError("Unexpected probe schema")
        return {"mode": mode, "exitCode": process.returncode, **result}
    except subprocess.TimeoutExpired:
        return {"mode": mode, "result": "failed", "phase": "interpreter-start", "category": "timeout"}
    except (OSError, ValueError):
        return {"mode": mode, "result": "failed", "phase": "interpreter-start", "category": "invalid-probe-output"}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--runtime-pack-dir", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    if sys.platform != "win32" or os.environ.get("GITHUB_ACTIONS") != "true" or os.environ.get("RUNNER_ENVIRONMENT") != "github-hosted":
        parser.error("This fixture is restricted to disposable Windows GitHub-hosted runners")
    manifest = json.loads((args.runtime_pack_dir / "manifest.json").read_text())
    if manifest["schemaVersion"] != 1 or len(manifest["packs"]) != 1:
        raise ValueError("Expected one runtime pack")
    pack = manifest["packs"][0]
    if pack["target"] != "windows-x86_64" or Path(pack["archive"]).name != pack["archive"]:
        raise ValueError("Expected this runner's adjacent Windows x64 archive")
    archive = args.runtime_pack_dir / pack["archive"]
    if archive.stat().st_size != pack["archiveBytes"] or hashlib.sha256(archive.read_bytes()).hexdigest() != pack["sha256"]:
        raise ValueError("The diagnostic runtime archive does not match its manifest")
    with tempfile.TemporaryDirectory(prefix="alphagsm-real-game-gui-") as temporary:
        profile = Path(temporary)
        runtime = profile / "local-data/AlphaGSMDesktop/AlphaGSM/runtimes" / (pack["sha256"] + "-" + str(time.time_ns()))
        runtime.mkdir(parents=True)
        with zipfile.ZipFile(archive) as contents:
            for member in contents.infolist():
                relative = Path(member.filename)
                if relative.is_absolute() or ".." in relative.parts or ":" in member.filename or "\\" in member.filename:
                    raise ValueError("Unsafe diagnostic archive path")
            contents.extractall(runtime)
        config, user_config = profile / "system.conf", profile / "user.conf"
        data = profile / "game-data"
        config.write_text(f"[core]\nalphagsm_path={data}\nuserconf={profile / 'user'}\n[server]\ndatapath={data / 'conf'}\n[runtime]\nbackend=process\n[process]\nbackend=subprocess\n")
        user_config.write_text("# Empty owned diagnostic user configuration\n")
        environment = {key: value for key, value in os.environ.items() if key not in ("PYTHONHOME", "PYTHONPATH")}
        environment.update(LOCALAPPDATA=str(profile / "local-data"), APPDATA=str(profile / "app-data"),
                           PYTHONDONTWRITEBYTECODE="1", PYTHONNOUSERSITE="1")
        python = runtime / "python/python.exe"
        with (profile / "operation-lock-fixture").open("w+b") as stdin:
            results = [run_probe(python, runtime, config, user_config, stdin, mode, environment)
                       for mode in ("empty-path", "private-python-path")]
        launches = run_relative_launch_probes(runtime, environment)
        report = {"target": pack["target"], "runtimeSha256": pack["sha256"], "runtimePathCharacters": len(str(runtime)),
                  "probes": results, "launches": launches}
        args.output.write_text(json.dumps(report, indent=2) + "\n")
        print(json.dumps(report))
        # A failed relative launch is diagnostic evidence, not a reason to skip
        # the absolute control. Only successful absolute control establishes a
        # usable interpreter for this comparison.
        return 0 if (all(item["result"] == "passed" and item["exitCode"] == 0 for item in results)
                     and launches[-1]["result"] == "passed") else 1


if __name__ == "__main__":
    sys.exit(main())
