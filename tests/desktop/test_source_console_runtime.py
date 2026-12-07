"""Exercise Source process-console hooks without downloaded games or Python deps."""
import ast
import importlib.util
import inspect
import json
import os
from pathlib import Path
import shlex
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

REPO = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("runtime_pack_builder_source_console", REPO / "scripts/build-runtime-pack.py")
builder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(builder)
SOURCES = json.loads((REPO / "scripts/runtime-pack-sources.v1.json").read_text(encoding="utf-8"))


class PlatformCompatibilityError(Exception):
    pass


class SourceConsoleRuntimeTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix="alphagsm-source-console-test-")
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        paths = {"src/utils/source_console.py", "src/server/runtime.py",
                 "src/utils/valve_server.py", "src/gamemodules/teamfortress2/main.py"}
        for entry in SOURCES["desktopPatches"]:
            paths.add(json.loads((REPO / entry["path"]).read_text(encoding="utf-8"))["path"])
        for relative in paths:
            target = self.root / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes((REPO / "AlphaGSM" / relative).read_bytes())
        builder.apply_desktop_patches(self.root, SOURCES)
        tree = ast.parse((REPO / "AlphaGSM/src/server/platform_support.py").read_text(encoding="utf-8"))
        tree.body = [node for node in tree.body if isinstance(node, ast.FunctionDef)]
        scope = {"Path": Path, "os": os, "shutil": shutil, "PLATFORM": "linux", "ARCH": "x86_64",
                 "PlatformCompatibilityError": PlatformCompatibilityError}
        exec(compile(tree, "platform_support.py", "exec"), scope)
        self.platform_support = SimpleNamespace(**{key: value for key, value in scope.items() if not key.startswith("__")})

    def functions(self, relative, names, scope):
        target = self.root / relative
        tree = ast.parse(target.read_text(encoding="utf-8"))
        tree.body = [node for node in tree.body if isinstance(node, ast.FunctionDef) and node.name in names]
        exec(compile(tree, str(target), "exec"), scope)
        return scope

    def process_helper(self, host="linux"):
        scope = self.functions("src/utils/source_console.py", {"build_source_process_start_command"},
                               {"os": os, "shlex": shlex, "shutil": shutil, "PLATFORM": host,
                                "platform_support": self.platform_support, "ServerError": ValueError})
        self.assertTrue(callable(scope.get("build_source_process_start_command")),
                      "Source needs an opt-in terminal command for managed process consoles")
        return scope["build_source_process_start_command"]

    def test_process_runtime_uses_optional_hook_and_preserves_arguments(self):
        target = self.root / "src/server/runtime.py"
        tree = ast.parse(target.read_text(encoding="utf-8"))
        runtime = next(node for node in tree.body if isinstance(node, ast.ClassDef) and node.name == "ProcessRuntime")
        start = next(node for node in runtime.body if isinstance(node, ast.FunctionDef) and node.name == "start")
        launches = []
        calls = []
        scope = {"assert_host_install_requirements": lambda *args, **kwargs: None,
                 "platform_support": SimpleNamespace(validate_process_command=lambda *args, **kwargs: None,
                                                     PlatformCompatibilityError=PlatformCompatibilityError),
                 "resolve_runtime_metadata": lambda _server: {}, "RuntimeError": RuntimeError,
                 "screen": SimpleNamespace(start_screen=lambda *args, **kwargs: launches.append((args, kwargs)))}
        exec(compile(ast.Module(body=[start], type_ignores=[]), str(target), "exec"), scope)

        def hook(server, *args, **kwargs):
            calls.append((server.name, args, kwargs))
            return ["terminal", "game"], "game folder"

        module = SimpleNamespace(get_start_command=lambda *_args, **_kwargs: (["raw-game"], "raw-folder"),
                                 get_process_start_command=hook)
        server = SimpleNamespace(name="Source fixture", module=module)
        scope["start"](None, server, "extra", choice=3)
        self.assertEqual(calls, [(server.name, ("extra",), {"choice": 3})])
        self.assertEqual(launches, [((server.name, ["terminal", "game"]), {"cwd": "game folder"})])
        del module.get_process_start_command
        scope["start"](None, server)
        self.assertEqual(launches[-1], ((server.name, ["raw-game"]), {"cwd": "raw-folder"}))

    def test_tf2_opts_into_host_terminal_without_changing_raw_or_docker_commands(self):
        calls = []
        raw_getter = lambda _server: (["srcds_run_64", "-game", "tf"], "game folder")
        scope = self.functions("src/gamemodules/teamfortress2/main.py", {"get_process_start_command"},
                               {"get_start_command": raw_getter,
                                "build_source_process_start_command": lambda server, getter: calls.append(getter) or getter(server)})
        self.assertTrue(callable(scope.get("get_process_start_command")), "TF2 must opt into the host terminal relay")
        self.assertEqual(scope["get_process_start_command"](SimpleNamespace()), raw_getter(None))
        self.assertEqual(calls, [raw_getter])
        upstream = ast.parse((REPO / "AlphaGSM/src/gamemodules/teamfortress2/main.py").read_text(encoding="utf-8"))
        copied = ast.parse((self.root / "src/gamemodules/teamfortress2/main.py").read_text(encoding="utf-8"))
        for name in ("get_start_command", "_get_container_start_command"):
            before = next(node for node in upstream.body if isinstance(node, ast.FunctionDef) and node.name == name)
            after = next(node for node in copied.body if isinstance(node, ast.FunctionDef) and node.name == name)
            self.assertEqual(ast.dump(before), ast.dump(after))

    def shared_module(self, engine):
        scope = {"__name__": "gamemodules.source_fixture", "inspect": inspect, "SimpleNamespace": SimpleNamespace,
                 "build_valve_server_setting_schema": lambda **_kwargs: {}, "VALVE_SERVER_CONFIG_SYNC_KEYS": (),
                 "_default_backupfiles": lambda *args: [], "_COMMAND_ARGS": {}, "_COMMAND_DESCRIPTIONS": {}, "updateconfig": None,
                 "wake_source_server_for_a2s": None, "source_query_address": None,
                 "hibernating_source_console_info": None,
                 "import_module": lambda _name: SimpleNamespace(build_source_process_start_command=lambda server, getter: (server, getter))}
        self.functions("src/utils/valve_server.py", {"define_valve_server_module"}, scope)
        exec("MODULE = define_valve_server_module(game_name='Fixture', engine=" + repr(engine) +
             ", steam_app_id=1, game_dir='fixture', executable='srcds_run', default_map='test', max_players=8)", scope)
        return scope

    def test_shared_source_modules_publish_hook_without_affecting_goldsrc(self):
        scope = self.shared_module("source")
        self.assertTrue(callable(scope.get("get_process_start_command")), "Shared Source modules must publish the process hook")
        server = SimpleNamespace()
        self.assertEqual(scope["get_process_start_command"](server), (server, scope["MODULE"].get_start_command))
        self.assertTrue(callable(scope["MODULE"].get_process_start_command))
        goldsrc = self.shared_module("goldsrc")
        self.assertNotIn("get_process_start_command", goldsrc)
        self.assertFalse(hasattr(goldsrc["MODULE"], "get_process_start_command"))

    def test_terminal_preserves_quoted_payload_arguments_and_working_directory(self):
        server = SimpleNamespace(name="Source fixture", module=SimpleNamespace())
        payload = self.root / "native-fixture"
        payload.write_bytes(b"\x7fELF")
        command = [str(payload), "-u", "a game; echo unsafe.py", "a'b", "$(false)"]
        with patch.object(shutil, "which", return_value="/usr/bin/script"):
            wrapped, cwd = self.process_helper()(server, lambda _: (command, "game folder"))
        self.assertEqual(wrapped[:6], ["/usr/bin/script", "--quiet", "--flush", "--return", "--command", shlex.join(command)])
        self.assertEqual(shlex.split(wrapped[5]), command)
        self.assertEqual((wrapped[-1], cwd), ("/dev/null", "game folder"))

    def test_payload_platform_is_checked_before_it_can_be_hidden_by_terminal(self):
        payload = self.root / "wrong-platform.exe"
        payload.write_bytes(b"MZ\x00\x00")
        server = SimpleNamespace(name="Source fixture", module=SimpleNamespace())
        with self.assertRaisesRegex(PlatformCompatibilityError, "PE/Windows"):
            self.process_helper()(server, lambda _: ([str(payload)], str(self.root)))

    def test_known_source_shell_launchers_leave_restart_control_with_the_manager(self):
        server = SimpleNamespace(name="Source fixture", module=SimpleNamespace())
        for launcher in ("./srcds_run", "/game folder/srcds_run_64"):
            for present in (False, True):
                with self.subTest(launcher=launcher, present=present):
                    command = [launcher, "-game", "tf"] + (["-norestart"] if present else [])
                    before = list(command)
                    with patch.object(shutil, "which", return_value="/usr/bin/script"):
                        wrapped, _ = self.process_helper()(server, lambda _: (command, str(self.root)))
                    payload = shlex.split(wrapped[5])
                    self.assertEqual(payload.count("-norestart"), 1)
                    self.assertEqual([value for value in payload if value != "-norestart"], [launcher, "-game", "tf"])
                    self.assertEqual(command, before, "The raw/Docker command must remain unchanged")

    def test_missing_linux_terminal_explains_prerequisite_and_other_hosts_remain_native(self):
        command = ["native-game.exe"]
        server = SimpleNamespace(name="Source fixture", module=SimpleNamespace())
        with patch.object(shutil, "which", return_value=None):
            with self.assertRaisesRegex(ValueError, "util-linux"):
                self.process_helper()(server, lambda _: (command, "game folder"))
        for host in ("windows", "macos"):
            with self.subTest(host=host), patch.object(shutil, "which", side_effect=AssertionError("Do not require Linux script")):
                self.assertEqual(self.process_helper(host)(server, lambda _: (command, "game folder")), (command, "game folder"))

    @unittest.skipUnless(sys.platform.startswith("linux") and shutil.which("script"), "Linux util-linux terminal integration")
    def test_real_terminal_delivers_status_and_graceful_quit_to_a_tty_only_console(self):
        fixture = self.root / "console game.py"
        fixture.write_text("import sys\nassert sys.stdin.isatty() and sys.stdout.isatty()\n"
                           "for line in sys.stdin:\n print('reply:'+line.strip(),flush=True)\n"
                           " if line.strip()=='quit': break\n", encoding="utf-8")
        server = SimpleNamespace(name="Source fixture", module=SimpleNamespace())
        command, cwd = self.process_helper()(server, lambda _: ([sys.executable, "-u", str(fixture)], str(self.root)))
        result = subprocess.run(command, cwd=cwd, input="status\nquit\n", capture_output=True, text=True, timeout=5)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("reply:status", result.stdout)
        self.assertIn("reply:quit", result.stdout)

    @unittest.skipUnless(sys.platform.startswith("linux") and shutil.which("script"), "Linux util-linux terminal integration")
    def test_real_supervisor_forced_cleanup_removes_terminal_child_and_grandchild(self):
        fixture = self.root / "terminal tree.py"
        pidfile = self.root / "owned-pids.json"
        fixture.write_text("import json,os,subprocess,sys,time\nfrom pathlib import Path\n"
                           "child=subprocess.Popen([sys.executable,'-c','import time;time.sleep(120)'])\n"
                           "Path(sys.argv[1]).write_text(json.dumps([os.getpid(),child.pid]))\n"
                           "time.sleep(120)\n", encoding="utf-8")
        server = SimpleNamespace(name="Source fixture", module=SimpleNamespace())
        command, cwd = self.process_helper()(server, lambda _: ([sys.executable, "-u", str(fixture), str(pidfile)], str(self.root)))
        process = subprocess.Popen(command, cwd=cwd, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                   stderr=subprocess.STDOUT, start_new_session=True)
        pids = []

        def alive(pid):
            try:
                return Path("/proc", str(pid), "stat").read_text().split()[2] != "Z"
            except FileNotFoundError:
                return False

        try:
            deadline = time.monotonic() + 5
            while not pidfile.exists() and process.poll() is None and time.monotonic() < deadline:
                time.sleep(0.01)
            self.assertTrue(pidfile.exists(), "The terminal child must start before testing forced teardown")
            pids = json.loads(pidfile.read_text())
            tree = ast.parse((REPO / "AlphaGSM/src/screen/supervisor.py").read_text(encoding="utf-8"))
            tree.body = [node for node in tree.body if isinstance(node, ast.FunctionDef) and node.name == "terminate_tree"]
            scope = {"os": os, "signal": signal, "subprocess": subprocess}
            exec(compile(tree, "supervisor.py", "exec"), scope)
            scope["terminate_tree"](process)
            self.assertEqual([pid for pid in pids if alive(pid)], [], "Forced teardown must not strand the PTY's game descendants")
        finally:
            if process.poll() is None:
                process.kill()
            process.communicate(timeout=5)
            for pid in pids:
                if alive(pid):
                    os.kill(pid, signal.SIGKILL)


if __name__ == "__main__":
    unittest.main()
