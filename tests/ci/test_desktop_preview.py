"""The unsigned preview lane must stay separate from the signed release path."""
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import re
import struct
import tempfile
import unittest
import zipfile

ROOT = Path(__file__).resolve().parents[2]
WORKFLOW = ROOT / ".github/workflows/desktop-preview.yml"


def load(name, filename):
    spec = importlib.util.spec_from_file_location(name, ROOT / "scripts" / filename)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class PreviewWorkflowIsolation(unittest.TestCase):
    def setUp(self):
        self.text = WORKFLOW.read_text(encoding="utf-8")
        self.code = "\n".join(line for line in self.text.splitlines() if not line.lstrip().startswith("#"))

    def test_never_signs_publishes_or_uses_protected_environments(self):
        for forbidden in ("secrets.", "environment:", "TAURI_SIGNING", "SIGNPATH", "gh release",
                          "contents: write", "id-token", "attest", "alphagsm-release-lock",
                          "desktop-release-assets.py", "createUpdaterArtifacts\":true"):
            self.assertNotIn(forbidden, self.code, forbidden)
        self.assertIn("permissions:\n  contents: read", self.code)
        self.assertNotIn("push:", self.code)
        self.assertNotIn("pull_request_target", self.code)

    def test_third_party_actions_are_pinned_to_full_commits(self):
        uses = re.findall(r"uses:\s*(\S+)", self.code)
        self.assertTrue(uses)
        for action in uses:
            self.assertRegex(action, r"^[\w.-]+/[\w./-]+@[0-9a-f]{40}$", action)

    def test_release_workflow_keeps_the_published_core_gate(self):
        release = (ROOT / ".github/workflows/desktop-release.yml").read_text(encoding="utf-8")
        self.assertIn("--ci-readiness", release)
        self.assertIn("needs.select-targets.outputs.core_available == 'true'", release)


class PreviewResourceStaging(unittest.TestCase):
    def archive(self, directory, version, revision, target="linux-x86_64"):
        binary = bytearray(b"\x7fELF\x02\x01" + b"\0" * 58)
        struct.pack_into("<H", binary, 18, 62)
        record = {"schemaVersion": 1, "version": version, "revision": revision, "target": target,
                  "protocolVersion": 1, "repository": "SectorAlpha/AlphaGSM",
                  "sourceUrl": f"https://github.com/SectorAlpha/AlphaGSM/tree/{revision}",
                  "binary": {"path": "bin/alphagsm", "sha256": hashlib.sha256(binary).hexdigest()}}
        path = Path(directory) / f"alphagsm-{version}-{target}.zip"
        with zipfile.ZipFile(path, "w") as archive:
            archive.writestr("bin/alphagsm", bytes(binary))
            archive.writestr("release.json", json.dumps(record))
            for name in ("alphagsm.conf-template", "LICENSE", "CREDITS",
                         "notices/native-libraries.txt", "notices/native-sources.txt"):
                archive.writestr(name, "x\n")
        return path

    def test_stages_a_schema_two_pack_matching_the_release_layout(self):
        staging = load("stage_preview_resources", "stage-preview-resources.py")
        version, revision = "0.0.0-preview.gabc", "a" * 40
        with tempfile.TemporaryDirectory() as temporary:
            archive = self.archive(temporary, version, revision)
            resources, pack_output = Path(temporary, "resources"), Path(temporary, "runtime-pack")
            pack = staging.stage(archive, version, revision, resources, pack_output, target="linux-x86_64")
            manifest = json.loads((resources / "runtime-packs/manifest.json").read_text())
            self.assertEqual(manifest, {"schemaVersion": 2, "packs": [pack]})
            self.assertEqual(pack["alphaGsm"], {"version": version, "revision": revision, "protocolVersion": 1,
                                                "asset": archive.name, "sha256": pack["sha256"]})
            self.assertEqual(json.loads((pack_output / "manifest.json").read_text()), manifest)
            self.assertTrue((resources / "runtime/AlphaGSM/release.json").is_file())
            self.assertTrue(any((resources / "scripts").glob("*.py")))

    def test_rejects_an_archive_from_another_commit(self):
        staging = load("stage_preview_resources_mismatch", "stage-preview-resources.py")
        with tempfile.TemporaryDirectory() as temporary:
            archive = self.archive(temporary, "0.0.0-preview.gabc", "a" * 40)
            with self.assertRaises(ValueError):
                staging.stage(archive, "0.0.0-preview.gabc", "b" * 40, Path(temporary, "resources"),
                              target="linux-x86_64")
            self.assertFalse(Path(temporary, "resources").exists())


class PreviewReadme(unittest.TestCase):
    def test_readme_states_unsigned_preview_commit_and_checksums(self):
        collector = load("collect_preview_bundles", "collect-preview-bundles.py")
        with tempfile.TemporaryDirectory() as temporary:
            bundle = Path(temporary, "bundle")
            (bundle / "deb").mkdir(parents=True)
            (bundle / "deb/app_0.1.0_amd64.deb").write_bytes(b"deb")
            (bundle / "macos").mkdir()
            (bundle / "macos/ignored.app").write_bytes(b"not an installer")
            files = collector.collect(bundle, Path(temporary, "out"))
            self.assertEqual([path.name for path in files], ["app_0.1.0_amd64.deb"])
            text = collector.readme(files, target="linux-x86_64", desktop_revision="d" * 40,
                                    core_revision="c" * 40, core_version="0.0.0-preview.gccc",
                                    run_url="https://example.invalid/run", acceptance="passed")
            self.assertIn("THIS IS NOT A RELEASE", text)
            self.assertIn("unsigned", text)
            self.assertIn("c" * 40, text)
            self.assertIn(hashlib.sha256(b"deb").hexdigest() + "  app_0.1.0_amd64.deb", text)


if __name__ == "__main__":
    unittest.main()
