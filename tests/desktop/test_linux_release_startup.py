"""Proof boundaries for the native Linux package launch checks."""
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from linux_release_gui import expected_window_executable, fuse_unavailable, library_visible


class ReleaseStartupTest(unittest.TestCase):
    def test_heading_alone_does_not_prove_the_embedded_desktop(self):
        self.assertFalse(library_visible("AlphaGSM Ops Server Library"))
        self.assertFalse(library_visible("Server Library Connect to a server manager"))
        self.assertTrue(library_visible("SERVER LIBRARY\nDownload a game server\nConnect machine"))

    def test_only_a_mount_error_allows_the_appimage_fallback(self):
        self.assertTrue(fuse_unavailable("Cannot mount AppImage, please check your FUSE setup."))
        self.assertTrue(fuse_unavailable("dlopen(): error loading libfuse.so.2"))
        self.assertFalse(fuse_unavailable("error while loading shared libraries: libgtk-3.so"))
        self.assertFalse(fuse_unavailable("WebKit renderer crashed"))

    def test_appimage_window_uses_the_given_image_and_its_internal_executable(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            image = root / "release.AppImage"
            appdir = root / "appdir"
            actual = appdir / "usr/bin/alphagsm-desktop"
            actual.parent.mkdir(parents=True)
            actual.touch()
            image.touch()
            other = root / "another-image"
            other.touch()
            env = {"APPIMAGE": str(image), "APPDIR": str(appdir)}
            self.assertTrue(expected_window_executable("appimage", image, actual, env))
            self.assertFalse(expected_window_executable("appimage", other, actual, env))
            self.assertFalse(expected_window_executable("appimage", image, other, env))
            self.assertFalse(expected_window_executable("appimage", image, actual, {}))
