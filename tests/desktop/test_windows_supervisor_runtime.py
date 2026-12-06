"""Exercise the exact copied supervisor's Windows executable resolution."""
import ast
import importlib.util
import json
import ntpath
from pathlib import Path
import posixpath
import sys
import tempfile
from types import ModuleType, SimpleNamespace
import unittest
from unittest.mock import MagicMock, patch

REPO = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("runtime_builder_windows_supervisor", REPO / "scripts/build-runtime-pack.py")
builder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(builder)
SOURCES = json.loads((REPO / "scripts/runtime-pack-sources.v1.json").read_text())


class WindowsSupervisorCommandTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix="alphagsm-windows-supervisor-test-")
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        for entry in SOURCES["desktopPatches"]:
            record = json.loads((REPO / entry["path"]).read_text())
            target = self.root / record["path"]
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes((REPO / "AlphaGSM" / record["path"]).read_bytes())
        builder.apply_desktop_patches(self.root, SOURCES)
        target = self.root / "src/screen/supervisor.py"
        if not target.exists():
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes((REPO / "AlphaGSM/src/screen/supervisor.py").read_bytes())
        self.tree = ast.parse(target.read_text())
        self.functions = {node.name: node for node in self.tree.body if isinstance(node, ast.FunctionDef)}
        self.assertIn("_process_command", self.functions, "The copied supervisor must resolve explicit relative Windows executables")

    def namespace(self, windows=True):
        scope = {"os": SimpleNamespace(name="nt" if windows else "posix", path=ntpath if windows else posixpath)}
        exec(compile(ast.Module(body=[self.functions["_process_command"]], type_ignores=[]), "copied-supervisor.py", "exec"), scope)
        return scope

    def test_windows_explicit_relative_paths_use_the_requested_game_directory(self):
        resolve = self.namespace()["_process_command"]
        cwd = r"C:\Game data\Friday"
        for executable in ("./Windows/TerrariaServer.exe", "Windows/TerrariaServer.exe", r"Windows\TerrariaServer.exe"):
            with self.subTest(executable=executable):
                original = [executable, "-world", r"C:\Game data\Friday\Worlds\Friday.wld", "-password", "unchanged-argument"]
                resolved = resolve(original, cwd)
                self.assertEqual(resolved, [ntpath.normpath(ntpath.join(cwd, executable)), *original[1:]])
                self.assertEqual(original[0], executable, "Resolution must not mutate the persisted request")

    def test_windows_absolute_unc_and_bare_path_commands_are_preserved(self):
        resolve = self.namespace()["_process_command"]
        for executable in (r"C:\Tools\server.exe", r"\\host\share\server.exe", r"\\?\C:\Tools\server.exe", "java", "dotnet", "python.exe", "C:server.exe", r"C:bin\game.exe"):
            with self.subTest(executable=executable):
                command = [executable, "-jar", "server.jar"]
                self.assertEqual(resolve(command, r"D:\Games\Friday"), command)

    def test_linux_launch_commands_are_unchanged(self):
        resolve = self.namespace(windows=False)["_process_command"]
        for executable in ("./Linux/server.bin", "subdir/server.bin", "/opt/game/server", "java"):
            command = [executable, "world with spaces"]
            self.assertEqual(resolve(command, "/srv/game"), command)

    def test_real_supervisor_popen_receives_resolved_command_and_existing_flags(self):
        scope = self.namespace()
        class ReachedPopen(Exception):
            pass
        launch = MagicMock(side_effect=ReachedPopen)
        job = MagicMock()
        windows_job = ModuleType("screen.windows_job")
        windows_job.WindowsJob = lambda: job
        windows_job.CREATE_SUSPENDED = 4
        scope.update(__package__="screen", Path=Path, json=json,
                     socket=SimpleNamespace(socket=MagicMock(), AF_INET=2, SOCK_STREAM=1),
                     subprocess=SimpleNamespace(Popen=launch, CREATE_NEW_PROCESS_GROUP=512, PIPE=-1),
                     external_environment=lambda: {}, publish_stopped_state=lambda _path: None)
        exec(compile(ast.Module(body=[self.functions["_serve"]], type_ignores=[]), "copied-supervisor.py", "exec"), scope)
        request = self.root / "request.json"
        request.write_text(json.dumps({"command": ["./Windows/server.exe", "unchanged argument"], "cwd": r"C:\Game data", "log": str(self.root / "owned.log")}))
        with patch.dict(sys.modules, {"screen.windows_job": windows_job}), self.assertRaises(ReachedPopen):
            scope["_serve"](request)
        self.assertEqual(launch.call_args.args[0], [r"C:\Game data\Windows\server.exe", "unchanged argument"])
        self.assertEqual(launch.call_args.kwargs["cwd"], r"C:\Game data")
        self.assertEqual(launch.call_args.kwargs["creationflags"], 516)
        self.assertNotIn("shell", launch.call_args.kwargs)
        job.close.assert_called_once()


if __name__ == "__main__":
    unittest.main()
