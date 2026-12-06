import contextlib
import io
import importlib.util
import os
import tempfile
from pathlib import Path
import sys
import types
import unittest
from unittest.mock import patch


class FirstStartTests(unittest.TestCase):
    def setUp(self):
        spec = importlib.util.spec_from_file_location("first_start_helper", Path(__file__).parents[1] / "scripts/first_start_helper.py")
        self.helper = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.helper)

    def report(self, options, canonical="terraria.vanilla"):
        catalog = types.SimpleNamespace(resolve=lambda value: canonical, canonical_modules={"terraria.vanilla"})
        catalog_module = types.ModuleType("server.module_catalog")
        catalog_module.load_default_module_catalog = lambda: catalog
        module = types.SimpleNamespace(command_args={"start": types.SimpleNamespace(options=options)})
        with patch.dict(sys.modules, {"server.module_catalog": catalog_module}), patch.object(self.helper.importlib, "import_module", return_value=module):
            return self.helper.supports_world_creation("terraria")

    def test_only_accepts_explicit_boolean_autocreate_declaration(self):
        option = types.SimpleNamespace(keyword="autocreate", longforms=("autocreate",), argument=None, value=True)
        self.assertTrue(self.report([option]))
        option.argument = "WORLD"
        self.assertFalse(self.report([option]))
        option.argument = None
        option.value = False
        self.assertFalse(self.report([option]))

    def test_never_infers_support_from_a_game_name(self):
        self.assertFalse(self.report([]))
        with self.assertRaises(ValueError):
            self.report([], "os.path")

    def test_rejects_invalid_world_options_before_loading_a_server(self):
        for values in ({"worldName":"", "worldSize":1}, {"worldName":"Friday\nsecret", "worldSize":1}, {"worldName":"Friday", "worldSize":4}, {"worldName":"Friday", "worldSize":True}, {"worldName":"Friday", "worldSize":1,"seed":"extra"}):
            with self.assertRaises(ValueError):
                self.helper.validate_options(values)
        self.assertEqual(self.helper.validate_options({"worldName":" Friday ", "worldSize":1}), ("Friday",1))

    def test_entrypoint_reports_fixed_failure_phase_without_exception_values(self):
        output = io.StringIO()
        def fail(_server_id, _values, *, report_phase):
            report_phase("loading-server-tools")
            raise ModuleNotFoundError("secret-marker private operator data")
        with patch.object(self.helper, "run_world", side_effect=fail), patch.dict(os.environ), contextlib.redirect_stderr(output):
            code = self.helper.main(["run", "runtime", "system.conf", "user.conf", "Friday", '{"worldName":"Friday","worldSize":1}'])
        self.assertEqual(code, 1)
        self.assertIn("loading-server-tools", output.getvalue())
        self.assertIn("missing-python-module", output.getvalue())
        self.assertNotIn("secret-marker", output.getvalue())

    def test_entrypoint_classifies_malformed_json_without_echoing_it(self):
        output = io.StringIO()
        with patch.dict(os.environ), contextlib.redirect_stderr(output):
            code = self.helper.main(["run", "runtime", "system.conf", "user.conf", "Friday", "secret-marker invalid JSON"])
        self.assertEqual(code, 1)
        self.assertIn("reading-world-options", output.getvalue())
        self.assertIn("invalid-json", output.getvalue())
        self.assertNotIn("secret-marker", output.getvalue())

    def test_legacy_executable_relative_world_is_preserved_instead_of_duplicated(self):
        with tempfile.TemporaryDirectory() as root:
            legacy=Path(root)/"Linux/Worlds/Friday.wld"
            legacy.parent.mkdir(parents=True)
            legacy.write_bytes(b"existing-world")
            with self.assertRaises(ValueError):
                self.helper.world_path({"dir":root,"world":"Friday.wld","exe_name":"Linux/TerrariaServer.bin.x86_64"})
            self.assertEqual(legacy.read_bytes(),b"existing-world")

    def test_world_readiness_ignores_stale_and_wrong_port_logs(self):
        stale = "Listening on port 7777\n: Server started\n"
        monitor = self.helper.WorldReadiness(stale, 7777)
        monitor.observe(stale)
        self.assertFalse(monitor.ready)
        monitor.observe(stale + "Listening on port 8888\n: Server started\n")
        self.assertFalse(monitor.ready)
        monitor.observe("Creating a new world\nListening on port 7777\n: Server started\n")
        self.assertTrue(monitor.ready)

    def test_creation_preserves_secrets_and_requires_a_saved_world(self):
        with tempfile.TemporaryDirectory() as root:
            folder = Path(root)
            class Store(dict):
                @contextlib.contextmanager
                def transaction(self):
                    yield self
            data = Store(module="terraria.vanilla", dir=root, world="Friday.wld", port=7777, serverpassword="secret-marker")
            world = folder / "Worlds" / "Friday.wld"
            state = {"started": False, "saved": False, "persist": True}
            saves = []
            def start(command, **kwargs):
                self.assertEqual((command, kwargs), ("start", {"autocreate":True}))
                state["started"] = True
                world.parent.mkdir(exist_ok=True)
            def save(_server, text):
                self.assertEqual(text,"save\n")
                self.assertTrue(state["started"])
                saves.append(text)
                state["saved"] = True
                if state["persist"]:
                    world.write_bytes(b"world payload")
            server = types.SimpleNamespace(data=data, run_command=start)
            server_module = types.ModuleType("server.server")
            server_module.DATAPATH = root
            server_module.Server = lambda _id: server
            runtime_module = types.ModuleType("server.runtime")
            runtime_module.get_runtime = lambda _server: types.SimpleNamespace(is_running=lambda _s:state["started"], send_input=save, read_logs=lambda _s,lines: "Listening on port 7777\n: Server started\n" if state["started"] else "")
            state_module = types.ModuleType("utils.state_io")
            state_module.state_lock = lambda _path: contextlib.nullcontext()
            core_module = types.ModuleType("core")
            core_module.program = types.SimpleNamespace(PATH=None)
            module = types.SimpleNamespace(checkvalue=lambda _server,key,value: int(value) if key[0]=="worldsize" else value,
                get_query_address=lambda _server:("127.0.0.1",7777,"terraria"))
            output = io.StringIO()
            with patch.dict(sys.modules, {"server.server":server_module,"server.runtime":runtime_module,"utils.state_io":state_module,"core":core_module}), patch.dict(os.environ, {"ALPHAGSM_ROOT":root}), patch.object(self.helper,"module_info",return_value=("terraria.vanilla",module,True)), contextlib.redirect_stdout(output), patch.object(self.helper.time,"monotonic",side_effect=[0,1,301]):
                self.helper.run_world("Friday", {"worldName":"Friday adventures","worldSize":1})
                self.assertEqual((data["worldname"],data["worldsize"],data["serverpassword"]),("Friday adventures",1,"secret-marker"))
                with self.assertRaises(ValueError):
                    self.helper.run_world("Friday", {"worldName":"Replacement","worldSize":3})
                self.assertEqual(data["worldname"], "Friday adventures")
                world.unlink()
                state["started"] = False
                state["persist"] = False
                saves.clear()
                with patch.object(self.helper.time,"monotonic",side_effect=[0,1,301]), patch.object(self.helper.time,"sleep",return_value=None):
                    with self.assertRaisesRegex(ValueError,"unverified"):
                        self.helper.run_world("Friday", {"worldName":"Friday adventures","worldSize":1})
                self.assertFalse(world.exists())
                self.assertEqual(output.getvalue().count("World saved and server started"),1)
            self.assertEqual(saves,["save\n"])
            self.assertIn("World saved and server started", output.getvalue())
            self.assertNotIn("secret-marker", output.getvalue())

if __name__ == "__main__":
    unittest.main()
