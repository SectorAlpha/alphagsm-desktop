"""Authenticated release pin and maintained-verifier policy regressions."""
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'scripts'))
sys.path.insert(0, str(ROOT / 'tests/desktop'))
import test_binary_release_runtime as fixtures
load = fixtures.load

class PinTrustTests(unittest.TestCase):
    setUp = fixtures.PublishedBinaryTests.setUp
    make_archive = fixtures.PublishedBinaryTests.make_archive
    fetch = fixtures.PublishedBinaryTests.fetch
    add_provenance = fixtures.PublishedBinaryTests.add_provenance
    def test_missing_public_proof_preserves_previous_lock(self):
        output = self.root / 'release-lock.json'
        output.write_bytes(b'previous authenticated lock')
        with self.assertRaisesRegex(ValueError, 'provenance|manifest|proof'):
            load('pin-alphagsm-release').pin_release('v' + self.version, self.revision, output, fetch=self.fetch)
        self.assertEqual(output.read_bytes(), b'previous authenticated lock')

    def test_any_failed_identity_verification_preserves_previous_lock(self):
        self.add_provenance()
        output = self.root / 'release-lock.json'
        output.write_bytes(b'previous authenticated lock')
        pin = load('pin-alphagsm-release')
        for reason in ('workflow', 'repository', 'source SHA', 'ref', 'missing proof'):
            with self.subTest(reason=reason), patch.object(pin, 'verify_subject', side_effect=ValueError('provenance ' + reason)):
                with self.assertRaises(ValueError):
                    pin.pin_release('v' + self.version, self.revision, output, fetch=self.fetch)
                self.assertEqual(output.read_bytes(), b'previous authenticated lock')

    def test_archive_subject_failure_after_verified_manifest_preserves_lock(self):
        self.add_provenance()
        output = self.root / 'release-lock.json'
        output.write_bytes(b'previous authenticated lock')
        pin = load('pin-alphagsm-release')
        with patch.object(pin, 'verify_subject', side_effect=[None, ValueError('archive provenance rejected')]) as verify:
            with self.assertRaises(ValueError):
                pin.pin_release('v' + self.version, self.revision, output, fetch=self.fetch)
            self.assertEqual(verify.call_count, 2)
        self.assertEqual(output.read_bytes(), b'previous authenticated lock')

    def test_manifest_coverage_identity_and_archive_hash_rejections_are_transactional(self):
        import json
        self.add_provenance()
        base = 'https://github.com/SectorAlpha/AlphaGSM/releases/download/v' + self.version + '/'
        original = json.loads(self.payloads[base + 'release-manifest.json'])
        output = self.root / 'release-lock.json'
        output.write_bytes(b'previous authenticated lock')
        pin = load('pin-alphagsm-release')
        for damage in ('revision', 'target', 'extra', 'archive hash', 'native status'):
            document = json.loads(json.dumps(original))
            if damage == 'revision': document['revision'] = '0' * 40
            elif damage == 'target': document['targets'].pop()
            elif damage == 'extra': document['files'].append(document['files'][0])
            elif damage == 'archive hash':
                next(record for record in document['files'] if record['name'].endswith('.zip'))['sha256'] = '0' * 64
            else: document['nativeSigning']['macos-aarch64']['status'] = 'authenticode'
            data = json.dumps(document).encode()
            self.payloads[base + 'release-manifest.json'] = data
            next(asset for asset in self.release['assets'] if asset['name'] == 'release-manifest.json')['size'] = len(data)
            with self.subTest(damage=damage), patch.object(pin, 'verify_subject'):
                with self.assertRaises(ValueError):
                    pin.pin_release('v' + self.version, self.revision, output, fetch=self.fetch)
                self.assertEqual(output.read_bytes(), b'previous authenticated lock')

    def test_older_authenticated_release_cannot_replace_newer_valid_pin(self):
        import json
        self.add_provenance()
        pin = load('pin-alphagsm-release')
        output = self.root / 'release-lock.json'
        with patch.object(pin, 'verify_subject'):
            pin.pin_release('v' + self.version, self.revision, output, fetch=self.fetch)
        newer = json.loads(output.read_bytes())
        newer_version = '9.9.9'
        newer['version'], newer['tag'] = newer_version, 'v' + newer_version
        newer['releaseUrl'] = 'https://github.com/SectorAlpha/AlphaGSM/releases/tag/v' + newer_version
        for target, asset in newer['assets'].items():
            asset['name'] = f'alphagsm-{newer_version}-{target}.zip'
            asset['url'] = f'https://github.com/SectorAlpha/AlphaGSM/releases/download/v{newer_version}/' + asset['name']
        previous = json.dumps(newer, indent=3).encode()
        output.write_bytes(previous)
        with patch.object(pin, 'verify_subject'):
            with self.assertRaisesRegex(ValueError, 'older|rollback'):
                pin.pin_release('v' + self.version, self.revision, output, fetch=self.fetch)
        self.assertEqual(output.read_bytes(), previous)

class VerifierContractTests(unittest.TestCase):
    def module(self):
        self.assertTrue((ROOT / 'scripts/core_provenance.py').is_file(), 'Maintained GitHub provenance adapter is required')
        return load('core_provenance')

    def test_verifier_requires_exact_repo_workflow_source_ref_and_hosted_runner(self):
        verifier = self.module()
        with tempfile.TemporaryDirectory() as directory:
            artifact, bundle = Path(directory, 'payload.zip'), Path(directory, 'proof.json')
            artifact.write_bytes(b'payload'); bundle.write_text('{}')
            def run(command, **kwargs):
                if command[1:] == ['--version']:
                    return subprocess.CompletedProcess(command, 0, 'gh version 2.83.2 (2025-11-20)\n', '')
                if command[-1] == '--help':
                    return subprocess.CompletedProcess(command, 0, ' '.join(verifier.REQUIRED_FLAGS), '')
                for flag, expected in [('--repo', 'SectorAlpha/AlphaGSM'), ('--signer-workflow', 'SectorAlpha/AlphaGSM/.github/workflows/release.yml'), ('--source-digest', 'a' * 40), ('--source-ref', 'refs/heads/master'), ('--cert-oidc-issuer', 'https://token.actions.githubusercontent.com')]:
                    self.assertEqual(command[command.index(flag) + 1], expected)
                self.assertIn('--bundle', command)
                self.assertIn('--deny-self-hosted-runners', command)
                return subprocess.CompletedProcess(command, 0, '', '')
            with patch('subprocess.run', side_effect=run):
                verifier.verify_subject(artifact, bundle, revision='a' * 40, source_ref='refs/heads/master', version='1.2.3')
            for ref in ['refs/heads/attacker', 'refs/tags/v9.9.9', 'refs/pull/1/merge']:
                with self.subTest(ref=ref), patch('subprocess.run') as runner:
                    with self.assertRaises(ValueError):
                        verifier.verify_subject(artifact, bundle, revision='a' * 40, source_ref=ref, version='1.2.3')
                    runner.assert_not_called()

    def test_failed_verification_is_sanitized_without_weaker_retry(self):
        verifier = self.module()
        with tempfile.TemporaryDirectory() as directory:
            artifact, bundle = Path(directory, 'payload.zip'), Path(directory, 'proof.json')
            artifact.write_bytes(b'payload'); bundle.write_text('{}')
            with patch.object(verifier, 'require_gh'), patch('subprocess.run', side_effect=subprocess.CalledProcessError(1, 'gh', stderr='secret-token')) as runner:
                with self.assertRaisesRegex(ValueError, 'provenance') as error:
                    verifier.verify_subject(artifact, bundle, revision='a' * 40, source_ref='refs/heads/master', version='1.2.3')
                self.assertNotIn('secret-token', str(error.exception))
                self.assertEqual(runner.call_count, 1)

if __name__ == '__main__':
    unittest.main()
