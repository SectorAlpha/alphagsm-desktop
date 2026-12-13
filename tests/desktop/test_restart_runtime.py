"""Exercise copied subprocess cleanup with the real cross-process state lock.

The supervisor can report its child stopped before it has retired the endpoint
and released ownership. A new start must wait for that cleanup without removing
evidence belonging to a supervisor or game that is still alive.
"""
import ast
import importlib.util
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from types import SimpleNamespace
import unittest

REPO = Path(__file__).resolve().parents[2]
SOURCE_PATH = "src/screen/managed_subprocess.py"
STATE_PATH = REPO / "AlphaGSM/src/utils/state_io.py"
spec = importlib.util.spec_from_file_location("runtime_pack_builder_restart", REPO / "scripts/build-runtime-pack.py")
builder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(builder)
SOURCES = json.loads((REPO / "scripts/runtime-pack-sources.v1.json").read_text(encoding="utf-8"))

OWNER = r'''
import importlib.util
from pathlib import Path
import sys

spec = importlib.util.spec_from_file_location("restart_owner_state_io", sys.argv[1])
state_io = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = state_io
spec.loader.exec_module(state_io)
session = Path(sys.argv[2])
with state_io.state_lock(session / "owner", timeout=0):
    (session / "owner-ready").write_text("ready", encoding="utf-8")
    if sys.stdin.readline().strip() == "cleanup":
        (session / "endpoint.json").unlink()
'''


class ProcessError(Exception):
    """Dependency-free equivalent of the backend's public error type."""


class RestartRuntimeTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix="alphagsm-restart-runtime-test-")
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        for entry in SOURCES["desktopPatches"]:
            patch = json.loads((REPO / entry["path"]).read_text(encoding="utf-8"))
            self.copy_source(patch["path"])
        self.copy_source(SOURCE_PATH)
        builder.apply_desktop_patches(self.root, SOURCES)
        state_spec = importlib.util.spec_from_file_location("restart_runtime_state_io", STATE_PATH)
        self.state_io = importlib.util.module_from_spec(state_spec)
        sys.modules[state_spec.name] = self.state_io
        state_spec.loader.exec_module(self.state_io)
        self.addCleanup(sys.modules.pop, state_spec.name, None)
        self.session = self.root / "logs/.session-target"
        self.session.mkdir(parents=True)
        (self.session / "endpoint.json").write_text(json.dumps({"pid": 12345}), encoding="utf-8")
        self.unrelated = self.session.parent / "other-game.log"
        self.unrelated.write_bytes(b"leave this game alone")

    def copy_source(self, relative):
        target = self.root / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes((REPO / "AlphaGSM" / relative).read_bytes())

    def cleanup_method(self, lock=None):
        target = self.root / SOURCE_PATH
        tree = ast.parse(target.read_text(encoding="utf-8"))
        backend = next(node for node in tree.body if isinstance(node, ast.ClassDef) and node.name == "ManagedSubprocessBackend")
        method = next(node for node in backend.body if isinstance(node, ast.FunctionDef) and node.name == "_remove_stale_session")
        namespace = {"json": json, "shutil": shutil, "ProcessError": ProcessError,
                     "state_lock": lock or self.state_io.state_lock}
        exec(compile(ast.Module(body=[method], type_ignores=[]), str(target), "exec"), namespace)
        return namespace[method.name]

    def start_owner(self):
        owner = subprocess.Popen([sys.executable, "-c", OWNER, str(STATE_PATH), str(self.session)],
                                 stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        self.addCleanup(self.finish_owner, owner)
        deadline = time.monotonic() + 5
        while not (self.session / "owner-ready").exists():
            if owner.poll() is not None:
                self.fail("Owner fixture failed: " + owner.communicate()[1])
            if time.monotonic() >= deadline:
                self.fail("Owner fixture did not acquire the real state lock")
            time.sleep(0.01)
        return owner

    @staticmethod
    def finish_owner(owner, command="release"):
        if owner.poll() is None:
            try:
                owner.communicate(command + "\n", timeout=5)
            except subprocess.TimeoutExpired:
                owner.kill()
                owner.communicate(timeout=5)

    def test_restart_waits_for_supervisor_to_retire_endpoint_and_release_owner(self):
        owner = self.start_owner()
        contended = threading.Event()
        try_lock = self.state_io._try_lock

        def observe_real_contention(descriptor):
            try:
                return try_lock(descriptor)
            except OSError:
                contended.set()
                raise

        self.state_io._try_lock = observe_real_contention
        cleanup = self.cleanup_method()
        errors = []
        probes = []

        def remove_session():
            try:
                cleanup(SimpleNamespace(_is_pid_alive=lambda pid: probes.append(pid) or True), self.session)
            except BaseException as error:
                errors.append(error)

        worker = threading.Thread(target=remove_session)
        worker.start()
        try:
            self.assertTrue(contended.wait(5), "Cleanup must encounter the supervisor's actual process lock")
            self.assertTrue((self.session / "endpoint.json").exists())
            self.finish_owner(owner, "cleanup")
        finally:
            self.finish_owner(owner)
            worker.join(timeout=8)
        self.assertFalse(worker.is_alive(), "Cleanup must finish after ownership is released")
        self.assertEqual(errors, [], "A graceful stop followed by start must wait for supervisor cleanup")
        self.assertEqual(probes, [], "The endpoint must be retired before cleanup inspects stale process evidence")
        self.assertFalse(self.session.exists())
        self.assertEqual(self.unrelated.read_bytes(), b"leave this game alone")

    def test_busy_supervisor_is_refused_after_a_bounded_wait(self):
        owner = self.start_owner()
        started = time.monotonic()
        with self.assertRaisesRegex(ProcessError, "already starting or running"):
            self.cleanup_method()(SimpleNamespace(_is_pid_alive=lambda _pid: True), self.session)
        self.assertLess(time.monotonic() - started, 8)
        self.assertIsNone(owner.poll(), "Busy cleanup must never kill the supervisor")
        self.assertTrue((self.session / "endpoint.json").exists())
        self.assertEqual(self.unrelated.read_bytes(), b"leave this game alone")

    def test_unresponsive_supervisor_with_live_child_keeps_its_evidence(self):
        probes = []
        with self.assertRaisesRegex(ProcessError, "server may still be running"):
            self.cleanup_method()(SimpleNamespace(_is_pid_alive=lambda pid: probes.append(pid) or True), self.session)
        self.assertEqual(probes, [12345])
        self.assertTrue((self.session / "endpoint.json").exists())
        self.assertEqual(self.unrelated.read_bytes(), b"leave this game alone")


if __name__ == "__main__":
    unittest.main()
