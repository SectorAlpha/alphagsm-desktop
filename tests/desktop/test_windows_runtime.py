"""Exercise the actual copied CLI's Terraria configuration across host choices.

These tests simulate configuration metadata. Only native Windows acceptance can
prove that Windows process control and the downloaded executable work together.
"""
import ast
import importlib.util
import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest import mock

REPO = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("runtime_pack_builder_windows", REPO / "scripts/build-runtime-pack.py")
builder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(builder)
SOURCES = json.loads((REPO / "scripts/runtime-pack-sources.v1.json").read_text())


class NativeTargetTests(unittest.TestCase):
    def test_windows_architecture_names_resolve_pinned_targets(self):
        for architecture, expected in (("AMD64", "windows-x86_64"), ("ARM64", "windows-aarch64"), ("arm64", "windows-aarch64")):
            with self.subTest(architecture=architecture), mock.patch.object(builder.platform, "system", return_value="Windows"), mock.patch.object(builder.platform, "machine", return_value=architecture):
                self.assertEqual(builder.native_target(), expected)


class WindowsTerrariaTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix="alphagsm-windows-runtime-test-")
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        for entry in SOURCES["desktopPatches"]:
            patch = json.loads((REPO / entry["path"]).read_text())
            destination = self.root / patch["path"]
            destination.parent.mkdir(parents=True, exist_ok=True)
            destination.write_bytes((REPO / "AlphaGSM" / patch["path"]).read_bytes())
        builder.apply_desktop_patches(self.root, SOURCES)
        self.path = self.root / "src/gamemodules/terraria/vanilla.py"
        if not self.path.exists():
            self.path.parent.mkdir(parents=True, exist_ok=True)
            self.path.write_bytes((REPO / "AlphaGSM/src/gamemodules/terraria/vanilla.py").read_bytes())

    def configure(self, host, backend="process", executable=None):
        tree = ast.parse(self.path.read_text())
        # Execute the real configuration functions with network/runtime imports
        # replaced. The assertions exercise executable selection, not imports.
        tree.body = [node for node in tree.body if isinstance(node, ast.FunctionDef)
                     and node.name in {"configure", "_default_executable"}]
        namespace = {
            "PLATFORM": host,
            "settings": SimpleNamespace(user=SimpleNamespace(getsection=lambda section: {"backend": backend})),
            "ServerError": ValueError,
            "resolve_terraria_download": lambda version=None: ("1.4.5.6", "https://example.invalid/terraria.zip"),
            "configure_base": lambda *args, **kwargs: kwargs,
        }
        exec(compile(tree, str(self.path), "exec"), namespace)
        kwargs = {} if executable is None else {"exe_name": executable}
        return namespace["configure"](SimpleNamespace(name="test-world", data={}), False, **kwargs)

    def test_windows_process_uses_windows_server_payload(self):
        self.assertEqual(self.configure("windows")["exe_name"], "Windows/TerrariaServer.exe")

    def test_windows_docker_retains_linux_payload(self):
        self.assertEqual(self.configure("windows", "docker")["exe_name"], "Linux/TerrariaServer.bin.x86_64")

    def test_linux_process_retains_linux_payload(self):
        self.assertEqual(self.configure("linux")["exe_name"], "Linux/TerrariaServer.bin.x86_64")

    def test_explicit_executable_is_preserved(self):
        self.assertEqual(self.configure("windows", executable="custom/server.exe")["exe_name"], "custom/server.exe")

    def test_unsupported_native_os_is_rejected_before_download(self):
        with self.assertRaisesRegex(ValueError, "supported"):
            self.configure("macos")


if __name__ == "__main__":
    unittest.main()
