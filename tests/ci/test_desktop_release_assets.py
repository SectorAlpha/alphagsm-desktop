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
    def signature(self):
        # Well-formed test envelope; cryptographic verification is a separate gate.
        import base64
        encoded = base64.b64encode
        text = (b'untrusted comment: test signature\n' + encoded(b'ED' + b'k'*8 + b's'*64)
                + b'\ntrusted comment: timestamp:1\tversion:0.1.0\n' + encoded(b'g'*64) + b'\n')
        return encoded(text).decode()

    def public_key(self):
        import base64
        return base64.b64encode(b'untrusted comment: test public key\n' +
                                base64.b64encode(b'Ed' + b'k'*8 + b'p'*32) + b'\n').decode()

    def make_signed_target(self, target):
        import io
        import tarfile
        bundle, receipts = self.make_target(target)
        fmt, source, _ = release.updater_package(target, self.version)
        asset = bundle / source
        if fmt == 'app':
            binary = f'{target}/native-mac-executable'.encode()
            asset.parent.mkdir(parents=True, exist_ok=True)
            with tarfile.open(asset, 'w:gz') as archive:
                entry = tarfile.TarInfo('alphagsm-desktop.app/Contents/MacOS/alphagsm-desktop')
                entry.size = len(binary)
                archive.addfile(entry, io.BytesIO(binary))
            report_path = receipts / 'dmg.json'
            report = json.loads(report_path.read_text())
            report['installedSha256'] = hashlib.sha256(binary).hexdigest()
            report_path.write_text(json.dumps(report))
        for _, signed_source, _ in release.updater_packages(target, self.version):
            Path(str(bundle / signed_source) + '.sig').write_text(self.signature())
        return bundle, receipts

    def stage_signed(self):
        for target in release.TARGETS:
            bundle, receipts = self.make_signed_target(target)
            release.stage(target, self.version, bundle, receipts,
                          self.packages / f'desktop-installers-{target}', signed=True)

    def test_updater_uses_native_v2_payloads_and_darwin_target_names(self):
        expected = {
            'windows-x86_64': ('nsis', '-Setup.exe'),
            'windows-aarch64': ('nsis', '-Setup.exe'),
            'linux-x86_64': ('appimage', '.AppImage'),
            'linux-aarch64': ('appimage', '.AppImage'),
            'macos-x86_64': ('app', '.app.tar.gz'),
            'macos-aarch64': ('app', '.app.tar.gz'),
        }
        for target, (fmt, suffix) in expected.items():
            actual_fmt, source, name = release.updater_package(target, self.version)
            self.assertEqual(actual_fmt, fmt)
            self.assertTrue(source.endswith(suffix.lower()) if fmt == 'nsis' else source.endswith(suffix))
            self.assertTrue(name.endswith(suffix))
            self.assertEqual(release.updater_target(target), target.replace('macos-', 'darwin-'))

    def test_signed_stage_requires_a_well_formed_signature_before_writing_output(self):
        target = 'linux-x86_64'
        bundle, receipts = self.make_signed_target(target)
        signature = Path(str(bundle / release.updater_package(target, self.version)[1]) + '.sig')
        for malformed in ('', 'https://example.invalid/file.sig', self.signature()[:-8]):
            signature.write_text(malformed)
            with self.assertRaisesRegex(ValueError, 'signature'):
                release.stage(target, self.version, bundle, receipts, self.downloads, signed=True)
            self.assertFalse(self.downloads.exists())
        signature.unlink()
        with self.assertRaises((ValueError, FileNotFoundError)):
            release.stage(target, self.version, bundle, receipts, self.downloads, signed=True)
        self.assertFalse(self.downloads.exists())

    def test_mac_update_archive_must_contain_the_executable_launched_from_dmg(self):
        target = 'macos-aarch64'
        bundle, receipts = self.make_signed_target(target)
        report_path = receipts / 'dmg.json'
        report = json.loads(report_path.read_text())
        report['installedSha256'] = '0' * 64
        report_path.write_text(json.dumps(report))
        with self.assertRaisesRegex(ValueError, 'launched executable'):
            release.stage(target, self.version, bundle, receipts, self.downloads, signed=True)
        self.assertFalse(self.downloads.exists())

    def test_signed_assembly_verifies_eight_signatures_and_writes_complete_manifest(self):
        from unittest.mock import patch
        self.stage_signed()
        with patch.object(release, 'verify_signature') as verify:
            release.assemble(self.version, self.packages, self.downloads,
                             public_key=self.public_key(), repository='SectorAlpha/alphagsm-desktop')
        self.assertEqual(verify.call_count, 8)
        manifest = json.loads((self.downloads / 'latest.json').read_text())
        self.assertEqual(manifest['version'], self.version)
        self.assertEqual(manifest['notes'], release.release_notes(self.version, 'SectorAlpha/alphagsm-desktop'))
        self.assertEqual(set(manifest['platforms']),
                         {t.replace('macos-', 'darwin-') for t in release.TARGETS}
                         | {'windows-x86_64-msi', 'windows-aarch64-msi'})
        for target in release.TARGETS:
            entry = manifest['platforms'][release.updater_target(target)]
            name = release.updater_package(target, self.version)[2]
            self.assertEqual(entry, {'signature': self.signature(), 'url':
                             f'https://github.com/SectorAlpha/alphagsm-desktop/releases/download/v0.1.0/{name}'})
            self.assertTrue((self.downloads / (name + '.sig')).is_file())
        self.assertEqual(len(list(self.downloads.iterdir())), 24)
        self.assertEqual(len((self.downloads / release.CHECKSUMS).read_text().splitlines()), 23)
        for target in ('windows-x86_64', 'windows-aarch64'):
            name = next(name for fmt, _, name in release.packages(target, self.version) if fmt == 'msi')
            self.assertTrue(manifest['platforms'][target + '-msi']['url'].endswith('/' + name))
        self.assertFalse(any('provenance' in p.name for p in self.downloads.iterdir()))

    def test_signature_verification_rejects_malformed_key_before_calling_minisign(self):
        from unittest.mock import patch
        with patch.object(release.subprocess, 'run') as run:
            with self.assertRaisesRegex(ValueError, 'public key'):
                release.verify_signature(self.root / 'asset', self.signature(), 'placeholder')
        run.assert_not_called()

    def test_signature_verification_invokes_standard_minisign_and_propagates_rejection(self):
        from unittest.mock import patch
        asset = self.root / 'asset'
        asset.write_bytes(b'installer')
        with patch.object(release.subprocess, 'run') as run:
            release.verify_signature(asset, self.signature(), self.public_key())
            call = run.call_args
            self.assertEqual(call.args[0][:3], ['minisign', '-Vm', str(asset)])
            self.assertIn('-P', call.args[0])
            self.assertTrue(call.kwargs['check'])
            run.side_effect = subprocess.CalledProcessError(1, ['minisign'])
            with self.assertRaisesRegex(ValueError, 'signature verification'):
                release.verify_signature(asset, self.signature(), self.public_key())

    def test_unsigned_or_incomplete_set_cannot_create_update_feed(self):
        from unittest.mock import patch
        self.stage_all()
        with patch.object(release, 'verify_signature') as verify:
            with self.assertRaisesRegex(ValueError, 'missing files'):
                release.assemble(self.version, self.packages, self.downloads,
                                 public_key=self.public_key(), repository='SectorAlpha/alphagsm-desktop')
            verify.assert_not_called()
        self.assertFalse(self.downloads.exists())

    def test_signed_transport_provenance_and_signature_rejections_block_feed(self):
        from unittest.mock import patch
        self.stage_signed()
        with patch.object(release, 'verify_signature', side_effect=ValueError('signature verification failed')):
            with self.assertRaisesRegex(ValueError, 'signature verification'):
                release.assemble(self.version, self.packages, self.downloads,
                                 public_key=self.public_key(), repository='SectorAlpha/alphagsm-desktop')
        self.assertFalse(self.downloads.exists())
        provenance = next(self.packages.rglob(release.UPDATER_PROVENANCE))
        document = json.loads(provenance.read_text())
        document['version'] = '9.0.0'
        provenance.write_text(json.dumps(document))
        with patch.object(release, 'verify_signature'):
            with self.assertRaisesRegex(ValueError, 'provenance'):
                release.assemble(self.version, self.packages, self.downloads,
                                 public_key=self.public_key(), repository='SectorAlpha/alphagsm-desktop')
        self.assertFalse(self.downloads.exists())

    def test_unsigned_mode_rejects_signed_extra_files_instead_of_publishing_partial_feed(self):
        self.stage_signed()
        with self.assertRaisesRegex(ValueError, 'missing files'):
            release.assemble(self.version, self.packages, self.downloads)
        self.assertFalse(self.downloads.exists())

    def test_update_urls_reject_injected_repositories_and_unstable_versions(self):
        for repository in ('owner/repo/../../else', 'owner/repo?download=x', 'https://evil.invalid'):
            with self.assertRaises(ValueError):
                release.release_base_url(self.version, repository)
        for version in ('../1.0.0', '0.1.0-beta.1', 'v0.1.0', '01.0.0'):
            with self.assertRaises(ValueError):
                release.release_base_url(version, 'SectorAlpha/alphagsm-desktop')

    def test_signing_is_available_only_for_tag_push_or_explicit_trusted_manual_publication(self):
        self.assertFalse(release.signed_release('pull_request', 'refs/tags/v0.1.0', True, 'main'))
        self.assertFalse(release.signed_release('push', 'refs/heads/codex/work', False, 'main'))
        self.assertFalse(release.signed_release('workflow_dispatch', 'refs/heads/codex/work', False, 'main'))
        self.assertTrue(release.signed_release('push', 'refs/tags/v0.1.0', False, 'main'))
        self.assertTrue(release.signed_release('workflow_dispatch', 'refs/heads/main', True, 'main'))
        self.assertTrue(release.signed_release('workflow_dispatch', 'refs/tags/v0.1.0', True, 'main'))
        with self.assertRaisesRegex(ValueError, 'default branch or a tag'):
            release.signed_release('workflow_dispatch', 'refs/heads/codex/work', True, 'main')

    def test_release_key_must_be_configured_without_logging_its_contents(self):
        from unittest.mock import patch
        for key in ('', '  \n'):
            with patch.dict(release.os.environ, {'TAURI_SIGNING_PRIVATE_KEY': key}):
                with self.assertRaisesRegex(ValueError, 'TAURI_SIGNING_PRIVATE_KEY'):
                    release.require_signing_key(self.public_key(), self.version)
        with patch.dict(release.os.environ, {'TAURI_SIGNING_PRIVATE_KEY': 'throwaway-test-only'}):
            release.require_signing_key(self.public_key(), self.version)
            with self.assertRaisesRegex(ValueError, 'public key'):
                release.require_signing_key('placeholder', self.version)
            with self.assertRaisesRegex(ValueError, 'stable installer version'):
                release.require_signing_key(self.public_key(), '0.1.0-beta.1')

    @unittest.skipUnless(__import__('shutil').which('minisign') and
                         (SCRIPT.parents[1] / 'node_modules/.bin/tauri').is_file(),
                         'requires minisign and the installed Tauri CLI; no production credentials used')
    def test_real_tauri_signatures_verify_for_complete_release_and_reject_altered_payload(self):
        import os
        cli = str(SCRIPT.parents[1] / 'node_modules/.bin/tauri')
        key = self.root / 'throwaway-test.key'
        clean_env = {k: v for k, v in os.environ.items() if not k.startswith('TAURI_SIGNING_')}
        # Capture CLI output: signer generate can print the private key to stdout.
        subprocess.run([cli, 'signer', 'generate', '--ci', '-p', '', '-w', str(key)],
                       env=clean_env, capture_output=True, check=True, timeout=60)
        public_key = Path(str(key) + '.pub').read_text().strip()
        from unittest.mock import patch
        with patch.dict(os.environ, {'TAURI_SIGNING_PRIVATE_KEY': key.read_text(), 'TAURI_SIGNING_PRIVATE_KEY_PASSWORD': ''}):
            self.assertTrue(hasattr(release, 'verify_signing_key'), 'Protected key-pair challenge is required')
            release.verify_signing_key(public_key, self.version)
        for target in release.TARGETS:
            bundle, receipts = self.make_signed_target(target)
            for _, source, _ in release.updater_packages(target, self.version):
                asset = bundle / source
                subprocess.run([cli, 'signer', 'sign', '-f', str(key), '-p', '', '--app-version', self.version, str(asset)],
                               env=clean_env, capture_output=True, check=True, timeout=60)
            release.stage(target, self.version, bundle, receipts,
                          self.packages / f'desktop-installers-{target}', signed=True)
        release.assemble(self.version, self.packages, self.downloads,
                         public_key=public_key, repository='SectorAlpha/alphagsm-desktop')
        manifest = json.loads((self.downloads / 'latest.json').read_text())
        self.assertEqual(len(manifest['platforms']), 8)
        payload = self.downloads / release.updater_package('linux-x86_64', self.version)[2]
        signature = Path(str(payload) + '.sig').read_text().strip()
        other_key = self.root / 'another-throwaway-test.key'
        subprocess.run([cli, 'signer', 'generate', '--ci', '-p', '', '-w', str(other_key)],
                       env=clean_env, capture_output=True, check=True, timeout=60)
        with self.assertRaisesRegex(ValueError, 'signature verification'):
            release.verify_signature(payload, signature, Path(str(other_key) + '.pub').read_text().strip())
        payload.write_bytes(b'altered payload')
        with self.assertRaisesRegex(ValueError, 'signature verification'):
            release.verify_signature(payload, signature, public_key)

    def test_signed_release_requires_both_windows_installer_signatures(self):
        from unittest.mock import patch
        self.stage_signed()
        next(self.packages.rglob('*.msi.sig')).unlink()
        with patch.object(release, 'verify_signature'):
            with self.assertRaisesRegex(ValueError, 'missing files'):
                release.assemble(self.version, self.packages, self.downloads,
                                 public_key=self.public_key(), repository='SectorAlpha/alphagsm-desktop')
        self.assertFalse(self.downloads.exists())

    def test_signature_transport_corruption_is_rejected_by_checksums(self):
        from unittest.mock import patch
        self.stage_signed()
        next(self.packages.rglob('*.sig')).write_text('replaced signature')
        with patch.object(release, 'verify_signature'):
            with self.assertRaisesRegex(ValueError, 'checksum'):
                release.assemble(self.version, self.packages, self.downloads,
                                 public_key=self.public_key(), repository='SectorAlpha/alphagsm-desktop')
        self.assertFalse(self.downloads.exists())

    def test_rehashed_updater_payload_cannot_bypass_native_launch_provenance(self):
        from unittest.mock import patch
        self.stage_signed()
        target = 'linux-aarch64'
        folder = self.packages / ('desktop-installers-' + target)
        name = release.updater_package(target, self.version)[2]
        (folder / name).write_bytes(b'another installer')
        hashes = {path.name: release.digest(path) for path in folder.iterdir()
                  if path.name not in (release.CHECKSUMS, release.UPDATER_PROVENANCE)}
        release.write_checksums(folder, hashes)
        with patch.object(release, 'verify_signature'):
            with self.assertRaisesRegex(ValueError, 'provenance'):
                release.assemble(self.version, self.packages, self.downloads,
                                 public_key=self.public_key(), repository='SectorAlpha/alphagsm-desktop')
        self.assertFalse(self.downloads.exists())

    def test_publication_requires_matching_frontend_rust_and_tauri_versions(self):
        (self.root / 'src-tauri').mkdir()
        (self.root / 'package.json').write_text(json.dumps({'version': self.version}))
        (self.root / 'src-tauri/tauri.conf.json').write_text(json.dumps({'version': self.version}))
        cargo = self.root / 'src-tauri/Cargo.toml'
        cargo.write_text('[package]\nname = "alphagsm-desktop"\nversion = "0.1.0"\n')
        release.validate_release_versions(self.root, self.version)
        for path, replacement in (
            (self.root / 'package.json', json.dumps({'version': '0.2.0'})),
            (cargo, '[package]\nname = "alphagsm-desktop"\nversion = "0.2.0"\n'),
            (self.root / 'src-tauri/tauri.conf.json', json.dumps({'version': '0.2.0'})),
        ):
            original = path.read_text()
            path.write_text(replacement)
            with self.subTest(path=path.name), self.assertRaisesRegex(ValueError, 'version mismatch'):
                release.validate_release_versions(self.root, self.version)
            path.write_text(original)

    def test_version_cli_blocks_mismatch_before_exposing_build_outputs(self):
        import os
        import sys
        (self.root / 'src-tauri').mkdir()
        (self.root / 'package.json').write_text(json.dumps({'version': '0.2.0'}))
        (self.root / 'src-tauri/tauri.conf.json').write_text(json.dumps({'version': self.version}))
        (self.root / 'src-tauri/Cargo.toml').write_text('[package]\nversion = "0.1.0"\n')
        output = self.root / 'github-output'
        env = {**os.environ, 'GITHUB_EVENT_NAME': 'push', 'GITHUB_REF': 'refs/tags/v0.1.0',
               'GITHUB_SHA': 'a' * 40, 'GITHUB_OUTPUT': str(output)}
        result = subprocess.run([sys.executable, '-B', str(SCRIPT), 'version'], cwd=self.root,
                                env=env, capture_output=True, text=True, timeout=10)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('version mismatch', result.stderr)
        self.assertFalse(output.exists())

class PublicTrustInventoryTests(unittest.TestCase):
    setUp = DesktopReleaseTests.setUp
    make_target = DesktopReleaseTests.make_target
    stage_all = DesktopReleaseTests.stage_all
    def test_final_inventory_binds_every_download_and_discloses_native_status(self):
        self.stage_all()
        release.assemble(self.version, self.packages, self.downloads)
        self.assertTrue(hasattr(release, 'write_public_inventory'), 'Public provenance inventory is required')
        release.write_public_inventory(self.downloads, self.version, 'a' * 40)
        inventory = json.loads((self.downloads / 'release-manifest.json').read_text())
        self.assertEqual(inventory['targets'], sorted(release.TARGETS))
        self.assertEqual(len(inventory['files']), 13)
        for record in inventory['files']:
            data = (self.downloads / record['name']).read_bytes()
            self.assertEqual(record['sha256'], hashlib.sha256(data).hexdigest())
            self.assertEqual(record['size'], len(data))
        self.assertEqual(inventory['nativeSigning']['macos-aarch64']['status'], 'unsigned-disclosed')
        self.assertEqual(inventory['nativeSigning']['windows-x86_64']['status'], 'unsigned-bootstrap')
        self.assertIn('Not signed with Apple Developer ID or notarized.', release.release_notes(self.version, 'SectorAlpha/alphagsm-desktop'))

    def test_download_verification_rejects_modified_and_extra_assets(self):
        self.stage_all()
        release.assemble(self.version, self.packages, self.downloads)
        self.assertTrue(hasattr(release, 'write_public_inventory'), 'Public provenance inventory is required')
        release.write_public_inventory(self.downloads, self.version, 'a' * 40)
        with (self.downloads / 'release-manifest.sigstore.json').open('w') as proof:
            proof.write('{}')
        with unittest.mock.patch.object(release, 'verify_public_subject'):
            release.verify_public_downloads(self.downloads, self.version, 'a' * 40, 'refs/heads/main')
            (self.downloads / 'unexpected.exe').write_bytes(b'other')
            with self.assertRaisesRegex(ValueError, 'inventory'):
                release.verify_public_downloads(self.downloads, self.version, 'a' * 40, 'refs/heads/main')
            (self.downloads / 'unexpected.exe').unlink()
            next(self.downloads.glob('*.dmg')).write_bytes(b'modified')
            with self.assertRaisesRegex(ValueError, 'inventory'):
                release.verify_public_downloads(self.downloads, self.version, 'a' * 40, 'refs/heads/main')

class ProtectedSigningTests(unittest.TestCase):
    setUp = DesktopReleaseTests.setUp
    public_key = DesktopReleaseTests.public_key
    def test_challenge_checks_embedded_key_and_sanitizes_signer_failure(self):
        from unittest.mock import patch
        self.assertTrue(hasattr(release, 'verify_signing_key'), 'Protected key-pair challenge is required')
        with patch.dict('os.environ', {'TAURI_SIGNING_PRIVATE_KEY': 'private-value'}):
            with patch.object(release.subprocess, 'run', side_effect=subprocess.CalledProcessError(1, ['signer'], stderr='private-value')):
                with self.assertRaisesRegex(ValueError, 'challenge') as error:
                    release.verify_signing_key(self.public_key(), self.version)
                self.assertNotIn('private-value', str(error.exception))

    def test_release_workflow_attests_and_rechecks_downloaded_draft(self):
        workflow = (SCRIPT.parent.parent / '.github/workflows/desktop-release.yml').read_text()
        self.assertIn('actions/attest-build-provenance@977bb373ede98d70efdf65b84cb5f73e068dcc2a', workflow)
        self.assertIn('release-manifest.sigstore.json', workflow)
        self.assertIn('verify-public-downloads', workflow)
        self.assertIn('gh release download', workflow)
        self.assertIn('verify-signing-key', workflow)
        self.assertNotIn('--no-binary-patching', workflow)

class SignedVersionPolicyTests(unittest.TestCase):
    def test_production_updater_requires_authenticated_version(self):
        settings = json.loads((SCRIPT.parent.parent / 'src-tauri/tauri.conf.json').read_text())
        self.assertTrue(settings['plugins']['updater'].get('requireSignedVersion'),
                        'Production updater must reject unsigned/mismatched version metadata')
