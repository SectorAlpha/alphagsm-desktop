"""Verify the installed candidate while accounting for Tauri's exact NSIS tag."""
import importlib.util
from pathlib import Path
import unittest

SCRIPT = Path(__file__).resolve().parents[2] / "scripts/verify-windows-installed-binary.py"


class InstalledBinaryTests(unittest.TestCase):
    def verify(self, built, installed):
        self.assertTrue(SCRIPT.is_file(), "The installed candidate verifier is missing")
        spec = importlib.util.spec_from_file_location("installed_candidate", SCRIPT)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module.verify_candidate(built, installed)

    def test_accepts_byte_identical_candidate(self):
        self.assertEqual(self.verify(b"same candidate", b"same candidate")["method"], "byte-identical")

    def test_accepts_only_the_exact_nsis_bundle_marker_change(self):
        built = b"MZ\0compiled bytes\xff__TAURI_BUNDLE_TYPE_VAR_UNK\x80unchanged code"
        installed = built.replace(b"__TAURI_BUNDLE_TYPE_VAR_UNK", b"__TAURI_BUNDLE_TYPE_VAR_NSS")
        report = self.verify(built, installed)
        self.assertEqual(report["method"], "tauri-nsis-marker")
        self.assertEqual(report["installedSha256"], report["expectedInstalledSha256"])
        self.assertNotEqual(report["builtSha256"], report["installedSha256"])

    def test_rejects_code_changes_even_with_the_expected_marker(self):
        built = b"compiled bytes __TAURI_BUNDLE_TYPE_VAR_UNK untouched"
        installed = built.replace(b"_UNK", b"_NSS") + b"unexpected bytes"
        with self.assertRaisesRegex(ValueError, "differs"):
            self.verify(built, installed)

    def test_rejects_wrong_or_ambiguous_bundle_markers(self):
        for built, installed in [
            (b"no marker", b"different image"),
            (b"__TAURI_BUNDLE_TYPE_VAR_UNK" * 2, b"__TAURI_BUNDLE_TYPE_VAR_NSS" * 2),
            (b"__TAURI_BUNDLE_TYPE_VAR_UNK", b"__TAURI_BUNDLE_TYPE_VAR_MSI"),
        ]:
            with self.subTest(built=built):
                with self.assertRaises(ValueError):
                    self.verify(built, installed)


if __name__ == "__main__":
    unittest.main()
