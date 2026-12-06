import contextlib
import importlib.util
import io
import pathlib
import tempfile
import types
import unittest
from unittest.mock import patch

HELPER = pathlib.Path(__file__).parents[1] / "scripts" / "server_connection_helper.py"
spec = importlib.util.spec_from_file_location("server_connection_helper", HELPER)
helper = importlib.util.module_from_spec(spec)
spec.loader.exec_module(helper)


class ServerConnectionHelperTests(unittest.TestCase):
    def inspect_with_state(self, state):
        class Runtime:
            runtime_name = "process"
            def is_running(self, server):
                self.server = server
                print("hidden diagnostic with example-secret")
                return state
        runtime = Runtime()
        server_module = types.ModuleType("server.server")
        server_module.Server = lambda server_id: types.SimpleNamespace(name=server_id)
        runtime_module = types.ModuleType("server.runtime")
        runtime_module.get_runtime = lambda server: runtime
        with tempfile.TemporaryDirectory() as root, patch.dict("os.environ", {"ALPHAGSM_ROOT": root}), patch.dict("sys.modules", {
            "server": types.ModuleType("server"), "server.server": server_module, "server.runtime": runtime_module,
        }):
            output = io.StringIO()
            with contextlib.redirect_stdout(output):
                report = helper.inspect("friday-night")
            self.assertEqual(output.getvalue(), "")
            self.assertEqual(runtime.server.name, "friday-night")
            return report

    def test_reports_authoritative_running_state_without_logs_or_secrets(self):
        self.assertEqual(self.inspect_with_state(True), {"running": True, "runtime": "process"})

    def test_stopped_runtime_is_not_reported_running(self):
        self.assertEqual(self.inspect_with_state(False), {"running": False, "runtime": "process"})

    def test_invalid_status_is_not_coerced_to_running(self):
        with self.assertRaises(RuntimeError):
            self.inspect_with_state("running")


if __name__ == "__main__":
    unittest.main()
