#!/usr/bin/env python3
"""Prove the pack's process supervisor survives separate CLI invocations.

Run with the private interpreter, an empty PATH and a disposable config. This
does not claim game compatibility; the real-game GUI acceptance covers that.
"""
import argparse
import json
import os
from pathlib import Path
import platform
import subprocess
import sys
import tempfile
import time


def verify(root, output):
    root = root.resolve()
    if not Path(sys.executable).resolve().is_relative_to(root / "python"):
        raise RuntimeError("Run this check with the runtime pack's private Python")
    with tempfile.TemporaryDirectory(prefix="alphagsm-private-process-") as temporary:
        profile = Path(temporary)
        config = profile / "alphagsm.conf"
        config.write_text(f"[core]\nalphagsm_path={profile.as_posix()}/data\nuserconf={profile.as_posix()}\n[runtime]\nbackend=process\n[process]\nbackend=subprocess\n", encoding="utf-8")
        environment = dict(os.environ)
        environment.update(ALPHAGSM_CONFIG_LOCATION=str(config),
                           ALPHAGSM_USERCONFIG_LOCATION=str(profile / "user.conf"),
                           PYTHONNOUSERSITE="1", PATH="")
        environment.pop("PYTHONHOME", None)
        environment.pop("PYTHONPATH", None)
        server = profile / "sample server.py"
        server.write_text(
            "import sys\n"
            "print('ready', flush=True)\n"
            "for line in sys.stdin:\n"
            " print(line.strip(), flush=True)\n"
            " if line.strip() == 'stop': break\n"
            "print('saved', flush=True)\n", encoding="utf-8")
        logs = profile / "logs with spaces"
        launch = (
            "import os, sys; sys.path.insert(0, sys.argv[1]); "
            "from screen.managed_subprocess import ManagedSubprocessBackend; "
            "ManagedSubprocessBackend('DesktopPack#', sys.argv[2], 2).start("
            "'fixture', ['./' + os.path.basename(sys.executable), '-u', sys.argv[3]], "
            "cwd=os.path.dirname(sys.executable))"
        )
        control = (
            "import sys; sys.path.insert(0, sys.argv[1]); "
            "from screen.managed_subprocess import ManagedSubprocessBackend; "
            "backend=ManagedSubprocessBackend('DesktopPack#', sys.argv[2], 2); "
            "assert backend.is_running('fixture'), 'Process did not survive its starting invocation'; "
            "backend.send_input('fixture', 'hello from another invocation\\n'); "
            "backend.send_input('fixture', 'stop\\n')"
        )
        base = [sys.executable, "-I", "-B", "-c"]
        if profile.resolve() == Path(sys.executable).resolve().parent:
            raise RuntimeError("The process fixture must launch from a different parent directory")
        def checked(arguments, timeout):
            result = subprocess.run(arguments, env=environment, cwd=profile, check=False,
                                    capture_output=True, text=True, timeout=timeout)
            if result.returncode:
                # These processes contain only this owned fixture. Retain the
                # actual failure so CI never hides a supervisor/startup error.
                raise RuntimeError(f"Private process check failed ({result.returncode}):\n{result.stdout[-8192:]}\n{result.stderr[-8192:]}")
        # Import after the explicit config environment is selected. Managed
        # workers inherit only these task-specific paths; HOME is untouched.
        previous = {key: os.environ.get(key) for key in ("ALPHAGSM_CONFIG_LOCATION", "ALPHAGSM_USERCONFIG_LOCATION")}
        os.environ.update({key: environment[key] for key in previous})
        sys.path.insert(0, str(root / "src"))
        from screen.managed_subprocess import ManagedSubprocessBackend
        backend = ManagedSubprocessBackend("DesktopPack#", str(logs), 2)
        try:
            checked(base + [launch, str(root / "src"), str(logs), str(server)], 45)
            checked(base + [control, str(root / "src"), str(logs)], 15)
            deadline = time.monotonic() + 15
            while backend.is_running("fixture") and time.monotonic() < deadline:
                time.sleep(0.05)
            if backend.is_running("fixture"):
                raise RuntimeError("The private process backend did not stop its game fixture")
            log = Path(backend.logpath("fixture")).read_text(encoding="utf-8")
            if "hello from another invocation" not in log or "saved" not in log:
                raise RuntimeError("The private process backend lost console input or graceful shutdown")
            # A second start checks stale-session cleanup and forced teardown.
            checked(base + [launch, str(root / "src"), str(logs), str(server)], 45)
            if not backend.is_running("fixture"):
                raise RuntimeError("The private process backend could not restart its fixture")
            backend.kill("fixture")
            if backend.is_running("fixture"):
                raise RuntimeError("The private process backend did not finish forced teardown")
        finally:
            if backend.is_running("fixture"):
                backend.kill("fixture")
            for key, value in previous.items():
                if value is None:
                    os.environ.pop(key, None)
                else:
                    os.environ[key] = value
        evidence = {"result": "passed", "platform": sys.platform, "architecture": platform.machine(),
                    "python": platform.python_version(), "privateInterpreter": True, "emptyPath": True,
                    "relativeExecutable": True, "unrelatedParentDirectory": True,
                    "checks": ["independent invocation", "console input", "graceful save and stop", "restart", "forced teardown"]}
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_text(json.dumps(evidence, indent=2) + "\n", encoding="utf-8")
        print(json.dumps(evidence))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--runtime-root", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    arguments = parser.parse_args()
    verify(arguments.runtime_root, arguments.output)
