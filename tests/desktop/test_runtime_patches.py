"""Protect the exact, provenance-pinned patch seam without touching upstream."""
import ast
import os
from types import SimpleNamespace
import hashlib
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

REPO = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("runtime_pack_builder", REPO / "scripts/build-runtime-pack.py")
builder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(builder)
SOURCES = json.loads((REPO / "scripts/runtime-pack-sources.v1.json").read_text(encoding="utf-8"))
PATCH = json.loads((REPO / SOURCES["desktopPatches"][0]["path"]).read_text(encoding="utf-8"))


class RuntimePatchTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="alphagsm-source-patch-test-")
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        for entry in SOURCES["desktopPatches"]:
            patch = json.loads((REPO / entry["path"]).read_text(encoding="utf-8"))
            destination = self.root / patch["path"]
            destination.parent.mkdir(parents=True, exist_ok=True)
            destination.write_bytes((REPO / "AlphaGSM" / patch["path"]).read_bytes())
        self.target = self.root / PATCH["path"]
        self.target.parent.mkdir(parents=True, exist_ok=True)
        self.upstream = (REPO / "AlphaGSM" / PATCH["path"]).read_bytes()
        self.target.write_bytes(self.upstream)

    def test_copied_source_is_guarded_and_upstream_is_unchanged(self):
        applied = builder.apply_desktop_patches(self.root, SOURCES)
        self.assertEqual((REPO / "AlphaGSM" / PATCH["path"]).read_bytes(), self.upstream)
        changed = self.target.read_text(encoding="utf-8")
        self.assertIn('if os.path.lexists(definition):', changed)
        self.assertLess(changed.index('if os.path.lexists(definition):'), changed.index('server = Server(tag, args[0])'))
        self.assertEqual(applied[0]["id"], "desktop-preserve-existing-definition-v1")
        self.assertEqual(applied[0]["sourceSha256"], hashlib.sha256(self.upstream).hexdigest())
        self.assertEqual(applied[0]["patchedSha256"], builder.digest(self.target))
        self.assertTrue((self.root / "runtime-patches/applied.json").is_file())
        self.assertTrue((self.root / "DESKTOP-PATCHES.md").is_file())

    def terraria_commands(self):
        target = self.root / "src/utils/gamemodules/terraria/common.py"
        if not target.exists():
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes((REPO / "AlphaGSM/src/utils/gamemodules/terraria/common.py").read_bytes())
        builder.apply_desktop_patches(self.root, SOURCES)
        tree = ast.parse(target.read_text(encoding="utf-8"))
        tree.body = [node for node in tree.body if isinstance(node, ast.FunctionDef) and node.name in {"_world_launch_paths", "_autocreate_world_args", "get_vanilla_start_command", "get_tshock_start_command"}]
        mapper_tree = ast.parse((REPO / "AlphaGSM/src/server/runtime.py").read_text(encoding="utf-8"))
        mapper_tree.body = [node for node in mapper_tree.body if isinstance(node, ast.FunctionDef) and node.name == "_map_host_path_into_container"]
        mapper_scope = {"os":os}
        exec(compile(mapper_tree,"runtime.py","exec"),mapper_scope)
        runtime = SimpleNamespace(resolve_runtime_metadata=lambda server:getattr(server,"metadata",{}),_map_host_path_into_container=mapper_scope["_map_host_path_into_container"])
        scope = {"os":os,"runtime_module":runtime,"ServerError":ValueError,"get_world_path":lambda server:os.path.join(server.data["dir"],"Worlds",server.data["world"])}
        exec(compile(tree,str(target),"exec"),scope)
        return scope

    def test_existing_terraria_world_is_selected_on_normal_start(self):
        scope = self.terraria_commands()
        server = SimpleNamespace(name="Friday",data={"dir":str(self.root),"world":"Friday.wld","worldname":"Friday adventures","worldsize":1,"exe_name":"Linux/TerrariaServer.bin.x86_64","port":7777,"maxplayers":8})
        executable = self.root / server.data["exe_name"]
        executable.parent.mkdir()
        executable.write_bytes(b"fixture")
        world = self.root / "Worlds/Friday.wld"
        self.assertEqual(scope["_autocreate_world_args"](server,False),[])
        self.assertIn("-autocreate",scope["_autocreate_world_args"](server,True))
        command,_ = scope["get_vanilla_start_command"](server,autocreate=True)
        self.assertEqual(command[command.index("-world")+1],str(world))
        self.assertEqual(command[command.index("-worldpath")+1],str(world.parent))
        world.parent.mkdir()
        world.write_bytes(b"existing-world-must-be-preserved")
        for autocreate in (True,False):
            self.assertEqual(scope["_autocreate_world_args"](server,autocreate),["-world",str(world)])
        self.assertEqual(world.read_bytes(),b"existing-world-must-be-preserved")

    def test_docker_world_arguments_use_actual_container_mount_targets(self):
        scope = self.terraria_commands()
        server = SimpleNamespace(name="Friday",data={"dir":str(self.root),"world":"Friday.wld","worldsize":1,"exe_name":"Linux/TerrariaServer.bin.x86_64","port":7777,"maxplayers":8},metadata={"runtime":"docker","mounts":[{"source":str(self.root),"target":"/custom/game-root"}]})
        executable = self.root / server.data["exe_name"]
        executable.parent.mkdir()
        executable.write_bytes(b"fixture")
        for function in ("get_vanilla_start_command","get_tshock_start_command"):
            command,_ = scope[function](server,autocreate=True)
            self.assertEqual(command[command.index("-world")+1],"/custom/game-root/Worlds/Friday.wld")
            self.assertEqual(command[command.index("-worldpath")+1],"/custom/game-root/Worlds")
            self.assertNotIn(str(self.root)," ".join(command))
        server.metadata["mounts"] = []
        with self.assertRaises(ValueError):
            scope["get_vanilla_start_command"](server,autocreate=True)

    def test_missing_or_ambiguous_anchor_is_rejected_before_source_changes(self):
        for content in ["# source changed\n", self.upstream.decode("utf-8") + PATCH["find"]]:
            with self.subTest(content=content[:20]):
                self.target.write_text(content, encoding="utf-8", newline="\n")
                before = self.target.read_bytes()
                with self.assertRaisesRegex(ValueError, "exactly one anchor"):
                    builder.apply_desktop_patches(self.root, SOURCES)
                self.assertEqual(self.target.read_bytes(), before)

    def test_unpinned_patch_bytes_are_rejected_before_source_changes(self):
        sources = {"desktopPatches": [{**SOURCES["desktopPatches"][0], "sha256": "0" * 64}]}
        with self.assertRaisesRegex(ValueError, "checksum mismatch"):
            builder.apply_desktop_patches(self.root, sources)
        self.assertEqual(self.target.read_bytes(), self.upstream)


if __name__ == "__main__":
    unittest.main()
