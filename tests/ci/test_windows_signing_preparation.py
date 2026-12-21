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
