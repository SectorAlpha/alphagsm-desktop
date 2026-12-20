import contextlib
import importlib.util
import json
from pathlib import Path
import tempfile
import types
import unittest
from unittest.mock import patch

SCRIPT = Path(__file__).resolve().parents[1] / "scripts/installation_folder_guard.py"
spec = importlib.util.spec_from_file_location("folder_guard", SCRIPT)
guard = importlib.util.module_from_spec(spec)
spec.loader.exec_module(guard)


class FolderGuardTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.folder = self.root / "Games with spaces" / "Friday"
        self.definition = self.root / "Friday.json"
        self.definition.write_text(json.dumps({"module": "fixture", "name": "kept"}))
        self.installed = []
        self.locks = []
        test = self

        class Data(dict):
            def save(self):
                test.definition.write_text(json.dumps(self))

        class Server:
            def __init__(self, name):
                self.name = name
                self.data = Data(json.loads(test.definition.read_text()))
                self.module = module

            def setup(self, *args, **kwargs):
                self.module.configure(self, **kwargs)
                self.module.install(self)

        def configure(server, **kwargs):
            del kwargs
            return (), {}

        module = types.SimpleNamespace(configure=configure, install=lambda server: test.installed.append(server.data["dir"]))
        self.module = module
        self.server_module = types.SimpleNamespace(Server=Server, DATAPATH=str(self.root), ServerError=RuntimeError)

        @contextlib.contextmanager
        def state_lock(filename, **kwargs):
            self.locks.append(str(filename))
            yield

        self.state_io = types.SimpleNamespace(state_lock=state_lock)
        self.runtime = types.SimpleNamespace(validate_mount_path_identity=lambda mounts: None)
        self.core = types.SimpleNamespace(main=lambda binary, args: (Server(args[0]).setup(), 0)[1])
        self.source_patch = patch.object(guard, "_source_modules", return_value=(self.server_module, self.runtime, self.state_io, self.core))
        self.source_patch.start()
        self.addCleanup(self.source_patch.stop)

    def test_absolute_directory_validation_and_existing_payload_are_checked_without_creation(self):
        for folder in ["", "relative", "~/Games", "/srv/../other", "/bad\nfolder", str(Path(self.folder.anchor))]:
            with self.assertRaises(guard.InstallationFolderError):
                guard.validate_install_directory(folder, new=True)
        self.assertEqual(guard.validate_install_directory(str(self.folder), new=True), str(self.folder))
        self.assertFalse(self.folder.exists())
        self.folder.mkdir(parents=True)
        (self.folder / "existing.payload").write_text("keep")
        with self.assertRaises(guard.InstallationFolderError):
            guard.validate_install_directory(str(self.folder), new=True)

    def test_chosen_directory_is_persisted_narrowly_under_canonical_state_lock(self):
        guard.persist_install_directory(self.root, "Friday", str(self.folder))
        data = json.loads(self.definition.read_text())
        self.assertEqual(data["dir"], str(self.folder))
        self.assertEqual(data["name"], "kept")
        self.assertEqual(self.locks, [str(self.definition)])

    def test_existing_payload_is_never_relocated_by_a_different_override(self):
        old = self.root / "old"
        old.mkdir()
        (old / "world.save").write_text("keep")
        self.definition.write_text(json.dumps({"module": "fixture", "dir": str(old)}))
        with self.assertRaises(guard.InstallationFolderError):
            guard.persist_install_directory(self.root, "Friday", str(self.folder))
        self.assertEqual(json.loads(self.definition.read_text())["dir"], str(old))
        self.assertEqual((old / "world.save").read_text(), "keep")

    def test_configure_cannot_silently_switch_install_directory_before_install(self):
        guard.persist_install_directory(self.root, "Friday", str(self.folder))
        original = self.module.configure
        def change_folder(server, **kwargs):
            server.data["dir"] = str(self.root / "wrong")
            return (), {}
        self.module.configure = change_folder
        with self.assertRaises(RuntimeError):
            guard.run_guarded_setup(self.root, self.root, "alphagsm", "Friday", str(self.folder), ["--noask"])
        self.assertEqual(self.installed, [])
        self.assertIs(self.module.configure, change_folder)
        self.module.configure = original

    def test_guarded_setup_preserves_cli_arguments_and_installs_in_exact_directory(self):
        guard.persist_install_directory(self.root, "Friday", str(self.folder))
        arguments = []
        def main(binary, args):
            arguments.append((binary, args))
            self.server_module.Server(args[0]).setup()
            return 0
        self.core.main = main
        self.assertEqual(guard.run_guarded_setup(self.root, self.root, "alphagsm", "Friday", str(self.folder), ["--noask", "--eula"]), 0)
        self.assertEqual(self.installed, [str(self.folder)])
        self.assertEqual(arguments, [("alphagsm", ["Friday", "setup", "--noask", "--eula"])])


if __name__ == "__main__":
    unittest.main()
