"""Keep the native diagnostic restricted to fixed metadata and owned files."""
import importlib.util
from pathlib import Path
import unittest
from unittest import mock


PROBE = Path(__file__).with_name("windows-support-signature-probe.py")


class WindowsSignatureProbeTests(unittest.TestCase):
    def setUp(self):
        spec = importlib.util.spec_from_file_location("windows_signature_probe", PROBE)
        self.probe = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.probe)

    def test_decodes_the_actual_production_script_without_rewriting_it(self):
        source = PROBE.parents[2] / "src-tauri/src/alphagsm/windows_terraria.rs"
        script = self.probe.embedded_signature_script(source)
        self.assertIn("Get-AuthenticodeSignature -LiteralPath $env:ALPHAGSM_WINDOWS_SUPPORT_INSTALLER", script)
        self.assertIn(r"(^|,\s*)CN=Microsoft Corporation", script)
        self.assertNotIn(r"(^|,\\s*)", script)

    def test_safe_metadata_discards_unknown_text_and_values(self):
        output = '{"status":"private path /secret","signerPresent":true,"cnMicrosoft":true,"organizationMicrosoft":false,"exceptionCategory":"private-data","exceptionType":"private-type","hresult":-2147024891,"private":"secret"}'
        self.assertEqual(self.probe.safe_metadata(output), {
            "status": "other", "signerPresent": True, "cnMicrosoft": True,
            "organizationMicrosoft": False, "exceptionCategory": "other",
            "exceptionType": "other", "hresult": -2147024891,
        })

    def test_unparseable_or_wrongly_typed_metadata_never_echoes_output(self):
        for output in ("private error/path", "[]", '{"signerPresent":"secret","hresult":"private"}'):
            with self.subTest(output=output):
                record = self.probe.safe_metadata(output)
                self.assertNotIn("private", str(record))
                self.assertNotIn("secret", str(record))

    def test_clean_module_path_variant_removes_only_inherited_module_search_path(self):
        for name in ("PSModulePath", "PSMODULEPATH", "psmodulepath"):
            with self.subTest(name=name), mock.patch.dict(self.probe.os.environ, {name: "core-only", "SystemRoot": "owned-system"}, clear=True):
                subprocess_result = mock.Mock(returncode=0, stdout=b"", stderr=b"")
                with mock.patch.object(self.probe.subprocess, "run", return_value=subprocess_result) as run:
                    self.probe.execute("fixed-shell", "fixed-script", "owned-installer", clean_module_path=True)
                environment = run.call_args.kwargs["env"]
                self.assertFalse(any(key.casefold() == "psmodulepath" for key in environment))
                self.assertEqual(environment["SystemRoot"], "owned-system")

    def test_trusted_module_variant_replaces_core_paths_with_only_fixed_windows_modules(self):
        with mock.patch.dict(self.probe.os.environ, {"PSMODULEPATH": "core-only", "SystemRoot": "owned-system"}, clear=True):
            with mock.patch.object(self.probe.subprocess, "run", return_value=mock.Mock(returncode=0, stdout=b"", stderr=b"")) as run:
                self.probe.execute("fixed-shell", "fixed-script", "owned-installer", trusted_module_path=Path("owned-windows-modules"))
            environment = run.call_args.kwargs["env"]
            self.assertEqual([value for key, value in environment.items() if key.casefold() == "psmodulepath"], ["owned-windows-modules"])
            self.assertEqual(environment["SystemRoot"], "owned-system")


if __name__ == "__main__":
    unittest.main()
