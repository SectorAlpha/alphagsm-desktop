"""Exercise local-only launch defaults against the copied, patched runtime."""
import ast
import importlib.util
import json
import os
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from zipfile import ZipFile

REPO = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("runtime_network_builder", REPO / "scripts/build-runtime-pack.py")
builder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(builder)
SOURCES = json.loads((REPO / "scripts/runtime-pack-sources.v1.json").read_text(encoding="utf-8"))


class TerrariaNetworkDefaultsTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix="alphagsm-network-defaults-")
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        for entry in SOURCES["desktopPatches"]:
            patch = json.loads((REPO / entry["path"]).read_text(encoding="utf-8"))
            destination = self.root / patch["path"]
            destination.parent.mkdir(parents=True, exist_ok=True)
            destination.write_bytes((REPO / "AlphaGSM" / patch["path"]).read_bytes())
        builder.apply_desktop_patches(self.root, SOURCES)
        target = self.root / "src/utils/gamemodules/terraria/common.py"
        tree = ast.parse(target.read_text(encoding="utf-8"))
        tree.body = [node for node in tree.body if isinstance(node, ast.FunctionDef)
                     and node.name == "get_vanilla_start_command"]
        self.scope = {"os": os, "ServerError": ValueError,
                      "_world_launch_paths": lambda server: (server.world, server.world, str(Path(server.world).parent)),
                      "_autocreate_world_args": lambda server, autocreate: ["-world", server.world]}
        exec(compile(tree, str(target), "exec"), self.scope)

    def test_native_launch_disables_automatic_port_forwarding_without_changing_world(self):
        world = self.root / "Worlds" / "Friday.wld"
        world.parent.mkdir()
        world.write_bytes(b"existing world")
        for executable in ("Linux/TerrariaServer.bin.x86_64", "Windows/TerrariaServer.exe"):
            with self.subTest(executable=executable):
                payload = self.root / executable
                payload.parent.mkdir(exist_ok=True)
                payload.write_bytes(b"fixture executable; never launched")
                server = SimpleNamespace(world=str(world), data={"dir": str(self.root), "exe_name": executable,
                                         "port": 7788, "maxplayers": 8, "serverpassword": "join-only-fixture"})
                command, directory = self.scope["get_vanilla_start_command"](server)
                self.assertEqual(command.count("-noupnp"), 1)
                self.assertNotIn("-steam", command)
                self.assertEqual(command[command.index("-port") + 1], "7788")
                self.assertEqual(command[command.index("-world") + 1], str(world))
                self.assertEqual(command[command.index("-password") + 1], "join-only-fixture")
                self.assertEqual(directory, str(self.root))
                self.assertNotIn("-autocreate", command)
                self.assertEqual(world.read_bytes(), b"existing world")

    def test_container_launch_keeps_its_mapped_world_path_and_disables_upnp(self):
        payload = self.root / "Linux/TerrariaServer.bin.x86_64"
        payload.parent.mkdir()
        payload.write_bytes(b"fixture executable; never launched")
        server = SimpleNamespace(world="/srv/game/Worlds/Friday.wld", data={"dir": str(self.root),
                                 "exe_name": "Linux/TerrariaServer.bin.x86_64", "port": 7788, "maxplayers": 8})
        command, _ = self.scope["get_vanilla_start_command"](server, autocreate=True)
        self.assertEqual(command.count("-noupnp"), 1)
        self.assertEqual(command[command.index("-world") + 1], "/srv/game/Worlds/Friday.wld")

    @unittest.skipUnless(os.environ.get("ALPHAGSM_TEST_TERRARIA_ZIP"), "optional official server archive")
    def test_publisher_archive_documents_the_disabling_flag(self):
        with ZipFile(os.environ["ALPHAGSM_TEST_TERRARIA_ZIP"]) as archive:
            names = [name for name in archive.namelist() if name.endswith("Windows/serverconfig.txt")]
            self.assertEqual(len(names), 1)
            text = archive.read(names[0]).decode("cp1252")
        self.assertRegex(text, r"-noupnp[^\r\n]+Disables automatic port forwarding")


if __name__ == "__main__":
    unittest.main()
