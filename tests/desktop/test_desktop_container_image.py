"""Opt-in checks against a built native desktop image, without network or mounts.

Set ALPHAGSM_DESKTOP_TEST_IMAGE to the image tag or ID under test.
"""
import os
import subprocess
import unittest
import uuid


@unittest.skipUnless(os.environ.get("ALPHAGSM_DESKTOP_TEST_IMAGE"), "Set ALPHAGSM_DESKTOP_TEST_IMAGE to test a built image")
class DesktopContainerImageTest(unittest.TestCase):
    def test_remote_management_has_real_ssh_client_tools(self):
        result = subprocess.run([
            "docker", "run", "--rm", "--name", "alphagsm-desktop-qa-tools-" + uuid.uuid4().hex[:10],
            "--network", "none", "--read-only", "--user", "operator", "--cap-drop", "ALL",
            "--security-opt", "no-new-privileges", "--entrypoint", "/bin/sh",
            os.environ["ALPHAGSM_DESKTOP_TEST_IMAGE"], "-c",
            "set -e; command -v ssh; command -v ssh-keygen; command -v ssh-keyscan; ssh -V",
        ], capture_output=True, text=True, timeout=60)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("OpenSSH", result.stderr)


if __name__ == "__main__":
    unittest.main()
