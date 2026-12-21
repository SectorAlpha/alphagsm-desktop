"""Run real Node resource staging against owned source and archive fixtures."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
import zipfile

REPO = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("runtime_pack_builder_stage_test", REPO / "scripts/build-runtime-pack.py")
builder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(builder)


class RuntimeResourceStagingTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix="alphagsm-runtime-stage-test-")
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.repository = self.root / "desktop checkout"
        self.source = self.repository / "AlphaGSM"
        self.source.mkdir(parents=True)
        self.resources = self.repository / "src-tauri/resources"
        self.pack_directory = self.root / "verified runtime"
        self.pack_directory.mkdir()
        for name in ("stage-desktop-resources.mjs", "stage-runtime-source.py", "build-runtime-pack.py"):
            original = REPO / "scripts" / name
            if original.is_file():
                self.write(self.repository / "scripts" / name, original.read_bytes())
        for name in builder.HELPERS:
            self.write(self.repository / "src-tauri/scripts" / name, b"# adjacent checkout helper\n")
        for relative in builder.CLI_SOURCE_PATHS:
            if relative in ("src", "docker", "scripts", "docs"):
                self.write(self.source / relative / "fixture.txt", b"Tracked directory fixture\n")
            else:
                self.write(self.source / relative, ("Tracked " + relative + "\n").encode())
        self.write(self.source / "requirements.txt", b"Adjacent development requirements\n")
        self.write(self.source / "src/main.py", b"print('pinned Git source')\n")
        self.write(self.source / "docs/superpowers/private-plan.md", b"Private planning fixture\n")
        self.write(self.source / "src/__pycache__/tracked.pyc", b"Tracked cache fixture\n")
        self.git("init", "--quiet")
        for key, value in (("user.name", "Staging fixture"), ("user.email", "stage@example.invalid"),
                           ("commit.gpgsign", "false"), ("core.autocrlf", "false"),
                           ("core.hooksPath", str(self.root / "empty-hooks"))):
            self.git("config", key, value)
        self.git("add", "--all")
        self.git("commit", "--quiet", "-m", "Owned source fixture")
        revision = self.git("rev-parse", "HEAD").strip()
        self.write(self.repository / "scripts/runtime-pack-sources.v1.json",
                   json.dumps({"cliSource": {"revision": revision}, "desktopPatches": []}).encode())
        self.write(self.source / "src/main.py", b"print('uncommitted adjacent checkout')\n")
        self.write(self.source / "src/untracked-local.py", b"Untracked developer fixture\n")
        self.write(self.source / "src/local.pyc", b"Generated cache fixture\n")
        self.members = {
            "alphagsm": b"# Verified runtime CLI\n",
            "alphagsm.conf-template": b"# Verified runtime template\n",
            "requirements-runtime.txt": b"# Verified runtime dependencies\n",
            "LICENSE": b"Verified GPL notice\n", "CREDITS": b"Verified attribution\n",
            "src/main.py": b"print('verified patched pack source')\n",
        }
        for name in builder.HELPERS:
            self.members["scripts/" + name] = ("# Verified pack helper " + name + "\n").encode()
        self.make_pack()

    @staticmethod
    def write(path, contents):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(contents)

    def git(self, *arguments):
        return subprocess.check_output(["git", "-C", str(self.source), *arguments], text=True, stderr=subprocess.PIPE)

    def make_pack(self):
        archive = self.pack_directory / "verified-runtime.zip"
        with zipfile.ZipFile(archive, "w") as output:
            for relative, contents in self.members.items():
                output.writestr(relative, contents)
        record = {"target": builder.native_target(), "version": "fixture", "archive": archive.name,
                  "sha256": hashlib.sha256(archive.read_bytes()).hexdigest(), "archiveBytes": archive.stat().st_size,
                  "unpackedBytes": sum(map(len, self.members.values()))}
        self.write(self.pack_directory / "manifest.json", json.dumps({"schemaVersion": 1, "packs": [record]}).encode())

    def stage(self, source_only=False, repository=None):
        repository = repository or self.repository
        environment = dict(os.environ)
        environment.pop("ALPHAGSM_SOURCE_ONLY_TEST_BUILD", None)
        environment.update(ALPHAGSM_RUNTIME_PACK_DIR=str(self.pack_directory), ALPHAGSM_BUILD_PYTHON=sys.executable)
        return subprocess.run([shutil.which("node"), str(repository / "scripts/stage-desktop-resources.mjs"),
                               *( ["--source-only"] if source_only else ["--legacy-source-pack-test"])],
                              cwd=repository, env=environment, capture_output=True, text=True, timeout=20)

    def linked_repository(self):
        alias = self.root / "symlinked desktop checkout"
        try:
            alias.symlink_to(self.repository, target_is_directory=True)
        except OSError as error:
            self.skipTest(f"This host cannot create the fixture directory symlink: {error}")
        return alias

    def test_symlinked_checkout_invocation_runs_both_staging_modes(self):
        alias = self.linked_repository()
        for source_only in (False, True):
            with self.subTest(source_only=source_only):
                result = self.stage(source_only=source_only, repository=alias)
                self.assertEqual(result.returncode, 0, result.stderr)
                source = self.resources / "runtime/AlphaGSM/src/main.py"
                self.assertTrue(source.is_file(), "Successful CLI invocation must actually stage resources")
                expected = b"print('pinned Git source')\n" if source_only else self.members["src/main.py"]
                self.assertEqual(source.read_bytes(), expected)
                marker = "SOURCE-ONLY-TEST.txt" if source_only else "manifest.json"
                self.assertTrue((self.resources / "runtime-packs" / marker).is_file())

    def test_symlinked_checkout_invocation_rejects_unsafe_archives(self):
        alias = self.linked_repository()
        sentinel = self.resources / "runtime/AlphaGSM/keep.txt"
        self.write(sentinel, b"Existing staged source\n")
        self.members["../escape"] = b"Rejected fixture\n"
        self.make_pack()
        result = self.stage(repository=alias)
        self.assertNotEqual(result.returncode, 0, "Symlink invocation must not silently bypass validation")
        self.assertIn("Unsafe archive path", result.stderr)
        self.assertEqual(sentinel.read_bytes(), b"Existing staged source\n")

    def test_legacy_source_pack_test_source_and_helpers_come_from_verified_pack_not_adjacent_checkout(self):
        result = self.stage()
        self.assertEqual(result.returncode, 0, result.stderr)
        source = self.resources / "runtime/AlphaGSM"
        self.assertEqual((source / "src/main.py").read_bytes(), self.members["src/main.py"])
        self.assertFalse((source / "src/untracked-local.py").exists())
        self.assertFalse((source / "src/local.pyc").exists())
        self.assertFalse((source / "docs/superpowers").exists())
        for name in builder.RUNTIME_HELPERS:
            self.assertEqual((self.resources / "scripts" / name).read_bytes(), self.members["scripts/" + name])
        for name in builder.DESKTOP_HELPERS:
            self.assertEqual((self.resources / "scripts" / name).read_bytes(), b"# adjacent checkout helper\n")
        self.assertEqual((source / "LICENSE").read_bytes(), self.members["LICENSE"])

    def test_new_folder_helpers_ship_with_an_existing_verified_runtime_pack(self):
        for name in ("installation_folder_guard.py", "installation_folder_helper.py"):
            self.members.pop("scripts/" + name, None)
            self.write(self.repository / "src-tauri/scripts" / name, b"# current desktop folder helper\n")
        self.make_pack()
        result = self.stage()
        self.assertEqual(result.returncode, 0, result.stderr)
        for name in ("installation_folder_guard.py", "installation_folder_helper.py"):
            self.assertEqual((self.resources / "scripts" / name).read_bytes(), b"# current desktop folder helper\n")

    def test_source_only_uses_pinned_git_blobs_and_excludes_private_files(self):
        result = self.stage(source_only=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        source = self.resources / "runtime/AlphaGSM"
        self.assertEqual((source / "src/main.py").read_bytes(), b"print('pinned Git source')\n")
        self.assertFalse((source / "src/untracked-local.py").exists())
        self.assertFalse((source / "src/__pycache__").exists())
        self.assertFalse((source / "docs/superpowers").exists())
        self.assertTrue((self.resources / "runtime-packs/SOURCE-ONLY-TEST.txt").is_file())

    def test_private_or_unsafe_archives_are_rejected_before_existing_resources_change(self):
        sentinel = self.resources / "runtime/AlphaGSM/keep.txt"
        self.write(sentinel, b"Existing staged source\n")
        for relative in ("src/__pycache__/leak.pyc", "docs/superpowers/plan.md", "../escape"):
            with self.subTest(relative=relative):
                self.members[relative] = b"Rejected fixture\n"
                self.make_pack()
                result = self.stage()
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("Unsafe archive path" if relative == "../escape" else "Private runtime file", result.stderr)
                self.assertEqual(sentinel.read_bytes(), b"Existing staged source\n")
                del self.members[relative]


if __name__ == "__main__":
    unittest.main()
