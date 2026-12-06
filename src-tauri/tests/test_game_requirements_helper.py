import importlib.util
import contextlib
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
import types
from unittest.mock import patch


HELPER = Path(__file__).parents[1] / "scripts" / "game_requirements_helper.py"
RUNTIME = Path(__file__).parents[1] / "resources" / "runtime" / "AlphaGSM"


class GameRequirementsTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.profile = tempfile.TemporaryDirectory()
        config = Path(cls.profile.name) / "alphagsm.conf"
        config.write_text(f"[core]\ndatapath={cls.profile.name}/servers\n[steamcmd]\npath={cls.profile.name}/steamcmd\n")
        cls.environment = patch.dict(os.environ, {
            "ALPHAGSM_ROOT": str(RUNTIME),
            "ALPHAGSM_CONFIG_LOCATION": str(config),
            "ALPHAGSM_USERCONFIG_LOCATION": str(config),
        })
        cls.environment.start()

    @classmethod
    def tearDownClass(cls):
        cls.environment.stop()
        cls.profile.cleanup()

    def report(self, module_id):
        self.assertTrue(HELPER.is_file(), "the fixed-purpose requirements helper is missing")
        spec = importlib.util.spec_from_file_location("game_requirements_helper", HELPER)
        helper = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(helper)
        return helper.inspect(module_id)

    def test_real_terraria_declares_port_and_version_without_claiming_complete_requirements(self):
        report = self.report("terraria.vanilla")
        self.assertEqual(report["moduleId"], "terraria.vanilla")
        self.assertFalse(report["requirementsKnown"])
        self.assertEqual({field["key"] for field in report["fields"]}, {"port", "directory", "version"})
        self.assertTrue(report["directoryRequiresPort"])
        self.assertIn("url", report["unsupportedInputs"])
        self.assertFalse(any(field["required"] for field in report["fields"]))

    def test_real_tf2_has_a_port_and_no_invented_token_or_account_requirement(self):
        report = self.report("teamfortress2")
        self.assertEqual([field["key"] for field in report["fields"]], ["port", "directory"])
        self.assertFalse(report["requirementsKnown"])

    def test_real_minecraft_reports_the_existing_explicit_agreement_separately(self):
        report = self.report("minecraft.vanilla")
        self.assertEqual(report["agreement"], "minecraftEula")
        self.assertEqual({field["key"] for field in report["fields"]}, {"port", "directory", "version"})

    def test_custom_minecraft_preserves_its_declared_explicit_agreement(self):
        self.assertEqual(self.report("minecraft.custom")["agreement"], "minecraftEula")

    def test_tf2_exposes_declared_download_and_ports_without_inventing_a_token(self):
        report = self.report("teamfortress2")
        notices = report["declarations"]
        text = json.dumps(notices).lower()
        self.assertIn("232250", text)
        self.assertIn("anonymous", text)
        self.assertIn("game port + 1: udp", text)
        self.assertIn("game port + 5: udp", text)
        self.assertNotIn("gslt", text)
        self.assertNotIn("token", text)
        self.assertFalse(report["requirementsKnown"])

    def test_archive_runtime_family_does_not_invent_steamcmd_download_requirements(self):
        report = self.report("terraria.vanilla")
        self.assertFalse(any(notice["kind"] == "download" for notice in report["declarations"]))
        self.assertFalse(report["requirementsKnown"])

    def test_declared_java_dotnet_bash_and_provider_prerequisites_are_visible(self):
        for module, requirement in [("minecraft.vanilla", "Java"), ("terraria.tshock", ".NET"),
                                    ("terraria.tmodloader", "Bash"), ("askaserver", "1898300"),
                                    ("battlebitserver", "apiendpoint")]:
            with self.subTest(module=module):
                report = self.report(module)
                self.assertIn(requirement, json.dumps(report["declarations"]))
                self.assertFalse(report["requirementsKnown"])

    def test_steam_credentials_are_shared_account_settings_not_server_settings(self):
        notices = self.report("acserver")["declarations"]
        account = next(notice for notice in notices if notice["id"] == "steam-account")
        text = " ".join(account["details"])
        self.assertIn("Runtime & Config", text)
        self.assertIn("[downloader.steamcmd]", text)
        self.assertIn("Steam Guard", text)
        self.assertNotIn("server's Settings", text)

    def test_static_declaration_reading_never_executes_runtime_or_provider_hooks(self):
        spec = importlib.util.spec_from_file_location("game_requirements_helper", HELPER)
        helper = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(helper)
        with tempfile.TemporaryDirectory() as root:
            source = Path(root) / "src/gamemodules/example.py"
            source.parent.mkdir(parents=True)
            marker = Path(root) / "should-not-exist"
            source.write_text(f'''\nget_runtime_requirements = make_runtime_requirements_builder(family="java", extra={{"host_dependencies": ({{"display_name": "Bash"}},)}})\ndef get_provider_requirements(server):\n    open({str(marker)!r}, "w").write("secret-marker")\n    return [{{"summary": server.data["secret"]}}]\n''')
            notices = helper.read_declarations(root, "example")
            self.assertIn("Bash", json.dumps(notices))
            self.assertNotIn("secret-marker", json.dumps(notices))
            self.assertFalse(marker.exists())

    def test_aliases_resolve_to_real_modules_and_inspection_creates_no_server(self):
        report = self.report("terraria")
        self.assertEqual(report["moduleId"], "terraria.vanilla")
        self.assertFalse((Path(self.profile.name) / "servers").exists())

    def test_rejects_non_catalog_modules_instead_of_importing_arbitrary_python(self):
        with self.assertRaises(ValueError):
            self.report("os.path")

    def test_import_diagnostics_are_suppressed_and_configure_is_never_run(self):
        self.report("terraria.vanilla")
        from utils.cmdparse.cmdspec import ArgSpec, CmdSpec
        spec = importlib.util.spec_from_file_location("game_requirements_helper", HELPER)
        helper = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(helper)

        def configure(server, ask, port=None):
            raise AssertionError("requirements inspection must not execute configure")

        def import_module(name):
            print("example-secret")
            print("example-secret", file=sys.stderr)
            return types.SimpleNamespace(configure=configure, command_args={"setup": CmdSpec(
                optionalarguments=(ArgSpec("PORT", "Game listener", int),)
            )})

        stdout, stderr = io.StringIO(), io.StringIO()
        with patch.object(helper.importlib, "import_module", side_effect=import_module), contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
            report = helper.inspect("terraria.vanilla")
        self.assertEqual(stdout.getvalue(), "")
        self.assertEqual(stderr.getvalue(), "")
        self.assertNotIn("example-secret", str(report))


if __name__ == "__main__":
    unittest.main()
