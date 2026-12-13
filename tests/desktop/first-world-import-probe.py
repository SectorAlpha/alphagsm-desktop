#!/usr/bin/env python3
"""Read-only first-world imports; emit fixed phases/categories, never values."""
import contextlib
import importlib
import io
import json
import os
from pathlib import Path
import sys


def failure_category(error):
    for kind, category in ((ModuleNotFoundError, "missing-python-module"),
                           (ImportError, "python-import"),
                           (PermissionError, "file-access"),
                           (FileNotFoundError, "missing-file"),
                           (TimeoutError, "timeout"),
                           (ValueError, "invalid-world-state"),
                           (OSError, "os-error")):
        if isinstance(error, kind):
            return category
    return "unexpected-error"


def main(arguments=None):
    arguments = sys.argv[1:] if arguments is None else arguments
    phase = "reading-probe-options"
    previous_path = sys.path[:]
    report = {"result": "failed", "phase": phase}
    try:
        if len(arguments) != 3:
            raise ValueError("Expected a runtime root and two configuration locations")
        root, system_config, user_config = arguments
        os.environ["ALPHAGSM_ROOT"] = root
        os.environ["ALPHAGSM_CONFIG_LOCATION"] = system_config
        os.environ["ALPHAGSM_USERCONFIG_LOCATION"] = user_config
        sys.path.insert(0, os.path.join(root, "src"))
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            phase = "server-import"
            module = importlib.import_module("server.server")
            _datapath, _server = module.DATAPATH, module.Server
            phase = "runtime-import"
            _runtime = importlib.import_module("server.runtime").get_runtime
            phase = "state-import"
            _lock = importlib.import_module("utils.state_io").state_lock
            phase = "program-import"
            program = importlib.import_module("core").program
            phase = "launcher-path"
            root = Path(root)
            binary_name = "alphagsm.exe" if os.name == "nt" else "alphagsm"
            launcher = root / "bin" / binary_name
            if not launcher.is_file():
                launcher = root / binary_name
            program.PATH = str(launcher)
            launcher_present = launcher.is_file()
        report = {"result": "passed", "phase": "complete", "launcherPresent": launcher_present}
    except Exception as error:
        report.update(phase=phase, category=failure_category(error))
        for name in ("errno", "winerror"):
            value = getattr(error, name, None)
            if type(value) is int:
                report[name] = value
    finally:
        sys.path[:] = previous_path
    print(json.dumps(report))
    return 0 if report["result"] == "passed" else 1


if __name__ == "__main__":
    sys.exit(main())
