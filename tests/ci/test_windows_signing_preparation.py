"""Windows signing lanes preserve format identity before updater signatures."""
import importlib.util
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('desktop_release_policy', ROOT / 'scripts/desktop-release-assets.py')
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)

class NativePolicyTests(unittest.TestCase):
    def test_reviewed_bootstrap_and_required_modes_are_distinct(self):
        self.assertTrue(hasattr(release, 'ReleasePolicy'), 'Reviewed native ReleasePolicy is required')
        self.assertEqual(release.policy_for('windows-x86_64').mode, 'unsigned-bootstrap')
        required = release.ReleasePolicy(mode='signpath-required', publisher='CN=Approved Publisher')
        with patch.dict(os.environ, {}, clear=True):
            with self.assertRaises(release.SigningUnavailable):
                release.require_native_signing(required)
        self.assertEqual(required.mode, 'signpath-required')
        with self.assertRaises(ValueError):
            release.policy_for('unknown')

    def test_windows_lifecycle_preparation_exists_with_real_format_and_uninstaller_gates(self):
        workflow = ROOT / '.github/workflows/windows-signing-preparation.yml'
        self.assertTrue(workflow.is_file(), 'Native MSI/NSIS preparation must be executable in GitHub')
        text = workflow.read_text()
        for item in ['windows-x86_64', 'windows-aarch64', 'msi', 'nsis', 'verify-windows-signing-lifecycle.py']:
            self.assertIn(item, text)
        production = (ROOT / '.github/actions/windows-native-signing/action.yml').read_text()
        self.assertIn('signpath/github-action-submit-signing-request@f6fab66967157cd0cb21458b70a4dcf0d0c273eb', production)
        self.assertIn('github-artifact-id:', production)
        self.assertIn('uninstaller', production)
        self.assertTrue((ROOT / 'scripts/verify-windows-release.ps1').is_file())
        self.assertTrue((ROOT / 'release/signpath/desktop-application.xml').is_file())

if __name__ == '__main__':
    unittest.main()

class ExactProviderInventoryTests(unittest.TestCase):
    def test_provider_templates_enumerate_owned_files_without_wildcards(self):
        import xml.etree.ElementTree as ET
        expected = {'desktop-application.xml', 'desktop-msi.xml', 'desktop-nsis.xml', 'desktop-uninstaller.xml'}
        for name in expected:
            document = ET.parse(ROOT / 'release/signpath' / name)
            for entry in document.iter():
                self.assertNotIn('*', entry.attrib.get('path', ''))
                self.assertNotIn('max-matches', entry.attrib)
        owned = json.loads((ROOT / 'release/windows-owned-binaries.json').read_text())
        self.assertEqual(owned['application'], 'alphagsm-desktop.exe')
        self.assertEqual(owned['helpers'], [])
        self.assertEqual(owned['generatedUninstaller'], 'uninstall.exe')
        self.assertEqual(set(owned['upstreamWixPlugins']), {'WixUIExtension.dll', 'WixUtilExtension.dll'})

    def test_provider_rejection_and_missing_approval_cannot_be_bootstrap_success(self):
        self.assertTrue(hasattr(release, 'ReleasePolicy'))
        with patch.dict(os.environ, {'SIGNPATH_API_TOKEN': 'private-token'}, clear=True):
            with self.assertRaises(release.SigningUnavailable) as error:
                release.require_native_signing(release.ReleasePolicy('signpath-required', 'CN=Publisher'))
            self.assertNotIn('private-token', str(error.exception))
        with self.assertRaises(ValueError):
            release.require_native_signing(release.ReleasePolicy('unexpected'))

class SigningCredentialIsolationTests(unittest.TestCase):
    def test_native_tool_processes_do_not_inherit_provider_or_updater_secrets(self):
        import sys
        sys.path.insert(0, str(ROOT / 'scripts'))
        import importlib
        native = importlib.import_module('windows-native-signing')
        with patch.dict(os.environ, {'SIGNPATH_API_TOKEN': 'provider-secret', 'TAURI_SIGNING_PRIVATE_KEY': 'updater-secret'}):
            with patch.object(native.subprocess, 'run') as runner:
                native.run(['pwsh', '-NoProfile'])
                environment = runner.call_args.kwargs['env']
                self.assertNotIn('SIGNPATH_API_TOKEN', environment)
                self.assertNotIn('TAURI_SIGNING_PRIVATE_KEY', environment)

class ProviderArtifactPermissionTests(unittest.TestCase):
    def test_actual_provider_callers_can_read_only_their_github_artifacts(self):
        standalone = (ROOT / '.github/workflows/windows-native-signing.yml').read_text()
        candidate = standalone[standalone.index('  candidate:'):]
        self.assertIn('    permissions:\n      contents: read\n      actions: read\n', candidate)
        release_workflow = (ROOT / '.github/workflows/desktop-release.yml').read_text()
        build = release_workflow[release_workflow.index('  build-desktop-bundles:'):release_workflow.index('  assemble-downloads:')]
        self.assertIn('    permissions:\n      contents: read\n      actions: read\n', build)
        self.assertNotIn('actions: write', candidate)
        self.assertNotIn('actions: write', build)

class UpstreamToolOwnershipTests(unittest.TestCase):
    def test_a_project_dll_cannot_be_excluded_by_spoofing_an_sdk_basename(self):
        import importlib
        import sys
        sys.path.insert(0, str(ROOT / 'scripts'))
        native = importlib.import_module('windows-native-signing')
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            dll = root / 'app-resources/System.dll'
            dll.parent.mkdir()
            dll.write_bytes(b'owned helper fixture')
            state_dir = root / 'state'
            native.save(state_dir / 'state.json', {'appPath': str(root / 'app.exe'),
                'artifactPath': str(root / 'installer.msi'), 'format': 'msi',
                'target': 'windows-x86_64', 'applicationSha256': '0' * 64,
                'upstreamPlugins': ['System.dll']})
            with patch.object(native, 'ROOT', root):
                with self.assertRaisesRegex(ValueError, 'Unknown project binary'):
                    native.hook(state_dir, dll)

    def test_reviewed_vendor_dlls_are_preserved_only_in_exact_native_tool_paths(self):
        import importlib
        import sys
        sys.path.insert(0, str(ROOT / 'scripts'))
        native = importlib.import_module('windows-native-signing')
        for target, arch in [('windows-x86_64', 'x64'), ('windows-aarch64', 'arm64')]:
            for fmt, relative in [('msi', f'wix/{arch}/wix/WixUIExtension.dll'),
                                  ('nsis', f'nsis/{arch}/Plugins/x86-unicode/System.dll'),
                                  ('nsis', f'nsis/{arch}/Plugins/x86-unicode/additional/nsis_tauri_utils.dll')]:
                with self.subTest(target=target, relative=relative), tempfile.TemporaryDirectory() as directory:
                    root = Path(directory)
                    dll = root / 'src-tauri/target/release' / relative
                    dll.parent.mkdir(parents=True)
                    dll.write_bytes(b'upstream tool fixture')
                    state_dir = root / 'state'
                    native.save(state_dir / 'state.json', {'appPath': str(root / 'app.exe'),
                        'artifactPath': str(root / 'installer'), 'format': fmt,
                        'target': target, 'upstreamPlugins': [dll.name]})
                    with patch.object(native, 'ROOT', root):
                        native.hook(state_dir, dll)
                    report = json.loads((state_dir / ('upstream-' + dll.name + '.json')).read_text())
                    self.assertFalse(report['signedByDesktop'])
                    self.assertEqual(report['sha256'], native.digest(dll))
