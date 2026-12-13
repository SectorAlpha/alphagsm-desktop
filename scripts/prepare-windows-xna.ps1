param([string]$OutputPath)

# Disposable CI only; the desktop uses the normal interactive Microsoft MSI UI.
# https://www.microsoft.com/en-us/download/details.aspx?id=27598
# https://learn.microsoft.com/windows/win32/msi/standard-installer-command-line-options
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$script:XnaPackage = [ordered]@{
    version='4.0.30901.0'; architecture='x86'
    url='https://download.microsoft.com/download/5/3/A/53A804C8-EC78-43CD-A0F0-2FB4D45603D3/xnafx40_redist.msi'
    bytes=7059456; sha256='2b03c130c4bb5f106b9619bea8150201f7e982709cfe9a0cc8bde75ff0a83b27'
}
$script:XnaAssemblies = @('Microsoft.Xna.Framework','Microsoft.Xna.Framework.Game','Microsoft.Xna.Framework.Graphics','Microsoft.Xna.Framework.Xact')

function Assert-XnaCiRunner {
    if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_OS -ne 'Windows' -or
        $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or [Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) {
        throw 'Silent XNA preparation is restricted to disposable Windows GitHub Actions runners.'
    }
}

function Assert-XnaPackageMetadata([long]$Bytes, [string]$Sha256, [string]$Status, [string]$Subject) {
    if ($Bytes -ne $script:XnaPackage.bytes -or $Sha256 -ne $script:XnaPackage.sha256) {
        throw 'The XNA download does not match the pinned Microsoft MSI.'
    }
    if ($Status -ne 'Valid' -or $Subject -notmatch '(^|,\s*)CN=Microsoft Corporation(,|$)' -or
        $Subject -notmatch '(^|,\s*)O=Microsoft Corporation(,|$)') {
        throw 'The XNA MSI requires a valid Microsoft Corporation Authenticode signature.'
    }
}

function Assert-XnaPackage([string]$Path) {
    $bytes = (Get-Item -LiteralPath $Path).Length
    $hash = (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
    $signature = Get-AuthenticodeSignature -LiteralPath $Path
    $subject = if ($signature.SignerCertificate) { $signature.SignerCertificate.Subject } else { '' }
    Assert-XnaPackageMetadata -Bytes $bytes -Sha256 $hash -Status ([string]$signature.Status) -Subject $subject
    return [ordered]@{ status=[string]$signature.Status; publisher=$subject; sha256=$hash; bytes=$bytes }
}

function Get-XnaPeMachine([string]$Path) {
    $stream = [IO.File]::OpenRead($Path)
    try {
        $reader = [IO.BinaryReader]::new($stream)
        if ($stream.Length -lt 64 -or $reader.ReadUInt16() -ne 0x5a4d) { return $null }
        $stream.Position = 0x3c
        $offset = $reader.ReadUInt32()
        if ($offset -gt $stream.Length - 6) { return $null }
        $stream.Position = $offset
        if ($reader.ReadUInt32() -ne 0x00004550) { return $null }
        return $reader.ReadUInt16()
    } finally { $stream.Dispose() }
}

function Get-XnaRuntimeAtPaths([string]$Windows, [string]$CommonFiles,
    [scriptblock]$VersionReader = {
        param($Path)
        $v=[Diagnostics.FileVersionInfo]::GetVersionInfo($Path)
        return [version]::new($v.FileMajorPart,$v.FileMinorPart,$v.FileBuildPart,$v.FilePrivatePart)
    }, [scriptblock]$AssemblyReader = {
        param($Path)
        # Inspect metadata without loading an x86 assembly into the x64 host.
        $identity=[Reflection.AssemblyName]::GetAssemblyName($Path)
        return @{ name=$identity.Name; version=$identity.Version.ToString();
            token=[BitConverter]::ToString($identity.GetPublicKeyToken()).Replace('-','').ToLowerInvariant();
            culture=$(if ($identity.CultureName) {$identity.CultureName} else {'neutral'}) }
    }) {
    $assemblies = @()
    foreach ($name in $script:XnaAssemblies) {
        $path = Join-Path $Windows ('Microsoft.NET/assembly/GAC_32/{0}/v4.0_4.0.0.0__842cf8be1de50553/{0}.dll' -f $name)
        $entry = [ordered]@{ name=$name; exists=(Test-Path -LiteralPath $path -PathType Leaf); machine=$null;
            assemblyVersion=$null; publicKeyToken=$null; fileVersion=$null; ready=$false }
        if ($entry.exists) {
            try {
                $identity = & $AssemblyReader $path
                $version = & $VersionReader $path
                $entry.machine = Get-XnaPeMachine $path
                $entry.assemblyVersion = $identity.version
                $entry.publicKeyToken = $identity.token
                $entry.fileVersion = $version.ToString()
                $entry.ready = $identity.name -ceq $name -and $identity.version -eq '4.0.0.0' -and
                    $identity.token -eq '842cf8be1de50553' -and $identity.culture -eq 'neutral' -and
                    $entry.machine -eq 0x14c -and $version.Major -eq 4 -and $version -ge [version]$script:XnaPackage.version
            } catch { $entry.inspectionCategory='invalid-assembly-metadata' }
        }
        $assemblies += $entry
    }
    $native = @()
    foreach ($relative in @('v4.0/XnaNative.dll','Shared/XnaVisualizer.dll','Shared/XnaVisualizerPS.dll')) {
        $path = Join-Path $CommonFiles ('Microsoft Shared/XNA/Framework/' + $relative)
        $entry = [ordered]@{ name=[IO.Path]::GetFileName($path); exists=(Test-Path -LiteralPath $path -PathType Leaf); machine=$null; version=$null; ready=$false }
        if ($entry.exists) {
            try {
                $entry.machine = Get-XnaPeMachine $path
                $version = & $VersionReader $path
                $entry.version = $version.ToString()
                $entry.ready = $entry.machine -eq 0x14c -and $version.Major -eq 4 -and $version -ge [version]$script:XnaPackage.version
            } catch { $entry.inspectionCategory='invalid-native-metadata' }
        }
        $native += $entry
    }
    return [ordered]@{ ready=@(@($assemblies) + @($native) | Where-Object { !$_.ready }).Count -eq 0;
        assemblies=$assemblies; nativeFiles=$native }
}

function Get-XnaRuntime {
    $windows = [Environment]::GetFolderPath([Environment+SpecialFolder]::Windows)
    $common = [Environment]::GetFolderPath($(if ([Environment]::Is64BitOperatingSystem) {
        [Environment+SpecialFolder]::CommonProgramFilesX86
    } else { [Environment+SpecialFolder]::CommonProgramFiles }))
    return Get-XnaRuntimeAtPaths -Windows $windows -CommonFiles $common
}

function Get-XnaWindowsInstaller {
    $path = Join-Path ([Environment]::GetFolderPath([Environment+SpecialFolder]::System)) 'msiexec.exe'
    if (!(Test-Path -LiteralPath $path -PathType Leaf)) { throw 'The Windows system MSI installer is unavailable.' }
    return $path
}

function Stop-XnaOwnedInstaller($Process) {
    & (Join-Path $env:SystemRoot 'System32/taskkill.exe') /PID $Process.Id /T /F | Out-Null
}

function Prepare-XnaCiPrerequisite([string]$OutputPath) {
    Assert-XnaCiRunner
    if (!$OutputPath) { $OutputPath = Join-Path $env:GITHUB_WORKSPACE 'windows-xna-prerequisite.json' }
    $OutputPath = [IO.Path]::GetFullPath($OutputPath)
    New-Item -ItemType Directory -Force -Path ([IO.Path]::GetDirectoryName($OutputPath)) | Out-Null
    $report = [ordered]@{ schemaVersion=1; prerequisite='xna40-refresh-x86'; result='failed'; restartRequired=$false;
        package=$script:XnaPackage; signature=$null; installerExitCode=$null; before=$null; after=$null }
    $directory = $null
    $locked = $null
    try {
        $report.before = Get-XnaRuntime
        if ($report.before.ready) { $report.after=$report.before; $report.result='ready'; return }
        $directory = Join-Path $env:RUNNER_TEMP ('alphagsm-xna-' + [Guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path $directory | Out-Null
        $msi = Join-Path $directory 'xnafx40_redist.msi'
        Invoke-WebRequest -Uri $script:XnaPackage.url -OutFile $msi
        $locked = [IO.File]::Open($msi, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
        $report.signature = Assert-XnaPackage $msi
        $process = Start-Process -FilePath (Get-XnaWindowsInstaller) -ArgumentList @('/i', ('"{0}"' -f $msi), '/qn', '/norestart') -PassThru
        if (!$process.WaitForExit(180000)) {
            Stop-XnaOwnedInstaller $process
            throw 'The owned XNA MSI installation did not finish within three minutes.'
        }
        $process.Refresh()
        $report.installerExitCode = $process.ExitCode
        $report.restartRequired = $process.ExitCode -in @(3010,1641)
        if ($process.ExitCode -ne 0 -and !$report.restartRequired) { throw "The XNA MSI installation failed with exit code $($process.ExitCode)." }
        $report.after = Get-XnaRuntime
        if ($report.restartRequired) { $report.result='restart-required'; throw 'XNA setup requested a restart; the game test cannot continue.' }
        if (!$report.after.ready) { throw 'The required XNA GAC assemblies and x86 native files were not verified after installation.' }
        $report.result='ready'
        Write-Host 'Verified Terraria XNA 4.0 Refresh support is ready.'
    } catch { $report.error=[string]$_; throw }
    finally {
        if ($locked) { $locked.Dispose() }
        $report | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $OutputPath -Encoding utf8
        if ($directory) { Remove-Item -LiteralPath $directory -Recurse -Force }
    }
}

if ($MyInvocation.InvocationName -ne '.') { Prepare-XnaCiPrerequisite -OutputPath $OutputPath }
