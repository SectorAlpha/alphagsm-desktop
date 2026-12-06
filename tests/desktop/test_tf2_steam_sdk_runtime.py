"""Run pinned TF2 and shared Valve hooks against owned SDK destinations."""
import ast
import importlib.util
import json
import os
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch


REPO = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("runtime_pack_builder", REPO / "scripts/build-runtime-pack.py")
builder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(builder)
SOURCES = json.loads((REPO / "scripts/runtime-pack-sources.v1.json").read_text(encoding="utf-8"))


class SteamSdkContract:
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix="alphagsm-tf2-sdk-test-")
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.upstream = REPO / "AlphaGSM" / self.source_path
        self.original_source = self.upstream.read_bytes()
        target = self.root / self.source_path
        target.parent.mkdir(parents=True)
        target.write_bytes(self.original_source)
        self.patch_entry = next((entry for entry in SOURCES["desktopPatches"] if entry["id"] == self.patch_id), None)
        if self.patch_entry:
            builder.apply_desktop_patches(self.root, {"desktopPatches": [self.patch_entry]})
        tree = ast.parse(target.read_text(encoding="utf-8"))
        tree.body = [node for node in tree.body if isinstance(node, ast.FunctionDef) and node.name == self.hook_name]
        self.source = self.root / f"steamcmd/linux{self.bits}/steamclient.so"
        self.source.parent.mkdir(parents=True)
        self.source.write_bytes(b"owned SteamCMD SDK fixture")
        self.destination = self.root / f"steam-sdk/sdk{self.bits}/steamclient.so"
        self.scope = {
            "os": os,
            "steamcmd": SimpleNamespace(STEAMCMD_DIR=str(self.root / "steamcmd")),
            "STEAMCLIENT_DST": str(self.root / "unused-sdk64/steamclient.so"),
            "STEAMCLIENT_32_DST": str(self.root / "unused-sdk32/steamclient.so"),
            "_package_override": lambda name, default: default,
            "ensure_mod_state": lambda server: {"desired": {}, "installed": {}, "autoapply": False},
        }
        self.scope[self.destination_key] = str(self.destination)
        exec(compile(tree, str(target), "exec"), self.scope)

    def prestart(self):
        hook = self.scope[self.hook_name]
        hook(SimpleNamespace()) if self.hook_name == "prestart" else hook()

    def test_patch_is_pinned_and_only_copied_runtime_source_changes(self):
        self.assertIsNotNone(self.patch_entry, "The SDK preservation patch must be pinned in the runtime source lock")
        self.assertEqual(self.upstream.read_bytes(), self.original_source)
        self.assertNotEqual((self.root / self.source_path).read_bytes(), self.original_source)
        provenance = json.loads((self.root / "runtime-patches/applied.json").read_text())
        self.assertEqual(provenance[0]["id"], self.patch_id)

    def test_existing_sdk_files_symlinks_and_directories_are_preserved(self):
        for kind in ("file", "different-link", "dangling-link", "matching-link", "directory"):
            with self.subTest(kind=kind):
                destination = self.root / kind / "steamclient.so"
                destination.parent.mkdir()
                self.scope[self.destination_key] = str(destination)
                if kind == "file":
                    destination.write_bytes(b"existing Steam client SDK")
                elif kind == "different-link":
                    other_sdk = self.root / "other-steamclient.so"
                    other_sdk.write_bytes(b"another existing SDK")
                    destination.symlink_to(other_sdk)
                elif kind == "dangling-link":
                    destination.symlink_to(self.root / "not-downloaded-sdk.so")
                elif kind == "matching-link":
                    destination.symlink_to(self.source)
                else:
                    destination.mkdir()
                    (destination / "keep.txt").write_text("existing directory contents")
                before = destination.lstat()
                link_target = os.readlink(destination) if destination.is_symlink() else None
                error = None
                try:
                    self.prestart()
                except OSError as failure:
                    error = failure
                self.assertIsNone(error, "An existing SDK destination must not be removed or cause prestart to fail")
                after = destination.lstat()
                self.assertEqual((after.st_ino, after.st_mode), (before.st_ino, before.st_mode))
                if link_target is not None:
                    self.assertEqual(os.readlink(destination), link_target)
                elif kind == "file":
                    self.assertEqual(destination.read_bytes(), b"existing Steam client SDK")
                else:
                    self.assertEqual((destination / "keep.txt").read_text(), "existing directory contents")

    def test_missing_sdk_link_is_created_from_existing_steamcmd_source(self):
        self.prestart()
        self.assertTrue(self.destination.is_symlink())
        # Windows readlink exposes the extended-path prefix (\\?\) while the
        # original path need not contain it. Verify the actual file identity.
        self.assertTrue(os.path.samefile(self.destination, self.source))
        self.assertEqual(self.destination.read_bytes(), b"owned SteamCMD SDK fixture")

    def test_missing_source_does_not_create_sdk_directories(self):
        self.source.unlink()
        self.prestart()
        self.assertFalse(self.destination.parent.exists())

    def test_sdk_created_concurrently_is_preserved(self):
        def another_process_wins(source, destination):
            Path(destination).write_bytes(b"concurrently installed Steam SDK")
            raise FileExistsError(destination)

        error = None
        with patch.object(os, "symlink", side_effect=another_process_wins):
            try:
                self.prestart()
            except OSError as failure:
                error = failure
        self.assertIsNone(error, "A concurrent SDK install must remain intact without failing prestart")
        self.assertFalse(self.destination.is_symlink())
        self.assertEqual(self.destination.read_bytes(), b"concurrently installed Steam SDK")


class TF2SteamSdkTests(SteamSdkContract, unittest.TestCase):
    patch_id = "desktop-tf2-preserve-steam-sdk-v1"
    source_path = "src/gamemodules/teamfortress2/main.py"
    hook_name = "prestart"
    destination_key = "STEAMCLIENT_DST"
    bits = "64"


class ValveSteamSdk64Tests(SteamSdkContract, unittest.TestCase):
    patch_id = "desktop-valve-preserve-steam-sdk-v1"
    source_path = "src/utils/valve_server.py"
    hook_name = "_ensure_steamclient_link"
    destination_key = "STEAMCLIENT_DST"
    bits = "64"


class ValveSteamSdk32Tests(ValveSteamSdk64Tests):
    destination_key = "STEAMCLIENT_32_DST"
    bits = "32"


if __name__ == "__main__":
    unittest.main()
