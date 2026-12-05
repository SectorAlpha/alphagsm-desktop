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

    def test_legacy_executable_relative_world_is_preserved_instead_of_duplicated(self):
        with tempfile.TemporaryDirectory() as root:
            legacy=Path(root)/"Linux/Worlds/Friday.wld"
            legacy.parent.mkdir(parents=True)
            legacy.write_bytes(b"existing-world")
            with self.assertRaises(ValueError):
                self.helper.world_path({"dir":root,"world":"Friday.wld","exe_name":"Linux/TerrariaServer.bin.x86_64"})
            self.assertEqual(legacy.read_bytes(),b"existing-world")

    def test_docker_readiness_uses_actual_mapped_game_port(self):
        module = types.SimpleNamespace(get_query_address=lambda _server:("127.0.0.1",7777,"terraria"))
        server = types.SimpleNamespace(data={}, name="Friday")
        runtime = types.SimpleNamespace(runtime_name="docker")
        runtime_module = types.ModuleType("server.runtime")
        runtime_module.resolve_runtime_metadata = lambda _server:{"container_name":"friday-game"}
        value = {"networkMode":"bridge","ports":{"7777/tcp":[{"HostIp":"0.0.0.0","HostPort":"7788"}]}}
        with patch.dict(sys.modules, {"server.runtime":runtime_module}), patch.object(self.helper.subprocess,"run",return_value=types.SimpleNamespace(returncode=0,stdout=__import__("json").dumps(value))):
            self.assertEqual(self.helper.query_endpoint(server,module,runtime),("127.0.0.1",7788))

    def test_creation_preserves_secrets_and_waits_for_real_protocol(self):
        with tempfile.TemporaryDirectory() as root:
            folder = Path(root)
            class Store(dict):
                @contextlib.contextmanager
                def transaction(self):
                    yield self
            data = Store(module="terraria.vanilla", dir=root, world="Friday.wld", serverpassword="secret-marker")
            world = folder / "Worlds" / "Friday.wld"
            def start(command, **kwargs):
                self.assertEqual((command, kwargs), ("start", {"autocreate":True}))
                world.parent.mkdir()
                world.write_bytes(b"world payload")
            server = types.SimpleNamespace(data=data, run_command=start)
            server_module = types.ModuleType("server.server")
            server_module.DATAPATH = root
            server_module.Server = lambda _id: server
            runtime_module = types.ModuleType("server.runtime")
            runtime_module.get_runtime = lambda _server: types.SimpleNamespace(is_running=lambda _s:world.exists())
            state_module = types.ModuleType("utils.state_io")
            state_module.state_lock = lambda _path: contextlib.nullcontext()
            query_module = types.ModuleType("utils.query")
            query_module.terraria_info = lambda host, port, timeout: self.assertEqual((host,port),("127.0.0.1",7777))
            core_module = types.ModuleType("core")
            core_module.program = types.SimpleNamespace(PATH=None)
            module = types.SimpleNamespace(checkvalue=lambda _server,key,value: int(value) if key[0]=="worldsize" else value,
                get_query_address=lambda _server:("127.0.0.1",7777,"terraria"))
            output = io.StringIO()
            with patch.dict(sys.modules, {"server.server":server_module,"server.runtime":runtime_module,"utils.state_io":state_module,"utils.query":query_module,"core":core_module}), patch.dict(os.environ, {"ALPHAGSM_ROOT":root}), patch.object(self.helper,"module_info",return_value=("terraria.vanilla",module,True)), contextlib.redirect_stdout(output):
                self.helper.run_world("Friday", {"worldName":"Friday adventures","worldSize":1})
                self.assertEqual((data["worldname"],data["worldsize"],data["serverpassword"]),("Friday adventures",1,"secret-marker"))
                with self.assertRaises(ValueError):
                    self.helper.run_world("Friday", {"worldName":"Replacement","worldSize":3})
                self.assertEqual(data["worldname"], "Friday adventures")
            self.assertIn("game connection verified", output.getvalue())
            self.assertNotIn("secret-marker", output.getvalue())

if __name__ == "__main__":
    unittest.main()
