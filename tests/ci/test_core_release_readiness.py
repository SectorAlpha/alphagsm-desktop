"""Missing publication must not prevent consumer review or authorize installers."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]

class CoreReadinessTests(unittest.TestCase):
    def invoke(self, root, event="pull_request", ref="refs/pull/4/merge", publish="false", readiness=True):
        command = [sys.executable, str(ROOT / "scripts/binary_release.py"),
                   "--release-lock", str(root / "release-lock.json"), "--github-output", str(root / "outputs")]
        if readiness:
            command.append("--ci-readiness")
        return subprocess.run(command, capture_output=True, text=True, timeout=10,
                              env={**os.environ, "GITHUB_EVENT_NAME": event, "GITHUB_REF": ref,
                                   "PUBLISH_DRAFT": publish})

    def test_pr_validation_reports_unavailable_without_fabricating_a_pin(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            result = self.invoke(root)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn("core_available=false\n", (root / "outputs").read_text())
            self.assertIn("packaging is blocked", result.stdout)
            self.assertFalse((root / "release-lock.json").exists())

    def test_release_and_explicit_draft_requests_fail_before_any_outputs(self):
        for event, ref, publish in [("push", "refs/tags/v0.1.0", "false"),
                                     ("workflow_dispatch", "refs/heads/main", "true")]:
            with self.subTest(event=event), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                result = self.invoke(root, event, ref, publish)
                self.assertNotEqual(result.returncode, 0)
                self.assertFalse((root / "outputs").exists())
                self.assertIn("published", result.stderr)

    def test_validation_dispatch_and_branch_push_can_run_consumer_checks(self):
        for event in ("push", "workflow_dispatch"):
            with self.subTest(event=event), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                result = self.invoke(root, event, "refs/heads/codex/review")
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertIn("core_available=false", (root / "outputs").read_text())

    def test_complete_pin_enables_installers_and_keeps_core_identity(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            origin = "https://github.com/SectorAlpha/AlphaGSM"
            version, revision = "1.2.3", "a" * 40
            targets = [f"{system}-{arch}" for system in ("linux", "macos", "windows") for arch in ("x86_64", "aarch64")]
            lock = {"schemaVersion": 1, "repository": "SectorAlpha/AlphaGSM", "version": version,
                    "revision": revision, "tag": "v" + version, "protocolVersion": 1,
                    "releaseUrl": origin + "/releases/tag/v" + version, "assets": {},
                    "provenance": {"manifestSha256": "c" * 64, "bundleSha256": "d" * 64,
                                   "sourceRef": "refs/heads/master", "workflow": "SectorAlpha/AlphaGSM/.github/workflows/release.yml"}}
            for target in targets:
                name = f"alphagsm-{version}-{target}.zip"
                lock["assets"][target] = {"name": name, "url": origin + "/releases/download/v" + version + "/" + name,
                                          "sha256": "b" * 64, "size": 1024}
            (root / "release-lock.json").write_text(json.dumps(lock))
            result = self.invoke(root, "workflow_dispatch", "refs/heads/main", "true")
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual((root / "outputs").read_text(),
                             f"core_available=true\ncore_revision={revision}\ncore_version={version}\n")

    def test_invalid_existing_pin_never_becomes_an_unavailable_success(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "release-lock.json").write_text(json.dumps({"schemaVersion": 1}))
            result = self.invoke(root)
            self.assertNotEqual(result.returncode, 0)
            self.assertFalse((root / "outputs").exists())

    def test_original_strict_gate_still_requires_the_pin(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            result = self.invoke(root, readiness=False)
            self.assertNotEqual(result.returncode, 0)
            self.assertFalse((root / "outputs").exists())

    def test_invalid_publication_flag_and_unknown_event_fail_closed(self):
        for event, publish in [("pull_request", "yes"), ("unexpected", "false")]:
            with self.subTest(event=event), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                result = self.invoke(root, event, publish=publish)
                self.assertNotEqual(result.returncode, 0)
                self.assertFalse((root / "outputs").exists())

if __name__ == "__main__":
    unittest.main()
