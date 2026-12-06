"""Execute the shipped interactive launcher's exception/result contract safely."""
import os
import json
import re
from pathlib import Path
import shutil
import subprocess
import unittest

SCRIPT = Path(__file__).resolve().parents[2] / "src-tauri/scripts/windows_support_interactive.ps1"


class WindowsSupportInteractiveTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.powershell = os.environ.get("ALPHAGSM_TEST_POWERSHELL") or shutil.which("pwsh")
        if not cls.powershell:
            raise unittest.SkipTest("Executable PowerShell contracts run on the Windows CI runner")

    def execute(self, body):
        prefix = r'''
$ErrorActionPreference='Stop'
$errors=$null
$ast=[System.Management.Automation.Language.Parser]::ParseFile($env:ALPHAGSM_SUPPORT_SCRIPT,[ref]$null,[ref]$errors)
if ($errors) { throw 'The interactive script has syntax errors' }
$function=$ast.Find({param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Invoke-MicrosoftSupportInstaller'},$true)
if ($null -eq $function) { throw 'The actual interactive classifier is missing' }
Invoke-Expression $function.Extent.Text
$factory=$ast.Find({param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'New-MicrosoftSupportStartInfo'},$true)
if ($null -eq $factory) { throw 'The typed interactive installer policy is missing' }
Invoke-Expression $factory.Extent.Text
'''
        environment = {**os.environ, "ALPHAGSM_SUPPORT_SCRIPT": str(SCRIPT)}
        result = subprocess.run([self.powershell, "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", prefix + body],
                                env=environment, capture_output=True, text=True, timeout=15)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_uac_cancellation_retains_numeric_code_through_dotnet_exception_wrappers(self):
        self.execute(r'''
$code=Invoke-MicrosoftSupportInstaller { throw [System.InvalidOperationException]::new('private diagnostic',[System.ComponentModel.Win32Exception]::new(1223)) }
if ($code -ne 1223) { throw 'UAC cancellation was not retained' }
''')

    def test_restart_and_cancel_exit_codes_are_returned_without_becoming_success(self):
        self.execute(r'''
foreach ($expected in @(0,3010,1641,1602)) {
    $script:currentExit=$expected
    $code=Invoke-MicrosoftSupportInstaller {
        $process=[pscustomobject]@{ExitCode=$script:currentExit}
        $process | Add-Member ScriptMethod WaitForExit {}
        $process
    }
    if ($code -ne $expected) { throw 'An installer exit code was lost' }
}
''')

    def test_interactive_process_requests_shell_uac_without_license_acceptance_arguments(self):
        self.execute(r'''
$exe=New-MicrosoftSupportStartInfo '/owned/setup.exe' 'exe'
if ($exe.Arguments -ne '' -or !$exe.UseShellExecute -or $exe.Verb -ne 'runas') { throw 'Executable setup must show normal interactive UAC/license prompts' }
$msi=New-MicrosoftSupportStartInfo '/owned/setup.msi' 'msi'
if ($msi.Arguments -ne '/i "/owned/setup.msi"' -or !$msi.UseShellExecute -or $msi.Verb -ne 'runas') { throw 'MSI setup must use only interactive /i' }
if ($msi.FileName -notmatch 'System32[\\/]msiexec.exe$') { throw 'MSI must use the fixed Windows system installer' }
''')

    def test_actual_embedded_signature_script_accepts_only_valid_microsoft_signers(self):
        source = SCRIPT.parents[1] / "src/alphagsm/windows_terraria.rs"
        literal = re.search(r'const SIGNATURE_SCRIPT: &str = (".*?");', source.read_text()).group(1)
        script = json.loads(literal)
        for status, subject, expected in [
            ("Valid", "CN=Microsoft Corporation, O=Microsoft Corporation, L=Redmond, S=Washington, C=US", 0),
            ("NotTrusted", "CN=Microsoft Corporation, O=Microsoft Corporation", 1),
            ("Valid", "CN=Microsoft Corporation, O=Other Corporation", 1),
            ("Valid", "CN=Other Publisher, O=Microsoft Corporation", 1),
        ]:
            with self.subTest(status=status, subject=subject):
                prefix = "function Get-AuthenticodeSignature { [pscustomobject]@{Status=$env:ALPHAGSM_SIGNATURE_STATUS; SignerCertificate=[pscustomobject]@{Subject=$env:ALPHAGSM_SIGNATURE_SUBJECT}} }; "
                environment = {**os.environ, "ALPHAGSM_SIGNATURE_STATUS": status, "ALPHAGSM_SIGNATURE_SUBJECT": subject}
                result = subprocess.run([self.powershell,"-NoLogo","-NoProfile","-NonInteractive","-Command",prefix+script],env=environment,capture_output=True,text=True,timeout=15)
                self.assertEqual(result.returncode, expected, result.stderr)
