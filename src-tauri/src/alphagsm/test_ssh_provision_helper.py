"""How the remote provisioning helper explains failures.

Standard library only, against a stub AlphaGSM source tree. The CLI contract
tests that need the real runtime are in src-tauri/tests.
"""

import ast
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest


HERE = Path(__file__).resolve().parent
PRELUDE = HERE / "ssh_provision_prelude.py"
HELPER = HERE / "ssh_provision_helper.py"
GUARD = HERE.parents[1] / "scripts/installation_folder_guard.py"
NOTICE = "Waiting for another provisioning job on this server\u2026"

STUB_CATALOG = """
class ModuleCatalog:
    canonical_modules = ["gameserver", "tf2"]
    aliases = {}

    @classmethod
    def from_paths(cls, **paths):
        return cls()
"""

STUB_SETTINGS = """
import configparser, os

parser = configparser.ConfigParser()
parser.add_section("core")
parser.add_section("server")
parser.read_dict(__import__("json").loads(os.environ.get("STUB_SETTINGS", "{}")))

class Settings:
    class user:
        @staticmethod
        def getsection(name):
            return parser[name]

for line in os.environ.get("STUB_PARSER_OUTPUT", "").splitlines():
    print(line)
settings = Settings()
"""


def source():
    return "\n".join(path.read_text(encoding="utf-8") for path in (PRELUDE, GUARD, HELPER))


def stdin_script():
    """The program the desktop writes to the node's `python3 -u -` stdin."""
    return (
        "_ALPHAGSM_SOURCE = " + json.dumps(source())
        + "\nexec(compile(_ALPHAGSM_SOURCE, '<alphagsm-provision>', 'exec'))\n"
    )


def shortened_waits(give_up):
    """The same program with the lock timings cut from minutes to moments."""
    return (
        "namespace = {'__name__': 'helper_under_test'}\n"
        "exec(compile(" + json.dumps(source()) + ", 'helper', 'exec'), namespace)\n"
        "namespace.update(LOCK_NOTICE_SECONDS=0.1, LOCK_POLL_SECONDS=0.02,\n"
        "                 LOCK_GIVE_UP_SECONDS=" + repr(give_up) + ")\n"
        "raise SystemExit(namespace['main']())\n"
    )


class SourceTests(unittest.TestCase):
    def test_remote_sources_parse_as_python_3_8_and_are_ascii(self):
        for path in (PRELUDE, HELPER, GUARD):
            with self.subTest(path=path.name):
                text = path.read_bytes().decode("ascii")
                ast.parse(text, feature_version=(3, 8))
                # Methods the parser cannot see, added in 3.9.
                self.assertNotIn("removesuffix", text)
                self.assertNotIn("removeprefix", text)
        ast.parse(stdin_script(), feature_version=(3, 8))


@unittest.skipIf(os.name == "nt", "the helper runs on POSIX SSH machines")
class HelperTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name).resolve()
        self.root = self.home / "source"
        self.src = self.root / "src"
        files = {
            "server/__init__.py": "",
            "server/module_catalog.py": STUB_CATALOG,
            "server/module_aliases.json": "{}",
            "utils/__init__.py": "",
            "utils/settings/__init__.py": "from ._settings import settings\n",
            "utils/settings/_settings.py": STUB_SETTINGS,
            "gamemodules/tf2.py": "",
        }
        for relative, text in files.items():
            path = self.src / relative
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text)
        # A shell script: writing it here and then executing it cannot need Python.
        self.cli = self.root / "alphagsm"
        self.cli.write_text("#!/bin/sh\nprintf '%s\\n' \"$*\"\n")
        self.cli.chmod(0o700)
        self.data = self.home / "data"
        self.env = {**os.environ, "HOME": str(self.home)}
        self.settings({"server": {"datapath": str(self.data)}})

    def settings(self, value):
        self.env["STUB_SETTINGS"] = json.dumps(value)

    def argv(self, mode, server_id="", module_id="", data=None):
        return [sys.executable, "-B", "-u", "-", mode, str(self.cli),
                str(data or self.data), server_id, module_id, "false"]

    def run_helper(self, *args, program=None, **kwargs):
        return subprocess.run(
            self.argv(*args, **kwargs), input=program or stdin_script(), cwd=self.home,
            env=self.env, capture_output=True, encoding="utf-8", timeout=20,
        )

    def hold_lock(self, server_id):
        import fcntl

        locks = self.data / ".alphagsm-desktop-locks"
        locks.mkdir(parents=True)
        holder = open(locks / (server_id + ".lock"), "w")
        self.addCleanup(holder.close)
        fcntl.flock(holder, fcntl.LOCK_EX)
        return holder

    def with_install_folder(self):
        """The program with the eighth argument, which also loads the runtime guard."""
        folder = str(self.home / "chosen")
        return stdin_script().replace(
            "exec(compile(", "import sys\nsys.argv.append(" + repr(folder) + ")\nexec(compile("
        )

    def test_json_is_framed_so_banner_noise_is_ignored(self):
        result = self.run_helper("catalog")
        self.assertEqual(result.returncode, 0, result.stderr)
        noisy = "Welcome!\nmotd without a newline" + result.stdout + "logout\n"
        lines = [line for line in noisy.splitlines() if line.startswith("ALPHAGSM-JSON:")]
        self.assertEqual(len(lines), 1)
        entries = json.loads(lines[-1][len("ALPHAGSM-JSON:"):])
        self.assertEqual([entry["displayName"] for entry in entries], ["Game", "Tf2"])

    def test_a_held_lock_is_announced_until_it_is_free(self):
        holder = self.hold_lock("new-01")
        process = subprocess.Popen(
            self.argv("create", "new-01", "tf2"), cwd=self.home, env=self.env,
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        )
        self.addCleanup(process.communicate)
        self.addCleanup(process.kill)
        process.stdin.write(shortened_waits(30).encode())
        process.stdin.close()
        process.stdin = None
        # Two notices show that it repeats. The third line can only follow the release.
        for _ in range(2):
            self.assertEqual(process.stdout.readline().decode("utf-8"), NOTICE + "\n")
        holder.close()
        stdout, stderr = process.communicate(timeout=20)
        self.assertEqual(process.returncode, 0, stderr)
        self.assertIn(b"new-01 create tf2", stdout)

    def test_waiting_for_a_lock_gives_up_with_a_clear_error(self):
        self.hold_lock("new-01")
        self.env["LANG"] = "en_US.ISO-8859-1"
        result = self.run_helper("create", "new-01", "tf2", program=shortened_waits(0.3))
        self.assertEqual(result.returncode, 1)
        self.assertIn(NOTICE, result.stdout)
        self.assertIn("Gave up after 0.005 minutes waiting for another provisioning job", result.stderr)
        self.assertNotIn("new-01 create", result.stdout)

    def test_the_default_waits_are_ten_seconds_and_ten_minutes(self):
        text = HELPER.read_text()
        self.assertIn("\nLOCK_NOTICE_SECONDS = 10\n", text)
        self.assertIn("\nLOCK_GIVE_UP_SECONDS = 600\n", text)

    def test_a_filesystem_failure_names_the_reason_and_the_path(self):
        self.data.write_text("a file where the data folder should be")
        result = self.run_helper("create", "new-01", "tf2")
        self.assertEqual(result.returncode, 1)
        self.assertEqual(
            result.stderr, "Remote provisioning failed: File exists: " + str(self.data) + "\n"
        )

    def test_a_configuration_problem_quotes_only_the_parsers_first_line(self):
        self.env["STUB_PARSER_OUTPUT"] = "File contains no section headers.\x1b\nSECRET_VALUE"
        result = self.run_helper("create", "new-01", "tf2")
        self.assertEqual(result.returncode, 1)
        self.assertEqual(
            result.stderr,
            "Remote AlphaGSM configuration could not be verified (File contains no section "
            "headers). Check the system and user config files on the node.\n",
        )

    def test_a_missing_python_module_is_named(self):
        self.cli.write_text("#!" + sys.executable + "\n")
        (self.src / "server/server.py").write_text("import alphagsm_absent_dependency\n")
        result = self.run_helper("create", "new-01", "tf2", program=self.with_install_folder())
        self.assertEqual(result.returncode, 1)
        self.assertIn("Python module not found: alphagsm_absent_dependency.", result.stderr)

    def test_source_from_stdin_survives_the_restart_under_alphagsms_python(self):
        # An env shebang finds this shim, so the helper restarts itself once.
        shim = self.home / "bin/python3"
        shim.parent.mkdir()
        marker = self.home / "shim-used"
        shim.write_text(
            "#!/bin/sh\n: > '" + str(marker) + "'\nexec '" + sys.executable + "' \"$@\"\n"
        )
        shim.chmod(0o700)
        self.env["PATH"] = str(shim.parent) + os.pathsep + self.env["PATH"]
        self.cli.write_text("#!/usr/bin/env python3\n")
        (self.src / "server/server.py").write_text("import alphagsm_absent_dependency\n")
        program = self.with_install_folder()
        result = self.run_helper("create", "new-01", "tf2", program=program)
        self.assertTrue(marker.exists(), result.stderr)
        # Reaching the guard's own import shows the restarted copy ran.
        self.assertIn("Python module not found: alphagsm_absent_dependency.", result.stderr)

    def test_modules_in_the_remote_home_do_not_shadow_the_standard_library(self):
        stray = "raise SystemExit('stray module from the home folder was imported')\n"
        for name in ("json", "subprocess", "pathlib", "shutil", "shlex", "contextlib"):
            (self.home / (name + ".py")).write_text(stray)
        result = self.run_helper("catalog")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("ALPHAGSM-JSON:", result.stdout)
        # The restart under AlphaGSM's Python runs the source with -c instead.
        shim = self.home / "bin/python3"
        shim.parent.mkdir()
        marker = self.home / "shim-used"
        shim.write_text(
            "#!/bin/sh\n: > '" + str(marker) + "'\nexec '" + sys.executable + "' \"$@\"\n"
        )
        shim.chmod(0o700)
        self.env["PATH"] = str(shim.parent) + os.pathsep + self.env["PATH"]
        self.cli.write_text("#!/usr/bin/env python3\n")
        (self.src / "server/server.py").write_text("import alphagsm_absent_dependency\n")
        result = self.run_helper("create", "new-01", "tf2", program=self.with_install_folder())
        self.assertTrue(marker.exists(), result.stderr)
        self.assertIn("Python module not found: alphagsm_absent_dependency.", result.stderr)


if __name__ == "__main__":
    unittest.main()
