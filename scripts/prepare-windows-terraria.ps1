param([string]$OutputPath)

# CI preparation only. The desktop's interactive prerequisite flow is separate.
# Official x86 package: https://www.microsoft.com/download/details.aspx?id=26999
# Unattended options: https://learn.microsoft.com/security-updates/securitybulletins/2011/ms11-025
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$script:TerrariaVcPackage = [ordered]@{
    version = '10.0.40219.325'
    architecture = 'x86'
    url = 'https://download.microsoft.com/download/1/6/5/165255E7-1014-4D0A-B094-B6A430A6BFFC/vcredist_x86.exe'
    sha256 = '99dce3c841cc6028560830f7866c9ce2928c98cf3256892ef8e6cf755147b0d8'
    bytes = 8993744
}

function Assert-TerrariaCiRunner {
    if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_OS -ne 'Windows' -or
        $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or
        [Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) {
        throw 'This silent prerequisite installer is restricted to disposable Windows GitHub Actions runners.'
    }
}

function Assert-TerrariaInstallerMetadata(
    [long]$Bytes, [string]$Sha256, [string]$Status, [string]$Subject
) {
    if ($Bytes -ne $script:TerrariaVcPackage.bytes -or $Sha256 -ne $script:TerrariaVcPackage.sha256) {
        throw 'The VC++ 2010 x86 installer does not match the pinned Microsoft package.'
    }
    if ($Status -ne 'Valid' -or $Subject -notmatch '(^|,\s*)O=Microsoft Corporation(,|$)' -or
        $Subject -notmatch '(^|,\s*)CN=Microsoft Corporation(,|$)') {
        throw 'The VC++ 2010 x86 installer requires a valid Microsoft Corporation Authenticode signature.'
    }
}

function Assert-TerrariaInstaller([string]$Path) {
    $bytes = (Get-Item -LiteralPath $Path).Length
    $sha256 = (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
    $signature = Get-AuthenticodeSignature -LiteralPath $Path
    $subject = if ($signature.SignerCertificate) { $signature.SignerCertificate.Subject } else { '' }
    Assert-TerrariaInstallerMetadata -Bytes $bytes -Sha256 $sha256 -Status ([string]$signature.Status) -Subject $subject
    return [ordered]@{ status = [string]$signature.Status; publisher = $subject; sha256 = $sha256; bytes = $bytes }
}

function Get-TerrariaPeMachine([string]$Path) {
    $stream = [IO.File]::OpenRead($Path)
    try {
        $reader = [IO.BinaryReader]::new($stream)
        if ($stream.Length -lt 64 -or $reader.ReadUInt16() -ne 0x5a4d) { return $null }
        $stream.Position = 0x3c
        $offset = $reader.ReadUInt32()
        if ($offset -gt ($stream.Length - 6)) { return $null }
        $stream.Position = $offset
        if ($reader.ReadUInt32() -ne 0x00004550) { return $null }
        return $reader.ReadUInt16()
    } finally {
        $stream.Dispose()
    }
}

function Get-TerrariaVcRuntime {
    # A 32-bit server needs the 32-bit runtime even when the app/Python is x64.
    $windows = [Environment]::GetFolderPath([Environment+SpecialFolder]::Windows)
    $system = Join-Path $windows $(if ([Environment]::Is64BitOperatingSystem) { 'SysWOW64' } else { 'System32' })
    $files = @()
    foreach ($name in @('msvcr100.dll', 'msvcp100.dll')) {
        $path = Join-Path $system $name
        $file = [ordered]@{ name = $name; exists = (Test-Path -LiteralPath $path -PathType Leaf); machine = $null; version = $null; ready = $false }
        if ($file.exists) {
            $file.machine = Get-TerrariaPeMachine $path
            $info = [Diagnostics.FileVersionInfo]::GetVersionInfo($path)
            $version = [version]::new($info.FileMajorPart, $info.FileMinorPart, $info.FileBuildPart, $info.FilePrivatePart)
            $file.version = $version.ToString()
            $file.ready = $file.machine -eq 0x14c -and $version.Major -eq 10 -and $version -ge [version]$script:TerrariaVcPackage.version
        }
        $files += $file
    }
    return [ordered]@{ ready = @($files | Where-Object { !$_.ready }).Count -eq 0; files = $files }
}

function Stop-TerrariaOwnedInstaller($Process) {
    # Bound only this invocation's installer tree; never kill shared msiexec.
    & (Join-Path $env:SystemRoot 'System32/taskkill.exe') /PID $Process.Id /T /F | Out-Null
}

function Prepare-TerrariaCiPrerequisite([string]$OutputPath) {
    Assert-TerrariaCiRunner
    if (!$OutputPath) { $OutputPath = Join-Path $env:GITHUB_WORKSPACE 'windows-terraria-prerequisite.json' }
    $OutputPath = [IO.Path]::GetFullPath($OutputPath)
    New-Item -ItemType Directory -Force -Path ([IO.Path]::GetDirectoryName($OutputPath)) | Out-Null
    $report = [ordered]@{
        schemaVersion = 1; prerequisite = 'vc2010-sp1-x86'; result = 'failed'; restartRequired = $false
        package = $script:TerrariaVcPackage; installer = $null; before = $null; after = $null
    }
    $installerDirectory = $null
    try {
        $report.before = Get-TerrariaVcRuntime
        if ($report.before.ready) {
            $report.after = $report.before
            $report.result = 'ready'
            Write-Host 'Terraria VC++ 2010 SP1 x86 runtime is already ready.'
            return
        }
        $installerDirectory = Join-Path $env:RUNNER_TEMP ('alphagsm-vc2010-' + [Guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path $installerDirectory | Out-Null
        $installer = Join-Path $installerDirectory 'vcredist_x86.exe'
        Invoke-WebRequest -Uri $script:TerrariaVcPackage.url -OutFile $installer
        $report.installer = [ordered]@{ signature = (Assert-TerrariaInstaller $installer); exitCode = $null }
        $process = Start-Process -FilePath $installer -ArgumentList '/q', '/norestart' -PassThru
        if (!$process.WaitForExit(180000)) {
            Stop-TerrariaOwnedInstaller $process
            throw 'VC++ 2010 SP1 x86 installation did not finish within three minutes.'
        }
        $process.Refresh()
        $report.installer.exitCode = $process.ExitCode
        if ($process.ExitCode -ne 0 -and $process.ExitCode -ne 3010) {
            throw "VC++ 2010 SP1 x86 installer failed with exit code $($process.ExitCode)."
        }
        $report.restartRequired = $process.ExitCode -eq 3010
        $report.after = Get-TerrariaVcRuntime
        if ($report.restartRequired) {
            $report.result = 'restart-required'
            throw 'VC++ 2010 SP1 x86 requires a restart; the game test cannot continue on this runner.'
        }
        if (!$report.after.ready) { throw 'The installed x86 VC++ 2010 SP1 runtime was not detected after installation.' }
        $report.result = 'ready'
        Write-Host 'Verified Terraria VC++ 2010 SP1 x86 runtime is ready.'
    } catch {
        $report.error = [string]$_
        throw
    } finally {
        $report | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $OutputPath -Encoding utf8
        if ($installerDirectory -and (Test-Path -LiteralPath $installerDirectory)) {
            Remove-Item -LiteralPath $installerDirectory -Recurse -Force
        }
    }
}

# Dot sourcing exposes the policy to executable contract tests without installing.
if ($MyInvocation.InvocationName -ne '.') { Prepare-TerrariaCiPrerequisite -OutputPath $OutputPath }
