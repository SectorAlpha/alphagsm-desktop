"""Keep the read-only Windows import probe useful without exposing operator data."""
import contextlib
import importlib.util
import io
import json
import os
from pathlib import Path
import sys
import types
import unittest
from unittest.mock import patch

PROBE = Path(__file__).resolve().parents[2] / "tests/desktop/first-world-import-probe.py"


class FirstWorldImportProbeTests(unittest.TestCase):
    def setUp(self):
        self.assertTrue(PROBE.is_file(), "The read-only import probe is missing")
        spec = importlib.util.spec_from_file_location("first_world_import_probe", PROBE)
        self.probe = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.probe)

    def invoke(self, imported):
        output, errors = io.StringIO(), io.StringIO()
        with patch.dict(os.environ), patch.object(self.probe.importlib, "import_module", side_effect=imported), contextlib.redirect_stdout(output), contextlib.redirect_stderr(errors):
            code = self.probe.main(["private-runtime-secret-marker", "system-secret-marker.conf", "user-secret-marker.conf"])
        self.assertEqual(errors.getvalue(), "")
        self.assertNotIn("secret-marker", output.getvalue())
        return code, json.loads(output.getvalue())

    def test_import_failure_identifies_fixed_phase_without_exception_text(self):
        code, report = self.invoke(ModuleNotFoundError("secret-marker package details"))
        self.assertEqual(code, 1)
        self.assertEqual(report["phase"], "server-import")
        self.assertEqual(report["category"], "missing-python-module")

    def test_success_checks_exact_initial_imports_without_constructing_server(self):
        names = []
        def imported(name):
            names.append(name)
            print("secret-marker import diagnostic")
            return types.SimpleNamespace(DATAPATH="secret-marker", Server=lambda _: self.fail("Probe must not construct a server"),
                                         get_runtime=None, state_lock=None, program=types.SimpleNamespace(PATH=None))
        code, report = self.invoke(imported)
        self.assertEqual(code, 0)
        self.assertEqual(report["result"], "passed")
        self.assertEqual(names, ["server.server", "server.runtime", "utils.state_io", "core"])

    def test_os_error_retains_only_numeric_codes(self):
        error = PermissionError(13, "secret-marker access details")
        error.winerror = 5
        code, report = self.invoke(error)
        self.assertEqual(code, 1)
        self.assertEqual((report["category"], report["errno"], report["winerror"]), ("file-access", 13, 5))


class WindowsRelativeLaunchDiagnosticTests(unittest.TestCase):
    def test_diagnostic_compares_relative_and_absolute_launch_without_exposing_errors(self):
        fixture = PROBE.parents[2] / "scripts/verify-windows-world-imports.py"
        spec = importlib.util.spec_from_file_location("windows_world_import_fixture", fixture)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        self.assertTrue(hasattr(module, "run_relative_launch_probes"), "Native relative executable diagnostic is missing")
        error = FileNotFoundError(2, "secret-marker process lookup details")
        error.winerror = 2
        runtime = Path("runtime").absolute()
        with patch.object(module.subprocess, "run", side_effect=[error, types.SimpleNamespace(returncode=0)]) as launch:
            reports = module.run_relative_launch_probes(runtime, {"PATH": "private-marker"})
        self.assertEqual(launch.call_args_list[0].args[0], ["./python.exe", "-I", "-B", "-c", "pass"])
        self.assertEqual(launch.call_args_list[1].args[0], [str(runtime / "python/python.exe"), "-I", "-B", "-c", "pass"])
        self.assertEqual(launch.call_args_list[0].kwargs["cwd"], runtime / "python")
        self.assertEqual(launch.call_args_list[0].kwargs["env"]["PATH"], "")
        self.assertEqual(reports[0]["category"], "missing-file")
        self.assertEqual(reports[0]["winerror"], 2)
        self.assertEqual(reports[1]["result"], "passed")
        self.assertNotIn("secret-marker", json.dumps(reports))


if __name__ == "__main__":
    unittest.main()
