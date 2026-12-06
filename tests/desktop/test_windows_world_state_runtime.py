"""The world-state diagnostic reads owned fixtures and never echoes their data."""
import importlib.util
import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

PROBE = Path(__file__).resolve().parents[2] / "tests/desktop/windows-world-state-probe.py"


class WindowsWorldStateTests(unittest.TestCase):
    def setUp(self):
        self.assertTrue(PROBE.is_file(), "The read-only world-state probe is missing")
        spec = importlib.util.spec_from_file_location("windows_world_state_probe", PROBE)
        self.probe = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.probe)

    def test_marker_formats_preserve_exact_readiness_checks_without_log_values(self):
        raw = b"secret-marker chat\nGenerating world: 75%\n[prefix-secret-marker]Listening on port 7777\n: Server started\nEnter a world name: secret-marker\n"
        report = self.probe.summarize_log(raw, 7777)
        self.assertNotIn("secret-marker", json.dumps(report))
        self.assertEqual(report["markerCounts"]["listening"], 1)
        listening = next(item for item in report["markers"] if item["kind"] == "listening")
        self.assertFalse(listening["exactReadinessMatch"])
        self.assertGreater(listening["prefixCharacters"], 0)
        started = next(item for item in report["markers"] if item["kind"] == "started")
        self.assertTrue(started["exactReadinessMatch"])
        self.assertEqual(report["markerCounts"]["prompt"], 1)

    def test_utf16_console_output_is_identified_separately_from_utf8_readiness(self):
        report = self.probe.summarize_log("Listening on port 7777\r\nServer started\r\n".encode("utf-16-le"), 7777)
        self.assertEqual(report["encoding"], "utf-16-le")
        self.assertGreater(report["nulBytes"], 0)
        self.assertEqual(report["markerCounts"]["listening"], 1)
        self.assertFalse(report["utf8Readiness"]["listening"])

    def test_snapshot_is_bounded_read_only_and_does_not_load_secret_fields(self):
        with tempfile.TemporaryDirectory() as temporary:
            profile = Path(temporary)
            data = profile / "data"
            (data / "conf").mkdir(parents=True)
            (data / "logs").mkdir()
            game = data / "game"
            (game / "Worlds").mkdir(parents=True)
            (game / "Worlds/Friday.wld").write_bytes(b"owned world")
            definition = {"dir": str(game), "world": "Friday.wld", "port": 7777, "serverpassword": "secret-marker", "exe_name": "Windows/TerrariaServer.exe"}
            (data / "conf/lan-adventure.json").write_text(json.dumps(definition))
            log = data / "logs/AlphaGSM#lan-adventure.log"
            log.write_bytes(b"secret-marker arbitrary output\n" * 5000 + b"Listening on port 7777\nServer started\n")
            config = profile / "system.conf"
            config.write_text(f"[core]\nalphagsm_path={data}\n")
            before = {path.relative_to(profile): path.read_bytes() for path in profile.rglob("*") if path.is_file()}
            report = self.probe.snapshot(profile, config, profile / "missing-user.conf", "lan-adventure", process_inspector=lambda *_: {"game": {"present": False}})
            self.assertEqual(report["world"], {"exists": True, "bytes": 11})
            self.assertLessEqual(report["log"]["tailBytes"], 65536)
            self.assertGreater(report["log"]["bytes"], report["log"]["tailBytes"])
            self.assertNotIn("secret-marker", json.dumps(report))
            after = {path.relative_to(profile): path.read_bytes() for path in profile.rglob("*") if path.is_file()}
            self.assertEqual(after, before)

    def test_external_configured_storage_is_rejected(self):
        with tempfile.TemporaryDirectory() as temporary:
            profile = Path(temporary)
            config = profile / "system.conf"
            config.write_text("[core]\nalphagsm_path=/outside-owned-profile\n")
            with self.assertRaises(ValueError):
                self.probe.snapshot(profile, config, profile / "user.conf", "lan-adventure")

    def test_runtime_log_reader_calls_actual_adapter_without_constructing_server(self):
        calls = []
        class Runtime:
            def read_logs(self, server, *, lines):
                calls.append((vars(server), lines))
                return "secret-marker arbitrary chat\nListening on port 7777\nServer started\n"
        module = SimpleNamespace(ProcessRuntime=Runtime)
        self.assertTrue(hasattr(self.probe, "read_runtime_log"), "Runtime adapter log-read diagnostic is missing")
        with patch.object(self.probe.importlib, "import_module", return_value=module):
            report = self.probe.read_runtime_log("lan-adventure", 7777)
        self.assertEqual(calls, [({"name": "lan-adventure"}, 200)])
        self.assertEqual((report["result"], report["returnType"]), ("read", "text"))
        self.assertTrue(report["utf8Readiness"]["listening"])
        self.assertNotIn("secret-marker", json.dumps(report))

    def test_runtime_log_failure_is_reported_separately_without_error_values(self):
        self.assertTrue(hasattr(self.probe, "read_runtime_log"), "Runtime adapter log-read diagnostic is missing")
        with patch.object(self.probe.importlib, "import_module", side_effect=FileNotFoundError(2, "secret-marker path")):
            report = self.probe.read_runtime_log("lan-adventure", 7777)
        self.assertEqual(report["result"], "failed")
        self.assertEqual(report["category"], "missing-file")
        self.assertEqual(report["errno"], 2)
        self.assertNotIn("secret-marker", json.dumps(report))


if __name__ == "__main__":
    unittest.main()
