"""Exercise opt-in stdin encoding through the exact copied runtime source."""
import ast
from contextlib import nullcontext
import importlib.util
import json
from pathlib import Path
import secrets
import shutil
import sys
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import MagicMock

REPO = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("runtime_builder_input_encoding", REPO / "scripts/build-runtime-pack.py")
builder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(builder)
SOURCES = json.loads((REPO / "scripts/runtime-pack-sources.v1.json").read_text())


class ProcessInputEncodingTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix="alphagsm-input-encoding-test-")
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        paths = {"src/gamemodules/terraria/vanilla.py", "src/server/runtime.py", "src/screen/__init__.py",
                 "src/screen/managed_subprocess.py", "src/screen/supervisor.py"}
        for entry in SOURCES["desktopPatches"]:
            paths.add(json.loads((REPO / entry["path"]).read_text())["path"])
        for relative in paths:
            target = self.root / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes((REPO / "AlphaGSM" / relative).read_bytes())
        builder.apply_desktop_patches(self.root, SOURCES)

    def function(self, path, name, scope, owner=None):
        target = self.root / path
        tree = ast.parse(target.read_text())
        nodes = tree.body if owner is None else next(node for node in tree.body if isinstance(node, ast.ClassDef) and node.name == owner).body
        selected = [node for node in nodes if isinstance(node, ast.FunctionDef) and node.name == name]
        self.assertEqual(len(selected), 1, f"The copied runtime needs {owner or path}.{name}")
        exec(compile(ast.Module(body=selected, type_ignores=[]), str(target), "exec"), scope)
        return scope[name]

    def test_only_windows_vanilla_opts_into_utf16le(self):
        for host, expected in (("windows", "utf-16-le"), ("linux", "utf-8"), ("darwin", "utf-8")):
            with self.subTest(host=host):
                hook = self.function("src/gamemodules/terraria/vanilla.py", "get_process_input_encoding", {"PLATFORM": host})
                self.assertEqual(hook(SimpleNamespace()), expected)
        for path in ("src/gamemodules/terraria/tshock.py", "src/gamemodules/terraria/tmodloader/main.py",
                     "src/gamemodules/teamfortress2/main.py"):
            original = (REPO / "AlphaGSM" / path).read_text()
            self.assertNotIn("get_process_input_encoding", original)

    def runtime_start(self, module):
        launches = []
        scope = {"assert_host_install_requirements": lambda *_args, **_kwargs: None,
                 "platform_support": SimpleNamespace(validate_process_command=lambda *_args, **_kwargs: None,
                                                       PlatformCompatibilityError=ValueError),
                 "resolve_runtime_metadata": lambda _server: {}, "RuntimeError": RuntimeError,
                 "screen": SimpleNamespace(start_screen=lambda *args, **kwargs: launches.append((args, kwargs)))}
        start = self.function("src/server/runtime.py", "start", scope, "ProcessRuntime")
        start(None, SimpleNamespace(name="Friday", module=module), autocreate=True)
        return launches

    def test_process_runtime_forwards_the_module_encoding(self):
        module = SimpleNamespace(get_start_command=lambda *_args, **_kwargs: (["game"], "game folder"),
                                 get_process_input_encoding=lambda _server: "utf-16-le")
        self.assertEqual(self.runtime_start(module), [(("Friday", ["game"]), {"cwd": "game folder", "input_encoding": "utf-16-le"})])

    def test_default_runtime_call_shape_is_unchanged(self):
        module = SimpleNamespace(get_start_command=lambda *_args, **_kwargs: (["game"], "game folder"))
        expected = [(("Friday", ["game"]), {"cwd": "game folder"})]
        self.assertEqual(self.runtime_start(module), expected)
        module.get_process_input_encoding = lambda _server: "utf-8"
        self.assertEqual(self.runtime_start(module), expected)

    def facade(self, backend):
        return self.function("src/screen/__init__.py", "start_screen", {"_get_backend": lambda: backend, "ProcessError": ValueError})

    def test_facade_forwards_opt_in_to_a_capable_backend(self):
        backend = SimpleNamespace(start=MagicMock(), supports_input_encoding=True)
        start = self.facade(backend)
        self.assertIn("input_encoding", __import__("inspect").signature(start).parameters)
        start("Friday", ["game"], cwd="folder", input_encoding="utf-16-le")
        backend.start.assert_called_once_with("Friday", ["game"], cwd="folder", input_encoding="utf-16-le")

    def test_facade_keeps_legacy_utf8_calls_and_rejects_custom_before_start(self):
        backend = SimpleNamespace(start=MagicMock())
        start = self.facade(backend)
        start("Friday", ["game"], cwd="folder")
        backend.start.assert_called_once_with("Friday", ["game"], cwd="folder")
        backend.start.reset_mock()
        self.assertIn("input_encoding", __import__("inspect").signature(start).parameters)
        for encoding in ("utf-16-le", "utf-16", "latin-1", None):
            with self.subTest(encoding=encoding), self.assertRaisesRegex(ValueError, "encoding"):
                start("Friday", ["game"], input_encoding=encoding)
        backend.start.assert_not_called()

    def managed(self):
        scope = {"ProcessError": ValueError, "state_lock": lambda *_args, **_kwargs: nullcontext(),
                 "os": __import__("os"), "sys": sys, "Path": Path, "json": json, "secrets": secrets,
                 "time": time, "shutil": shutil, "helper_launch_options": lambda: {}, "__file__": str(self.root / "src/screen/managed_subprocess.py")}
        for name in ("start", "_start_locked"):
            self.function("src/screen/managed_subprocess.py", name, scope, "ManagedSubprocessBackend")
        return scope

    def test_managed_start_persists_encoding_in_the_private_request(self):
        scope = self.managed()
        self.assertIn("input_encoding", __import__("inspect").signature(scope["start"]).parameters)
        session = self.root / "session"
        launches = []
        def spawn(*args, **kwargs):
            launches.append((args, kwargs))
            (session / "endpoint.json").write_text("{}")
            return SimpleNamespace(poll=lambda: None)
        scope.update(subprocess=SimpleNamespace(Popen=spawn, DEVNULL=-3),
                     write_private_json=lambda path, value: path.write_text(json.dumps(value)))
        backend = SimpleNamespace(_ensure_log_dir=lambda: None, _session_path=lambda _name: session,
                                  _remove_stale_session=lambda _path: None, _rotatelogs=lambda _name: None,
                                  is_running=lambda _name: (session / "endpoint.json").exists(),
                                  logpath=lambda _name: str(self.root / "game.log"))
        backend._start_locked = lambda *args, **kwargs: scope["_start_locked"](backend, *args, **kwargs)
        scope["start"](backend, "Friday", ["game"], "folder", input_encoding="utf-16-le")
        request = json.loads((session / "request.json").read_text())
        self.assertEqual(request["input_encoding"], "utf-16-le")
        self.assertEqual(request["command"], ["game"])
        self.assertEqual(launches[0][1]["stdin"], -3, "The helper must retain detached DEVNULL input")

    def test_managed_rejects_invalid_encoding_before_any_start(self):
        scope = self.managed()
        start = scope["start"]
        self.assertIn("input_encoding", __import__("inspect").signature(start).parameters)
        backend = SimpleNamespace(_ensure_log_dir=MagicMock(), _start_locked=MagicMock())
        for encoding in ("utf-16", "latin-1", "UTF-8", None):
            with self.subTest(encoding=encoding), self.assertRaisesRegex(ValueError, "encoding"):
                start(backend, "Friday", ["game"], input_encoding=encoding)
        backend._ensure_log_dir.assert_not_called()
        backend._start_locked.assert_not_called()

    def serve(self, request, reached_popen=None):
        writer_encodings = []
        process = SimpleNamespace(stdin=object(), pid=12, poll=lambda: 0, wait=lambda: None)
        popen = MagicMock(side_effect=reached_popen) if reached_popen else MagicMock(return_value=process)
        def writer(_pipe, input_encoding="utf-8"):
            writer_encodings.append(input_encoding)
            return SimpleNamespace(close=lambda: None)
        socket_factory = MagicMock()
        socket_factory.return_value.__enter__.return_value.getsockname.return_value = ("127.0.0.1", 1234)
        scope = {"Path": Path, "json": json, "os": SimpleNamespace(name="posix", getpid=lambda: 13),
                 "socket": SimpleNamespace(socket=socket_factory, AF_INET=2, SOCK_STREAM=1),
                 "subprocess": SimpleNamespace(Popen=popen, PIPE=-1), "ConsoleWriter": writer,
                 "external_environment": lambda: {}, "_process_command": lambda command, _cwd: command,
                 "terminate_tree": lambda *_args: None, "publish_stopped_state": lambda _path: None,
                 "write_private_json": lambda path, values: path.write_text(json.dumps(values)),
                 "read_message": lambda _connection: {}}
        target = self.root / "request.json"
        target.write_text(json.dumps({"command": ["game"], "cwd": str(self.root), "log": str(self.root / "game.log"),
                                      "token": "owned-fixture", **request}))
        serve = self.function("src/screen/supervisor.py", "_serve", scope)
        result = None
        try:
            result = serve(target)
        except Exception as error:
            if reached_popen is None or not isinstance(error, reached_popen):
                raise
        return result, popen, writer_encodings

    def test_supervisor_honors_encoding_and_old_requests_keep_utf8(self):
        for request, expected in (({}, "utf-8"), ({"input_encoding": "utf-8"}, "utf-8"),
                                  ({"input_encoding": "utf-16-le"}, "utf-16-le")):
            with self.subTest(request=request):
                result, popen, encodings = self.serve(request)
                self.assertEqual(result, 0)
                self.assertEqual(encodings, [expected])
                self.assertEqual(popen.call_args.kwargs["stdin"], -1)

    def test_supervisor_rejects_invalid_request_encoding_before_spawning(self):
        class ReachedPopen(Exception):
            pass
        for encoding in ("utf-16", "latin-1", None, 12):
            with self.subTest(encoding=encoding):
                result, popen, _ = self.serve({"input_encoding": encoding}, ReachedPopen)
                self.assertFalse(popen.called, "An invalid encoding must not launch a game")
                self.assertEqual(result, 1)


if __name__ == "__main__":
    unittest.main()
