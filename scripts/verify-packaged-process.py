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
            "import json, sys\n"
            "sys.stdin.reconfigure(encoding=sys.argv[1], newline=None)\n"
            "sys.stdout.reconfigure(encoding='utf-8')\n"
            "print('ready', flush=True)\n"
            "for line in sys.stdin:\n"
            " print(json.dumps({'line': line.rstrip('\\r\\n')}), flush=True)\n"
            " if line.strip() == 'stop': break\n"
            "print('saved', flush=True)\n", encoding="utf-8")
        logs = profile / "logs with spaces"
        launch = (
            "import json, os, sys; sys.path.insert(0, sys.argv[1]); "
            "from screen.managed_subprocess import ManagedSubprocessBackend; "
            "ManagedSubprocessBackend('DesktopPack#', sys.argv[2], 2).start("
            "sys.argv[4], ['./' + os.path.basename(sys.executable), '-u', sys.argv[3], sys.argv[5]], "
            "cwd=os.path.dirname(sys.executable), **json.loads(sys.argv[6]))"
        )
        control = (
            "import json, sys; sys.path.insert(0, sys.argv[1]); "
            "from screen.managed_subprocess import ManagedSubprocessBackend; "
            "backend=ManagedSubprocessBackend('DesktopPack#', sys.argv[2], 2); "
            "assert backend.is_running(sys.argv[3]), 'Process did not survive its starting invocation'; "
            "[backend.send_input(sys.argv[3], text) for text in json.loads(sys.argv[4])]"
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
        unicode_line = "hello from another invocation — café ☃"
        crlf_line = "CRLF input — 世界"
        cases = (("fixture-default", "utf-8", {}),
                 ("fixture-utf16le", "utf-16-le", {"input_encoding": "utf-16-le"}))
        encoding_checks = []
        try:
            for name, encoding, options in cases:
                arguments = [launch, str(root / "src"), str(logs), str(server), name, encoding, json.dumps(options)]
                checked(base + arguments, 45)
                checked(base + [control, str(root / "src"), str(logs), name,
                                json.dumps([unicode_line + "\n", crlf_line + "\r\n", "stop\n"])], 15)
                deadline = time.monotonic() + 15
                while backend.is_running(name) and time.monotonic() < deadline:
                    time.sleep(0.05)
                if backend.is_running(name):
                    raise RuntimeError(f"The {encoding} private process fixture did not stop")
                log = Path(backend.logpath(name)).read_text(encoding="utf-8")
                expected = (json.dumps({"line": unicode_line}), json.dumps({"line": crlf_line}))
                if any(line not in log.splitlines() for line in expected) or "saved" not in log.splitlines():
                    raise RuntimeError(f"The {encoding} private process fixture lost Unicode/newline input or graceful shutdown")
                # Repeat both encodings to cover stale-session cleanup and the
                # native Job Object/forced teardown path without changing it.
                checked(base + arguments, 45)
                if not backend.is_running(name):
                    raise RuntimeError(f"The {encoding} private process fixture could not restart")
                backend.kill(name)
                if backend.is_running(name):
                    raise RuntimeError(f"The {encoding} private process fixture did not finish forced teardown")
                encoding_checks.append({"encoding": encoding, "selection": "explicit" if options else "default",
                                        "independentInvocations": True, "unicode": True, "lf": True, "crlf": True,
                                        "gracefulSaveAndStop": True, "restart": True, "forcedTeardown": True})
        finally:
            for name, _encoding, _options in cases:
                if backend.is_running(name):
                    backend.kill(name)
            for key, value in previous.items():
                if value is None:
                    os.environ.pop(key, None)
                else:
                    os.environ[key] = value
        evidence = {"result": "passed", "platform": sys.platform, "architecture": platform.machine(),
                    "python": platform.python_version(), "privateInterpreter": True, "emptyPath": True,
                    "relativeExecutable": True, "unrelatedParentDirectory": True,
                    "consoleInputEncodings": encoding_checks,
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
