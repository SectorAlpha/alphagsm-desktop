"""Release receipts bind installed launches to exactly one native artifact."""
import importlib.util
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[2] / "scripts/check-installed-desktop.py"


class InstalledLaunchTests(unittest.TestCase):
    def setUp(self):
        self.assertTrue(SCRIPT.is_file(), "native installed-launch checker is missing")
        spec = importlib.util.spec_from_file_location("installed_launch", SCRIPT)
        self.module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.module)
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)

    def test_selects_exactly_one_distributable_from_its_bundle_directory(self):
        directory = self.root / "nsis"
        directory.mkdir()
        installer = directory / "AlphaGSM Ops_0.1.0_arm64-setup.exe"
        installer.touch()
        (directory / "helper.exe").touch()
        self.assertEqual(self.module.find_artifact(self.root, "nsis"), installer)
        (directory / "AlphaGSM Ops_0.1.1_arm64-setup.exe").touch()
        with self.assertRaisesRegex(ValueError, "exactly one"):
            self.module.find_artifact(self.root, "nsis")

    def test_requires_native_runner_and_matching_package_format(self):
        self.module.check_target("windows-aarch64", "msi", "Windows", "ARM64")
        self.module.check_target("macos-x86_64", "dmg", "Darwin", "x86_64")
        for target, kind, system, machine in [
            ("windows-x86_64", "msi", "Windows", "ARM64"),
            ("macos-aarch64", "dmg", "Linux", "aarch64"),
            ("macos-aarch64", "nsis", "Darwin", "arm64"),
        ]:
            with self.assertRaises(ValueError):
                self.module.check_target(target, kind, system, machine)

    def test_keeps_receipt_bound_to_the_observed_pid_file_and_rendered_content(self):
        binary = self.root / "installed-app"
        binary.touch()
        observed = {"pid": 42, "executable": str(binary), "heading": "Server Library", "windowId": 117}
        self.module.check_observation(observed, 42, binary, "dmg")
        for update in ({"pid": 99}, {"heading": ""}, {"windowId": 0}, {"executable": str(self.root)}):
            with self.subTest(update=update), self.assertRaises(ValueError):
                self.module.check_observation({**observed, **update}, 42, binary, "dmg")

    def test_rejects_wrong_native_windows_image_before_launch(self):
        binary = self.root / "app.exe"
        header = bytearray(160)
        header[:2] = b"MZ"
        header[60:64] = (128).to_bytes(4, "little")
        header[128:134] = b"PE\0\0\x64\x86"
        binary.write_bytes(header)
        self.module.check_pe(binary, "windows-x86_64")
        with self.assertRaisesRegex(ValueError, "machine"):
            self.module.check_pe(binary, "windows-aarch64")
        binary.write_bytes(b"not executable")
        with self.assertRaises(ValueError):
            self.module.check_pe(binary, "windows-x86_64")
