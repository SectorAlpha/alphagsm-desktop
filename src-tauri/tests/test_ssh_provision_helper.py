"""Remote provisioning contract tests; all source/CLI/files are temporary fixtures."""

import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
import venv


REPO = Path(__file__).resolve().parents[2]
HELPER = REPO / "src-tauri/src/alphagsm/ssh_provision_helper.py"
GUARD = REPO / "src-tauri/scripts/installation_folder_guard.py"
PRELUDE = REPO / "src-tauri/src/alphagsm/ssh_provision_prelude.py"
RUNTIME = REPO / "src-tauri/resources/runtime/AlphaGSM"


def framed(stdout):
    """The JSON of the last framed line, as the desktop reads it."""
    lines = [line for line in stdout.splitlines() if line.startswith("ALPHAGSM-JSON:")]
    return json.loads(lines[-1][len("ALPHAGSM-JSON:"):])


def script():
    """The program the desktop writes to the node's `python3 -u -` stdin."""
    source = json.dumps("\n".join(path.read_text() for path in (PRELUDE, GUARD, HELPER)))
    return "_ALPHAGSM_SOURCE = " + source + "\nexec(compile(_ALPHAGSM_SOURCE, '<alphagsm-provision>', 'exec'))\n"


class ProvisionHelperTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.home = Path(self.temp.name)
        self.root = self.home / "source"
        self.src = self.root / "src"
        (self.src / "server").mkdir(parents=True)
        (self.src / "utils/settings").mkdir(parents=True)
        (self.src / "gamemodules").mkdir()
        for relative in ["server/module_catalog.py", "utils/platform_info.py", "utils/settings/__init__.py", "utils/settings/_settings.py"]:
            shutil.copyfile(RUNTIME / "src" / relative, self.src / relative)
        (self.src / "server/__init__.py").write_text("raise RuntimeError('server imported')\n")
        (self.src / "core").mkdir()
        (self.src / "core/__init__.py").write_text("raise RuntimeError('core imported')\n")
        for name in ["tf2", "rust"]:
            (self.src / "gamemodules" / (name + ".py")).write_text("raise RuntimeError('game imported')\n")
        (self.src / "gamemodules/teamfortress2.py").write_text("ALIAS_TARGET = 'tf2'\n")
        (self.src / "server/module_aliases.json").write_text(json.dumps({"aliases": {"teamfortress2": "tf2"}, "namespace_defaults": {}}))
        self.config = self.root / "alphagsm.conf"
        self.config.write_text(f"[core]\nalphagsm_path={self.home / '.alphagsm'}\nuserconf={self.home / 'user'}\n[server]\n")
        self.data = self.home / ".alphagsm/conf"
        self.bin = self.home / "bin"
        self.bin.mkdir()
        self.cli = self.root / "alphagsm"
        self.cli.write_text("""#!/usr/bin/env python3
import json, os, pathlib, sys, time
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent / 'src'))
from utils.settings import settings
d = pathlib.Path(os.path.expanduser(settings.user.getsection('server').get('datapath', os.path.join(settings.user.getsection('core').get('alphagsm_path', '~/.alphagsm'), 'conf'))))
with open(os.environ['CALLS'], 'a') as calls: calls.write(json.dumps(sys.argv[1:]) + '\\n')
sid, action, *rest = sys.argv[1:]
if action == 'create':
    print('registering fixture server', flush=True)
    time.sleep(float(os.environ.get('CREATE_DELAY', '0')))
    d.mkdir(parents=True, exist_ok=True)
    (d / (sid + '.json')).write_text(json.dumps({'module': rest[0], 'marker': 'original'}))
if action == 'setup' or 'setup' in rest:
    print('fixture setup output', flush=True)
    print('fixture setup diagnostic', file=sys.stderr, flush=True)
    sys.exit(int(os.environ.get('SETUP_EXIT', '0')))
""")
        self.cli.chmod(0o700)
        (self.bin / "alphagsm").symlink_to(self.cli)
        self.calls = self.home / "calls"
        self.env = {**os.environ, "PATH": str(self.bin) + os.pathsep + os.environ["PATH"], "CALLS": str(self.calls)}
        self.env.pop("ALPHAGSM_CONFIG_LOCATION", None)
        self.env.pop("ALPHAGSM_USERCONFIG_LOCATION", None)

    def argv(self, mode="catalog", sid="", module="", setup=False, data=None, binary="alphagsm", install_directory=None):
        args = [sys.executable, "-u", "-", mode, binary, data or ".alphagsm/conf", sid, module, "true" if setup else "false"]
        if install_directory is not None:
            args.append(install_directory)
        return args

    def enable_runtime_path_check(self, reject=False):
        (self.src / "server/__init__.py").write_text("")
        (self.src / "server/runtime.py").write_text(
            "def validate_mount_path_identity(mounts):\n    "
            + ("raise RuntimeError('private mapping')\n" if reject else "return mounts\n")
        )
        (self.src / "utils/state_io.py").write_text("from contextlib import contextmanager\n@contextmanager\ndef state_lock(path):\n    yield\n")
        (self.src / "server/server.py").write_text('''import json, os
from pathlib import Path
from types import SimpleNamespace
from utils.settings import settings
DATAPATH = os.path.expanduser(settings.user.getsection('server').get('datapath', os.path.join(settings.user.getsection('core').get('alphagsm_path', '~/.alphagsm'), 'conf')))
class ServerError(Exception): pass
class Data(dict):
    def __init__(self, path):
        self.path = path
        super().__init__(json.loads(path.read_text()))
    def save(self):
        if os.environ.get('SAVE_FAIL'): raise OSError('private save failure')
        self.path.write_text(json.dumps(self))
class Server:
    def __init__(self, name):
        self.data = Data(Path(DATAPATH) / (name + '.json'))
        self.module = SimpleNamespace(configure=self.configure)
    def configure(self, server, *args, **kwargs):
        if os.environ.get('CONFIGURE_DIR'): server.data['dir'] = os.environ['CONFIGURE_DIR']
        return (), {}
    def setup(self, *args, **kwargs):
        self.module.configure(self, *args, **kwargs)
        Path(os.environ['CALLS'] + '.installed').write_text(self.data['dir'])
''')
        (self.src / "core/__init__.py").write_text('''import json, os
from server.server import Server
def main(binary, args):
    with open(os.environ['CALLS'], 'a') as calls: calls.write(json.dumps(args) + '\\n')
    Server(args[0]).setup(ask=False)
    return int(os.environ.get('SETUP_EXIT', '0'))
''')

    def test_default_installation_folder_resolves_remote_home_without_cli_or_source(self):
        self.env["HOME"] = str(self.home)
        result = self.run_helper("installation-folder", binary="missing")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(framed(result.stdout), {"folder": str(self.home / "AlphaGSM/servers")})
        self.assertFalse(self.calls.exists())

    def test_create_persists_exact_directory_between_separate_create_and_setup(self):
        self.enable_runtime_path_check()
        directory = self.home / "servers with 'quotes' $(literal)" / "new-01"
        result = self.run_helper("create", "new-01", "tf2", True, install_directory=str(directory))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual([json.loads(line) for line in self.calls.read_text().splitlines()], [
            ["new-01", "create", "tf2"], ["new-01", "setup", "--noask"]])
        self.assertEqual(json.loads((self.data / "new-01.json").read_text())["dir"], str(directory))
        self.assertEqual(Path(str(self.calls) + ".installed").read_text(), str(directory))

    def test_guard_uses_saved_cli_virtual_environment_interpreter_without_resolving_its_symlink(self):
        self.enable_runtime_path_check()
        environment = self.home / "private-venv"
        venv.EnvBuilder(with_pip=False).create(environment)
        python = environment / "bin/python"
        site_packages = subprocess.check_output([str(python), "-I", "-c", "import sysconfig; print(sysconfig.get_path('purelib'))"], text=True).strip()
        Path(site_packages, "only_in_cli_environment.py").write_text("marker = True\n")
        source = self.cli.read_text()
        self.cli.write_text("#!" + str(python) + "\nimport only_in_cli_environment\n" + source.split("\n", 1)[1])
        server = self.src / "server/server.py"
        server.write_text("import only_in_cli_environment\n" + server.read_text())
        direct = subprocess.run([str(self.cli), "new-01", "create", "tf2"], cwd=self.home, env=self.env, text=True, capture_output=True, timeout=5)
        self.assertEqual(direct.returncode, 0, direct.stderr)
        (self.data / "new-01.json").unlink()
        self.calls.unlink()
        chosen = self.home / "chosen"
        result = self.run_helper("create", "new-01", "tf2", True, install_directory=str(chosen))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(Path(str(self.calls) + ".installed").read_text(), str(chosen))

    def test_env_python_shim_bootstraps_only_once_when_its_executable_name_changes(self):
        self.enable_runtime_path_check()
        shim = self.bin / "python3"
        shim.write_text("#!/bin/sh\nexec '" + sys.executable.replace("'", "'\\''") + "' \"$@\"\n")
        shim.chmod(0o700)
        chosen = self.home / "chosen-through-shim"
        result = self.run_helper("create", "new-01", "tf2", True, install_directory=str(chosen))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(Path(str(self.calls) + ".installed").read_text(), str(chosen))

    def test_bootstrap_only_uses_isolation_when_the_saved_cli_declares_it(self):
        self.enable_runtime_path_check()
        shim = self.bin / "python3"
        shim.write_text("#!/bin/sh\nprintf 'BEGIN\\n' >> \"$SHIM_FLAGS\"\nfor value in \"$@\"; do\n[ \"$value\" = '-c' ] && break\nprintf '%s\\n' \"$value\" >> \"$SHIM_FLAGS\"\ndone\nprintf 'END\\n' >> \"$SHIM_FLAGS\"\nexec '" + sys.executable.replace("'", "'\\''") + "' \"$@\"\n")
        shim.chmod(0o700)
        log = self.home / "shim-flags"
        self.env["SHIM_FLAGS"] = str(log)
        source = self.cli.read_text().split("\n", 1)[1]
        for isolated, sid in [(False, "normal"), (True, "isolated")]:
            with self.subTest(isolated=isolated):
                self.cli.write_text(("#!/usr/bin/env -S python3 -I\n" if isolated else "#!/usr/bin/env python3\n") + source)
                log.unlink(missing_ok=True)
                result = self.run_helper("create", sid, "tf2", True, install_directory=str(self.home / sid))
                self.assertEqual(result.returncode, 0, result.stderr)
                bootstrap_flags = log.read_text().split("END", 1)[0].splitlines()[1:]
                self.assertEqual("-I" in bootstrap_flags, isolated)

    def test_absolute_cli_shebang_isolation_is_honored_even_for_the_current_interpreter(self):
        self.enable_runtime_path_check()
        self.cli.write_text("#!" + sys.executable + " -I\n" + self.cli.read_text().split("\n", 1)[1])
        source = self.src / "server/server.py"
        source.write_text("import sys\nif not sys.flags.isolated: raise RuntimeError('isolation was lost')\n" + source.read_text())
        result = self.run_helper("create", "isolated", "tf2", True, install_directory=str(self.home / "chosen-isolated"))
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_directory_persistence_failure_never_runs_setup(self):
        self.enable_runtime_path_check()
        self.env["SAVE_FAIL"] = "true"
        result = self.run_helper("create", "new-01", "tf2", True, install_directory=str(self.home / "servers/new-01"))
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual([json.loads(line)[1] for line in self.calls.read_text().splitlines()], ["create"])
        self.assertFalse(Path(str(self.calls) + ".installed").exists())
        self.assertNotIn("private", result.stderr)

    def test_module_cannot_silently_change_requested_directory_before_install(self):
        self.enable_runtime_path_check()
        self.env["CONFIGURE_DIR"] = str(self.home / "different")
        result = self.run_helper("create", "new-01", "tf2", True, install_directory=str(self.home / "servers/new-01"))
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(Path(str(self.calls) + ".installed").exists())

    def test_invalid_nonempty_or_unmapped_directory_fails_before_create(self):
        self.enable_runtime_path_check()
        occupied = self.home / "occupied"
        occupied.mkdir()
        payload = occupied / "game.exe"
        payload.write_text("preserve")
        for directory in ["relative/path", str(self.home / "unsafe\nname"), str(occupied)]:
            with self.subTest(directory=directory):
                result = self.run_helper("create", "new-01", "tf2", True, install_directory=directory)
                self.assertNotEqual(result.returncode, 0)
                self.assertFalse(self.calls.exists())
        self.enable_runtime_path_check(reject=True)
        result = self.run_helper("create", "new-01", "tf2", True, install_directory=str(self.home / "unmapped"))
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(self.calls.exists())
        self.assertNotIn("private mapping", result.stderr)
        self.assertEqual(payload.read_text(), "preserve")

    def test_setup_without_override_preserves_directory_and_relocation_is_refused(self):
        self.enable_runtime_path_check()
        self.data.mkdir(parents=True)
        old = self.home / "installed"
        old.mkdir()
        (old / "game.exe").write_text("preserve")
        definition = self.data / "existing.json"
        definition.write_text(json.dumps({"module": "tf2", "dir": str(old)}))
        result = self.run_helper("setup", "existing")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(self.calls.read_text()), ["existing", "setup", "--noask"])
        original = definition.read_bytes()
        self.calls.unlink()
        result = self.run_helper("setup", "existing", install_directory=str(self.home / "new-place"))
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(self.calls.exists())
        self.assertEqual(definition.read_bytes(), original)

    def run_helper(self, *args, **kwargs):
        return subprocess.run(self.argv(*args, **kwargs), input=script(), cwd=self.home, env=self.env, text=True, capture_output=True, timeout=10)

    def assert_failure(self, result, phrase):
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn(phrase, result.stderr)

    def test_catalog_resolves_path_symlink_without_cli_or_game_imports(self):
        (self.root / "disabled_servers.conf").write_text("rust\tTemporarily disabled\n")
        result = self.run_helper()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(framed(result.stdout), [
            {"id": "rust", "displayName": "Rust", "namespace": None, "aliases": [], "supported": False, "disabledReason": "Temporarily disabled"},
            {"id": "tf2", "displayName": "Tf2", "namespace": None, "aliases": ["teamfortress2"], "supported": True, "disabledReason": None},
        ])
        self.assertFalse(self.calls.exists())

    def test_create_and_setup_uses_only_allowlisted_cli_arguments(self):
        result = self.run_helper("create", "new-01", "tf2", True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(self.calls.read_text()), ["new-01", "create", "tf2", "setup", "--noask"])
        self.assertIn("registering fixture server", result.stdout)
        self.assertIn("fixture setup diagnostic", result.stderr)

    def test_catalog_and_failed_config_checks_do_not_write_source_bytecode(self):
        self.assertEqual(self.run_helper().returncode, 0)
        self.assert_failure(self.run_helper("create", "new-01", "tf2", data="wrong"), "data path does not match")
        self.assertEqual(list(self.src.rglob("__pycache__")), [])

    def test_config_layering_environment_and_relative_paths_match_cli(self):
        self.config.write_text("[core]\nalphagsm_path = wrong-system\n[server]\n")
        user = self.home / "override.conf"
        user.write_text("[server]\ndatapath = relative-data\n")
        self.env["ALPHAGSM_USERCONFIG_LOCATION"] = str(user)
        result = self.run_helper("create", "overlay-01", "tf2", data="relative-data")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue((self.home / "relative-data/overlay-01.json").exists())
        alternate = self.home / "system.conf"
        alternate.write_text(f"[core]\nalphagsm_path = {self.home / 'alternate'}\n")
        self.env["ALPHAGSM_CONFIG_LOCATION"] = str(alternate)
        self.env["ALPHAGSM_USERCONFIG_LOCATION"] = str(self.home / "missing-user.conf")
        result = self.run_helper("create", "overlay-02", "tf2", data=str(self.home / "alternate/conf"))
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_data_path_mismatch_fails_before_any_mutation(self):
        result = self.run_helper("create", "new-01", "tf2", data="somewhere-else")
        self.assert_failure(result, "data path does not match")
        self.assertFalse(self.data.exists())
        self.assertFalse(self.calls.exists())

    def test_missing_or_malformed_configuration_is_not_disclosed_or_used(self):
        self.config.unlink()
        self.assert_failure(self.run_helper("create", "new-01", "tf2"), "configuration")
        self.config.write_text("[core]\n")
        user = self.home / "bad-user.conf"
        user.write_text("SECRET_NOT_TO_LEAK\n")
        self.env["ALPHAGSM_USERCONFIG_LOCATION"] = str(user)
        result = self.run_helper("create", "new-01", "tf2")
        self.assert_failure(result, "configuration")
        self.assertNotIn("SECRET_NOT_TO_LEAK", result.stdout + result.stderr)
        self.assertFalse(self.calls.exists())

    def test_frozen_or_missing_source_reports_explicit_unsupported_error(self):
        (self.src / "server/module_catalog.py").unlink()
        result = self.run_helper()
        self.assert_failure(result, "source-backed AlphaGSM")
        self.assertFalse(self.calls.exists())

    def test_invalid_ids_are_rejected_before_source_lookup(self):
        for sid in ["", ".", "..", "../x", "-x", "12", "all", "self-update", "START", "x\n", "a/b", "bad id"]:
            with self.subTest(sid=sid):
                self.assert_failure(self.run_helper("create", sid, "tf2", binary="missing"), "Server id")
        for module in ["", "..", "../x", "-x", "12", "setup", "x\n"]:
            with self.subTest(module=module):
                self.assert_failure(self.run_helper("create", "new-01", module, binary="missing"), "Module id")

    def test_create_rejects_alias_unknown_and_disabled_modules(self):
        (self.root / "disabled_servers.conf").write_text("rust\tDisabled\n")
        for module in ["teamfortress2", "unknown", "rust"]:
            with self.subTest(module=module):
                self.assert_failure(self.run_helper("create", "new-01", module), "supported canonical module")
        self.assertFalse(self.calls.exists())
        self.assertFalse(self.data.exists())

    def test_server_secret_suffix_cannot_collide_with_another_servers_store(self):
        self.data.mkdir(parents=True)
        original = self.data / "game.json"
        original.write_text("preserve original definition")
        for sid in ["game.secrets", "game.SECRETS", "game.SeCrEtS"]:
            for mode in ["create", "setup"]:
                with self.subTest(sid=sid, mode=mode):
                    result = self.run_helper(mode, sid, "tf2" if mode == "create" else "")
                    self.assert_failure(result, "Server id")
                    self.assertEqual(list(self.data.iterdir()), [original])
                    self.assertEqual(original.read_text(), "preserve original definition")
                    self.assertFalse(self.calls.exists())
        result = self.run_helper("create", "game.foo", "tf2")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue((self.data / "game.foo.json").is_file())

    def test_duplicate_dangling_definition_or_orphan_secrets_never_overwrite(self):
        self.data.mkdir(parents=True)
        for suffix in [".json", ".secrets.json"]:
            for dangling in [False, True]:
                with self.subTest(suffix=suffix, dangling=dangling):
                    path = self.data / ("existing" + suffix)
                    if dangling:
                        path.symlink_to(self.home / "nonexistent")
                    else:
                        path.write_text("preserve")
                    try:
                        self.assert_failure(self.run_helper("create", "existing", "tf2"), "already exists")
                        self.assertFalse(self.calls.exists())
                        if not dangling:
                            self.assertEqual(path.read_text(), "preserve")
                    finally:
                        path.unlink()

    def test_overlapping_creates_register_exactly_once(self):
        self.env["CREATE_DELAY"] = "0.3"
        first = subprocess.Popen(self.argv("create", "overlap", "tf2"), cwd=self.home, env=self.env, text=True, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        second = subprocess.Popen(self.argv("create", "overlap", "tf2"), cwd=self.home, env=self.env, text=True, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        for process in (first, second):
            process.stdin.write(script())
            process.stdin.close()
            process.stdin = None
        first.communicate(timeout=10)
        second.communicate(timeout=10)
        self.assertEqual(sorted([first.returncode, second.returncode]), [0, 1])
        self.assertEqual(len(self.calls.read_text().splitlines()), 1)

    def test_failed_create_setup_retains_registration_and_retry_only_runs_setup(self):
        self.env["SETUP_EXIT"] = "7"
        result = self.run_helper("create", "retry-01", "tf2", True)
        self.assertEqual(result.returncode, 7, result.stderr)
        definition = self.data / "retry-01.json"
        original = definition.read_bytes()
        self.env["SETUP_EXIT"] = "0"
        result = self.run_helper("setup", "retry-01")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(definition.read_bytes(), original)
        self.assertEqual([json.loads(line) for line in self.calls.read_text().splitlines()], [["retry-01", "create", "tf2", "setup", "--noask"], ["retry-01", "setup", "--noask"]])

    def test_setup_requires_existing_regular_definition_and_matching_data_path(self):
        self.assert_failure(self.run_helper("setup", "missing"), "existing server definition")
        self.data.mkdir(parents=True, exist_ok=True)
        (self.data / "existing.json").write_text("preserve")
        self.assert_failure(self.run_helper("setup", "existing", data="wrong"), "data path does not match")
        self.assertFalse(self.calls.exists())


if __name__ == "__main__":
    unittest.main()
