"""Exercise the CI prerequisite policy without installing software on this host."""
import json
import os
from pathlib import Path
import shutil
import struct
import subprocess
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts" / "prepare-windows-terraria.ps1"
PWSH = os.environ.get("ALPHAGSM_TEST_PWSH") or shutil.which("pwsh")


def ps_quote(value):
    return "'" + str(value).replace("'", "''") + "'"


@unittest.skipUnless(PWSH, "PowerShell is needed for executable script contracts")
class TerrariaPrerequisiteTests(unittest.TestCase):
    def run_ps(self, body, *, expect_success=True, env=None):
        self.assertTrue(SCRIPT.is_file(), "The guarded preparation script must exist")
        with tempfile.TemporaryDirectory(prefix="alphagsm-vc-contract-") as directory:
            fixture = Path(directory) / "fixture.ps1"
            fixture.write_text(
                "$ErrorActionPreference = 'Stop'\n"
                f". {ps_quote(SCRIPT)}\n" + body,
                encoding="utf-8",
            )
            environment = dict(os.environ if env is None else env,
                               XDG_CACHE_HOME=str(Path(directory) / "cache"),
                               XDG_CONFIG_HOME=str(Path(directory) / "config"),
                               XDG_DATA_HOME=str(Path(directory) / "data"))
            completed = subprocess.run(
                [PWSH, "-NoLogo", "-NoProfile", "-File", str(fixture)],
                text=True, capture_output=True, timeout=25, env=environment,
            )
            if expect_success:
                self.assertEqual(completed.returncode, 0, completed.stdout + completed.stderr)
            return completed

    def test_cli_refuses_non_hosted_runner_before_writing(self):
        self.assertTrue(SCRIPT.is_file())
        with tempfile.TemporaryDirectory(prefix="alphagsm-vc-guard-") as directory:
            output = Path(directory) / "must-not-exist" / "report.json"
            environment = dict(os.environ, GITHUB_ACTIONS="true", RUNNER_OS="Windows",
                               RUNNER_ENVIRONMENT="self-hosted",
                               XDG_CACHE_HOME=str(Path(directory) / "cache"),
                               XDG_CONFIG_HOME=str(Path(directory) / "config"),
                               XDG_DATA_HOME=str(Path(directory) / "data"))
            result = subprocess.run(
                [PWSH, "-NoLogo", "-NoProfile", "-File", str(SCRIPT), "-OutputPath", str(output)],
                text=True, capture_output=True, timeout=20, env=environment,
            )
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("silent prerequisite installer is restricted", result.stderr)
            self.assertIn("GitHub Actions runners", result.stderr)
            self.assertFalse(output.parent.exists())

    def test_installer_policy_rejects_each_failed_verification(self):
        self.run_ps(r"""
$valid = @{
    Bytes = 8993744
    Sha256 = '99dce3c841cc6028560830f7866c9ce2928c98cf3256892ef8e6cf755147b0d8'
    Status = 'Valid'
    Subject = 'CN=Microsoft Corporation, O=Microsoft Corporation, C=US'
}
Assert-TerrariaInstallerMetadata @valid
foreach ($case in @(
    @{Bytes=1}, @{Sha256=('0' * 64)}, @{Status='NotTrusted'},
    @{Subject='CN=Fake, O=Microsoft Corporation, C=US'},
    @{Subject='CN=Microsoft Corporation, O=Microsoft Corporation Fake, C=US'}
)) {
    $candidate = $valid.Clone()
    foreach ($key in $case.Keys) { $candidate[$key] = $case[$key] }
    $rejected = $false
    try { Assert-TerrariaInstallerMetadata @candidate } catch { $rejected = $true }
    if (!$rejected) { throw 'Unverified installer metadata was accepted.' }
}
""")

    def test_pe_detection_checks_real_header_without_loading_dll(self):
        with tempfile.TemporaryDirectory(prefix="alphagsm-vc-pe-") as directory:
            for machine in (0x14C, 0x8664):
                binary = bytearray(132)
                binary[:2] = b"MZ"
                struct.pack_into("<I", binary, 0x3C, 0x70)
                binary[0x70:0x74] = b"PE\0\0"
                struct.pack_into("<H", binary, 0x74, machine)
                path = Path(directory) / f"fixture-{machine}.dll"
                path.write_bytes(binary)
                self.run_ps(f"if ((Get-TerrariaPeMachine {ps_quote(path)}) -ne {machine}) {{ throw 'Incorrect PE machine' }}")
            invalid = Path(directory) / "invalid.dll"
            invalid.write_bytes(b"not a PE file")
            self.run_ps(f"if ($null -ne (Get-TerrariaPeMachine {ps_quote(invalid)})) {{ throw 'Invalid image accepted' }}")

    def run_preparation(self, *, before_ready=False, after_ready=True, exit_code=0,
                        invalid_installer=False, timeout=False):
        with tempfile.TemporaryDirectory(prefix="alphagsm-vc-prepare-") as directory:
            output = Path(directory) / "report.json"
            event_file = Path(directory) / "events.json"
            body = f"""
$env:RUNNER_TEMP = {ps_quote(directory)}
$script:events = [System.Collections.Generic.List[string]]::new()
$script:detections = 0
function Assert-TerrariaCiRunner {{}}
function Get-TerrariaVcRuntime {{
    $script:events.Add('inspect')
    $script:detections++
    $ready = if ($script:detections -eq 1) {{ ${str(before_ready).lower()} }} else {{ ${str(after_ready).lower()} }}
    return [ordered]@{{ ready=$ready; files=@() }}
}}
function Invoke-WebRequest {{
    param($Uri, $OutFile)
    if ($Uri -ne 'https://download.microsoft.com/download/1/6/5/165255E7-1014-4D0A-B094-B6A430A6BFFC/vcredist_x86.exe') {{ throw 'Unexpected package URL' }}
    $script:events.Add('download')
    [IO.File]::WriteAllText($OutFile, 'owned installer fixture')
}}
function Assert-TerrariaInstaller {{
    param($Path)
    $script:events.Add('verify')
    if (${str(invalid_installer).lower()}) {{ throw 'Invalid installer fixture' }}
    return [ordered]@{{ status='Valid'; publisher='CN=Microsoft Corporation, O=Microsoft Corporation' }}
}}
function Start-Process {{
    param($FilePath, $ArgumentList, [switch]$PassThru)
    if (($ArgumentList -join ' ') -ne '/q /norestart' -or !$PassThru) {{ throw 'Unsafe unattended arguments' }}
    $script:events.Add('install')
    $p = [pscustomobject]@{{ ExitCode={exit_code}; Id=123456789 }}
    $p | Add-Member ScriptMethod WaitForExit {{ param($Milliseconds) return ${str(not timeout).lower()} }}
    $p | Add-Member ScriptMethod Refresh {{}}
    return $p
}}
function Stop-TerrariaOwnedInstaller {{
    param($Process)
    if ($Process.Id -ne 123456789) {{ throw 'Cleanup targeted an unrelated process' }}
    $script:events.Add('terminate-owned-installer')
}}
$caught = $false
try {{ Prepare-TerrariaCiPrerequisite -OutputPath {ps_quote(output)} }} catch {{ $caught = $true }}
@{{ events=@($script:events); caught=$caught }} | ConvertTo-Json | Set-Content -LiteralPath {ps_quote(event_file)}
"""
            self.run_ps(body)
            return json.loads(output.read_text(encoding="utf-8-sig")), json.loads(event_file.read_text(encoding="utf-8-sig"))

    def test_ready_runtime_skips_download_and_install(self):
        report, trace = self.run_preparation(before_ready=True)
        self.assertEqual(trace["events"], ["inspect"])
        self.assertFalse(trace["caught"])
        self.assertEqual(report["result"], "ready")
        self.assertIsNone(report["installer"])

    def test_install_requires_verification_then_actual_runtime_detection(self):
        report, trace = self.run_preparation()
        self.assertEqual(trace["events"], ["inspect", "download", "verify", "install", "inspect"])
        self.assertFalse(trace["caught"])
        self.assertEqual(report["result"], "ready")
        self.assertTrue(report["after"]["ready"])
        self.assertFalse(report["restartRequired"])

    def test_unverified_installer_never_executes(self):
        report, trace = self.run_preparation(invalid_installer=True)
        self.assertEqual(trace["events"], ["inspect", "download", "verify"])
        self.assertTrue(trace["caught"])
        self.assertEqual(report["result"], "failed")

    def test_restart_and_missing_runtime_cannot_report_ready(self):
        report, trace = self.run_preparation(exit_code=3010)
        self.assertTrue(trace["caught"])
        self.assertEqual(report["result"], "restart-required")
        self.assertTrue(report["restartRequired"])
        report, trace = self.run_preparation(after_ready=False)
        self.assertTrue(trace["caught"])
        self.assertEqual(report["result"], "failed")
        report, trace = self.run_preparation(exit_code=1603)
        self.assertTrue(trace["caught"])
        self.assertEqual(report["result"], "failed")

    def test_installer_timeout_terminates_only_its_owned_process(self):
        report, trace = self.run_preparation(timeout=True)
        self.assertTrue(trace["caught"])
        self.assertEqual(trace["events"][-1], "terminate-owned-installer")
        self.assertEqual(report["result"], "failed")


if __name__ == "__main__":
    unittest.main()
