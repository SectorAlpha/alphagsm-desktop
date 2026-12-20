"""Exercise launcher boundaries without starting a Docker daemon."""
import json
import os
import subprocess
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory


LAUNCHER = Path(__file__).resolve().parents[2] / "scripts/run-desktop-container.sh"


class DesktopContainerLauncherTest(unittest.TestCase):
    def launch(self, root):
        package = root / "desktop package.deb"
        package.write_bytes(b"package fixture")
        password = root / "private password"
        password.write_text("private-password-do-not-copy")
        password.chmod(0o600)
        commands = root / "commands"
        commands.mkdir()
        docker = commands / "docker"
        docker.write_text(
            "#!/usr/bin/env python3\n"
            "import json, os, sys\nfrom pathlib import Path\n"
            "args = sys.argv[1:]\n"
            "entry = {'args': args}\n"
            "if args[0] == 'build':\n"
            "    context = Path(args[-1])\n"
            "    entry['context'] = str(context)\n"
            "    entry['files'] = sorted(p.name for p in context.iterdir())\n"
            "    entry['copied_secret'] = any(b'private-password-do-not-copy' in p.read_bytes() for p in context.iterdir() if p.is_file())\n"
            "with open(os.environ['DOCKER_TRACE'], 'a') as trace:\n"
            "    trace.write(json.dumps(entry) + '\\n')\n"
        )
        docker.chmod(0o755)
        scratch = root / "scratch"
        scratch.mkdir()
        trace = root / "trace.jsonl"
        env = dict(
            os.environ,
            PATH=str(commands) + os.pathsep + os.environ["PATH"],
            DOCKER_TRACE=str(trace),
            TMPDIR=str(scratch),
            ALPHAGSM_REVIEW_IMAGE="alphagsm-desktop-qa:test",
            ALPHAGSM_REVIEW_VOLUME="alphagsm-profile-qa",
            ALPHAGSM_REVIEW_CONTAINER="alphagsm-container-qa",
            ALPHAGSM_REVIEW_PORT="16080",
        )
        result = subprocess.run(
            ["bash", str(LAUNCHER), str(package), str(password)],
            env=env, text=True, capture_output=True,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        return [json.loads(line) for line in trace.read_text().splitlines()], password, scratch

    def test_build_and_run_share_the_requested_image(self):
        with TemporaryDirectory() as tmp:
            trace, _, _ = self.launch(Path(tmp))
            self.assertEqual(trace[0]["args"][1:3], ["-t", "alphagsm-desktop-qa:test"])
            self.assertEqual(trace[-1]["args"][-1], "alphagsm-desktop-qa:test")

    def test_only_the_package_and_container_sources_enter_the_build_context(self):
        with TemporaryDirectory() as tmp:
            trace, password, scratch = self.launch(Path(tmp))
            build = trace[0]
            self.assertEqual(set(build["files"]), {
                "Dockerfile", "entrypoint.sh", "desktop.deb", "LICENSE", "NOTICE", "third-party-images.md",
            })
            self.assertFalse(build["copied_secret"])
            self.assertEqual(Path(build["context"]).parent, scratch)
            self.assertFalse(Path(build["context"]).exists())
            self.assertEqual(password.read_text(), "private-password-do-not-copy")

    def test_viewer_is_loopback_and_profile_and_secret_mounts_are_explicit(self):
        with TemporaryDirectory() as tmp:
            trace, password, _ = self.launch(Path(tmp))
            args = trace[-1]["args"]
            self.assertIn("127.0.0.1:16080:6080", args)
            self.assertIn("alphagsm-container-qa", args)
            self.assertIn("type=volume,source=alphagsm-profile-qa,target=/home/operator", args)
            self.assertIn(f"type=bind,source={password},target=/run/secrets/vnc-password,readonly", args)
            self.assertFalse(any("docker.sock" in arg or arg == "--privileged" for arg in args))


if __name__ == "__main__":
    unittest.main()
