"""Safety and observation contracts for the native Windows world diagnostic."""
import importlib.util
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import types
import unittest
from unittest import mock
import zipfile

SCRIPT = Path(__file__).resolve().parents[2] / "scripts/verify-windows-native-world.py"


class NativeWorldFixtureTests(unittest.TestCase):
    def setUp(self):
        spec = importlib.util.spec_from_file_location("native_world_fixture", SCRIPT)
        self.fixture = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.fixture)

    def function(self, name):
        self.assertTrue(name in vars(self.fixture), f"Missing diagnostic contract: {name}")
        return getattr(self.fixture, name)

    def test_helper_output_only_retains_fixed_messages_and_failure_categories(self):
        report = self.function("safe_helper_output")(
            "Preparing world settings\nsecret-marker arbitrary log\nWorld saved and server started.\n",
            "World setup did not finish [waiting-for-world; timeout]. Check the server logs and its current world before retrying.\nsecret-marker exception\n",
        )
        self.assertEqual(report["messages"], ["Preparing world settings", "World saved and server started."])
        self.assertEqual(report["failures"], [{"phase": "waiting-for-world", "category": "timeout"}])
        self.assertNotIn("secret-marker", json.dumps(report))

    def test_environment_preserves_home_and_isolates_config_storage_and_path(self):
        with tempfile.TemporaryDirectory() as directory:
            profile = Path(directory)
            env = self.function("isolated_environment")(
                profile, profile / "runtime", profile / "system.conf", profile / "user.conf",
                {"HOME": "existing-home", "USERPROFILE": "existing-profile", "PATH": "existing-bin",
                 "PYTHONPATH": "operator-modules", "PYTHONHOME": "operator-python"},
            )
            self.assertEqual((env["HOME"], env["USERPROFILE"]), ("existing-home", "existing-profile"))
            self.assertEqual(env["PATH"], "")
            self.assertNotIn("PYTHONPATH", env)
            self.assertNotIn("PYTHONHOME", env)
            for key in ("ALPHAGSM_CONFIG_LOCATION", "ALPHAGSM_USERCONFIG_LOCATION", "LOCALAPPDATA", "APPDATA"):
                self.assertTrue(Path(env[key]).is_relative_to(profile))

    def test_helper_output_drops_unknown_phases_and_categories(self):
        parse = self.function("safe_helper_output")
        report = parse("arbitrary secret-marker\n", "World setup did not finish [secret-marker; timeout]. Check the server logs and its current world before retrying.\n")
        self.assertEqual(report, {"messages": [], "failures": []})

    def test_stop_observations_keep_only_fixed_cli_and_instrumentation_markers(self):
        parse = self.function("safe_stop_output")
        report = parse("secret-marker path\nWill try and stop server for 5 minutes\nServer isn't stopping after 1 minutes\nKilling Server\n", '\n'.join([
            '{"event":"core-stop-entered"}', '{"event":"exit-input-entered"}',
            '{"event":"exit-input-returned"}', '{"event":"secret-marker"}', 'private error',
        ]))
        self.assertEqual(report, {"coreStopEntered": True, "retryObserved": True, "forceFallbackObserved": True,
                                  "events": ["core-stop-entered", "exit-input-entered", "exit-input-returned"]})
        self.assertNotIn("secret-marker", json.dumps(report))

    def test_exit_input_comparison_reports_only_fixed_post_input_game_markers(self):
        parse = self.function("safe_exit_output")
        value = parse(b"private secret-marker\r\nSaving world data\r\nWorld saved\r\nInvalid command\r\nServer shutting down\r\n")
        self.assertEqual(value, {"savingWorld": True, "worldSaved": True, "invalidCommand": True, "shutdown": True})
        self.assertNotIn("secret-marker", json.dumps(value))

    def test_exit_payload_is_exactly_the_selected_newline_without_a_leading_blank(self):
        payload = self.function("exit_payload")
        self.assertEqual(payload("lf"), "exit\n")
        self.assertEqual(payload("crlf"), "exit\r\n")
        for mode in ("leading-blank", "secret-marker", ""):
            with self.assertRaises(ValueError):
                payload(mode)

    def test_utf16_console_comparison_changes_only_the_owned_extracted_writer_encoder(self):
        configure = self.function("configure_console_input_encoding")
        with tempfile.TemporaryDirectory() as directory:
            profile = Path(directory)
            runtime = profile / "runtime"
            source = runtime / "src/screen/supervisor.py"
            source.parent.mkdir(parents=True)
            original = b'prefix\nself.pending.put_nowait(text.encode("utf-8"))\nsuffix\n'
            source.write_bytes(original)
            baseline = configure(profile, runtime, "utf8")
            self.assertFalse(baseline["diagnosticOverride"])
            self.assertEqual(source.read_bytes(), original)
            report = configure(profile, runtime, "utf16le")
            self.assertTrue(report["diagnosticOverride"])
            self.assertEqual(report["encoding"], "utf-16-le")
            self.assertNotEqual(report["beforeSha256"], report["afterSha256"])
            self.assertEqual(source.read_bytes(), original.replace(b'encode("utf-8")', b'encode("utf-16-le")'))

    def test_console_comparison_rejects_unexpected_source_without_mutating_it(self):
        configure = self.function("configure_console_input_encoding")
        with tempfile.TemporaryDirectory() as directory:
            profile = Path(directory)
            runtime = profile / "runtime"
            source = runtime / "src/screen/supervisor.py"
            source.parent.mkdir(parents=True)
            source.write_bytes(b"different private source")
            with self.assertRaises(ValueError):
                configure(profile, runtime, "utf16le")
            self.assertEqual(source.read_bytes(), b"different private source")

    def test_production_encoding_route_is_observed_without_a_diagnostic_override(self):
        configure = self.function("configure_console_input_encoding")
        with tempfile.TemporaryDirectory() as directory:
            profile = Path(directory)
            runtime = profile / "runtime"
            source = runtime / "src/screen/supervisor.py"
            source.parent.mkdir(parents=True)
            original = b'self.pending.put_nowait(text.encode(self.input_encoding))\n'
            source.write_bytes(original)
            report = configure(profile, runtime, "utf8")
            self.assertEqual(report["encoding"], "runtime-declared")
            self.assertFalse(report["diagnosticOverride"])
            self.assertEqual(report["beforeSha256"], report["afterSha256"])
            with self.assertRaises(ValueError):
                configure(profile, runtime, "utf16le")
            self.assertEqual(source.read_bytes(), original)

    def test_graceful_stop_observations_end_at_thirty_seconds_without_extending_core_timeout(self):
        elapsed = [0]
        snapshots = []
        def sleep(seconds):
            elapsed[0] += seconds
        def snapshot(seconds):
            snapshots.append(seconds)
            return {"seconds": seconds, "running": True}
        reports = self.function("observe_graceful_stop")(
            types.SimpleNamespace(poll=lambda: None), snapshot,
            clock=lambda: elapsed[0], sleep=sleep,
        )
        self.assertEqual(snapshots, [5, 15, 30])
        self.assertEqual(len(reports), 3)
        self.assertEqual(elapsed[0], 30)

    def test_graceful_stop_observation_preserves_an_early_verified_exit(self):
        elapsed = [0]
        def sleep(seconds):
            elapsed[0] += seconds
        reports = self.function("observe_graceful_stop")(
            types.SimpleNamespace(poll=lambda: 0), lambda seconds: {"seconds": seconds, "running": False},
            clock=lambda: elapsed[0], sleep=sleep,
        )
        self.assertEqual(reports, [{"seconds": 5, "running": False}])

    def test_stop_diagnostic_ends_only_its_owned_cli_process_tree_before_comparison(self):
        process = types.SimpleNamespace(pid=12345, poll=lambda: None, wait=mock.Mock())
        stop = self.function("terminate_owned_stop_cli")
        with mock.patch.dict(os.environ, {"SystemRoot": str(Path(tempfile.gettempdir()) / "fixed-windows")}), \
                mock.patch.object(self.fixture.subprocess, "CREATE_NO_WINDOW", 0x08000000, create=True), \
                mock.patch.object(self.fixture.subprocess, "run", return_value=types.SimpleNamespace(returncode=0)) as run:
            self.assertTrue(stop(process))
        arguments = run.call_args.args[0]
        self.assertEqual(arguments[1:], ["/PID", "12345", "/T", "/F"])
        self.assertEqual(Path(arguments[0]).name, "taskkill.exe")
        self.assertNotIn("/IM", arguments)
        process.wait.assert_called_once_with(timeout=10)

    def test_failed_owned_cli_tree_cleanup_cannot_start_the_traced_comparison(self):
        process = types.SimpleNamespace(pid=12345, poll=lambda: None, wait=mock.Mock())
        stop = self.function("terminate_owned_stop_cli")
        with mock.patch.dict(os.environ, {"SystemRoot": str(Path(tempfile.gettempdir()) / "fixed-windows")}), \
                mock.patch.object(self.fixture.subprocess, "CREATE_NO_WINDOW", 0x08000000, create=True), \
                mock.patch.object(self.fixture.subprocess, "run", return_value=types.SimpleNamespace(returncode=1)):
            with self.assertRaises(ValueError):
                stop(process)

    def test_definition_guard_rejects_escaped_game_paths_before_runtime_control(self):
        with tempfile.TemporaryDirectory() as directory:
            profile = Path(directory)
            game = profile / "game-data/servers/native-world-probe"
            (game / "Windows").mkdir(parents=True)
            (game / "Windows/TerrariaServer.exe").write_bytes(b"fixture")
            definition = profile / "server.json"
            values = {"module": "terraria.vanilla", "version": "1462", "dir": str(game),
                      "exe_name": "Windows/TerrariaServer.exe", "world": "native-world-probe.wld", "port": 7777}
            definition.write_text(json.dumps(values))
            validate = self.function("validate_definition")
            validate(profile, definition, 7777)
            values["dir"] = str(profile.parent / "outside-secret-marker")
            definition.write_text(json.dumps(values))
            with self.assertRaises(ValueError):
                validate(profile, definition, 7777)

    def test_helper_is_stopped_before_explicit_runtime_kill_and_false_is_required(self):
        events = []
        helper = types.SimpleNamespace(poll=lambda: None, terminate=lambda: events.append("helper-stop"),
                                       wait=lambda timeout: events.append("helper-wait"))
        def control(command):
            events.append("runtime-" + command)
            return {"running": False}
        finish = self.function("finish_owned_runtime")
        self.assertTrue(finish(helper, control))
        self.assertEqual(events, ["helper-stop", "helper-wait", "runtime-stop"])
        with self.assertRaises(ValueError):
            finish(None, lambda _command: {"running": True})

    def test_observes_both_deadlines_when_helper_finishes_but_game_remains_alive(self):
        elapsed = [0]
        snapshots = []
        def sleep(seconds):
            elapsed[0] += seconds
        def snapshot(seconds):
            snapshots.append(seconds)
            return {"seconds": seconds, "runtime": {"running": True}}
        reports = self.function("observe_world")(
            types.SimpleNamespace(poll=lambda: 0), snapshot,
            clock=lambda: elapsed[0], sleep=sleep,
        )
        self.assertEqual(snapshots, [30, 90])
        self.assertEqual(len(reports), 2)

    def test_returns_at_ninety_seconds_when_helper_is_still_running(self):
        elapsed = [0]
        snapshots = []
        def sleep(seconds):
            elapsed[0] += seconds
        def snapshot(seconds):
            snapshots.append(seconds)
            return {"seconds": seconds, "runtime": {"running": True}}
        try:
            reports = self.function("observe_world")(
                types.SimpleNamespace(poll=lambda: None), snapshot,
                clock=lambda: elapsed[0], sleep=sleep,
            )
        except TimeoutError:
            self.fail("Diagnostic waited for world completion after the 90-second observation")
        self.assertEqual(elapsed[0], 90)
        self.assertEqual(snapshots, [30, 90])
        self.assertEqual(len(reports), 2)

    def test_stuck_helper_is_killed_before_runtime_cleanup(self):
        events = []
        waits = [subprocess.TimeoutExpired("owned-helper", 10), 0]
        def wait(timeout):
            value = waits.pop(0)
            if isinstance(value, Exception):
                raise value
            return value
        helper = types.SimpleNamespace(poll=lambda: None, terminate=lambda: events.append("terminate"),
                                       kill=lambda: events.append("kill"), wait=wait)
        def control(command):
            events.append("runtime-" + command)
            return {"running": False}
        self.assertTrue(self.function("finish_owned_runtime")(helper, control))
        self.assertEqual(events, ["terminate", "kill", "runtime-stop"])

    def test_real_entrypoint_requires_opt_in_before_any_profile_or_download(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "report.json"
            process = subprocess.run([sys.executable, str(SCRIPT), "--runtime-pack-dir", directory,
                                      "--output", str(output)], capture_output=True, text=True, timeout=10,
                                     env={**os.environ, "ALPHAGSM_REAL_WORLD_TEST": "0"})
            self.assertEqual(process.returncode, 1)
            self.assertEqual(json.loads(process.stdout), {"result": "FAIL", "category": "invalid-diagnostic-state"})
            self.assertFalse(output.exists())
            self.assertEqual(list(Path(directory).iterdir()), [])

    def test_even_a_checksum_matched_archive_cannot_extract_outside_profile(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            archive = folder / "runtime.zip"
            with zipfile.ZipFile(archive, "w") as contents:
                contents.writestr("../../outside-secret-marker", "fixture")
            pack = {"target": "windows-x86_64", "archive": archive.name, "archiveBytes": archive.stat().st_size,
                    "sha256": hashlib.sha256(archive.read_bytes()).hexdigest()}
            (folder / "manifest.json").write_text(json.dumps({"schemaVersion": 1, "packs": [pack]}))
            profile = folder / "owned-profile"
            profile.mkdir()
            with self.assertRaisesRegex(ValueError, "Unsafe diagnostic archive entry"):
                self.function("extract_verified_pack")(folder, profile)
            self.assertFalse(any(path.is_file() for path in profile.rglob("*")))


if __name__ == "__main__":
    unittest.main()
