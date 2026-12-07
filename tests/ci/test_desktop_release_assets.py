import hashlib
import importlib.util
import json
import subprocess
from pathlib import Path
import tempfile
import unittest


SCRIPT = Path(__file__).resolve().parents[2] / "scripts/desktop-release-assets.py"
spec = importlib.util.spec_from_file_location("desktop_release", SCRIPT)
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)


class DesktopReleaseTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.packages = self.root / "packages"
        self.downloads = self.root / "downloads"
        self.version = "0.1.0"

    def make_target(self, target):
        receipts = self.root / "evidence" / target
        receipts.mkdir(parents=True)
        bundle = self.root / "build" / target
        for fmt, source, _ in release.packages(target, self.version):
            asset = bundle / source
            asset.parent.mkdir(parents=True, exist_ok=True)
            asset.write_bytes(f"{target}/{fmt}".encode())
            report = {"target": target, "format": fmt, "passed": True,
                      "sha256": hashlib.sha256(asset.read_bytes()).hexdigest()}
            (receipts / f"{fmt}.json").write_text(json.dumps(report))
        (bundle / "private-build.log").write_text("not an installer")
        return bundle, receipts

    def stage_all(self):
        for target in release.TARGETS:
            bundle, receipts = self.make_target(target)
            release.stage(target, self.version, bundle, receipts, self.packages / f"desktop-installers-{target}")

    def test_only_twelve_tested_installers_and_checksums_reach_release(self):
        self.stage_all()
        release.assemble(self.version, self.packages, self.downloads)
        files = sorted(p.name for p in self.downloads.iterdir())
        self.assertEqual(len(files), 13)
        sums = (self.downloads / "SHA256SUMS.txt").read_text().splitlines()
        self.assertEqual(len(sums), 12)
        for row in sums:
            checksum, name = row.split("  ")
            self.assertEqual(hashlib.sha256((self.downloads / name).read_bytes()).hexdigest(), checksum)
        self.assertFalse(any("private" in name for name in files))

    def test_staging_rejects_replaced_installer_and_missing_proof(self):
        target = "windows-aarch64"
        bundle, receipts = self.make_target(target)
        (bundle / next(release.packages(target, self.version))[1]).write_bytes(b"other build")
        with self.assertRaisesRegex(ValueError, "launch evidence"):
            release.stage(target, self.version, bundle, receipts, self.downloads)
        (receipts / "nsis.json").unlink()
        with self.assertRaises((ValueError, FileNotFoundError)):
            release.stage(target, self.version, bundle, receipts, self.downloads)

    def test_missing_architecture_blocks_assembly(self):
        self.packages.mkdir()
        with self.assertRaisesRegex(ValueError, "Missing required build"):
            release.assemble(self.version, self.packages, self.downloads)

    def test_transport_corruption_blocks_assembly(self):
        self.stage_all()
        asset = next(self.packages.rglob("*.dmg"))
        asset.write_bytes(b"not the tested download")
        with self.assertRaisesRegex(ValueError, "checksum"):
            release.assemble(self.version, self.packages, self.downloads)

    def test_existing_lightweight_and_annotated_tags_must_point_to_the_tested_commit(self):
        repo = self.root / "tags"
        subprocess.run(["git", "init", "--quiet", str(repo)], check=True)
        def git(*args):
            return subprocess.check_output(["git", "-C", str(repo), "-c", "user.name=Release Test",
                                            "-c", "user.email=release@example.invalid", *args],
                                           text=True).strip()
        git("commit", "--allow-empty", "-m", "first")
        tested = git("rev-parse", "HEAD")
        git("tag", "v1.0.0")
        git("tag", "-a", "v2.0.0", "-m", "annotated")
        git("commit", "--allow-empty", "-m", "other build")
        other = git("rev-parse", "HEAD")
        for tag in ("v1.0.0", "v2.0.0"):
            release.verify_release_tag(str(repo), tag, tested)
            with self.assertRaisesRegex(ValueError, "different commit"):
                release.verify_release_tag(str(repo), tag, other)
        release.verify_release_tag(str(repo), "v3.0.0", other)

    def test_release_tag_matches_the_version_inside_installers(self):
        self.assertEqual(release.runtime_tag("0.1.0", "refs/heads/main", "", True, "a"*40), "v0.1.0")
        self.assertEqual(release.runtime_tag("0.1.0", "refs/tags/v0.1.0", "", False, "a"*40), "v0.1.0")
        for ref, requested in [("refs/tags/v9.0.0", ""), ("refs/heads/main", "9.0.0")]:
            with self.assertRaisesRegex(ValueError, "installer version"):
                release.runtime_tag("0.1.0", ref, requested, True, "a"*40)
        with self.assertRaises(ValueError):
            release.runtime_tag("0.1.0", "refs/heads/main", "../bad", False, "a"*40)
