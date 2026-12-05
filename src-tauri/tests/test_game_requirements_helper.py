import importlib.util
import contextlib
import io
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
