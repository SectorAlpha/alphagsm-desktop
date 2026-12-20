"""Portable guards for the native installed-Windows archive acceptance lane."""
import importlib.util
import json
import os
from pathlib import Path
import shutil
import sys
import tempfile
import unittest

import test_binary_release_runtime as fixtures

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "scripts"))


def load(name):
    source = REPO / "scripts" / (name + ".py")
    if not source.is_file():
        raise AssertionError("Missing archive acceptance implementation: " + source.name)
    spec = importlib.util.spec_from_file_location(name.replace("-", "_"), source)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class InstalledRuntimePackTests(unittest.TestCase):
    def setUp(self):
        self.fixture = fixtures.PublishedBinaryTests()
        self.fixture.setUp()
        self.addCleanup(self.fixture.temp.cleanup)
        self.lock = self.fixture.pin()
        self.pack = self.fixture.root / "installed/runtime-packs"
        load("build-binary-runtime-pack").collect(
            self.lock, "windows-x86_64", self.pack, fetch=self.fixture.fetch)
        self.manifest = self.pack / "manifest.json"

    def verify(self, lock=True):
        return load("installed_runtime_pack").verify_installed_pack(
            self.manifest, "windows-x86_64", self.lock if lock else None)

    def test_schema_two_requires_the_exact_release_pin(self):
        report = self.verify()
        self.assertEqual(report["schemaVersion"], 2)
        self.assertEqual(report["sha256"], json.loads(self.lock.read_text())["assets"]["windows-x86_64"]["sha256"])
        with self.assertRaisesRegex(ValueError, "release lock"):
            self.verify(lock=False)

    def test_rejects_manifest_identity_or_checksum_changes_even_when_archive_exists(self):
        original = self.manifest.read_text()
        for damage in ("revision", "checksum", "target", "entrypoint"):
            with self.subTest(damage=damage):
                value = json.loads(original)
                pack = value["packs"][0]
                if damage == "revision":
                    pack["alphaGsm"]["revision"] = "2" * 40
                elif damage == "checksum":
                    pack["sha256"] = "0" * 64
                elif damage == "target":
                    pack["target"] = "windows-aarch64"
                else:
                    pack["entryPoints"]["cli"] = "bin/other.exe"
                self.manifest.write_text(json.dumps(value))
                with self.assertRaises(ValueError):
                    self.verify()

    def test_changed_archive_is_rejected_before_extraction(self):
        archive = next(self.pack.glob("*.zip"))
        archive.write_bytes(archive.read_bytes() + b"tampered")
        with self.assertRaisesRegex(ValueError, "checksum|size"):
            self.verify()

    def test_another_release_revision_cannot_reuse_installed_resources(self):
        pin = json.loads(self.lock.read_text())
        pin["revision"] = "2" * 40
        self.lock.write_text(json.dumps(pin))
        with self.assertRaisesRegex(ValueError, "identity"):
            self.verify()

    def test_legacy_schema_one_still_verifies_its_original_archive(self):
        value = json.loads(self.manifest.read_text())
        value["schemaVersion"] = 1
        value["packs"][0].pop("alphaGsm")
        self.manifest.write_text(json.dumps(value))
        self.assertEqual(self.verify(lock=False)["schemaVersion"], 1)

    def test_rejects_unsafe_archive_names_and_multiple_installed_packs(self):
        original = self.manifest.read_text()
        for damage in ("../outside.zip", "C:outside.zip", "multiple"):
            with self.subTest(damage=damage):
                value = json.loads(original)
                if damage == "multiple":
                    value["packs"].append(value["packs"][0])
                else:
                    value["packs"][0]["archive"] = damage
                self.manifest.write_text(json.dumps(value))
                with self.assertRaises(ValueError):
                    self.verify()


class ArchiveProfileTests(unittest.TestCase):
    def test_child_environment_excludes_host_python_source_and_global_config(self):
        with tempfile.TemporaryDirectory() as temporary:
            profile = Path(temporary)
            tools = profile / "archive-tools"
            tools.mkdir()
            base = {**os.environ, "PATH": "host-python-and-alphagsm",
                    "PYTHONPATH": "host-source", "PYTHONHOME": "host-python",
                    "ALPHAGSM_CONFIG_LOCATION": "real-system.conf",
                    "ALPHAGSM_USERCONFIG_LOCATION": "real-user.conf"}
            env = load("verify-windows-backups").isolated_environment(profile, tools, base)
            self.assertNotIn("host-python", env["PATH"])
            self.assertNotIn("PYTHONPATH", env)
            self.assertNotIn("PYTHONHOME", env)
            self.assertEqual(env["ALPHAGSM_CONFIG_LOCATION"], str(profile / "alphagsm.conf"))
            self.assertEqual(env["ALPHAGSM_USERCONFIG_LOCATION"], str(profile / "user.conf"))

    def test_missing_archive_tools_fail_with_actionable_prerequisite(self):
        with tempfile.TemporaryDirectory() as temporary:
            with self.assertRaisesRegex(ValueError, "zip.*unzip|archiv.*prerequisite"):
                load("verify-windows-backups").stage_archive_tools(Path(temporary), Path(temporary) / "tools")

    @unittest.skipUnless(os.environ.get("ALPHAGSM_TEST_ARCHIVE_CORE"), "Opt-in actual compiled-core portable roundtrip")
    def test_actual_compiled_core_roundtrip_and_failure_preserve_previous_archive(self):
        with tempfile.TemporaryDirectory(prefix="alphagsm-archive-portable-") as temporary:
            root = Path(temporary)
            tools = root / "archive-tools"
            tools.mkdir()
            for tool in ("zip", "unzip"):
                found = shutil.which(tool)
                self.assertIsNotNone(found, "Real zip/unzip are prerequisites")
                shutil.copy2(found, tools / tool)
            probe = load("verify-windows-backups")
            env = probe.isolated_environment(root, tools, os.environ)
            result = probe.exercise_archives(Path(os.environ["ALPHAGSM_TEST_ARCHIVE_CORE"]), root, env)
            self.assertTrue(result["restoredBytesVerified"])
            self.assertNotEqual(result["failedBackupExitCode"], 0)
            self.assertTrue(result["previousArchivePreserved"])


if __name__ == "__main__":
    unittest.main()
