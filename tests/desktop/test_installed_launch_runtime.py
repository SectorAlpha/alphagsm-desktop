"""Release receipts bind installed launches to exactly one native artifact."""
import ctypes
import importlib.util
import json
import tempfile
import unittest
from unittest import mock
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
        installer = directory / "alphagsm-desktop_0.1.0_arm64-setup.exe"
        installer.touch()
        (directory / "helper.exe").touch()
        self.assertEqual(self.module.find_artifact(self.root, "nsis"), installer)
        (directory / "alphagsm-desktop_0.1.1_arm64-setup.exe").touch()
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

    def test_apple_lipo_takes_the_binary_before_the_variadic_architecture_list(self):
        binary = self.root / "alphagsm-desktop.app" / "Contents/MacOS/alphagsm-desktop"
        for target, architecture in (("macos-x86_64", "x86_64"), ("macos-aarch64", "arm64")):
            with self.subTest(target=target), mock.patch.object(self.module, "run") as run:
                # Stop at lipo; reaching its invocation does not need a macOS GUI.
                run.side_effect = OSError("lipo invoked")
                directory = self.root / architecture
                directory.mkdir()
                with self.assertRaisesRegex(OSError, "lipo invoked"):
                    self.module.launch(binary, "dmg", target, directory)
                run.assert_called_once_with(["lipo", binary, "-verify_arch", architecture])

    def test_msi_launch_uses_the_owning_product_component_even_when_installdir_changes(self):
        artifact = self.root / "alphagsm-desktop.msi"
        registered = self.root / "Windows Installer path" / "alphagsm-desktop.exe"
        registered.parent.mkdir()
        registered.touch()
        codes = {"product": "{89B67527-CAB8-4AD0-9CC1-C2B6217D9BFF}",
                 "component": "{76ABB9EC-D037-5062-A8E6-F052BAEC1086}"}
        def locate(product, component, buffer, capacity):
            self.assertEqual((product, component), (codes["product"], codes["component"]))
            self.assertGreater(ctypes.cast(capacity, ctypes.POINTER(ctypes.c_uint32))[0], len(str(registered)))
            buffer.value = str(registered)
            return 3  # INSTALLSTATE_LOCAL
        api = mock.Mock()
        api.MsiGetComponentPathW.side_effect = locate
        with (mock.patch.dict("os.environ", {"SystemRoot": str(self.root)}),
              mock.patch.object(self.module, "run") as run,
              mock.patch.object(ctypes, "WinDLL", return_value=api, create=True)):
            run.return_value.stdout = json.dumps(codes)
            with self.module.install_windows(artifact, "msi", self.root) as binary:
                self.assertEqual(binary, registered)
            self.assertIn(artifact, run.call_args_list[1].args[0])
            self.assertEqual(run.call_args_list[-1].args[0][1:3], ["/x", artifact])
            for state in (-1, 1, 2, 4):
                api.MsiGetComponentPathW.side_effect = None
                api.MsiGetComponentPathW.return_value = state
                with self.subTest(state=state), self.assertRaisesRegex(ValueError, "state"):
                    with self.module.install_windows(artifact, "msi", self.root):
                        self.fail("An absent or non-local MSI component was accepted")
                self.assertEqual(run.call_args_list[-1].args[0][1:3], ["/x", artifact])
            api.MsiGetComponentPathW.side_effect = locate
            registered.unlink()
            with self.assertRaisesRegex(ValueError, "executable"):
                with self.module.install_windows(artifact, "msi", self.root):
                    self.fail("An unregistered file was accepted")

    def test_retries_owned_directory_cleanup_only_for_transient_windows_locks(self):
        temp = mock.Mock()
        locked = PermissionError("uninstaller still mapped")
        locked.winerror = 32
        temp.cleanup.side_effect = [locked, None]
        with mock.patch("time.sleep"):
            self.module.cleanup_temporary(temp)
        self.assertEqual(temp.cleanup.call_count, 2)
        temp.cleanup.side_effect = locked
        with mock.patch("time.sleep"), self.assertRaises(PermissionError):
            self.module.cleanup_temporary(temp)
        self.assertLess(temp.cleanup.call_count, 40)
        temp.reset_mock()
        temp.cleanup.side_effect = PermissionError("permanent denial")
        with self.assertRaises(PermissionError):
            self.module.cleanup_temporary(temp)
        self.assertEqual(temp.cleanup.call_count, 1)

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
