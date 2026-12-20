"""Proof boundaries for the native Linux package launch checks."""
import json
import os
import subprocess
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from linux_release_gui import expected_window_executable, fuse_unavailable, library_visible


class ReleaseStartupTest(unittest.TestCase):
    def test_heading_alone_does_not_prove_the_embedded_desktop(self):
        self.assertFalse(library_visible("alphagsm-desktop Server Library"))
        self.assertFalse(library_visible("Server Library Connect to a server manager"))
        self.assertTrue(library_visible("SERVER LIBRARY\nYour servers\nDesktop\nLocal active"))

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

    def test_display_privately_scopes_home_and_runtime_before_dbus(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            snapshot = root / "session.json"
            xvfb = root / "xvfb-run"
            xvfb.write_text(
                "#!/usr/bin/env python3\n"
                "import json, os, sys\nfrom pathlib import Path\n"
                "keys = ('HOME', 'XDG_RUNTIME_DIR', 'XDG_CURRENT_DESKTOP')\n"
                "values = {key: os.environ[key] for key in keys}\n"
                "values['mode'] = Path(values['XDG_RUNTIME_DIR']).stat().st_mode & 0o777\n"
                "values['argv'] = sys.argv[1:]\n"
                "Path(os.environ['SESSION_SNAPSHOT']).write_text(json.dumps(values))\n"
            )
            xvfb.chmod(0o755)
            env = dict(os.environ, PATH=str(root) + os.pathsep + os.environ["PATH"],
                       HOME="/workstation/home", XDG_RUNTIME_DIR="/workstation/runtime",
                       XDG_CURRENT_DESKTOP="ubuntu:GNOME", SESSION_SNAPSHOT=str(snapshot))
            script = Path(__file__).with_name("linux-release-startup.sh")
            subprocess.run(["bash", str(script), "--display", "deb", "sample.deb", "linux-x86_64",
                            "evidence"], env=env, check=True, capture_output=True)
            result = json.loads(snapshot.read_text())
            self.assertNotEqual(result["HOME"], env["HOME"])
            self.assertNotEqual(result["XDG_RUNTIME_DIR"], env["XDG_RUNTIME_DIR"])
            self.assertEqual(result["mode"], 0o700)
            self.assertEqual(result["XDG_CURRENT_DESKTOP"], env["XDG_CURRENT_DESKTOP"])
            self.assertIn("dbus-run-session", result["argv"])
            self.assertFalse(Path(result["HOME"]).exists())

    def test_cleanup_waits_for_document_portal_to_unmount(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            # Replay a portal that stays mounted for the first cleanup check.
            commands = {
                "xvfb-run": 'mkdir "$XDG_RUNTIME_DIR/doc"\nprintf "%s" "$XDG_RUNTIME_DIR/doc" > "$PROBE/doc"\n',
                "mountpoint": '[[ ${!#} == "$(cat "$PROBE/doc")" ]] || exit 2\n'
                              'if [[ ! -e $PROBE/waited ]]; then touch "$PROBE/waited"; exit 0; fi\n'
                              'touch "$PROBE/unmounted"\nexit 32\n',
                "rm": '[[ -e $PROBE/unmounted && " $* " == *" --one-file-system "* ]] || exit 1\n'
                      'exec /bin/rm "$@"\n',
            }
            for name, body in commands.items():
                command = root / name
                command.write_text("#!/usr/bin/env bash\n" + body)
                command.chmod(0o755)
            env = dict(os.environ, PATH=str(root) + os.pathsep + os.environ["PATH"],
                       PROBE=str(root), TMPDIR=str(root))
            script = Path(__file__).with_name("linux-release-startup.sh")
            result = subprocess.run(["bash", str(script), "--display", "appimage", "test.AppImage",
                                     "linux-x86_64", "evidence"], env=env, capture_output=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertFalse(Path((root / "doc").read_text()).parent.parent.exists())
