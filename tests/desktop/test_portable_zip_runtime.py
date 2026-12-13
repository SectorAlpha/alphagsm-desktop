"""Exercise the exact copied runtime ZIP branch without installed archive tools."""
import ast
import importlib.util
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import patch
import urllib
import zipfile

REPO = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location("portable_zip_builder", REPO / "scripts/build-runtime-pack.py")
BUILDER = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(BUILDER)
SOURCES = json.loads((REPO / "scripts/runtime-pack-sources.v1.json").read_text(encoding="utf-8"))


class PortableZipTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="alphagsm-portable-zip-")
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        copied = self.root / "runtime"
        targets = {"src/downloadermodules/url.py"}
        for entry in SOURCES["desktopPatches"]:
            targets.add(json.loads((REPO / entry["path"]).read_text(encoding="utf-8"))["path"])
        for name in targets:
            destination = copied / name
            destination.parent.mkdir(parents=True, exist_ok=True)
            destination.write_bytes((REPO / "AlphaGSM" / name).read_bytes())
        BUILDER.apply_desktop_patches(copied, SOURCES)
        source = copied / "src/downloadermodules/url.py"
        tree = ast.parse(source.read_text(encoding="utf-8"))
        tree.body = [node for node in tree.body if isinstance(node, ast.FunctionDef) and node.name == "download"]
        self.scope = {"os": os, "shutil": shutil, "sp": subprocess, "sys": __import__("sys"),
                      "urllib": urllib, "DownloaderError": RuntimeError,
                      "URL_TIMEOUT_SECONDS": 60, "URL_RETRIES": 1,
                      "_download_url": lambda _url, target, **_kwargs: shutil.copyfile(self.archive, target)}
        exec(compile(tree, str(source), "exec"), self.scope)
        self.cache = self.root / "owned cache [test]"
        self.cache.mkdir()
        self.archive = self.root / "source.zip"

    def make_zip(self, entries):
        with zipfile.ZipFile(self.archive, "w") as archive:
            for name, contents, mode in entries:
                info = zipfile.ZipInfo(name)
                # Windows ZipInfo normalizes backslashes in its constructor.
                # Malicious fixtures must retain the publisher's raw spelling.
                info.filename = name
                info.orig_filename = name
                info.create_system = 3
                info.external_attr = mode << 16
                archive.writestr(info, contents)

    def extract(self):
        with patch.dict(os.environ, {"PATH": ""}), patch.object(subprocess, "call", side_effect=AssertionError("ZIP extraction attempted an external tool")):
            self.scope["download"](str(self.cache), ("fixture", "archive.zip", "zip"))

    def test_malicious_zip_fixture_preserves_raw_windows_separator(self):
        with patch.object(zipfile.os, "sep", "\\"):
            self.make_zip([("a\\escape", b"bad", stat.S_IFREG | 0o644)])
        self.assertIn(b"a\\escape", self.archive.read_bytes())
        with patch.object(zipfile.os, "sep", "\\"):
            with self.assertRaisesRegex(RuntimeError, "ZIP"):
                self.extract()

    def test_private_python_extracts_and_refreshes_partial_cache_with_executable_mode(self):
        self.make_zip([("Linux/server.bin", b"real payload", stat.S_IFREG | 0o755)])
        target = self.cache / "Linux/server.bin"
        target.parent.mkdir()
        target.write_bytes(b"partial")
        self.extract()
        self.assertEqual(target.read_bytes(), b"real payload")
        if os.name != "nt":
            self.assertEqual(stat.S_IMODE(target.stat().st_mode), 0o755)

    def test_rejects_unsafe_paths_before_writing_any_archive_member(self):
        for name in ("../escape", "/escape", "C:/escape", "a\\escape", "a/../escape", "file.", "CON", "a/nul.txt", "AUX .txt", "COM\u00b9.log", "CONOUT$", "a/file:stream", "archive.zip"):
            with self.subTest(name=name):
                shutil.rmtree(self.cache)
                self.cache.mkdir()
                self.make_zip([("good.txt", b"must not be written", stat.S_IFREG | 0o644), (name, b"bad", stat.S_IFREG | 0o644)])
                with self.assertRaisesRegex(RuntimeError, "ZIP"):
                    self.extract()
                self.assertFalse((self.cache / "good.txt").exists())

    def test_rejects_links_and_duplicate_case_or_unicode_aliases(self):
        cases = [
            [("link", b"../outside", stat.S_IFLNK | 0o777)],
            [("pipe", b"", stat.S_IFIFO | 0o600)],
            [("A/file", b"one", stat.S_IFREG | 0o644), ("a/other", b"two", stat.S_IFREG | 0o644)],
            [("caf\u00e9", b"one", stat.S_IFREG | 0o644), ("cafe\u0301", b"two", stat.S_IFREG | 0o644)],
            [("same", b"one", stat.S_IFREG | 0o644), ("same", b"two", stat.S_IFREG | 0o644)],
        ]
        for entries in cases:
            with self.subTest(entries=[item[0] for item in entries]):
                shutil.rmtree(self.cache)
                self.cache.mkdir()
                self.make_zip(entries)
                with self.assertRaisesRegex(RuntimeError, "ZIP"):
                    self.extract()

    @unittest.skipIf(os.name == "nt", "Unprivileged Windows test accounts may not create symlinks")
    def test_existing_cache_symlink_cannot_redirect_output(self):
        outside = self.root / "outside"
        outside.mkdir()
        (outside / "keep").write_bytes(b"keep")
        (self.cache / "alias").symlink_to(outside, target_is_directory=True)
        self.make_zip([("alias/keep", b"overwrite", stat.S_IFREG | 0o644)])
        with self.assertRaisesRegex(RuntimeError, "ZIP"):
            self.extract()
        self.assertEqual((outside / "keep").read_bytes(), b"keep")

    def test_insufficient_space_preserves_partial_cache(self):
        target = self.cache / "payload"
        target.write_bytes(b"partial")
        self.make_zip([("payload", b"new complete payload", stat.S_IFREG | 0o6755)])
        with patch.object(shutil, "disk_usage", return_value=SimpleNamespace(free=1)):
            with self.assertRaisesRegex(RuntimeError, "space|ZIP"):
                self.extract()
        self.assertEqual(target.read_bytes(), b"partial")

    @unittest.skipUnless(os.environ.get("ALPHAGSM_TEST_TERRARIA_ZIP"), "Optional real publisher archive")
    def test_real_official_terraria_archive(self):
        self.archive = Path(os.environ["ALPHAGSM_TEST_TERRARIA_ZIP"])
        self.extract()
        self.assertTrue(list(self.cache.glob("*/Windows/TerrariaServer.exe")))
        self.assertTrue(list(self.cache.glob("*/Linux/TerrariaServer.bin.x86_64")))


if __name__ == "__main__":
    unittest.main()
