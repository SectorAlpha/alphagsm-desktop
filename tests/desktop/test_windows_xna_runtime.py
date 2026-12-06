"""Execute the actual read-only XNA probe against owned metadata/PE fixtures."""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

SCRIPT = Path(__file__).resolve().parents[2] / "src-tauri/scripts/windows_xna_probe.ps1"


class WindowsXnaProbeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.powershell = os.environ.get("ALPHAGSM_TEST_POWERSHELL") or shutil.which("pwsh")
        if not cls.powershell:
            raise unittest.SkipTest("Executable PowerShell contracts run on Windows CI")

    def execute(self, body):
        prefix = r'''
$ErrorActionPreference='Stop'
$errors=$null
$ast=[System.Management.Automation.Language.Parser]::ParseFile($env:ALPHAGSM_XNA_SCRIPT,[ref]$null,[ref]$errors)
if ($errors) { throw 'The actual XNA probe has syntax errors' }
foreach($function in $ast.FindAll({param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst]},$true)) { Invoke-Expression $function.Extent.Text }
$gac=Join-Path $env:ALPHAGSM_XNA_FIXTURE 'GAC_32'
$native=Join-Path $env:ALPHAGSM_XNA_FIXTURE 'XnaNative.dll'
function Write-OwnedPe([string]$Path,[uint16]$Machine=332) {
    [System.IO.Directory]::CreateDirectory([System.IO.Path]::GetDirectoryName($Path)) | Out-Null
    $bytes=[byte[]]::new(128);$bytes[0]=77;$bytes[1]=90
    [BitConverter]::GetBytes([uint32]64).CopyTo($bytes,60)
    [BitConverter]::GetBytes([uint32]17744).CopyTo($bytes,64)
    [BitConverter]::GetBytes($Machine).CopyTo($bytes,68)
    [System.IO.File]::WriteAllBytes($Path,$bytes)
}
foreach($name in @('Microsoft.Xna.Framework','Microsoft.Xna.Framework.Game','Microsoft.Xna.Framework.Graphics','Microsoft.Xna.Framework.Xact')) {
    Write-OwnedPe (Join-Path (Join-Path (Join-Path $gac $name) 'v4.0_4.0.0.0__842cf8be1de50553') ($name+'.dll'))
}
Write-OwnedPe $native
function Read-XnaFileVersion([string]$Path) { [version]'4.0.30901.0' }
function Read-XnaAssemblyName([string]$Path) {
    $name=[System.IO.Path]::GetFileNameWithoutExtension($Path)
    # ProcessorArchitecture intentionally defaults to None. Modern .NET returns
    # None for this API; the actual PE header must establish architecture.
    [System.Reflection.AssemblyName]::new($name+', Version=4.0.0.0, Culture=neutral, PublicKeyToken=842cf8be1de50553')
}
'''
        with tempfile.TemporaryDirectory(prefix="alphagsm-xna-fixture-") as root:
            environment = {**os.environ, "ALPHAGSM_XNA_SCRIPT": str(SCRIPT), "ALPHAGSM_XNA_FIXTURE": root}
            result = subprocess.run([self.powershell, "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", prefix + body],
                                    env=environment, capture_output=True, text=True, timeout=15)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_all_four_identities_and_actual_x86_images_are_required(self):
        self.execute(r'''
if ((Get-XnaSupportState $gac $native) -ne 'ready') { throw 'Actual x86 PE files with matching identities must pass' }
$xact=Join-Path (Join-Path (Join-Path $gac 'Microsoft.Xna.Framework.Xact') 'v4.0_4.0.0.0__842cf8be1de50553') 'Microsoft.Xna.Framework.Xact.dll'
Remove-Item -LiteralPath $xact
if ((Get-XnaSupportState $gac $native) -ne 'missing') { throw 'Missing Xact must block readiness' }
''')

    def test_x64_native_or_managed_image_cannot_satisfy_x86_support(self):
        self.execute(r'''
Write-OwnedPe $native 34404
if ((Get-XnaSupportState $gac $native) -ne 'unverified') { throw 'x64 native image must be rejected' }
Write-OwnedPe $native
$graphics=Join-Path (Join-Path (Join-Path $gac 'Microsoft.Xna.Framework.Graphics') 'v4.0_4.0.0.0__842cf8be1de50553') 'Microsoft.Xna.Framework.Graphics.dll'
Write-OwnedPe $graphics 34404
if ((Get-XnaSupportState $gac $native) -ne 'unverified') { throw 'x64 managed image must be rejected' }
''')

    def test_wrong_public_identity_or_old_refresh_version_is_unverified(self):
        self.execute(r'''
function Read-XnaFileVersion([string]$Path) { [version]'4.0.20823.0' }
if ((Get-XnaSupportState $gac $native) -ne 'unverified') { throw 'Old framework files must not satisfy Refresh' }
function Read-XnaFileVersion([string]$Path) { [version]'4.0.30901.0' }
function Read-XnaAssemblyName([string]$Path) { [Reflection.AssemblyName]::new('Other.Framework, Version=4.0.0.0, Culture=neutral, PublicKeyToken=842cf8be1de50553') }
if ((Get-XnaSupportState $gac $native) -ne 'unverified') { throw 'Incorrect public assembly identity must be rejected' }
''')
