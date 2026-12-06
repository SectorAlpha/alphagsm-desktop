"""Executable DirectX CI contracts; no real download, extraction or installation."""
import json
import os
from pathlib import Path
import shutil
import struct
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts/prepare-windows-directx.ps1"
PWSH = os.environ.get("ALPHAGSM_TEST_PWSH") or shutil.which("pwsh")


def quote(value):
    return "'" + str(value).replace("'", "''") + "'"


@unittest.skipUnless(PWSH, "PowerShell is needed for executable script contracts")
class DirectXPrerequisiteTests(unittest.TestCase):
    def run_ps(self, body):
        self.assertTrue(SCRIPT.is_file(), "The guarded DirectX preparation script must exist")
        with tempfile.TemporaryDirectory(prefix="alphagsm-dx-contract-") as directory:
            fixture = Path(directory) / "fixture.ps1"
            fixture.write_text("$ErrorActionPreference='Stop'\n" + f". {quote(SCRIPT)}\n" + body)
            environment = dict(os.environ, XDG_CACHE_HOME=directory + "/cache",
                               XDG_CONFIG_HOME=directory + "/config", XDG_DATA_HOME=directory + "/data")
            result = subprocess.run([PWSH, "-NoLogo", "-NoProfile", "-File", str(fixture)],
                                    capture_output=True, text=True, timeout=30, env=environment)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_host_guard_rejects_before_any_output(self):
        self.run_ps("""
$env:RUNNER_ENVIRONMENT='self-hosted'
$output=Join-Path ([IO.Path]::GetTempPath()) ('must-not-write-'+[Guid]::NewGuid()+'.json')
$rejected=$false
try { Prepare-DirectXCiPrerequisite -OutputPath $output } catch { $rejected=$true }
if (!$rejected -or (Test-Path -LiteralPath $output)) { throw 'The CI guard did not run first.' }
""")

    def test_outer_and_inner_pins_and_microsoft_signature_are_required(self):
        self.run_ps("""
$subject='CN=Microsoft Corporation, O=Microsoft Corporation, C=US'
Assert-DirectXPackageMetadata -Bytes 100275120 -Sha256 '053f76dcbb28802e23341b6a787e3b0791c0fa5c8d4d011b1044172dbf89c73b'
foreach ($case in @(@{Bytes=1;Sha256=('0'*64)},@{Bytes=100275120;Sha256=('0'*64)})) {
 $rejected=$false; try { Assert-DirectXPackageMetadata @case } catch { $rejected=$true }
 if (!$rejected) { throw 'Unpinned package accepted' }
}
Assert-DirectXMicrosoftSignatureMetadata -Status Valid -Subject $subject
foreach ($case in @(@{Status='NotTrusted';Subject=$subject},@{Status='Valid';Subject='CN=Fake, O=Microsoft Corporation'},@{Status='Valid';Subject='CN=Microsoft Corporation, O=Microsoft Corporation Fake'})) {
 $rejected=$false; try { Assert-DirectXMicrosoftSignatureMetadata @case } catch { $rejected=$true }
 if (!$rejected) { throw 'Unverified signature accepted' }
}
$rejected=$false;try { Assert-DirectXFilePin -Name DXSETUP.exe -Bytes 517976 -Sha256 ('0'*64) } catch { $rejected=$true }
if (!$rejected) { throw 'Modified extracted executable accepted' }
Assert-DirectXFilePin -Name DXSETUP.exe -Bytes 517976 -Sha256 '8f47d7121ef6532ad9ad9901e44e237f5c30448b752028c58a9d19521414e40d'
""")

    def test_owned_extraction_rejects_escape_and_unmarked_roots(self):
        with tempfile.TemporaryDirectory(prefix="alphagsm-dx-owned-") as directory:
            root = Path(directory) / "alphagsm-directx-fixture"
            root.mkdir()
            inside = root / "extracted"
            inside.mkdir()
            (root / ".alphagsm-directx-ci").write_text("owned-directx-june2010")
            outside = Path(directory) / "outside"
            outside.mkdir()
            self.run_ps(f"""
$env:RUNNER_TEMP={quote(directory)}
Assert-DirectXOwnedPath -Root {quote(root)} -Path {quote(inside)}
foreach ($path in @({quote(outside)},{quote(root / 'extracted/../../outside')})) {{
 $rejected=$false; try {{ Assert-DirectXOwnedPath -Root {quote(root)} -Path $path }} catch {{ $rejected=$true }}
 if (!$rejected) {{ throw 'Extraction escaped the owned root.' }}
}}
Remove-Item -Force -LiteralPath {quote(root / '.alphagsm-directx-ci')}
$rejected=$false;try {{ Assert-DirectXOwnedPath -Root {quote(root)} -Path {quote(inside)} }} catch {{ $rejected=$true }}
if (!$rejected) {{ throw 'Unmarked root accepted' }}
""")

    def test_owned_extraction_rejects_symlinks(self):
        with tempfile.TemporaryDirectory(prefix="alphagsm-dx-link-") as directory:
            root = Path(directory) / "alphagsm-directx-fixture"
            root.mkdir()
            (root / ".alphagsm-directx-ci").write_text("owned-directx-june2010")
            outside = Path(directory) / "outside"
            outside.mkdir()
            try:
                (root / "extracted").symlink_to(outside, target_is_directory=True)
            except OSError as error:
                self.skipTest(f"Symlink privilege unavailable: {error.errno}")
            self.run_ps(f"""
$env:RUNNER_TEMP={quote(directory)}
$rejected=$false;try {{ Assert-DirectXOwnedPath -Root {quote(root)} -Path {quote(root / 'extracted')} }} catch {{ $rejected=$true }}
if (!$rejected) {{ throw 'Reparse extraction path accepted' }}
""")

    def test_readiness_requires_both_actual_x86_images_and_expected_versions(self):
        with tempfile.TemporaryDirectory(prefix="alphagsm-dx-images-") as directory:
            root = Path(directory)
            def dll(name, machine):
                binary = bytearray(128)
                binary[:2] = b"MZ"
                struct.pack_into("<I", binary, 60, 64)
                binary[64:68] = b"PE\0\0"
                struct.pack_into("<H", binary, 68, machine)
                (root / name).write_bytes(binary)
            dll("d3dx9_41.dll", 0x14C)
            dll("X3DAudio1_7.dll", 0x14C)
            self.run_ps(f"""
$versions={{param($Path) if ([IO.Path]::GetFileName($Path) -eq 'd3dx9_41.dll') {{ return [version]'9.26.952.2844' }} else {{ return [version]'9.28.1886.0' }} }}
$state=Get-DirectXRuntimeInDirectory -Directory {quote(root)} -VersionReader $versions
if (!$state.ready -or $state.files.Count -ne 2) {{ throw 'Expected components not detected' }}
$state=Get-DirectXRuntimeInDirectory -Directory {quote(root)} -VersionReader {{[version]'1.0.0.0'}}
if ($state.ready) {{ throw 'Old versions accepted' }}
""")
            dll("X3DAudio1_7.dll", 0x8664)
            self.run_ps(f"""
$versions={{param($Path) if ([IO.Path]::GetFileName($Path) -eq 'd3dx9_41.dll') {{ return [version]'9.26.952.2844' }} else {{ return [version]'9.28.1886.0' }} }}
if ((Get-DirectXRuntimeInDirectory -Directory {quote(root)} -VersionReader $versions).ready) {{ throw 'x64 accepted for x86 game' }}
""")

    def preparation(self, *, after=True, bad_package=False, bad_setup=False, exit_code=0):
        with tempfile.TemporaryDirectory(prefix="alphagsm-dx-flow-") as directory:
            output, trace = Path(directory) / "report.json", Path(directory) / "trace.json"
            self.run_ps(f"""
$env:RUNNER_TEMP={quote(directory)}
$script:events=[Collections.Generic.List[string]]::new(); $script:checks=0
function Assert-DirectXCiRunner {{}}
function Get-DirectXRuntime {{
 $script:events.Add('inspect');$script:checks++
 return @{{ready=($script:checks -gt 1 -and ${str(after).lower()});files=@()}}
}}
function Invoke-WebRequest {{param($Uri,$OutFile) $script:events.Add('download');[IO.File]::WriteAllText($OutFile,'owned-fixture')}}
function Assert-DirectXPackage {{param($Path) $script:events.Add('verify-package');if (${str(bad_package).lower()}) {{throw 'Bad package'}};return @{{status='Valid'}}}}
function Invoke-DirectXOwnedProcess {{
 param($Path,$Arguments,$WorkingDirectory)
 if ([IO.Path]::GetFileName($Path) -eq 'directx_Jun2010_redist.exe') {{
  if ($Arguments.Count -ne 3 -or $Arguments[0] -ne '/Q' -or $Arguments[1] -ne '/C' -or $Arguments[2] -notlike '/T:*') {{throw 'Unsafe extraction arguments'}}
  $script:events.Add('extract')
  foreach ($name in @('DXSETUP.exe','DSETUP.dll','dsetup32.dll')) {{ [IO.File]::WriteAllText((Join-Path $WorkingDirectory $name),'setup-fixture') }}
  return 0
 }}
 if (($Arguments -join ' ') -ne '/silent') {{throw 'Unsafe installation arguments'}}
 $script:events.Add('install');return {exit_code}
}}
function Assert-DirectXExtractedSetup {{param($Root,$Directory)
 $script:events.Add('verify-setup');Assert-DirectXOwnedPath -Root $Root -Path $Directory
 if (${str(bad_setup).lower()}) {{throw 'Bad setup'}};return @{{status='Valid'}}
}}
$caught=$false;try {{Prepare-DirectXCiPrerequisite -OutputPath {quote(output)}}} catch {{$caught=$true}}
@{{events=@($script:events);caught=$caught}} | ConvertTo-Json | Set-Content -LiteralPath {quote(trace)}
""")
            return json.loads(output.read_text(encoding="utf-8-sig")), json.loads(trace.read_text(encoding="utf-8-sig"))

    def test_extract_verify_install_and_postdetect_are_all_required(self):
        report, trace = self.preparation()
        self.assertEqual(trace["events"], ["inspect", "download", "verify-package", "extract", "verify-setup", "install", "inspect"])
        self.assertFalse(trace["caught"])
        self.assertEqual(report["result"], "ready")
        report, trace = self.preparation(after=False)
        self.assertTrue(trace["caught"])
        self.assertEqual(report["result"], "failed")

    def test_failed_verification_cannot_reach_install(self):
        for arguments in ({"bad_package": True}, {"bad_setup": True}):
            report, trace = self.preparation(**arguments)
            self.assertTrue(trace["caught"])
            self.assertNotIn("install", trace["events"])
            self.assertEqual(report["result"], "failed")

    def test_restart_request_cannot_report_ready(self):
        for code in (1, 3010, 1641):
            report, trace = self.preparation(exit_code=code)
            self.assertTrue(trace["caught"])
            self.assertEqual(report["result"], "restart-required")
            self.assertTrue(report["restartRequired"])


if __name__ == "__main__":
    unittest.main()
