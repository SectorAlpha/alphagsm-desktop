"""Exercise XNA MSI verification and installed-file readiness without installing."""
import json
import os
from pathlib import Path
import shutil
import struct
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts/prepare-windows-xna.ps1"
PWSH = os.environ.get("ALPHAGSM_TEST_PWSH") or shutil.which("pwsh")
ASSEMBLIES = ("Microsoft.Xna.Framework", "Microsoft.Xna.Framework.Game",
              "Microsoft.Xna.Framework.Graphics", "Microsoft.Xna.Framework.Xact")


def quote(value):
    return "'" + str(value).replace("'", "''") + "'"


@unittest.skipUnless(PWSH, "PowerShell is needed for executable script contracts")
class XnaPrerequisiteTests(unittest.TestCase):
    def run_ps(self, body):
        self.assertTrue(SCRIPT.is_file(), "The guarded XNA preparation script must exist")
        with tempfile.TemporaryDirectory(prefix="alphagsm-xna-contract-") as directory:
            fixture = Path(directory) / "fixture.ps1"
            fixture.write_text("$ErrorActionPreference='Stop'\n" + f". {quote(SCRIPT)}\n" + body)
            environment = dict(os.environ, XDG_CACHE_HOME=directory + "/cache",
                               XDG_CONFIG_HOME=directory + "/config", XDG_DATA_HOME=directory + "/data")
            result = subprocess.run([PWSH, "-NoLogo", "-NoProfile", "-File", str(fixture)],
                                    capture_output=True, text=True, timeout=30, env=environment)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_guard_rejects_before_output_or_install(self):
        self.run_ps("""
$env:RUNNER_ENVIRONMENT='self-hosted'
$output=Join-Path ([IO.Path]::GetTempPath()) ('must-not-write-'+[Guid]::NewGuid()+'.json')
$rejected=$false;try { Prepare-XnaCiPrerequisite -OutputPath $output } catch { $rejected=$true }
if (!$rejected -or (Test-Path -LiteralPath $output)) { throw 'CI guard did not run first' }
""")

    def test_package_pin_and_microsoft_signature_are_both_required(self):
        self.run_ps("""
$valid=@{Bytes=7059456;Sha256='2b03c130c4bb5f106b9619bea8150201f7e982709cfe9a0cc8bde75ff0a83b27';Status='Valid';Subject='CN=Microsoft Corporation, O=Microsoft Corporation, C=US'}
Assert-XnaPackageMetadata @valid
foreach ($bad in @(@{Bytes=1},@{Sha256=('0'*64)},@{Status='NotTrusted'},@{Subject='CN=Fake, O=Microsoft Corporation'},@{Subject='CN=Microsoft Corporation, O=Microsoft Corporation Fake'})) {
 $candidate=$valid.Clone();foreach ($key in $bad.Keys) {$candidate[$key]=$bad[$key]}
 $rejected=$false;try {Assert-XnaPackageMetadata @candidate} catch {$rejected=$true}
 if (!$rejected) {throw 'Unverified XNA MSI was accepted'}
}
""")

    def test_readiness_requires_four_gac_identities_and_actual_x86_native_images(self):
        with tempfile.TemporaryDirectory(prefix="alphagsm-xna-files-") as directory:
            windows, common = Path(directory) / "Windows", Path(directory) / "CommonFiles"
            def pe(path, machine=0x14C):
                path.parent.mkdir(parents=True, exist_ok=True)
                data = bytearray(128)
                data[:2] = b"MZ"
                struct.pack_into("<I", data, 60, 64)
                data[64:68] = b"PE\0\0"
                struct.pack_into("<H", data, 68, machine)
                path.write_bytes(data)
            for name in ASSEMBLIES:
                pe(windows / "Microsoft.NET/assembly/GAC_32" / name / "v4.0_4.0.0.0__842cf8be1de50553" / (name + ".dll"))
            native = common / "Microsoft Shared/XNA/Framework/v4.0/XnaNative.dll"
            pe(native)
            for name in ("XnaVisualizer.dll", "XnaVisualizerPS.dll"):
                pe(common / "Microsoft Shared/XNA/Framework/Shared" / name)
            invocation = f"Get-XnaRuntimeAtPaths -Windows {quote(windows)} -CommonFiles {quote(common)} -VersionReader {{[version]'4.0.30901.0'}} -AssemblyReader $identity"
            identity = "$identity={param($Path) return @{name=[IO.Path]::GetFileNameWithoutExtension($Path);version='4.0.0.0';token='842cf8be1de50553';culture='neutral'}}\n"
            self.run_ps(identity + f"$state={invocation}\nif (!$state.ready -or $state.assemblies.Count -ne 4 -or $state.nativeFiles.Count -ne 3) {{throw 'Required XNA files not detected'}}")
            self.run_ps(identity + "$identity={param($Path) return @{name=[IO.Path]::GetFileNameWithoutExtension($Path);version='4.0.0.0';token='0000000000000000';culture='neutral'}}\n" + f"if (({invocation}).ready) {{throw 'Foreign GAC identity accepted'}}")
            pe(native, 0x8664)
            self.run_ps(identity + f"if (({invocation}).ready) {{throw 'x64 native dependency accepted'}}")
            pe(native)
            (windows / "Microsoft.NET/assembly/GAC_32" / ASSEMBLIES[-1] / "v4.0_4.0.0.0__842cf8be1de50553" / (ASSEMBLIES[-1] + ".dll")).unlink()
            self.run_ps(identity + f"if (({invocation}).ready) {{throw 'Missing Xact dependency accepted'}}")

    def preparation(self, *, before=False, after=True, exit_code=0, invalid=False, timeout=False):
        with tempfile.TemporaryDirectory(prefix="alphagsm-xna-flow-") as directory:
            report, trace = Path(directory) / "report.json", Path(directory) / "trace.json"
            self.run_ps(f"""
$env:RUNNER_TEMP={quote(directory)}
$script:events=[Collections.Generic.List[string]]::new();$script:checks=0
function Assert-XnaCiRunner {{}}
function Get-XnaRuntime {{
 $script:events.Add('inspect');$script:checks++
 $ready=if ($script:checks -eq 1) {{${str(before).lower()}}} else {{${str(after).lower()}}}
 return @{{ready=$ready;assemblies=@();nativeFiles=@()}}
}}
function Invoke-WebRequest {{param($Uri,$OutFile)
 if ($Uri -ne 'https://download.microsoft.com/download/5/3/A/53A804C8-EC78-43CD-A0F0-2FB4D45603D3/xnafx40_redist.msi') {{throw 'Unexpected download'}}
 $script:events.Add('download');[IO.File]::WriteAllText($OutFile,'MSI fixture')
}}
function Assert-XnaPackage {{param($Path) $script:events.Add('verify');if (${str(invalid).lower()}) {{throw 'Invalid MSI'}};return @{{status='Valid'}}}}
function Get-XnaWindowsInstaller {{return 'owned-msiexec-fixture.exe'}}
function Start-Process {{param($FilePath,$ArgumentList,[switch]$PassThru)
 if ($FilePath -ne 'owned-msiexec-fixture.exe' -or !$PassThru -or $ArgumentList.Count -ne 4 -or $ArgumentList[0] -ne '/i' -or $ArgumentList[2] -ne '/qn' -or $ArgumentList[3] -ne '/norestart') {{throw 'Unsafe MSI invocation'}}
 if (!(Test-Path -LiteralPath $ArgumentList[1].Trim('"'))) {{throw 'MSI path missing'}}
 $script:events.Add('install');$p=[pscustomobject]@{{ExitCode={exit_code};Id=123456789}}
 $p|Add-Member ScriptMethod WaitForExit {{param($Milliseconds) return ${str(not timeout).lower()} }}
 $p|Add-Member ScriptMethod Refresh {{}};return $p
}}
function Stop-XnaOwnedInstaller {{param($Process) if ($Process.Id -ne 123456789) {{throw 'Unrelated process'}};$script:events.Add('terminate-owned-installer')}}
$caught=$false;try {{Prepare-XnaCiPrerequisite -OutputPath {quote(report)}}} catch {{$caught=$true}}
@{{events=@($script:events);caught=$caught}}|ConvertTo-Json|Set-Content -LiteralPath {quote(trace)}
""")
            return json.loads(report.read_text(encoding="utf-8-sig")), json.loads(trace.read_text(encoding="utf-8-sig"))

    def test_verified_install_and_real_postdetect_required(self):
        report, trace = self.preparation()
        self.assertEqual(trace["events"], ["inspect", "download", "verify", "install", "inspect"])
        self.assertFalse(trace["caught"])
        self.assertEqual(report["result"], "ready")
        report, trace = self.preparation(after=False)
        self.assertTrue(trace["caught"])
        self.assertEqual(report["result"], "failed")

    def test_ready_installation_skips_download(self):
        report, trace = self.preparation(before=True)
        self.assertEqual(trace["events"], ["inspect"])
        self.assertEqual(report["result"], "ready")

    def test_unverified_msi_never_executes(self):
        report, trace = self.preparation(invalid=True)
        self.assertEqual(trace["events"], ["inspect", "download", "verify"])
        self.assertTrue(trace["caught"])
        self.assertEqual(report["result"], "failed")

    def test_restart_and_installer_failure_cannot_report_ready(self):
        for code in (3010, 1641, 1603):
            report, trace = self.preparation(exit_code=code)
            self.assertTrue(trace["caught"])
            self.assertEqual(report["restartRequired"], code in (3010, 1641))
            self.assertEqual(report["result"], "restart-required" if code in (3010, 1641) else "failed")

    def test_timeout_only_terminates_owned_process(self):
        report, trace = self.preparation(timeout=True)
        self.assertTrue(trace["caught"])
        self.assertEqual(trace["events"][-1], "terminate-owned-installer")
        self.assertEqual(report["result"], "failed")


if __name__ == "__main__":
    unittest.main()
